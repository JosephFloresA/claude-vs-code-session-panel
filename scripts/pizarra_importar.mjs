#!/usr/bin/env node
/**
 * Importa una pizarra de arquitectura al panel (una vez por proyecto).
 *   node scripts/pizarra_importar.mjs <origen> <proyecto> [--forzar]
 * <origen> trae arquitectura.js y, si los hay, flujos_def.js (en la raíz o en herramientas/), codigo/ (copia ya
 * extraída), recorrido.js (en la raíz o en codigo/) y codigo_plan.json (código del plan con rama y base fijas, que
 * reemplaza al del espacio del proyecto). Queda en <DATA_DIR>/pizarra/<proyecto>/ (o PANEL_PIZARRA_DIR).
 * Después, el código y el recorrido se ponen al día desde el panel (espacio del proyecto → Pizarra).
 */
import fs from "node:fs";
import path from "node:path";
import { carpeta } from "../src/pizarra/pizarra.mjs";

const [origen, slug, ...resto] = process.argv.slice(2);
if (!origen || !slug) { console.error("uso: node scripts/pizarra_importar.mjs <origen> <proyecto> [--forzar]"); process.exit(1); }
const src = path.resolve(origen), dst = carpeta(slug), forzar = resto.includes("--forzar");
const primero = (...xs) => xs.map((x) => path.join(src, x)).find((f) => fs.existsSync(f)) ?? null;

if (!fs.existsSync(path.join(src, "arquitectura.js"))) { console.error(`falta ${path.join(src, "arquitectura.js")}`); process.exit(2); }
if (fs.existsSync(path.join(dst, "arquitectura.js")) && !forzar) { console.error(`ya existe ${dst} (usa --forzar para reemplazar)`); process.exit(3); }
fs.mkdirSync(dst, { recursive: true });

const copiados = [];
const copiar = (de, a) => { fs.mkdirSync(path.dirname(a), { recursive: true }); fs.copyFileSync(de, a); copiados.push(path.relative(dst, a)); };
copiar(path.join(src, "arquitectura.js"), path.join(dst, "arquitectura.js"));
const fd = primero("flujos_def.js", "herramientas/flujos_def.js");
if (fd) copiar(fd, path.join(dst, "flujos_def.js"));
const rec = primero("recorrido.js", "codigo/recorrido.js");
if (rec) copiar(rec, path.join(dst, "recorrido.js"));
const cp = primero("codigo_plan.json");
if (cp) copiar(cp, path.join(dst, "codigo_plan.json"));
const cod = path.join(src, "codigo");
if (fs.existsSync(cod)) {
  fs.rmSync(path.join(dst, "codigo"), { recursive: true, force: true });
  for (const f of fs.readdirSync(cod)) if (/^(indice|commits|f\d{4,})\.js$/.test(f)) copiar(path.join(cod, f), path.join(dst, "codigo", f));
}
const n = (re) => copiados.filter((x) => re.test(x)).length;
console.log(JSON.stringify({ destino: dst, arquitectura: true, flujos: !!fd, recorrido: !!rec, codigo_fijo: !!cp, archivos_codigo: n(/f\d+\.js$/) }, null, 2));
