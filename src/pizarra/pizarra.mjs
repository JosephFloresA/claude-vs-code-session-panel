/**
 * Pizarra del proyecto: tablero de la arquitectura + espejo de archivos + visor de código + flujos + recorrido de cambios.
 * El código de la página es genérico (src/pizarra/static). Los datos de cada proyecto viven FUERA del repo, en
 * <DATA_DIR>/pizarra/<slug>/ (PANEL_PIZARRA_DIR lo cambia), porque traen código y nombres del producto:
 *   arquitectura.js   window.ARQ: componentes, relaciones, capas, cambios y dudas (lo arma un agente; se importa)
 *   flujos_def.js     Flujos.definir({ archivos, especificaciones, extras }): los flujos «antes y después»
 *   codigo/           copia de solo lectura del código (extraer.mjs: indice.js, commits.js y un <id>.js por archivo)
 *   recorrido.js      tarjetas «por qué» numeradas (recorrido.mjs, con Sonnet alto)
 * datos.js no se guarda: es el espacio vigente del proyecto (espacio/proyecto.mjs), en vivo.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "../config.mjs";
import { datosPizarra } from "../espacio/proyecto.mjs";
import { ESFUERZO, MODELO, generar, leerRecorrido } from "./recorrido.mjs";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const STATIC = path.join(AQUI, "static");
export const PIZARRA_DIR = path.resolve(process.env.PANEL_PIZARRA_DIR || path.join(DATA_DIR, "pizarra"));
const SLUG_OK = /^[\w.-]+$/;
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const ESTATICOS = new Set(["base.css", "flujos.js", "motor/lienzo.js", "motor/modelo.js", "motor/diff.js", "motor/ui.js", "motor/ui.css"]);
const tareas = new Map();   // slug → { tipo, paso, inicio, fin?, ok?, error?, costo?, avisos? }

export function carpeta(slug) {
  if (!SLUG_OK.test(slug ?? "") || slug.startsWith(".")) throw new Error("slug inválido");
  return path.join(PIZARRA_DIR, slug);
}
const existe = (dir) => fs.existsSync(path.join(dir, "arquitectura.js"));

/**
 * DATOS de la pizarra: el espacio del proyecto, vivo. Si la carpeta trae codigo_plan.json, ese código (repos con su
 * rama del plan y su base fijas, archivos, hunks y piezas) reemplaza al del espacio: sirve cuando el plan ya se fusionó
 * en su base (el espacio deja de ver sus commits) o cuando los chats del proyecto no dejaron repos.
 */
function datosDe(slug, dir) {
  const d = datosPizarra(slug) ?? { proyecto: slug, contenido: {}, codigo: null, chats: [] };
  const f = path.join(dir, "codigo_plan.json");
  if (fs.existsSync(f)) { try { d.codigo = JSON.parse(fs.readFileSync(f, "utf8")); d.codigo_fijo = true; } catch {} }
  return d;
}

function repoDirs(dir, datos) {
  const c = {}; c.window = c; vm.createContext(c); vm.runInContext(fs.readFileSync(path.join(dir, "arquitectura.js"), "utf8"), c);
  const porNombre = Object.fromEntries((c.ARQ?.repos ?? []).map((r) => [r.nombre, r.id])), out = {};
  for (const r of datos?.codigo?.repos ?? []) { const id = porNombre[r.nombre]; if (id && r.ruta && fs.existsSync(r.ruta)) out[id] = r.ruta; }
  return out;
}

/** Estado para el panel: si hay pizarra, qué datos tiene y la última tarea. */
export function estado(slug) {
  const dir = carpeta(slug);
  if (!existe(dir)) return { existe: false, carpeta: dir, modelo: MODELO, esfuerzo: ESFUERZO, tarea: tareas.get(slug) ?? null };
  let rec = null, archivos = 0, codigoAt = null;
  try { const r = leerRecorrido(dir); if (r) rec = { generado: r.generado, modelo: r.modelo, pasos: r.pasos.length, capitulos: r.capitulos.length }; } catch {}
  try { const f = path.join(dir, "codigo", "indice.js"); archivos = fs.readdirSync(path.dirname(f)).filter((x) => /^f\d+\.js$/.test(x)).length; codigoAt = fs.statSync(f).mtime.toISOString(); } catch {}
  return { existe: true, carpeta: dir, flujos: fs.existsSync(path.join(dir, "flujos_def.js")), codigo_fijo: fs.existsSync(path.join(dir, "codigo_plan.json")), archivos, codigo_at: codigoAt, recorrido: rec,
    modelo: MODELO, esfuerzo: ESFUERZO, tarea: tareas.get(slug) ?? null };
}

/** Un archivo de la pizarra: { status, tipo, cuerpo }. rel = ruta bajo /api/flujos/<slug>/pizarra/. */
export function servir(slug, rel) {
  const dir = carpeta(slug);
  rel = decodeURIComponent(rel || "").replace(/^\/+/, "");
  if (rel === "" || rel === "index.html") {
    if (!existe(dir)) return { status: 404, tipo: TIPOS[".html"], cuerpo: vacio(dir) };
    return { status: 200, tipo: TIPOS[".html"], cuerpo: fs.readFileSync(path.join(STATIC, "pizarra.html")) };
  }
  if (rel === "datos.js") {
    return { status: 200, tipo: TIPOS[".js"], cuerpo: `window.DATOS = ${JSON.stringify(datosDe(slug, dir))};\n` };
  }
  if (ESTATICOS.has(rel)) return { status: 200, tipo: TIPOS[path.extname(rel)], cuerpo: fs.readFileSync(path.join(STATIC, rel)) };
  if (rel === "flujos_def.js" && !fs.existsSync(path.join(dir, rel))) return { status: 200, tipo: TIPOS[".js"], cuerpo: "/* sin flujos definidos para este proyecto */\n" };
  if (rel === "recorrido.js" && !fs.existsSync(path.join(dir, rel))) return { status: 404, tipo: TIPOS[".js"], cuerpo: "" };
  if (/^(arquitectura|flujos_def|recorrido)\.js$|^codigo\/(indice|commits|f\d{4,})\.js$/.test(rel)) {
    const f = path.join(dir, rel);
    if (!f.startsWith(dir + path.sep) || !fs.existsSync(f)) return { status: 404, tipo: TIPOS[".js"], cuerpo: "" };
    return { status: 200, tipo: TIPOS[".js"], cuerpo: fs.readFileSync(f) };
  }
  return { status: 404, tipo: "text/plain; charset=utf-8", cuerpo: "no existe" };
}

function vacio(dir) {
  const e = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset=utf-8><title>Pizarra</title><div style="font:15px/1.5 system-ui;padding:28px;max-width:640px;color:#475569">
<h2 style="margin:0 0 8px;color:#0f172a">Este proyecto todavía no tiene pizarra</h2>
<p>La pizarra necesita el modelo de arquitectura del producto (<code>arquitectura.js</code>). Se importa una vez con:</p>
<pre style="background:#f1f5f9;padding:10px;border-radius:6px;white-space:pre-wrap">node scripts/pizarra_importar.mjs &lt;carpeta con arquitectura.js&gt; &lt;proyecto&gt;</pre>
<p>Carpeta de datos: <code>${e(dir)}</code>. Después, el código y el recorrido se actualizan desde el panel.</p></div>`;
}

// ---------- tareas en segundo plano (una por proyecto) ----------
function correr(slug, tipo, fn) {
  const t = tareas.get(slug);
  if (t && !t.fin) return { ok: false, reason: `ya hay una tarea en curso: ${t.tipo}` };
  const nueva = { tipo, paso: "en cola", inicio: new Date().toISOString() };
  tareas.set(slug, nueva);
  Promise.resolve().then(() => fn((p) => { nueva.paso = p; }))
    .then((r) => Object.assign(nueva, { fin: new Date().toISOString(), ok: !!r?.ok, error: r?.ok ? null : r?.reason ?? null, costo: r?.costo ?? 0, avisos: (r?.avisos ?? []).slice(0, 30), resumen: r?.resumen ?? null, paso: r?.ok ? "listo" : "falló" }))
    .catch((e) => Object.assign(nueva, { fin: new Date().toISOString(), ok: false, error: String(e?.message ?? e).slice(0, 400), paso: "falló" }));
  return { ok: true, tarea: nueva };
}

/** Rehace la copia del código (git de solo lectura) en un proceso aparte. */
export function actualizarCodigo(slug) {
  const dir = carpeta(slug);
  if (!existe(dir)) return { ok: false, reason: "sin pizarra" };
  return correr(slug, "codigo", (paso) => new Promise((ok) => {
    const datos = datosDe(slug, dir);
    if (!datos?.codigo?.repos?.length) return ok({ ok: false, reason: "el espacio del proyecto no trae repos con su ruta y rama" });
    const f = path.join(dir, ".datos_extraer.json");
    fs.writeFileSync(f, JSON.stringify(datos));
    paso("leyendo los repos (solo lectura)");
    let out = "", err = "";
    const ch = spawn(process.execPath, [path.join(AQUI, "extraer.mjs"), dir, f], { windowsHide: true });
    ch.stdout.on("data", (d) => { out += d; }); ch.stderr.on("data", (d) => { err += d; });
    ch.on("close", (code) => {
      try { fs.unlinkSync(f); } catch {}
      if (code !== 0) return ok({ ok: false, reason: (err || out || `salida ${code}`).trim().slice(-400) });
      let resumen = null; try { resumen = JSON.parse(out.slice(out.indexOf("{"), out.indexOf("\n}") + 2)); } catch {}
      ok({ ok: true, resumen });
    });
  }));
}

/** Regenera el recorrido. modo "todo" (todas las tarjetas) o "nuevos" (solo los bloques sin tarjeta). */
export function regenerarRecorrido(slug, modo = "todo") {
  const dir = carpeta(slug);
  if (!existe(dir)) return { ok: false, reason: "sin pizarra" };
  if (!fs.existsSync(path.join(dir, "codigo", "indice.js"))) return { ok: false, reason: "falta la copia del código: actualízala primero" };
  return correr(slug, `recorrido (${modo})`, async (paso) => {
    const datos = datosDe(slug, dir);
    return generar(dir, { repoDir: repoDirs(dir, datos), datos, modo: modo === "nuevos" ? "nuevos" : "todo", progreso: paso });
  });
}
