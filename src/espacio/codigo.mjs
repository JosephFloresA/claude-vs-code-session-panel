/**
 * Codigo del espacio de trabajo: los cambios reales (git) de los repos donde el chat edita, explicados por Haiku.
 *
 * 1. recolectar(repos): por cada repo que la pasada de estado detecto (contenido.repos: ruta, rama, base) lee con git,
 *    solo lectura y sin shell, los commits base..HEAD y lo que esta sin commit (diff de HEAD + archivos nuevos sin
 *    seguimiento). Cada archivo y cada hunk recibe un id estable.
 * 2. Si la huella de esos diffs no cambio desde la ultima pasada de codigo, no se llama a Haiku.
 * 3. armarPromptCodigo: Haiku recibe los commits, el stat por archivo y un extracto de cada hunk, y devuelve las piezas
 *    (agregada, cambiada, quitada…), su antes y despues y que hunks muestran cada una. Nunca escribe codigo: la pagina
 *    muestra los hunks tal cual salen de git, por id.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const s = (v, n) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const uno = (v, permitidos, def) => (permitidos.includes(v) ? v : def);
const lista = (v, max, fn) => (Array.isArray(v) ? v : []).map(fn).filter(Boolean).slice(0, max);
const ident = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24);

const MAX_COMMITS = 20, MAX_ARCHIVO_NUEVO = 80_000, MAX_HUNK_LINEAS = 90, MAX_HUNKS_PAGINA = 40, MAX_PROMPT_DIFF = 90_000;
export const ESTADOS_CAMBIO = ["agregado", "cambiado", "quitado", "sin_cambio", "pendiente", "descartado"];
const BASES = ["origin/develop", "origin/main", "origin/master"];

const execFileP = promisify(execFile);
async function git(cwd, args, { max = 20 * 1024 * 1024 } = {}) {
  const { stdout } = await execFileP("git", ["-C", cwd, "-c", "core.quotepath=off", ...args], { encoding: "utf8", maxBuffer: max, windowsHide: true, timeout: 30_000 });
  return stdout;
}
const intentar = async (fn) => { try { return await fn(); } catch { return null; } };

/** Divide un patch de git en archivos y hunks: [{ ruta, nuevo, borrado, mas, menos, hunks: [{ header, lineas: [[t, texto]] }] }]. */
export function parsearPatch(texto) {
  const archivos = [];
  let a = null, h = null;
  for (const linea of String(texto ?? "").split("\n")) {
    if (linea.startsWith("diff --git ")) {
      const m = linea.match(/^diff --git a\/(.+?) b\/(.+)$/);
      a = { ruta: m ? m[2] : linea.slice(11), nuevo: false, borrado: false, mas: 0, menos: 0, hunks: [] };
      archivos.push(a); h = null; continue;
    }
    if (!a) continue;
    if (!h) {
      if (linea.startsWith("new file mode") || linea === "--- /dev/null") a.nuevo = true;
      if (linea.startsWith("deleted file mode") || linea === "+++ /dev/null") a.borrado = true;
      const b = linea.match(/^\+\+\+ b\/(.+)$/); if (b) a.ruta = b[1];
    }
    if (linea.startsWith("@@")) { h = { header: linea, lineas: [] }; a.hunks.push(h); continue; }
    if (!h) continue;
    const t = linea[0];
    if (t === "+") { a.mas++; h.lineas.push(["+", linea.slice(1)]); }
    else if (t === "-") { a.menos++; h.lineas.push(["-", linea.slice(1)]); }
    else if (t === " ") h.lineas.push([" ", linea.slice(1)]);
    else if (linea.startsWith("\\")) continue;
  }
  return archivos;
}

async function baseDe(ruta, base) {
  for (const b of [base, ...BASES].filter(Boolean)) {
    const mb = (await intentar(() => git(ruta, ["merge-base", b, "HEAD"])))?.trim();
    if (mb) return { ref: b, sha: mb };
  }
  return null;
}

/** Lee los cambios de los repos. Devuelve { repos, archivos, hunks, huella } o null si no hay nada. */
export async function recolectar(repos = []) {
  const out = { repos: [], archivos: [], hunks: {} };
  const vistos = new Set();
  for (const r of repos) {
    const top = fs.existsSync(r.ruta) ? (await intentar(() => git(r.ruta, ["rev-parse", "--show-toplevel"])))?.trim() : null;
    if (!top || vistos.has(path.resolve(top))) continue;
    vistos.add(path.resolve(top));
    const ri = out.repos.length;
    const rama = (await intentar(() => git(top, ["rev-parse", "--abbrev-ref", "HEAD"])))?.trim() ?? r.rama;
    const base = await baseDe(top, r.base);
    const commits = base
      ? ((await intentar(() => git(top, ["log", "--reverse", `--max-count=${MAX_COMMITS}`, "--format=%h%x09%H%x09%cI%x09%s", `${base.sha}..HEAD`]))) ?? "")
        .split("\n").filter(Boolean).map((l) => { const [corto, hash, fecha, ...msg] = l.split("\t"); return { corto, hash, fecha, msg: msg.join("\t") }; })
      : [];
    const remoto = (await intentar(() => git(top, ["remote", "get-url", "origin"])))?.trim();
    const nombre = (remoto && remoto.replace(/\.git$/, "").split(/[/:]/).filter(Boolean).at(-1)) || path.basename(top);
    const repo = { i: ri, ruta: top, nombre, rama, base: base?.ref ?? null, commits, sin_commit: false };
    out.repos.push(repo);
    const agregar = (origen, patch) => {
      for (const a of parsearPatch(patch)) {
        const id = `r${ri}_${origen}_${out.archivos.length}`;
        out.archivos.push({ id, repo: ri, origen, ruta: a.ruta, nuevo: a.nuevo, borrado: a.borrado, mas: a.mas, menos: a.menos, n_hunks: a.hunks.length });
        a.hunks.forEach((h, k) => { out.hunks[`${id}_h${k}`] = { archivo: id, header: h.header, lineas: h.lineas }; });
      }
    };
    for (const c of commits) agregar(c.corto, (await intentar(() => git(top, ["show", "--format=", "--no-color", c.hash]))) ?? "");
    const wt = (await intentar(() => git(top, ["diff", "--no-color", "HEAD"]))) ?? "";
    const nuevos = ((await intentar(() => git(top, ["ls-files", "--others", "--exclude-standard"]))) ?? "").split("\n").filter(Boolean);
    let wtPatch = wt;
    for (const f of nuevos.slice(0, 40)) {
      let txt = null;
      try { const st = fs.statSync(path.join(top, f)); if (st.size <= MAX_ARCHIVO_NUEVO) txt = fs.readFileSync(path.join(top, f), "utf8"); } catch {}
      if (txt == null || txt.includes("\u0000")) continue;
      const lineas = txt.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
      wtPatch += `\ndiff --git a/${f} b/${f}\nnew file mode 100644\n--- /dev/null\n+++ b/${f}\n@@ -0,0 +1,${lineas.length} @@\n${lineas.map((l) => `+${l}`).join("\n")}\n`;
    }
    if (wtPatch.trim()) { repo.sin_commit = true; agregar("wt", wtPatch); }
  }
  if (!out.archivos.length) return null;
  out.huella = crypto.createHash("sha256").update(JSON.stringify([out.repos.map((r) => [r.ruta, r.rama, r.base, r.commits.map((c) => c.hash)]), out.archivos.map((a) => [a.ruta, a.origen, a.mas, a.menos]), Object.values(out.hunks).map((h) => h.lineas.length)])).digest("hex").slice(0, 16);
  return out;
}

const origenTexto = (repo, origen) => (origen === "wt" ? "sin commit" : `commit ${origen}`);

/** Extracto de los diffs para Haiku: stat por archivo y las primeras lineas de cada hunk, hasta MAX_PROMPT_DIFF. */
export function extractoDiffs(r) {
  const partes = [];
  for (const repo of r.repos) {
    partes.push(`## repo ${repo.nombre} · rama ${repo.rama} · base ${repo.base ?? "?"}`);
    for (const c of repo.commits) partes.push(`commit ${c.corto} (${c.fecha?.slice(0, 16) ?? ""}): ${c.msg}`);
    if (repo.sin_commit) partes.push("cambios sin commit en el árbol de trabajo");
  }
  partes.push("\n## archivos (id · origen · ruta · +/−)");
  for (const a of r.archivos) partes.push(`${a.id} · ${origenTexto(r.repos[a.repo], a.origen)} · ${a.ruta}${a.nuevo ? " (nuevo)" : ""}${a.borrado ? " (borrado)" : ""} · +${a.mas} −${a.menos}`);
  partes.push("\n## hunks (id, encabezado y primeras líneas)");
  let largo = partes.join("\n").length;
  for (const [id, h] of Object.entries(r.hunks)) {
    const a = r.archivos.find((x) => x.id === h.archivo);
    const cuerpo = h.lineas.filter(([t]) => t !== " ").slice(0, 30).map(([t, l]) => `${t}${l.slice(0, 160)}`).join("\n");
    const bloque = `### ${id} · ${a?.ruta} · ${h.header.slice(0, 120)}\n${cuerpo}`;
    if (largo + bloque.length > MAX_PROMPT_DIFF) { partes.push(`(… ${Object.keys(r.hunks).length} hunks en total; el resto no cabe)`); break; }
    partes.push(bloque); largo += bloque.length + 1;
  }
  return partes.join("\n");
}

export const SYSTEM_CODIGO = `Explicas los cambios de código de un chat entre un usuario y Claude Code para alguien que sabe programar pero no conoce este código. Escribes en español, conciso y exacto. Nunca inventas código ni cifras: solo describes lo que muestran los diffs y la conversación. Respondes solo con un objeto JSON válido.`;

export const ESQUEMA_CODIGO = `{
  "titulo": "una frase: qué cambia en el código, en conjunto",
  "grupos": [ { "id": "snake_case", "nombre": "zona del sistema, de izquierda a derecha (repo, librería, job, volumen, catálogo…)" } ],
  "piezas": [ {
    "id": "snake_case (usa el id del nodo de la arquitectura vigente si es la misma pieza)",
    "nombre": "≤ 22", "detalle": "≤ 34", "grupo": "id de grupo",
    "estado": "agregado|cambiado|quitado|sin_cambio|pendiente|descartado",
    "fase": "fase del plan", "origen": "commit corto o «sin commit» (vacío si no tiene código)",
    "archivos": ["id de archivo de la lista"],
    "que": "qué es esta pieza", "porque": "por qué cambió (decisión o error de la conversación)",
    "antes": [ "3-5 pasos cortos (≤ 26) de cómo funcionaba antes; vacío si es nueva" ],
    "despues": [ "3-5 pasos cortos (≤ 26) de cómo funciona ahora; vacío si se quitó" ],
    "hunks": [ "ids de los 1-3 hunks que mejor muestran el cambio" ],
    "explicacion": "2-4 frases: qué hacía antes, qué hace ahora y por qué, leyendo esos hunks"
  } ],
  "flujos": [ { "de": "id", "a": "id", "verbo": "≤ 18", "estado": "agregado|cambiado|quitado|sin_cambio|pendiente" } ],
  "clave": [ "ids de las 3-6 piezas donde más cambió el comportamiento (se explican en detalle)" ],
  "dudas": [ "lo que la conversación dice y los diffs no muestran, o al revés" ]
}`;

export function armarPromptCodigo({ titulo, extracto, vigente }) {
  const arq = vigente?.arquitectura;
  return `Con los diffs de abajo arma el plano de cambios del código con exactamente este esquema:
${ESQUEMA_CODIGO}
Reglas:
- Una pieza por componente del sistema (módulo, job, tabla, carpeta, configuración), no una por archivo. Incluye también las piezas que no cambian pero dan contexto (sin_cambio) y las que el plan dice que faltan (pendiente, sin archivos ni hunks).
- «quitado» solo si los diffs borran el archivo o la conducta; «descartado» si la conversación dice que se previó y se decidió no hacerlo.
- «archivos» y «hunks» solo con ids que existen en la lista. Hasta 18 piezas y 26 flujos; cada flujo une dos ids de piezas.
- «antes»/«despues» describen el flujo de la pieza, no el código línea a línea.
- Sin texto fuera del JSON.

Chat: «${titulo ?? "(sin título)"}»
${arq?.nodos?.length ? `\n<arquitectura_vigente>\n${JSON.stringify({ grupos: arq.grupos, nodos: arq.nodos.map((n) => ({ id: n.id, nombre: n.nombre, grupo: n.grupo, estado: n.estado, fase: n.fase })) })}\n</arquitectura_vigente>\n` : ""}${vigente ? `\n<contexto>\n${JSON.stringify({ objetivo: vigente.objetivo, plan: vigente.plan?.pasos, decisiones: vigente.decisiones, errores: vigente.errores })}\n</contexto>\n` : ""}
<diffs>
${extracto}
</diffs>`;
}

/** Deja la respuesta de Haiku en forma, con solo ids que existen, y adjunta los hunks referenciados (tal cual git). */
export function normalizarCodigo(o, r) {
  if (!o || typeof o !== "object" || !r) return null;
  const archIds = new Set(r.archivos.map((a) => a.id));
  const grupos = lista(o.grupos, 6, (g) => (ident(g?.id) && s(g?.nombre, 40) ? { id: ident(g.id), nombre: s(g.nombre, 40) } : null)).filter((g, i, a) => a.findIndex((x) => x.id === g.id) === i);
  const gids = new Set(grupos.map((g) => g.id));
  const piezas = lista(o.piezas, 18, (p) => {
    const id = ident(p?.id);
    if (!id || !s(p?.nombre, 22)) return null;
    return {
      id, nombre: s(p.nombre, 22), detalle: s(p.detalle, 34), grupo: gids.has(ident(p.grupo)) ? ident(p.grupo) : "",
      estado: uno(p.estado, ESTADOS_CAMBIO, "sin_cambio"), fase: s(p.fase, 24), origen: s(p.origen, 24),
      archivos: lista(p.archivos, 10, (a) => (archIds.has(a) ? a : null)),
      que: s(p.que, 300), porque: s(p.porque, 300),
      antes: lista(p.antes, 5, (t) => s(t, 26) || null), despues: lista(p.despues, 5, (t) => s(t, 26) || null),
      hunks: lista(p.hunks, 3, (h) => (r.hunks[h] ? h : null)), explicacion: s(p.explicacion, 600),
    };
  }).filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);
  const pids = new Set(piezas.map((p) => p.id));
  const flujos = lista(o.flujos, 26, (f) => {
    const de = ident(f?.de), a = ident(f?.a);
    return pids.has(de) && pids.has(a) && de !== a ? { de, a, verbo: s(f.verbo, 18), estado: uno(f.estado, ESTADOS_CAMBIO, "sin_cambio") } : null;
  });
  const usados = [...new Set(piezas.flatMap((p) => p.hunks))].slice(0, MAX_HUNKS_PAGINA);
  const hunks = Object.fromEntries(usados.map((id) => { const h = r.hunks[id]; return [id, { ...h, lineas: h.lineas.slice(0, MAX_HUNK_LINEAS), recortado: h.lineas.length > MAX_HUNK_LINEAS ? h.lineas.length - MAX_HUNK_LINEAS : 0 }]; }));
  return {
    titulo: s(o.titulo, 160), grupos, piezas, flujos,
    clave: lista(o.clave, 6, (c) => (pids.has(ident(c)) ? ident(c) : null)),
    dudas: lista(o.dudas, 6, (t) => s(t, 240) || null),
    repos: r.repos.map(({ i, ...x }) => x), archivos: r.archivos, hunks, huella: r.huella,
  };
}
