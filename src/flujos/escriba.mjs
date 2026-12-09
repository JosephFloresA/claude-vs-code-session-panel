/**
 * Escribano: mantiene hilos/<hilo>.md al dia sin gastar contexto en los chats.
 *
 * Cada TICK_MS mira los chats asociados a cada hilo (ver flujos.mjs). Cuando un chat termino su turno y lleva
 * IDLE_S sin actividad (o se cerro/archivo), lee SOLO lo nuevo de su transcripcion (desde el offset guardado),
 * lo resume con `claude -p --model haiku` (sin herramientas, sin MCP, sin CLAUDE.md, sin guardar sesion) y
 * reescribe el hilo. Uno a la vez. Si el chat se cerro, hace la ultima pasada y libera las reservas del hilo
 * cuando ya no queda ningun chat vivo en el.
 *
 * Estado: <flujos>/.escriba.json  ·  Copias previas: <flujos>/<proyecto>/.escriba/<hilo>/<fecha>.md (ultimas 10)
 * Cada escritura queda ademas en el historial git de flujos/ con actor "escriba" (cambios.writeHiloEscriba).
 * Con menos prioridad que los hilos, lee los chats de cada proyecto para sus aprendizajes (aprendizajes.mjs): errores
 * de la sesion principal -> «No repetir» de la ficha; reglas que dijo el usuario -> «Reglas aprendidas» de
 * instrucciones.md. Cuando no queda nada de eso, mantiene el indice de los chats sin proyecto (flujos/sueltos.mjs).
 * Configuracion: config.ESCRIBA (PANEL_SCRIBE=0 o scribe.enabled=false lo apaga; scribe.model, scribe.claudeExe, scribe.cwd).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ESCRIBA } from "../config.mjs";
import { collectSessions } from "../core.mjs";
import { FLUJOS_DIR, INSTRUCCIONES_FILE, LIMITS, SUELTOS, listFlujos } from "./modelo.mjs";
import { releaseReserva, writeArchivosEscriba, writeFichaEscriba, writeHiloEscriba } from "./cambios.mjs";
import { APRENDIZAJES_SYSTEM, PROPONER_SYSTEM, SECCION_REGLAS, aplicarNoRepetir, aplicarReglas, buildAprendizajesPrompt,
  buildProponerPrompt, limpiarPropuesta, parseAprendizajes, vinetas } from "./aprendizajes.mjs";
import { chatsSueltos, estadoSueltos, pasoSueltos } from "./sueltos.mjs";

export const ESCRIBA_ON = ESCRIBA.on;
const MODEL = ESCRIBA.model;
const CLAUDE = ESCRIBA.claude;
const CWD = ESCRIBA.cwd;      // carpeta vacia: no hay CLAUDE.md de proyecto
const STATE_FILE = path.join(FLUJOS_DIR, ".escriba.json");
const TICK_MS = 20_000, IDLE_S = 60, MIN_BYTES = 400, MAX_DELTA = 60_000, BACKOFF_MS = 5 * 60_000, KEEP = 10;
// Aprendizajes: una pasada cada ~APR_MIN_BYTES de transcripcion (o al cerrarse el chat), para no gastar en cada turno.
const APR_MIN_BYTES = 40_000;
const BUSY_STATES = new Set(["trabajando", "necesita_input"]);

let state = loadState();
let running = null;            // { sid, project, hilo, since }
const forced = new Set();      // sesiones con "Guardar ahora" pendiente

function loadState() {
  try { const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); if (s?.items) return s; } catch {}
  return { created_at: new Date().toISOString(), items: {} };
}
function saveState() {
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

// ---------- transcripcion -> texto compacto ----------
const clip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const stripTags = (s) => String(s ?? "").replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "").trim();
const hhmm = (ts) => { const d = new Date(ts); return isNaN(d) ? "" : `${String(d.getDate()).padStart(2, "0")}-${d.toLocaleString("es", { month: "short" }).replace(".", "")} ${d.toTimeString().slice(0, 5)}`; };

function toolSummary(t) {
  const i = t.input ?? {};
  const main = i.command ?? i.file_path ?? i.path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.prompt ?? "";
  return `[${t.name}] ${clip(main, 220)}`;
}
function resultText(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((x) => (x?.type === "text" ? x.text : "")).join(" ");
  return "";
}

/** Una linea JSONL -> 0..n lineas de texto para el escribano. */
function renderLine(raw) {
  let o; try { o = JSON.parse(raw); } catch { return []; }
  if (o.isSidechain || o.isMeta) return [];
  const ts = o.timestamp ? hhmm(o.timestamp) : "";
  const c = o.message?.content;
  const out = [];
  if (o.type === "user") {
    if (typeof c === "string") { const t = stripTags(c); if (t && !t.startsWith("<command-")) out.push(`\n[${ts}] USUARIO: ${clip(t, 3000)}`); }
    else if (Array.isArray(c)) for (const x of c) {
      if (x.type === "text") { const t = stripTags(x.text); if (t) out.push(`\n[${ts}] USUARIO: ${clip(t, 3000)}`); }
      else if (x.type === "tool_result") { const t = clip(stripTags(resultText(x.content)), 350); if (t) out.push(`   ↳ ${x.is_error ? "ERROR " : ""}${t}`); }
    }
  } else if (o.type === "assistant" && Array.isArray(c)) {
    for (const x of c) {
      if (x.type === "text" && x.text?.trim()) out.push(`\n[${ts}] CLAUDE: ${clip(x.text, 2500)}`);
      else if (x.type === "tool_use") out.push(`   ${toolSummary(x)}`);
    }
  }
  return out;
}

/** Lee desde offset hasta el ultimo salto de linea completo. Corta en MAX_DELTA caracteres de texto. */
export function readDelta(file, offset) {
  const size = fs.statSync(file).size;
  if (size <= offset) return { text: "", next: offset, size, first: null, last: null, more: false };
  const fd = fs.openSync(file, "r");
  try {
    const len = Math.min(size - offset, 64 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, offset);
    let pos = 0, next = offset, text = "", first = null, last = null, more = false;
    while (pos < len) {
      const nl = buf.indexOf(10, pos);
      if (nl < 0) break;                                            // linea incompleta: se lee en la proxima pasada
      const line = buf.toString("utf8", pos, nl);
      const parts = renderLine(line);
      const add = parts.join("\n");
      if (text && text.length + add.length > MAX_DELTA) { more = true; break; }
      if (add) {
        text += (text ? "\n" : "") + add;
        try { const ts = JSON.parse(line).timestamp; if (ts) { first ??= ts; last = ts; } } catch {}
      }
      pos = nl + 1; next = offset + pos;
    }
    return { text: text.slice(0, MAX_DELTA + 4000), next, size, first, last, more };
  } finally { fs.closeSync(fd); }
}

// ---------- llamada a Haiku ----------
const SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Mantienes al dia la bitacora de UN hilo a partir de lo nuevo de una conversacion entre el usuario y Claude Code. Escribes en espanol, conciso, con datos literales. Nunca inventas ni deduces.`;

function buildPrompt({ project, hilo, sid, transcript, current, delta }) {
  return `Proyecto: ${project} · Hilo: ${hilo} · Chat: ${sid.slice(0, 8)} · Transcripcion: ${transcript}

REGLAS
1. Responde SOLO con el markdown completo del hilo actualizado. Sin explicaciones ni bloque de codigo.
2. Si lo nuevo no cambia nada que valga la pena guardar (charla, pasos intermedios), responde exactamente: SIN_CAMBIOS. Los errores y los intentos fallidos SI valen: van a "Errores y lo que se probo".
3. Reescribe, no agregues al final: integra lo nuevo en su seccion y quita lo que quedo superado. Maximo ${LIMITS.hilo} caracteres en total. Si te pasas, fusiona lo antiguo y deja la fecha y el tema en "Donde buscar detalle exacto".
4. Copia literal: IDs, commits, ramas, rutas, tablas, cifras, fechas, jobs, clusters, nombres de archivos. Solo lo que dice la conversacion; lo que quedo sin confirmar marcalo "(no confirmado)".
5. Decisiones: quien decidio (usuario o Claude) y por que. Hallazgos: solo verificados, con su dato.
6. Conserva este formato y estas secciones (crea las que falten):
# Hilo: ${hilo}
- **Sesiones:** <ids de 8 caracteres y titulo> · **Rango de fechas:** <inicio> → <ultima>
- **Estado del hilo:** <activo | en pausa | cerrado> (<una frase>)
## Objetivo del hilo
## Estado al cierre
## Decisiones tomadas
## Hallazgos y datos clave
## Pendientes y bloqueos
## Errores y lo que se probo (no repetir)
## Que toca este hilo
## Donde buscar detalle exacto
7. En "Donde buscar detalle exacto" anota fecha-hora y tema de lo importante de esta conversacion (chat ${sid.slice(0, 8)}).
8. "Errores y lo que se probo (no repetir)": una linea por problema, para que otra sesion no repita lo que ya fallo:
   - [AAAA-MM-DD] <error o sintoma, con el mensaje literal corto> · probado: <que se intento> → <resultado: funciono | no funciono, y por que> · ahora: <lo que hay que hacer o evitar>
   Incluye errores de comandos, pruebas que fallaron, enfoques descartados y correcciones del usuario ("no, eso no"). No borres una linea porque el problema se resolvio: actualiza su resultado. Fusiona las del mismo problema. Maximo 10 lineas; al condensar el hilo, esta seccion se recorta al final.

<hilo_actual>
${current?.trim() || "(vacio: crealo)"}
</hilo_actual>

<conversacion_nueva>
${delta}
</conversacion_nueva>`;
}

/** `pensar: false` apaga el razonamiento extendido (MAX_THINKING_TOKENS=0): en salidas JSON largas lo hace ~2x mas rapido y barato.
 *  `modelo` cambia el del escribano solo para esta llamada (p. ej. el espacio del proyecto).
 *  `esfuerzo` (low|medium|high|xhigh|max) pasa `--effort`; con esfuerzo el razonamiento queda prendido (pensar se ignora). */
export function runClaude(prompt, system = SYSTEM, timeoutMs = 180_000, { pensar = true, modelo = null, esfuerzo = null } = {}) {
  return new Promise((resolve) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VSCODE_|ELECTRON_|CHROME_CRASHPAD|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)/i.test(k)));
    if (!pensar && !esfuerzo) env.MAX_THINKING_TOKENS = "0";
    const args = ["-p", "--model", modelo || MODEL, "--tools", "", "--system-prompt", system, "--setting-sources", "",
      "--strict-mcp-config", "--no-session-persistence", "--output-format", "json"];
    if (esfuerzo) args.push("--effort", esfuerzo);
    let out = "", err = "";
    const ch = spawn(CLAUDE, args, { cwd: CWD, env, windowsHide: true });
    const timer = setTimeout(() => ch.kill(), timeoutMs);
    ch.stdout.on("data", (d) => (out += d));
    ch.stderr.on("data", (d) => (err += d));
    ch.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, error: String(e.message) }); });
    ch.on("close", (code) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error) return resolve({ ok: false, error: clip(j.result ?? "error", 300) });
        resolve({ ok: true, text: String(j.result ?? ""), cost: j.total_cost_usd ?? 0, usage: j.usage ?? {} });
      } catch { resolve({ ok: false, error: clip(err || out || `salida ${code}`, 300) }); }
    });
    ch.stdin.end(prompt, "utf8");
  });
}

/** Consulta suelta al modelo del escribano (mismo aislamiento), p. ej. el «Jefe» (jefe.mjs). */
export function consultarModelo(prompt, system, timeoutMs = 90_000) {
  if (!ESCRIBA_ON) return Promise.resolve({ ok: false, error: "escriba_apagado" });
  return runClaude(prompt, system, timeoutMs);
}

// ---------- escritura del hilo ----------
function backup(project, hiloFile, text) {
  const dir = path.join(FLUJOS_DIR, project, ".escriba", hiloFile.replace(/\.md$/, ""));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.md`), text, "utf8");
  const old = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP))) fs.rmSync(path.join(dir, f), { force: true });
}

function cleanOutput(t) {
  let s = t.trim().replace(/^```(?:markdown|md)?\s*\n/, "").replace(/\n```\s*$/, "").trim();
  const i = s.indexOf("# Hilo");
  if (i > 0) s = s.slice(i);
  return s;
}

async function processOne(job) {
  const { sid, project, hilo, hiloFile, transcript } = job;
  const it = state.items[sid];
  const hiloPath = path.join(FLUJOS_DIR, project, "hilos", hiloFile);
  running = { sid, project, hilo, since: new Date().toISOString() };
  try {
    const d = readDelta(transcript, it.offset);
    if (!d.text.trim()) { Object.assign(it, { offset: d.next, size: d.size }); return; }
    let current = ""; let mtime0 = 0;
    try { current = fs.readFileSync(hiloPath, "utf8").replace(/\r/g, ""); mtime0 = fs.statSync(hiloPath).mtimeMs; } catch {}
    const r = await runClaude(buildPrompt({ project, hilo, sid, transcript, current, delta: d.text }));
    it.last_try = new Date().toISOString();
    if (!r.ok) { Object.assign(it, { status: "error", error: r.error, retry_at: Date.now() + BACKOFF_MS }); return; }
    it.cost_usd = Math.round(((it.cost_usd ?? 0) + r.cost) * 1e6) / 1e6;
    it.passes = (it.passes ?? 0) + 1;
    it.last_tokens = (r.usage.input_tokens ?? 0) + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0);
    const out = r.text.trim();
    if (out === "SIN_CAMBIOS") {
      Object.assign(it, { offset: d.next, size: d.size, status: "ok", result: "sin_cambios", error: null, last_run: new Date().toISOString() });
      return;
    }
    const md = cleanOutput(out);
    if (!md.startsWith("# Hilo") || md.length < 200) {
      Object.assign(it, { status: "error", error: `respuesta no valida: ${clip(out, 160)}`, retry_at: Date.now() + BACKOFF_MS });
      return;
    }
    let mtime1 = 0; try { mtime1 = fs.statSync(hiloPath).mtimeMs; } catch {}
    if (mtime1 !== mtime0) { it.status = "reintento"; it.error = "el hilo cambio mientras se resumia"; return; }   // otro escritor: se rehace
    if (current) backup(project, hiloFile, current);
    writeHiloEscriba(project, hiloFile, md + "\n", `chat ${sid.slice(0, 8)} · ${md.length} caracteres · US$ ${r.cost.toFixed(4)}`);
    Object.assign(it, { offset: d.next, size: d.size, status: "ok", result: md.length > LIMITS.hilo ? "escrito_largo" : "escrito",
      error: null, retry_at: null, last_run: new Date().toISOString(), chars: md.length });
  } finally {
    running = null;
    saveState();
  }
}

// ---------- ciclo ----------
function jobsFrom(flujos, sessions) {
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  const jobs = [];
  for (const p of flujos.projects) for (const h of p.hilos) {
    const ids = new Set((h.chats ?? []).map((c) => c.session_id));
    if (h.session_info?.session_id) ids.add(h.session_info.session_id);
    for (const sid of ids) {
      const s = byId.get(sid);
      if (!s?.transcript_path) continue;
      jobs.push({ sid, s, project: p.slug, hilo: h.name, hiloFile: h.file, transcript: s.transcript_path, reservas: p.reservas, hiloObj: h });
    }
  }
  return jobs;
}

let ticking = false;
export async function tick() {
  if (!ESCRIBA_ON || ticking || running) return;
  ticking = true;
  try {
    const sessions = collectSessions({ hours: 168, includeArchived: true }).sessions;
    const flujos = listFlujos(sessions);
    const jobs = jobsFrom(flujos, sessions);
    const createdMs = Date.parse(state.created_at);
    let changed = false, next = null;
    for (const j of jobs) {
      let size = 0; try { size = fs.statSync(j.transcript).size; } catch { continue; }
      let it = state.items[j.sid];
      if (!it) {
        // Sesiones que ya existian al encender el escribano: se parte desde el final (su historia ya esta en el hilo).
        const started = Date.parse(j.s.started_at ?? j.s.last_activity ?? 0);
        it = state.items[j.sid] = { project: j.project, hilo: j.hilo, offset: started && started >= createdMs ? 0 : size, size, status: "nuevo" };
        changed = true;
      }
      Object.assign(it, { project: j.project, hilo: j.hilo, size, alive: !!j.s.pid, title: j.s.title ?? null });
      const pending = size - it.offset;
      const idle = (Date.now() - Date.parse(j.s.last_activity ?? 0)) / 1000;
      const ready = pending >= MIN_BYTES && (!it.retry_at || Date.now() > it.retry_at || forced.has(j.sid)) &&
        (forced.has(j.sid) || !j.s.pid || (!BUSY_STATES.has(j.s.state) && idle >= IDLE_S));
      if (ready && (!next || Date.parse(j.s.last_activity ?? 0) < Date.parse(next.s.last_activity ?? 0))) next = j;
      // Cierre: el chat estaba vivo, ya no, y no queda nada por leer -> liberar reservas del hilo si nadie mas sigue en el.
      if (it.was_alive && !j.s.pid && pending < MIN_BYTES) {
        const otherAlive = jobs.some((o) => o.project === j.project && o.hilo === j.hilo && o.sid !== j.sid && o.s.pid);
        if (!otherAlive) {
          const mine = j.reservas.filter((r) => r.hilo === j.hilo);
          for (const r of mine) releaseReserva(j.project, r.raw, { actor: "escriba" });
          it.released = mine.length; it.closed_at = new Date().toISOString();
        }
        it.was_alive = false; changed = true;
      } else if (j.s.pid && !it.was_alive) { it.was_alive = true; changed = true; }
    }
    if (changed) saveState();
    if (next) { forced.delete(next.sid); await processOne(next); }
    else if (await pasoAprendizajes(flujos, sessions)) { /* una pasada de aprendizajes por tick */ }
    // Sin hilos ni aprendizajes pendientes: el indice de los chats sin proyecto (sueltos.mjs).
    else await pasoSueltos(sessions, flujos, { runClaude, readDelta, ocupar: (r) => { running = r; } });
  } catch (e) {
    state.last_error = String(e?.message ?? e); saveState();
  } finally { ticking = false; }
}

export function startEscriba() {
  if (!ESCRIBA_ON) return;
  fs.mkdirSync(CWD, { recursive: true });
  setInterval(() => { tick(); }, TICK_MS).unref?.();
  setTimeout(() => tick(), 3000);
}

/** "Guardar ahora": fuerza la pasada de todas las sesiones de un hilo (sin esperar los 60 s). */
export function forceHilo(project, hilo) {
  let n = 0;
  for (const [sid, it] of Object.entries(state.items)) if (it.project === project && it.hilo === hilo) { forced.add(sid); n++; }
  setTimeout(() => tick(), 200);
  return { ok: true, sessions: n };
}

/** Bytes de transcripcion que se resumen al asignar una sesion con «incluir lo reciente» (~2 a 4 pasadas). */
export const TRAMO_RECIENTE = 1_500_000;

/**
 * Prepara una sesion recien asignada a un hilo. reciente=false: solo lo que venga desde ahora.
 * reciente=true: tambien el ultimo tramo de lo ya conversado (TRAMO_RECIENTE bytes). Si ya estaba en el estado,
 * se conserva lo avanzado (no se resume dos veces).
 */
export function sembrar(sid, { project, hilo, transcript, reciente = false } = {}) {
  if (!sid || !transcript || state.items[sid]) return { ok: true, ya: !!state.items[sid] };
  let size = 0; try { size = fs.statSync(transcript).size; } catch { return { ok: false, reason: "sin_transcripcion" }; }
  state.items[sid] = { project, hilo, offset: reciente ? Math.max(0, size - TRAMO_RECIENTE) : size, size, status: "nuevo", seeded: reciente ? "reciente" : "desde_ahora" };
  saveState();
  return { ok: true, pendiente_kb: Math.round((size - state.items[sid].offset) / 1024) };
}

/** Fuerza la pasada de una sola sesion (boton «Guardar y cerrar» / «Terminar»). */
export function forceSesion(sid) {
  const it = state.items[sid];
  if (!it) return { ok: false, reason: "sin_hilo" };
  // Con menos de MIN_BYTES pendientes el tick nunca la procesa: no dejarla «en cola» para siempre.
  if (Math.max(0, (it.size ?? 0) - (it.offset ?? 0)) < MIN_BYTES) return { ok: true, nada: true };
  forced.add(sid);
  setTimeout(() => tick(), 200);
  return { ok: true };
}

/** Estado del escribano para una sesion: cuanto falta y si esta corriendo. */
export function estadoSesion(sid) {
  const it = state.items[sid];
  if (!it) return { on: ESCRIBA_ON, conocida: false };
  const pend = Math.max(0, (it.size ?? 0) - (it.offset ?? 0));
  return { on: ESCRIBA_ON, conocida: true, project: it.project, hilo: it.hilo, pendiente_kb: Math.round(pend / 1024),
    al_dia: pend < MIN_BYTES, corriendo: running?.sid === sid, en_cola: forced.has(sid), status: it.status, error: it.error ?? null,
    last_run: it.last_run ?? null, result: it.result ?? null };
}

/** Relee los tamaños de las transcripciones (para «Terminar»: lo ultimo que se dijo debe entrar en la pasada). */
export async function refrescar() { await tick(); }

// ---------- consolidacion de la ficha («Terminar sesion») ----------
const FICHA_SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Mantienes al dia la FICHA del proyecto (su estado vivo) a partir de la bitacora de un hilo recien actualizada o de lo ultimo de la conversacion principal del proyecto. Escribes en espanol, conciso, con datos literales. Nunca inventas ni deduces.`;

/** fuente: { tipo: "hilo", nombre, texto } (bitacora de un hilo) o { tipo: "conversacion", nombre: sid8, texto } (sesion principal sin hilo). */
function buildFichaPrompt({ project, fuente, ficha, fecha }) {
  const esHilo = fuente.tipo === "hilo";
  const de = esHilo ? `el hilo ${fuente.nombre}` : `la conversacion principal (chat ${fuente.nombre})`;
  return `Proyecto: ${project} · Fuente: ${de} · Fecha: ${fecha}

REGLAS
1. Responde SOLO con el markdown completo de la ficha actualizada. Sin explicaciones ni bloque de codigo.
2. Si ${esHilo ? "el hilo" : "la conversacion"} no aporta nada que cambie la ficha, responde exactamente: SIN_CAMBIOS
3. Reescribe, no agregues al final. LIMITE DURO: ${LIMITS.ficha - 300} caracteres en total (la ficha actual tiene ${ficha.length}). La ficha es el ESTADO del proyecto, no la bitacora: no copies el relato, causas raiz ni listas de archivos (eso vive en hilos y transcripciones); deja una linea por tema con el dato clave. Si te pasas, condensa lo mas antiguo.
4. Conserva el titulo, las secciones y su orden. Las lineas de cita del encabezado (las que empiezan con ">") se copian EXACTAS, salvo la de "Actualizada:". No borres lo que se refiere a otros hilos ni a otros temas que la fuente no menciona: solo integra lo nuevo y quita lo que la fuente deja superado (bloqueos resueltos, pasos ya hechos).${esHilo ? "" : " La conversacion puede incluir charla, pruebas y pasos intermedios: quedate solo con decisiones, resultados verificados, cambios hechos (archivos, commits, IDs) y pendientes."}
5. Actualiza: la linea "Actualizada:" (fecha ${fecha}, "consolidada por el escribano desde ${de}"), el estado actual, decisiones, bloqueos y proximos pasos.${esHilo ? ` Tambien la fila de "${fuente.nombre}" en la tabla de Hilos (columna Estado, una frase).` : " La tabla de Hilos se copia igual (puedes cambiar solo la columna Estado si la conversacion lo dice)."}
6. La seccion "En curso / reservas" se copia EXACTA, linea por linea.
7. Copia literal IDs, commits, ramas, rutas, tablas, cifras y fechas. Lo no confirmado, marcalo "(no confirmado)".
8. Seccion "## No repetir" (creala antes de "## Hilos" si no existe): errores e intentos fallidos que ${esHilo ? "el hilo registra en \"Errores y lo que se probo\"" : "aparecen en la conversacion"} y que sirven a cualquier sesion del proyecto. Una linea cada uno: "<que evitar o hacer> (por que; [AAAA-MM-DD])". Maximo 6 lineas: las propias de un hilo se quedan en el hilo. No la borres al condensar.

<ficha_actual>
${ficha.trim()}
</ficha_actual>

<${esHilo ? `hilo_actualizado nombre="${fuente.nombre}"` : "conversacion_reciente"}>
${fuente.texto.trim()}
</${esHilo ? "hilo_actualizado" : "conversacion_reciente"}>`;
}

/**
 * Sesion principal sin hilo: texto de la conversacion que la ficha todavia no integro. Parte de donde quedo la ultima
 * consolidacion de esa sesion (state.fichas[sid]) o del ultimo TRAMO_RECIENTE de la transcripcion; se queda con los
 * ultimos MAX_DELTA caracteres (lo mas reciente define el estado).
 */
export function conversacionReciente(sid, transcript) {
  let size = 0; try { size = fs.statSync(transcript).size; } catch { return { ok: false, reason: "sin_transcripcion" }; }
  let off = state.fichas?.[sid] ?? Math.max(0, size - TRAMO_RECIENTE);
  let texto = "";
  for (let i = 0; i < 200 && off < size; i++) {
    const d = readDelta(transcript, off);
    if (d.next <= off) break;
    texto = (texto ? `${texto}\n` : "") + d.text;
    if (texto.length > MAX_DELTA) texto = texto.slice(-MAX_DELTA);
    off = d.next;
  }
  return { ok: true, texto, next: off, size };
}
function marcarFicha(sid, next) {
  state.fichas ??= {};
  state.fichas[sid] = next;
  saveState();
}

/** Texto de una seccion "## <empieza por nombre>" hasta la siguiente "## " (o null). */
function seccion(md, nombre) {
  const lines = md.split("\n");
  const i = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").startsWith(nombre));
  if (i < 0) return null;
  let j = i + 1; while (j < lines.length && !/^##\s+/.test(lines[j])) j++;
  return { i, j, text: lines.slice(i, j).join("\n") };
}
function reponerSeccion(md, nombre, original) {
  const a = seccion(md, nombre);
  if (!a || original == null) return md;
  const lines = md.split("\n");
  lines.splice(a.i, a.j - a.i, ...original.split("\n"));
  return lines.join("\n");
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Reescribe la ficha integrando el hilo indicado (Haiku, misma llamada aislada que los hilos). Salvaguardas: la
 * seccion de reservas se repone tal cual, la tabla de Hilos debe seguir teniendo todos sus hilos, no se pisa la
 * ficha si alguien la cambio mientras se resumia y se guarda copia en <proyecto>/.escriba/_ficha/.
 * Sin hiloFile y con { transcript }: la fuente es lo reciente de la conversacion (sesion principal sin hilo).
 * Devuelve { ok, result: "escrita" | "sin_cambios", chars?, cost? } o { ok:false, reason }.
 */
export async function consolidarFicha(project, hiloFile, { sid = "", transcript = null } = {}) {
  if (!ESCRIBA_ON) return { ok: false, reason: "escriba_apagado" };
  const fichaPath = path.join(FLUJOS_DIR, project, "ficha.md");
  const t0 = Date.now();
  while ((running || ticking) && Date.now() - t0 < 240_000) await sleep(500);
  if (running || ticking) return { ok: false, reason: "escriba_ocupado" };
  const hilo = hiloFile ? hiloFile.replace(/\.md$/, "") : null;
  const etiqueta = hilo ? `hilo ${hilo}` : `conversación ${sid.slice(0, 8)}`;
  running = { sid: sid || "ficha", project, hilo: `${hilo ?? "(principal)"} → ficha`, since: new Date().toISOString() };
  try {
    let ficha, mtime0, fuente, conv = null;
    try { ficha = fs.readFileSync(fichaPath, "utf8").replace(/\r/g, ""); mtime0 = fs.statSync(fichaPath).mtimeMs; } catch { return { ok: false, reason: "sin_ficha" }; }
    if (hilo) {
      try { fuente = { tipo: "hilo", nombre: hilo, texto: fs.readFileSync(path.join(FLUJOS_DIR, project, "hilos", hiloFile), "utf8").replace(/\r/g, "") }; }
      catch { return { ok: false, reason: "sin_hilo" }; }
    } else {
      if (!transcript) return { ok: false, reason: "sin_fuente" };
      conv = conversacionReciente(sid, transcript);
      if (!conv.ok) return { ok: false, reason: conv.reason };
      if (conv.texto.trim().length < 200) { marcarFicha(sid, conv.next); return { ok: true, result: "sin_cambios", cost: 0, nada: true }; }
      fuente = { tipo: "conversacion", nombre: sid.slice(0, 8), texto: conv.texto };
    }
    const fecha = new Date().toLocaleString("sv-SE", { timeZone: "America/Santiago" }).slice(0, 16);
    const limpiar = (t) => { let s = t.trim().replace(/^```(?:markdown|md)?\s*\n/, "").replace(/\n```\s*$/, "").trim(); const k = s.indexOf("# Ficha"); return k > 0 ? s.slice(k) : s; };
    const r = await runClaude(buildFichaPrompt({ project, fuente, ficha, fecha }), FICHA_SYSTEM, 300_000);
    if (!r.ok) return { ok: false, reason: "modelo", error: r.error };
    const out = r.text.trim();
    if (out === "SIN_CAMBIOS") { if (conv) marcarFicha(sid, conv.next); return { ok: true, result: "sin_cambios", cost: r.cost }; }
    let md = limpiar(out);
    // Se paso del limite: una pasada de condensacion sobre su propia salida.
    if (md.length > LIMITS.ficha && md.startsWith("# ")) {
      const r2 = await runClaude(`La ficha siguiente tiene ${md.length} caracteres y el limite es ${LIMITS.ficha - 300}. Condensala sin perder datos clave (IDs, rutas, cifras, fechas, pendientes). Conserva titulo, secciones, su orden, la tabla de Hilos completa y la seccion "En curso / reservas" exacta. Responde SOLO con el markdown.\n\n${md}`, FICHA_SYSTEM, 300_000);
      if (r2.ok) { const md2 = limpiar(r2.text); if (md2.startsWith("# ") && md2.length >= 400 && md2.length < md.length) md = md2; r.cost += r2.cost; }
    }
    if (!md.startsWith("# ") || md.length < 400) return { ok: false, reason: "respuesta_no_valida", error: clip(out, 160) };
    if (md.length > LIMITS.ficha * 1.25) return { ok: false, reason: "demasiado_larga", chars: md.length };
    // Reservas: siempre las originales (las libera releaseReserva, no el modelo).
    const res0 = seccion(ficha, "en curso");
    if (res0) md = reponerSeccion(md, "en curso", res0.text);
    // Tabla de hilos: no puede perder filas.
    const tabla0 = seccion(ficha, "hilos"), tabla1 = seccion(md, "hilos");
    if (tabla0) {
      if (!tabla1) return { ok: false, reason: "perdio_tabla_hilos" };
      const nombres = [...tabla0.text.matchAll(/hilos\/([\w.-]+\.md)/g)].map((m) => m[1]);
      const falta = nombres.filter((n) => !tabla1.text.includes(n));
      if (falta.length) return { ok: false, reason: "perdio_hilos", falta };
    }
    let mtime1 = 0; try { mtime1 = fs.statSync(fichaPath).mtimeMs; } catch {}
    if (mtime1 !== mtime0) return { ok: false, reason: "ficha_cambio" };
    backup(project, "_ficha.md", ficha);
    writeFichaEscriba(project, md + "\n", `desde ${etiqueta}${sid && hilo ? ` · chat ${sid.slice(0, 8)}` : ""} · ${md.length} caracteres · US$ ${r.cost.toFixed(4)}`);
    if (conv) marcarFicha(sid, conv.next);
    return { ok: true, result: "escrita", chars: md.length, over: md.length > LIMITS.ficha, cost: r.cost };
  } finally {
    running = null;
  }
}

// ---------- aprendizajes: «No repetir» (principal) y «Reglas aprendidas» (todos los chats del proyecto) ----------
const hoy = () => new Date().toLocaleString("sv-SE", { timeZone: "America/Santiago" }).slice(0, 10);

/** Lee la transcripcion desde offset hasta el final (los ultimos MAX_DELTA caracteres si es mas). */
function leerDesde(transcript, offset) {
  let size = 0; try { size = fs.statSync(transcript).size; } catch { return null; }
  let off = offset, texto = "";
  for (let i = 0; i < 200 && off < size; i++) {
    const d = readDelta(transcript, off);
    if (d.next <= off) break;
    texto = (texto ? `${texto}\n` : "") + d.text;
    if (texto.length > MAX_DELTA) texto = texto.slice(-MAX_DELTA);
    off = d.next;
  }
  return { texto, next: off, size };
}

/**
 * Una pasada de aprendizajes para un chat: lee lo nuevo desde state.aprend[sid], pide a Haiku los errores (solo la
 * principal) y las reglas explicitas, y escribe ficha y/o instrucciones en un solo commit del escribano.
 * Devuelve { ok, result: "escrito" | "sin_cambios" | "nada", no_repetir?, reglas?, cost? } o { ok:false, reason }.
 */
async function aprenderChat({ sid, project, hilo, transcript }) {
  state.aprend ??= {};
  const it = state.aprend[sid] ??= { project, offset: 0 };
  const d = leerDesde(transcript, it.offset ?? 0);
  if (!d) return { ok: false, reason: "sin_transcripcion" };
  Object.assign(it, { project, hilo: hilo ?? null, size: d.size });
  if (d.texto.trim().length < 200) { it.offset = d.next; saveState(); return { ok: true, result: "nada" }; }
  const base = path.join(FLUJOS_DIR, project);
  const fichaPath = path.join(base, "ficha.md"), instrPath = path.join(base, INSTRUCCIONES_FILE);
  const leer = (p) => { try { return { text: fs.readFileSync(p, "utf8").replace(/\r/g, ""), mtime: fs.statSync(p).mtimeMs }; } catch { return { text: null, mtime: 0 }; } };
  const f0 = leer(fichaPath), i0 = leer(instrPath);
  if (f0.text == null) return { ok: false, reason: "sin_ficha" };
  const principal = !hilo;
  const fecha = hoy();
  const r = await runClaude(buildAprendizajesPrompt({ project, sid, principal, noRepetir: vinetas(f0.text, "No repetir"),
    reglas: vinetas(i0.text ?? "", SECCION_REGLAS), texto: d.texto, fecha }), APRENDIZAJES_SYSTEM, 180_000);
  it.last_try = new Date().toISOString();
  if (!r.ok) { Object.assign(it, { status: "error", error: r.error, retry_at: Date.now() + BACKOFF_MS }); saveState(); return { ok: false, reason: "modelo", error: r.error }; }
  it.cost_usd = Math.round(((it.cost_usd ?? 0) + r.cost) * 1e6) / 1e6;
  const a = parseAprendizajes(r.text);
  if (!a.ok) { Object.assign(it, { status: "error", error: a.reason, retry_at: Date.now() + BACKOFF_MS }); saveState(); return { ok: false, reason: a.reason }; }
  const archivos = [], det = [];
  const ficha1 = principal ? aplicarNoRepetir(f0.text, a.no_repetir) : null;
  if (ficha1) { archivos.push({ rel: "ficha.md", text: ficha1.endsWith("\n") ? ficha1 : `${ficha1}\n` }); det.push(`no repetir ${a.no_repetir.length}`); }
  const instr1 = a.reglas.length ? aplicarReglas(i0.text, a.reglas, { project, fecha, sid, max: LIMITS.instrucciones }) : null;
  if (instr1) { archivos.push({ rel: INSTRUCCIONES_FILE, text: instr1.text }); det.push(`${instr1.agregadas} regla(s)`); }
  if (archivos.length) {
    // Otro escritor cambio los archivos mientras se resumia: se rehace en la proxima pasada (no se mueve el offset).
    if (leer(fichaPath).mtime !== f0.mtime || leer(instrPath).mtime !== i0.mtime) {
      Object.assign(it, { status: "reintento", error: "cambio en disco" }); saveState(); return { ok: false, reason: "cambio_en_disco" };
    }
    if (ficha1) backup(project, "_ficha.md", f0.text);
    writeArchivosEscriba(project, archivos, "aprendizajes", `chat ${sid.slice(0, 8)} · ${det.join(" · ")} · US$ ${r.cost.toFixed(4)}`);
  }
  Object.assign(it, { offset: d.next, status: "ok", error: null, retry_at: null, last_run: new Date().toISOString(),
    result: archivos.length ? "escrito" : "sin_cambios", ultimo: det.join(" · ") || null });
  saveState();
  return { ok: true, result: archivos.length ? "escrito" : "sin_cambios", no_repetir: ficha1 ? a.no_repetir.length : 0, reglas: instr1?.agregadas ?? 0, cost: r.cost };
}

/** Elige el chat de proyecto con mas aprendizaje pendiente y hace una pasada. true si proceso uno. */
async function pasoAprendizajes(flujos, sessions) {
  state.aprend ??= {};
  const byId = new Map(sessions.map((s) => [s.session_id, s]));
  const createdMs = Date.parse(state.aprend_desde ??= new Date().toISOString());
  let best = null, changed = false;
  for (const p of flujos.projects) {
    if (p.slug === SUELTOS || p.archivado) continue;
    for (const c of p.chats ?? []) {
      const s = byId.get(c.session_id);
      if (!s?.transcript_path) continue;
      let size = 0; try { size = fs.statSync(s.transcript_path).size; } catch { continue; }
      let it = state.aprend[c.session_id];
      if (!it) {
        // Chats que ya existian al encender esto: se parte desde el final (lo anterior lo integra «Terminar» si se pide).
        const started = Date.parse(s.started_at ?? s.last_activity ?? 0);
        it = state.aprend[c.session_id] = { project: p.slug, offset: started && started >= createdMs ? 0 : size };
        changed = true;
      }
      const pending = size - (it.offset ?? 0);
      const idle = (Date.now() - Date.parse(s.last_activity ?? 0)) / 1000;
      const listo = (!it.retry_at || Date.now() > it.retry_at) &&
        (!s.pid ? pending >= MIN_BYTES * 5 : pending >= APR_MIN_BYTES && !BUSY_STATES.has(s.state) && idle >= IDLE_S);
      if (listo && (!best || pending > best.pending)) best = { sid: c.session_id, project: p.slug, hilo: c.hilo ?? null, transcript: s.transcript_path, pending };
    }
  }
  if (changed) saveState();
  if (!best) return false;
  running = { sid: best.sid, project: best.project, hilo: `${best.hilo ?? "(principal)"} → aprendizajes`, since: new Date().toISOString() };
  try { await aprenderChat(best); } finally { running = null; }
  return true;
}

/** «Terminar»: pasada de aprendizajes de esa sesion sin esperar el umbral (espera el turno del escribano). */
export async function aprenderSesion(sid, { project, hilo = null, transcript } = {}) {
  if (!ESCRIBA_ON) return { ok: false, reason: "escriba_apagado" };
  if (!sid || !project || !transcript) return { ok: false, reason: "parametros" };
  const t0 = Date.now();
  while ((running || ticking) && Date.now() - t0 < 240_000) await sleep(500);
  if (running || ticking) return { ok: false, reason: "escriba_ocupado" };
  state.aprend ??= {};
  // Sesion nunca vista: se toma el ultimo tramo (lo mismo que mira la consolidacion de la ficha).
  if (!state.aprend[sid]) {
    let size = 0; try { size = fs.statSync(transcript).size; } catch {}
    state.aprend[sid] = { project, offset: Math.max(0, size - TRAMO_RECIENTE) };
  }
  running = { sid, project, hilo: `${hilo ?? "(principal)"} → aprendizajes`, since: new Date().toISOString() };
  try { return await aprenderChat({ sid, project, hilo, transcript }); } finally { running = null; }
}

/** «Proponer»: borrador de instrucciones.md desde la ficha, los hilos y las instrucciones actuales. No guarda nada. */
export async function proponerInstrucciones(project) {
  if (!ESCRIBA_ON) return { ok: false, reason: "escriba_apagado" };
  const base = path.join(FLUJOS_DIR, project);
  let ficha; try { ficha = fs.readFileSync(path.join(base, "ficha.md"), "utf8").replace(/\r/g, ""); } catch { return { ok: false, reason: "sin_ficha" }; }
  let actual = ""; try { actual = fs.readFileSync(path.join(base, INSTRUCCIONES_FILE), "utf8").replace(/\r/g, ""); } catch {}
  let hilos = [];
  try {
    hilos = fs.readdirSync(path.join(base, "hilos")).filter((f) => f.endsWith(".md"))
      .map((f) => { const p = path.join(base, "hilos", f); return { nombre: f.replace(/\.md$/, ""), texto: fs.readFileSync(p, "utf8").replace(/\r/g, ""), m: fs.statSync(p).mtimeMs }; })
      .sort((a, b) => b.m - a.m).slice(0, 6);
  } catch {}
  const t0 = Date.now();
  while ((running || ticking) && Date.now() - t0 < 240_000) await sleep(500);
  if (running || ticking) return { ok: false, reason: "escriba_ocupado" };
  running = { sid: "instrucciones", project, hilo: "→ propuesta de instrucciones", since: new Date().toISOString() };
  try {
    const r = await runClaude(buildProponerPrompt({ project, ficha, hilos, actual, max: LIMITS.instrucciones }), PROPONER_SYSTEM, 240_000);
    if (!r.ok) return { ok: false, reason: "modelo", error: r.error };
    const markdown = limpiarPropuesta(r.text, project);
    if (markdown.length < 80) return { ok: false, reason: "respuesta_no_valida" };
    return { ok: true, markdown, chars: markdown.length, cost: r.cost };
  } finally { running = null; }
}

/** Agrega a cada hilo el estado del escribano (para la vista Proyectos). */
export function annotate(flujos) {
  for (const p of flujos.projects) for (const h of p.hilos) {
    const items = Object.entries(state.items).filter(([, it]) => it.project === p.slug && it.hilo === h.name).map(([sid, it]) => ({ sid, ...it }));
    const pending = items.reduce((a, it) => a + Math.max(0, (it.size ?? 0) - (it.offset ?? 0)), 0);
    const last = items.map((it) => it.last_run).filter(Boolean).sort().at(-1) ?? null;
    const err = items.find((it) => it.status === "error");
    h.escriba = {
      on: ESCRIBA_ON, last_run: last, pending_kb: Math.round(pending / 1024), sessions: items.length,
      running: running?.project === p.slug && running?.hilo === h.name,
      error: err?.error ?? null, cost_usd: Math.round(items.reduce((a, it) => a + (it.cost_usd ?? 0), 0) * 1e4) / 1e4,
      passes: items.reduce((a, it) => a + (it.passes ?? 0), 0), forced: items.some((it) => forced.has(it.sid)),
    };
  }
  // «sueltos»: todos los chats del indice, no solo los de 7 dias.
  for (const p of flujos.projects) if (p.sueltos) p.chats = chatsSueltos(p.chats);
  flujos.escriba = { on: ESCRIBA_ON, model: MODEL, running, sueltos: estadoSueltos() };
  return flujos;
}
