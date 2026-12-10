/**
 * Recorrido de cambios de la pizarra: una tarjeta «por qué» por cada bloque (hunk) del diff entre «Hoy» y «Con el plan»,
 * con número virtual (<capítulo>.<orden>) para recorrerlas en orden lógico. Lo escribe un modelo (Sonnet, esfuerzo alto por
 * defecto) a partir de fuentes que arma esta función: el código del bloque con contexto, lo que reemplaza, los commits
 * que lo tocaron con los docs que agregaron, y las referencias cruzadas a otros bloques. El modelo no tiene herramientas.
 *
 * Por qué Sonnet alto: prueba ciega del 2026-12-09 sobre 10 bloques (dos jueces): Opus alto 4,67/5, Sonnet alto 4,57,
 * Opus medio 4,53, Haiku medio 4,33, Sonnet medio 4,30. Sonnet alto cuesta el 40 % de Opus alto.
 *
 * Estructura: si ya hay un recorrido, se conservan número, orden, capítulo y pieza de cada bloque que sigue igual; un
 * bloque nuevo se ubica junto al bloque anterior del mismo archivo. Sin recorrido previo, una llamada ordena todos los
 * bloques en capítulos. Solo lectura sobre los repos (`git diff`).
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFile } from "node:child_process";
import { runClaude } from "../flujos/escriba.mjs";

export const MODELO = process.env.PANEL_PIZARRA_MODEL || "sonnet";
export const ESFUERZO = (() => { const e = process.env.PANEL_PIZARRA_EFFORT ?? "high"; return /^(|0|off|no|false)$/i.test(e) ? null : e; })();
const POR_TRAMO = 16, PARALELO = 3, CTX = 12, TIMEOUT = 15 * 60_000;

// ---------- lectura de la carpeta ----------
function cargarJs(file, clave) { const c = {}; c.window = c; vm.createContext(c); vm.runInContext(fs.readFileSync(file, "utf8"), c); return c[clave]; }
export function cargarCodigo(dir, id) {
  const c = {}; c.window = c; c.__codigo = (_, o) => { c.o = o; }; vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(dir, "codigo", `${id}.js`), "utf8"), c); return c.o;
}
export function leerRecorrido(dir) { const f = path.join(dir, "recorrido.js"); return fs.existsSync(f) ? cargarJs(f, "__recorrido") : null; }

// ---------- bloques (git diff de solo lectura) ----------
const git = (cwd, args) => new Promise((ok, mal) => execFile("git", ["-C", cwd, ...args], { maxBuffer: 1 << 28, windowsHide: true }, (e, out) => (e ? mal(e) : ok(out))));
export const llave = (h) => `${h.key}|${JSON.stringify(h.plan)}|${JSON.stringify(h.hoy)}`;

/** Bloques de todos los archivos con versión del plan. repoDir: id de repo → carpeta local. */
// Un archivo nuevo largo no va en una sola tarjeta: se corta en secciones (def/class/celda en código, clave o ítem de
// lista en YAML, título en Markdown) y se juntan las seguidas hasta MIN_SECCION líneas sin pasar de MAX_SECCION.
const MIN_SECCION = 50, MAX_SECCION = 160;
const CORTE = {
  py: /^(?:(?:async\s+)?def |class |# COMMAND -{5,}|# MAGIC %md)/,
  yml: /^(?:[A-Za-z_][\w-]*:|  - )/,
  md: /^#{1,3} /,
};
export function secciones(texto, ruta) {
  const L = texto.split("\n"), n = L.length, ext = (/\.([a-z]+)$/i.exec(ruta)?.[1] ?? "").toLowerCase();
  const re = CORTE[ext === "yaml" ? "yml" : ext === "ipynb" ? "py" : ext];
  if (!re || n <= MAX_SECCION) return [[1, n]];
  const cortes = [1];
  for (let i = 1; i < n; i++) if (re.test(L[i])) {
    // el comentario o decorador pegado arriba de la sección va con ella
    let j = i; while (j > 0 && /^\s*(#|@)/.test(L[j - 1]) && !re.test(L[j - 1])) j--;
    if (j + 1 > cortes.at(-1)) cortes.push(j + 1);
  }
  const partes = cortes.map((a, k) => [a, (cortes[k + 1] ?? n + 1) - 1]), out = [];
  for (const [a, b] of partes) {
    const u = out.at(-1);
    if (u && (u[1] - u[0] + 1 < MIN_SECCION || b - a + 1 < MIN_SECCION / 3) && b - u[0] + 1 <= MAX_SECCION) u[1] = b; else out.push([a, b]);
  }
  return out;
}

export async function bloques(dir, repoDir) {
  const idx = cargarJs(path.join(dir, "codigo", "indice.js"), "__indice"), out = [];
  for (const [key, x] of Object.entries(idx)) {
    if (!x.tiene_plan) continue;
    const o = cargarCodigo(dir, x.id);
    if (!o?.plan?.texto) continue;
    if (o.hoy?.texto == null) { for (const r of secciones(o.plan.texto, x.ruta)) out.push({ id: x.id, key, plan: r, hoy: null, pos: r[0] }); continue; }
    if (!repoDir[x.repo]) throw new Error(`sin carpeta local para el repo ${x.repo}`);
    const t = await git(repoDir[x.repo], ["diff", "--minimal", "-U0", o.hoy.sha, o.plan.sha, "--", x.ruta]);
    for (const m of t.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
      const a = +m[1], al = m[2] === undefined ? 1 : +m[2], b = +m[3], bl = m[4] === undefined ? 1 : +m[4];
      out.push({ id: x.id, key, hoy: al ? [a, a + al - 1] : null, plan: bl ? [b, b + bl - 1] : null, pos: b });
    }
  }
  return out;
}

// ---------- reglas del contenido (las mismas que comprueba la interfaz) ----------
function enmascarar(t) { return String(t).replace(/`[^`]*`/g, "CODIGO").replace(/«[^»]*»/g, "CITA").replace(/\b(\d+)[.,](\d+)\b/g, "$1$2").replace(/\b(AB#\d+|[A-Za-z_]+\.(py|yml|md|js|ts|mjs|json|sql))\b/g, "ARCHIVO"); }
export function frases(t) { return enmascarar(t).split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿¡«]|CODIGO|CITA|ARCHIVO|\d)/).filter((x) => x.trim().length > 2).length; }
const ES = new Set("el la los las un una unos unas de del al y o que se en con por para como es son está están no ya solo sin más muy su sus lo le les este esta estos estas cuando si pero también ahora antes después donde hasta desde sobre entre cada todo toda todos todas nada hay fue ser sido tiene tienen puede deben debe a e".split(" "));
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const SECRETO = [/dapi[0-9a-f]{20,}/i, /AccountKey=/i, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\b(?:ghp|gho|ghs)_[A-Za-z0-9]{30,}/, /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, /(password|passwd|pwd|token|secret|api[_-]?key)\s*[:=]\s*\S{8,}/i];
const TIPOS = ["commit", "comentario", "doc", "plan", "codigo"];

/** Errores de un paso (lista vacía = cumple). */
export function erroresPaso(p) {
  const e = [];
  if (!p.titulo || p.titulo.length > 80) e.push(`título vacío o de más de 80 caracteres`);
  for (const [c, a, b] of [["explicacion", 3, 6], ["antes", 1, 2], ["encaja", 1, 2]]) {
    if (!p[c] || typeof p[c] !== "string") { e.push(`falta ${c}`); continue; }
    const f = frases(p[c]); if (f < a || f > b) e.push(`${c} tiene ${f} frases (${a}–${b})`);
  }
  for (const c of ["titulo", "explicacion", "antes", "encaja"]) {
    const t = String(p[c] ?? "");
    if (EMAIL.test(t)) e.push(`${c} contiene un correo`);
    if (SECRETO.some((r) => r.test(t))) e.push(`${c} parece contener un secreto`);
    const w = enmascarar(t).toLowerCase().match(/[a-záéíóúñ]+/g) || [];
    if (w.length >= 5 && !w.some((x) => ES.has(x))) e.push(`${c} no parece estar en español`);
    // lo citado entre comillas invertidas es código o YAML literal (`tag: null` es legítimo)
    if (/\[\[|\]\]|\bundefined\b|\bnull\b/.test(enmascarar(t))) e.push(`${c} tiene un marcador sin resolver`);
  }
  if (!Array.isArray(p.fuentes) || !p.fuentes.length) e.push("sin fuentes");
  for (const f of p.fuentes ?? []) {
    if (!TIPOS.includes(f?.tipo)) e.push(`tipo de fuente inválido ${f?.tipo}`);
    if (f?.tipo === "commit" && !/^[0-9a-f]{7,12}$/.test(String(f.ref))) e.push(`ref de commit inválida ${f.ref}`);
  }
  if (!["alta", "media", "baja"].includes(p.confianza)) e.push("confianza inválida");
  return e;
}

// ---------- estructura: número, orden y capítulo de cada bloque ----------
function ordenarPorArchivo(a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : (a.plan?.[0] ?? a.pos ?? 0) - (b.plan?.[0] ?? b.pos ?? 0); }

/** Conserva lo del recorrido previo y ubica lo nuevo junto a su vecino del mismo archivo. Devuelve { capitulos, pasos, nuevos }. */
export function estructura(hs, previo) {
  const prev = new Map((previo?.pasos ?? []).map((p) => [llave({ key: p.archivo, plan: p.plan, hoy: p.hoy }), p]));
  const capitulos = (previo?.capitulos ?? []).map((c) => ({ ...c }));
  const porCap = new Map(capitulos.map((c) => [c.id, []]));
  const nuevos = [];
  for (const h of [...hs].sort((a, b) => (prev.get(llave(a))?.orden ?? 1e9) - (prev.get(llave(b))?.orden ?? 1e9) || ordenarPorArchivo(a, b))) {
    const p = prev.get(llave(h));
    if (p && porCap.has(p.capitulo)) porCap.get(p.capitulo).push({ h, previo: p, pieza: p.pieza ?? null });
    else nuevos.push(h);
  }
  const sinUbicar = [];
  for (const h of nuevos) {   // junto al último bloque anterior del mismo archivo
    let dest = null, pos = -1;
    for (const [cap, lista] of porCap) lista.forEach((x, i) => { if (x.h.key === h.key && (x.h.plan?.[0] ?? 0) <= (h.plan?.[0] ?? h.pos ?? 0)) { dest = cap; pos = i; } });
    if (!dest) {   // sin vecino en su archivo: después del último bloque de la misma carpeta
      const carpeta = (k) => k.slice(0, k.lastIndexOf("/") + 1);
      for (const [cap, lista] of porCap) lista.forEach((x, i) => { if (carpeta(x.h.key) === carpeta(h.key)) { dest = cap; pos = i; } });
    }
    if (dest) porCap.get(dest).splice(pos + 1, 0, { h, previo: null, pieza: null });
    else sinUbicar.push(h);
  }
  if (sinUbicar.length && capitulos.length) porCap.get(capitulos[capitulos.length - 1].id).push(...sinUbicar.map((h) => ({ h, previo: null, pieza: null })));
  const pasos = []; let orden = 0;
  for (const c of capitulos) (porCap.get(c.id) ?? []).forEach((x, i) => pasos.push({ ...x, n: `${c.id.replace(/^\D+/, "")}.${i + 1}`, orden: ++orden, capitulo: c.id }));
  return { capitulos, pasos: pasos.filter((p) => porCap.get(p.capitulo)?.length), nuevos: nuevos.length, sinUbicar: capitulos.length ? sinUbicar.length : nuevos.length };
}

// ---------- fuentes de cada bloque ----------
function numerado(L, a, b, marca) { let s = ""; for (let i = a; i <= b; i++) s += `${String(i).padStart(4)}${marca(i)}${L[i - 1] ?? ""}\n`; return s; }
const IDENT = /\b(?:def|class|function|const|let|var)\s+([A-Za-z_]\w{3,})|^\s*([A-Za-z_][\w-]{3,}):/gm;

/** Índice global, referencias cruzadas por identificador y el texto de fuentes de un paso. */
export function fuentesPaso(dir, paso, ctx) {
  const { h } = paso, o = ctx.codigo(h.id), P = o.plan.texto.split("\n"), H = o.hoy?.texto != null ? o.hoy.texto.split("\n") : null;
  let s = `## Bloque ${paso.n}\n\n- archivo: \`${h.key}\`\n- plan (líneas nuevas): ${JSON.stringify(h.plan)} · hoy (líneas reemplazadas): ${JSON.stringify(h.hoy)}\n`;
  if (h.plan) {
    const [a, b] = h.plan, lo = Math.max(1, a - CTX), hi = Math.min(P.length, b + CTX);
    s += `\n### Código con el plan (líneas ${lo}–${hi}; el bloque es ${a}–${b})\n\n\`\`\`\n${numerado(P, lo, hi, (i) => (i >= a && i <= b ? " + " : "   "))}\`\`\`\n`;
  }
  if (h.hoy && H) s += `\n### Código de hoy reemplazado (líneas ${h.hoy[0]}–${h.hoy[1]})\n\n\`\`\`\n${numerado(H, h.hoy[0], h.hoy[1], () => " - ")}\`\`\`\n`;
  // commits: blame de las líneas del bloque; si no hay, los del archivo
  const a = h.plan?.[0] ?? h.pos ?? 1, b = h.plan?.[1] ?? a, shas = new Set();
  (o.blame ?? []).forEach(([x, y, sh]) => { if (y >= a && x <= b) shas.add(sh); });
  if (!shas.size) (o.commits ?? []).forEach((sh) => shas.add(sh));
  s += "\n### Commits que tocaron el bloque\n";
  for (const sh of shas) {
    const c = ctx.commits[sh]; if (!c) continue;
    s += `\n- **${sh.slice(0, 7)}** (${c.d}): ${c.s}\n`;
    if (c.b) s += `  cuerpo: ${c.b.replace(/\n+/g, " ").slice(0, 1500)}\n`;
    for (const d of c.docs ?? []) s += `  doc del mismo commit \`${d.f}\`: ${d.l.join(" ").slice(0, 1200)}\n`;
  }
  // referencias cruzadas: identificadores que define el bloque y otros bloques que los nombran
  if (h.plan) {
    const txt = P.slice(h.plan[0] - 1, h.plan[1]).join("\n"), ids = new Set();
    for (const m of txt.matchAll(IDENT)) ids.add(m[1] || m[2]);
    const refs = [];
    for (const id of [...ids].slice(0, 12)) {
      const usa = ctx.pasos.filter((q) => q !== paso && q.h.plan && ctx.textoBloque(q).includes(id)).map((q) => q.n).slice(0, 8);
      if (usa.length) refs.push(`\`${id}\` aparece en ${usa.join(", ")}`);
    }
    if (refs.length) s += `\n### Referencias cruzadas (identificadores que define este bloque)\n\n${refs.map((r) => `- ${r}`).join("\n")}\n`;
  }
  return s;
}

// ---------- prompts ----------
const SYSTEM = `Eres el redactor de las tarjetas «por qué» de una pizarra de arquitectura. Cada tarjeta explica un bloque (hunk) del diff entre «Hoy» y «Con el plan» a alguien que sabe programar pero no conoce este código ni el negocio.
Reglas:
- Solo hechos de las fuentes (código del bloque, código reemplazado, commits y sus docs, referencias cruzadas). Lo que infieres del código baja la confianza a «media»; una interpretación, a «baja».
- Verifica el comportamiento en el código, no solo en los docs: no generalices una regla de un documento donde el código hace otra cosa, y no confundas bloques vecinos (un comentario de cabecera no es un import).
- Español claro: traduce las ideas; los identificadores van entre comillas invertidas.
- explicacion: 3 a 6 frases (qué hace el bloque, por qué hacía falta, qué problema evita). antes: 1 o 2 frases (cómo era, o que no existía). encaja: 1 o 2 frases (en qué pasos se apoya y qué habilita, con sus números). Cada frase termina en punto.
- titulo de hasta 80 caracteres. No escribas las palabras null ni undefined en los textos.
- depende_de: solo números anteriores; habilita: solo posteriores (según el índice). Salen de imports, llamadas y nombres de claves reales.
- fuentes[].tipo ∈ commit, comentario, doc, plan, codigo. Para commit, ref es el sha corto en hexadecimal.
- Nada de relleno: cada frase enseña algo concreto.
Responde SOLO con JSON: {"pasos":[{"n","titulo","explicacion","antes","encaja","depende_de":[],"habilita":[],"fuentes":[{"tipo","ref"}],"confianza"}],"dudas":["lo que no pudiste explicar con seguridad"]}`;

const SYSTEM_ORDEN = `Ordenas los bloques de un diff para recorrerlos en orden lógico. Primero por fase del plan; dentro de la fase, lo que define antes de lo que usa (claves de configuración, cargador, módulo, notebook o script, definición de job, pruebas y documentación al final). En empate, por fecha del commit.
Responde SOLO con JSON: {"capitulos":[{"id":"F1","titulo":"≤ 40 caracteres","resumen":"2 a 4 frases en español: qué problema resuelve esta fase y cómo se arma","bloques":[índices en orden]}]}. Cada índice aparece exactamente una vez. Usa como capítulos las fases del plan que tengan bloques.`;

function json(text) { const t = String(text ?? ""), i = t.indexOf("{"), j = t.lastIndexOf("}"); if (i < 0 || j <= i) throw new Error("la respuesta no trae JSON"); return JSON.parse(t.slice(i, j + 1)); }

// ---------- generación ----------
/**
 * Genera el recorrido y lo escribe en <dir>/recorrido.js (el anterior queda en recorrido_anterior.js).
 * opts: { repoDir, datos, modo: "todo"|"nuevos", progreso(texto) }. Devuelve { ok, pasos, costo, avisos[] }.
 */
export async function generar(dir, { repoDir, datos = null, modo = "todo", progreso = () => {} } = {}) {
  const avisos = []; let costo = 0;
  progreso("calculando bloques");
  const hs = await bloques(dir, repoDir);
  if (!hs.length) return { ok: false, reason: "sin bloques: el plan no cambia ningún archivo de la copia" };
  const commits = cargarJs(path.join(dir, "codigo", "commits.js"), "__commits") ?? {};
  const cache = new Map(), codigo = (id) => { if (!cache.has(id)) cache.set(id, cargarCodigo(dir, id)); return cache.get(id); };
  const previo = leerRecorrido(dir);
  let E = estructura(hs, previo);

  if (!previo?.capitulos?.length) {   // primera vez: el modelo ordena en capítulos
    progreso("ordenando los bloques en capítulos");
    const fases = (datos?.contenido?.plan?.pasos ?? []).map((p, i) => `F${i + 1}: ${p.texto ?? p.titulo ?? ""} (${p.estado ?? ""})`).join("\n");
    const lista = hs.map((h, i) => { const o = codigo(h.id), sh = (o.blame ?? []).find(([x, y]) => h.plan && y >= h.plan[0] && x <= h.plan[1])?.[2] ?? (o.commits ?? [])[0]; const c = commits[sh];
      return `${i}. ${h.key} plan=${JSON.stringify(h.plan)} hoy=${JSON.stringify(h.hoy)}${c ? ` · ${c.d} ${c.s.slice(0, 120)}` : ""}`; }).join("\n");
    const r = await runClaude(`Fases del plan:\n${fases || "(sin fases: agrupa por tema)"}\n\nBloques:\n${lista}`, SYSTEM_ORDEN, TIMEOUT, { modelo: MODELO, esfuerzo: ESFUERZO });
    if (!r.ok) return { ok: false, reason: `ordenar: ${r.error}` };
    costo += r.cost ?? 0;
    const o = json(r.text), vistos = new Set();
    const capitulos = (o.capitulos ?? []).map((c, k) => ({ id: /^F\d+$/.test(c.id) ? c.id : `F${k + 1}`, titulo: String(c.titulo ?? "").slice(0, 60), resumen: String(c.resumen ?? ""), bloques: (c.bloques ?? []).filter((i) => hs[i] && !vistos.has(i) && vistos.add(i)) }));
    hs.forEach((_, i) => { if (!vistos.has(i)) { capitulos[capitulos.length - 1]?.bloques.push(i); avisos.push(`bloque ${hs[i].key} sin capítulo: va al último`); } });
    const fake = { capitulos: capitulos.map(({ bloques, ...c }) => c), pasos: [] }; let orden = 0;
    capitulos.forEach((c) => c.bloques.forEach((i) => fake.pasos.push({ archivo: hs[i].key, plan: hs[i].plan, hoy: hs[i].hoy, capitulo: c.id, orden: ++orden, pieza: null })));
    E = estructura(hs, fake);
  } else if (E.sinUbicar) avisos.push(`${E.sinUbicar} bloque(s) nuevos sin vecino en su archivo: ubicados al final del último capítulo`);

  const pasos = E.pasos;
  const textoBloque = (q) => { const o = codigo(q.h.id); return o.plan.texto.split("\n").slice(q.h.plan[0] - 1, q.h.plan[1]).join("\n"); };
  const ctx = { codigo, commits, pasos, textoBloque };
  const aRedactar = modo === "nuevos" ? pasos.filter((p) => !p.previo) : pasos;
  const indice = pasos.map((p) => `| ${p.n} | ${p.h.key} | ${JSON.stringify(p.h.plan)} | ${JSON.stringify(p.h.hoy)} |`).join("\n");
  const capTxt = E.capitulos.map((c) => `${c.id} = ${c.titulo}`).join(" · ");
  const tramos = [];
  for (const c of E.capitulos) { const l = aRedactar.filter((p) => p.capitulo === c.id); for (let i = 0; i < l.length; i += POR_TRAMO) tramos.push(l.slice(i, i + POR_TRAMO)); }

  const textos = new Map(), dudas = [];
  let hechos = 0;
  const redactar = async (tramo, extra = "") => {
    const prompt = `# Índice de todos los bloques (para depende_de / habilita)\n\n| n | archivo | plan | hoy |\n|---|---|---|---|\n${indice}\n\nCapítulos: ${capTxt}\n\n# Bloques que debes explicar: ${tramo.map((p) => p.n).join(", ")}\n${extra}\n${tramo.map((p) => fuentesPaso(dir, p, ctx)).join("\n---\n\n")}`;
    const r = await runClaude(prompt, SYSTEM, TIMEOUT, { modelo: MODELO, esfuerzo: ESFUERZO });
    if (!r.ok) throw new Error(r.error);
    costo += r.cost ?? 0;
    const o = json(r.text);
    for (const d of o.dudas ?? []) if (typeof d === "string" && d.trim()) dudas.push(d.trim());
    return (Array.isArray(o) ? o : o.pasos ?? []).filter((q) => tramo.some((p) => p.n === String(q.n)));
  };
  const cola = [...tramos];
  await Promise.all(Array.from({ length: Math.min(PARALELO, cola.length) }, async () => {
    while (cola.length) {
      const tramo = cola.shift();
      try {
        let res = await redactar(tramo);
        const malos = tramo.filter((p) => { const q = res.find((x) => String(x.n) === p.n); return !q || erroresPaso(normalizarFuentes(q)).length; });
        if (malos.length) {   // un reintento solo con los que no cumplen, diciendo qué falló
          const motivo = malos.map((p) => { const q = res.find((x) => String(x.n) === p.n); return `- ${p.n}: ${q ? erroresPaso(normalizarFuentes(q)).join("; ") : "faltó en la respuesta"}`; }).join("\n");
          try { const r2 = await redactar(malos, `\nEn el intento anterior estos pasos no cumplieron las reglas; corrígelos:\n${motivo}\n`); res = [...res.filter((q) => !malos.some((p) => p.n === String(q.n))), ...r2]; }
          catch (e) { avisos.push(`reintento de ${malos.map((p) => p.n).join(", ")}: ${e.message}`); }
        }
        for (const q of res) textos.set(String(q.n), normalizarFuentes(q));
      } catch (e) { avisos.push(`tramo ${tramo[0].n}–${tramo[tramo.length - 1].n}: ${e.message}`); }
      hechos += tramo.length;
      progreso(`redactando ${hechos}/${aRedactar.length} tarjetas`);
    }
  }));

  // ensamblar: texto nuevo si cumple; si no, el anterior; si no hay, el nuevo con aviso
  const orden = Object.fromEntries(pasos.map((p) => [p.n, p.orden])), dep = Object.fromEntries(pasos.map((p) => [p.n, new Set()]));
  // lo que se conserva del recorrido anterior cita números viejos: si un bloque nuevo corrió la numeración, se traducen
  const pedido = new Set(aRedactar.map((p) => p.n));
  const remap = new Map(pasos.filter((p) => p.previo && p.previo.n !== p.n).map((p) => [p.previo.n, p.n]));
  const re = (t) => (t == null ? t : remap.size ? String(t).replace(/\b\d+\.\d+\b/g, (x) => remap.get(x) ?? x) : t);
  // solo cuenta como «anterior» un paso con texto (el orden por capítulos de la primera vez deja pasos sin texto)
  const conservado = (a) => a?.titulo && { ...a, titulo: re(a.titulo), explicacion: re(a.explicacion), antes: re(a.antes), encaja: re(a.encaja), depende_de: (a.depende_de ?? []).map((d) => remap.get(d) ?? d) };
  const salida = pasos.map((p) => {
    const q = textos.get(p.n), ant = conservado(p.previo), okNuevo = q && !erroresPaso(q).length;
    const base = okNuevo ? q : ant ?? q;
    if (!okNuevo && pedido.has(p.n)) avisos.push(`${p.n}: ${q ? `no cumple (${erroresPaso(q).join("; ")})` : "sin texto nuevo"}${ant ? ", queda el anterior" : ""}`);
    if (okNuevo) {
      for (const d of q.depende_de ?? []) if (orden[d] && orden[d] < p.orden) dep[p.n].add(String(d));
      for (const h of q.habilita ?? []) if (orden[h] && orden[h] > p.orden) dep[h].add(p.n);
    } else for (const d of ant?.depende_de ?? []) if (orden[d] && orden[d] < p.orden) dep[p.n].add(d);
    return { n: p.n, orden: p.orden, capitulo: p.capitulo, archivo: p.h.key, plan: p.h.plan, hoy: p.h.hoy, pieza: p.pieza ?? null,
      titulo: base?.titulo ?? `Bloque ${p.n}`, explicacion: base?.explicacion ?? "", antes: base?.antes ?? "", encaja: base?.encaja ?? "",
      depende_de: [], habilita: [], fuentes: base?.fuentes ?? [], confianza: base?.confianza ?? "baja" };
  });
  const porN = Object.fromEntries(salida.map((p) => [p.n, p])), ordN = (a, b) => orden[a] - orden[b];
  salida.forEach((p) => { p.depende_de = [...dep[p.n]].sort(ordN); });
  salida.forEach((p) => p.depende_de.forEach((d) => porN[d].habilita.push(p.n)));
  salida.forEach((p) => p.habilita.sort(ordN));

  const R = {
    generado: new Date().toISOString(),
    modelo: `explicación generada por ${MODELO}${ESFUERZO ? ` (esfuerzo ${ESFUERZO})` : ""} a partir de las fuentes citadas`,
    capitulos: E.capitulos.map(({ id, titulo, resumen }) => ({ id, titulo, resumen })),
    pasos: salida,
    dudas: [...new Set([...(modo === "nuevos" ? (previo?.dudas ?? []).map(re) : []), ...dudas])].slice(0, 40),
  };
  const f = path.join(dir, "recorrido.js"), tmp = `${f}.tmp`;
  if (fs.existsSync(f)) fs.copyFileSync(f, path.join(dir, "recorrido_anterior.js"));
  fs.writeFileSync(tmp, `window.__recorrido = ${JSON.stringify(R, null, 1)};\n`, "utf8");
  fs.renameSync(tmp, f);
  return { ok: true, pasos: salida.length, redactados: textos.size, costo, avisos };
}

function normalizarFuentes(q) {
  return { ...q, n: String(q.n), depende_de: (q.depende_de ?? []).map(String), habilita: (q.habilita ?? []).map(String),
    fuentes: (q.fuentes ?? []).map((f) => (Array.isArray(f) ? { tipo: f[0], ref: f[1] } : f)).map((f) => (f?.tipo === "commit" ? { tipo: "commit", ref: (String(f.ref).match(/[0-9a-f]{7,12}/) ?? [f.ref])[0] } : { tipo: f?.tipo, ref: String(f?.ref ?? "") })) };
}
