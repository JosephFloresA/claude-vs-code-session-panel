// Pulso de una sesion: distingue «el CLI murio» de «sigue vivo y esperando algo».
//   Identidad : el PID existe y es el mismo proceso (procStart del registro vs. hora de creacion real).
//   Latido    : ultima escritura del transcript, del registro vivo o de un subagente.
//   Subagentes: <sesion>/subagents/agent-<id>.jsonl (+ .meta.json). Los archivos NO se borran al terminar,
//               asi que «terminado» se decide con la notificacion (segundo plano) o el tool_result (primer plano).
// calcularPulso() es una funcion pura; el resto lee disco o procesos. Detalle: docs/arquitectura.md.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

export const SUBAGENTE_ACTIVO_SEG = 90;        // sin escribir mas que esto = silencioso
export const SUBAGENTE_PERDIDO_SEG = 30 * 60;  // sin escribir mas que esto y sin cerrar = se ignora
export const BUSY_SILENCIO_SEG = 10 * 60;      // busy sin latido ni espera conocida = silencioso
const COLA_BYTES = 4 * 1048576;
const TOLERANCIA_INICIO_MS = 2000;
const RUIDO = /^(conhost|cmd|openconsole|windowsterminal)\.exe$/i;

/** Hora de creacion en ms epoch desde un FILETIME (100 ns desde 1601). */
const filetimeAMs = (ft) => Number(BigInt(ft) / 10000n) - 11644473600000;

/** ¿Es el mismo proceso? null si no hay dato para comprobarlo. */
export function mismoProceso(procStart, creadoMs) {
  if (!procStart || !creadoMs) return null;
  try { return Math.abs(filetimeAMs(procStart) - creadoMs) <= TOLERANCIA_INICIO_MS; } catch { return null; }
}

// ---- Procesos (una consulta CIM de ~1 s, en segundo plano y con cache) --------------------------------

let snap = { at: 0, byPid: new Map(), hijos: new Map(), ok: false };
let pidiendo = false;
const SNAP_TTL = 15000;

function pedirSnapshot() {
  if (pidiendo) return;
  pidiendo = true;
  const cmd = "Get-CimInstance Win32_Process | ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,[DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() }";
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd],
    { timeout: 20000, windowsHide: true, maxBuffer: 8 * 1048576 }, (err, out) => {
      pidiendo = false;
      if (err) return;
      const byPid = new Map(), hijos = new Map();
      for (const l of String(out).split(/\r?\n/)) {
        const [pid, ppid, name, creado] = l.split("|");
        if (!pid || !name) continue;
        byPid.set(Number(pid), { name, creado: Number(creado) });
        if (!hijos.has(Number(ppid))) hijos.set(Number(ppid), []);
        hijos.get(Number(ppid)).push(name);
      }
      snap = { at: Date.now(), byPid, hijos, ok: true };
    });
}

/** Devuelve la ultima foto de procesos (puede estar vacia la primera vez) y refresca si esta vieja. */
export function procesos() {
  if (Date.now() - snap.at > SNAP_TTL) pedirSnapshot();
  return snap;
}

export const comandosHijos = (nombres = []) => nombres.filter((n) => !RUIDO.test(n));

// ---- Subagentes -------------------------------------------------------------------------------------

const colaCache = new Map();
function cola(file) {
  let st; try { st = fs.statSync(file); } catch { return ""; }
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = colaCache.get(file);
  if (hit?.key === key) return hit.txt;
  let txt = "";
  try {
    const fd = fs.openSync(file, "r");
    try {
      const start = Math.max(0, st.size - COLA_BYTES), buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      txt = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { /* sin acceso: se asume sin cierre */ }
  colaCache.set(file, { key, txt });
  return txt;
}

/** Estado de un subagente a partir de su edad y de si el padre ya recibio su cierre. Pura. */
export function estadoSubagente({ edadSeg, cerrado }) {
  if (cerrado) return "terminado";
  if (edadSeg <= SUBAGENTE_ACTIVO_SEG) return "activo";
  if (edadSeg <= SUBAGENTE_PERDIDO_SEG) return "silencioso";
  return "perdido";
}

/** Subagentes de una sesion: carpeta hermana del transcript, <sessionId>/subagents/. */
export function subagentesDe(transcriptPath, ahora = Date.now()) {
  if (!transcriptPath) return [];
  const dir = path.join(transcriptPath.replace(/\.jsonl$/i, ""), "subagents");
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^agent-.+\.jsonl$/.test(f)); } catch { return []; }
  const out = [];
  let padre = null;
  for (const f of files) {
    let st; try { st = fs.statSync(path.join(dir, f)); } catch { continue; }
    const edadSeg = Math.max(0, Math.round((ahora - st.mtimeMs) / 1000));
    if (edadSeg > SUBAGENTE_PERDIDO_SEG) continue;   // los viejos son historia: no hace falta leer el padre
    const id = f.replace(/^agent-|\.jsonl$/g, "");
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, `agent-${id}.meta.json`), "utf8")); } catch { /* sin meta */ }
    padre ??= cola(transcriptPath);
    const cerrado = meta.requestShape === "background" || !meta.toolUseId
      ? padre.includes(`<task-id>${id}</task-id>`)
      : padre.includes(`"tool_use_id":"${meta.toolUseId}"`);
    out.push({
      id, tipo: meta.agentType ?? null, descripcion: meta.description ?? null,
      segundo_plano: meta.requestShape === "background", ultimo_latido_seg: edadSeg,
      estado: estadoSubagente({ edadSeg, cerrado }),
    });
  }
  return out.sort((a, b) => a.ultimo_latido_seg - b.ultimo_latido_seg);
}

// ---- Veredicto --------------------------------------------------------------------------------------

const hace = (s) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`);

/**
 * entrada: { alive, mismoProceso (true|false|null), status, statusAtMs, transcriptMtimeMs, subagentes[], comandos[], ahora }
 * salida : { nivel: viva|monitoreando|silenciosa|reposo|muerta, detalle, latido_seg, subagentes }
 */
export function calcularPulso({ alive, mismoProceso: mismo = null, status = null, statusAtMs = 0, transcriptMtimeMs = 0,
  subagentes = [], comandos = [], ahora = Date.now() }) {
  const activos = subagentes.filter((s) => s.estado === "activo");
  const silenciosos = subagentes.filter((s) => s.estado === "silencioso");
  const latido = Math.max(0, Math.round((ahora - Math.max(statusAtMs, transcriptMtimeMs)) / 1000));
  const base = { latido_seg: Number.isFinite(latido) ? latido : null, subagentes: subagentes.filter((s) => s.estado !== "terminado") };
  if (!alive) return { ...base, nivel: "muerta", detalle: "El proceso del CLI ya no existe" };
  if (mismo === false) return { ...base, nivel: "muerta", detalle: "El PID lo reutilizó otro proceso: el CLI murió" };
  if (activos.length) {
    const tipos = [...new Set(activos.map((s) => s.tipo ?? "subagente"))].join(", ");
    return { ...base, nivel: "monitoreando", detalle: `Espera ${activos.length} subagente${activos.length > 1 ? "s" : ""} (${tipos}) · latido hace ${hace(activos[0].ultimo_latido_seg)}` };
  }
  if (comandos.length) return { ...base, nivel: "monitoreando", detalle: `Ejecuta un comando (${[...new Set(comandos)].slice(0, 3).join(", ")})` };
  if (status === "busy") {
    if (silenciosos.length) return { ...base, nivel: "silenciosa", detalle: `Subagente sin escribir hace ${hace(silenciosos[0].ultimo_latido_seg)}` };
    if (latido > BUSY_SILENCIO_SEG) return { ...base, nivel: "silenciosa", detalle: `Marcada «trabajando» pero sin actividad hace ${hace(latido)}` };
    return { ...base, nivel: "viva", detalle: `Trabajando · latido hace ${hace(latido)}` };
  }
  return { ...base, nivel: "reposo", detalle: "Viva y quieta: espera tu turno" };
}

/** «Tu turno» que en realidad sigue esperando subagentes o un comando: pasa a «monitoreando». Pura. */
export const estadoConPulso = (state, pulso) => (state === "esperando" && pulso?.nivel === "monitoreando" ? "monitoreando" : state);

/** Une todas las fuentes para una sesion. `live` viene de readLiveRegistry(); `trMtime` es ISO. */
export function pulsoDeSesion({ live, trMtime, transcriptPath, ahora = Date.now() }) {
  const p = procesos();
  const info = live?.pid ? p.byPid.get(live.pid) : null;
  return calcularPulso({
    alive: !!live?.alive,
    mismoProceso: p.ok && live?.alive ? (info ? mismoProceso(live.proc_start, info.creado) : null) : null,
    status: live?.status ?? null,
    statusAtMs: live?.status_at ? Date.parse(live.status_at) : 0,
    transcriptMtimeMs: trMtime ? Date.parse(trMtime) : 0,
    subagentes: live?.alive ? subagentesDe(transcriptPath, ahora) : [],
    comandos: comandosHijos(p.hijos.get(live?.pid) ?? []),
    ahora,
  });
}
