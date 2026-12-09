/**
 * Espacio del PROYECTO: la vista global de un pseudoproyecto de flujos/ (objetivo, todas sus fases con su estado,
 * arquitectura completa, antes/ahora/despues del sistema, mediciones, decisiones, riesgos y codigo de todos sus repos).
 * El espacio de cada chat (espacio.mjs) queda acotado a lo que hace ese chat y enlaza aqui.
 *
 * Es DERIVADO: nunca escribe en la ficha ni en los hilos. Fuentes: ficha.md + hilos/*.md + proyecto.json (historias) +
 * los espacios vigentes de los chats del proyecto. No lee transcripciones.
 *
 * Cuando corre: se prende por proyecto (activo, al abrirlo por primera vez desde el panel). Despues, cuando el tick de
 * espacio.mjs no tiene chats pendientes, se mira la huella de las fuentes; si cambio y paso MIN_INTERVALO desde la
 * ultima pasada, Haiku rehace el espacio. «Actualizar ahora» la fuerza.
 *
 * Cada pasada se rehace SOLO desde las fuentes: el espacio vigente no va en el prompt (asi un error de una pasada no se
 * hereda a la siguiente). La estabilidad la da el ancla, que es determinista:
 * el objetivo y los nombres y el orden de las fases se conservan entre pasadas mientras la ficha no cambie
 * (anclarFases). Haiku solo actualiza su estado, entrega y evidencia. Si la ficha cambia (la consolida el escribano o
 * el usuario), esa pasada puede volver a derivarlas.
 */
import crypto from "node:crypto";
import { ESCRIBA } from "../config.mjs";
import { collectSessions } from "../core.mjs";
import { SUELTOS, listFlujos } from "../flujos/modelo.mjs";
import { runClaude } from "../flujos/escriba.mjs";
import { ESQUEMA, REGLAS, normalizar } from "./contenido.mjs";
import { conDb, despertar, parsearRespuesta, pasadaCodigo } from "./espacio.mjs";
import { recolectar } from "./codigo.mjs";
import { paginaHtml } from "./pagina.mjs";

// Modelo de la pasada del proyecto: sonnet por defecto (PANEL_ESPACIO_PROYECTO_MODEL lo cambia; "escriba" = el del
// escribano). Medido el 2026-12-06 con un proyecto real: costo casi igual a Haiku (corre poco y sin pensamiento
// extendido) y mucho mejor en la sintesis entre fuentes: mediciones de linea base, plano de todas las fases,
// estados de lo sin commit e inconsistencias. El espacio de cada chat sigue con el modelo del escribano.
const MODELO = (() => { const m = process.env.PANEL_ESPACIO_PROYECTO_MODEL ?? "sonnet"; return !m || m === "escriba" ? null : m; })();
// Esfuerzo: alto por defecto desde el 2026-12-09 (prueba ciega de redacción explicativa: Sonnet alto 4,57/5 frente a
// Opus alto 4,67 al 40 % del costo; Sonnet medio 4,30). PANEL_ESPACIO_PROYECTO_EFFORT=off vuelve a sin razonamiento.
const ESFUERZO = (() => { const e = process.env.PANEL_ESPACIO_PROYECTO_EFFORT ?? "high"; return /^(|0|off|no|false)$/i.test(e) ? null : e; })();
const ESPACIO_ON = process.env.PANEL_ESPACIO ? !/^(0|false|no|off)$/i.test(process.env.PANEL_ESPACIO) : ESCRIBA.on;
const MIN_INTERVALO = 10 * 60_000, BACKOFF_MS = 5 * 60_000, KEEP_HIST = 10, CACHE_MS = 60_000;
const MAX_CHATS = 8, MAX_FUENTES = 70_000;
const SLUG_OK = /^[\w.-]+$/;

const DDL = `
CREATE TABLE IF NOT EXISTS agent_project_espacio (
  slug       TEXT PRIMARY KEY,
  activo     INTEGER NOT NULL DEFAULT 1,
  contenido  TEXT,
  version    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  costo_usd  REAL NOT NULL DEFAULT 0,
  estado     TEXT,
  error      TEXT,
  retry_at   TEXT,
  huella     TEXT,                 -- de las fuentes (ficha + hilos + versiones de los espacios de chat)
  ficha_huella TEXT,               -- solo de la ficha: mientras no cambie, las fases quedan ancladas
  codigo     TEXT,
  codigo_huella TEXT,
  codigo_at  TEXT
);
CREATE TABLE IF NOT EXISTS agent_project_espacio_hist (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  slug       TEXT NOT NULL,
  version    INTEGER,
  motivo     TEXT,
  contenido  TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_proy_espacio_hist ON agent_project_espacio_hist(slug, id DESC);`;

const db = (fn) => conDb((d) => { d.exec(DDL); return fn(d); });
const nowIso = () => new Date().toISOString();
const ms = (t) => (t ? new Date(t).getTime() || 0 : 0);
const parse = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
const s = (v, n) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const sha = (t) => crypto.createHash("sha1").update(t).digest("hex").slice(0, 16);
const validSlug = (slug) => { if (!SLUG_OK.test(slug ?? "") || slug.startsWith(".") || slug === SUELTOS) throw new Error("proyecto inválido"); return slug; };

// ---------- proyectos y sus chats (listFlujos con cache corta) ----------
let cache = null;   // { at, projects }
function proyectos({ fresco = false } = {}) {
  if (!fresco && cache && Date.now() - cache.at < CACHE_MS) return cache.projects;
  const sessions = collectSessions({ hours: 24 * 14, includeArchived: true }).sessions;
  cache = { at: Date.now(), projects: listFlujos(sessions).projects.filter((p) => p.slug !== SUELTOS) };
  return cache.projects;
}

/** Proyecto al que pertenece un chat: { slug, titulo, fases[] } o null. Las fases salen del espacio del proyecto. */
export function proyectoDeSesion(sid) {
  let p = null;
  try { p = proyectos().find((x) => x.chats.some((c) => c.session_id.toLowerCase() === sid.toLowerCase())); } catch { return null; }
  if (!p) return null;
  const c = db((d) => parse(d.prepare("SELECT contenido FROM agent_project_espacio WHERE slug = ?").get(p.slug)?.contenido));
  return { slug: p.slug, titulo: p.title, fases: (c?.plan?.pasos ?? []).map((x) => x.texto) };
}

export const tituloProyecto = (slug) => { try { return proyectos().find((p) => p.slug === slug)?.title ?? slug; } catch { return slug; } };

// ---------- fuentes ----------
/** Lo que Haiku lee del proyecto, su huella y lo que la pagina muestra de cada chat. */
export function fuentes(p) {
  const ids = p.chats.map((c) => c.session_id);
  const filas = ids.length ? db((d) => d.prepare(`SELECT session_id, contenido, version, updated_at FROM agent_session_espacio WHERE session_id IN (${ids.map(() => "?").join(",")})`).all(...ids)) : [];
  const porSid = new Map(filas.map((f) => [f.session_id, f]));
  const chats = p.chats.map((c) => {
    const f = porSid.get(c.session_id), e = parse(f?.contenido);
    return { session_id: c.session_id, title: c.title ?? "", hilo: c.hilo ?? "", alive: !!c.alive, state: c.state ?? "", last_activity: c.last_activity ?? null,
      version: f?.version ?? 0, espacio_at: f?.updated_at ?? null, e: e ? normalizar(e) : null };
  });
  const hilos = p.hilos.filter((h) => h.exists && h.markdown).map((h) => ({ name: h.name, estado: h.estado ?? "", md: h.markdown }));
  const ficha = p.markdown ?? "";
  const huella = sha([ficha, ...hilos.map((h) => h.md), ...chats.map((c) => `${c.session_id}:${c.version}`)].join("\u0000"));
  // repos de los chats (union, sin repetir ruta)
  const repos = [];
  for (const c of chats) for (const r of c.e?.repos ?? []) if (!repos.some((x) => x.ruta.toLowerCase() === r.ruta.toLowerCase())) repos.push(r);
  return { ficha, fichaHuella: sha(ficha), hilos, chats, huella, repos: repos.slice(0, 6), historias: p.historias ?? [] };
}

/** Resumen compacto del espacio de un chat para el prompt del proyecto. */
function resumenChat(c) {
  const e = c.e;
  const o = {
    chat: c.title, hilo: c.hilo || undefined, estado: c.alive ? c.state || "abierto" : "cerrado", ultima_actividad: c.last_activity,
    objetivo: e.objetivo || undefined, fase_que_avanza: e.proyecto.fase || undefined, ahora: e.ahora.linea || e.ahora.haciendo || undefined,
    espera: e.ahora.espera || undefined, siguiente: e.ahora.siguiente || undefined,
    pasos: e.plan.pasos.map((x) => `[${x.estado}] ${x.texto}${x.evidencia ? ` (${x.evidencia})` : ""}`),
    decisiones: e.decisiones.slice(0, 6).map((d) => `${d.texto}${d.porque ? ` — ${d.porque}` : ""}`),
    mediciones: e.mediciones.series.length ? e.mediciones : undefined,
    riesgos: e.riesgos.map((r) => `${r.texto} (${r.prob}/${r.impacto}, ${r.estado})`),
    pendientes: e.pendientes.map((x) => `${x.critico ? "[crítico] " : ""}${x.texto}${x.quien ? ` · ${x.quien}` : ""}`),
    errores: e.errores.map((x) => `${x.que} → ${x.arreglo}`),
    arquitectura: e.arquitectura.nodos.length ? { nodos: e.arquitectura.nodos.map((n) => `${n.nombre} (${n.estado})`), resumen: e.arquitectura.resumen } : undefined,
    datos: e.datos.map((d) => `${d.etiqueta}: ${d.valor}`),
  };
  return JSON.stringify(o, (k, v) => (Array.isArray(v) && !v.length ? undefined : v));
}

// ---------- prompt ----------
export const SYSTEM_PROYECTO = `Mantienes el «espacio del proyecto»: la vista global de un proyecto de software que avanza en varios chats entre un usuario y Claude Code. No describes un chat: describes el proyecto completo, de principio a fin. Escribes en español, conciso y con datos literales (IDs, commits, ramas, rutas, cifras tal cual). Nunca inventas ni deduces lo que no está escrito en las fuentes. Respondes solo con un objeto JSON válido o con la palabra SIN_CAMBIOS.`;

const REGLAS_PROYECTO = [
  "- Arma cada sección solo desde las fuentes de abajo (ficha, hilos y espacios de los chats).",
  "- Las fuentes no saben qué hora es: el estado de un run, una prueba o una fase es el último que dicen. Si dicen «corriendo» o «esperando resultado», sigue así; no supongas que terminó ni cómo terminó.",
  "- Es el PROYECTO COMPLETO, no un chat. «objetivo» = el objetivo global del proyecto (sale de la ficha), estable; no el estado de esta semana.",
  "- «plan.pasos» = TODAS las fases del proyecto de principio a fin, en orden, incluidas las ya hechas, con su estado. Nombres cortos, p. ej. «Fase 1 · Config en volumen». «entrega» = qué deja la fase; «evidencia» = commits, runs o pruebas que la cierran. «plan.titulo» = nombre del plan completo; «plan.resumen» p. ej. «5 fases, 2 PR».",
  "- «ahora»: dónde va el proyecto en conjunto: en qué fase, qué chat la empuja, qué espera y de quién, y el siguiente paso del proyecto.",
  "- «arquitectura»: el sistema completo que el proyecto toca, de todas las fases: lo que existía, lo hecho, lo en curso y lo pendiente. «fase» de cada nodo = nombre de su fase en «plan.pasos».",
  "- «historia»: el sistema ANTES del proyecto → cómo está HOY → cómo quedará cuando TERMINE. No son las fases: es cómo funciona el sistema.",
  "- «mediciones»: PRIMERO las cifras que justifican el proyecto (la línea base del problema y la ganancia medida de la solución, con sus límites), búscalas en la ficha y en TODOS los hilos; después, si cabe, las que validan el resultado. No uses estimaciones de duración de una tarea ni conteos de tests como medición.",
  "- «decisiones», «riesgos», «pendientes», «errores»: del proyecto entero. Une lo de la ficha, los hilos y los chats sin repetir. Si la ficha y un chat se contradicen, manda el dato más reciente y la contradicción va a «inconsistencias».",
  "- Nunca conviertas una estimación en un dato medido ni des por terminado un run, una prueba o una fase que las fuentes no cierran explícitamente.",
  "- <commits_git> sale de git y MANDA sobre la ficha, los hilos y los chats: en «evidencia», «datos» y «arquitectura.nodos.commits» usa solo esos hashes, con su repo correcto, y asígnalos a la fase que dice su mensaje. Un hash que citan otras fuentes y no está en <commits_git> no se usa (si importa, va a «inconsistencias»). Lo «SIN COMMIT» está escrito pero no commiteado.",
  "- «contexto.meta»: qué cambia para quien usa el sistema cuando el proyecto termine (no el nombre de una fase).",
  "- «arquitectura» cubre TODAS las fases: incluye las piezas construidas en las fases hechas (estado hecho), no solo las de la fase en curso. Una pieza hecha en una fase anterior no puede quedar como pendiente.",
  "- «contexto»: el problema de negocio y la meta del proyecto, con su glosario.",
  "- «repos»: déjalo vacío; el servidor junta los repos de los chats.",
];

/** Commits y cambios sin commit de los repos del proyecto, tal cual git (recolectar), para el prompt. */
export function resumenGit(r) {
  if (!r?.repos?.length) return "";
  return r.repos.map((x) => {
    const wt = r.archivos.filter((a) => a.repo === x.i && a.origen === "wt");
    return [`### ${x.nombre} · rama ${x.rama}${x.base ? ` · desde ${x.base}` : ""}`,
      ...x.commits.map((c) => `- ${c.corto} (${String(c.fecha).slice(0, 10)}) ${c.msg}`),
      x.commits.length ? "" : "- (sin commits desde la base)",
      wt.length ? `- SIN COMMIT: ${wt.length} archivos (${wt.slice(0, 8).map((a) => a.ruta.split("/").pop()).join(", ")}${wt.length > 8 ? "…" : ""})` : "",
    ].filter(Boolean).join("\n");
  }).join("\n\n");
}

export function armarPromptProyecto({ titulo, f, ancla, git = "" }) {
  // la primera regla general («parte del vigente… lo que no se toca se queda igual») no va: aqui se rehace desde las fuentes
  const comunes = REGLAS.filter((r) => !/^- «(repos|ahora)»/.test(r) && !/^- Parte del espacio vigente/.test(r));
  let chats = f.chats.filter((c) => c.e).sort((a, b) => ms(b.last_activity) - ms(a.last_activity)).slice(0, MAX_CHATS).map(resumenChat);
  let hilos = f.hilos.map((h) => `### Hilo ${h.name} (${h.estado})\n${h.md}`);
  const largo = () => f.ficha.length + hilos.join("").length + chats.join("").length;
  while (largo() > MAX_FUENTES && chats.length > 1) chats = chats.slice(0, -1);
  while (largo() > MAX_FUENTES && hilos.length) hilos = hilos.slice(0, -1);
  const reglas = [
    "Devuelve el espacio COMPLETO del proyecto (no solo los cambios) con exactamente este esquema:",
    ESQUEMA,
    "Reglas del espacio del proyecto (mandan sobre las generales):",
    ...REGLAS_PROYECTO,
    ancla ? `- FASES ANCLADAS: usa EXACTAMENTE estos nombres, en este orden, en «plan.pasos»; solo actualiza estado, entrega y evidencia: ${ancla.map((x) => `«${x}»`).join(", ")}.` : "",
    "Reglas generales:",
    ...comunes,
    "- Sin texto fuera del JSON. Sin comentarios.",
  ].filter(Boolean).join("\n");
  return `${reglas}

Proyecto: «${titulo}»

<ficha>
${f.ficha || "(sin ficha)"}
</ficha>

<hilos>
${hilos.join("\n\n") || "(sin hilos)"}
</hilos>
${f.historias.length ? `\n<historias_ado>\n${f.historias.map((h) => `- AB#${h.id}${h.title ? ` ${h.title}` : ""}${h.state ? ` (${h.state})` : ""}`).join("\n")}\n</historias_ado>\n` : ""}
${git ? `
<commits_git>
${git}
</commits_git>
` : ""}
<espacios_de_los_chats>
${chats.join("\n") || "(ningún chat del proyecto tiene espacio todavía)"}
</espacios_de_los_chats>
`;
}

const clave = (t) => String(t ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Conserva objetivo, titulo y fases (nombres y orden) del vigente; toma de la pasada nueva solo estado, entrega y evidencia. */
export function anclarFases(vigente, nuevo) {
  if (!vigente?.plan?.pasos?.length) return nuevo;
  const nuevos = nuevo.plan.pasos, mismoLargo = nuevos.length === vigente.plan.pasos.length;
  const pasos = vigente.plan.pasos.map((p, i) => {
    const m = nuevos.find((q) => clave(q.texto) === clave(p.texto)) ?? (mismoLargo ? nuevos[i] : null);
    return m ? { ...p, estado: m.estado, entrega: m.entrega || p.entrega, evidencia: m.evidencia || p.evidencia, repo: m.repo || p.repo } : p;
  });
  return { ...nuevo, objetivo: vigente.objetivo || nuevo.objetivo, plan: { ...nuevo.plan, titulo: vigente.plan.titulo || nuevo.plan.titulo, pasos } };
}

// ---------- estado ----------
let running = null;                 // { slug, since }
const forzados = new Set();
export const proyectoOcupado = () => !!running;

const fila = (d, slug) => d.prepare("SELECT * FROM agent_project_espacio WHERE slug = ?").get(slug) ?? null;
function guardar(slug, patch) {
  db((d) => {
    d.prepare("INSERT INTO agent_project_espacio (slug) VALUES (?) ON CONFLICT(slug) DO NOTHING").run(slug);
    for (const [k, v] of Object.entries(patch)) d.prepare(`UPDATE agent_project_espacio SET ${k} = ? WHERE slug = ?`).run(v, slug);
  });
}

export function leerProyecto(slug) {
  slug = validSlug(slug);
  return db((d) => {
    const r = fila(d, slug);
    let chats = [];
    try { const p = proyectos().find((x) => x.slug === slug); if (p) chats = fuentes(p).chats.map(({ e, ...c }) => ({ ...c, tiene_espacio: !!e, fase: e?.proyecto?.fase ?? "", linea: e?.ahora?.linea || e?.ahora?.haciendo || "" })); } catch {}
    return {
      on: ESPACIO_ON, activo: !!r?.activo, contenido: parse(r?.contenido), version: r?.version ?? 0, updated_at: r?.updated_at ?? null,
      costo_usd: r?.costo_usd ?? 0, estado: running?.slug === slug ? "actualizando" : forzados.has(slug) ? "en_cola" : r?.estado ?? null,
      error: r?.error ?? null, codigo_at: r?.codigo_at ?? null, codigo_huella: r?.codigo_huella ?? null, titulo: tituloProyecto(slug), chats,
    };
  });
}

export function historialProyecto(slug) {
  slug = validSlug(slug);
  return db((d) => d.prepare("SELECT id, version, motivo, created_at FROM agent_project_espacio_hist WHERE slug = ? ORDER BY id DESC").all(slug));
}

/** Prende o apaga la actualizacion automatica. Prenderlo (o abrirlo la primera vez) pide una pasada. */
export function activarProyecto(slug, on = true) {
  slug = validSlug(slug);
  guardar(slug, { activo: on ? 1 : 0 });
  if (on) pedirProyecto(slug);
  return { ok: true, activo: !!on };
}

export function pedirProyecto(slug) {
  slug = validSlug(slug);
  if (!db((d) => fila(d, slug))) guardar(slug, { activo: 1 });
  forzados.add(slug);
  despertar();
  return { ok: true, en_cola: true };
}

const firma = (c, k) => JSON.stringify(k === "plan" ? (c?.plan?.pasos ?? []).map((p) => p.texto) : [c?.arquitectura?.nodos ?? [], c?.arquitectura?.flujos ?? []]);

function publicar(slug, anterior, nuevo, { costo, huella, fichaHuella }) {
  db((d) => {
    const r = fila(d, slug);
    if (anterior) {
      for (const motivo of ["plan", "arquitectura"]) {
        if (firma(anterior, motivo) !== firma(nuevo, motivo)) {
          d.prepare("INSERT INTO agent_project_espacio_hist (slug, version, motivo, contenido, created_at) VALUES (?, ?, ?, ?, ?)")
            .run(slug, r?.version ?? 0, motivo, JSON.stringify(anterior), nowIso());
        }
      }
      for (const v of d.prepare("SELECT id FROM agent_project_espacio_hist WHERE slug = ? ORDER BY id DESC LIMIT -1 OFFSET ?").all(slug, KEEP_HIST)) {
        d.prepare("DELETE FROM agent_project_espacio_hist WHERE id = ?").run(v.id);
      }
    }
    d.prepare(`UPDATE agent_project_espacio SET contenido = ?, version = ?, updated_at = ?, costo_usd = costo_usd + ?, estado = 'ok', error = NULL,
      retry_at = NULL, huella = ?, ficha_huella = ? WHERE slug = ?`).run(JSON.stringify(nuevo), (r?.version ?? 0) + 1, nowIso(), costo, huella, fichaHuella, slug);
  });
}

async function procesar(p, f, row) {
  const slug = p.slug;
  running = { slug, since: Date.now() };
  guardar(slug, { estado: "actualizando" });
  const vigente = row?.contenido ? normalizar(parse(row.contenido)) : null;
  const ancla = vigente && row.ficha_huella === f.fichaHuella && vigente.plan.pasos.length ? vigente.plan.pasos.map((x) => x.texto) : null;
  let final = vigente;
  try {
    let git = "";
    try { git = resumenGit(await recolectar(f.repos)); } catch {}
    const prompt = armarPromptProyecto({ titulo: p.title, f, ancla, git });
    let costo = 0, res = null;
    for (let intento = 0; intento < 2; intento++) {
      const c = await runClaude(prompt, SYSTEM_PROYECTO, ESFUERZO ? 600_000 : 300_000, { pensar: false, modelo: MODELO, esfuerzo: ESFUERZO });
      if (!c.ok) { res = { error: c.error }; break; }
      costo += c.cost ?? 0;
      res = parsearRespuesta(c.text);
      if (!res.error) break;
    }
    if (res.error) {
      db((d) => d.prepare("UPDATE agent_project_espacio SET estado = 'error', error = ?, retry_at = ?, costo_usd = costo_usd + ? WHERE slug = ?")
        .run(s(res.error, 300), new Date(Date.now() + BACKOFF_MS).toISOString(), costo, slug));
      final = null;
      return;
    }
    if (res.sinCambios && vigente) {
      db((d) => d.prepare("UPDATE agent_project_espacio SET estado = 'ok', error = NULL, retry_at = NULL, huella = ?, ficha_huella = ?, costo_usd = costo_usd + ?, updated_at = ? WHERE slug = ?")
        .run(f.huella, f.fichaHuella, costo, nowIso(), slug));
      return;
    }
    let contenido = normalizar({ ...(res.contenido ?? {}), repos: f.repos, proyecto: null });
    if (ancla) contenido = anclarFases(vigente, contenido);
    publicar(slug, vigente, contenido, { costo, huella: f.huella, fichaHuella: f.fichaHuella });
    final = contenido;
  } catch (e) {
    guardar(slug, { estado: "error", error: s(e.message, 300), retry_at: new Date(Date.now() + BACKOFF_MS).toISOString() });
    final = null;
  } finally {
    try { if (final) await pasadaCodigo(slug, final, p.title, { tabla: "agent_project_espacio", col: "slug", repos: f.repos }); }
    catch (e) { guardar(slug, { error: s(`código: ${e.message}`, 300) }); }
    running = null;
  }
}

/** Una pasada de proyecto si hace falta (la llama el tick de espacio.mjs cuando no hay chats pendientes). */
export async function tickProyectos() {
  if (running || !ESPACIO_ON) return false;
  const filas = db((d) => d.prepare("SELECT * FROM agent_project_espacio").all());
  const activos = filas.filter((r) => r.activo || forzados.has(r.slug));
  if (!activos.length) return false;
  const ps = proyectos({ fresco: forzados.size > 0 });
  const now = Date.now();
  const orden = [...activos].sort((a, b) => forzados.has(b.slug) - forzados.has(a.slug));
  for (const row of orden) {
    const p = ps.find((x) => x.slug === row.slug);
    if (!p) { forzados.delete(row.slug); continue; }
    const forzado = forzados.has(row.slug);
    const f = fuentes(p);
    if (!forzado) {
      if (f.huella === row.huella) continue;
      if (now - ms(row.updated_at) < MIN_INTERVALO || ms(row.retry_at) > now) continue;
    }
    forzados.delete(row.slug);
    await procesar(p, f, row);
    return true;
  }
  return false;
}

/** Lo que la pizarra (pizarra/pizarra.mjs) recibe como `window.DATOS`: el espacio vigente con su código y sus chats. */
export function datosPizarra(slug) {
  slug = validSlug(slug);
  const e = leerProyecto(slug);
  if (!e.contenido) return null;
  const codigo = db((d) => parse(d.prepare("SELECT codigo FROM agent_project_espacio WHERE slug = ?").get(slug)?.codigo)) ?? null;
  return { proyecto: slug, titulo: e.titulo, generado: e.updated_at, version: e.version, contenido: normalizar(e.contenido), codigo, chats: e.chats };
}

// ---------- pagina ----------
const cachePaginas = new Map();

export function paginaProyecto(slug, { hist = null, tema = null } = {}) {
  slug = validSlug(slug);
  const e = leerProyecto(slug);
  let contenido = e.contenido, version = e.version, updated = e.updated_at, codigo = null;
  if (hist != null) {
    const h = db((d) => d.prepare("SELECT * FROM agent_project_espacio_hist WHERE slug = ? AND id = ?").get(slug, Number(hist)));
    if (!h) return null;
    contenido = parse(h.contenido); version = h.version; updated = h.created_at;
  }
  if (!contenido) return null;
  const huella = hist == null ? e.codigo_huella ?? "" : "";
  const chatsKey = e.chats.map((c) => `${c.session_id}:${c.version}:${c.alive ? 1 : 0}`).join(",");
  const key = `${slug}:${version}:${huella}:${hist ?? ""}:${tema ?? ""}:${sha(chatsKey)}`;
  if (cachePaginas.has(key)) return cachePaginas.get(key);
  if (hist == null && huella) codigo = db((d) => parse(d.prepare("SELECT codigo FROM agent_project_espacio WHERE slug = ?").get(slug)?.codigo));
  const meta = { modo: "proyecto", titulo: e.titulo, workspace: `Proyecto · ${e.titulo}`, version, updated_at: updated, costo_usd: hist == null ? e.costo_usd : 0,
    hist: hist != null, codigo_at: hist == null ? e.codigo_at : null, chats: e.chats };
  const html = paginaHtml(normalizar(contenido), codigo, meta, { tema: tema === "light" || tema === "dark" ? tema : null });
  if (cachePaginas.size > 30) cachePaginas.clear();
  cachePaginas.set(key, html);
  return html;
}
