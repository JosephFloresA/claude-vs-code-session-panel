/**
 * Costo y caché: lo que más gasta en Claude Code es la caché (leer el contexto en cada llamada y volver a escribirlo
 * cuando vence). Este módulo da:
 *   estadoCache(fila)  por sesión: si la caché sigue vigente, cuánto cuesta volver y cuánto cuesta cada mensaje.
 *   analizarMes(mes)   el mes completo: en qué categoría se va el costo, cuánto se perdió por re-caché tras pausas,
 *                      costo según el tamaño del contexto y las sesiones más caras.
 * Costos en USD equivalentes a la API (actividad.mjs → priceOf); con una suscripción no es lo que se paga, pero los
 * límites del plan siguen el mismo peso.
 *
 * Supuestos (medidos en las transcripciones de 2026-11):
 *   - La caché de Claude Code dura 1 h desde la última llamada (escrituras ephemeral_1h); config cacheTtlMinutes.
 *   - Un mensaje tuyo dispara ~10 llamadas, y el costo total de una llamada es ~2 veces su lectura de caché
 *     (escrituras del contexto que crece + salida). Por eso «cada mensaje cuesta» ≈ contexto × lectura × 20
 *     (Opus 5.5, 272k de contexto medio: estimado US$ 1,09, medido US$ 1,18 por mensaje).
 */
import fs from "node:fs";
import path from "node:path";
import { CACHE_TTL_MIN, CLAUDE_HOME } from "./config.mjs";
import { priceOf, costOf, scanEvents } from "./actividad.mjs";
import { summarizeTranscript } from "./core.mjs";

export const LLAMADAS_POR_MENSAJE = 10;
export const FACTOR_LLAMADA = 2;
export const CTX_AMARILLO = 250_000;
export const CTX_ROJO = 400_000;
export const CTX_SEGUIR = 150_000;      // con la caché vencida, desde aquí conviene seguir desde la ficha
export const COSTO_INICIO_USD = 0.5;    // medido: una sesión nueva desde la ficha arranca en ~US$ 0,50
const r2 = (x) => Math.round(x * 100) / 100;
const ms = (iso) => Date.parse(iso ?? 0) || 0;

/**
 * Estado de la caché de una fila de /api/sesiones (usa finished_at = última llamada de la conversación principal,
 * context_tokens, model y state). null si no hay datos.
 */
export function estadoCache(r, { ahora = Date.now(), ttlMin = CACHE_TTL_MIN } = {}) {
  const ctx = r?.context_tokens ?? 0;
  if (!ctx || r.state === "vacia") return null;
  const p = priceOf(r.model);
  const trabajando = r.state === "trabajando";
  const ultima = ms(r.finished_at ?? r.last_activity);
  const resta = trabajando ? ttlMin : ttlMin - (ahora - ultima) / 60000;
  const vigente = trabajando || resta > 0;
  const lectura = (ctx * p.read) / 1e6, escritura = (ctx * p.in * 2) / 1e6;
  return {
    vigente,
    min_restantes: vigente ? Math.max(0, Math.floor(resta)) : null,
    vencida_hace_min: vigente ? null : Math.floor(-resta),
    ctx,
    // Tu próximo mensaje: con la caché vigente se lee el contexto; vencida, se vuelve a escribir entero.
    volver_usd: r2(vigente ? lectura : escritura),
    reescribir_usd: r2(escritura),
    mensaje_usd: r2(lectura * LLAMADAS_POR_MENSAJE * FACTOR_LLAMADA),
    nivel_ctx: ctx >= CTX_ROJO ? "rojo" : ctx >= CTX_AMARILLO ? "amarillo" : "ok",
    seguir_ficha: (!vigente && ctx >= CTX_SEGUIR) || ctx >= CTX_AMARILLO,
    inicio_usd: COSTO_INICIO_USD,
  };
}

/** Agrega r.cache a cada fila. Muta y devuelve rows. */
export function marcarCache(rows, opts) {
  for (const r of rows) r.cache = estadoCache(r, opts);
  return rows;
}

// ---------- análisis del mes ----------
function* transcripciones(dir, desde) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* transcripciones(p, desde);
    else if (e.name.endsWith(".jsonl")) { try { if (fs.statSync(p).mtimeMs >= desde) yield p; } catch { /* borrado */ } }
  }
}

const cacheMes = new Map();   // mes -> { at, data }

/**
 * Análisis del mes `mes` (AAAA-MM, hora UTC de las transcripciones). Se recalcula como mucho cada 2 minutos
 * (las transcripciones se leen de forma incremental: solo lo nuevo).
 */
export function analizarMes(mes, { raiz = path.join(CLAUDE_HOME, "projects"), ttlMin = CACHE_TTL_MIN, forzar = false } = {}) {
  if (!/^\d{4}-\d{2}$/.test(mes ?? "")) throw new Error("mes inválido");
  const prev = cacheMes.get(mes);
  if (!forzar && prev && Date.now() - prev.at < 120_000) return prev.data;
  const desde = Date.parse(`${mes}-01T00:00:00Z`);

  const llamadas = new Map();                 // id de mensaje -> llamada (deduplicadas entre archivos)
  const prompts = new Map();                  // sesión -> [iso]
  const correcciones = new Map();             // sesión -> [iso] (mensajes tuyos que corrigen a Claude)
  const archivos = new Map();                 // sesión -> transcripción principal
  for (const file of transcripciones(raiz, desde)) {
    const st = scanEvents(file);
    if (!st) continue;
    const sub = /[\\/]subagents[\\/]/.test(file);
    const sid = sub ? path.basename(path.dirname(path.dirname(file))) : path.basename(file, ".jsonl");
    if (!sub) { archivos.set(sid, file); prompts.set(sid, [...(prompts.get(sid) ?? []), ...st.prompts]); correcciones.set(sid, [...(correcciones.get(sid) ?? []), ...(st.correcciones ?? [])]); }
    for (const [id, m] of st.msgs) {
      if (!m.t?.startsWith(mes) || llamadas.has(id)) continue;
      const side = sub || m.side;
      llamadas.set(id, { ...m, sid, side, cadena: sub ? file : `${sid}:${side ? "side" : "main"}` });
    }
  }

  const cats = { in: 0, out: 0, cr: 0, cw5: 0, cw1: 0 };
  const porDia = {}, porModelo = {}, porSesion = new Map(), cadenas = new Map();
  for (const c of llamadas.values()) {
    const p = priceOf(c.model), f = c.speed === "fast" ? 2 : 1;
    const partes = { in: f * c.u.in * p.in / 1e6, out: f * c.u.out * p.out / 1e6, cr: f * c.u.cr * p.read / 1e6,
      cw5: f * c.u.cw5 * p.in * 1.25 / 1e6, cw1: f * c.u.cw1 * p.in * 2 / 1e6 };
    c.costo = costOf(c.model, c.u, c.speed); c.partes = partes; c.ctx = c.u.in + c.u.cr + c.u.cw5 + c.u.cw1;
    for (const k in cats) cats[k] += partes[k];
    const d = c.t.slice(0, 10); porDia[d] = (porDia[d] ?? 0) + c.costo;
    const mo = (c.model ?? "desconocido").replace(/^claude-/, ""); porModelo[mo] = (porModelo[mo] ?? 0) + c.costo;
    if (!cadenas.has(c.cadena)) cadenas.set(c.cadena, []);
    cadenas.get(c.cadena).push(c);
  }

  // Escrituras de caché según la pausa desde la llamada anterior de la misma conversación; re-caché = se volvió a
  // escribir casi todo (>60%) un contexto ya grande (>30k) que venía de antes.
  const porPausa = { inicio: 0, "≤5 min": 0, "5-60 min": 0, ">60 min": 0 };
  const recache = { eventos: 0, usd: 0, perdido_usd: 0 };
  for (const lista of cadenas.values()) {
    lista.sort((a, b) => ms(a.t) - ms(b.t));
    lista.forEach((c, i) => {
      const cw = c.partes.cw5 + c.partes.cw1;
      const gap = i ? (ms(c.t) - ms(lista[i - 1].t)) / 60000 : null;
      porPausa[gap === null ? "inicio" : gap <= 5 ? "≤5 min" : gap <= ttlMin ? "5-60 min" : ">60 min"] += cw;
      const cwTok = c.u.cw5 + c.u.cw1;
      if (i && c.ctx > 30_000 && cwTok / c.ctx > 0.6 && gap > ttlMin) {
        c.recache = true; recache.eventos++; recache.usd += cw;
        recache.perdido_usd += cw - (cwTok * priceOf(c.model).read / 1e6);   // frente a haberlo leído con la caché vigente
      }
    });
  }

  const tramos = [["<100k", 100e3], ["100-250k", 250e3], ["250-400k", 400e3], [">400k", Infinity]];
  const porContexto = Object.fromEntries(tramos.map(([k]) => [k, { llamadas: 0, usd: 0 }]));
  for (const c of llamadas.values()) {
    if (c.side) continue;
    const k = tramos.find(([, lim]) => c.ctx < lim)[0];
    porContexto[k].llamadas++; porContexto[k].usd += c.costo;
  }

  for (const c of llamadas.values()) {
    let s = porSesion.get(c.sid);
    if (!s) { s = { session_id: c.sid, usd: 0, lectura: 0, escritura: 0, salida: 0, subagentes: 0, recache: 0, recache_usd: 0, ctx_max: 0, desde: c.t, hasta: c.t, porModelo: {} }; porSesion.set(c.sid, s); }
    if (!c.side) { const mo = (c.model ?? "desconocido").replace(/^claude-/, ""); s.porModelo[mo] = (s.porModelo[mo] ?? 0) + c.costo; }
    s.usd += c.costo; s.lectura += c.partes.cr; s.escritura += c.partes.cw5 + c.partes.cw1; s.salida += c.partes.out;
    if (c.side) s.subagentes += c.costo; else s.ctx_max = Math.max(s.ctx_max, c.ctx);
    if (c.recache) { s.recache++; s.recache_usd += c.partes.cw5 + c.partes.cw1; }
    if (c.t < s.desde) s.desde = c.t;
    if (c.t > s.hasta) s.hasta = c.t;
  }
  const total = Object.values(cats).reduce((a, b) => a + b, 0);
  const mensajes = [...prompts.values()].flat().filter((t) => t.startsWith(mes)).length;
  const sesiones = [...porSesion.values()].sort((a, b) => b.usd - a.usd);
  const top = sesiones.slice(0, 12).map((s) => {
    const f = archivos.get(s.session_id);
    let titulo = null;
    try { titulo = f ? summarizeTranscript(f)?.title ?? null : null; } catch { /* transcripción ilegible */ }
    const msj = (prompts.get(s.session_id) ?? []).filter((t) => t.startsWith(mes)).length;
    return { session_id: s.session_id, titulo, usd: r2(s.usd), mensajes: msj, usd_por_mensaje: msj ? r2(s.usd / msj) : null,
      lectura: r2(s.lectura), escritura: r2(s.escritura), salida: r2(s.salida), subagentes: r2(s.subagentes),
      recache: s.recache, recache_usd: r2(s.recache_usd), ctx_max: s.ctx_max, desde: s.desde, hasta: s.hasta };
  });

  // Por modelo principal de la sesión (el que más gastó en la conversación principal): costo por mensaje y la
  // proporción de mensajes tuyos que corrigen a Claude. Sirve para ver si pasar trabajo a un modelo barato obliga a
  // corregir más (si sube mucho, el ahorro por mensaje se lo come el retrabajo).
  const porPrincipal = {};
  for (const s of porSesion.values()) {
    const principal = Object.entries(s.porModelo).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "desconocido";
    const msj = (prompts.get(s.session_id) ?? []).filter((t) => t.startsWith(mes)).length;
    const cor = (correcciones.get(s.session_id) ?? []).filter((t) => t.startsWith(mes)).length;
    const x = porPrincipal[principal] ??= { sesiones: 0, mensajes: 0, correcciones: 0, usd: 0 };
    x.sesiones++; x.mensajes += msj; x.correcciones += cor; x.usd += s.usd;
  }

  const data = {
    mes, generado: new Date().toISOString(), ttl_min: ttlMin,
    total_usd: r2(total), mensajes, usd_por_mensaje: mensajes ? r2(total / mensajes) : null, llamadas: llamadas.size, sesiones: porSesion.size,
    categorias: { lectura_cache: r2(cats.cr), escritura_cache: r2(cats.cw5 + cats.cw1), salida: r2(cats.out), entrada: r2(cats.in) },
    recache: { eventos: recache.eventos, usd: r2(recache.usd), perdido_usd: r2(recache.perdido_usd) },
    escritura_por_pausa: Object.fromEntries(Object.entries(porPausa).map(([k, v]) => [k, r2(v)])),
    por_contexto: Object.fromEntries(Object.entries(porContexto).map(([k, v]) => [k, { llamadas: v.llamadas, usd: r2(v.usd) }])),
    por_dia: Object.fromEntries(Object.entries(porDia).sort().map(([k, v]) => [k, r2(v)])),
    por_modelo: Object.fromEntries(Object.entries(porModelo).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, r2(v)])),
    top_sesiones: top,
    // Todas las sesiones del mes (para agrupar por proyecto e hilo en /api/flujos/costos).
    por_sesion: Object.fromEntries(sesiones.map((s) => [s.session_id, { usd: r2(s.usd),
      mensajes: (prompts.get(s.session_id) ?? []).filter((t) => t.startsWith(mes)).length, recache_usd: r2(s.recache_usd) }])),
    por_modelo_principal: Object.entries(porPrincipal).sort((a, b) => b[1].usd - a[1].usd).map(([modelo, x]) => ({
      modelo, sesiones: x.sesiones, mensajes: x.mensajes, usd: r2(x.usd), usd_por_mensaje: x.mensajes ? r2(x.usd / x.mensajes) : null,
      correcciones: x.correcciones, correcciones_pct: x.mensajes ? Math.round((100 * x.correcciones) / x.mensajes) : null })),
    concentracion_top10_pct: total ? Math.round((100 * sesiones.slice(0, 10).reduce((a, s) => a + s.usd, 0)) / total) : 0,
  };
  cacheMes.set(mes, { at: Date.now(), data });
  return data;
}
