/**
 * Quién maneja cada sesión: VS Code (pestaña + UI Automation) o el panel (claude -p, agente.mjs).
 * Traduce el estado del panel al formato de /api/sesiones y de /pendiente, para que el front use los mismos
 * componentes con los dos motores. Con CLI_SESIONES.on = false todo queda como antes (solo VS Code).
 */
import { CLI_SESIONES, STALE_HOURS } from "./config.mjs";
import { clasificarPedido, procesosDeSesion } from "./core.mjs";
import { estadoConPulso } from "./pulso.mjs";
import { gestor as gestorReal } from "./agente.mjs";
import { crearEscalamiento } from "./escalamiento.mjs";

/** Tareas verificables con escalamiento sobre las sesiones del panel (escalamiento.mjs). */
export const escalamiento = crearEscalamiento({ gestor: gestorReal });

/** Alias del CLI a partir del id completo del modelo (claude-opus-5-5 → opus). */
export const aliasModelo = (m) => String(m ?? "").match(/opus|sonnet|haiku|fable/i)?.[0]?.toLowerCase() ?? null;

/** Pedido pendiente de una sesión del panel, con el formato de pendingRequest (+ request_id y recordable). */
export function pendientePanel(sid, gestor = gestorReal) {
  const st = gestor.estado(sid);
  const p = st?.pendientes?.[0];
  if (!p) return { pending: false, motor: "panel" };
  const c = clasificarPedido({ id: p.request_id, name: p.herramienta, input: p.input }, p.at);
  return { ...c, motor: "panel", request_id: p.request_id, recordable: !p.decision && (p.sugerencias?.length ?? 0) > 0, en_cola: st.pendientes.length };
}

/**
 * Marca las filas con su motor y, en las del panel, reemplaza el estado (que el registro de Claude no conoce bien
 * para un proceso dormido) por el del gestor. Muta y devuelve rows.
 */
export function marcarMotor(rows, { gestor = gestorReal, on = CLI_SESIONES.on, procesos = procesosDeSesion, staleHours = STALE_HOURS, tareas = escalamiento } = {}) {
  for (const r of rows) {
    r.motor = r.pid && r.entrypoint === "claude-vscode" ? "vscode" : null;
    const st = on ? gestor.estado(r.session_id) : null;
    // Viva en otro proceso que no es VS Code ni este panel (una terminal, otra instancia del panel): no hay
    // pestaña que abrir. Abrir su vscode:// deja una pestaña vacía si su carpeta no esta en el workspace.
    if (!st && r.pid && r.entrypoint !== "claude-vscode") { r.motor = "otro"; continue; }
    if (!st) continue;
    r.motor = "panel";
    r.panel = { vivo: st.vivo, estado: st.estado, model: st.model, modo: st.modo, effort: st.effort, costo: st.costo, pendientes: st.pendientes.length,
      ultimo_error: st.ultimo_error, tarea: tareas?.estado(r.session_id) ?? null };
    r.pid = st.pid;
    if (st.vivo) {
      if (st.estado === "permiso") {
        r.state = "necesita_input";
        const p = pendientePanel(r.session_id, gestor);
        r.needs_input_detail = p.kind === "choice" ? `Pregunta: ${p.summary}` : p.summary ?? "Pide permiso";
      } else if (st.estado === "trabajando") r.state = "trabajando";
      else r.state = r.state === "en_pausa" ? "en_pausa" : estadoConPulso("esperando", r.pulso);
    } else {
      const stale = Date.now() - Date.parse(r.last_activity ?? 0) > staleHours * 3600e3;
      r.state = stale ? "en_pausa" : "esperando";
      r.needs_input_detail = null;
    }
    // Un solo dueño: si además hay una pestaña de VS Code viva sobre la misma sesión, la transcripción se parte.
    r.dos_duenos = procesos(r.session_id).some((p) => p.entrypoint === "claude-vscode");
  }
  return rows;
}
