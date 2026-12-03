/**
 * Sesiones del panel: el panel es dueño del proceso `claude -p` en vez de una pestaña de VS Code.
 *
 * Cada sesión tiene un dueño: VS Code (UI Automation, teclado.mjs) o el panel (este módulo). Las rutas de siempre
 * (enviar, responder, cerrar, pendiente) miran el dueño y derivan aquí; el front casi no distingue.
 *
 * Protocolo (claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio):
 *   mensaje        → stdin  {type:"user", message:{role:"user", content}}
 *   permiso        ← stdout {type:"control_request", request:{subtype:"can_use_tool", tool_name, input, permission_suggestions}}
 *                  → stdin  {type:"control_response", response:{subtype:"success", request_id, response:{behavior,...}}}
 *   pregunta       = permiso de AskUserQuestion; se aprueba con updatedInput.answers = { "<pregunta>": "<etiqueta>" }
 *   salir de plan  = permiso de ExitPlanMode
 *   no preguntar   = allow + updatedPermissions (las sugerencias del CLI, con destino "session"); ademas se guardan
 *                    en el registro y se repasan con --allowedTools al relanzar, para que duren toda la conversacion
 *   interrumpir    → stdin  control_request {subtype:"interrupt"}
 *   modelo / modo  → stdin  control_request {subtype:"set_model", model} | {subtype:"set_permission_mode", mode}
 *   esfuerzo       → no hay control_request documentado: se relanza el proceso con --effort (con --resume; en Opus 5.5 y
 *                    Sonnet 5.5 cambiar el esfuerzo no invalida la caché). Los mensajes que llegan mientras tanto
 *                    esperan en una cola y se envían al proceso nuevo.
 * El protocolo no es una API pública documentada: todo lo que depende de su forma vive en este archivo
 * (probado con el CLI de CLI_SESIONES.probado; test/agente.test.mjs lo cubre con un CLI falso).
 *
 * Ciclo de vida: el proceso vive mientras trabaja. Inactivo (sin turno ni permisos) por CLI_SESIONES.idleMin, se
 * cierra solo; el próximo mensaje lo relanza con --resume. El registro (dueño, carpeta, modelo, modo) está en
 * panel.db, así que reiniciar el panel solo corta un turno en curso.
 */
import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { CLI_SESIONES, DB_PATH, ESCRIBA } from "./config.mjs";

const MAX_EVENTOS = 500;
const clip = (s, n) => { const t = String(s ?? ""); return t.length > n ? `${t.slice(0, n)}…` : t; };
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const err = (reason, message, status = 400, extra = {}) => Object.assign(new Error(message), { reason, status, ...extra });
/** Herramientas que son decisiones de la persona: el auto-aceptar nunca las responde. */
export const DECISIONES = new Set(["AskUserQuestion", "ExitPlanMode"]);
export const MODOS = new Set(["default", "acceptEdits", "plan", "bypassPermissions"]);
export const MODELOS = new Set(["opus", "sonnet", "haiku", "fable", "opusplan"]);
export const ESFUERZOS = new Set(["low", "medium", "high", "xhigh", "max"]);

/** Argumentos del CLI. nueva: fija el id (--session-id); si no, retoma (--resume). */
export function argumentosCli({ sessionId, nueva = false, model, permissionMode, effort, allowedTools = [] } = {}) {
  const a = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio"];
  if (sessionId) a.push(nueva ? "--session-id" : "--resume", String(sessionId));
  if (model) a.push("--model", String(model));
  if (permissionMode && MODOS.has(permissionMode)) a.push("--permission-mode", permissionMode);
  if (effort && ESFUERZOS.has(effort)) a.push("--effort", effort);
  if (allowedTools.length) a.push("--allowedTools", ...allowedTools);   // variadico: siempre al final
  return a;
}

/** Respuesta a una pregunta AskUserQuestion: { "<texto de la pregunta>": "<etiqueta elegida>" }. */
export function respuestasPregunta(input, elegidas) {
  const answers = {};
  for (const [i, q] of (input?.questions ?? []).entries()) {
    const v = elegidas?.[q.question] ?? elegidas?.[i];
    if (v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && !v.length)) answers[q.question] = Array.isArray(v) ? v.join(", ") : String(v);
  }
  return answers;
}

/** Reglas sugeridas por el CLI, pero solo para esta sesión (no escribe settings en el repo). */
export const reglasDeSesion = (sugerencias) => (Array.isArray(sugerencias) ? sugerencias : [])
  .filter((s) => s && typeof s === "object").map((s) => ({ ...s, destination: "session" }));

/** Reglas «permitir» de las sugerencias, en el formato de --allowedTools: Herramienta(contenido) o Herramienta. */
export function reglasPermitidas(sugerencias) {
  const out = [];
  for (const s of Array.isArray(sugerencias) ? sugerencias : []) {
    if (s?.type !== "addRules" || (s.behavior && s.behavior !== "allow")) continue;
    for (const r of s.rules ?? []) if (r?.toolName) out.push(r.ruleContent ? `${r.toolName}(${r.ruleContent})` : String(r.toolName));
  }
  return out;
}
const leerReglas = (reg) => { try { const x = JSON.parse(reg?.reglas ?? "[]"); return Array.isArray(x) ? x.map(String) : []; } catch { return []; } };

/** Convierte una línea del CLI en eventos (sin el pensamiento interno). */
export function normalizar(m) {
  const out = [];
  if (m.type === "system" && m.subtype === "init") out.push({ tipo: "inicio", session_id: m.session_id, model: m.model, modo: m.permissionMode });
  else if (m.type === "assistant") {
    for (const c of m.message?.content ?? []) {
      if (c.type === "text" && c.text) out.push({ tipo: "texto", texto: clip(c.text, 4000) });
      else if (c.type === "tool_use") out.push({ tipo: "herramienta", id: c.id, nombre: c.name });
    }
  } else if (m.type === "result") {
    out.push({ tipo: "fin_turno", ok: !m.is_error, subtipo: m.subtype, costo: m.total_cost_usd ?? 0, texto: m.is_error ? clip(m.result, 500) : undefined });
  }
  return out;
}

// ---------- registro persistente (panel.db) ----------
const REGISTRO_SQL = `
CREATE TABLE IF NOT EXISTS panel_cli_sesiones (
  session_id  TEXT PRIMARY KEY,
  cwd         TEXT NOT NULL,
  model       TEXT,
  modo        TEXT,
  iniciada    INTEGER NOT NULL DEFAULT 0,   -- 1: ya existe la transcripción (se retoma con --resume)
  reglas      TEXT,                         -- JSON: reglas «no volver a preguntar» (--allowedTools al relanzar)
  effort      TEXT,                         -- esfuerzo (--effort); null = el del modelo o de la configuración
  creada      TEXT,
  actualizada TEXT
);`;

/** Registro en SQLite. memoria: true para los tests. */
export function crearRegistro({ memoria = false, dbPath = DB_PATH } = {}) {
  if (memoria) {
    const m = new Map();
    return { get: (sid) => m.get(sid) ?? null, list: () => [...m.values()], put: (r) => m.set(r.session_id, { ...m.get(r.session_id), ...r }), del: (sid) => m.delete(sid) };
  }
  const abrir = () => {
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 3000;");
    db.exec(REGISTRO_SQL);
    const cols = db.prepare("PRAGMA table_info(panel_cli_sesiones)").all().map((c) => c.name);
    if (!cols.includes("reglas")) db.exec("ALTER TABLE panel_cli_sesiones ADD COLUMN reglas TEXT");
    if (!cols.includes("effort")) db.exec("ALTER TABLE panel_cli_sesiones ADD COLUMN effort TEXT");
    return db;
  };
  const conDb = (fn) => { const db = abrir(); try { return fn(db); } finally { db.close(); } };
  return {
    get: (sid) => conDb((db) => db.prepare("SELECT * FROM panel_cli_sesiones WHERE session_id = ?").get(sid) ?? null),
    list: () => conDb((db) => db.prepare("SELECT * FROM panel_cli_sesiones").all()),
    put: (r) => conDb((db) => {
      const now = new Date().toISOString();
      const prev = db.prepare("SELECT * FROM panel_cli_sesiones WHERE session_id = ?").get(r.session_id);
      const x = { ...prev, ...r };
      db.prepare(`INSERT INTO panel_cli_sesiones (session_id, cwd, model, modo, iniciada, reglas, effort, creada, actualizada) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET cwd = excluded.cwd, model = excluded.model, modo = excluded.modo, iniciada = excluded.iniciada, reglas = excluded.reglas, effort = excluded.effort, actualizada = excluded.actualizada`)
        .run(x.session_id, x.cwd, x.model ?? null, x.modo ?? null, x.iniciada ? 1 : 0, x.reglas ?? null, x.effort ?? null, prev?.creada ?? now, now);
    }),
    del: (sid) => conDb((db) => db.prepare("DELETE FROM panel_cli_sesiones WHERE session_id = ?").run(sid)),
  };
}

/** auto_accept de la sesión (el mismo interruptor del panel, en agent_session_meta). */
function autoAceptarDesdeDb(sid) {
  try {
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    try { return !!db.prepare("SELECT auto_accept FROM agent_session_meta WHERE session_id = ?").get(sid)?.auto_accept; }
    finally { db.close(); }
  } catch { return false; }
}

/**
 * Gestor de sesiones del panel. exe/prefijo/env permiten usar un CLI falso en los tests.
 * @param {{ exe?: string, prefijo?: string[], env?: object, registro?: object, autoAceptar?: (sid: string) => boolean, idleMs?: number }} opts
 */
export function crearGestor({ exe = ESCRIBA.claude, prefijo = [], env, registro = crearRegistro(), autoAceptar = autoAceptarDesdeDb,
  idleMs = CLI_SESIONES.idleMin * 60_000 } = {}) {
  const vivos = new Map();          // session_id -> proceso y estado en memoria
  const baseEnv = env ?? Object.fromEntries(Object.entries(process.env)
    .filter(([k]) => !/^(VSCODE_|ELECTRON_|CHROME_CRASHPAD|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_SSE_PORT)/i.test(k)));
  const subs = new Map();           // session_id -> Set(fn): avisos en vivo para el front (SSE)

  function emitir(v, ev) {
    const e = { seq: ++v.seq, t: Date.now(), ...ev };
    v.eventos.push(e);
    if (v.eventos.length > MAX_EVENTOS) v.eventos.splice(0, v.eventos.length - MAX_EVENTOS);
    for (const fn of subs.get(v.sid) ?? []) { try { fn(e); } catch { /* suscriptor caído */ } }
  }
  const escribir = (v, obj) => { if (v.proc?.stdin.writable) v.proc.stdin.write(`${JSON.stringify(obj)}\n`); };
  const controlar = (v, request) => escribir(v, { type: "control_request", request_id: crypto.randomUUID(), request });
  const responder = (v, request_id, response) => escribir(v, { type: "control_response", response: { subtype: "success", request_id, response } });

  // Inactividad: sin turno ni permisos pendientes por idleMs → se cierra la entrada y el CLI termina.
  function rearmar(v) {
    clearTimeout(v.idle);
    if (v.estado === "esperando" && !v.pendientes.size && idleMs > 0) {
      v.idle = setTimeout(() => { if (v.estado === "esperando" && !v.pendientes.size) { emitir(v, { tipo: "aviso", texto: "Proceso dormido por inactividad; el próximo mensaje lo retoma" }); v.proc?.stdin.end(); } }, idleMs);
      v.idle.unref?.();
    }
  }

  function alPedido(v, m) {
    const r = m.request ?? {};
    if (r.subtype !== "can_use_tool") {
      // Pedidos que el panel no maneja (hooks del SDK, MCP del host...): error explícito para no colgar el turno.
      escribir(v, { type: "control_response", response: { subtype: "error", request_id: m.request_id, error: `no soportado: ${r.subtype}` } });
      emitir(v, { tipo: "aviso", texto: `Pedido de control no soportado: ${r.subtype}` });
      return;
    }
    const p = { request_id: m.request_id, herramienta: r.tool_name, input: r.input ?? {}, descripcion: r.description ?? r.input?.description ?? "",
      sugerencias: r.permission_suggestions ?? [], decision: DECISIONES.has(r.tool_name), at: new Date().toISOString() };
    if (!p.decision && autoAceptar(v.sid)) {
      responder(v, p.request_id, { behavior: "allow", updatedInput: p.input });
      emitir(v, { tipo: "permiso_resuelto", request_id: p.request_id, herramienta: p.herramienta, decision: "allow", auto: true });
      return;
    }
    v.pendientes.set(p.request_id, p);
    v.estado = "permiso";
    clearTimeout(v.idle);
    emitir(v, { tipo: "permiso", request_id: p.request_id, herramienta: p.herramienta });
  }

  function alLinea(v, line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.type === "control_request") return alPedido(v, m);
    if (m.type === "control_response") return;
    if (m.type === "control_cancel_request") {          // el CLI retiró un permiso (p. ej. tras interrumpir)
      if (v.pendientes.delete(m.request_id)) emitir(v, { tipo: "permiso_resuelto", request_id: m.request_id, decision: "cancelado" });
      return;
    }
    for (const ev of normalizar(m)) {
      if (ev.tipo === "inicio") {
        if (ev.session_id && ev.session_id !== v.sid) emitir(v, { tipo: "aviso", texto: `El CLI abrió otra sesión (${ev.session_id})` });
        v.model = ev.model ?? v.model; v.modo = ev.modo ?? v.modo;
        if (!v.iniciada) { v.iniciada = true; registro.put({ session_id: v.sid, cwd: v.cwd, iniciada: true }); }
        continue;                                          // se repite en cada turno: no es noticia
      }
      if (ev.tipo === "fin_turno") { v.costo += ev.costo; v.estado = v.pendientes.size ? "permiso" : "esperando"; }
      emitir(v, ev);
      if (ev.tipo === "fin_turno") {
        rearmar(v);
        if (v.reiniciar && !v.pendientes.size) { clearTimeout(v.idle); v.proc?.stdin.end(); }
      }
    }
  }

  /** Lanza el proceso de una sesión registrada (nueva: --session-id; si no, --resume). */
  function lanzar(reg, { nueva = false } = {}) {
    if (!reg.cwd || !fs.existsSync(reg.cwd)) throw err("cwd", `La carpeta de la sesión no existe: ${reg.cwd}`);
    const v = { sid: reg.session_id, cwd: reg.cwd, model: reg.model ?? null, modo: reg.modo ?? "default", effort: reg.effort ?? null, iniciada: !!reg.iniciada,
      estado: "trabajando", costo: vivos.get(reg.session_id)?.costo ?? 0, reiniciar: false, cola: [], seq: vivos.get(reg.session_id)?.seq ?? 0, eventos: [], pendientes: new Map(), proc: null, idle: null, salida: null };
    vivos.set(v.sid, v);
    const proc = spawn(exe, [...prefijo, ...argumentosCli({ sessionId: v.sid, nueva, model: reg.model, permissionMode: reg.modo, effort: reg.effort, allowedTools: leerReglas(reg) })],
      { cwd: v.cwd, env: baseEnv, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    v.proc = proc;
    let buf = "", stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) alLinea(v, line); }
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (d) => { stderr = clip(stderr + d, 4000); });
    proc.on("error", (e) => { v.estado = "dormida"; emitir(v, { tipo: "error", texto: `No se pudo lanzar el CLI: ${e.message}` }); });
    proc.on("close", (code) => {
      clearTimeout(v.idle);
      v.estado = "dormida"; v.salida = code; v.pendientes.clear(); v.proc = null;
      emitir(v, { tipo: "cerrada", codigo: code, stderr: code ? clip(stderr.replace(/Warning: claude\.ai MCP servers blocked[^\n]*\n?/g, ""), 1000) : undefined });
      // Relanzamiento pedido (cambio de esfuerzo): el proceso nuevo retoma la sesión y recibe lo que quedó en cola.
      if (v.reiniciar || v.cola.length) {
        const reg2 = registro.get(v.sid);
        if (reg2 && v.cola.length) {
          try {
            const nv = lanzar(reg2, { nueva: !reg2.iniciada });
            for (const t of v.cola) escribir(nv, { type: "user", message: { role: "user", content: t } });
          } catch (e) { emitir(v, { tipo: "error", texto: `No se pudo relanzar: ${e.message}` }); }
        }
        v.cola = []; v.reiniciar = false;
      }
    });
    emitir(v, { tipo: "proceso", pid: proc.pid, nueva });
    return v;
  }

  const vivo = (sid) => { const v = vivos.get(sid); return v?.proc ? v : null; };
  function registrada(sid) {
    if (!SID_RE.test(String(sid ?? ""))) throw err("session_invalida", "id de sesión inválido");
    const reg = registro.get(sid);
    if (!reg) throw err("no_es_del_panel", "Esa sesión no corre con el CLI de este panel", 409);
    return reg;
  }
  /** Proceso de la sesión, lanzándolo (--resume) si estaba dormida. */
  const asegurar = (sid) => { if (vivo(sid)) return vivo(sid); const reg = registrada(sid); return lanzar(reg, { nueva: !reg.iniciada }); };

  // ---------- API ----------

  /** Sesión nueva: elige el id, la registra, lanza el CLI y manda el primer mensaje. */
  function crear({ cwd, prompt, model, modo, effort, reglas = [] } = {}) {
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw err("cwd", "La carpeta no existe");
    if (!String(prompt ?? "").trim()) throw err("prompt", "Falta el primer mensaje");
    if (model && !MODELOS.has(model)) throw err("model", "Modelo inválido");
    if (modo && !MODOS.has(modo)) throw err("modo", "Modo inválido");
    if (effort && !ESFUERZOS.has(effort)) throw err("effort", "Esfuerzo inválido");
    const sid = crypto.randomUUID();
    // reglas: --allowedTools desde el inicio (p. ej. Jarvis: las lecturas de la CLI no piden permiso).
    const reg = { session_id: sid, cwd, model: model || null, modo: modo || "default", effort: effort || null, iniciada: false,
      reglas: Array.isArray(reglas) && reglas.length ? JSON.stringify(reglas.map(String)) : null };
    registro.put(reg);
    try { lanzar(reg, { nueva: true }); } catch (e) { registro.del(sid); throw e; }
    mensaje(sid, prompt);
    return { ok: true, session_id: sid };
  }

  /** Pasa una sesión existente (cerrada en VS Code) al panel. No lanza nada hasta el próximo mensaje. */
  function adoptar(sid, { cwd, model } = {}) {
    if (!SID_RE.test(String(sid ?? ""))) throw err("session_invalida", "id de sesión inválido");
    if (!cwd || !fs.existsSync(cwd)) throw err("cwd", "No sé en qué carpeta corre esa sesión");
    const prev = registro.get(sid);
    registro.put({ session_id: sid, cwd, model: prev?.model ?? (model && MODELOS.has(model) ? model : null), modo: prev?.modo ?? "default", iniciada: true });
    return { ok: true };
  }

  /** Deja de manejar la sesión: cierra el proceso y la saca del registro (vuelve a VS Code o se termina). */
  function soltar(sid) {
    const v = vivo(sid);
    if (v) v.proc.kill();
    registro.del(sid);
    return { ok: true };
  }

  function mensaje(sid, texto) {
    const t = String(texto ?? "");
    if (!t.trim()) throw err("no_text", "Mensaje vacío");
    if (t.length > 100_000) throw err("too_long", "Mensaje demasiado largo");
    const v = asegurar(sid);
    if (v.reiniciar) {
      // Se está relanzando (cambio de esfuerzo): el mensaje espera al proceso nuevo.
      v.cola.push(t);
      if (v.estado === "esperando" && !v.pendientes.size) v.proc?.stdin.end();
      emitir(v, { tipo: "usuario", texto: clip(t, 300) });
      return { ok: true, en_cola: true };
    }
    escribir(v, { type: "user", message: { role: "user", content: t } });
    if (v.estado !== "permiso") v.estado = "trabajando";
    clearTimeout(v.idle);
    emitir(v, { tipo: "usuario", texto: clip(t, 300) });
    return { ok: true };
  }

  /**
   * Responde un permiso pendiente. decision: "allow" | "deny".
   * respuestas: AskUserQuestion ({índice|pregunta: etiqueta(s)}). mensaje: motivo del deny. recordar: no volver a preguntar.
   */
  function decidir(sid, request_id, { decision, respuestas, mensaje: motivo, recordar = false } = {}) {
    const v = vivo(sid);
    if (!v) throw err("dormida", "La sesión no tiene un permiso en espera", 409);
    const p = v.pendientes.get(request_id) ?? (!request_id ? [...v.pendientes.values()][0] : null);
    if (!p) throw err("no_pendiente", "Permiso inexistente o ya resuelto", 409);
    let response;
    if (decision === "allow") {
      let input = p.input;
      if (p.herramienta === "AskUserQuestion") {
        const answers = respuestasPregunta(p.input, respuestas);
        if (Object.keys(answers).length < (p.input?.questions ?? []).length) throw err("respuestas", "Faltan respuestas");
        input = { ...p.input, answers };
      }
      response = { behavior: "allow", updatedInput: input };
      if (recordar && !p.decision) {
        response.updatedPermissions = reglasDeSesion(p.sugerencias);
        const reg = registro.get(sid);
        const nuevas = reglasPermitidas(p.sugerencias);
        if (reg && nuevas.length) registro.put({ ...reg, reglas: JSON.stringify([...new Set([...leerReglas(reg), ...nuevas])].slice(-50)) });
      }
    } else if (decision === "deny") {
      response = { behavior: "deny", message: String(motivo || "La persona lo rechazó desde el panel.") };
    } else throw err("decision", "Decisión inválida");
    responder(v, p.request_id, response);
    v.pendientes.delete(p.request_id);
    if (!v.pendientes.size) v.estado = "trabajando";
    emitir(v, { tipo: "permiso_resuelto", request_id: p.request_id, herramienta: p.herramienta, decision, recordar: !!response.updatedPermissions });
    return { ok: true };
  }

  /**
   * Adaptador para los botones de siempre (POST /responder): keys ["1"] aprueba, ["2"]/["esc"] rechaza;
   * options [etiqueta] responde una pregunta de una sola opción.
   */
  function responderComoTeclas(sid, { keys, options } = {}) {
    const v = vivo(sid);
    const p = v && [...v.pendientes.values()][0];
    if (!p) return { ok: false, reason: "no_dialog" };
    try {
      if (Array.isArray(options) && options.length) {
        if (p.herramienta !== "AskUserQuestion") return { ok: false, reason: "no_dialog" };
        decidir(sid, p.request_id, { decision: "allow", respuestas: { 0: options.length > 1 ? options : options[0] } });
      } else {
        const ks = (Array.isArray(keys) ? keys : []).map((k) => String(k).toLowerCase());
        if (ks.includes("1") || ks.includes("enter")) decidir(sid, p.request_id, { decision: "allow" });
        else if (ks.includes("2") || ks.includes("esc")) decidir(sid, p.request_id, { decision: "deny" });
        else return { ok: false, reason: "no_keys" };
      }
      return { ok: true };
    } catch (e) { return { ok: false, reason: e.reason ?? "error" }; }
  }

  function interrumpir(sid) {
    const v = vivo(sid);
    if (!v) return { ok: false, reason: "dormida" };
    controlar(v, { subtype: "interrupt" });
    emitir(v, { tipo: "aviso", texto: "Interrupción pedida" });
    return { ok: true };
  }

  /** Cierra el proceso (la sesión sigue siendo del panel y se retoma con el próximo mensaje). */
  function dormir(sid, { forzar = false } = {}) {
    const v = vivo(sid);
    if (!v) return { ok: true, ya: true };
    if (forzar || v.estado === "trabajando" || v.pendientes.size) v.proc.kill(); else v.proc.stdin.end();
    return { ok: true };
  }

  /**
   * Cambia modelo, modo y/o esfuerzo: queda en el registro. Si el proceso vive, modelo y modo se aplican al instante
   * (control_request); el esfuerzo, relanzando el proceso al terminar el turno en curso (o ya, si está esperando).
   */
  function configurar(sid, { model, modo, effort } = {}) {
    const reg = registrada(sid);
    if (effort !== undefined && effort !== null && effort !== "" && !ESFUERZOS.has(effort)) throw err("effort", "Esfuerzo inválido");
    if (model !== undefined && model !== null && model !== "" && !MODELOS.has(model)) throw err("model", "Modelo inválido");
    if (modo !== undefined && modo !== null && modo !== "" && !MODOS.has(modo)) throw err("modo", "Modo inválido");
    const patch = { session_id: sid };
    if (model) patch.model = model;
    if (modo) patch.modo = modo;
    if (effort) patch.effort = effort;
    registro.put({ ...reg, ...patch });
    const v = vivo(sid);
    if (v && effort && effort !== v.effort) {
      v.reiniciar = true; v.effort = effort;
      emitir(v, { tipo: "aviso", texto: `Esfuerzo ${effort}: se aplica ${v.estado === "esperando" && !v.pendientes.size ? "ya" : "al terminar este turno"}` });
      if (v.estado === "esperando" && !v.pendientes.size) { clearTimeout(v.idle); v.proc.stdin.end(); }
    }
    if (v) {
      if (model) { controlar(v, { subtype: "set_model", model }); v.model = model; }
      if (modo) { controlar(v, { subtype: "set_permission_mode", mode: modo }); v.modo = modo; }
      emitir(v, { tipo: "aviso", texto: `Cambiado${model ? ` · modelo ${model}` : ""}${modo ? ` · modo ${modo}` : ""}` });
    }
    return estado(sid);
  }

  /** Estado de una sesión del panel (null si no es del panel). */
  function estado(sid) {
    const reg = registro.get(sid);
    if (!reg) return null;
    const v = vivos.get(sid);
    const activo = !!v?.proc;
    return {
      session_id: sid, cwd: reg.cwd, model: (activo && v.model) || reg.model || null, modo: (activo && v.modo) || reg.modo || "default", effort: reg.effort ?? null,
      vivo: activo, pid: activo ? v.proc.pid : null, estado: activo ? v.estado : "dormida", costo: Number((v?.costo ?? 0).toFixed(4)),
      pendientes: activo ? [...v.pendientes.values()] : [], reglas: leerReglas(reg), ultimo_error: !activo && v?.salida ? v.eventos.findLast((e) => e.tipo === "cerrada")?.stderr ?? null : null,
    };
  }

  return {
    crear, adoptar, soltar, mensaje, decidir, responderComoTeclas, interrumpir, dormir, configurar, estado,
    esPropia: (sid) => !!registro.get(sid),
    propias: () => registro.list().map((r) => r.session_id),
    eventos: (sid, desde = 0) => (vivos.get(sid)?.eventos ?? []).filter((e) => e.seq > desde),
    suscribir: (sid, fn) => { if (!subs.has(sid)) subs.set(sid, new Set()); subs.get(sid).add(fn); return () => subs.get(sid)?.delete(fn); },
    cerrarTodo: () => { for (const v of vivos.values()) v.proc?.kill(); },
  };
}

/** Versión del CLI instalada (para avisar si no es la probada). */
export function versionCli(exe = ESCRIBA.claude) {
  return new Promise((resolve) => {
    execFile(exe, ["--version"], { timeout: 15000, windowsHide: true }, (e, out) => resolve(e ? null : (String(out).match(/\d+\.\d+\.\d+/)?.[0] ?? null)));
  });
}

let instancia = null;
/** Gestor único del servidor (perezoso: no abre la base hasta usarse). */
export const gestor = new Proxy({}, { get: (_, k) => (instancia ??= crearGestor())[k] });
