/**
 * Espacio de trabajo de un chat: el estado vivo de lo que se desarrolla en esa sesion (objetivo, en que esta, plan
 * vigente, arquitectura vigente, decisiones, pendientes y datos clave), visible en un modal del panel.
 *
 * Se activa por chat (agent_session_meta.espacio, apagado por defecto). Con el switch prendido, cada TICK_MS se miran
 * esos chats: cuando uno termino su turno (no esta trabajando ni esperando permiso y lleva IDLE_S quieto) y tiene
 * transcripcion nueva, Haiku (misma llamada aislada que el escribano: escriba.runClaude) recibe el espacio vigente y
 * lo nuevo de la conversacion, y devuelve el espacio completo en JSON (o SIN_CAMBIOS). Uno a la vez.
 *
 * El plan del modo plan (ExitPlanMode) no lo resume Haiku: se guarda literal y Haiku solo deriva los pasos y su estado.
 * Primera pasada: solo el ultimo ARRANQUE_BYTES de la transcripcion (y el ultimo plan aprobado de toda ella).
 * Estado: panel.db, tablas agent_session_espacio (vigente) y agent_session_espacio_hist (cambios de plan/arquitectura,
 * ultimos KEEP_HIST). El esquema y su normalizacion viven en contenido.mjs; la pagina la arma pagina.mjs.
 *
 * Pasada de codigo (codigo.mjs): despues de la de estado, si el contenido trae «repos», se leen sus diffs con git; si la
 * huella cambio desde la ultima vez, una segunda llamada a Haiku explica las piezas (agregada, cambiada, quitada…). Se
 * guarda en agent_session_espacio.codigo con su huella; los hunks que muestra la pagina salen tal cual de git.
 */
import fs from "node:fs";
import { ESCRIBA } from "../config.mjs";
import { collectSessions, openSessionsDb } from "../core.mjs";
import { readDelta, runClaude } from "../flujos/escriba.mjs";
import { ESQUEMA, MAX_PLAN, REGLAS, normalizar } from "./contenido.mjs";
import { SYSTEM_CODIGO, armarPromptCodigo, extractoDiffs, normalizarCodigo, recolectar } from "./codigo.mjs";
import { paginaHtml } from "./pagina.mjs";
import { proyectoDeSesion, proyectoOcupado, tickProyectos, tituloProyecto } from "./proyecto.mjs";

export { normalizar };
export { mdHtml, disponer } from "./pagina.mjs";

/** Encendido si el escribano lo esta (usa su CLI y su carpeta vacia); PANEL_ESPACIO=0/1 lo fuerza. */
export const ESPACIO_ON = process.env.PANEL_ESPACIO ? !/^(0|false|no|off)$/i.test(process.env.PANEL_ESPACIO) : ESCRIBA.on;
const TICK_MS = 20_000, IDLE_S = 30, MIN_BYTES = 400, BACKOFF_MS = 5 * 60_000, KEEP_HIST = 10;
const ARRANQUE_BYTES = 600_000, MAX_TEXTO = 60_000;
const BUSY = new Set(["trabajando", "necesita_input"]);

const DDL = `
CREATE TABLE IF NOT EXISTS agent_session_espacio (
  session_id TEXT PRIMARY KEY,
  contenido  TEXT,                 -- JSON normalizado (ver normalizar)
  offset     INTEGER,              -- bytes de la transcripcion ya leidos
  version    INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  costo_usd  REAL NOT NULL DEFAULT 0,
  estado     TEXT,                 -- actualizando | ok | error
  error      TEXT,
  retry_at   TEXT,
  codigo     TEXT,                 -- JSON de la pasada de codigo (codigo.mjs)
  codigo_huella TEXT,
  codigo_at  TEXT
);
CREATE TABLE IF NOT EXISTS agent_session_espacio_hist (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  version    INTEGER,
  motivo     TEXT,                 -- plan | arquitectura
  contenido  TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_espacio_hist ON agent_session_espacio_hist(session_id, id DESC);`;

const nowIso = () => new Date().toISOString();
const ms = (t) => (t ? new Date(t).getTime() || 0 : 0);
const validSid = (sid) => { if (!/^[0-9a-f-]{36}$/i.test(sid)) throw new Error("session_id inválido"); return sid.toLowerCase(); };

let migrado = false;
export function conDb(fn) {
  const db = openSessionsDb();
  try {
    db.exec(DDL);
    if (!migrado) {
      const cols = new Set(db.prepare("PRAGMA table_info(agent_session_espacio)").all().map((c) => c.name));
      for (const [c, t] of [["codigo", "TEXT"], ["codigo_huella", "TEXT"], ["codigo_at", "TEXT"]]) if (!cols.has(c)) db.exec(`ALTER TABLE agent_session_espacio ADD COLUMN ${c} ${t}`);
      migrado = true;
    }
    return fn(db);
  } finally { db.close(); }
}

const s = (v, n) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** Respuesta de Haiku -> { sinCambios } | { contenido } | { error }. Acepta el JSON envuelto en ``` o con texto alrededor. */
export function parsearRespuesta(text) {
  const t = String(text ?? "").trim();
  if (/^SIN_CAMBIOS\b/.test(t)) return { sinCambios: true };
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  if (i < 0 || j <= i) return { error: "la respuesta no trae JSON" };
  try {
    const o = JSON.parse(t.slice(i, j + 1));
    if (!o || typeof o !== "object" || Array.isArray(o)) return { error: "el JSON no es un objeto" };
    return { contenido: normalizar(o) };
  } catch (e) { return { error: `JSON inválido: ${e.message}` }; }
}

// ---------- plan del modo plan (literal) ----------
/**
 * Ultimo plan de ExitPlanMode entre los bytes [desde, hasta) de la transcripcion que no fue rechazado.
 * Devuelve { texto, at } o null. Lee solo las lineas que mencionan ExitPlanMode o traen su resultado.
 */
export function planEnTranscripcion(file, desde = 0, hasta = null) {
  let buf;
  try {
    const size = fs.statSync(file).size, fin = Math.min(hasta ?? size, size);
    if (fin <= desde) return null;
    const fd = fs.openSync(file, "r");
    try { buf = Buffer.alloc(fin - desde); fs.readSync(fd, buf, 0, buf.length, desde); } finally { fs.closeSync(fd); }
  } catch { return null; }
  const txt = buf.toString("utf8");
  if (!txt.includes("ExitPlanMode")) return null;
  const planes = new Map();   // tool_use_id -> { texto, at, rechazado }
  for (const line of txt.split("\n")) {
    if (!line.includes("ExitPlanMode") && !line.includes("tool_result")) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const c = o.message?.content;
    if (!Array.isArray(c)) continue;
    for (const x of c) {
      if (x?.type === "tool_use" && x.name === "ExitPlanMode" && typeof x.input?.plan === "string" && x.input.plan.trim()) {
        planes.set(x.id, { texto: x.input.plan.trim().slice(0, MAX_PLAN), at: o.timestamp ?? null, rechazado: false });
      } else if (x?.type === "tool_result" && planes.has(x.tool_use_id) && x.is_error) {
        planes.get(x.tool_use_id).rechazado = true;
      }
    }
  }
  const vivos = [...planes.values()].filter((p) => !p.rechazado);
  return vivos.at(-1) ?? null;
}

// ---------- prompt ----------
const SYSTEM = `Mantienes el «espacio de trabajo» de UN chat entre un usuario y Claude Code: el estado vivo de lo que se desarrolla en ese chat. Escribes en español, conciso y con datos literales (IDs, commits, ramas, rutas, cifras tal cual). Nunca inventas ni deduces lo que no está escrito. Respondes solo con un objeto JSON válido o con la palabra SIN_CAMBIOS.`;

export function armarPrompt({ titulo, cwd, vigente, plan, todos, delta, primera, rehacer, proyecto }) {
  const reglas = [
    "Devuelve el espacio COMPLETO actualizado (no solo los cambios) con exactamente este esquema:",
    ESQUEMA,
    "Reglas:",
    plan
      ? "- Hay un PLAN APROBADO en modo plan (abajo, literal). No lo reescribas: deriva de él «plan.pasos» (hasta 12, en su orden) y marca el estado de cada paso según lo que muestra la conversación. «plan.titulo» sale de su título."
      : "- «plan»: el último plan que el usuario aprobó o que Claude adoptó y está siguiendo. Si el plan cambió, REEMPLAZA los pasos por los del plan nuevo (no mezcles planes). Si no hay plan, pasos vacíos.",
    ...REGLAS,
    ...(proyecto ? [
      `- Este chat es parte del proyecto «${proyecto.titulo}». El proyecto completo (objetivo global, fases, arquitectura, historia, mediciones y riesgos) vive en su propio espacio: aquí va SOLO lo que hace este chat. «objetivo» = qué busca este chat dentro del proyecto. Deja vacíos «contexto», «arquitectura», «historia», «mediciones» y «riesgos». «plan.pasos» = los pasos de este chat, no las fases del proyecto.`,
      proyecto.fases?.length
        ? `- Agrega «fase_proyecto»: la fase del proyecto que avanza este chat, copiada EXACTA de esta lista (vacío si ninguna): ${proyecto.fases.map((f) => `«${f}»`).join(", ")}.`
        : "- Agrega «fase_proyecto»: el nombre corto de la fase del proyecto que avanza este chat (vacío si no se sabe).",
    ] : []),
    rehacer
      ? "- El espacio vigente está en un formato anterior: REHAZLO COMPLETO con el esquema de arriba (grupos, estados, historia, mediciones, riesgos, repos…), usando el vigente solo como referencia. No respondas SIN_CAMBIOS."
      : "- Si nada de lo nuevo cambia el espacio, responde solo: SIN_CAMBIOS",
    "- Sin texto fuera del JSON. Sin comentarios.",
  ].join("\n");
  return `${reglas}

Chat: «${titulo ?? "(sin título)"}» · carpeta: ${cwd ?? "?"}${primera ? " · primera pasada: la conversación de abajo es solo su tramo más reciente" : ""}

<espacio_vigente>
${vigente ? JSON.stringify({ ...vigente, plan: { titulo: vigente.plan?.titulo ?? "", pasos: vigente.plan?.pasos ?? [] } }, null, 1) : "(vacío: es la primera pasada)"}
</espacio_vigente>
${plan ? `\n<plan_aprobado>\n${plan.texto}\n</plan_aprobado>\n` : ""}${todos?.length ? `\n<tareas_de_claude>\n${todos.map((t) => `- [${t.status ?? "?"}] ${t.content ?? t.activeForm ?? ""}`).join("\n")}\n</tareas_de_claude>\n` : ""}
<conversacion_nueva>
${delta || "(sin texto nuevo)"}
</conversacion_nueva>`;
}

/**
 * La fase que Haiku dice que avanza el chat, llevada a un nombre exacto de la lista del proyecto. Si viene compuesta
 * («Fase 3 … | Fase 4 …»), manda la ultima parte que calce; se calza por nombre o por su numero («Fase 4»).
 */
export function faseDeLista(fase, fases = []) {
  const t = String(fase ?? "").trim();
  if (!t || !fases?.length || fases.includes(t)) return t;
  const k = (x) => String(x).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const num = (x) => /fase\s*(\d+[a-z]?)/i.exec(x)?.[1]?.toLowerCase() ?? null;
  for (const parte of t.split(/\s*[|;,/]\s*|\s+y\s+/).reverse()) {
    const exacta = fases.find((f) => k(f) === k(parte));
    if (exacta) return exacta;
    const n = num(parte);
    const porNum = n && (fases.find((f) => num(f) === n) ?? fases.find((f) => num(f)?.startsWith(n)));
    if (porNum) return porNum;
  }
  return t;
}

/** Chat de un proyecto: lo global (contexto, plano, historia, mediciones, riesgos) se vacia y la fase queda exacta. */
export function acotar(base, proyecto, vigente = null) {
  return {
    contexto: {}, arquitectura: {}, historia: {}, mediciones: {}, riesgos: [],
    proyecto: { slug: proyecto.slug, fase: faseDeLista(base.fase_proyecto ?? base.proyecto?.fase ?? vigente?.proyecto?.fase ?? "", proyecto.fases) },
  };
}

// ---------- persistencia ----------
const fila = (db, sid) => db.prepare("SELECT * FROM agent_session_espacio WHERE session_id = ?").get(sid) ?? null;
const parse = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };

/** Estado del espacio de un chat para el front: { activo, contenido, version, updated_at, costo_usd, estado, error, offset }. */
export function leerEspacio(sid) {
  sid = validSid(sid);
  return conDb((db) => {
    const r = fila(db, sid);
    const m = db.prepare("SELECT espacio FROM agent_session_meta WHERE session_id = ?").get(sid);
    return {
      on: ESPACIO_ON, activo: !!m?.espacio, contenido: parse(r?.contenido), version: r?.version ?? 0, updated_at: r?.updated_at ?? null,
      costo_usd: r?.costo_usd ?? 0, estado: running?.sid === sid ? "actualizando" : forzados.has(sid) ? "en_cola" : r?.estado ?? null,
      error: r?.error ?? null, retry_at: r?.retry_at ?? null,
      codigo_at: r?.codigo_at ?? null, codigo_huella: r?.codigo_huella ?? null,
    };
  });
}

export function historial(sid) {
  sid = validSid(sid);
  return conDb((db) => db.prepare("SELECT id, version, motivo, created_at FROM agent_session_espacio_hist WHERE session_id = ? ORDER BY id DESC").all(sid));
}

function guardar(sid, patch) {
  conDb((db) => {
    db.prepare("INSERT INTO agent_session_espacio (session_id) VALUES (?) ON CONFLICT(session_id) DO NOTHING").run(sid);
    for (const [k, v] of Object.entries(patch)) db.prepare(`UPDATE agent_session_espacio SET ${k} = ? WHERE session_id = ?`).run(v, sid);
  });
}

const firma = (c, k) => JSON.stringify(k === "plan" ? [c?.plan?.texto ?? "", (c?.plan?.pasos ?? []).map((p) => p.texto)] : [c?.arquitectura?.nodos ?? [], c?.arquitectura?.flujos ?? []]);

/** Guarda el contenido nuevo; si cambio el plan o la arquitectura, deja copia del anterior en el historial. */
function publicar(sid, anterior, nuevo, { offset, costo }) {
  conDb((db) => {
    const r = fila(db, sid);
    const version = (r?.version ?? 0) + 1;
    if (anterior) {
      for (const motivo of ["plan", "arquitectura"]) {
        if (firma(anterior, motivo) !== firma(nuevo, motivo)) {
          db.prepare("INSERT INTO agent_session_espacio_hist (session_id, version, motivo, contenido, created_at) VALUES (?, ?, ?, ?, ?)")
            .run(sid, r?.version ?? 0, motivo, JSON.stringify(anterior), nowIso());
        }
      }
      const viejos = db.prepare("SELECT id FROM agent_session_espacio_hist WHERE session_id = ? ORDER BY id DESC LIMIT -1 OFFSET ?").all(sid, KEEP_HIST);
      for (const v of viejos) db.prepare("DELETE FROM agent_session_espacio_hist WHERE id = ?").run(v.id);
    }
    db.prepare(`INSERT INTO agent_session_espacio (session_id, contenido, offset, version, updated_at, costo_usd, estado, error, retry_at)
      VALUES (?, ?, ?, ?, ?, ?, 'ok', NULL, NULL)
      ON CONFLICT(session_id) DO UPDATE SET contenido = excluded.contenido, offset = excluded.offset, version = excluded.version,
        updated_at = excluded.updated_at, costo_usd = agent_session_espacio.costo_usd + ?, estado = 'ok', error = NULL, retry_at = NULL`)
      .run(sid, JSON.stringify(nuevo), offset, version, nowIso(), costo, costo);
  });
}

// ---------- actualizador ----------
let running = null;            // { sid, since }
const forzados = new Set();    // «Actualizar ahora» o recien activado

export function pedirActualizacion(sid) {
  sid = validSid(sid);
  forzados.add(sid);
  setTimeout(tick, 50);
  return { ok: true, en_cola: true };
}

/** Lee lo nuevo de la transcripcion desde `offset` (o el tramo reciente en la primera pasada). */
function leerNuevo(file, offset) {
  const size = fs.statSync(file).size;
  const primera = offset == null;
  let off = primera ? Math.max(0, size - ARRANQUE_BYTES) : offset, texto = "";
  for (let i = 0; i < 400 && off < size; i++) {
    const d = readDelta(file, off);
    if (d.next <= off) break;
    texto = (texto ? `${texto}\n` : "") + d.text;
    off = d.next;
    if (!primera && texto.length > MAX_TEXTO) break;           // el resto, en la proxima pasada
    if (primera && texto.length > MAX_TEXTO) texto = texto.slice(-MAX_TEXTO);
  }
  return { texto, next: off, size, primera };
}

/**
 * Pasada de codigo: diffs de `repos` (por defecto contenido.repos); Haiku solo si la huella cambio. Devuelve el costo (US$).
 * La usa tambien el espacio del proyecto (proyecto.mjs) con su tabla y la union de los repos de sus chats.
 */
export async function pasadaCodigo(sid, contenido, titulo, { tabla = "agent_session_espacio", col = "session_id", repos = contenido?.repos ?? [] } = {}) {
  if (!repos.length) return 0;
  const r = await recolectar(repos);
  const prev = conDb((db) => db.prepare(`SELECT codigo_huella FROM ${tabla} WHERE ${col} = ?`).get(sid));
  if (!r) return 0;
  if (prev?.codigo_huella === r.huella) return 0;
  const prompt = armarPromptCodigo({ titulo, extracto: extractoDiffs(r), vigente: contenido });
  let costo = 0, cod = null, error = null;
  for (let intento = 0; intento < 2 && !cod; intento++) {
    const c = await runClaude(prompt, SYSTEM_CODIGO, 300_000, { pensar: false });
    if (!c.ok) { error = c.error; break; }
    costo += c.cost ?? 0;
    const t = String(c.text ?? ""), a = t.indexOf("{"), b = t.lastIndexOf("}");
    try { cod = a >= 0 && b > a ? normalizarCodigo(JSON.parse(t.slice(a, b + 1)), r) : null; } catch (e) { error = `JSON inválido: ${e.message}`; }
    if (!cod && !error) error = "la respuesta no trae JSON";
  }
  conDb((db) => {
    if (cod) {
      db.prepare(`UPDATE ${tabla} SET codigo = ?, codigo_huella = ?, codigo_at = ?, costo_usd = costo_usd + ? WHERE ${col} = ?`)
        .run(JSON.stringify(cod), r.huella, nowIso(), costo, sid);
    } else {
      db.prepare(`UPDATE ${tabla} SET costo_usd = costo_usd + ?, error = ? WHERE ${col} = ?`).run(costo, s(`código: ${error ?? "sin respuesta"}`, 300), sid);
    }
  });
  return costo;
}

async function procesar(r) {
  const sid = r.session_id;
  const prev = conDb((db) => fila(db, sid));
  const vigente = parse(prev?.contenido);
  const proyecto = proyectoDeSesion(sid);
  // contenido v1, o un chat que paso a ser de un proyecto: se rehace completo con el esquema vigente (acotado al chat)
  const rehacer = !!vigente && (!("repos" in vigente) || (!!proyecto && !vigente.proyecto?.slug));
  running = { sid, since: Date.now() };
  guardar(sid, { estado: "actualizando" });
  let final = vigente;
  try {
    const nuevo = leerNuevo(r.transcript_path, rehacer ? null : prev?.offset ?? null);
    const planNuevo = planEnTranscripcion(r.transcript_path, nuevo.primera ? 0 : prev.offset, nuevo.next);
    const plan = planNuevo ?? (vigente?.plan?.texto ? { texto: vigente.plan.texto, at: vigente.plan.plan_at } : null);
    if (!nuevo.texto.trim() && !planNuevo && vigente && !rehacer) {
      // nada nuevo que leer; si el chat es de un proyecto, igual se acota lo guardado (sin Haiku, sin costo)
      const acotado = proyecto ? normalizar({ ...vigente, ...acotar(vigente, proyecto, vigente) }) : null;
      if (acotado && JSON.stringify(acotado) !== JSON.stringify(normalizar(vigente))) { publicar(sid, vigente, acotado, { offset: nuevo.next, costo: 0 }); final = acotado; }
      else guardar(sid, { offset: nuevo.next, estado: "ok" });
      return;
    }
    const prompt = armarPrompt({ titulo: r.title, cwd: r.cwd, vigente, plan, todos: r.todos, delta: nuevo.texto, primera: nuevo.primera, rehacer, proyecto });
    let costo = 0, res = null;
    for (let intento = 0; intento < 2; intento++) {
      const c = await runClaude(prompt, SYSTEM, 300_000, { pensar: false });
      if (!c.ok) { res = { error: c.error }; break; }
      costo += c.cost ?? 0;
      res = parsearRespuesta(c.text);
      if (rehacer && res.sinCambios) res = { error: "respondió SIN_CAMBIOS a un espacio en formato anterior" };
      if (!res.error) break;
    }
    if (res.error) {
      conDb((db) => db.prepare("UPDATE agent_session_espacio SET estado = 'error', error = ?, retry_at = ?, costo_usd = costo_usd + ? WHERE session_id = ?")
        .run(s(res.error, 300), new Date(Date.now() + BACKOFF_MS).toISOString(), costo, sid));
      final = null;
      return;
    }
    if (res.sinCambios && !planNuevo && vigente) {
      conDb((db) => db.prepare("UPDATE agent_session_espacio SET offset = ?, estado = 'ok', error = NULL, retry_at = NULL, costo_usd = costo_usd + ? WHERE session_id = ?")
        .run(nuevo.next, costo, sid));
      return;
    }
    const base = res.sinCambios ? vigente ?? normalizar({}) : res.contenido;
    const contenido = normalizar({ ...base, plan: { ...base.plan, texto: plan?.texto ?? "", plan_at: plan?.at ?? null },
      ...(proyecto ? acotar(base, proyecto, vigente) : {}) });
    publicar(sid, vigente, contenido, { offset: nuevo.next, costo });
    final = contenido;
  } catch (e) {
    guardar(sid, { estado: "error", error: s(e.message, 300), retry_at: new Date(Date.now() + BACKOFF_MS).toISOString() });
    final = null;
  } finally {
    try { if (final) await pasadaCodigo(sid, normalizar(final), r.title); }
    catch (e) { guardar(sid, { error: s(`código: ${e.message}`, 300) }); }
    running = null;
  }
}

let ticking = false;
export function despertar() { setTimeout(tick, 50); }
async function tick() {
  if (running || ticking || proyectoOcupado()) return;
  ticking = true;
  try {
    const rows = collectSessions({ hours: 24 * 14, includeArchived: true }).sessions.filter((r) => r.espacio && r.transcript_path);
    const estados = conDb((db) => new Map(db.prepare("SELECT session_id, offset, retry_at FROM agent_session_espacio").all().map((e) => [e.session_id, e])));
    const now = Date.now();
    const cands = rows.filter((r) => {
      const e = estados.get(r.session_id);
      let size = 0; try { size = fs.statSync(r.transcript_path).size; } catch { return false; }
      if (forzados.has(r.session_id)) return true;
      if (size - (e?.offset ?? 0) < MIN_BYTES && e?.offset != null) return false;
      if (ms(e?.retry_at) > now) return false;
      if (BUSY.has(r.state)) return false;
      return now - ms(r.last_activity) >= IDLE_S * 1000;
    }).sort((a, b) => (forzados.has(b.session_id) - forzados.has(a.session_id)) || ms(a.last_activity) - ms(b.last_activity));
    for (const sid of forzados) if (!rows.some((r) => r.session_id === sid)) forzados.delete(sid);   // ya no tiene switch
    const r = cands[0];
    if (!r) { ticking = false; await tickProyectos(); return; }   // sin chats pendientes: los espacios de proyecto
    forzados.delete(r.session_id);
    ticking = false;
    await procesar(r);
  } catch (e) {
    console.error(`[${nowIso()}] espacio de trabajo:`, e?.message ?? e);
  } finally {
    ticking = false;
  }
}

let timer = null;
export function startEspacio() {
  if (!ESPACIO_ON || timer) return;
  conDb(() => {});
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
}

// ---------- pagina ----------
const cachePaginas = new Map();   // `${sid}:${version}:${huella}:${hist}:${titulo}:${tema}` -> html

/** Pagina HTML del espacio (vigente o una version del historial; esta ultima sin la seccion de codigo). */
export function paginaEspacio(sid, { hist = null, titulo = null, workspace = null, tema = null } = {}) {
  sid = validSid(sid);
  const e = leerEspacio(sid);
  let contenido = e.contenido, version = e.version, updated = e.updated_at, codigo = null;
  if (hist != null) {
    const h = conDb((db) => db.prepare("SELECT * FROM agent_session_espacio_hist WHERE session_id = ? AND id = ?").get(sid, Number(hist)));
    if (!h) return null;
    contenido = parse(h.contenido); version = h.version; updated = h.created_at;
  }
  if (!contenido) return null;
  const huella = hist == null ? e.codigo_huella ?? "" : "";
  const key = `${sid}:${version}:${huella}:${hist ?? ""}:${titulo ?? ""}:${tema ?? ""}`;
  if (cachePaginas.has(key)) return cachePaginas.get(key);
  if (hist == null && huella) codigo = conDb((db) => parse(db.prepare("SELECT codigo FROM agent_session_espacio WHERE session_id = ?").get(sid)?.codigo));
  const c = normalizar(contenido);
  const proyecto = c.proyecto.slug ? { slug: c.proyecto.slug, titulo: tituloProyecto(c.proyecto.slug), fase: c.proyecto.fase,
    url: `/api/flujos/${encodeURIComponent(c.proyecto.slug)}/espacio/pagina${tema ? `?tema=${encodeURIComponent(tema)}` : ""}` } : null;
  const meta = { modo: "chat", proyecto, titulo, workspace, version, updated_at: updated, costo_usd: hist == null ? e.costo_usd : 0, hist: hist != null, codigo_at: hist == null ? e.codigo_at : null };
  const html = paginaHtml(c, codigo, meta, { tema: tema === "light" || tema === "dark" ? tema : null });
  if (cachePaginas.size > 50) cachePaginas.clear();
  cachePaginas.set(key, html);
  return html;
}
