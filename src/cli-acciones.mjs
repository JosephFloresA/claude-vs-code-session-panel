/**
 * Órdenes de la CLI que actúan sobre el panel en marcha (con su token, solo en 127.0.0.1). Las usa Jarvis
 * (una sesión del panel que maneja el panel, flujos/jarvis.mjs) y cualquier chat de Claude.
 *
 *   pendientes                               permisos y preguntas que esperan tu decisión
 *   responder <id> --aprobar | --rechazar | --opcion "<etiqueta>"
 *   enviar <id> <texto…>                     escribe en un chat abierto (panel o VS Code)
 *   archivar <id> [--no]                     archiva (o desarchiva) un chat
 *   hilo <proyecto> <hilo> --resuelto | --reabrir
 *   nueva <texto…> [--cwd <dir>] [--model m] [--effort e] [--modo m]   sesión del panel (CLI)
 *   derivar <texto…> [--lanzar [--opcion N | --todas]]   el «Jefe»: a qué proyecto/hilo/chat va; con --lanzar, lo lanza
 */
import { collectSessions, clip } from "./core.mjs";
import { describir, lanzarOpcion, lanzarTareas } from "./static/jefe.js";

import http from "node:http";

// http nativo sin keep-alive (agent: false): con fetch, process.exit con sockets abiertos rompe Node en Windows.
let base = null, token = null;
function pedir(path, { method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(`${base}${path}`, { method, agent: false, headers: {
      ...(data ? { "content-type": "application/json", "content-length": data.length } : {}), ...(token ? { "x-monitor-token": token } : {}) } }, (res) => {
      let t = ""; res.setEncoding("utf8");
      res.on("data", (d) => (t += d)).on("end", () => resolve({ status: res.statusCode, text: t }));
    });
    req.on("error", reject);
    req.setTimeout(240_000, () => req.destroy(new Error("timeout")));
    req.end(data ?? undefined);
  });
}
async function conectar() {
  if (token) return;
  const { PORT } = await import("./config.mjs");
  base = `http://127.0.0.1:${PORT}`;
  const { text } = await pedir("/");
  token = text.match(/name="monitor-token"\s+content="([0-9a-f]+)"/i)?.[1] ?? null;
  if (!token) throw Object.assign(new Error("el panel respondió sin token"), { reason: "sin_token" });
}
async function api(path, body) {
  await conectar();
  const r = await pedir(path, body === undefined ? {} : { method: "POST", body });
  try { return JSON.parse(r.text); } catch { return { ok: false, reason: `http_${r.status}` }; }
}
const post = (path, body) => api(path, body ?? {});

/** id corto o completo → sesión (últimas 72 h). */
function sesion(id, fail) {
  if (!id || !/^[0-9a-f-]{6,36}$/i.test(id)) fail(2, "falta_id", "falta el id de la sesión (8 caracteres bastan)");
  const s = collectSessions({ hours: 72, includeArchived: true }).sessions.find((x) => x.session_id.toLowerCase().startsWith(id.toLowerCase()));
  if (!s) fail(1, "no_encontrada", `no encontré la sesión ${id}`);
  return s;
}
const resultado = (r, ok, out) => out(r, r.ok ? ok : `no se pudo: ${r.reason ?? r.error ?? "error"}${r.error && r.reason ? ` (${r.error})` : ""}`, r.ok ? 0 : 1);

export async function accion(sub, { pos, flag, val, out, fail }) {
  try {
    switch (sub) {
      case "pendientes": {
        const xs = await api("/api/pendientes");
        const lista = Array.isArray(xs) ? xs : xs.pendientes ?? xs.items ?? [];
        out({ ok: true, pendientes: lista }, lista.length ? lista.map((p) => `- ${String(p.session_id).slice(0, 8)} · ${clip(p.title ?? "", 50)} · ${p.kind ?? ""}: ${clip(p.summary ?? "", 160)}`).join("\n")
          : "nada espera tu decisión");
        return;
      }
      case "responder": {
        const s = sesion(pos[0], fail);
        const body = flag("--aprobar") ? { keys: ["1"] } : flag("--rechazar") ? { keys: ["2"] } : val("--opcion") ? { options: [val("--opcion")] } : null;
        if (!body) fail(2, "uso", "uso: responder <id> --aprobar | --rechazar | --opcion \"<etiqueta>\"");
        resultado(await post(`/api/sesiones/${s.session_id}/responder`, body), `«${s.title}»: respondido`, out);
        return;
      }
      case "enviar": {
        const s = sesion(pos[0], fail), texto = pos.slice(1).join(" ").trim();
        if (!texto) fail(2, "no_text", "uso: enviar <id> <texto…>");
        resultado(await post(`/api/sesiones/${s.session_id}/enviar`, { text: texto }), `enviado a «${s.title}»`, out);
        return;
      }
      case "archivar": {
        const s = sesion(pos[0], fail);
        resultado(await post(`/api/sesiones/${s.session_id}/meta`, { archived: !flag("--no") }), `«${s.title}»: ${flag("--no") ? "desarchivado" : "archivado"}`, out);
        return;
      }
      case "hilo": {
        const [project, hilo] = pos;
        if (!project || !hilo || (!flag("--resuelto") && !flag("--reabrir"))) fail(2, "uso", "uso: hilo <proyecto> <hilo> --resuelto | --reabrir");
        resultado(await post("/api/flujos/hilo/estado", { project, hilo, resuelto: flag("--resuelto") }), `${project}/${hilo}: ${flag("--resuelto") ? "resuelto" : "reabierto"}`, out);
        return;
      }
      case "nueva": {
        const texto = pos.join(" ").trim(), cwd = val("--cwd");
        if (!texto || !cwd) fail(2, "uso", "uso: nueva <texto…> --cwd <carpeta> [--model m] [--effort e] [--modo m]");
        const r = await post("/api/sesiones/nueva", { cwd, prompt: texto, model: val("--model"), effort: val("--effort"), modo: val("--modo") });
        resultado(r, `sesión lanzada: ${r.session_id}`, out);
        return;
      }
      case "derivar": {
        const texto = pos.join(" ").trim();
        if (texto.length < 3) fail(2, "no_text", "uso: derivar <texto…> [--lanzar [--opcion N | --todas]]");
        const r = await post("/api/jefe", { texto });
        if (!r.ok) { resultado(r, "", out); return; }
        const ops = [r.decision, ...r.alternativas];
        if (!flag("--lanzar")) {
          const linea = (o, i) => `${i}. ${describir(o).titulo} · ${describir(o).detalle}${o.motivo ? ` — ${o.motivo}` : ""}`;
          out(r, [`confianza ${Math.round((r.decision.confianza ?? 0) * 100)} % · ${r.auto ? "el panel lo lanzaría solo" : "el panel preguntaría"}`,
            ...ops.map(linea), ...(r.tareas.length ? ["tareas (--todas):", ...r.tareas.map((t, i) => `  ${i + 1}. ${describir(t.decision).titulo} ← «${clip(t.texto, 100)}»`)] : [])].join("\n"));
          return;
        }
        if (flag("--todas")) {
          if (!r.tareas.length) fail(2, "sin_tareas", "el mensaje no se separó en tareas");
          const res = await lanzarTareas(post, r.tareas);
          out({ ok: res.every((x) => x.r.ok), resultados: res }, res.map((x) => `${x.r.ok ? "✓" : "✗"} ${describir(x.tarea.decision).titulo}${x.r.ok ? ` → ${x.r.session_id}` : `: ${x.r.reason}`}`).join("\n"),
            res.every((x) => x.r.ok) ? 0 : 1);
          return;
        }
        const o = ops[Number(val("--opcion") ?? 0)];
        if (!o) fail(2, "opcion", `opciones: 0 a ${ops.length - 1}`);
        const x = await lanzarOpcion(post, texto, o);
        resultado(x, `${x.enviado ? "enviado a" : "lanzada en"} ${describir(x.opcion ?? o).titulo} → ${x.session_id}`, out);
        return;
      }
    }
  } catch (e) {
    fail(1, e.reason ?? "panel_caido", `el panel no responde${base ? ` en ${base}` : ""} (${e.cause?.code ?? e.message})`);
  }
}

export const ACCIONES_CLI = ["pendientes", "responder", "enviar", "archivar", "hilo", "nueva", "derivar"];
