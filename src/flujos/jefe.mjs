/**
 * «Jefe»: un mensaje libre → a qué proyecto e hilo va. El panel lanza la sesión y te lleva a ella.
 *
 * 1. Catálogo compacto de los proyectos activos (slug, título, estado, hilos con su objetivo) + pistas del puntaje de
 *    sugerir.mjs (nombre, AB#, palabras del título).
 * 2. Una consulta a Haiku (mismo aislamiento que el escribano: sin herramientas, sin MCP, sin CLAUDE.md) que responde
 *    un JSON con la decisión, su confianza y hasta 2 alternativas.
 * 3. Se valida contra lo que existe: proyecto real, hilo real para «seguir», nombre libre para «hilo nuevo».
 *    Si el modelo falla, la decisión sale de las pistas (confianza baja: el panel pregunta).
 *
 * El panel lanza solo según automatico() (confianza y alternativas; nunca para crear un proyecto); si no, muestra las opciones.
 */
import path from "node:path";
import { FLUJOS_DIR, SUELTOS, abIds, sections } from "./modelo.mjs";
import { asignaciones } from "./sugerir.mjs";

export const UMBRAL = 0.75, SEGURO = 0.85;
export const ACCIONES = ["seguir_hilo", "hilo_nuevo", "retomar", "proyecto_nuevo", "suelto"];
const MAX_CATALOGO = 14_000;
const clip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
export const slugLibre = (t) => String(t ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Primera línea útil de una sección de un markdown. */
function primera(md, titulo) {
  const s = sections(String(md ?? ""));
  const k = Object.keys(s).find((x) => x.startsWith(titulo));
  return (s[k] ?? []).map((l) => l.trim()).find((l) => l && !l.startsWith("|")) ?? "";
}

/** Proyectos que el jefe puede elegir (sin archivados; «sueltos» va aparte como acción). */
export const elegibles = (flujos) => (flujos?.projects ?? []).filter((p) => !p.archivado && p.slug !== SUELTOS);

/** Texto compacto de los proyectos para el modelo. Los recientes primero; se corta en MAX_CATALOGO. */
export function catalogo(flujos) {
  const ps = [...elegibles(flujos)].sort((a, b) => Date.parse(b.ficha_mtime ?? 0) - Date.parse(a.ficha_mtime ?? 0));
  let out = "";
  for (const p of ps) {
    const hilos = (p.hilos ?? []).map((h) => {
      const resuelto = p.hilos_meta?.[h.name]?.resuelto || /cerrad|resuelt/i.test(String(h.estado ?? ""));
      const obj = primera(h.markdown, "objetivo");
      return `  - hilo ${h.name}${resuelto ? " [cerrado]" : ""}: ${clip(obj || h.estado, 140)}`;
    });
    const bloque = [`## ${p.slug} — ${clip(p.title, 90)}`,
      p.estado ? `estado: ${clip(p.estado, 220)}` : "",
      p.etiquetas?.length ? `etiquetas: ${p.etiquetas.join(", ")}` : "",
      p.historias?.length ? `historias: ${p.historias.map((h) => `AB#${h.id} ${clip(h.title, 50)}`).join("; ")}` : "",
      p.proximos?.length ? `próximos: ${p.proximos.slice(0, 3).map((x) => clip(x, 90)).join(" · ")}` : "",
      ...hilos].filter(Boolean).join("\n");
    if (out.length + bloque.length > MAX_CATALOGO) break;
    out += `${bloque}\n\n`;
  }
  return out.trim();
}

/** Pistas por puntaje (sugerir.mjs) tratando el mensaje como el primer mensaje de una sesión. */
export function pistas(texto, flujos) {
  const fake = { session_id: "jefe", first_prompt: texto, title: "", repos: [], edited_files: [], work_items: abIds(texto).map((id) => ({ id })) };
  const r = asignaciones([fake], { projects: elegibles(flujos) })?.jefe;
  return (r?.sugerencias ?? []).filter((s) => s.score >= 3);
}

export const JEFE_SYSTEM = `Eres el enrutador de un panel de proyectos. Recibes la lista de proyectos (con sus hilos de trabajo) y un mensaje del usuario. Decides a dónde va ese mensaje. Responde SOLO un objeto JSON, sin texto ni bloque de código.`;

export function buildJefePrompt(texto, cat, ps) {
  return `PROYECTOS
${cat || "(no hay proyectos)"}

PISTAS POR PALABRAS (pueden fallar): ${ps.length ? ps.map((s) => `${s.project}${s.hilo ? `/${s.hilo}` : ""} (${s.motivos.join(", ")})`).join("; ") : "ninguna"}

MENSAJE DEL USUARIO
<<<
${texto}
>>>

ACCIONES
- seguir_hilo: el mensaje continúa un hilo que ya existe (aunque esté cerrado, si es claramente lo mismo). Da "hilo" exacto.
- hilo_nuevo: es del proyecto pero es una línea de trabajo nueva. Da "hilo_nuevo": nombre corto en minúsculas con guiones (2 a 5 palabras, sin el nombre del proyecto).
- retomar: pregunta por el estado general del proyecto («en qué estamos», «qué sigue») sin tarea concreta.
- proyecto_nuevo: es un tema grande que no calza con ningún proyecto. Da "proyecto_nuevo": slug (minúsculas, guiones o _) y "titulo".
- suelto: tarea corta o suelta que no pertenece a ningún proyecto.

FORMATO
{"accion":"…","proyecto":"slug o null","hilo":"nombre o null","hilo_nuevo":"nombre o null","proyecto_nuevo":"slug o null","titulo":"o null","confianza":0.0,"motivo":"una frase en español","alternativas":[{"accion":"…","proyecto":"…","hilo":"…","hilo_nuevo":"…","motivo":"…"}]}

REGLAS
1. Usa solo slugs y nombres de hilo que aparecen arriba (salvo hilo_nuevo y proyecto_nuevo).
2. confianza: 0.9 si el mensaje nombra el proyecto o el hilo o el tema es inequívoco; 0.6 si dudas entre dos; 0.3 si casi adivinas.
3. Hasta 2 alternativas distintas de la principal, las más probables.`;
}

/** Saca el primer objeto JSON de la respuesta del modelo. */
export function leerJson(t) {
  const s = String(t ?? "").replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const i = s.indexOf("{"), j = s.lastIndexOf("}");
  if (i < 0 || j <= i) return null;
  try { return JSON.parse(s.slice(i, j + 1)); } catch { return null; }
}

/** Ajusta una opción a lo que existe. Devuelve null si no es válida. */
export function normalizar(o, flujos) {
  if (!o || !ACCIONES.includes(o.accion)) return null;
  const ps = elegibles(flujos);
  const base = { accion: o.accion, motivo: clip(o.motivo, 240) };
  if (o.accion === "suelto") return base;
  if (o.accion === "proyecto_nuevo") {
    const slug = slugLibre(o.proyecto_nuevo ?? o.proyecto).replace(/-/g, "_");
    if (!/^[a-z0-9][a-z0-9_-]{2,60}$/.test(slug)) return null;
    if (ps.some((p) => p.slug === slug)) return { ...base, accion: "retomar", proyecto: slug };
    return { ...base, proyecto_nuevo: slug, titulo: clip(o.titulo || slug.replace(/[_-]/g, " "), 80) };
  }
  const p = ps.find((x) => x.slug === o.proyecto);
  if (!p) return null;
  const r = { ...base, proyecto: p.slug };
  if (o.accion === "seguir_hilo") {
    const h = p.hilos.find((x) => x.name === o.hilo) ?? p.hilos.find((x) => slugLibre(x.name) === slugLibre(o.hilo));
    return h ? { ...r, hilo: h.name, hilo_file: h.file } : { ...r, accion: "retomar" };
  }
  if (o.accion === "hilo_nuevo") {
    const n = slugLibre(o.hilo_nuevo ?? o.hilo);
    if (n.length < 3) return { ...r, accion: "retomar" };
    const ya = p.hilos.find((x) => slugLibre(x.name) === n);
    return ya ? { ...r, accion: "seguir_hilo", hilo: ya.name, hilo_file: ya.file } : { ...r, hilo_nuevo: n };
  }
  return r;
}

const clave = (o) => [o.accion, o.proyecto ?? o.proyecto_nuevo ?? "", o.hilo ?? o.hilo_nuevo ?? ""].join("|");

/** Carpeta donde corre la sesión: la del chat más reciente del proyecto; si no, la que contiene flujos/. */
export function carpetaDe(slug, flujos, sessions = []) {
  const p = (flujos?.projects ?? []).find((x) => x.slug === slug);
  const cwd = new Map(sessions.map((s) => [s.session_id, s.cwd]));
  const c = [...(p?.chats ?? [])].sort((a, b) => Date.parse(b.last_activity ?? 0) - Date.parse(a.last_activity ?? 0)).find((x) => cwd.get(x.session_id));
  return (c && cwd.get(c.session_id)) || path.dirname(path.resolve(FLUJOS_DIR));
}

/**
 * ¿Se lanza sin preguntar? Solo con la decisión del modelo, nunca para crear un proyecto, con confianza ≥ SEGURO, o
 * ≥ UMBRAL si ninguna alternativa apunta a otro proyecto existente (dudar entre hilos del mismo proyecto es menor).
 */
export function automatico(decision, alts, confianza, fuente) {
  if (fuente !== "modelo" || decision.accion === "proyecto_nuevo" || decision.accion === "suelto" && confianza < SEGURO) return false;
  if (confianza >= SEGURO) return true;
  return confianza >= UMBRAL && !alts.some((a) => a.proyecto && a.proyecto !== decision.proyecto);
}

/**
 * Decide a dónde va el mensaje. `modelo(prompt, system)` → { ok, text, cost } (inyectable en las pruebas).
 * → { ok, decision, alternativas[], auto, fuente: "modelo"|"pistas", cost }
 */
export async function enrutar(texto, { flujos, sessions = [], modelo }) {
  texto = String(texto ?? "").trim();
  if (texto.length < 3) return { ok: false, reason: "no_text" };
  const ps = pistas(texto, flujos);
  let j = null, cost = 0, error = null;
  if (modelo) {
    const r = await modelo(buildJefePrompt(texto, catalogo(flujos), ps), JEFE_SYSTEM);
    if (r?.ok) { j = leerJson(r.text); cost = r.cost ?? 0; if (!j) error = "respuesta_no_valida"; } else error = r?.error ?? "modelo";
  }
  let decision = normalizar(j, flujos);
  const conf = Math.max(0, Math.min(1, Number(j?.confianza) || 0));
  const alts = [];
  const add = (o) => { if (o && (!decision || clave(o) !== clave(decision)) && !alts.some((a) => clave(a) === clave(o))) alts.push(o); };
  for (const a of Array.isArray(j?.alternativas) ? j.alternativas : []) add(normalizar(a, flujos));
  // Pistas por palabras: completan las alternativas (o hacen de decisión si el modelo no respondió).
  for (const s of ps) add(s.hilo ? { accion: "seguir_hilo", proyecto: s.project, hilo: s.hilo, hilo_file: elegibles(flujos).find((p) => p.slug === s.project)?.hilos.find((h) => h.name === s.hilo)?.file, motivo: s.motivos.join(", ") }
    : { accion: "retomar", proyecto: s.project, motivo: s.motivos.join(", ") });
  const fuente = decision ? "modelo" : "pistas";
  if (!decision) decision = alts.shift() ?? { accion: "suelto", motivo: "no encontré un proyecto que calce" };
  const confianza = fuente === "modelo" ? conf : 0.4;
  for (const o of [decision, ...alts]) o.cwd = carpetaDe(o.proyecto ?? null, flujos, sessions);
  return { ok: true, decision: { ...decision, confianza }, alternativas: alts.slice(0, 3), fuente, error,
    auto: automatico(decision, alts, confianza, fuente), cost };
}
