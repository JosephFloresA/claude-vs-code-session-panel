// Copia de solo lectura del código que muestra la pizarra (espejo, visor y recorrido). Proceso aparte para no bloquear
// el panel: node src/pizarra/extraer.mjs <carpeta de la pizarra> <datos.json>
// Solo lectura sobre los repos: únicamente `git rev-parse`, `git show`, `git log`, `git blame`, `git diff-tree` y `git cat-file -s`.
// Repos: ARQ.repos (id, nombre, commit = «Hoy») y DATOS.codigo.repos (nombre, ruta, rama del plan, base).
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const STATIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'static') + path.sep;
const DIR = path.resolve(process.argv[2] || '.') + path.sep;
const OUT = DIR + 'codigo' + path.sep;
const MAX = 400 * 1024;

// ---- modelo: el mismo que usa el espejo (bloque PURE de la pizarra) ----
const ctx = { console, matchMedia: () => ({ matches: false }) };
ctx.window = ctx; ctx.document = { documentElement: { getAttribute() { return null }, setAttribute() {} }, createElement() { return {} } };
ctx.localStorage = { getItem() { return null }, setItem() {} };
vm.createContext(ctx);
ctx.DATOS = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
vm.runInContext(fs.readFileSync(DIR + 'arquitectura.js', 'utf8'), ctx, { filename: 'arquitectura.js' });
for (const f of ['motor/lienzo.js', 'motor/modelo.js', 'motor/diff.js']) vm.runInContext(fs.readFileSync(STATIC + f, 'utf8'), ctx, { filename: f });
const html = fs.readFileSync(STATIC + 'pizarra.html', 'utf8');
const code = html.split('/*PURE-START*/')[1].split('/*PURE-END*/')[0];
const m = ctx.Modelo.armar(ctx.ARQ, ctx.DATOS), capaPor = {};
m.capas.forEach(c => { capaPor[c.id] = c; });
const P = vm.runInContext('(function(m,Lienzo,capaPor,MENOS,ARQ,DATOS,Modelo){' + code + ';return PURE;})', ctx)(m, ctx.Lienzo, capaPor, '-', ctx.ARQ, ctx.DATOS, ctx.Modelo);
const T = P.T, K = ctx.DATOS.codigo || {};

// ---- repos: id de ARQ → carpeta (la ruta que trae el espacio del proyecto) ----
const REPO_DIR = {}, REPO_POR_NOMBRE = {};
(ctx.ARQ.repos || []).forEach(r => { REPO_POR_NOMBRE[r.nombre] = r.id; });
(K.repos || []).forEach(r => { const id = REPO_POR_NOMBRE[r.nombre]; if (id && r.ruta && fs.existsSync(r.ruta)) REPO_DIR[id] = r.ruta; });
const HOY_REF = ((K.repos || []).find(r => r.base) || {}).base || 'origin/develop';
// Los repos sin commit ni rama (p. ej. fuentes externas) no tienen código que copiar.
const faltan = (ctx.ARQ.repos || []).filter(r => (r.commit || r.rama) && !REPO_DIR[r.id]).map(r => r.nombre);
if (faltan.length) { console.error('sin carpeta local para: ' + faltan.join(', ')); process.exit(2); }

// ---- git de solo lectura ----
function git(repo, args) { return spawnSync('git', ['-C', REPO_DIR[repo], ...args], { maxBuffer: 64 * 1024 * 1024 }); }
function sha(repo, ref) { const r = git(repo, ['rev-parse', '--verify', '--quiet', ref + '^{commit}']); return r.status === 0 ? r.stdout.toString().trim() : null; }
function tam(repo, sh, ruta) { const r = git(repo, ['cat-file', '-s', sh + ':' + ruta]); return r.status === 0 ? +r.stdout.toString().trim() : null; }
function leer(repo, sh, ruta) { const r = git(repo, ['show', sh + ':' + ruta]); return r.status === 0 ? r.stdout : null; }

// ---- archivos del espejo y de DATOS ----
const nodos = Object.keys(T.nodos).map(k => T.nodos[k]).filter((n, i, a) => n.tipo === 'archivo' && a.findIndex(x => x.key === n.key) === i).sort((a, b) => a.key < b.key ? -1 : 1);
// «Hoy» = el commit de develop sobre el que se extrajo la arquitectura (ARQ.repos[].commit). Si develop ya avanzó (p. ej. fusionó
// la rama del plan), origin/develop actual ya no sirve de «antes»: se guarda aparte como hoyActual.
const hoySha = {}, hoyActual = {};
for (const r of Object.keys(REPO_DIR)) {
  hoyActual[r] = sha(r, HOY_REF);
  const a = (ctx.ARQ.repos || []).filter(x => x.id === r)[0];
  hoySha[r] = (a && a.commit && sha(r, a.commit)) || hoyActual[r];
}
// rama del plan por repo, de DATOS (local o origin/)
const planRef = {};
(K.repos || []).forEach(r => {
  const id = REPO_POR_NOMBRE[r.nombre]; if (!id || !r.rama) return;
  for (const ref of [r.rama, 'origin/' + r.rama]) { const s = sha(id, ref); if (s) { planRef[id] = { ref, sha: s, rama: r.rama }; break; } }
});

// ---- guardia de secretos ----
const SECRETOS = [/dapi[0-9a-f]{20,}/i, /AccountKey=/i, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /(password|pwd|passwd)\s*=\s*[^;\s'"]{4,}[;'"]?.*(server|host|database|data source)/i,
  /(server|host|data source)=.*(password|pwd)=[^;\s]{3,}/i, /\b(?:ghp|gho|ghs)_[A-Za-z0-9]{30,}/, /\bAKIA[0-9A-Z]{16}\b/, /xox[abp]-[A-Za-z0-9-]{10,}/, /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/,
  /(client[_-]?secret|secret|token|api[_-]?key|password|passwd|pwd)["']?\s*[:=]\s*["'][A-Za-z0-9+/=_\-]{24,}["']/i, /(sig=|sv=)[A-Za-z0-9%+/=]{30,}/];
const secretos = {};
function limpiar(texto, clave) {
  let n = 0;
  const l = texto.split('\n').map(x => { if (SECRETOS.some(r => r.test(x))) { n++; return '[línea omitida: posible secreto]'; } return x; });
  if (n) secretos[clave] = (secretos[clave] || 0) + n;
  return l.join('\n');
}
function esBinario(buf) { const n = Math.min(buf.length, 8000); for (let i = 0; i < n; i++) if (buf[i] === 0) return true; return false; }

const TMP = DIR + 'codigo.nuevo' + path.sep;
fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });

// ---- procedencia: log y blame (solo lectura) ----
const claves = new Set(nodos.map(n => n.key));
const commitsMeta = {};
const sinCorreo = t => String(t || '').replace(/<[^<>\s]*@[^<>\s]*>/g, '').replace(/\S+@\S+\.\S+/g, '');
function meta(repo, sh) {
  const k = sh.slice(0, 12); if (commitsMeta[k]) return k;
  const r = git(repo, ['show', '-s', '--format=%H%x1f%an%x1f%aI%x1f%s%x1f%b', sh]); if (r.status !== 0) return k;
  const [h, an, ai, subj, ...resto] = r.stdout.toString().split('\x1f');
  const body = sinCorreo(resto.join('\x1f')).split('\n').filter(l => !SECRETOS.some(x => x.test(l))).join('\n').trim().slice(0, 600);
  const txt = subj + '\n' + body, ab = [...new Set([...txt.matchAll(/AB#(\d+)/g)].map(x => +x[1]))];
  const pr = [...new Set([...txt.matchAll(/(?:Merged PR|PR) (\d+)|\(#(\d+)\)/g)].map(x => +(x[1] || x[2])))];
  const f = git(repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sh]).stdout.toString().split('\n').filter(Boolean).map(x => repo + ':' + x).filter(x => claves.has(x));
  commitsMeta[k] = { r: repo, s: subj.slice(0, 200), b: body, a: an, d: ai.slice(0, 10), ab, pr, f: f.slice(0, 60) };
  return k;
}
function logArchivo(repo, hoy, plan, ruta) {
  const r = git(repo, ['log', '--no-merges', '--format=%H', hoy ? hoy + '..' + plan : plan, '--', ruta]);
  return r.status === 0 ? r.stdout.toString().split('\n').filter(Boolean).map(h => meta(repo, h)) : [];
}
// blame de las líneas cambiadas (por bloque; en borrados puros, la línea vecina): corridas [b0, b1, sha12] con b en base 0
function blameArchivo(repo, plan, ruta, D, nB) {
  if (!nB) return [];
  const rs = D.hunks.map(h => [Math.min(nB - 1, h.bi), Math.min(nB, h.bi + Math.max(h.nb, 1))]).sort((a, b) => a[0] - b[0]), m2 = [];
  rs.forEach(r => { const u = m2[m2.length - 1]; if (u && r[0] <= u[1]) u[1] = Math.max(u[1], r[1]); else m2.push(r.slice()); });
  if (!m2.length) return [];
  const L = m2.length > 60 ? ['-L', '1,' + nB] : m2.flatMap(r => ['-L', (r[0] + 1) + ',' + r[1]]);
  const o = git(repo, ['blame', '--porcelain', ...L, plan, '--', ruta]); if (o.status !== 0) return [];
  const por = {}; for (const ln of o.stdout.toString().split('\n')) { const mt = /^([0-9a-f]{40}) \d+ (\d+)/.exec(ln); if (mt) por[+mt[2] - 1] = mt[1]; }
  const runs = [], idx = Object.keys(por).map(Number).sort((a, b) => a - b);
  idx.forEach(i => { const k = meta(repo, por[i]), u = runs[runs.length - 1]; if (u && u[2] === k && u[1] === i) u[1] = i + 1; else runs.push([i, i + 1, k]); });
  return runs;
}

// «antes» de cada bloque: blame sobre el commit de «Hoy» de las líneas viejas que el bloque reemplaza o borra; en inserciones puras,
// el blame de las dos líneas vecinas (aproximado). Una entrada por bloque, en el orden de calcDiff: {ai, bi, na, runs:[[a0,a1,sha12]], vec:[sha12]}
function antesArchivo(repo, hoy, ruta, D, nA) {
  if (!nA || !D.hunks.length) return [];
  const rs = [];
  D.hunks.forEach(h => { if (h.na) rs.push([h.ai, Math.min(nA, h.ai + h.na)]); else { if (h.ai - 1 >= 0) rs.push([h.ai - 1, Math.min(nA, h.ai)]); if (h.ai < nA) rs.push([h.ai, h.ai + 1]); } });
  rs.sort((a, b) => a[0] - b[0]); const m2 = [];
  rs.forEach(r => { const u = m2[m2.length - 1]; if (u && r[0] <= u[1]) u[1] = Math.max(u[1], r[1]); else m2.push(r.slice()); });
  const L = m2.length > 60 ? ['-L', '1,' + nA] : m2.flatMap(r => ['-L', (r[0] + 1) + ',' + r[1]]);
  const o = git(repo, ['blame', '--porcelain', ...L, hoy, '--', ruta]); if (o.status !== 0) return [];
  const por = {}; for (const ln of o.stdout.toString().split('\n')) { const mt = /^([0-9a-f]{40}) \d+ (\d+)/.exec(ln); if (mt) por[+mt[2] - 1] = mt[1]; }
  return D.hunks.map(h => {
    const e = { ai: h.ai, bi: h.bi, na: h.na, runs: [], vec: [] };
    if (h.na) { for (let i = h.ai; i < h.ai + h.na && i < nA; i++) if (por[i]) { const k = meta(repo, por[i]), u = e.runs[e.runs.length - 1]; if (u && u[2] === k && u[1] === i) u[1] = i + 1; else e.runs.push([i, i + 1, k]); } }
    else [h.ai - 1, h.ai].forEach(i => { if (i >= 0 && i < nA && por[i]) { const k = meta(repo, por[i]); if (e.vec.indexOf(k) < 0) e.vec.push(k); } });
    return e;
  });
}
// historia del archivo hasta «Hoy»: los últimos 5 commits que lo tocaron
function historiaArchivo(repo, hoy, ruta) {
  const r = git(repo, ['log', '-n', '5', '--no-merges', '--format=%H', hoy, '--', ruta]);
  return r.status === 0 ? r.stdout.toString().split('\n').filter(Boolean).map(h => meta(repo, h)) : [];
}
// líneas que un commit agregó en CHANGELOG, README, Configuration e implementation_history (solo lectura: git show)
const DOCS_ORDEN = [/implementation_history\.md$/, /CHANGELOG\.md$/, /Configuration\.md$/, /README\.md$/];
function docsDeCommit(repo, k) {
  const r = git(repo, ['show', '--format=', '--unified=0', k, '--', '*implementation_history.md', '*CHANGELOG.md', '*Configuration.md', '*README.md']);
  if (r.status !== 0) return [];
  const por = {}; let f = null;
  for (const ln of r.stdout.toString().split('\n')) {
    if (ln.startsWith('+++ ')) { f = ln.slice(4).replace(/^b\//, ''); if (f === '/dev/null') f = null; continue; }
    if (ln.startsWith('---') || !f || !ln.startsWith('+')) continue;
    const t = sinCorreo(ln.slice(1)).replace(/\s+$/, ''); if (!t.trim()) continue;
    if (SECRETOS.some(x => x.test(t))) continue;
    (por[f] = por[f] || []).push(t.length > 420 ? t.slice(0, 420) + '…' : t);
  }
  const out = []; let resto = 40;
  Object.keys(por).sort((a, b) => { const ia = DOCS_ORDEN.findIndex(x => x.test(a)), ib = DOCS_ORDEN.findIndex(x => x.test(b)); return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib) || (a < b ? -1 : 1); }).forEach(f => {
    if (resto <= 0) return; const l = por[f].slice(0, resto); resto -= l.length; out.push({ f, l, total: por[f].length });
  });
  return out;
}
const indice = {}; let n = 0, conHoy = 0, conPlan = 0, saltados = { binario: 0, grande: 0 }, bytes = 0, conPlanDatos = 0;
const planArch = {}; // clave -> true si DATOS lista el archivo
nodos.forEach(nd => { if (nd.arch.length) planArch[nd.key] = true; });
for (const nd of nodos) {
  const repo = nd.repo, ruta = nd.ruta, clave = nd.key, id = 'f' + String(++n).padStart(4, '0');
  const ent = { id, repo, ruta, lineas: 0, tiene_hoy: false, tiene_plan: false, bytes: 0, estado: 'ok' };
  const pr = planArch[clave] ? planRef[repo] : null;
  const versiones = {};
  for (const [k, ref] of [['hoy', hoySha[repo] ? { ref: HOY_REF, sha: hoySha[repo] } : null], ['plan', pr]]) {
    if (!ref) continue;
    const tm = tam(repo, ref.sha, ruta); if (tm == null) continue;           // el archivo no existe en esa versión
    if (tm > MAX) { ent.estado = 'demasiado grande'; ent.bytes = Math.max(ent.bytes, tm); saltados.grande++; continue; }
    const buf = leer(repo, ref.sha, ruta); if (!buf) continue;
    if (esBinario(buf)) { ent.estado = 'binario'; saltados.binario++; continue; }
    versiones[k] = { ref: ref.ref, sha: ref.sha, texto: limpiar(buf.toString('utf8'), clave) };
  }
  if (ent.estado === 'ok') {
    ent.tiene_hoy = !!versiones.hoy; ent.tiene_plan = !!versiones.plan;
    if (!versiones.hoy && !versiones.plan) ent.estado = pr ? 'no existe' : 'no existe en develop';
  }
  if (ent.estado === 'ok') {
    const t = (versiones.plan || versiones.hoy).texto; ent.lineas = t.split('\n').length; ent.bytes = Buffer.byteLength(t);
    ent.hoy_sha = versiones.hoy ? versiones.hoy.sha : null; ent.plan_sha = versiones.plan ? versiones.plan.sha : null;
    if (planArch[clave]) conPlanDatos++;
    const o = { repo, ruta, hoy: versiones.hoy || null, plan: versiones.plan || null };
    if (o.plan) {
      const A = o.hoy ? P.lineasDe(o.hoy.texto) : [], B = P.lineasDe(o.plan.texto), D = P.calcDiff(A, B);
      o.commits = logArchivo(repo, o.hoy ? o.hoy.sha : null, o.plan.sha, ruta); o.blame = blameArchivo(repo, o.plan.sha, ruta, D, B.length);
      o.antes = o.hoy ? antesArchivo(repo, o.hoy.sha, ruta, D, A.length) : []; o.historia = o.hoy ? historiaArchivo(repo, o.hoy.sha, ruta) : [];
      ent.hunks = D.hunks.length; ent.mas = D.mas; ent.menos = D.menos; ent.n_commits = o.commits.length;
    }
    const txt = "window.__codigo(" + JSON.stringify(id) + "," + JSON.stringify(o) + ");\n";
    fs.writeFileSync(TMP + id + '.js', txt); bytes += Buffer.byteLength(txt);
    if (o.hoy) conHoy++; if (o.plan) conPlan++;
  }
  ent.planArchivo = !!planArch[clave];
  indice[clave] = ent;
}
// docs agregados por cada commit (después de reunir todos los commits citados)
let conDocs = 0;
Object.keys(commitsMeta).forEach(k => { const d = docsDeCommit(commitsMeta[k].r, k); if (d.length) { commitsMeta[k].docs = d; conDocs++; } });
const metaGlobal = { generado: new Date().toISOString(), hoy: HOY_REF, hoySha, hoyActual, planRef, nota: 'Copia de solo lectura (git show) de los repos del producto; no versionar.' };
fs.writeFileSync(TMP + 'commits.js', 'window.__commits = ' + JSON.stringify(commitsMeta) + ';\n');
fs.writeFileSync(TMP + 'indice.js', 'window.__indice = ' + JSON.stringify(indice) + ';\nwindow.__indiceMeta = ' + JSON.stringify(metaGlobal) + ';\n');
const total = Object.keys(indice).length;
// cambia la carpeta entera al final: la pizarra nunca ve una copia a medias
fs.rmSync(OUT, { recursive: true, force: true }); fs.renameSync(TMP, OUT);
console.log(JSON.stringify({ archivos_en_indice: total, con_codigo: Object.values(indice).filter(e => e.estado === 'ok').length, con_hoy: conHoy, con_plan: conPlan, binarios: saltados.binario, demasiado_grandes: saltados.grande,
  sin_version: Object.values(indice).filter(e => /no existe/.test(e.estado)).length, bytes_js: bytes, planRef, hoySha, hoyActual }, null, 1));
console.log('commits distintos:', Object.keys(commitsMeta).length, '· con docs:', conDocs);
console.log('secretos omitidos (archivo: líneas):', JSON.stringify(secretos));
