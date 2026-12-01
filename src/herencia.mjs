/**
 * Herencia de atributos al «Seguir desde la ficha»: la sesión nueva recibe lo que tenía la anterior (nota y su tipo,
 * fijada, auto-aceptar, título propio, proyecto e hilo), como si fuera la misma conversación con la caché nueva.
 *
 *   registrarHerencia({ parent, project, hilo })   antes de abrir la sesión nueva (POST /api/herencia)
 *   tickHerencia()                                 cada 5 s: busca la hija y le copia los atributos
 *
 * Cómo se reconoce a la hija: su primer mensaje dice «Continúa la sesión <8 primeros caracteres del padre>»
 * (promptSiguiente en static/sesion-proyecto.js) y empezó después de registrar la herencia. Las pendientes se guardan
 * en <data>/herencias.json (sobreviven a un reinicio del panel) y vencen a las PENDIENTE_H horas.
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./config.mjs";
import { collectSessions, openSessionsDb, sessionRow, setSessionMeta } from "./core.mjs";
import { SLUG } from "./flujos/modelo.mjs";

export const PENDIENTE_H = 2;
const FILE = path.join(DATA_DIR, "herencias.json");
const SID = /^[0-9a-f-]{36}$/i;
export const marca = (parent) => `Continúa la sesión ${String(parent).slice(0, 8)}`;
const ms = (iso) => Date.parse(iso ?? "") || 0;

function leer() {
  try { const d = JSON.parse(fs.readFileSync(FILE, "utf8")); return { pendientes: d.pendientes ?? [], hechas: d.hechas ?? [] }; }
  catch { return { pendientes: [], hechas: [] }; }
}
function guardar(d) {
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, `${JSON.stringify(d, null, 2)}\n`, "utf8"); } catch {}
}

/** Lo que se hereda de la fila de la sesión padre (formato de /api/sesiones). */
export function atributosDe(row) {
  return { note: row?.note ?? null, note_kind: row?.note_kind ?? null, pinned: !!row?.pinned, auto_accept: !!row?.auto_accept,
    custom_title: row?.custom_title ?? null };
}

export function registrarHerencia({ parent, project = null, hilo = null } = {}) {
  const p = String(parent ?? "").toLowerCase();
  if (!SID.test(p)) return { ok: false, reason: "parametros" };
  if ((project && !SLUG.test(project)) || (hilo && !SLUG.test(hilo))) return { ok: false, reason: "parametros" };
  // Los atributos salen de agent_session_meta (lo que decidiste en el panel); el título automático, de la sesión.
  let row = null, meta = null;
  try { row = sessionRow(p); } catch { /* sesión ilegible: se hereda lo que haya */ }
  try { const db = openSessionsDb(); try { meta = db.prepare("SELECT * FROM agent_session_meta WHERE session_id = ?").get(p) ?? null; } finally { db.close(); } }
  catch { /* sin base: se usa la fila */ }
  if (meta) row = { ...row, note: meta.note, note_kind: meta.note_kind, pinned: !!meta.pinned, auto_accept: !!meta.auto_accept, custom_title: meta.custom_title };
  const d = leer();
  d.pendientes = d.pendientes.filter((x) => x.parent !== p);
  d.pendientes.push({ parent: p, at: new Date().toISOString(), project, hilo, atributos: atributosDe(row), titulo: row?.title ?? null });
  guardar(d);
  return { ok: true, marca: marca(p) };
}

/**
 * Busca, entre `sessions`, la hija de cada pendiente. Devuelve [{ pendiente, hija }] sin efectos (para probarla).
 */
export function emparejar(pendientes, sessions) {
  const out = [];
  const usadas = new Set();
  for (const pend of pendientes) {
    const m = marca(pend.parent);
    const hija = sessions.filter((s) => s.session_id !== pend.parent && !usadas.has(s.session_id)
      && String(s.first_prompt ?? "").includes(m) && ms(s.started_at ?? s.last_activity) >= ms(pend.at) - 60_000)
      .sort((a, b) => ms(a.started_at ?? a.last_activity) - ms(b.started_at ?? b.last_activity))[0];
    if (hija) { usadas.add(hija.session_id); out.push({ pendiente: pend, hija }); }
  }
  return out;
}

/**
 * Aplica las herencias encontradas. `deps` permite inyectar asignarSesion/sembrar (proyecto e hilo) y las sesiones.
 */
export function tickHerencia({ sessions = null, asignar = null, ahora = Date.now() } = {}) {
  const d = leer();
  const vigentes = d.pendientes.filter((x) => ahora - ms(x.at) < PENDIENTE_H * 36e5);
  if (!vigentes.length) { if (d.pendientes.length) guardar({ ...d, pendientes: [] }); return []; }
  const rows = sessions ?? collectSessions({ hours: PENDIENTE_H + 1, includeArchived: true }).sessions;
  const pares = emparejar(vigentes, rows);
  for (const { pendiente: p, hija } of pares) {
    const a = p.atributos ?? {};
    const patch = {};
    for (const k of ["note", "note_kind", "custom_title"]) if (a[k]) patch[k] = a[k];
    if (a.pinned) patch.pinned = true;
    if (a.auto_accept) patch.auto_accept = true;
    try { if (Object.keys(patch).length) setSessionMeta(hija.session_id, patch); } catch { /* db ocupada: se reintenta */ continue; }
    let asignada = null;
    if (p.project && asignar) { try { asignada = asignar(p.project, hija, p.hilo); } catch { asignada = { ok: false }; } }
    d.hechas = [{ parent: p.parent, hija: hija.session_id, at: new Date(ahora).toISOString(), project: p.project, hilo: p.hilo,
      heredado: Object.keys(patch), asignada: !!asignada?.ok }, ...d.hechas].slice(0, 50);
  }
  const hechos = new Set(pares.map((x) => x.pendiente.parent));
  guardar({ pendientes: vigentes.filter((x) => !hechos.has(x.parent)), hechas: d.hechas });
  return pares.map((x) => ({ parent: x.pendiente.parent, hija: x.hija.session_id }));
}

/** De quién heredó cada sesión (las últimas 50): { hija: parent }. */
export function herencias() {
  return Object.fromEntries(leer().hechas.map((h) => [h.hija, h.parent]));
}

let timer = null;
export function startHerencia(asignar) {
  if (timer) return;
  timer = setInterval(() => { try { tickHerencia({ asignar }); } catch { /* siguiente vuelta */ } }, 5000);
  timer.unref?.();
}
