/**
 * «Jefe»: escribes qué quieres y el panel elige el proyecto y el hilo (flujos/jefe.mjs), crea lo que falte y lanza
 * una sesión del panel (claude -p) con el mensaje. El texto del primer mensaje lo arma el front con static/prompts.js
 * (los mismos textos de Retomar / Seguir hilo / Nuevo hilo), para que el escribano siga el chat igual que siempre.
 *   POST /api/jefe          { texto }  → { decision, alternativas[], auto, fuente, cost }  (cada opción trae `info`)
 *   POST /api/jefe/lanzar   { texto, opcion, prompt, model?, effort?, modo?, cwd? } → { session_id, opcion }
 *                           opcion.accion = enviar_chat: no lanza nada, le escribe `prompt` a ese chat (panel o VS Code)
 * Jarvis (flujos/jarvis.mjs): el modo que maneja el panel, una sesión del panel que sigue viva entre mensajes.
 *   GET  /api/jarvis        { session_id, vivo, estado, model, effort }
 *   POST /api/jarvis        { texto } → { session_id, nueva }   (la crea si no existe)
 *   POST /api/jarvis/nuevo  conversación nueva (archiva la anterior)
 */
import fs from "node:fs";
import path from "node:path";
import { collectSessions } from "../core.mjs";
import { CLI_SESIONES } from "../config.mjs";
import { gestor } from "../agente.mjs";
import { FLUJOS_DIR, INSTRUCCIONES_FILE, listFlujos } from "../flujos/modelo.mjs";
import { createHilo, createProyecto } from "../flujos/cambios.mjs";
import { consultarModelo } from "../flujos/escriba.mjs";
import { carpetaDe, chatsAbiertos, enrutar, normalizar } from "../flujos/jefe.mjs";
import { marcarMotor } from "../motor.mjs";
import { sendToSession } from "../teclado.mjs";
import { estadoJarvis, hablar, jarvisId, reiniciarJarvis } from "../flujos/jarvis.mjs";

const sesiones = () => marcarMotor(collectSessions({ hours: 168, includeArchived: true }).sessions);
// El Jefe no deriva a Jarvis (es quien manda, no un chat de trabajo).
const sinJarvis = (ss) => { const j = CLI_SESIONES.on ? jarvisId(gestor) : null; return j ? ss.filter((s) => s.session_id !== j) : ss; };
const oneLine = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Lo que el front necesita para armar el primer mensaje con prompts.js. */
function info(o, flujos) {
  if (o.accion === "suelto" || o.accion === "enviar_chat") return null;
  if (o.accion === "proyecto_nuevo") {
    const base = path.join(FLUJOS_DIR, o.proyecto_nuevo);
    return { slug: o.proyecto_nuevo, title: o.titulo, ficha_path: path.join(base, "ficha.md"), instrucciones: { exists: false }, historias: [], perfil: null, nuevo: true };
  }
  const p = flujos.projects.find((x) => x.slug === o.proyecto);
  if (!p) return null;
  return { slug: p.slug, title: p.title, ficha_path: p.ficha_path, perfil: p.perfil ?? null,
    instrucciones: { exists: !!p.instrucciones?.exists, path: p.instrucciones?.path ?? path.join(p.path, INSTRUCCIONES_FILE) },
    historias: (p.historias ?? []).map((h) => ({ id: h.id })) };
}

export function register(router) {
  router.post("/api/jefe", async (c) => {
    const ss = sesiones(), flujos = listFlujos(ss);
    const r = await enrutar(c.body.texto, { flujos, sessions: sinJarvis(ss), modelo: (p, s) => consultarModelo(p, s) });
    if (r.ok) for (const o of [r.decision, ...r.alternativas, ...r.tareas.map((t) => t.decision)]) o.info = info(o, flujos);
    c.json(200, { ...r, cli: CLI_SESIONES.on });
  }, { limit: 64 * 1024 });

  router.post("/api/jefe/lanzar", async (c) => {
    const texto = String(c.body.texto ?? "").trim(), prompt = String(c.body.prompt ?? "").trim();
    if (!prompt) return c.json(200, { ok: false, reason: "prompt" });
    const ss = sesiones(), flujos = listFlujos(ss);
    const o = normalizar(c.body.opcion, flujos, chatsAbiertos(sinJarvis(ss), flujos));
    if (!o) return c.json(200, { ok: false, reason: "opcion_invalida" });
    // A un chat abierto: mismo camino que «Enviar» (gestor si es del panel; si no, teclado en VS Code).
    if (o.accion === "enviar_chat") {
      let r;
      if (CLI_SESIONES.on && gestor.esPropia(o.chat)) { try { r = gestor.mensaje(o.chat, prompt); } catch (e) { r = { ok: false, reason: e.reason ?? "error", error: e.message }; } }
      else r = await sendToSession(o.chat, prompt);
      return c.json(200, { ...r, session_id: o.chat, opcion: o, enviado: true });
    }
    if (!CLI_SESIONES.on) return c.json(404, { ok: false, reason: "cli_desactivado" });
    if (o.accion === "proyecto_nuevo") {
      const r = createProyecto(o.proyecto_nuevo, o.titulo, oneLine(texto, 400));
      if (!r.ok) return c.json(200, { ...r, paso: "crear_proyecto" });
    }
    if (o.accion === "hilo_nuevo") {
      const r = createHilo(o.proyecto, o.hilo_nuevo, oneLine(texto, 400));
      if (!r.ok) return c.json(200, { ...r, paso: "crear_hilo" });
    }
    const pedido = String(c.body.cwd ?? "").trim();
    const cwd = pedido && fs.existsSync(pedido) ? pedido : carpetaDe(o.proyecto ?? o.proyecto_nuevo ?? null, flujos, ss);
    try {
      const r = gestor.crear({ cwd, prompt, model: c.body.model || undefined, effort: c.body.effort || undefined, modo: c.body.modo || undefined });
      c.json(200, { ...r, opcion: o, cwd });
    } catch (e) { c.json(e.status ?? 400, { ok: false, reason: e.reason ?? "error", error: e.message }); }
  }, { limit: 128 * 1024 });

  // ---------- Jarvis ----------
  const conJarvis = (c, fn) => {
    if (!CLI_SESIONES.on) return c.json(404, { ok: false, reason: "cli_desactivado" });
    try { c.json(200, fn()); } catch (e) { c.json(e.status ?? 400, { ok: false, reason: e.reason ?? "error", error: e.message }); }
  };
  router.get("/api/jarvis", (c) => conJarvis(c, () => ({ ok: true, ...estadoJarvis(gestor) })));
  router.post("/api/jarvis", (c) => conJarvis(c, () => hablar(gestor, c.body.texto)), { limit: 128 * 1024 });
  router.post("/api/jarvis/nuevo", (c) => conJarvis(c, () => reiniciarJarvis(gestor)));
}
