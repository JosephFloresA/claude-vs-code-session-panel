// Sesiones del panel (src/agente.mjs y src/motor.mjs) contra un CLI falso (fixtures/claude-falso.mjs).
// Nunca lanza el CLI real ni lee la configuración, las sesiones o los proyectos reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-agente-"));
Object.assign(process.env, { PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"), PANEL_SCRIBE: "0", CLAUDE_CONFIG_DIR: path.join(TMP, "claude") });
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
const { crearGestor, crearRegistro, argumentosCli, respuestasPregunta, normalizar, reglasDeSesion, reglasPermitidas } = await import("../src/agente.mjs");
const { marcarMotor, pendientePanel, aliasModelo } = await import("../src/motor.mjs");

const FALSO = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "claude-falso.mjs");
const nuevo = (opts = {}) => {
  const auto = new Set();
  const g = crearGestor({ exe: process.execPath, prefijo: [FALSO], env: { ...process.env }, registro: crearRegistro({ memoria: true }),
    autoAceptar: (sid) => auto.has(sid), idleMs: 0, ...opts });
  g.auto = auto;
  return g;
};

/** Espera el primer evento (con seq > desde) que cumple pred. */
function esperar(g, sid, pred, desde = 0, ms = 5000) {
  return new Promise((resolve, reject) => {
    const hit = g.eventos(sid, desde).find(pred);
    if (hit) return resolve(hit);
    const t = setTimeout(() => { off(); reject(new Error(`timeout: ${JSON.stringify(g.eventos(sid).map((e) => e.tipo + ":" + (e.texto ?? "")))}`)); }, ms);
    const off = g.suscribir(sid, (e) => { if (e.seq > desde && pred(e)) { clearTimeout(t); off(); resolve(e); } });
  });
}
const textos = (g, sid) => g.eventos(sid).filter((e) => e.tipo === "texto").map((e) => e.texto);
const dormir = async (g, sid) => { g.dormir(sid); await esperar(g, sid, (e) => e.tipo === "cerrada"); };

test("argumentosCli: nueva fija el id, si no retoma; modelo y modo", () => {
  const base = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio"];
  assert.deepEqual(argumentosCli({ sessionId: "s", nueva: true, model: "haiku", permissionMode: "plan" }), [...base, "--session-id", "s", "--model", "haiku", "--permission-mode", "plan"]);
  assert.deepEqual(argumentosCli({ sessionId: "s" }), [...base, "--resume", "s"]);
  assert.ok(!argumentosCli({ permissionMode: "inventado" }).includes("--permission-mode"));
});

test("respuestasPregunta, reglas y normalizar", () => {
  const input = { questions: [{ question: "¿A?" }, { question: "¿B?" }] };
  assert.deepEqual(respuestasPregunta(input, { 0: "x", "¿B?": ["y", "z"] }), { "¿A?": "x", "¿B?": "y, z" });
  assert.deepEqual(respuestasPregunta(input, { 0: "", 1: [] }), {});
  assert.deepEqual(reglasDeSesion([{ type: "addRules", destination: "localSettings" }, null]), [{ type: "addRules", destination: "session" }]);
  assert.deepEqual(reglasPermitidas([{ type: "addRules", behavior: "allow", rules: [{ toolName: "Bash", ruleContent: "npm test" }, { toolName: "WebFetch" }] },
    { type: "addRules", behavior: "deny", rules: [{ toolName: "Bash", ruleContent: "rm" }] }, { type: "setMode", mode: "acceptEdits" }]), ["Bash(npm test)", "WebFetch"]);
  assert.deepEqual(argumentosCli({ allowedTools: ["Bash(x)"] }).slice(-2), ["--allowedTools", "Bash(x)"]);
  const ev = normalizar({ type: "assistant", message: { content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "hola" }, { type: "tool_use", id: "t", name: "Bash", input: {} }] } });
  assert.deepEqual(ev.map((e) => e.tipo), ["texto", "herramienta"]);
  assert.deepEqual(normalizar({ type: "system", subtype: "thinking_tokens" }), []);
  assert.equal(aliasModelo("claude-opus-5-5"), "opus");
  assert.equal(aliasModelo(null), null);
});

test("crear: id fijado por el panel, varios turnos y retomar con --resume tras dormir", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "hola", model: "haiku" });
  await esperar(g, sid, (e) => e.tipo === "fin_turno");
  assert.equal(textos(g, sid)[0], "eco:hola|haiku|default|nueva");
  assert.equal(g.estado(sid).estado, "esperando");
  assert.equal(g.estado(sid).vivo, true);
  await dormir(g, sid);
  assert.equal(g.estado(sid).estado, "dormida");
  assert.ok(g.esPropia(sid), "sigue siendo del panel aunque el proceso duerma");
  // El próximo mensaje lo relanza con --resume y el mismo modelo.
  g.mensaje(sid, "sigo");
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("eco:sigo"));
  assert.equal(textos(g, sid).at(-1), "eco:sigo|haiku|default|resume");
  g.soltar(sid);
  await esperar(g, sid, (e) => e.tipo === "cerrada");
  assert.equal(g.esPropia(sid), false);
  assert.equal(g.estado(sid), null);
});

test("adoptar una sesión existente: no lanza nada hasta el primer mensaje, que retoma", async () => {
  const g = nuevo();
  const sid = "cccccccc-0000-4000-8000-0000000000ad";
  assert.deepEqual(g.adoptar(sid, { cwd: TMP, model: "sonnet" }), { ok: true });
  assert.equal(g.estado(sid).vivo, false);
  g.mensaje(sid, "hola");
  await esperar(g, sid, (e) => e.tipo === "fin_turno");
  assert.equal(textos(g, sid)[0], "eco:hola|sonnet|default|resume");
  await dormir(g, sid);
  assert.throws(() => g.adoptar("no-es-uuid", { cwd: TMP }), { reason: "session_invalida" });
  assert.throws(() => g.adoptar(sid, { cwd: path.join(TMP, "no-existe") }), { reason: "cwd" });
  assert.throws(() => g.mensaje("cccccccc-0000-4000-8000-0000000000ff", "x"), { reason: "no_es_del_panel" });
});

test("permiso: aprobar, rechazar y «no volver a preguntar» con reglas solo de la sesión", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "PERMISO" });
  const p = await esperar(g, sid, (e) => e.tipo === "permiso");
  assert.equal(g.estado(sid).estado, "permiso");
  const pend = pendientePanel(sid, g);
  assert.equal(pend.kind, "command");
  assert.equal(pend.detail.command, "echo hola");
  assert.equal(pend.recordable, true);
  g.decidir(sid, p.request_id, { decision: "allow", recordar: true });
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto === "permitido:echo hola:reglas=session");
  assert.throws(() => g.decidir(sid, p.request_id, { decision: "allow" }), { reason: "no_pendiente" });

  // La regla queda en el registro: al relanzar (dormida → mensaje) se pasa con --allowedTools y no vuelve a preguntar.
  assert.deepEqual(g.estado(sid).reglas, ["Bash(echo hola)"]);
  await dormir(g, sid);
  g.mensaje(sid, "PERMISO tras dormir");
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto === "permitido-sin-preguntar");
  await dormir(g, sid);
  g.configurar(sid, {});   // sin cambios: no borra reglas
  assert.deepEqual(g.estado(sid).reglas, ["Bash(echo hola)"]);
  g.soltar(sid);
  const { session_id: sid2 } = g.crear({ cwd: TMP, prompt: "hola" });
  await esperar(g, sid2, (e) => e.tipo === "fin_turno");
  g.mensaje(sid2, "PERMISO otra vez");
  const p2 = await esperar(g, sid2, (e) => e.tipo === "permiso");
  assert.throws(() => g.decidir(sid2, p2.request_id, { decision: "quizas" }), { reason: "decision" });
  g.decidir(sid2, null, { decision: "deny", mensaje: "no ahora" });    // sin request_id: el primero en cola
  await esperar(g, sid2, (e) => e.tipo === "texto" && e.texto === "rechazado:no ahora");
  await dormir(g, sid2);
});

test("adaptador de teclas: los botones de siempre (1 / 2 / opción) sobre una sesión del panel", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "PERMISO" });
  await esperar(g, sid, (e) => e.tipo === "permiso");
  assert.deepEqual(g.responderComoTeclas(sid, { keys: ["9"] }), { ok: false, reason: "no_keys" });
  assert.deepEqual(g.responderComoTeclas(sid, { keys: ["1"] }), { ok: true });
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("permitido"));
  assert.deepEqual(g.responderComoTeclas(sid, { keys: ["1"] }), { ok: false, reason: "no_dialog" });
  g.mensaje(sid, "PREGUNTA");
  await esperar(g, sid, (e) => e.tipo === "permiso" && e.herramienta === "AskUserQuestion");
  assert.equal(pendientePanel(sid, g).kind, "choice");
  assert.deepEqual(g.responderComoTeclas(sid, { options: ["Azul"] }), { ok: true });
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto === "respuesta:Azul");
  await dormir(g, sid);
});

test("auto-aceptar (interruptor del panel) aprueba herramientas pero nunca preguntas", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "hola" });
  await esperar(g, sid, (e) => e.tipo === "fin_turno");
  g.auto.add(sid);
  g.mensaje(sid, "PERMISO");
  const r = await esperar(g, sid, (e) => e.tipo === "permiso_resuelto");
  assert.equal(r.auto, true);
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("permitido"));
  g.mensaje(sid, "PREGUNTA");
  const q = await esperar(g, sid, (e) => e.tipo === "permiso");
  assert.equal(q.herramienta, "AskUserQuestion");
  assert.throws(() => g.decidir(sid, q.request_id, { decision: "allow", respuestas: {} }), { reason: "respuestas" });
  g.decidir(sid, q.request_id, { decision: "allow", respuestas: { 0: "Rojo" } });
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto === "respuesta:Rojo");
  await dormir(g, sid);
});

test("modelo y modo a mitad de sesión: al instante si vive, desde el registro si duerme", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "uno" });
  const f1 = await esperar(g, sid, (e) => e.tipo === "fin_turno");
  g.configurar(sid, { model: "sonnet", modo: "acceptEdits" });
  g.mensaje(sid, "dos");
  await esperar(g, sid, (e) => e.tipo === "fin_turno", f1.seq);
  assert.equal(textos(g, sid).at(-1), "eco:dos|sonnet|acceptEdits|nueva");
  await dormir(g, sid);
  g.configurar(sid, { modo: "plan" });
  assert.equal(g.estado(sid).modo, "plan");
  g.mensaje(sid, "tres");
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("eco:tres"));
  assert.equal(textos(g, sid).at(-1), "eco:tres|sonnet|plan|resume");
  assert.throws(() => g.configurar(sid, { model: "gpt" }), { reason: "model" });
  await dormir(g, sid);
});

test("interrumpir corta el turno; la sesión sigue viva", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "LARGO" });
  await esperar(g, sid, (e) => e.tipo === "usuario");
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(g.interrumpir(sid), { ok: true });
  const f = await esperar(g, sid, (e) => e.tipo === "fin_turno");
  assert.equal(f.ok, false);
  g.mensaje(sid, "sigo");
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("eco:sigo"));
  await dormir(g, sid);
  assert.deepEqual(g.interrumpir(sid), { ok: false, reason: "dormida" });
});

test("inactividad: el proceso se duerme solo y el registro queda", async () => {
  const g = nuevo({ idleMs: 150 });
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "hola" });
  await esperar(g, sid, (e) => e.tipo === "cerrada", 0, 5000);
  assert.equal(g.estado(sid).estado, "dormida");
  assert.ok(g.esPropia(sid));
  g.soltar(sid);
});

test("pedido de control no soportado: responde error y no cuelga el turno", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "CONTROL" });
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("control:no soportado"));
  await dormir(g, sid);
});

test("validaciones de crear", () => {
  const g = nuevo();
  assert.throws(() => g.crear({ cwd: path.join(TMP, "no-existe"), prompt: "x" }), { reason: "cwd" });
  assert.throws(() => g.crear({ cwd: TMP, prompt: "  " }), { reason: "prompt" });
  assert.throws(() => g.crear({ cwd: TMP, prompt: "x", model: "gpt" }), { reason: "model" });
  assert.equal(g.propias().length, 0, "un crear fallido no deja registro");
});

test("registro en SQLite: sobrevive a un gestor nuevo (reinicio del panel)", () => {
  const db = path.join(TMP, "data", "registro.db");
  const r1 = crearRegistro({ dbPath: db });
  r1.put({ session_id: "cccccccc-0000-4000-8000-0000000000db", cwd: TMP, model: "opus", modo: "plan", iniciada: true });
  const r2 = crearRegistro({ dbPath: db });
  const x = r2.get("cccccccc-0000-4000-8000-0000000000db");
  assert.equal(x.model, "opus");
  assert.equal(x.iniciada, 1);
  r2.put({ session_id: x.session_id, modo: "default", cwd: TMP });
  assert.equal(r1.get(x.session_id).model, "opus", "un put parcial conserva lo demás");
  assert.equal(r1.get(x.session_id).modo, "default");
  r2.del(x.session_id);
  assert.equal(r1.list().length, 0);
});

test("marcarMotor: estado del panel, dormida, dos dueños y apagado", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "PERMISO" });
  await esperar(g, sid, (e) => e.tipo === "permiso");
  const fila = () => ({ session_id: sid, state: "cerrada", pid: null, entrypoint: "sdk-cli", last_activity: new Date().toISOString() });
  const vs = { session_id: "cccccccc-0000-4000-8000-0000000000aa", state: "esperando", pid: 5, entrypoint: "claude-vscode" };
  const [a, b] = marcarMotor([fila(), { ...vs }], { gestor: g, on: true, procesos: () => [] });
  assert.equal(a.motor, "panel");
  assert.equal(a.state, "necesita_input");
  assert.match(a.needs_input_detail, /comando|Ejecutar|usar/i);
  assert.equal(b.motor, "vscode");
  const [c] = marcarMotor([fila()], { gestor: g, on: true, procesos: () => [{ pid: 9, entrypoint: "claude-vscode" }] });
  assert.equal(c.dos_duenos, true);
  g.decidir(sid, null, { decision: "allow" });
  await esperar(g, sid, (e) => e.tipo === "fin_turno");
  await dormir(g, sid);
  const [d] = marcarMotor([fila()], { gestor: g, on: true, procesos: () => [] });
  assert.equal(d.state, "esperando");
  assert.equal(d.panel.vivo, false);
  const [e] = marcarMotor([{ ...fila(), last_activity: "2020-01-01T00:00:00Z" }], { gestor: g, on: true, procesos: () => [] });
  assert.equal(e.state, "en_pausa");
  const [o] = marcarMotor([{ session_id: "cccccccc-0000-4000-8000-0000000000bb", state: "necesita_input", pid: 7, entrypoint: "sdk-cli" }], { gestor: g, on: true, procesos: () => [] });
  assert.equal(o.motor, "otro", "viva en otro proceso (terminal u otro panel): ni panel ni VS Code");
  const [f] = marcarMotor([fila()], { gestor: g, on: false });
  assert.equal(f.motor, null);
  assert.equal(f.state, "cerrada");
  g.soltar(sid);
});

test("esfuerzo: --effort al lanzar; cambiarlo relanza el proceso (cola de mensajes, sin perder ninguno)", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "uno", model: "sonnet", effort: "low" });
  const f1 = await esperar(g, sid, (e) => e.tipo === "fin_turno");
  assert.equal(textos(g, sid).at(-1), "eco:uno|sonnet|default|nueva|e=low");
  // Esperando: se relanza ya; el mensaje que llega mientras cierra espera en la cola y va al proceso nuevo.
  g.configurar(sid, { effort: "high" });
  assert.equal(g.estado(sid).effort, "high");
  g.mensaje(sid, "dos");
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("eco:dos"), f1.seq);
  assert.equal(textos(g, sid).at(-1), "eco:dos|sonnet|default|resume|e=high");
  // Trabajando: se aplica al terminar el turno en curso.
  g.mensaje(sid, "LARGO");
  await new Promise((r) => setTimeout(r, 150));
  g.configurar(sid, { effort: "medium" });
  g.interrumpir(sid);
  await esperar(g, sid, (e) => e.tipo === "cerrada" && e.seq > 0, 0, 5000);
  g.mensaje(sid, "tres");
  await esperar(g, sid, (e) => e.tipo === "texto" && e.texto.startsWith("eco:tres"));
  assert.equal(textos(g, sid).at(-1), "eco:tres|sonnet|default|resume|e=medium");
  assert.throws(() => g.configurar(sid, { effort: "turbo" }), { reason: "effort" });
  assert.throws(() => g.crear({ cwd: TMP, prompt: "x", effort: "turbo" }), { reason: "effort" });
  await dormir(g, sid);
});

test("opusplan es un modelo válido", async () => {
  const g = nuevo();
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "hola", model: "opusplan" });
  await esperar(g, sid, (e) => e.tipo === "fin_turno");
  assert.equal(textos(g, sid).at(-1), "eco:hola|opusplan|default|nueva");
  await dormir(g, sid);
});
