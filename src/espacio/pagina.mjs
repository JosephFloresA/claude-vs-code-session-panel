/**
 * Pagina del espacio de trabajo: arma un documento HTML autocontenido a partir del contenido normalizado
 * (contenido.mjs) y, si existe, del codigo explicado (codigo.mjs).
 *
 * Cada seccion se muestra solo si tiene datos (un chat sin arquitectura ni codigo queda corto). Los diagramas no traen
 * coordenadas: layoutPlano() las calcula (columnas = grupos, filas por orden, flechas ortogonales). Todo texto de Haiku
 * y de git se escapa con esc(); el JS del cliente (pagina.cliente.js) no usa innerHTML con datos: los paneles de detalle
 * van ya escapados en el HTML, ocultos, y el JS los clona.
 *
 * CSS (pagina.css) y JS (pagina.cliente.js) se leen una vez y van en linea; sin librerias.
 */
import fs from "node:fs";

const CSS = fs.readFileSync(new URL("./pagina.css", import.meta.url), "utf8");
const JS = fs.readFileSync(new URL("./pagina.cliente.js", import.meta.url), "utf8");

// ---------- utilidades ----------
export const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rec = (t, n) => { const x = String(t ?? ""); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const fechaTxt = (t) => { const d = new Date(t); return isNaN(d) ? "" : d.toLocaleString("es-CL", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }); };
const code = (t) => `<code>${esc(t)}</code>`;
const slug = (t) => String(t ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 20);
const primeraFrase = (t) => { const m = String(t ?? "").match(/^.*?[.!?](?=\s|$)/); return m ? m[0] : String(t ?? ""); };

/** Markdown minimo del plan aprobado: titulos, listas, codigo, parrafos, **negrita** y `codigo`. */
export function mdHtml(md) {
  const inl = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
  const out = [];
  let lista = null, code = null, parr = [];
  const cerrarP = () => { if (parr.length) { out.push(`<p>${inl(parr.join(" "))}</p>`); parr = []; } };
  const cerrarL = () => { if (lista) { out.push(`</${lista}>`); lista = null; } };
  for (const line of String(md ?? "").split("\n")) {
    if (code !== null) {
      if (/^\s*```/.test(line)) { out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`); code = null; } else code.push(line);
      continue;
    }
    if (/^\s*```/.test(line)) { cerrarP(); cerrarL(); code = []; continue; }
    const h = line.match(/^(#{1,6})\s+(.*)/);
    const li = line.match(/^\s*(?:[-*]|(\d+)\.)\s+(.*)/);
    if (h) { cerrarP(); cerrarL(); out.push(`<h${Math.min(4, h[1].length + 2)}>${inl(h[2])}</h${Math.min(4, h[1].length + 2)}>`); }
    else if (li) { cerrarP(); const tipo = li[1] ? "ol" : "ul"; if (lista !== tipo) { cerrarL(); out.push(`<${tipo}>`); lista = tipo; } out.push(`<li>${inl(li[2])}</li>`); }
    else if (!line.trim()) { cerrarP(); cerrarL(); }
    else { cerrarL(); parr.push(line.trim()); }
  }
  if (code !== null) out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
  cerrarP(); cerrarL();
  return out.join("\n");
}

/**
 * Columnas por nivel y filas por orden de aparicion (para nodos sin grupo). Se quitan las flechas que cierran un ciclo
 * (DFS desde los nodos sin entrada) y el nivel es el camino mas largo desde una fuente; los niveles se compactan.
 */
export function disponer(nodos, flujos) {
  const MAX_COLS = 5;
  const salen = new Map(nodos.map((n) => [n.id, []]));
  for (const f of flujos) salen.get(f.de)?.push(f.a);
  const estado = new Map(), adelante = [];
  const visitar = (id) => {
    estado.set(id, 1);
    for (const a of salen.get(id) ?? []) {
      if (estado.get(a) === 1) continue;
      adelante.push([id, a]);
      if (!estado.has(a)) visitar(a);
    }
    estado.set(id, 2);
  };
  const conEntrada = new Set(flujos.map((f) => f.a));
  for (const n of nodos) if (!conEntrada.has(n.id) && !estado.has(n.id)) visitar(n.id);
  for (const n of nodos) if (!estado.has(n.id)) visitar(n.id);
  const nivel = new Map(nodos.map((n) => [n.id, 0]));
  for (let i = 0; i < nodos.length; i++) {
    let cambio = false;
    for (const [de, a] of adelante) if (nivel.get(de) + 1 > nivel.get(a)) { nivel.set(a, nivel.get(de) + 1); cambio = true; }
    if (!cambio) break;
  }
  const usados = [...new Set(nivel.values())].sort((x, y) => x - y);
  const filas = new Map();
  return nodos.map((n) => {
    const col = Math.min(usados.indexOf(nivel.get(n.id)), MAX_COLS - 1) + 1;
    const fila = (filas.get(col) ?? 0) + 1;
    filas.set(col, fila);
    return { ...n, col, fila };
  });
}

// ---------- layout automatico de planos ----------
const PX_NM = 7.2, PX_MONO = 6.3;          // ancho aproximado por caracter: 13 px sans 600 y 10,5 px mono
export const anchoTexto = (t, mono = false) => String(t ?? "").length * (mono ? PX_MONO : PX_NM);

/**
 * Posiciones de un plano: columnas = grupos (en su orden; los nodos sin grupo van a una columna «otros», o por niveles
 * si no hay grupos), filas por orden, flechas ortogonales con codo entre columnas y etiquetas sin montarse.
 * medir(n) da el ancho que necesita el texto de cada nodo.
 * Devuelve { W, H, cols, pos: Map(id -> {x,y,w,h,col,fila}), flujos: [{i, de, a, puntos, label}], conGrupos }.
 */
export function layoutPlano({ grupos = [], nodos = [], flujos = [] }, { alto = 60, medir = (n) => Math.max(anchoTexto(n.nombre) + 50, anchoTexto(n.detalle, true) + 30) } = {}) {
  const PAD = 16, TOP = 42, FILA_GAP = 28, MIN_W = 150, MAX_W = 320;
  const gids = new Set(grupos.map((g) => g.id));
  let cols = grupos.map((g) => ({ id: g.id, nombre: g.nombre, ns: nodos.filter((n) => n.grupo === g.id) })).filter((c) => c.ns.length);
  const sueltos = nodos.filter((n) => !gids.has(n.grupo));
  let conGrupos = true;
  if (sueltos.length) {
    if (!cols.length) {
      conGrupos = false;
      const por = new Map();
      for (const n of disponer(sueltos, flujos.filter((f) => sueltos.some((x) => x.id === f.de) && sueltos.some((x) => x.id === f.a)))) {
        if (!por.has(n.col)) por.set(n.col, []);
        por.get(n.col).push(n);
      }
      cols = [...por.keys()].sort((a, b) => a - b).map((k) => ({ id: `c${k}`, nombre: "", ns: por.get(k) }));
    } else cols.push({ id: "otros", nombre: "otros", ns: sueltos });
  }
  if (!cols.length) return { W: 0, H: 0, cols: [], pos: new Map(), flujos: [], conGrupos };
  cols.forEach((c) => { c.w = Math.min(MAX_W, Math.max(MIN_W, ...c.ns.map(medir))); });
  const info = new Map();
  cols.forEach((c, ci) => c.ns.forEach((n, ri) => info.set(n.id, { col: ci, fila: ri, w: c.w, h: alto })));

  // clasificar flujos y contar solicitudes de carril vertical por hueco entre columnas
  const fl = flujos.filter((f) => info.has(f.de) && info.has(f.a)).map((f, i) => ({ ...f, i }));
  const nGaps = Math.max(0, cols.length - 1);
  const slotsPorGap = Array.from({ length: nGaps }, () => 0);
  const etqPorGap = Array.from({ length: nGaps }, () => 0);
  let lanes = 0;
  for (const f of fl) {
    const A = info.get(f.de), B = info.get(f.a), dc = B.col - A.col;
    f.dc = dc;
    f.lw = f.verbo ? anchoTexto(f.verbo, true) + 4 : 0;
    if (dc === 0) f.tipo = Math.abs(B.fila - A.fila) === 1 ? "vert" : "lado";
    else if (Math.abs(dc) === 1) { f.tipo = "adj"; const g = Math.min(A.col, B.col); slotsPorGap[g]++; etqPorGap[g] = Math.max(etqPorGap[g], f.lw); }
    else {
      f.tipo = "lejos"; f.lane = lanes++;
      f.g1 = dc > 0 ? A.col : A.col - 1; f.g2 = dc > 0 ? B.col - 1 : B.col;
      slotsPorGap[f.g1]++; slotsPorGap[f.g2]++;
    }
  }
  const gw = slotsPorGap.map((n, g) => Math.max(56, 11 * (n + 1) + 12 + (etqPorGap[g] ? etqPorGap[g] + 16 : 0)));
  let x = 6;
  cols.forEach((c, ci) => { c.x = x; x += c.w + 2 * PAD + (ci < nGaps ? gw[ci] : 0); });
  const W = x + 6;
  const maxFilas = Math.max(...cols.map((c) => c.ns.length));
  const hGrupo = TOP + maxFilas * (alto + FILA_GAP) - FILA_GAP + PAD;
  const pos = new Map();
  for (const [id, p] of info) {
    const c = cols[p.col];
    pos.set(id, { x: c.x + PAD, y: 8 + TOP + p.fila * (alto + FILA_GAP), w: c.w, h: alto, col: p.col, fila: p.fila });
  }
  const gapIzq = (g) => cols[g].x + cols[g].w + 2 * PAD, gapDer = (g) => cols[g + 1].x;
  const slotUsado = slotsPorGap.map(() => 0);
  // los carriles verticales usan la parte izquierda del hueco; la derecha queda para las etiquetas, junto al destino
  const slotX = (g) => { const k = ++slotUsado[g]; const fin = gapDer(g) - (etqPorGap[g] ? etqPorGap[g] + 16 : 0); return gapIzq(g) + (fin - gapIzq(g)) * k / (slotsPorGap[g] + 1); };

  // puertos: cada extremo reparte su lado entre las flechas que lo usan, ordenadas por la altura del otro extremo
  const lado = (f, A, B) => {
    if (f.dc === 0) return f.tipo === "vert" ? (A.fila < B.fila ? ["B", "T"] : ["T", "B"]) : ["R", "R"];
    return f.dc > 0 ? ["R", "L"] : ["L", "R"];
  };
  const puertos = new Map();
  for (const f of fl) {
    const A = pos.get(f.de), B = pos.get(f.a), [sa, sb] = lado(f, A, B);
    f.sa = sa; f.sb = sb;
    for (const [id, s, otro] of [[f.de, sa, B], [f.a, sb, A]]) {
      const k = `${id}|${s}`;
      if (!puertos.has(k)) puertos.set(k, []);
      puertos.get(k).push({ f, fin: id === f.a && k.endsWith(sb) && id !== f.de ? "b" : id === f.de ? "a" : "b", ord: otro.y + otro.col * 0.01 });
    }
  }
  for (const [k, lst] of puertos) {
    const [id, s] = k.split("|"), P = pos.get(id);
    lst.sort((p, q) => p.ord - q.ord);
    lst.forEach((p, i) => {
      const t = (i + 1) / (lst.length + 1);
      const pt = s === "L" || s === "R" ? { x: s === "R" ? P.x + P.w : P.x, y: P.y + P.h * t } : { x: P.x + P.w * t, y: s === "B" ? P.y + P.h : P.y };
      p.f[p.fin === "a" ? "pa" : "pb"] = pt;
    });
  }
  const yBase = 8 + hGrupo;
  const colis = [];
  const libre = (r) => !colis.some((q) => r.x < q.x + q.w && q.x < r.x + r.w && r.y < q.y + q.h && q.y < r.y + r.h);
  const poner = (cx, cy, w, ancla, f) => {
    for (const dy of [0, -13, 13, -26, 26, -39, 39]) {
      const r = { x: ancla === "middle" ? cx - w / 2 : ancla === "end" ? cx - w : cx, y: cy + dy - 10, w, h: 12 };
      if (libre(r)) { colis.push(r); return { x: cx, y: cy + dy, ancla }; }
    }
    colis.push({ x: cx - w / 2, y: cy - 10, w, h: 12 });
    return { x: cx, y: cy, ancla };
  };
  const laneBase = yBase + 16;
  const lado_k = new Map();
  const salida = [];
  for (const f of fl) {
    const a = f.pa, b = f.pb;
    let pts, label = null;
    if (f.tipo === "vert") {
      pts = [[a.x, a.y], [a.x, b.y]].concat(a.x === b.x ? [] : [[b.x, b.y]]);
      if (a.x !== b.x) pts = [[a.x, a.y], [a.x, (a.y + b.y) / 2], [b.x, (a.y + b.y) / 2], [b.x, b.y]];
      if (f.verbo) label = poner(a.x + 6, (a.y + b.y) / 2 + 3, f.lw, "start");
    } else if (f.tipo === "lado") {
      const k = (lado_k.get(f.de) ?? 0); lado_k.set(f.de, k + 1);
      const lx = Math.max(a.x, b.x) + 5 + (k % 3) * 5;
      pts = [[a.x, a.y], [lx, a.y], [lx, b.y], [b.x, b.y]];
      if (f.verbo) label = poner(lx + 4, (a.y + b.y) / 2 + 3, f.lw, "start");
    } else if (f.tipo === "adj") {
      const g = Math.min(pos.get(f.de).col, pos.get(f.a).col), sx = slotX(g);
      pts = Math.abs(a.y - b.y) < 0.5 ? [[a.x, a.y], [b.x, b.y]] : [[a.x, a.y], [sx, a.y], [sx, b.y], [b.x, b.y]];
      if (f.verbo) {
        // sobre el ultimo tramo horizontal, pegada al destino: no cruza los carriles verticales del hueco
        label = f.dc > 0 ? poner(b.x - 6, b.y - 4, f.lw, "end") : poner(b.x + 6, b.y - 4, f.lw, "start");
      }
    } else {
      const s1 = slotX(f.g1), s2 = slotX(f.g2), ly = laneBase + f.lane * 16;
      pts = [[a.x, a.y], [s1, a.y], [s1, ly], [s2, ly], [s2, b.y], [b.x, b.y]];
      if (f.verbo) label = poner((s1 + s2) / 2, ly - 4, f.lw, "middle");
    }
    salida.push({ i: f.i, de: f.de, a: f.a, verbo: f.verbo, estado: f.estado, puntos: pts, label });
  }
  const H = laneBase + lanes * 16 + 8;
  return { W, H: Math.max(H, yBase + 12), yBase, hGrupo, cols, pos, flujos: salida, conGrupos };
}

const camino = (pts) => pts.map((p, i) => `${i ? "L" : "M"}${Math.round(p[0] * 10) / 10},${Math.round(p[1] * 10) / 10}`).join(" ");

// ---------- mini diagramas y graficos ----------
/** Cadena vertical de 3 a 5 pasos. `resaltar(i)` devuelve la clase del paso (acc, ok, ghost…). */
export function miniCadena(pasos, { resaltar = () => "", etiqueta = "Flujo" } = {}) {
  const ps = (pasos ?? []).filter(Boolean);
  if (!ps.length) return "";
  const BW = 296, BH = 34, GAP = 22, X = 12, Y0 = 8;
  const H = Y0 * 2 + ps.length * BH + (ps.length - 1) * GAP;
  const cajas = ps.map((p, i) => {
    const y = Y0 + i * (BH + GAP);
    const tw = anchoTexto(p);
    return `<g class="n ${esc(resaltar(i, p))}"><rect x="${X}" y="${y}" width="${BW}" height="${BH}" rx="8"/><text class="nm" x="${X + 14}" y="${y + 22}"${tw > BW - 28 ? ` textLength="${BW - 28}" lengthAdjust="spacingAndGlyphs"` : ""}>${esc(p)}</text></g>`;
  });
  const flechas = ps.slice(1).map((_, i) => { const y = Y0 + (i + 1) * (BH + GAP) - GAP; return `<path class="e${/acc/.test(resaltar(i + 1, ps[i + 1])) ? " acc" : ""}" d="M${X + BW / 2},${y} L${X + BW / 2},${y + GAP - 1}"/>`; });
  return `<svg class="dg" viewBox="0 0 320 ${H}" role="img" aria-label="${esc(`${etiqueta}: ${ps.join(" → ")}`)}">${flechas.join("")}${cajas.join("")}</svg>`;
}

/** Una barra por valor, con la escala propia de la serie. */
export function barrasSerie(serie) {
  const max = Math.max(...serie.barras.map((b) => Math.abs(b.valor)), 0) || 1;
  const min = Math.min(...serie.barras.map((b) => b.valor));
  const fmt = (v) => new Intl.NumberFormat("es-CL", { maximumFractionDigits: 2 }).format(v);
  return serie.barras.map((b) => {
    const pct = Math.max(2, Math.min(100, Math.abs(b.valor) / max * 100));
    const cls = serie.barras.length > 1 && b.valor === min ? "o" : b.valor === max && serie.barras.length > 1 ? "m" : "a";
    return `<div class="barra"><span>${esc(b.etiqueta)}</span><div class="pista"><div class="rel ${cls}" style="width:${pct.toFixed(1)}%">${esc(fmt(b.valor))}${serie.unidad ? ` ${esc(serie.unidad)}` : ""}${b.nota ? ` · ${esc(b.nota)}` : ""}</div></div></div>`;
  }).join("");
}

const IMP = ["alto", "medio", "bajo"], PROB = ["baja", "media", "alta"];
/** Cuadricula 3x3 (fila = impacto de alto a bajo, columna = probabilidad de baja a alta). */
export function mapaRiesgos(riesgos) {
  const celdas = [];
  for (const imp of IMP) for (const prob of PROB) {
    const ii = IMP.length - 1 - IMP.indexOf(imp), n = ii + PROB.indexOf(prob) + 1;
    const dentro = riesgos.map((r, i) => ({ r, i })).filter(({ r }) => (r.impacto === (imp === "alto" ? "alto" : imp === "medio" ? "medio" : "bajo")) && r.prob === prob);
    celdas.push(`<div class="celda" data-n="${Math.min(5, Math.max(1, n))}">${dentro.map(({ r, i }) => `<button type="button" class="punto${r.estado === "aceptado" ? " acep" : ""}${r.estado === "mitigado" ? " mit" : ""}" data-r="${i + 1}" aria-label="${esc(`Riesgo ${i + 1}: ${r.texto}`)}">${i + 1}</button>`).join("")}<span class="rot">${imp} · ${prob}</span></div>`);
  }
  return celdas.join("");
}

// ---------- planos SVG ----------
const ESTADO_VIVO = { hecho: ["ok", "hecho"], en_curso: ["acc", "en curso"], pendiente: ["ghost", "pendiente"], existia: ["", "ya existía"] };
const ESTADO_CAMBIO = {
  agregado: ["ag", "+", "agregado"], cambiado: ["ca", "~", "cambiado"], quitado: ["qu", "−", "quitado"],
  sin_cambio: ["sc", "=", "sin cambio"], pendiente: ["pe", "…", "pendiente"], descartado: ["de", "∅", "previsto y descartado"],
};
const medirNodo = (extra = 0, conSt = false) => (n) => Math.max(anchoTexto(n.nombre) + 30 + extra, anchoTexto(n.detalle, true) + 30, conSt ? anchoTexto(n.st ?? "", true) + 30 : 0);

function gruposSvg(L, grupos) {
  if (!L.conGrupos) return "";
  return L.cols.map((c) => `<g class="gr" data-g="${esc(c.id)}"><rect class="grp" x="${c.x}" y="8" width="${c.w + 2 * 16}" height="${L.hGrupo}" rx="12"/><text class="grpl" x="${c.x + 14}" y="25">${esc(rec(c.nombre, Math.floor((c.w + 20) / 6.4)))}</text></g>`).join("");
}

function aristaVivaSvg(f) {
  const cls = f.estado === "en_curso" ? " acc" : f.estado === "pendiente" ? " dash" : "";
  return `<g class="eg"><path class="e${cls}" d="${camino(f.puntos)}"/></g>`;
}
/** Etiquetas de las flechas en una capa aparte, encima de todas las lineas. */
function etiquetaVivaSvg(f) {
  const l = f.label;
  return l && f.verbo ? `<text class="el" x="${l.x.toFixed(1)}" y="${l.y.toFixed(1)}" text-anchor="${l.ancla}">${esc(f.verbo)}</text>` : "";
}

/** Plano vivo: nodos coloreados por estado (hecho, en curso, pendiente, ya existia). */
export function planoVivoSvg(arq, fasesPorNodo = new Map()) {
  const nodos = arq.nodos.map((n) => ({ ...n, st: `${ESTADO_VIVO[n.estado][1]}${n.fase ? ` · ${n.fase}` : ""}` }));
  const L = layoutPlano({ grupos: arq.grupos, nodos, flujos: arq.flujos }, { alto: 74, medir: medirNodo(20, true) });
  if (!L.W) return null;
  const cajas = nodos.map((n) => {
    const p = L.pos.get(n.id), [cls, txt] = ESTADO_VIVO[n.estado];
    const f = fasesPorNodo.get(n.id) ?? "";
    return `<g class="n${cls ? ` ${cls}` : ""}" data-pc="${esc(n.id)}" data-f="${esc(f)}" data-rel="${esc(arq.flujos.filter((x) => x.de === n.id || x.a === n.id).map((x) => (x.de === n.id ? x.a : x.de)).join(" "))}" tabindex="0" role="button" aria-label="${esc(`${n.nombre}, ${txt}`)}"><rect class="ring" x="${p.x - 4}" y="${p.y - 4}" width="${p.w + 8}" height="${p.h + 8}" rx="11"/><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8"/><text class="nm" x="${p.x + 14}" y="${p.y + 25}">${esc(n.nombre)}</text>${n.detalle ? `<text class="dt" x="${p.x + 14}" y="${p.y + 44}">${esc(n.detalle)}</text>` : ""}<text class="st" x="${p.x + 14}" y="${p.y + 63}">${esc(n.st)}</text>${n.riesgo ? `<g class="rk"><circle cx="${p.x + p.w - 16}" cy="${p.y + 16}" r="9"/><text x="${p.x + p.w - 16}" y="${p.y + 20}">!</text></g>` : ""}</g>`;
  });
  const svg = `<svg class="dg" data-lienzo viewBox="0 0 ${L.W} ${L.H}" style="min-width:${Math.min(L.W, 1400)}px;max-width:${Math.round(L.W * 1.12)}px" role="group" aria-label="${esc(`Plano de la arquitectura: ${nodos.map((n) => n.nombre).join(", ")}`)}">${gruposSvg(L)}${L.flujos.map(aristaVivaSvg).join("")}${cajas.join("")}<g class="etq">${L.flujos.map(etiquetaVivaSvg).join("")}</g></svg>`;
  return { svg, L };
}

/** Plano de cambios: agregado, cambiado, quitado, sin cambio, pendiente y descartado. */
export function planoCambiosSvg(cod, fk) {
  const nodos = cod.piezas.map((p) => ({ ...p }));
  const L = layoutPlano({ grupos: cod.grupos, nodos, flujos: cod.flujos }, { alto: 56, medir: medirNodo(26) });
  if (!L.W) return null;
  const cajas = nodos.map((n) => {
    const p = L.pos.get(n.id), [cls, sim, txt] = ESTADO_CAMBIO[n.estado];
    return `<g class="n s-${cls}" data-pc="${esc(n.id)}" data-g="${esc(L.cols[p.col].id)}" data-est="${esc(n.estado)}" data-fk="${esc(fk(n.fase))}" tabindex="0" role="button" aria-label="${esc(`${n.nombre}, ${txt}`)}"><rect class="ring" x="${p.x - 4}" y="${p.y - 4}" width="${p.w + 8}" height="${p.h + 8}" rx="11"/><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="8"/><text class="nm" x="${p.x + 14}" y="${p.y + 23}">${esc(n.nombre)}</text>${n.detalle ? `<text class="dt" x="${p.x + 14}" y="${p.y + 42}">${esc(n.detalle)}</text>` : ""}<g class="bd"><circle cx="${p.x + p.w - 16}" cy="${p.y + 16}" r="8.5"/><text x="${p.x + p.w - 16}" y="${p.y + 20}">${sim}</text></g></g>`;
  });
  const aristas = L.flujos.map((f) => {
    const [cls, sim, txt] = ESTADO_CAMBIO[f.estado] ?? ESTADO_CAMBIO.sin_cambio, d = camino(f.puntos), l = f.label;
    const A = cod.piezas.find((p) => p.id === f.de), B = cod.piezas.find((p) => p.id === f.a);
    return `<g class="eg s-${cls}" data-pc="f~${f.i}" data-est="${esc(f.estado)}" data-a="${esc(f.de)}" data-b="${esc(f.a)}" data-fk="" tabindex="0" role="button" aria-label="${esc(`Flujo de ${A.nombre} a ${B.nombre}, ${txt}`)}"><path class="hit" d="${d}"/><path class="e s-${cls}" d="${d}"/>${l && f.verbo ? `<text class="el" x="${l.x.toFixed(1)}" y="${l.y.toFixed(1)}" text-anchor="${l.ancla}">${sim} ${esc(f.verbo)}</text>` : ""}</g>`;
  });
  const svg = `<svg class="dg" data-lienzo viewBox="0 0 ${L.W} ${L.H}" style="min-width:${Math.min(L.W, 1500)}px;max-width:${Math.round(L.W * 1.12)}px" role="group" aria-label="Plano de la arquitectura completa con lo que se agrega, cambia, quita o queda pendiente">${gruposSvg(L)}${aristas.join("")}${cajas.join("")}</svg>`;
  return { svg, L };
}

// ---------- fragmentos ----------
const CHIP_PASO = { hecho: ["ok", "hecho"], en_curso: ["acc", "en curso"], pendiente: ["plain", "pendiente"], descartado: ["risk", "descartado"] };
const CHIP_PEND = { bloqueo: ["risk", "bloqueo"], pendiente: ["warn", "pendiente"], pregunta: ["info", "pregunta"] };
const chip = ([cls, t], extra = "") => `<span class="chip ${cls}${extra}">${esc(t)}</span>`;
const lis = (xs) => `<ul>${xs.map((x) => `<li>${x}</li>`).join("")}</ul>`;
const esUsuario = (q) => /^\s*(usuario|user|t[uú]|yo|tu\b|you|me\b)/i.test(q ?? "") || /\busuario\b/i.test(q ?? "");

/** Numero de fase de un paso («Fase 3 · …» -> 3); si no trae, su posicion. */
const numeroPaso = (p, i) => { const m = /^\D*?(\d+)/.exec(p.texto); return m ? m[1] : String(i + 1); };
function fasesPorNodo(c) {
  const mapa = new Map();
  c.arquitectura.nodos.forEach((n) => {
    if (!n.fase) return;
    const f = n.fase.toLowerCase();
    const hit = c.plan.pasos.map((p, i) => ({ k: numeroPaso(p, i), p })).filter(({ k, p }) => {
      const nums = f.match(/\d+/g) ?? [];
      return nums.includes(k) || (f.length >= 4 && p.texto.toLowerCase().includes(f));
    }).map(({ k }) => k);
    if (hit.length) mapa.set(n.id, [...new Set(hit)].join(","));
  });
  return mapa;
}

function detalleNodoVivo(n, c) {
  const [cls, txt] = ESTADO_VIVO[n.estado];
  const chipEst = `<span class="chip ${cls === "ghost" ? "plain" : cls || "plain"}">${esc(txt)}</span>`;
  const rels = c.arquitectura.flujos.filter((f) => f.de === n.id || f.a === n.id);
  const nombre = (id) => c.arquitectura.nodos.find((x) => x.id === id)?.nombre ?? id;
  const g = (cl, tit, items) => (items.length ? `<div class="g ${cl}"><span class="label">${tit}</span>${lis(items)}</div>` : "");
  return `<div data-det="${esc(n.id)}" hidden>
<div class="cabp"><h2>${esc(n.nombre)}</h2>${chipEst}${n.fase ? `<span class="label">${esc(n.fase)}</span>` : ""}${n.riesgo ? `<span class="chip risk">riesgo por validar</span>` : ""}</div>
${n.que || n.detalle ? `<p class="que">${esc(n.que || n.detalle)}</p>` : ""}
<div class="cols">${g("", "Conecta con", rels.map((f) => `${f.de === n.id ? "→" : "←"} ${esc(nombre(f.de === n.id ? f.a : f.de))}${f.verbo ? ` · ${esc(f.verbo)}` : ""}`))}${g("", "Archivos", n.archivos.map(code))}${g("", "Commits", n.commits.map(code))}${g("pend", "Notas", n.notas.map(esc))}</div></div>`;
}

function seccionAhora(c, meta) {
  const a = c.ahora, pasos = c.plan.pasos;
  const hay = a.linea || a.haciendo || a.alerta || a.pregunta || pasos.length || c.pendientes.length || c.plan.texto || c.inconsistencias.length;
  if (!hay) return "";
  const linea = a.linea || a.haciendo || "Sin estado todavía";
  const izq = [];
  if (pasos.length || c.plan.titulo || c.plan.texto) {
    izq.push(`<h3>Plan${c.plan.titulo ? ` · ${esc(c.plan.titulo)}` : ""}${c.plan.resumen ? ` · ${esc(c.plan.resumen)}` : ""}</h3>`);
    if (pasos.length) izq.push(`<div class="fz">${pasos.map((p) => `<span class="chip ${CHIP_PASO[p.estado][0]}" title="${esc(p.entrega || p.evidencia || p.repo)}">${esc(p.texto)}</span>`).join("")}</div>`);
    if (c.plan.notas.length) izq.push(lis(c.plan.notas.map(esc)));
    if (c.plan.texto) izq.push(`<details class="ew-plan"><summary>Plan aprobado, texto literal${c.plan.plan_at ? ` (${esc(fechaTxt(c.plan.plan_at))})` : ""}</summary>${mdHtml(c.plan.texto)}</details>`);
  }
  if (a.haciendo && a.linea) izq.push(`<p class="small"><b>Haciendo:</b> ${esc(a.haciendo)}</p>`);
  if (a.espera) izq.push(`<p class="small"><b>Espera:</b> ${esc(a.espera)}</p>`);
  if (a.siguiente) izq.push(`<p class="small"><b>Siguiente:</b> ${esc(a.siguiente)}</p>`);
  if (a.pregunta) izq.push(`<div class="preg"><span class="label">PREGUNTA ABIERTA${a.pregunta_cuando ? ` · ${esc(a.pregunta_cuando)}` : ""}</span>${esc(a.pregunta)}</div>`);
  const der = c.pendientes.length ? `<h3>Pendientes</h3><ol>${c.pendientes.map((p) => `<li${p.critico ? ' class="crit"' : ""}>${p.critico ? "<b>" : ""}${esc(p.texto)}${p.critico ? "</b>" : ""}${p.quien ? ` <span class="dim">· ${esc(p.quien)}</span>` : ""}</li>`).join("")}</ol>` : "";
  const aviso = c.inconsistencias.length ? `<div class="card aviso incons"><h3>Inconsistencia${c.inconsistencias.length > 1 ? "s" : ""} por aclarar</h3>${c.inconsistencias.map((t) => `<p class="small">${esc(t)}</p>`).join("")}</div>` : "";
  const hayDet = izq.length || der || aviso;
  return `<section class="ahora abierto" id="ahora" aria-label="Estado actual"><div class="in">
<div class="bar"><span class="eyebrow"><span class="pulso-a"></span>Ahora</span>
<span class="tx"><b>${esc(linea)}</b>${a.alerta ? `<span class="x"> · <b class="crit">⚠ ${esc(a.alerta)}</b></span>` : ""}</span>
${hayDet ? `<button class="mas" id="mas" type="button" aria-expanded="true">ocultar ▴</button>` : ""}</div>
${hayDet ? `<div class="det"><div>${izq.join("\n")}</div>${der ? `<div>${der}</div>` : ""}${aviso ? `<div class="completo">${aviso}</div>` : ""}</div>` : ""}
</div></section>`;
}

function seccionPlano(c, meta) {
  const a = c.arquitectura;
  if (!a.nodos.length) return "";
  const fm = fasesPorNodo(c);
  const dib = planoVivoSvg(a, fm);
  if (!dib) return "";
  const pasos = c.plan.pasos;
  const lead = [c.contexto.problema, c.contexto.meta].filter(Boolean).join(" ") || a.resumen;
  const cabecera = `<header class="cab"><div><span class="eyebrow">Plano vivo${meta.workspace ? ` · ${esc(meta.workspace)}` : ""}</span><h1>${esc(a.titulo || c.objetivo || "Qué pieza existe, cuál se construye y cuál falta")}</h1>${lead ? `<p class="lead">${esc(lead)}</p>` : ""}</div>${c.contexto.glosario.length ? `<aside class="card gloss-card" aria-label="Glosario"><span class="eyebrow">Palabras del plano</span><p class="gloss small dim">${c.contexto.glosario.map((g) => `<span class="gl"><b>${esc(g.termino)}:</b> ${esc(g.def)}</span>`).join("")}</p></aside>` : ""}</header>`;
  const fases = pasos.length ? `<section aria-label="Plan por fases"><div class="pl-fases" id="fases" style="grid-template-columns:repeat(${Math.min(pasos.length, 6)},minmax(158px,1fr))">${pasos.map((p, i) => {
    const k = numeroPaso(p, i), usa = a.nodos.some((n) => (fm.get(n.id) ?? "").split(",").includes(k));
    const cl = p.estado === "hecho" ? "ok" : p.estado === "en_curso" ? "acc" : "pend";
    const cuerpo = `<span class="label">${esc(p.repo ? `${i + 1} · ${p.repo}` : `PASO ${i + 1}`)}</span><b>${esc(p.texto)}</b>${p.entrega || p.evidencia ? `<span class="dt">${esc(p.evidencia || p.entrega)}</span>` : ""}${chip(CHIP_PASO[p.estado])}`;
    return usa ? `<button type="button" class="fase ${cl}" data-f="${esc(k)}" aria-pressed="false">${cuerpo}</button>` : `<div class="fase ${cl}">${cuerpo}</div>`;
  }).join("")}</div>${fm.size ? `<p class="small dim nota-pr">Toca una fase para resaltar sus nodos en el plano.</p>` : ""}</section>` : "";
  const hayRiesgo = a.nodos.some((n) => n.riesgo);
  const leyenda = `<div class="pl-barra" role="group" aria-label="Leyenda">${chip(["ok", "hecho"])}${chip(["acc", "en curso"])}${chip(["plain", "pendiente (línea punteada)"])}${chip(["plain", "ya existía"])}${hayRiesgo ? `<span class="rkl"><i>!</i>riesgo por validar</span>` : ""}<span class="sp"></span><button id="ver-todo" type="button" data-ver-todo>ver todo</button></div>`;
  const chips = `<div class="nodos pl-chips" role="group" aria-label="Elegir un nodo por nombre"><span class="label">Elegir por nombre:</span>${a.nodos.map((n) => `<button type="button" data-pc="${esc(n.id)}" aria-pressed="false">${esc(n.nombre)}</button>`).join("")}</div>`;
  const cuentas = (k) => a.nodos.filter((n) => n.estado === k).length;
  const inicio = `<div data-det="_inicio" hidden><div class="vacio"><span class="eyebrow">Detalle</span><h2>Toca un nodo del plano</h2><p class="lead">Cada nodo abre qué es, con qué se conecta, sus archivos y commits y las notas ligadas a él.</p><div class="cuentas"><div><b style="color:var(--ok)">${cuentas("hecho")}</b><span class="label">hechos</span></div><div><b style="color:var(--accent)">${cuentas("en_curso")}</b><span class="label">en curso</span></div><div><b>${cuentas("pendiente")}</b><span class="label">pendientes</span></div><div><b>${cuentas("existia")}</b><span class="label">ya existían</span></div></div></div></div>`;
  return `<section id="plano" class="plano" data-plano aria-label="Plano de la arquitectura">
${cabecera}${fases}${leyenda}${chips}
<div class="lienzo">${dib.svg}</div>
<section class="panel" id="panel" data-panel aria-live="polite"></section>
<div class="detalles" hidden>${inicio}${a.nodos.map((n) => detalleNodoVivo(n, c)).join("")}</div>
${a.decisiones.length ? `<article class="card aviso decis"><h3>Decisiones de diseño</h3>${a.decisiones.map((d) => `<p class="small"><b>${esc(d.decision)}</b>${d.porque ? ` <span class="dim">· ${esc(d.porque)}</span>` : ""}</p>`).join("")}</article>` : ""}
</section>`;
}

function seccionHistoria(c) {
  const h = c.historia;
  const defs = [["antes", "Antes", ["risk", ""]], ["ahora", "Ahora", ["acc", ""]], ["despues", "Después", ["info plain", ""]]];
  const hay = defs.filter(([k]) => h[k].titulo || h[k].texto || h[k].pasos.length);
  if (!hay.length) return "";
  const cuadros = hay.map(([k, nombre, [chipCls]]) => {
    const q = h[k];
    const res = k === "antes" ? () => "" : k === "ahora" ? () => "acc" : (i) => (i === q.pasos.length - 1 ? "ok" : "ghost");
    return `<article class="card cuadro${k === "ahora" ? " hoy" : ""}"><div class="tope"><h2>${nombre}</h2>${q.titulo ? `<span class="chip ${chipCls}">${esc(q.titulo)}</span>` : ""}</div>${q.texto ? `<p class="tesis">${esc(q.texto)}</p>` : ""}${q.pasos.length ? `<div class="escena">${miniCadena(q.pasos, { resaltar: res, etiqueta: nombre })}</div>` : ""}</article>`;
  });
  return `<section class="bloque" id="historia" aria-labelledby="h-hist"><header><span class="eyebrow">La historia del cambio</span><h2 id="h-hist">Antes · ahora · después</h2>${c.contexto.meta ? `<p class="lead">${esc(c.contexto.meta)}</p>` : ""}</header><section class="tres" style="--n:${hay.length}" aria-label="Antes, ahora y después">${cuadros.join("")}</section></section>`;
}

function seccionMediciones(c) {
  const m = c.mediciones;
  if (!m.series.length) return "";
  return `<section class="bloque" id="por-que" aria-labelledby="h-cifras"><header><span class="eyebrow">Por qué este camino</span><h2 id="h-cifras">${esc(m.titulo || "Lo que muestran las mediciones")}</h2>${m.conclusion ? `<p class="lead">${esc(m.conclusion)}</p>` : ""}<p class="small dim">Cada serie tiene su propia escala; no se comparan entre sí.</p></header><div class="graf">${m.series.map((s) => `<div class="card"><h3>${esc(s.titulo)}</h3>${barrasSerie(s)}</div>`).join("")}</div></section>`;
}

function seccionRiesgos(c) {
  const rs = c.riesgos;
  if (!rs.length) return "";
  const chipEst = { por_validar: ["warn", "por validar"], aceptado: ["plain", "aceptado"], mitigado: ["ok", "mitigado"] };
  return `<section class="bloque p10" id="riesgos" aria-labelledby="h-rie"><header><span class="eyebrow">Riesgos</span><h2 id="h-rie">Mapa de riesgos: probabilidad × impacto</h2><p>Pasa el cursor por un punto o por una fila para ver su par.</p></header>
<div class="dos"><div><div class="mapa-col"><div class="y-niveles" aria-hidden="true"><span>alto</span><span>medio</span><span>bajo</span></div><div><div class="grilla" id="grilla" role="img" aria-label="Mapa de riesgos 3 por 3">${mapaRiesgos(rs)}</div><div class="eje-x"><span>prob. baja</span><span>prob. media</span><span>prob. alta</span></div><div class="eje-t">probabilidad →</div></div></div>
<div class="leyenda-mapa"><span><i></i>por validar</span><span><i class="d"></i>aceptado</span><span>↑ eje vertical: impacto</span></div>
<p class="criterio" style="margin-top:var(--s-3)"><b>Cómo leer las posiciones.</b> La posición es un juicio cualitativo del resumen a partir de lo dicho en el chat, no un dato medido.</p></div>
<ol class="riesgos" id="lista-r">${rs.map((r, i) => `<li data-r="${i + 1}"${r.impacto === "alto" && r.prob === "alta" ? ' class="crit"' : ""}><span class="nr${r.estado === "aceptado" ? " acep" : ""}">${i + 1}</span><div><b>${esc(r.texto)}</b> ${chip(chipEst[r.estado])}${r.cobertura ? `<span class="tratamiento">${esc(r.cobertura)}</span>` : ""}</div></li>`).join("")}</ol></div></section>`;
}

// ---------- codigo ----------
function hunkHtml(id, h, cod) {
  const a = cod.archivos.find((x) => x.id === h.archivo);
  const mas = h.lineas.filter((l) => l[0] === "+").length, menos = h.lineas.filter((l) => l[0] === "-").length;
  const cls = { "+": "a", "-": "d", " ": "c" };
  return `<figure class="df" id="h-${esc(id)}"><figcaption><code>${esc(a?.ruta ?? "")}</code><span class="st"><b class="p">+${mas}</b> <b class="q">−${menos}</b></span><span class="mu">${h.lineas.length} líneas mostradas</span></figcaption><pre tabindex="0"><code><span class="l h">${esc(h.header)}</span>${h.lineas.map(([t, x]) => `<span class="l ${cls[t] ?? "c"}">${esc(t)}${esc(x)}</span>`).join("")}${h.recortado ? `<span class="l m">… ${h.recortado} líneas más no se muestran</span>` : ""}</code></pre></figure>`;
}

function seccionCodigo(c, cod) {
  if (!cod) return "";
  const conCod = cod.piezas.filter((p) => p.hunks.length || p.antes.length || p.despues.length);
  const clave = cod.clave.map((id) => cod.piezas.find((p) => p.id === id)).filter(Boolean);
  const piezas = (clave.length ? clave : conCod).slice(0, 8);
  const repos = cod.repos.map((r) => `<tr><td>${code(r.nombre)}</td><td>${code(r.rama)}</td><td>${r.base ? code(r.base) : "—"}</td><td>${r.commits.map((k) => `${code(k.corto)} ${esc(k.msg)}`).join("<br>") || "—"}</td><td>${r.sin_commit ? chip(["warn", "hay cambios sin commit"]) : "—"}</td></tr>`).join("");
  const tarjetas = piezas.map((p, i) => {
    const sinCommit = /sin commit|^wt$/i.test(p.origen);
    const [ecls, , etxt] = ESTADO_CAMBIO[p.estado];
    const nuevoPaso = (t) => !p.antes.includes(t);
    const cambiaDespues = (_, t) => (p.antes.length && nuevoPaso(t) ? "acc" : p.antes.length ? "" : "acc");
    const lados = [];
    if (p.antes.length) lados.push(`<figure class="lado antes"><figcaption><span class="chip plain">Antes</span></figcaption>${miniCadena(p.antes, { etiqueta: `Antes, ${p.nombre}` })}</figure>`);
    if (p.despues.length) lados.push(`<figure class="lado desp"><figcaption><span class="chip acc plain">Después</span><span class="leg">ámbar: nuevo o cambiado</span></figcaption>${miniCadena(p.despues, { resaltar: cambiaDespues, etiqueta: `Después, ${p.nombre}` })}</figure>`);
    const arch = p.archivos.map((id) => cod.archivos.find((a) => a.id === id)).filter(Boolean);
    return `<article class="fn" id="cod-${esc(p.id)}">
<header class="fh"><span class="num">${i + 1}</span><div class="ft"><h3><code>${esc(p.nombre)}</code></h3><p class="rt">${esc(p.detalle)}${arch[0] ? ` · <code>${esc(arch[0].ruta)}</code>${arch.length > 1 ? ` +${arch.length - 1}` : ""}` : ""}</p></div><div class="chs">${p.origen ? chip([sinCommit ? "warn" : "ok", sinCommit ? "sin commit" : `commit ${p.origen}`]) : ""}${chip([ecls === "ag" ? "ok" : ecls === "qu" ? "risk" : ecls === "ca" ? "acc" : "plain", etxt])}${p.fase ? chip(["acc plain", p.fase]) : ""}</div></header>
${p.que ? `<p class="res">${esc(p.que)}</p>` : ""}
${lados.length ? `<div class="ba${lados.length === 1 ? " solo" : ""}">${lados.join("")}</div>` : ""}
<div class="pq">${p.explicacion ? `<p>${esc(p.explicacion)}</p>` : ""}${p.porque ? `<p><b>Por qué:</b> ${esc(p.porque)}</p>` : ""}</div>
${p.hunks.length ? `<details class="dd" open><summary>Diff real</summary><div class="dfs">${p.hunks.map((h) => (cod.hunks[h] ? hunkHtml(h, cod.hunks[h], cod) : "")).join("")}</div></details>` : ""}
</article>`;
  });
  return `<section class="bloque" id="codigo" aria-labelledby="h-codigo"><header><span class="eyebrow">Código</span><h2 id="h-codigo">${esc(cod.titulo || "Qué cambió en el código")}</h2><p>Para cada pieza clave: el recorrido antes y después (lo nuevo o cambiado en ámbar), una explicación y debajo el diff real tal como sale de git.</p></header>
${cod.repos.length ? `<div class="scroll"><table class="tabla"><thead><tr><th>Repo</th><th>Rama</th><th>Base</th><th>Commits</th><th>Sin commit</th></tr></thead><tbody>${repos}</tbody></table></div>` : ""}
${cod.dudas.length ? `<div class="card aviso"><h3>Dudas</h3>${cod.dudas.map((d) => `<p class="small">${esc(d)}</p>`).join("")}</div>` : ""}
${tarjetas.length ? `<div class="tools"><button type="button" id="cod-abrir">Abrir todos los diffs</button><button type="button" id="cod-cerrar">Plegar todos los diffs</button><span class="lg"><i class="a">+ agregado</i><i class="d">− quitado</i></span><span class="nota">Los diagramas resumen el flujo; la fuente de verdad es el diff.</span></div><div class="fns">${tarjetas.join("")}</div>` : ""}</section>`;
}

function seccionPlanoCambios(c, cod) {
  if (!cod || !cod.piezas.length) return "";
  const fk = (t) => slug(t);
  const dib = planoCambiosSvg(cod, fk);
  if (!dib) return "";
  const E = ESTADO_CAMBIO, P = cod.piezas;
  const fases = [...new Map(P.filter((p) => p.fase).map((p) => [fk(p.fase), p.fase])).entries()].sort((a, b) => a[1].localeCompare(b[1], "es", { numeric: true })).slice(0, 6);
  const nombreDe = (id) => P.find((p) => p.id === id)?.nombre ?? id;
  const chipNodo = (p) => `<button type="button" class="pc-ch s-${E[p.estado][0]}" data-pc="${esc(p.id)}" aria-pressed="false"><i aria-hidden="true">${E[p.estado][1]}</i>${esc(p.nombre)}</button>`;
  const rel = (p) => {
    const sale = cod.flujos.filter((f) => f.de === p.id).map((f) => f.a), entra = cod.flujos.filter((f) => f.a === p.id).map((f) => f.de);
    const bt = (id) => { const q = P.find((x) => x.id === id); return q ? `<button type="button" class="pc-ch s-${E[q.estado][0]}" data-go="${esc(q.id)}"><i aria-hidden="true">${E[q.estado][1]}</i>${esc(q.nombre)}</button>` : ""; };
    return (sale.length ? `<div class="pc-rel"><span class="label">Usa o alimenta</span>${[...new Set(sale)].map(bt).join("")}</div>` : "") + (entra.length ? `<div class="pc-rel"><span class="label">Lo usan o lo alimentan</span>${[...new Set(entra)].map(bt).join("")}</div>` : "");
  };
  const detalles = P.map((p) => {
    const arch = p.archivos.map((id) => cod.archivos.find((a) => a.id === id)).filter(Boolean);
    const hayCard = cod.piezas.some((q) => q.id === p.id && (q.hunks.length || q.antes.length || q.despues.length));
    const [cls, sim, txt] = E[p.estado];
    return `<div data-det="${esc(p.id)}" hidden><div class="pc-cab"><h3>${esc(p.nombre)}</h3><span class="chip ${cls === "ag" ? "ok" : cls === "ca" ? "acc" : cls === "qu" ? "risk" : cls === "pe" ? "info" : "plain"}">${sim} ${txt}</span><span class="chip plain">pieza</span>${p.fase ? `<span class="chip plain">${esc(p.fase)}</span>` : ""}</div>
${p.que || p.detalle ? `<p class="pc-que">${esc(p.que || p.detalle)}</p>` : ""}
<div class="pc-cols"><div><span class="label">Qué cambió</span><ul>${arch.length ? arch.map((a) => `<li>${code(a.ruta)} <b class="pc-p">+${a.mas}</b> <b class="pc-q">−${a.menos}</b>${a.nuevo ? " · nuevo" : ""}${a.borrado ? " · borrado" : ""}</li>`).join("") : `<li>${p.estado === "sin_cambio" ? "Nada: sigue igual." : "Sin archivos asociados."}</li>`}</ul></div>
<div><span class="label">Fase y commit</span><ul><li>${esc(p.fase || "sin fase")}</li>${p.origen ? `<li>${esc(/sin commit/i.test(p.origen) ? "sin commit" : `commit ${p.origen}`)}</li>` : ""}</ul></div>
<div><span class="label">Por qué</span><p>${esc(p.porque || p.explicacion || "—")}</p>${hayCard ? `<div class="pc-links"><a href="#cod-${esc(p.id)}" data-abrir>Ver el diff</a></div>` : ""}</div></div>${rel(p)}</div>`;
  }).join("") + cod.flujos.map((f, i) => {
    const [cls, sim, txt] = E[f.estado] ?? E.sin_cambio;
    return `<div data-det="f~${i}" hidden><div class="pc-cab"><h3>${esc(nombreDe(f.de))} → ${esc(nombreDe(f.a))}</h3><span class="chip ${cls === "ag" ? "ok" : cls === "ca" ? "acc" : cls === "qu" ? "risk" : cls === "pe" ? "info" : "plain"}">${sim} ${txt}</span><span class="chip plain">flujo</span></div>${f.verbo ? `<p class="pc-que">${esc(f.verbo)}</p>` : ""}<div class="pc-rel"><span class="label">Une</span><button type="button" class="pc-ch s-${E[P.find((p) => p.id === f.de).estado][0]}" data-go="${esc(f.de)}">${esc(nombreDe(f.de))}</button><button type="button" class="pc-ch s-${E[P.find((p) => p.id === f.a).estado][0]}" data-go="${esc(f.a)}">${esc(nombreDe(f.a))}</button></div></div>`;
  }).join("");
  const cuenta = (k) => ({ p: P.filter((p) => p.estado === k), f: cod.flujos.filter((f) => f.estado === k).length });
  const resumen = Object.keys(E).map((k) => {
    const { p, f } = cuenta(k);
    if (!p.length && !f) return "";
    return `<li class="pc-rc s-${E[k][0]}"><div class="pc-rh"><span class="pc-mk" aria-hidden="true">${E[k][1]}</span><b class="pc-rt">${E[k][2]}</b></div><div class="pc-rn"><span><b>${p.length}</b> piezas</span>${k !== "descartado" ? `<span><b>${f}</b> flujos</span>` : ""}</div>${p.length ? `<p>${p.slice(0, 5).map((x) => code(x.nombre)).join(", ")}${p.length > 5 ? " …" : ""}</p>` : ""}</li>`;
  }).join("");
  const leyendaP = Object.keys(E).filter((k) => P.some((p) => p.estado === k)).map((k) => `<li><svg class="dg pc-lg" viewBox="0 0 54 26" width="54" height="26" aria-hidden="true" focusable="false"><g class="n s-${E[k][0]}"><rect x="1.5" y="3.5" width="51" height="19" rx="5"/><g class="bd"><circle cx="43" cy="13" r="6.5"/><text x="43" y="16.4">${E[k][1]}</text></g></g></svg><span><b>${E[k][2][0].toUpperCase()}${E[k][2].slice(1)}</b></span></li>`).join("");
  const leyendaF = `<li><svg class="dg pc-lg" viewBox="0 0 54 26" width="54" height="26" aria-hidden="true" focusable="false"><path class="e s-ag" d="M3,13 L45,13"/></svg><span><b>Flujo nuevo</b><small>trazo verde, + en el rótulo</small></span></li><li><svg class="dg pc-lg" viewBox="0 0 54 26" width="54" height="26" aria-hidden="true" focusable="false"><path class="e s-ca" d="M3,13 L45,13"/></svg><span><b>Flujo que cambió</b><small>trazo ámbar, ~</small></span></li><li><svg class="dg pc-lg" viewBox="0 0 54 26" width="54" height="26" aria-hidden="true" focusable="false"><path class="e s-pe" d="M3,13 L45,13"/></svg><span><b>Flujo pendiente</b><small>trazo punteado azul, …</small></span></li>`;
  return `<section class="bloque plano" id="plano-cambios" data-plano aria-labelledby="h-plano-cambios">
<header><span class="eyebrow">Arquitectura completa</span><h2 id="h-plano-cambios">Todo el sistema de un vistazo: qué se agrega, qué cambia y qué se saca</h2><p>De izquierda a derecha, las zonas del sistema. Cada pieza y cada flecha tiene un estado, con su forma además de su color. Toca una para ver los archivos, la fase, el commit y el porqué.</p></header>
<div class="pc-barra">${fases.length ? `<div class="pc-grupo" role="group" aria-label="Qué mostrar"><span class="label">Mostrar</span><button type="button" class="pc-b" data-filtro="todo" aria-pressed="true">Todo</button><button type="button" class="pc-b" data-filtro="cambia" aria-pressed="false">Solo lo que cambia</button>${fases.map(([k, t]) => `<button type="button" class="pc-b" data-filtro="f:${esc(k)}" aria-pressed="false">${esc(t)}</button>`).join("")}</div>` : `<div class="pc-grupo" role="group" aria-label="Qué mostrar"><span class="label">Mostrar</span><button type="button" class="pc-b" data-filtro="todo" aria-pressed="true">Todo</button><button type="button" class="pc-b" data-filtro="cambia" aria-pressed="false">Solo lo que cambia</button></div>`}
<div class="pc-grupo" role="group" aria-label="Vista del sistema"><span class="label">Vista</span><button type="button" class="pc-b" data-vista="antes" aria-pressed="false">Antes</button><button type="button" class="pc-b" data-vista="despues" aria-pressed="false">Después</button><button type="button" class="pc-b" data-vista="dif" aria-pressed="true">Diferencias</button></div></div>
<p class="pc-nota" data-nota="dif">Diferencias: todo el sistema con cada pieza y flecha marcada. Lo quitado va en rojo, lo previsto y descartado en gris rayado.</p><p class="pc-nota" data-nota="antes" hidden>Antes: el sistema como era, sin lo agregado ni lo pendiente y con lo que se quita.</p><p class="pc-nota" data-nota="despues" hidden>Después: el sistema como queda; lo pendiente se ve tenue porque todavía no existe.</p>
<div class="pc-leyenda"><div><span class="label">Piezas</span><ul>${leyendaP}</ul></div><div><span class="label">Flechas</span><ul>${leyendaF}</ul></div></div>
<div class="pc-nodos" role="group" aria-label="Elegir una pieza por nombre"><span class="label">Elegir por nombre</span><div class="pc-chips">${P.map(chipNodo).join("")}</div>${cod.flujos.length ? `<label class="pc-sel"><span class="label">Flujos</span><select data-flujo-sel aria-label="Elegir un flujo"><option value="">Elegir un flujo…</option>${cod.flujos.map((f, i) => `<option value="f~${i}" data-a="${esc(f.de)}" data-b="${esc(f.a)}" data-est="${esc(f.estado)}">${esc(`${(E[f.estado] ?? E.sin_cambio)[1]} ${nombreDe(f.de)} → ${nombreDe(f.a)}${f.verbo ? ` · ${f.verbo}` : ""}`)}</option>`).join("")}</select></label>` : ""}</div>
<div class="pc-lienzo" tabindex="0" aria-label="Plano de la arquitectura (se desplaza en pantallas angostas)">${dib.svg}</div>
<section class="pc-panel" data-panel aria-live="polite" aria-label="Detalle de la pieza o el flujo elegido"></section>
<div class="detalles" hidden><div data-det="_inicio" hidden><div class="pc-vacio"><h3>Toca una pieza o una flecha</h3><p>Cada una dice qué es, su estado, los archivos con sus líneas agregadas y quitadas, la fase y el commit, y por qué se hizo. Con los botones de arriba puedes ver solo una fase, o el sistema antes y después.</p></div></div>${detalles}</div>
<section aria-labelledby="h-pc-res"><h3 id="h-pc-res" class="pc-h3">Resumen del plano: ${P.length} piezas y ${cod.flujos.length} flujos</h3><ul class="pc-res">${resumen}</ul></section>
</section>`;
}

// ---------- preguntas y respuestas ----------
/** Las nueve preguntas, armadas desde los campos (sin texto de Haiku extra). Las que no tienen respuesta se omiten. */
export function preguntasDe(c, cod) {
  const out = [];
  const add = (q) => out.push(q);
  const ctx = c.contexto;
  const dl = (rows) => `<dl class="dl">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
  const tabla = (cab, filas, min) => `<div class="scroll"><table class="tabla"${min ? ` style="min-width:${min}px"` : ""}><tr>${cab.map((h) => `<th>${h}</th>`).join("")}</tr>${filas.map((f) => `<tr>${f.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</table></div>`;

  if (c.objetivo || ctx.problema) {
    const det = [];
    if (ctx.problema) det.push(`<div><h3>El problema</h3><p>${esc(ctx.problema)}</p></div>`);
    if (ctx.meta) det.push(`<div><h3>Qué cambia cuando esté listo</h3><p>${esc(ctx.meta)}</p></div>`);
    if (ctx.glosario.length) det.push(`<div><h3>Términos</h3>${dl(ctx.glosario.map((g) => [g.termino, g.def]))}</div>`);
    add({ k: "contexto y objetivo", t: "¿Qué se busca y por qué?", ans: c.objetivo ? `<b>${esc(c.objetivo)}</b>${ctx.problema ? ` <span class="dim">${esc(primeraFrase(ctx.problema))}</span>` : ""}` : esc(primeraFrase(ctx.problema)), det: det.join("") });
  }
  const pasos = c.plan.pasos, a = c.ahora;
  if (a.linea || a.haciendo || pasos.length) {
    const cls = { hecho: "done", en_curso: "now", pendiente: "", descartado: "" };
    const steps = pasos.length ? `<div class="steps" aria-label="Progreso por paso">${pasos.map((p, i) => `<span class="st ${cls[p.estado]}"><i>${i + 1}</i>${esc(rec(p.texto, 40))}</span>`).join("")}</div>` : "";
    const det = [];
    if (pasos.length) det.push(tabla(["Paso", "Estado", "Evidencia"], pasos.map((p, i) => [`${i + 1} · ${esc(p.texto)}${p.repo ? ` <span class="dim">(${esc(p.repo)})</span>` : ""}`, chip(CHIP_PASO[p.estado]), esc(p.evidencia || p.entrega || "—")]), 560));
    const filas = [["Haciendo", a.haciendo], ["Espera", a.espera], ["Siguiente", a.siguiente]].filter(([, v]) => v);
    if (filas.length) det.push(dl(filas));
    add({ k: "estado actual", t: "¿Dónde vamos?", ans: esc(a.linea || a.haciendo), extra: steps, det: det.join("") });
  }
  const mios = c.pendientes.filter((p) => esUsuario(p.quien));
  if (mios.length || a.pregunta) {
    const det = [];
    if (a.pregunta) det.push(`<div class="card wn"><h3>Pregunta abierta${a.pregunta_cuando ? ` · ${esc(a.pregunta_cuando)}` : ""}</h3><p>${esc(a.pregunta)}</p></div>`);
    if (mios.length) det.push(`<div><h3>Tus pendientes</h3><ol class="pend">${mios.map((p) => `<li${p.critico ? ' class="crit"' : ""}><div>${p.critico ? "<b>Crítico:</b> " : ""}${esc(p.texto)} ${chip(CHIP_PEND[p.tipo])}</div></li>`).join("")}</ol></div>`);
    add({ k: "te toca a ti", t: "¿Qué me toca a mí?", hot: true, ans: a.pregunta ? `<b>${esc(primeraFrase(a.pregunta))}</b> <span class="dim">Sigue sin respuesta.</span>` : `<b>${esc(mios[0].texto)}</b>${mios.length > 1 ? ` <span class="dim">y ${mios.length - 1} más.</span>` : ""}`, det: det.join(""), abierto: true });
  }
  if (c.pendientes.length) {
    const crit = c.pendientes.filter((p) => p.critico);
    add({ k: "lo que falta", t: "¿Qué falta?", ans: `<b>${c.pendientes.length} ${c.pendientes.length === 1 ? "pendiente" : "pendientes"}</b>${crit.length ? `, ${crit.length} crítico${crit.length > 1 ? "s" : ""}: ${esc(crit[0].texto)}` : `. El primero: ${esc(c.pendientes[0].texto)}`}`, det: `<div><ol class="pend">${c.pendientes.map((p) => `<li${p.critico ? ' class="crit"' : ""}><div>${p.critico ? "<b>Crítico:</b> " : ""}${esc(p.texto)} ${chip(CHIP_PEND[p.tipo])}${p.quien ? ` <span class="dim">· ${esc(p.quien)}</span>` : ""}</div></li>`).join("")}</ol></div>` });
  }
  const arq = c.arquitectura;
  if (arq.nodos.length || arq.resumen) {
    const det = [];
    if (arq.nodos.length) det.push(`<div><h3>Piezas</h3>${dl(arq.nodos.map((n) => [n.nombre, `${ESTADO_VIVO[n.estado][1]}${n.que || n.detalle ? ` · ${n.que || n.detalle}` : ""}`]))}</div>`);
    const nom = (id) => arq.nodos.find((n) => n.id === id)?.nombre ?? id;
    if (arq.flujos.length) det.push(`<div><h3>Flujos</h3>${lis(arq.flujos.map((f) => `${esc(nom(f.de))} → ${esc(nom(f.a))}${f.verbo ? ` · ${esc(f.verbo)}` : ""}`))}</div>`);
    if (arq.decisiones.length) det.push(`<div><h3>Decisiones de diseño</h3>${dl(arq.decisiones.map((d) => [d.decision, d.porque]))}</div>`);
    add({ k: "arquitectura vigente", t: "¿Cómo está armado?", ans: esc(arq.resumen || arq.titulo || `${arq.nodos.length} piezas conectadas.`), det: det.join(""), wide: true });
  }
  const decs = c.decisiones;
  if (decs.length) {
    add({ k: "decisiones", t: "¿Qué se decidió y por qué?", ans: `La más reciente: <b>${esc(decs[0].texto)}</b>${decs[0].porque ? ` <span class="dim">${esc(decs[0].porque)}</span>` : ""}`, det: tabla(["Cuándo", "Quién", "Decisión", "Por qué", "Descartado"], decs.map((d) => [esc(d.cuando || "—"), esc(d.quien || "—"), esc(d.texto), esc(d.porque || "—"), esc(d.descartado || "—")]), 760), wide: true });
  }
  if (c.errores.length || c.inconsistencias.length) {
    const det = [];
    if (c.inconsistencias.length) det.push(`<div class="card wn"><h3><span class="chip warn">inconsistencia</span></h3>${c.inconsistencias.map((t) => `<p class="small">${esc(t)}</p>`).join("")}</div>`);
    if (c.errores.length) det.push(tabla(["Cuándo", "Qué pasó", "Qué hacer"], c.errores.map((e) => [esc(e.cuando || "—"), esc(e.que), esc(e.arreglo || "—")]), 620));
    if (c.errores.length) add({ k: "errores y no repetir", t: "¿Qué falló?", ans: `<b>${c.errores.length} ${c.errores.length === 1 ? "tropiezo" : "tropiezos"}</b> con su salida${c.inconsistencias.length ? ` y ${c.inconsistencias.length} cifra${c.inconsistencias.length > 1 ? "s" : ""} que no cuadra${c.inconsistencias.length > 1 ? "n" : ""}` : ""}.`, det: det.join("") });
  }
  if (c.riesgos.length) {
    const por = c.riesgos.filter((r) => r.estado === "por_validar").length;
    add({ k: "riesgos", t: "¿Qué puede salir mal?", ans: `${c.riesgos.length} ${c.riesgos.length === 1 ? "riesgo" : "riesgos"}${por ? `, <b>${por} por validar</b>` : ""}. El primero: ${esc(c.riesgos[0].texto)}`, det: `<ul>${c.riesgos.map((r) => `<li><b>${esc(r.texto)}</b> <span class="dim">(prob. ${esc(r.prob)}, impacto ${esc(r.impacto)})</span>${r.cobertura ? ` ${esc(r.cobertura)}` : ""}</li>`).join("")}</ul>` });
  }
  const reposC = cod?.repos?.length ? cod.repos : null;
  if (reposC || c.datos.length || c.repos.length) {
    const det = [];
    if (reposC) det.push(tabla(["Repo", "Rama", "Commits", "Sin commit"], reposC.map((r) => [code(r.nombre), code(r.rama), r.commits.map((k) => `${code(k.corto)} ${esc(k.msg)}`).join("<br>") || "—", r.sin_commit ? "sí" : "—"]), 640));
    else if (c.repos.length) det.push(tabla(["Repo", "Rama", "Base"], c.repos.map((r) => [code(r.ruta), code(r.rama || "—"), code(r.base || "—")]), 560));
    if (c.datos.length) det.push(`<div><h3>Datos clave</h3><dl class="dl">${c.datos.map((d) => `<dt>${esc(d.etiqueta)}</dt><dd>${code(d.valor)}</dd>`).join("")}</dl></div>`);
    const nCom = reposC ? reposC.reduce((s, r) => s + r.commits.length, 0) : 0, sin = reposC ? reposC.filter((r) => r.sin_commit).length : 0;
    add({ k: "ramas, commits y runs", t: "¿Dónde está el código?", ans: reposC ? `En <b>${reposC.length} ${reposC.length === 1 ? "repo" : "repos"}</b>, ${nCom} ${nCom === 1 ? "commit" : "commits"}${sin ? ` y cambios sin commit en ${sin}` : ""}${cod.archivos.length ? `; ${cod.archivos.length} archivos tocados` : ""}.` : c.repos.length ? `En ${c.repos.length} ${c.repos.length === 1 ? "repo" : "repos"} (${esc(c.repos[0].rama || c.repos[0].ruta)}).` : `${c.datos.length} datos clave para retomar.`, det: det.join(""), wide: true });
  }
  return out;
}

function seccionPreguntas(c, cod, meta) {
  const qs = preguntasDe(c, cod);
  if (!qs.length) return "";
  const n2 = (i) => String(i + 1).padStart(2, "0");
  const cuerpo = qs.map((q, i) => `<section class="q${q.hot ? " hot" : ""}" id="q${i + 1}"><span class="eyebrow">${n2(i)} · ${esc(q.k)}</span><h2>${esc(q.t)}</h2><p class="ans">${q.ans}</p>${q.extra ?? ""}${q.det ? `<details${q.abierto ? " open" : ""}><summary>Ver detalle</summary><div class="det"${q.wide ? ' style="max-width:none"' : ""}>${q.det}</div></details>` : ""}</section>`).join("\n");
  const chips = [];
  const abiertas = c.pendientes.length;
  if (c.ahora.linea) chips.push(chip(["acc", rec(c.ahora.linea, 60)]));
  if (c.ahora.pregunta) chips.push(chip(["risk", "1 decisión tuya sin responder"]));
  else if (abiertas) chips.push(chip(["warn", `${abiertas} pendientes`]));
  return `<section class="p07" id="preguntas" aria-labelledby="h-preg"><div class="q-wrap"><nav class="idx" aria-label="Preguntas"><span class="label">Preguntas</span>${qs.map((q, i) => `<a href="#q${i + 1}"${q.hot ? ' class="hot"' : ""}><b>${n2(i)}</b><span>${esc(q.t)}</span></a>`).join("")}<button type="button" id="todo">Abrir todos los detalles</button></nav>
<div><header class="hero"><span class="eyebrow">${esc(meta.workspace || "Espacio de trabajo")}</span><h2 id="h-preg">Preguntas y respuestas</h2><p class="lead">${qs.length === 1 ? "Una pregunta, con su <b>respuesta corta</b>." : `${qs.length} preguntas, cada una con su <b>respuesta corta</b>.`} Si necesitas el porqué o el dato exacto, abre el detalle.</p>${chips.length ? `<div class="meta">${chips.join("")}</div>` : ""}</header>
${cuerpo}</div></div></section>`;
}

/** Chat de un proyecto: franja arriba con la fase que avanza y el enlace al espacio del proyecto. */
function seccionProyecto(pr) {
  if (!pr) return "";
  return `<section class="franja" id="proyecto" aria-label="Proyecto"><span class="eyebrow">Proyecto</span><p><b>${esc(pr.titulo || pr.slug)}</b>${pr.fase ? ` · este chat avanza <b>${esc(pr.fase)}</b>` : ""}</p><a class="ir" href="${esc(pr.url)}" target="_blank" rel="noopener">Ver el espacio del proyecto →</a><p class="small dim">Aquí va solo lo de este chat. El objetivo global, todas las fases, el plano completo, la historia, las mediciones y los riesgos están en el espacio del proyecto.</p></section>`;
}

const ESTADO_CHAT = (c) => (!c.alive ? ["plain", "cerrado"] : /trabaj/.test(c.state) ? ["acc", "trabajando"] : /input|pregunt|espera/.test(c.state) ? ["warn", "te espera"] : ["ok", "abierto"]);

/** Espacio del proyecto: los chats que lo empujan, con la fase que avanza cada uno y su estado en una línea. */
function seccionChats(chats) {
  if (!chats?.length) return "";
  const filas = [...chats].sort((a, b) => (b.alive - a.alive) || String(b.last_activity ?? "").localeCompare(String(a.last_activity ?? ""))).slice(0, 12);
  return `<section class="bloque" id="chats" aria-labelledby="h-chats"><header><span class="eyebrow">Quién empuja qué</span><h2 id="h-chats">Chats del proyecto</h2><p>Cada chat tiene su propio espacio con el detalle de lo que hace. Aquí, la fase que avanza y dónde va.</p></header>
<div class="tabla-chats" role="table" aria-label="Chats del proyecto">${filas.map((c) => `<div class="fila" role="row"><span role="cell">${chip(ESTADO_CHAT(c))}</span><div role="cell"><b>${esc(rec(c.title || c.session_id.slice(0, 8), 90))}</b>${c.hilo ? ` <span class="dim small">· hilo ${esc(c.hilo)}</span>` : ""}${c.linea ? `<p class="small">${esc(rec(c.linea, 200))}</p>` : c.tiene_espacio ? "" : `<p class="small dim">Sin espacio de chat: no aporta detalle a esta página.</p>`}</div><span role="cell" class="small">${c.fase ? esc(c.fase) : ""}</span><span role="cell" class="small dim">${esc(fechaTxt(c.last_activity))}</span></div>`).join("")}</div></section>`;
}

function cajaFinal(c, meta) {
  const partes = [];
  if (meta.modo === "proyecto") partes.push("Lo arma Haiku a partir de la ficha, los hilos y los espacios de los chats del proyecto; no lee las conversaciones ni escribe en la ficha. El objetivo y las fases quedan fijos mientras la ficha no cambie. Puede equivocarse: ante una duda, mandan la ficha y los hilos. Los diffs salen tal cual de git, de todos los repos de los chats.");
  else partes.push(`Lo resume Haiku al final de cada turno a partir de la transcripción del chat${c.plan.fuente === "modo_plan" ? "; el plan aprobado se copia literal desde el modo plan" : ""}. Puede equivocarse: ante una duda, manda la conversación. Los diffs salen tal cual de git.`);
  const datos = [meta.updated_at ? `actualizado ${fechaTxt(meta.updated_at)}` : "", `versión ${meta.version ?? 0}${meta.hist ? " (anterior)" : ""}`, meta.costo_usd ? `costo acumulado US$ ${Number(meta.costo_usd).toFixed(3)}` : ""].filter(Boolean).join(" · ");
  return `<aside class="card porque" aria-label="Fuente"><h3>De dónde sale esta página</h3><ul><li>${esc(partes[0])}</li><li>${esc(datos)}</li></ul></aside>`;
}

const ANCLAS = [["proyecto", "Proyecto"], ["ahora", "Ahora"], ["chats", "Chats"], ["plano", "Plano"], ["historia", "Antes · Ahora · Después"], ["por-que", "Por qué este camino"], ["riesgos", "Riesgos"], ["preguntas", "Preguntas"], ["codigo", "Código"], ["plano-cambios", "Plano de cambios"]];

/**
 * Documento HTML completo del espacio. `contenido` ya normalizado; `codigo` (normalizarCodigo) puede ser null.
 * meta = { titulo, workspace, version, updated_at, costo_usd, hist }. tema = "light" | "dark" | null (sigue al sistema).
 */
/**
 * Haiku escribe a veces `codigo` en markdown dentro de los textos. En los nodos de texto del HTML (fuera de <pre>,
 * <script>, <style> y <svg>) el par de comillas invertidas pasa a <code>; dentro del SVG solo se quitan. Los atributos no
 * se tocan. Corre sobre texto ya escapado, asi que no abre ninguna etiqueta que no sea <code>.
 */
export function codigoEnLinea(html) {
  return html.split(/(<pre[\s\S]*?<\/pre>|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>)/).map((seg, i) => {
    const BT = /`([^`\n]{1,200})`/g;
    if (i % 2 === 0) return seg.replace(/>([^<]+)</g, (m, t) => ">" + t.replace(BT, "<code>$1</code>") + "<");
    if (seg.startsWith("<svg")) return seg.replace(/>([^<]+)</g, (m, t) => ">" + t.replace(BT, "$1") + "<");
    return seg;
  }).join("");
}

export function paginaHtml(contenido, codigo = null, meta = {}, { tema = null } = {}) {
  const c = contenido;
  const cod = codigo && Array.isArray(codigo.piezas) ? codigo : null;
  // chat de un proyecto: lo global (plano, historia, mediciones, riesgos, plano de cambios) vive en el espacio del proyecto
  const global = new Set(meta.proyecto ? ["plano", "historia", "por-que", "riesgos", "plano-cambios"] : []);
  const secs = [
    ["proyecto", seccionProyecto(meta.proyecto)],
    ["ahora", seccionAhora(c, meta)],
    ["chats", meta.modo === "proyecto" ? seccionChats(meta.chats) : ""],
    ["plano", seccionPlano(c, meta)],
    ["historia", seccionHistoria(c)],
    ["por-que", seccionMediciones(c)],
    ["riesgos", seccionRiesgos(c)],
    ["preguntas", seccionPreguntas(c, cod, meta)],
    ["codigo", seccionCodigo(c, cod)],
    ["plano-cambios", seccionPlanoCambios(c, cod)],
  ].filter(([id, html]) => html && !global.has(id));
  const hayPlano = secs.some(([id]) => id === "plano");
  const encabezado = (meta.modo === "proyecto" || !hayPlano) && (c.objetivo || meta.titulo) ? `<header class="cab simple"><div><span class="eyebrow">${meta.modo === "proyecto" ? "Espacio del proyecto" : "Espacio de trabajo"}${meta.workspace ? ` · ${esc(meta.workspace)}` : ""}</span><h1>${esc(c.objetivo || meta.titulo)}</h1>${c.objetivo && meta.titulo ? `<p class="lead">${esc(meta.titulo)}</p>` : ""}</div></header>` : "";
  const presentes = new Set(secs.map(([id]) => id));
  const anclas = ANCLAS.filter(([id]) => presentes.has(id));
  const html = (id) => secs.find(([k]) => k === id)?.[1] ?? "";
  const bloqueHist = [html("historia"), html("por-que")].filter(Boolean);
  const primeroHist = secs.find(([k]) => k === "historia" || k === "por-que")?.[0];
  const cuerpo = secs.map(([id, h]) => (id === primeroHist ? `<div class="p09">${bloqueHist.join("\n")}</div>` : id === "historia" || id === "por-que" ? "" : h)).join("\n");
  const titulo = rec(c.objetivo || meta.titulo || "Espacio de trabajo", 90);
  const marcado = tema === "light" || tema === "dark" ? ` data-theme="${tema}"` : "";
  return codigoEnLinea(`<!doctype html>
<html lang="es"${marcado}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(titulo)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600&display=swap">
<style>
${CSS}
</style>
</head>
<body>
<svg class="dg defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>
<marker id="flecha" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="flecha"/></marker>
<marker id="flecha-acc" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="flecha-acc"/></marker>
<marker id="pc-m-ag" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="pcm-ag"/></marker>
<marker id="pc-m-ca" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="pcm-ca"/></marker>
<marker id="pc-m-qu" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="pcm-qu"/></marker>
<marker id="pc-m-sc" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="pcm-sc"/></marker>
<marker id="pc-m-pe" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="pcm-pe"/></marker>
<pattern id="pc-hach" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" class="pc-hl"/></pattern>
</defs></svg>
${anclas.length >= 3 ? `<nav class="anclas" id="anclas" aria-label="Secciones de la página"><div class="in">${anclas.map(([id, n]) => `<a href="#${id}">${esc(n)}</a>`).join("")}</div></nav>` : ""}
<main class="pag">
${encabezado}
${cuerpo}
${secs.length ? cajaFinal(c, meta) : `<article class="card"><h3>Sin contenido todavía</h3><p class="small">Cuando el chat termine un turno, aquí aparecerá el estado del trabajo.</p></article>${cajaFinal(c, meta)}`}
</main>
<script>
${JS.replace(/<\/(script)/gi, "<\\/$1")}
</script>
</body>
</html>`);
}
