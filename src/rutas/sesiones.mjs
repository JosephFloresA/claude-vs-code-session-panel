/**
 * Rutas de sesiones de Claude Code, permisos y teclado.
 *   GET  /api/sesiones                 todas las sesiones (?hours=12&archivadas=1&pausa_h=&conflicto_h=)
 *   GET  /api/hoy                      resumen del dia agrupado por repo (Markdown)
 *   GET  /api/actividad?dia=           linea de tiempo del dia, tokens y costo estimado por sesion
 *   GET  /api/costos?mes=AAAA-MM       en que se va el costo del mes: categorias, re-cache tras pausas, contexto, top (costos.mjs)
 *   GET  /api/buscar?q=&dias=          busqueda en todas las conversaciones
 *   GET  /api/git                      estado git de los repos y PR de las sesiones
 *   GET  /api/pendientes               permisos/preguntas que esperan decision (deducidos del transcript)
 *   GET  /api/sesiones/<id>/detalle    ultimos intercambios
 *   GET  /api/sesiones/<id>/pendiente  que espera + clasificacion
 *   POST /api/sesiones/<id>/meta       { pinned?, archived?, note?, custom_title?, seen?, auto_accept?, espacio? }
 *   GET  /api/sesiones/<id>/espacio    espacio de trabajo: { activo, contenido, version, estado, costo_usd } (espacio/espacio.mjs)
 *   GET  /api/sesiones/<id>/espacio/pagina?hist=   la pagina (visual-explainer) del vigente o de una version anterior
 *   GET  /api/sesiones/<id>/espacio/hist           versiones anteriores (cambios de plan o arquitectura)
 *   POST /api/sesiones/<id>/espacio/ahora          actualizar ya, sin esperar el fin del turno
 *   POST /api/sesiones/<id>/enviar     { text }          (teclado.mjs; desactivado si config.keyboard = false)
 *   POST /api/sesiones/<id>/adjunto?name=  (cuerpo binario, 25 MB) → { path } en ADJUNTOS.dir (adjuntos.mjs)
 *   POST /api/sesiones/<id>/cerrar     (teclado.mjs: enfoca su pestaña, verifica el titulo y pulsa Ctrl+F4)
 *   GET  /api/choques?ruta=&horas=&excluir=  choques + otras sesiones abiertas que ya editaron esa ruta o repo (choques.mjs)
 *   POST /api/sesiones/<id>/responder { keys | options } (teclado.mjs; desactivado si config.keyboard = false)
 *   GET  /api/permisos                 modo de aprobacion remota + pedidos
 * Sesiones del panel (motor.mjs + agente.mjs; desactivadas con config.cliSessions.enabled = false):
 *   enviar / responder / cerrar / pendiente derivan al gestor si la sesion es del panel (sin UI Automation).
 *   POST /api/sesiones/nueva           { cwd, prompt, model?, modo?, effort?, verificacion?: { cmd, max_intentos? } } -> { session_id }
 *   POST /api/sesiones/<id>/tarea      { accion: detener | reanudar }   tarea verificable con escalamiento (escalamiento.mjs)
 *   POST /api/sesiones/<id>/permiso    { request_id?, decision: allow|deny, respuestas?, mensaje?, recordar? }
 *   POST /api/sesiones/<id>/interrumpir
 *   POST /api/sesiones/<id>/motor      { model?, modo?, effort? }   modelo/modo al instante; esfuerzo relanzando el proceso
 *   POST /api/sesiones/<id>/al-panel   cierra la pestana de VS Code y deja la sesion al panel
 *   POST /api/sesiones/<id>/a-vscode   el panel la suelta (cierra su proceso); el front la abre en VS Code
 *   GET  /api/sesiones/<id>/vivo       SSE: avisos del proceso (para refrescar al instante)
 *   POST /api/permisos/modo            { on, hours }
 *   POST /api/permisos/decidir         { ids, decision, skip_risky? }
 */
import { collectSessions, openUrl, pendingRequest, sessionDetail, sessionRow, setSessionMeta } from "../core.mjs";
import { dayActivity } from "../actividad.mjs";
import { searchTranscripts } from "../buscar.mjs";
import { gitInfo } from "../git.mjs";
import { dailyMarkdown } from "../hoy.mjs";
import { WAIT_SECS, assessRisk, decide, getHookSeen, getMode, listRequests, setMode } from "../permisos.mjs";
import { num } from "../http/base.mjs";
import { closeSession, pressKeys, sendToSession } from "../teclado.mjs";
import { detectarChoques, marcarRepos, quienEdita } from "../choques.mjs";
import { guardarAdjunto } from "../adjuntos.mjs";
import { buscarArchivo, revelar } from "../revelar.mjs";
import { ADJUNTOS, CLI_SESIONES } from "../config.mjs";
import { gestor } from "../agente.mjs";
import { aliasModelo, escalamiento, marcarMotor, pendientePanel } from "../motor.mjs";
import { procesosDeSesion } from "../core.mjs";
import { analizarMes, marcarCache } from "../costos.mjs";
import { historial, leerEspacio, paginaEspacio, pedirActualizacion } from "../espacio/espacio.mjs";

const SID = "([0-9a-f-]{36})";
const sid = (suffix) => new RegExp(`^\\/api\\/sesiones\\/${SID}\\/${suffix}$`, "i");

const delPanel = (id) => CLI_SESIONES.on && gestor.esPropia(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Ejecuta una accion del gestor y responde { ok:false, reason } ante sus errores. */
const conGestor = (c, fn) => {
  if (!CLI_SESIONES.on) { c.json(404, { ok: false, reason: "cli_desactivado" }); return; }
  try { c.json(200, fn()); } catch (e) { c.json(e.status ?? 400, { ok: false, reason: e.reason ?? "error", error: e.message }); }
};

export function register(router) {
  router.get("/api/sesiones", (c) => {
    const data = collectSessions({
      hours: num(c.query.get("hours"), 12, 1, 168),
      includeArchived: c.query.get("archivadas") === "1",
      staleHours: num(c.query.get("pausa_h"), undefined, 0.25, 168),
      conflictHours: num(c.query.get("conflicto_h"), undefined, 1, 168),
    });
    marcarRepos(data.sessions, detectarChoques(data.sessions));
    marcarMotor(data.sessions);
    marcarCache(data.sessions);
    c.json(200, data);
  });
  // Chequeo previo de un chat antes de editar (regla 2): ¿hay otra sesion abierta tocando ese repo o archivo?
  // otras: sesiones abiertas (menos ?excluir=<id>) que ya editaron esa ruta o repo, aunque aun no haya choque.
  router.get("/api/choques", (c) => {
    const sessions = collectSessions({ hours: 48 }).sessions;
    const ruta = c.query.get("ruta"), horas = num(c.query.get("horas"), undefined, 1, 72);
    c.json(200, { choques: detectarChoques(sessions, { ruta, horas }),
      otras: ruta ? quienEdita(sessions, ruta, { horas, excluir: c.query.get("excluir") }) : [] });
  });
  router.get("/api/hoy", (c) => c.send(200, "text/markdown; charset=utf-8", dailyMarkdown()));
  router.get("/api/costos", (c) => {
    const mes = c.query.get("mes") ?? new Date().toISOString().slice(0, 7);
    try { c.json(200, analizarMes(mes, { forzar: c.query.get("forzar") === "1" })); }
    catch (e) { c.json(400, { ok: false, reason: e.message }); }
  });
  router.get("/api/actividad", (c) => {
    const dia = c.query.get("dia");
    c.json(200, dayActivity(/^\d{4}-\d{2}-\d{2}$/.test(dia ?? "") ? dia : undefined));
  });
  router.get("/api/buscar", (c) => c.json(200, searchTranscripts(String(c.query.get("q") ?? "").slice(0, 200),
    { days: num(c.query.get("dias"), 14, 1, 120) })));
  router.get("/api/git", (c) => c.json(200, gitInfo(collectSessions({ hours: 24 }).sessions)));

  // Solo sesiones vivas de VS Code que esperan tu decision (necesita_input). NO viene del hook (la politica lo bloquea).
  router.get("/api/pendientes", (c) => {
    const out = [];
    for (const s of marcarMotor(collectSessions({ hours: 24 }).sessions)) {
      if (s.state !== "necesita_input") continue;
      const panel = s.motor === "panel";
      if (!panel && (!s.pid || s.entrypoint !== "claude-vscode")) continue;
      let p = null;
      try { p = panel ? pendientePanel(s.session_id) : pendingRequest(s.session_id); } catch {}
      if (!p || p.pending === false) continue;
      const risk = p.kind === "command" ? assessRisk(p.tool, { command: p.detail?.command }) : null;
      out.push({
        session_id: s.session_id, title: s.title, open_url: s.open_url, workspace: s.workspace,
        kind: p.kind, manual: !!p.manual, tool: p.tool, summary: p.summary,
        detail: p.detail ?? null, questions: p.questions ?? null, risky: !!risk, risk_reason: risk, motor: s.motor ?? null,
      });
    }
    c.json(200, { pendientes: out, generated_at: new Date().toISOString() });
  });

  router.get(sid("detalle"), (c) => c.json(200, sessionDetail(c.params[0], { maxTurns: num(c.query.get("turnos"), 8, 1, 400) })));
  // Fila de cualquier sesion (aunque sea vieja): para abrir su conversacion en el panel desde Proyectos.
  router.get(sid("fila"), (c) => {
    const row = sessionRow(c.params[0]);
    if (row) { marcarRepos([row], []); marcarMotor([row]); marcarCache([row]); }
    c.json(row ? 200 : 404, row ?? { error: "Sesión no encontrada" });
  });
  router.get(sid("pendiente"), (c) => {
    let p = null;
    try { p = delPanel(c.params[0]) ? pendientePanel(c.params[0]) : pendingRequest(c.params[0]); } catch {}
    c.json(200, p ?? { pending: false });
  });
  router.post(sid("meta"), (c) => {
    const m = setSessionMeta(c.params[0], c.body);
    if (c.body.espacio) pedirActualizacion(c.params[0]);   // al prenderlo, la primera pasada no espera el fin del turno
    c.json(200, m);
  });
  router.get(sid("espacio"), (c) => c.json(200, leerEspacio(c.params[0])));
  router.get(sid("espacio\/hist"), (c) => c.json(200, historial(c.params[0])));
  router.post(sid("espacio\/ahora"), (c) => c.json(200, pedirActualizacion(c.params[0])));
  router.get(sid("espacio\/pagina"), (c) => {
    const id = c.params[0];
    let row = null; try { row = sessionRow(id); } catch {}
    const html = paginaEspacio(id, { hist: c.query.get("hist"), titulo: row?.title ?? null, workspace: row?.workspace ?? null, tema: c.query.get("tema") });
    if (!html) { c.send(404, "text/html; charset=utf-8", "<!doctype html><meta charset=utf-8><p style='font:14px system-ui;padding:24px;color:#64748b'>Todavía no hay espacio de trabajo para este chat.</p>"); return; }
    c.send(200, "text/html; charset=utf-8", html);
  });
  router.post(sid("enviar"), async (c) => {
    const id = c.params[0], text = String(c.body.text ?? "");
    if (!delPanel(id)) { c.json(200, await sendToSession(id, text)); return; }
    try { c.json(200, gestor.mensaje(id, text)); } catch (e) { c.json(200, { ok: false, reason: e.reason ?? "error", error: e.message }); }
  }, { limit: 128 * 1024 });
  router.post(sid("adjunto"), (c) => c.json(200, guardarAdjunto(c.params[0], c.query.get("name"), c.body)),
    { limit: ADJUNTOS.maxBytes, raw: true });
  // Abrir la carpeta de un archivo que la sesion menciona (lo ubica por nombre en sus documentos o su transcripcion).
  router.post(sid("revelar"), (c) => {
    const p = buscarArchivo(c.params[0], c.body.nombre);
    c.json(200, p ? revelar(p) : { ok: false, reason: "no_encontrado" });
  });
  router.post("/api/revelar", (c) => c.json(200, revelar(c.body.path)));
  router.post(sid("cerrar"), async (c) => c.json(200, delPanel(c.params[0]) ? gestor.dormir(c.params[0]) : await closeSession(c.params[0])));
  router.post(sid("responder"), async (c) => c.json(200, delPanel(c.params[0])
    ? gestor.responderComoTeclas(c.params[0], { keys: c.body.keys, options: c.body.options })
    : await pressKeys(c.params[0], { keys: c.body.keys, options: c.body.options })));

  // ---------- sesiones del panel ----------
  router.post("/api/sesiones/nueva", (c) => conGestor(c, () => {
    const b = c.body, cwd = String(b.cwd ?? "").trim(), v = b.verificacion;
    if (v?.cmd && !String(v.cmd).trim()) throw Object.assign(new Error("Falta el comando de verificación"), { reason: "verificacion" });
    const r = gestor.crear({ cwd, prompt: b.prompt, model: b.model || undefined, modo: b.modo || undefined, effort: b.effort || undefined });
    if (v?.cmd) r.tarea = escalamiento.vigilar(r.session_id, { cmd: v.cmd, cwd, model: b.model, effort: b.effort, maxIntentos: v.max_intentos });
    return r;
  }), { limit: 128 * 1024 });
  router.post(sid("tarea"), (c) => conGestor(c, () => (c.body.accion === "reanudar" ? escalamiento.reanudar(c.params[0]) : escalamiento.detener(c.params[0]))));
  router.post(sid("permiso"), (c) => conGestor(c, () => gestor.decidir(c.params[0], c.body.request_id ? String(c.body.request_id) : null,
    { decision: c.body.decision, respuestas: c.body.respuestas, mensaje: c.body.mensaje, recordar: c.body.recordar === true })), { limit: 64 * 1024 });
  router.post(sid("interrumpir"), (c) => conGestor(c, () => gestor.interrumpir(c.params[0])));
  router.post(sid("motor"), (c) => conGestor(c, () => gestor.configurar(c.params[0], { model: c.body.model, modo: c.body.modo, effort: c.body.effort })));
  router.post(sid("a-vscode"), (c) => conGestor(c, () => ({ ...gestor.soltar(c.params[0]), open_url: openUrl(c.params[0]) })));
  // Pasar al panel: cierra la pestana de VS Code (UI Automation), espera a que su proceso termine y la registra.
  router.post(sid("al-panel"), async (c) => {
    const id = c.params[0];
    if (!CLI_SESIONES.on) { c.json(404, { ok: false, reason: "cli_desactivado" }); return; }
    if (gestor.esPropia(id)) { c.json(200, { ok: true, ya: true }); return; }
    const row = sessionRow(id);
    if (!row?.cwd) { c.json(404, { ok: false, reason: "not_found" }); return; }
    const ajenos = () => procesosDeSesion(id);
    if (ajenos().some((p) => p.entrypoint === "claude-vscode")) {
      const r = await closeSession(id);
      if (!r?.ok) { c.json(200, { ok: false, reason: `cerrar_pestana:${r?.reason ?? "error"}` }); return; }
      for (let i = 0; i < 20 && ajenos().length; i++) await sleep(500);
    }
    const quedan = ajenos();
    if (quedan.length) { c.json(200, { ok: false, reason: "sigue_abierta", procesos: quedan }); return; }
    try { c.json(200, gestor.adoptar(id, { cwd: row.cwd, model: aliasModelo(row.model) })); }
    catch (e) { c.json(200, { ok: false, reason: e.reason ?? "error", error: e.message }); }
  });
  router.get(sid("vivo"), (c) => {
    if (!delPanel(c.params[0])) { c.json(404, { ok: false, reason: "no_es_del_panel" }); return; }
    c.res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    const out = (e) => c.res.write(`data: ${JSON.stringify({ seq: e.seq, tipo: e.tipo, texto: e.texto ?? null })}\n\n`);
    c.res.write(": ok\n\n");
    const off = gestor.suscribir(c.params[0], out);
    const ping = setInterval(() => c.res.write(": ping\n\n"), 25000);
    c.req.on("close", () => { off(); clearInterval(ping); });
  });

  router.get("/api/permisos", (c) => c.json(200, { mode: getMode(), wait_secs: WAIT_SECS, requests: listRequests(), hook: getHookSeen() }));
  router.post("/api/permisos/modo", (c) => c.json(200, setMode(!!c.body.on, Number(c.body.hours) || 4)));
  router.post("/api/permisos/decidir", (c) => {
    const ids = Array.isArray(c.body.ids) ? c.body.ids.filter((x) => typeof x === "string").slice(0, 100) : [];
    c.json(200, { changed: decide(ids, c.body.decision, { skipRisky: !!c.body.skip_risky }) });
  });
}
