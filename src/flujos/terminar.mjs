/**
 * «Terminar sesion»: la persona da por terminada una conversacion desde el panel.
 * Orden (decidido por el usuario el 2026-11-27): PRIMERO se cierra, despues se guarda.
 *   1. cerrar — cierra la pestaña en VS Code (cerrar_pestana.ps1, UI Automation) o, si la sesion es del panel,
 *               cierra su proceso y la suelta (agente.mjs); despues la archiva en el panel.
 *               Es inmediato; lo que sigue sale de la transcripcion, que queda en disco.
 *   2. guardar, segun la sesion:
 *        modo "hilo"   (tiene proyecto + hilo): el escribano resume lo pendiente en hilos/<hilo>.md y luego integra
 *                      ese hilo en ficha.md.
 *        modo "ficha"  (proyecto sin hilo, la sesion principal): el escribano integra lo reciente de la conversacion
 *                      directamente en ficha.md.
 *        modo "cerrar" (sin proyecto): solo se cierra y archiva; no hay donde guardar.
 *        modo "incognito" (primer mensaje «[incognito]»): se cierra y se borra su rastro local (incognito.mjs).
 * Si el guardado falla, la sesion ya quedo cerrada: el error se muestra y «Terminar» se puede repetir (solo guarda;
 * el escribano recuerda lo avanzado). Corre en el servidor; estado en memoria: GET /api/flujos/sesion/<id>/terminar.
 */
import { collectSessions, esIncognito, setSessionMeta } from "../core.mjs";
import { borrarRastro } from "../incognito.mjs";
import { closeSession } from "../teclado.mjs";
import { CLI_SESIONES } from "../config.mjs";
import { gestor } from "../agente.mjs";
import { listFlujos } from "./modelo.mjs";
import { asignaciones } from "./sugerir.mjs";
import { aprenderSesion, consolidarFicha, estadoSesion, forceSesion, refrescar } from "./escriba.mjs";

const jobs = new Map();          // sid -> estado
const HILO_MAX_MS = 8 * 60_000;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

function resolver(sid) {
  const sessions = collectSessions({ hours: 168, includeArchived: true }).sessions;
  const s = sessions.find((x) => x.session_id === sid);
  if (!s) return { error: "not_found" };
  const live = !!s.pid && s.entrypoint === "claude-vscode";
  const base = { s, live, panel: CLI_SESIONES.on && gestor.esPropia(sid), transcript: s.transcript_path ?? null };
  if (esIncognito(s)) return { ...base, modo: "incognito", project: null, hilo: null };
  const flujos = listFlujos(sessions);
  const a = asignaciones(sessions, flujos)[sid];
  if (!a?.project) return { ...base, modo: "cerrar", project: null, hilo: null };
  const p = flujos.projects.find((x) => x.slug === a.project);
  const h = a.hilo ? p?.hilos.find((x) => x.name === a.hilo) : null;
  if (h?.file) return { ...base, modo: "hilo", project: a.project, hilo: a.hilo, hiloFile: h.file };
  return { ...base, modo: "ficha", project: a.project, hilo: null };
}

async function pasoHilo(job) {
  const t0 = Date.now();
  let pasadas = 0;
  while (Date.now() - t0 < HILO_MAX_MS) {
    await refrescar();                                   // relee el tamaño de la transcripcion
    const st = estadoSesion(job.sid);
    if (!st.on) throw new Error("el escribano está apagado (scribe.enabled = false)");
    if (st.conocida) {
      // Una pasada que forzamos termino en error (processOne deja status al final de cada pasada).
      if (st.status === "error" && !st.corriendo && !st.en_cola && pasadas > 0) throw new Error(st.error ?? "error del escribano");
      if (st.al_dia && !st.corriendo && !st.en_cola) { job.hilo_result = st.result; return; }
      if (!st.corriendo && !st.en_cola) { const f = forceSesion(job.sid); if (f.ok && !f.nada) pasadas++; }
      job.detalle = st.corriendo ? `resumiendo (${st.pendiente_kb} KB pendientes)` : `en cola (${st.pendiente_kb} KB pendientes)`;
    } else job.detalle = "esperando que el escribano registre la sesión";
    await sleep(3000);
  }
  throw new Error("el escribano tardó más de 8 min en el hilo");
}

const fallaFicha = (f) => `la ficha no se actualizó (${f.reason}${f.error ? `: ${f.error}` : ""}${f.falta ? `: ${f.falta.join(", ")}` : ""})`;

async function correr(job) {
  try {
    if (job.cerrar) {
      if (job.panel) {
        job.paso = "cerrar"; job.detalle = "cerrando la sesión del panel";
        job.cerrar_result = gestor.soltar(job.sid);
      } else if (job.live) {
        job.paso = "cerrar"; job.detalle = "cerrando la pestaña en VS Code";
        job.cerrar_result = await closeSession(job.sid);
      }
      if (job.modo !== "incognito") try { setSessionMeta(job.sid, { archived: true }); job.archivada = true; } catch {}
    }
    if (job.modo === "incognito") {
      // Sin guardar nada: se borra su rastro. VS Code suelta el archivo unos segundos despues de cerrar la pestaña.
      job.paso = "borrar"; job.detalle = "borrando la transcripción y el rastro local";
      let r = null;
      for (let i = 0; i < 10; i++) { await sleep(i ? 3000 : 1500); r = borrarRastro(job.sid, job.transcript); if (r.ok) break; }
      job.borrar_result = r;
      if (!r?.ok) throw new Error("no se pudo borrar la transcripción (sigue en uso); se reintenta sola al cerrarse");
    } else if (job.modo === "hilo") {
      job.paso = "hilo"; job.detalle = null; await pasoHilo(job);
      job.paso = "ficha"; job.detalle = "actualizando la ficha con el hilo";
      job.ficha_result = await consolidarFicha(job.project, job.hiloFile, { sid: job.sid });
      if (!job.ficha_result.ok) throw new Error(`${fallaFicha(job.ficha_result)}; el hilo sí quedó guardado`);
    } else if (job.modo === "ficha") {
      if (!job.transcript) throw new Error("la sesión no tiene transcripción");
      job.paso = "ficha"; job.detalle = "actualizando la ficha con la conversación";
      job.ficha_result = await consolidarFicha(job.project, null, { sid: job.sid, transcript: job.transcript });
      if (!job.ficha_result.ok) throw new Error(fallaFicha(job.ficha_result));
    }
    if ((job.modo === "hilo" || job.modo === "ficha") && job.transcript) {
      // Reglas que dijo el usuario -> instrucciones.md; en la principal, tambien sus errores -> «No repetir». No es fatal.
      job.paso = "aprendizajes"; job.detalle = "reglas y errores para los próximos chats";
      try { job.aprendizajes_result = await aprenderSesion(job.sid, { project: job.project, hilo: job.hilo, transcript: job.transcript }); }
      catch (e) { job.aprendizajes_result = { ok: false, reason: String(e?.message ?? e) }; }
    }
    job.paso = "listo"; job.detalle = null;
  } catch (e) {
    job.error = String(e?.message ?? e); job.paso = "error";
  } finally {
    job.fin = new Date().toISOString();
  }
}

/** Inicia (o devuelve el que ya corre) el cierre de una sesion. cerrar=false: solo guarda (hilo y/o ficha). */
export function terminar(sid, { cerrar = true } = {}) {
  sid = String(sid ?? "").toLowerCase();
  if (!/^[0-9a-f-]{36}$/.test(sid)) return { ok: false, reason: "session_invalida" };
  const prev = jobs.get(sid);
  if (prev && !prev.fin) return { ok: true, ya: true, ...prev };
  const r = resolver(sid);
  if (r.error) return { ok: false, reason: r.error };
  if ((r.modo === "cerrar" || r.modo === "incognito") && !cerrar) return { ok: false, reason: r.modo === "incognito" ? "incognito" : "sin_proyecto" };
  const job = { sid, modo: r.modo, project: r.project, hilo: r.hilo, hiloFile: r.hiloFile ?? null, transcript: r.transcript,
    live: r.live, panel: r.panel, cerrar: !!cerrar, paso: "inicio", detalle: null, inicio: new Date().toISOString(), fin: null, error: null };
  jobs.set(sid, job);
  correr(job);
  return { ok: true, ...job };
}

export function estadoTerminar(sid) {
  const j = jobs.get(String(sid ?? "").toLowerCase());
  return j ? { ok: true, ...j } : { ok: false, reason: "sin_proceso" };
}
