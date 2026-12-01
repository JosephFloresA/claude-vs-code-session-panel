// CLI falso para test/agente.test.mjs: imita el protocolo stream-json de `claude -p` sin red ni modelo.
// Según el texto del mensaje: PERMISO pide permiso de Bash, PREGUNTA usa AskUserQuestion, LARGO espera una
// interrupción y CONTROL manda un pedido de control no soportado. Cualquier otro texto se devuelve como eco.
// Acepta --session-id / --resume / --model / --permission-mode y los control_request set_model y set_permission_mode.
import readline from "node:readline";

const args = process.argv.slice(2);
const arg = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const sessionId = arg("--session-id") ?? arg("--resume") ?? "cccccccc-0000-4000-8000-000000000001";
let model = arg("--model") ?? "falso", modo = arg("--permission-mode") ?? "default";
const effort = arg("--effort");
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const esperas = new Map();          // request_id -> resolve
let n = 0, enLargo = null;

const texto = (t) => out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: t }] } });
const fin = (ok = true, subtype = "success") => out({ type: "result", subtype, is_error: !ok, total_cost_usd: 0.01, duration_ms: 5, result: ok ? "" : "cortado", session_id: sessionId });
const pedir = (tool_name, input, permission_suggestions) => new Promise((resolve) => {
  const request_id = `req-${++n}`;
  esperas.set(request_id, resolve);
  out({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name, input, description: `usar ${tool_name}`, permission_suggestions } });
});

async function turno(msg) {
  out({ type: "system", subtype: "init", session_id: sessionId, model, permissionMode: modo, cwd: process.cwd() });
  if (msg.includes("PERMISO")) {
    out({ type: "assistant", message: { content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "echo hola" } }] } });
    // Regla ya permitida al lanzar (--allowedTools): no pregunta.
    if (args.includes("Bash(echo hola)")) { texto("permitido-sin-preguntar"); return fin(); }
    const r = await pedir("Bash", { command: "echo hola" }, [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "echo hola" }], behavior: "allow", destination: "localSettings" }]);
    const ok = r.behavior === "allow";
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", is_error: !ok, content: ok ? "hola" : r.message }] } });
    texto(ok ? `permitido:${r.updatedInput.command}${r.updatedPermissions ? `:reglas=${r.updatedPermissions.map((x) => x.destination).join(",")}` : ""}` : `rechazado:${r.message}`);
    return fin();
  }
  if (msg.includes("PREGUNTA")) {
    const input = { questions: [{ question: "¿Color?", header: "Color", multiSelect: false, options: [{ label: "Rojo" }, { label: "Azul" }] }] };
    const r = await pedir("AskUserQuestion", input);
    texto(r.behavior === "allow" ? `respuesta:${r.updatedInput.answers["¿Color?"]}` : "sin respuesta");
    return fin();
  }
  if (msg.includes("LARGO")) {
    await new Promise((resolve) => { enLargo = resolve; });
    return fin(false, "error_during_execution");
  }
  if (msg.includes("CONTROL")) {
    const request_id = `req-${++n}`;
    const r = await new Promise((resolve) => { esperas.set(request_id, resolve); out({ type: "control_request", request_id, request: { subtype: "hook_callback" } }); });
    texto(`control:${r.__error ?? "ok"}`);
    return fin();
  }
  texto(`eco:${msg.slice(0, 60)}|${model}|${modo}|${args.includes("--resume") ? "resume" : "nueva"}${effort ? `|e=${effort}` : ""}`);
  return fin();
}

let cola = Promise.resolve();
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "user") { cola = cola.then(() => turno(String(m.message.content))); return; }
  if (m.type === "control_response") {
    const r = m.response;
    const fn = esperas.get(r.request_id); esperas.delete(r.request_id);
    fn?.(r.subtype === "error" ? { __error: r.error } : r.response);
    return;
  }
  if (m.type === "control_request") {
    const q = m.request;
    if (q.subtype === "interrupt") { enLargo?.(); enLargo = null; }
    if (q.subtype === "set_model") model = q.model;
    if (q.subtype === "set_permission_mode") modo = q.mode;
    out({ type: "control_response", response: { subtype: "success", request_id: m.request_id } });
  }
}).on("close", () => cola.then(() => process.exit(0)));
