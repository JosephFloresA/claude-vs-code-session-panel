/**
 * Fuentes de la vista «Estado» más allá de la ficha: el texto de los PPT recientes (lo que ya le presentaste al jefe) y
 * los hilos activos y notas de chat de cada proyecto. Todo de solo lectura.
 * PPTX = zip: se lee con zlib (sin dependencias) y se extrae el texto de cada lámina (<a:t>).
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { FLUJOS_DIR, norm, sections } from "./modelo.mjs";

/** Carpeta de presentaciones: PANEL_PRESENTACIONES_DIR, o la hermana de flujos/ cuyo nombre empieza con «presentaciones». */
const PRES_DIR = () => {
  if (process.env.PANEL_PRESENTACIONES_DIR) return process.env.PANEL_PRESENTACIONES_DIR;
  const padre = path.resolve(FLUJOS_DIR, "..");
  try { const n = fs.readdirSync(padre, { withFileTypes: true }).find((d) => d.isDirectory() && /^presentaciones/i.test(d.name))?.name; return path.join(padre, n ?? "presentaciones"); }
  catch { return path.join(padre, "presentaciones"); }
};
const DIAS = 45, MAX_DECKS = 5;

/**
 * Lámina por lámina: [{ n, texto }] de un .pptx. `n` es la POSICIÓN de la lámina en la presentación (la que ve quien la abre), que sale de
 * ppt/presentation.xml; el número del archivo (slideN.xml) no siempre coincide con ella. Vacío si no se puede leer.
 */
export function textoPptx(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { return []; }
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) return [];
  const total = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const slides = new Map(), meta = {};
  for (let i = 0; i < total && pos + 46 <= buf.length && buf.readUInt32LE(pos) === 0x02014b50; i++) {
    const method = buf.readUInt16LE(pos + 10), csize = buf.readUInt32LE(pos + 20);
    const nl = buf.readUInt16LE(pos + 28), el = buf.readUInt16LE(pos + 30), cl = buf.readUInt16LE(pos + 32), off = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nl);
    pos += 46 + nl + el + cl;
    const m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    const orden = name === "ppt/presentation.xml" ? "pres" : name === "ppt/_rels/presentation.xml.rels" ? "rels" : null;
    if (!m && !orden) continue;
    try {
      const data = buf.subarray(off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28) + csize);
      const xml = (method === 8 ? zlib.inflateRawSync(data) : data).toString("utf8");
      if (m) slides.set(Number(m[1]), xmlATexto(xml)); else meta[orden] = xml;
    } catch { /* parte ilegible: se omite */ }
  }
  // Posición real: sldIdLst (r:id en orden) + rels (r:id -> slides/slideN.xml)
  const posDe = new Map();
  if (meta.pres && meta.rels) {
    const destino = new Map([...meta.rels.matchAll(/<Relationship\b[^>]*>/g)].map((r) => [r[0].match(/\bId="([^"]+)"/)?.[1], r[0].match(/\bTarget="[^"]*slide(\d+)\.xml"/)?.[1]]).filter(([id, n]) => id && n));
    [...meta.pres.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)].forEach((r, i) => { const n = destino.get(r[1]); if (n) posDe.set(Number(n), i + 1); });
  }
  return [...slides].map(([n, texto]) => ({ n: posDe.get(n) ?? n, archivo: n, texto })).sort((a, b) => a.n - b.n).filter((x) => x.texto);
}

const ENT = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
function xmlATexto(xml) {
  const parrafos = [...xml.matchAll(/<a:p>[\s\S]*?<\/a:p>|<a:p [\s\S]*?<\/a:p>/g)].map((p) =>
    [...p[0].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join("").replace(/&(amp|lt|gt|quot|apos);/g, (e) => ENT[e]).trim()).filter(Boolean);
  return parrafos.join("\n");
}

let cache = { at: 0, decks: null };
/** Los PPT más recientes (el último export de cada carpeta de la carpeta de presentaciones, de los últimos DIAS días). */
export function decksRecientes() {
  if (cache.decks && Date.now() - cache.at < 60_000) return cache.decks;
  const decks = [];
  let carpetas = [];
  try { carpetas = fs.readdirSync(PRES_DIR(), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch {}
  for (const c of carpetas) {
    const ex = path.join(PRES_DIR(), c.name, "exports");
    let archivos = [];
    try { archivos = fs.readdirSync(ex).filter((f) => /\.pptx$/i.test(f) && !f.startsWith("~$")); } catch { continue; }
    const ult = archivos.map((f) => ({ f, t: fs.statSync(path.join(ex, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
    if (ult && Date.now() - ult.t < DIAS * 864e5) decks.push({ carpeta: c.name, archivo: ult.f, file: path.join(ex, ult.f), mtime: ult.t });
  }
  decks.sort((a, b) => b.mtime - a.mtime);
  cache = { at: Date.now(), decks: decks.slice(0, MAX_DECKS).map((d) => ({ ...d, laminas: textoPptx(d.file) })) };
  return cache.decks;
}

const STOP = new Set(["para", "como", "desde", "sobre", "entre", "este", "esta", "del", "las", "los", "con", "una", "que", "app", "web"]);
/** Palabras que identifican a un proyecto: su título y su slug. */
export function claves(p) {
  const ws = norm(`${p.title} ${p.slug.replace(/[_-]/g, " ")}`).split(/[^a-z0-9#]+/).filter((w) => w.length >= 4 && !STOP.has(w));
  return [...new Set(ws)];
}

/** Láminas de los decks recientes que hablan de este proyecto: [{ deck, fecha, n, texto }], las más recientes y mejor puntuadas primero. */
export function laminasDe(p, decks = decksRecientes(), maxChars = 4500) {
  const ks = claves(p), minimo = ks.length >= 3 ? 2 : 1;
  const cand = [];
  for (const d of decks) for (const l of d.laminas) {
    const t = norm(l.texto);
    const score = ks.filter((k) => t.includes(k)).length;
    if (score >= minimo) cand.push({ deck: d.archivo, fecha: new Date(d.mtime).toISOString().slice(0, 10), n: l.n, texto: l.texto, score, mtime: d.mtime });
  }
  cand.sort((a, b) => (b.score - a.score) || (b.mtime - a.mtime));
  const out = []; let usado = 0;
  for (const c of cand) { if (usado + c.texto.length > maxChars) continue; out.push(c); usado += c.texto.length; }
  return out.sort((a, b) => (b.mtime - a.mtime) || (a.n - b.n));
}

const SIN_TAGS = (s) => String(s ?? "").replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "").trim();
/**
 * Lo último que se habló en un chat: los mensajes del usuario y las respuestas de Claude (sin herramientas), del final
 * del transcript hacia atrás hasta `maxChars`. Es donde queda el detalle que la nota resume en una línea.
 */
export function colaChat(file, maxChars = 3600) {
  if (!file) return "";
  let buf;
  try {
    const size = fs.statSync(file).size, len = Math.min(size, 500_000), fd = fs.openSync(file, "r");
    try { buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
  } catch { return ""; }
  const lineas = buf.toString("utf8").split("\n").slice(1);   // la primera puede venir cortada
  const msgs = [];
  for (const l of lineas) {
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (o.isSidechain || o.isMeta) continue;
    const c = o.message?.content;
    const partes = typeof c === "string" ? [c] : Array.isArray(c) ? c.filter((x) => x.type === "text").map((x) => x.text) : [];
    const rol = o.type === "user" ? "USUARIO" : o.type === "assistant" ? "CLAUDE" : null;
    if (!rol) continue;
    const t = SIN_TAGS(partes.join("\n")).replace(/\n{3,}/g, "\n\n");
    if (t && !t.startsWith("<command-")) msgs.push(`${rol}: ${t.length > 1800 ? `${t.slice(0, 1800)}…` : t}`);
  }
  const out = []; let usado = 0;
  for (let i = msgs.length - 1; i >= 0 && usado < maxChars; i--) { out.unshift(msgs[i]); usado += msgs[i].length; }
  return out.join("\n\n").slice(-maxChars - 1800);
}

/** URLs http(s) de un texto, sin repetir y sin la puntuación final. */
export function urlsEn(texto, max = 12) {
  const out = [];
  for (const m of String(texto ?? "").matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
    const u = m[0].replace(/[.,;:!?»]+$/, "");
    if (u.includes("…")) continue;   // URL cortada por un recorte de texto: no sirve como enlace
    if (!out.includes(u)) out.push(u);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * El PPT DEDICADO al proyecto: el que lo nombra en su carpeta, su archivo o su portada (primera lámina). Un deck general
 * que solo lo menciona en alguna lámina no cuenta. Devuelve { carpeta, archivo } o null.
 */
export function mejorDeck(p, decks = decksRecientes()) {
  const ks = claves(p), minimo = ks.length >= 3 ? 2 : 1;
  let top = null, mejor = 0;
  for (const d of decks) {
    const t = norm(`${d.carpeta} ${d.archivo} ${d.laminas[0]?.texto ?? ""}`);
    const score = ks.filter((k) => t.includes(k)).length;
    if (score >= minimo && (score > mejor || (score === mejor && top && d.mtime > top.mtime))) { top = d; mejor = score; }
  }
  return top ? { carpeta: top.carpeta, archivo: top.archivo } : null;
}

/** Secciones útiles de un hilo (estado al cierre, decisiones, pendientes y bloqueos), recortadas. */
export function resumenHilo(md, max = 1100) {
  const s = sections(String(md ?? ""));
  const pick = (pref) => (s[Object.keys(s).find((k) => k.startsWith(pref))] ?? []).map((l) => l.trim()).filter(Boolean).join("\n");
  const partes = [["Estado al cierre", pick("estado al cierre")], ["Decisiones", pick("decisiones")], ["Pendientes y bloqueos", pick("pendientes")]]
    .filter(([, t]) => t).map(([t, x]) => `${t}:\n${x}`);
  const txt = partes.join("\n");
  return txt.length > max ? `${txt.slice(0, max - 1)}…` : txt;
}
