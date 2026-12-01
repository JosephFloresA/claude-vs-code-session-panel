/**
 * «sueltos»: índice de los chats que no pertenecen a ningún proyecto, para encontrarlos cuando son muchos.
 *
 *   flujos/sueltos/hilos/indice.md   una fila por chat (fecha, chat, repo, tema, resumen). Se arma en codigo desde el
 *                                    estado; el tema y el resumen de cada chat los escribe Haiku (una llamada por chat
 *                                    con algo nuevo, cuando lleva IDLE_S sin actividad o ya se cerro).
 *   flujos/sueltos/ficha.md          el mapa: los chats agrupados por tema y los grupos que parecen un proyecto
 *                                    (Haiku, desde el indice; como mucho cada FICHA_CADA_MS). Si falla, agrupa por repo.
 *
 * Que es suelto lo decide modelo.listFlujos (lo que ningun proyecto tomo, salvo incógnito). Al asignar un chat a un
 * proyecto desde el panel sale del indice en la proxima pasada. La primera vez se siembran tambien los chats viejos
 * (fuera de la ventana de 7 dias) que no son de ningun proyecto.
 *
 * Corre dentro del ciclo del escribano (escriba.mjs), solo cuando no hay un hilo por resumir.
 * Estado: <flujos>/.sueltos.json
 */
import fs from "node:fs";
import path from "node:path";
import { CLAUDE_HOME } from "../config.mjs";
import { collectSessions, openUrl } from "../core.mjs";
import { FLUJOS_DIR, SUELTOS, listFlujos, mapaAsignadas } from "./modelo.mjs";
import { writeArchivosEscriba } from "./cambios.mjs";

const STATE_FILE = path.join(FLUJOS_DIR, ".sueltos.json");
const IDLE_S = 300, MIN_BYTES = 400, BACKOFF_MS = 10 * 60_000, MAX_CONV = 30_000, FICHA_CADA_MS = 10 * 60_000, MAPA_MAX = 3200;
const BUSY = new Set(["trabajando", "necesita_input"]);
const SIN_RESUMIR = "(sin resumir)";

let state = cargar();
function cargar() {
  try { const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); if (s?.items) return s; } catch { /* nuevo */ }
  return { items: {}, antiguos: null, ficha_at: 0, ficha_firma: null, indice_firma: null };
}
function guardar() {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

const clip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const celda = (s) => clip(s, 400).replace(/\|/g, "/");
const dia = (iso) => String(iso ?? "").slice(0, 10) || "—";
const hoy = () => new Date().toLocaleString("sv-SE", { timeZone: "America/Santiago" }).slice(0, 16);
const firma = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return String(h); };

// ---------- armado (puro, probado en test/sueltos.test.mjs) ----------

/** Filas del indice, de la mas reciente a la mas antigua. */
export function armarIndice(items, fecha = hoy()) {
  const filas = Object.entries(items).sort(([, a], [, b]) => String(b.fecha ?? "").localeCompare(String(a.fecha ?? "")));
  return `# Hilo: indice

- **Qué es:** un chat por fila, los que no son de ningún proyecto. Lo mantiene el escribano; no editar a mano.
- **Actualizado:** ${fecha} · **Chats:** ${filas.length}
- **Para sacar un chat de aquí:** asígnalo a un proyecto desde el panel.

| Fecha | Chat | Repo | Tema | Resumen |
|---|---|---|---|---|
${filas.map(([sid, it]) => `| ${dia(it.fecha)} | \`${sid.slice(0, 8)}\` | ${celda(it.repo ?? "—")} | ${celda(it.tema ?? SIN_RESUMIR)} | ${celda(it.resumen ?? it.titulo ?? "")} |`).join("\n")}
`;
}

/** Mapa de respaldo (sin modelo): por repo. */
export function mapaPorRepo(items) {
  const grupos = new Map();
  for (const [sid, it] of Object.entries(items)) {
    const k = it.repo || "(sin repo)";
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push([sid, it]);
  }
  const lineas = [...grupos].sort((a, b) => b[1].length - a[1].length).map(([repo, xs]) =>
    `- **${repo}** (${xs.length}): ${clip([...new Set(xs.map(([, it]) => it.tema).filter((t) => t && t !== SIN_RESUMIR))].join(", ") || "sin resumir", 140)} — ${xs.map(([sid]) => `\`${sid.slice(0, 8)}\``).join(", ")}`);
  return `## Mapa por tema\n${lineas.join("\n") || "- (ninguno)"}\n\n## Posibles proyectos\n- (sin calcular: el mapa por tema no está disponible, va agrupado por repo)`;
}

/** Asegura que todo chat aparezca en el mapa (lo que el modelo omitio va a «Sin agrupar»). */
export function completarMapa(mapa, items) {
  const falta = Object.keys(items).map((s) => s.slice(0, 8)).filter((id) => !mapa.includes(id));
  if (!falta.length) return mapa;
  const i = mapa.indexOf("## Posibles proyectos");
  const linea = `- **Sin agrupar** (${falta.length}): ${falta.map((x) => `\`${x}\``).join(", ")}\n`;
  return i < 0 ? `${mapa.trimEnd()}\n${linea}` : `${mapa.slice(0, i).trimEnd()}\n${linea}\n${mapa.slice(i)}`;
}

/** Quita del mapa los chats que ya no estan en el indice (y los grupos que quedan vacios). */
export function podarMapa(mapa, items) {
  const ids = new Set(Object.keys(items).map((s) => s.slice(0, 8)));
  return mapa.split("\n").map((l) => {
    const tiene = [...l.matchAll(/`([0-9a-f]{8})`/g)].map((m) => m[1]);
    if (!tiene.length) return l;
    const quedan = tiene.filter((x) => ids.has(x));
    if (!quedan.length) return null;
    if (quedan.length === tiene.length) return l;
    return l.replace(/(`[0-9a-f]{8}`(, )?)+\s*$/, quedan.map((x) => `\`${x}\``).join(", ")).replace(/\(\d+\)/, `(${quedan.length})`);
  }).filter((l) => l !== null).join("\n");
}

export function armarFicha(items, mapa, fecha = hoy()) {
  const xs = Object.values(items);
  const fechas = xs.map((it) => dia(it.fecha)).filter((f) => f !== "—").sort();
  const pend = xs.filter((it) => !it.tema || it.tema === SIN_RESUMIR).length;
  return `# Ficha · Chats sueltos

> Índice de los chats que no pertenecen a ningún proyecto, para encontrarlos. **Lo mantiene el escribano; no editar a mano.**
> Actualizada: ${fecha} (escribano de sueltos, ${xs.length} chats).

## Objetivo
Encontrar rápido cualquier chat sin proyecto. El detalle de cada uno está en [hilos/indice.md](hilos/indice.md). Para moverlo a un proyecto, asígnalo desde el panel: sale de aquí solo. Los chats incógnito no aparecen.

## Estado actual
**${xs.length} chats sueltos**${fechas.length ? ` entre ${fechas[0]} y ${fechas.at(-1)}` : ""}.${pend ? ` ${pend} por resumir.` : ""}

${mapa.trim()}

## En curso / reservas
- (vacío) Este proyecto no lleva reservas.

## Hilos
| Hilo | Sesión | Estado | Bitácora |
|---|---|---|---|
| indice | — | ${xs.length} chats, uno por fila | [hilos/indice.md](hilos/indice.md) |
`;
}

/** Respuesta de Haiku para un chat -> { tema, resumen } | "SIN_CAMBIOS" | null. */
export function leerLinea(out) {
  const t = String(out ?? "").trim();
  if (t === "SIN_CAMBIOS") return t;
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const tema = clip(j.tema, 60), resumen = clip(j.resumen, 220);
    return tema && resumen ? { tema, resumen } : null;
  } catch { return null; }
}

/** Chats con algo nuevo y quietos (o cerrados), el mas reciente primero. */
export function listos(items, ahora = Date.now()) {
  return Object.entries(items).filter(([, it]) => {
    if ((it.size ?? 0) - (it.offset ?? 0) < MIN_BYTES || (it.retry_at && ahora < it.retry_at)) return false;
    if (!it.alive) return true;
    return !BUSY.has(it.state) && (ahora - (Date.parse(it.last_activity ?? 0) || 0)) / 1000 >= IDLE_S;
  }).sort(([, a], [, b]) => String(b.last_activity ?? "").localeCompare(String(a.last_activity ?? "")));
}

// ---------- prompts ----------
const SYSTEM_LINEA = "Eres el escribano de un indice de chats de trabajo. Describes cada chat en una linea para poder encontrarlo despues. Espanol, datos literales, nunca inventas.";
const SYSTEM_MAPA = "Eres el escribano de un indice de chats de trabajo. Agrupas los chats por tema para que una persona encuentre uno rapido. Espanol, datos literales, nunca inventas.";

function promptLinea(sid, it, conv) {
  return `Chat ${sid.slice(0, 8)} · repo ${it.repo ?? "—"} · ${dia(it.fecha)}
Tema y resumen actuales: ${it.tema && it.tema !== SIN_RESUMIR ? `${it.tema} — ${it.resumen}` : "(ninguno)"}

REGLAS
1. Responde SOLO una linea JSON: {"tema": "...", "resumen": "..."}
2. tema: de 2 a 6 palabras sobre lo que se trabajo (no "consulta" ni "chat"). resumen: maximo 200 caracteres: que se pidio y que se hizo o concluyo, con nombres literales (repos, archivos, IDs, URLs).
3. Si lo nuevo no cambia el tema ni el resumen actuales, responde exactamente: SIN_CAMBIOS

<primer_mensaje>
${clip(it.first_prompt, 1500)}
</primer_mensaje>

<conversacion>
${conv}
</conversacion>`;
}

function promptMapa(items) {
  const filas = Object.entries(items).map(([sid, it]) => `${dia(it.fecha)} | ${sid.slice(0, 8)} | ${it.repo ?? "—"} | ${it.tema ?? SIN_RESUMIR} | ${clip(it.resumen ?? it.titulo, 160)}`);
  return `Indice de ${filas.length} chats sueltos (fecha | chat | repo | tema | resumen):
${filas.join("\n")}

REGLAS
1. Responde SOLO markdown con exactamente dos secciones, en este orden: "## Mapa por tema" y "## Posibles proyectos".
2. Mapa por tema: agrupa los chats por tema de trabajo (no por fecha ni por repo). Una linea por grupo: - **<Grupo>** (<n>): <de que trata, maximo 120 caracteres> — \`id8\`, \`id8\`. Cada chat va en un solo grupo; los que no encajan, en **Varios**. Los grupos con mas chats primero.
3. Posibles proyectos: grupos de 3 o mas chats que parecen una misma linea de trabajo, uno por linea: - <nombre-sugerido-en-kebab-case>: <por que, una frase>. Si no hay, - (ninguno)
4. Maximo ${MAPA_MAX - 200} caracteres en total.`;
}

// ---------- ciclo ----------
const transcripcionesDe = () => {
  const out = [];
  const root = path.join(CLAUDE_HOME, "projects");
  let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const d of dirs) {
    let fs_ = []; try { fs_ = fs.readdirSync(path.join(root, d.name)); } catch { continue; }
    for (const f of fs_) if (/^[0-9a-f-]{36}\.jsonl$/i.test(f)) out.push(f.slice(0, 36).toLowerCase());
  }
  return out;
};

function datos(s) {
  return { transcript: s.transcript_path ?? null, fecha: s.last_activity ?? null, repo: s.workspace ?? null, titulo: clip(s.title, 120),
    first_prompt: clip(s.first_prompt, 1500), alive: !!s.pid, state: s.state, last_activity: s.last_activity ?? null };
}
const tam = (f) => { try { return fs.statSync(f).size; } catch { return null; } };

/** Crea flujos/sueltos si falta (ficha e indice vacios). */
export function asegurarSueltos() {
  if (fs.existsSync(path.join(FLUJOS_DIR, SUELTOS, "ficha.md"))) return false;
  writeArchivosEscriba(SUELTOS, [{ rel: "ficha.md", text: armarFicha({}, "## Mapa por tema\n- (ninguno)\n\n## Posibles proyectos\n- (ninguno)") },
    { rel: "hilos/indice.md", text: armarIndice({}) }], "crear_proyecto", "chats sueltos (índice de los chats sin proyecto)");
  return true;
}

/** Primera vez: siembra los chats viejos (fuera de la ventana) que no son de ningun proyecto. */
function sembrarAntiguos(recientes) {
  const ya = new Set(recientes.map((s) => s.session_id));
  const ids = transcripcionesDe().filter((id) => !ya.has(id));
  const rows = ids.length ? collectSessions({ only: ids, includeArchived: true }).sessions : [];
  const sp = listFlujos(rows).projects.find((p) => p.slug === SUELTOS);
  const byId = new Map(rows.map((s) => [s.session_id, s]));
  let n = 0;
  for (const c of sp?.chats ?? []) {
    const s = byId.get(c.session_id);
    if (!s?.transcript_path || state.items[c.session_id]) continue;
    state.items[c.session_id] = { ...datos(s), offset: 0, size: tam(s.transcript_path) ?? 0 };
    n++;
  }
  state.antiguos = { at: new Date().toISOString(), sembrados: n };
}

/** Sincroniza el estado con lo que hoy es suelto. Devuelve true si cambio el conjunto o los datos. */
function sincronizar(sessions, flujos) {
  const sp = flujos.projects.find((p) => p.slug === SUELTOS);
  if (!sp) return false;
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  const sueltos = new Set(sp.chats.map((c) => c.session_id));
  for (const sid of sueltos) {
    const s = byId.get(sid);
    if (!s?.transcript_path) continue;
    const it = state.items[sid] ??= { offset: 0 };
    Object.assign(it, datos(s), { size: tam(s.transcript_path) ?? it.size ?? 0 });
  }
  // Fuera: los recientes que ya no son sueltos (asignados, nombran un proyecto, incógnito), los viejos asignados
  // a un proyecto y los que ya no tienen transcripcion (borrados).
  const asignadas = mapaAsignadas();
  for (const [sid, it] of Object.entries(state.items)) {
    const a = asignadas.get(sid);
    if ((byId.has(sid) && !sueltos.has(sid)) || (a && a.project !== SUELTOS) || tam(it.transcript) === null) delete state.items[sid];
  }
  return true;
}

/**
 * Una pasada. deps = { runClaude(prompt, system, timeoutMs), readDelta(file, offset), ocupar(r|null) } (de escriba.mjs).
 * Devuelve true si hizo una llamada al modelo (el escribano no hace otra en el mismo tick).
 */
export async function pasoSueltos(sessions, flujos, deps) {
  if (asegurarSueltos()) return false;                       // recien creado: lo ve listFlujos en el proximo tick
  if (!state.antiguos) sembrarAntiguos(sessions);
  sincronizar(sessions, flujos);
  let llamo = false;
  const [next] = listos(state.items);
  if (next) {
    const [sid, it] = next;
    deps.ocupar({ sid, project: SUELTOS, hilo: "indice", since: new Date().toISOString() });
    try {
      let off = it.offset ?? 0, conv = "";
      for (let i = 0; i < 400 && off < it.size; i++) {
        const d = deps.readDelta(it.transcript, off);
        if (d.next <= off) break;
        conv = (conv ? `${conv}\n` : "") + d.text;
        if (conv.length > MAX_CONV) conv = conv.slice(-MAX_CONV);
        off = d.next;
      }
      if (conv.trim()) {
        llamo = true;
        const r = await deps.runClaude(promptLinea(sid, it, conv), SYSTEM_LINEA, 120_000);
        const l = r.ok ? leerLinea(r.text) : null;
        it.cost_usd = Math.round(((it.cost_usd ?? 0) + (r.cost ?? 0)) * 1e6) / 1e6;
        if (!l) { Object.assign(it, { error: r.ok ? `respuesta no válida: ${clip(r.text, 120)}` : r.error, retry_at: Date.now() + BACKOFF_MS }); return llamo; }
        if (l !== "SIN_CAMBIOS") Object.assign(it, l);
      }
      Object.assign(it, { offset: off, error: null, retry_at: null, last_run: new Date().toISOString() });
    } finally { deps.ocupar(null); guardar(); }
  }
  // Indice: se reescribe cuando cambia lo que muestra.
  const indice = armarIndice(state.items, "");
  const fi = firma(indice);
  if (fi !== state.indice_firma) {
    // La ficha se pone al dia en el mismo commit: conteo y el ultimo mapa por tema (sin los que salieron, los nuevos
    // en «Sin agrupar») o, si aun no hay, por repo. El mapa por tema nuevo llega despues.
    const mapa = completarMapa(state.mapa ? podarMapa(state.mapa, state.items) : mapaPorRepo(state.items), state.items);
    writeArchivosEscriba(SUELTOS, [{ rel: "hilos/indice.md", text: armarIndice(state.items) }, { rel: "ficha.md", text: armarFicha(state.items, mapa) }],
      "resumen_escriba", `índice · ${Object.keys(state.items).length} chats`);
    state.indice_firma = fi; guardar();
  }
  // Mapa: cuando el indice cambio, sin chats por resumir o cada FICHA_CADA_MS como mucho.
  if (!llamo && fi !== state.ficha_firma && (!listos(state.items).length || Date.now() - state.ficha_at > FICHA_CADA_MS)) {
    let mapa = null, cost = 0;
    if (Object.keys(state.items).length) {
      deps.ocupar({ sid: "ficha", project: SUELTOS, hilo: "mapa → ficha", since: new Date().toISOString() });
      try {
        const r = await deps.runClaude(promptMapa(state.items), SYSTEM_MAPA, 180_000);
        cost = r.cost ?? 0;
        const t = r.ok ? r.text.trim().replace(/^```(?:markdown|md)?\s*\n/, "").replace(/\n```\s*$/, "") : "";
        const k = t.indexOf("## Mapa por tema");
        if (k >= 0 && t.includes("## Posibles proyectos") && t.length - k <= MAPA_MAX) mapa = state.mapa = t.slice(k);
      } finally { deps.ocupar(null); }
      llamo = true;
    }
    mapa = completarMapa(mapa ?? (Object.keys(state.items).length ? mapaPorRepo(state.items) : "## Mapa por tema\n- (ninguno)\n\n## Posibles proyectos\n- (ninguno)"), state.items);
    writeArchivosEscriba(SUELTOS, [{ rel: "ficha.md", text: armarFicha(state.items, mapa) }], "consolidar_ficha",
      `mapa de ${Object.keys(state.items).length} chats${cost ? ` · US$ ${cost.toFixed(4)}` : ""}`);
    Object.assign(state, { ficha_firma: fi, ficha_at: Date.now() }); guardar();
  }
  return llamo;
}

/**
 * Chats de «sueltos» para la vista Proyectos: los de 7 dias (con su estado vivo) mas todos los del indice, con tema
 * y resumen. recientes = p.chats de listFlujos.
 */
export function chatsSueltos(recientes = []) {
  const vistos = new Set(recientes.map((c) => c.session_id));
  const con = (c) => { const it = state.items[c.session_id]; return it ? { ...c, tema: it.tema ?? null, resumen: it.resumen ?? null } : c; };
  const viejos = Object.entries(state.items).filter(([sid]) => !vistos.has(sid)).map(([sid, it]) => ({
    session_id: sid, title: it.titulo || sid.slice(0, 8), state: "cerrada", alive: false, open_url: openUrl(sid), last_activity: it.fecha ?? null,
    hilo: null, first_prompt: clip(it.first_prompt, 160), note: null, note_kind: null, via: "suelto", via_us: null, tema: it.tema ?? null, resumen: it.resumen ?? null,
  }));
  return [...recientes.map(con), ...viejos].sort((a, b) => (b.alive - a.alive) || String(b.last_activity ?? "").localeCompare(String(a.last_activity ?? "")));
}

/** Para la vista Proyectos y la CLI. */
export function estadoSueltos() {
  const xs = Object.values(state.items);
  return { chats: xs.length, por_resumir: listos(state.items).length, sin_resumir: xs.filter((it) => !it.tema || it.tema === SIN_RESUMIR).length,
    antiguos: state.antiguos, costo_usd: Math.round(xs.reduce((a, it) => a + (it.cost_usd ?? 0), 0) * 1e4) / 1e4 };
}
