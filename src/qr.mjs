/**
 * Codificador QR mínimo (sin dependencias): modo byte, corrección de errores M, versiones 1 a 9 (hasta 180 bytes).
 * Alcanza para la URL de emparejamiento del celular (lan.mjs). Sigue la norma ISO/IEC 18004 como la implementación
 * de referencia de Project Nayuki (MIT): Reed-Solomon sobre GF(256), patrones fijos, ocho máscaras con penalización.
 *
 *   qrMatriz("http://…")  -> { size, modules: boolean[y][x] }   (true = oscuro)
 *   qrSvg("http://…")     -> "<svg …>"                           (con zona de silencio de 4 módulos)
 */

// Por versión (índice 1..9), nivel M.
const ECC_POR_BLOQUE = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22];
const BLOQUES = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5];
const FORMATO_M = 0;   // bits de nivel en la información de formato: L=1, M=0, Q=3, H=2

const bit = (x, i) => ((x >>> i) & 1) !== 0;

function modulosDatos(ver) {
  let r = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    r -= (25 * n - 10) * n - 55;
    if (ver >= 7) r -= 36;
  }
  return r;
}
const palabrasDatos = (ver) => Math.floor(modulosDatos(ver) / 8) - ECC_POR_BLOQUE[ver] * BLOQUES[ver];

// ---------- Reed-Solomon ----------
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z & 0xff;
}
function rsDivisor(grado) {
  const r = new Array(grado).fill(0); r[grado - 1] = 1;
  let raiz = 1;
  for (let i = 0; i < grado; i++) {
    for (let j = 0; j < r.length; j++) { r[j] = gfMul(r[j], raiz); if (j + 1 < r.length) r[j] ^= r[j + 1]; }
    raiz = gfMul(raiz, 0x02);
  }
  return r;
}
function rsResto(datos, divisor) {
  const r = divisor.map(() => 0);
  for (const b of datos) {
    const f = b ^ r.shift(); r.push(0);
    divisor.forEach((c, i) => { r[i] ^= gfMul(c, f); });
  }
  return r;
}

function eccIntercalado(datos, ver) {
  const nb = BLOQUES[ver], ecc = ECC_POR_BLOQUE[ver];
  const crudas = Math.floor(modulosDatos(ver) / 8);
  const cortos = nb - (crudas % nb), largoCorto = Math.floor(crudas / nb);
  const div = rsDivisor(ecc);
  const bloques = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const dat = datos.slice(k, k + largoCorto - ecc + (i < cortos ? 0 : 1));
    k += dat.length;
    const e = rsResto(dat, div);
    if (i < cortos) dat.push(0);
    bloques.push(dat.concat(e));
  }
  const out = [];
  for (let i = 0; i < bloques[0].length; i++) bloques.forEach((b, j) => { if (i !== largoCorto - ecc || j >= cortos) out.push(b[i]); });
  return out;
}

// ---------- matriz ----------
function posicionesAlineacion(ver) {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2, size = ver * 4 + 17;
  const paso = Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
  const r = [6];
  for (let p = size - 7; r.length < n; p -= paso) r.splice(1, 0, p);
  return r;
}

function construir(ver, cw, mascara) {
  const size = ver * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fija = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, v) => { m[y][x] = v; fija[y][x] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }   // temporización
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {                    // buscadores + separadores
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  }
  const al = posicionesAlineacion(ver), n = al.length;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const formato = (mk) => {
    const d = (FORMATO_M << 3) | mk;
    let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const b = ((d << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) set(8, i, bit(b, i));
    set(8, 7, bit(b, 6)); set(8, 8, bit(b, 7)); set(7, 8, bit(b, 8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(b, i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(b, i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(b, i));
    set(8, size - 8, true);
  };
  formato(0);   // reserva las zonas de formato antes de poner los datos
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const b = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) { const a = size - 11 + (i % 3), c = Math.floor(i / 3); set(a, c, bit(b, i)); set(c, a, bit(b, i)); }
  }
  // Datos en zigzag de a dos columnas, de derecha a izquierda.
  let i = 0;
  for (let der = size - 1; der >= 1; der -= 2) {
    if (der === 6) der = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = der - j, sube = ((der + 1) & 2) === 0, y = sube ? size - 1 - v : v;
      if (!fija[y][x] && i < cw.length * 8) { m[y][x] = bit(cw[i >>> 3], 7 - (i & 7)); i++; }
    }
  }
  const inv = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ][mascara];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fija[y][x] && inv(x, y)) m[y][x] = !m[y][x];
  formato(mascara);
  return m;
}

/** Penalización de la norma (reglas 1 a 4) para elegir la máscara más legible. */
function penalizacion(m) {
  const size = m.length;
  let p = 0;
  const linea = (get) => {
    for (let a = 0; a < size; a++) {
      let run = 1;
      for (let b = 1; b <= size; b++) {
        if (b < size && get(a, b) === get(a, b - 1)) run++;
        else { if (run >= 5) p += run - 2; run = 1; }
      }
      // regla 3: 1:1:3:1:1 con cuatro claros a un lado
      for (let b = 0; b + 10 < size; b++) {
        const s = Array.from({ length: 11 }, (_, k) => get(a, b + k));
        const patron = [true, false, true, true, true, false, true];
        const c1 = patron.every((v, k) => s[k] === v) && s.slice(7).every((v) => !v);
        const c2 = s.slice(0, 4).every((v) => !v) && patron.every((v, k) => s[k + 4] === v);
        if (c1 || c2) p += 40;
      }
    }
  };
  linea((y, x) => m[y][x]);
  linea((x, y) => m[y][x]);
  for (let y = 0; y + 1 < size; y++) for (let x = 0; x + 1 < size; x++) {
    const c = m[y][x];
    if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) p += 3;
  }
  const oscuros = m.reduce((n, f) => n + f.filter(Boolean).length, 0), total = size * size;
  p += Math.floor(Math.abs(oscuros * 20 - total * 10) / total) * 10;
  return p;
}

export function qrMatriz(texto, { mascara = null } = {}) {
  const datos = [...Buffer.from(String(texto), "utf8")];
  let ver = 1;
  while (ver <= 9 && 4 + 8 + datos.length * 8 > palabrasDatos(ver) * 8) ver++;
  if (ver > 9) throw new Error(`texto demasiado largo para el QR (${datos.length} bytes; máximo 180)`);
  const cap = palabrasDatos(ver) * 8;
  const bits = [];
  const push = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  push(0b0100, 4); push(datos.length, 8);
  for (const b of datos) push(b, 8);
  push(0, Math.min(4, cap - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) push(pad, 8);
  const cw = [];
  for (let i = 0; i < bits.length; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  const todas = eccIntercalado(cw, ver);
  let mejor = null;
  for (let mk = 0; mk < 8; mk++) {
    if (mascara !== null && mk !== mascara) continue;
    const m = construir(ver, todas, mk);
    const pen = mascara === null ? penalizacion(m) : 0;
    if (!mejor || pen < mejor.pen) mejor = { m, pen, mk };
  }
  return { size: mejor.m.length, version: ver, mascara: mejor.mk, modules: mejor.m };
}

export function qrSvg(texto, { modulo = 6, borde = 4 } = {}) {
  const { size, modules } = qrMatriz(texto);
  const t = size + borde * 2;
  let d = "";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (modules[y][x]) d += `M${x + borde} ${y + borde}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${t} ${t}" width="${t * modulo}" height="${t * modulo}" shape-rendering="crispEdges" role="img" aria-label="Código QR"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
