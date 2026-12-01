/**
 * Tarea verificable con escalamiento (cascada): una sesión del CLI arranca en un nivel barato y, al terminar cada
 * turno, el panel corre un comando de verificación (pruebas, linter, `databricks bundle validate`...). Si pasa, la tarea
 * queda lista; si falla, sube un peldaño y le manda a Claude la salida del fallo para que lo corrija.
 *
 * Escalera: primero sube el ESFUERZO dentro del mismo modelo (en Opus 5.5 y Sonnet 5.5 no invalida la caché) y solo
 * después cambia de MODELO (eso sí reescribe la caché: es el último recurso). Base: Anthropic midió que reintentar
 * solo los fallos con más esfuerzo mantiene la tasa de acierto por poco más de la mitad del costo, siempre que haya
 * un verificador automático (FrugalGPT / cascadas, aplicado a agentes).
 *
 * El comando lo escribe la persona en el panel (POST con token) y corre en la carpeta de la sesión, con la consola
 * del sistema (cmd en Windows), como si lo tecleara ella. El estado vive en memoria: si el panel se reinicia, la
 * sesión sigue pero ya no se verifica sola.
 */
import { exec } from "node:child_process";

/** Peldaños en orden de costo. */
export const ESCALERA = [
  { model: "sonnet", effort: "low" }, { model: "sonnet", effort: "medium" }, { model: "sonnet", effort: "high" },
  { model: "opus", effort: "medium" }, { model: "opus", effort: "high" }, { model: "opus", effort: "xhigh" },
];
const SALIDA_MAX = 3500;

/** Índice del peldaño de partida (o el más cercano por encima). */
export function peldanoInicial(model, effort) {
  const orden = ["low", "medium", "high", "xhigh", "max"];
  const m = /opus|fable/.test(model ?? "") ? "opus" : "sonnet";
  const e = orden.indexOf(effort ?? "medium");
  const i = ESCALERA.findIndex((p) => p.model === m && orden.indexOf(p.effort) >= e);
  return i >= 0 ? i : ESCALERA.findIndex((p) => p.model === m);
}

const recorte = (s) => { const t = String(s ?? ""); return t.length > SALIDA_MAX ? `…${t.slice(-SALIDA_MAX)}` : t; };

/** Corre el comando de verificación. → { ok, codigo, salida, ms } */
export function correrVerificacion(cmd, cwd, timeoutMs = 10 * 60_000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    exec(cmd, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 20 * 1048576 }, (e, stdout, stderr) => {
      const codigo = e ? (e.killed ? "timeout" : e.code ?? 1) : 0;
      resolve({ ok: !e, codigo, salida: recorte(`${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim()), ms: Date.now() - t0 });
    });
  });
}

export function mensajeFallo(cmd, r, intento, peldano) {
  return `La verificación automática falló (intento ${intento}). Comando: \`${cmd}\` · código de salida ${r.codigo}.
Últimas líneas de la salida:
\`\`\`
${r.salida || "(sin salida)"}
\`\`\`
Corrige la causa y deja la tarea lista para que esa verificación pase. Ahora trabajas con ${peldano.model} y esfuerzo ${peldano.effort}.`;
}

/**
 * Crea el vigilante. gestor: el de agente.mjs (o uno de prueba). verificar: inyectable para los tests.
 */
export function crearEscalamiento({ gestor, verificar = correrVerificacion }) {
  const tareas = new Map();   // sid -> estado

  async function alFinTurno(t, ev) {
    if (t.estado !== "trabajando" || t.verificando) return;
    if (!ev.ok) { t.estado = "pausada"; t.detalle = `El turno terminó sin completarse (${ev.subtipo}); responde en la sesión o reintenta.`; return; }
    t.verificando = true;
    let r;
    try { r = await verificar(t.cmd, t.cwd); } finally { t.verificando = false; }
    t.historial.push({ intento: t.intento, ...ESCALERA[t.peldano], ok: r.ok, codigo: r.codigo, ms: r.ms, at: new Date().toISOString() });
    t.ultima = { ok: r.ok, codigo: r.codigo, salida: r.salida };
    if (t.estado !== "trabajando") return;            // la detuvieron mientras verificaba
    if (r.ok) { t.estado = "ok"; t.detalle = `La verificación pasó en el intento ${t.intento} (${ESCALERA[t.peldano].model} · ${ESCALERA[t.peldano].effort}).`; return; }
    if (t.intento >= t.maxIntentos || t.peldano >= ESCALERA.length - 1) {
      t.estado = "fallo"; t.detalle = `Sigue fallando tras ${t.intento} intento(s). Necesita tu revisión.`; return;
    }
    // Sube un peldaño: primero esfuerzo (misma caché), al final modelo (caché nueva).
    t.peldano++; t.intento++;
    const p = ESCALERA[t.peldano];
    try {
      gestor.configurar(t.sid, { model: p.model, effort: p.effort });
      gestor.mensaje(t.sid, mensajeFallo(t.cmd, r, t.intento - 1, p));
      t.detalle = `Falló; intento ${t.intento} con ${p.model} · ${p.effort}.`;
    } catch (e) { t.estado = "fallo"; t.detalle = `No se pudo escalar: ${e.message}`; }
  }

  /** Empieza a vigilar una sesión del panel ya creada. */
  function vigilar(sid, { cmd, cwd, model, effort, maxIntentos = 4 }) {
    if (!String(cmd ?? "").trim()) throw Object.assign(new Error("Falta el comando de verificación"), { reason: "verificacion" });
    tareas.get(sid)?.off?.();
    const t = { sid, cmd: String(cmd).trim(), cwd, peldano: peldanoInicial(model, effort), intento: 1, maxIntentos: Math.max(1, Math.min(6, Number(maxIntentos) || 4)),
      estado: "trabajando", detalle: "Trabajando en el primer intento.", historial: [], ultima: null, verificando: false, off: null };
    t.off = gestor.suscribir(sid, (ev) => { if (ev.tipo === "fin_turno") alFinTurno(t, ev).catch((e) => { t.estado = "fallo"; t.detalle = String(e?.message ?? e); }); });
    tareas.set(sid, t);
    return resumen(t);
  }

  function detener(sid) {
    const t = tareas.get(sid);
    if (!t) return { ok: false, reason: "sin_tarea" };
    t.off?.(); t.estado = "detenida"; t.detalle = "Verificación detenida desde el panel.";
    return { ok: true };
  }

  /** Reintenta (tras una pausa o un fallo): vuelve a verificar al terminar el próximo turno. */
  function reanudar(sid) {
    const t = tareas.get(sid);
    if (!t) return { ok: false, reason: "sin_tarea" };
    if (t.estado === "detenida") t.off = gestor.suscribir(sid, (ev) => { if (ev.tipo === "fin_turno") alFinTurno(t, ev).catch(() => {}); });
    t.estado = "trabajando"; t.detalle = "Se verificará al terminar el próximo turno.";
    t.maxIntentos = Math.max(t.maxIntentos, t.intento + 1);
    return { ok: true };
  }

  const resumen = (t) => ({ cmd: t.cmd, estado: t.estado, detalle: t.detalle, intento: t.intento, max_intentos: t.maxIntentos,
    nivel: ESCALERA[t.peldano], verificando: t.verificando, historial: t.historial, ultima: t.ultima });

  return { vigilar, detener, reanudar, estado: (sid) => { const t = tareas.get(sid); return t ? resumen(t) : null; } };
}
