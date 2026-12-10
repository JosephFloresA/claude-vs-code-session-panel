import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pizarra-test-"));
process.env.PANEL_PIZARRA_DIR = TMP;
const { carpeta, servir, estado } = await import("../src/pizarra/pizarra.mjs");
const { erroresPaso, estructura, frases, llave, secciones } = await import("../src/pizarra/recorrido.mjs");

// Datos de ejemplo genéricos (ningún producto real).
const dir = path.join(TMP, "demo");
fs.mkdirSync(path.join(dir, "codigo"), { recursive: true });
fs.writeFileSync(path.join(dir, "arquitectura.js"), "window.ARQ = { producto: 'Demo', repos: [] };\n");
fs.writeFileSync(path.join(dir, "codigo", "indice.js"), "window.__indice = {};\n");
fs.writeFileSync(path.join(dir, "codigo", "f0001.js"), "window.__codigo && 1;\n");
fs.writeFileSync(path.join(TMP, "secreto.js"), "no debe salir\n");

test("carpeta: rechaza slugs con rutas o puntos al inicio", () => {
  assert.equal(carpeta("demo"), dir);
  for (const s of ["..", "../x", "a/b", ".oculto", "", "a b"]) assert.throws(() => carpeta(s));
});

test("servir: página, estáticos y datos de la lista blanca", () => {
  assert.equal(servir("demo", "").status, 200);
  assert.match(String(servir("demo", "").cuerpo), /<html|<!doctype/i);
  assert.equal(servir("demo", "motor/ui.js").status, 200);
  assert.equal(servir("demo", "arquitectura.js").status, 200);
  assert.equal(servir("demo", "codigo/f0001.js").status, 200);
  assert.equal(servir("demo", "flujos_def.js").status, 200, "sin flujos responde un stub");
  assert.equal(servir("demo", "recorrido.js").status, 404);
});

test("servir: nada fuera de la carpeta ni fuera de la lista", () => {
  for (const rel of ["../secreto.js", "..%2Fsecreto.js", "codigo/../../secreto.js", "codigo/x.js", "package.json", "%2e%2e/secreto.js", "motor/../../pizarra.mjs"]) {
    const r = servir("demo", rel);
    assert.equal(r.status, 404, rel);
    assert.doesNotMatch(String(r.cuerpo), /no debe salir/);
  }
});

test("servir y estado: proyecto sin pizarra", () => {
  const r = servir("vacio", "");
  assert.equal(r.status, 404);
  assert.match(r.cuerpo, /todavía no tiene pizarra/);
  assert.equal(estado("vacio").existe, false);
  const e = estado("demo");
  assert.equal(e.existe, true);
  assert.equal(e.archivos, 1);
  assert.equal(e.recorrido, null);
  assert.equal(e.codigo_fijo, false);
  fs.writeFileSync(path.join(dir, "codigo_plan.json"), "{}");
  assert.equal(estado("demo").codigo_fijo, true);
  fs.unlinkSync(path.join(dir, "codigo_plan.json"));
});

const paso = (o = {}) => ({
  titulo: "Lee la configuración desde el volumen",
  explicacion: "El cargador busca primero la carpeta del volumen. Si no existe, usa la del repo. Así el cambio no exige desplegar.",
  antes: "Antes la configuración solo venía del repo.",
  encaja: "Lo usa el proceso por lotes al empezar cada corrida.",
  fuentes: [{ tipo: "commit", ref: "abc1234" }],
  confianza: "alta",
  ...o,
});

test("frases y erroresPaso: paso válido y paso con fallas", () => {
  assert.equal(frases("Uno es así. Dos también. Tres al final."), 3);
  assert.deepEqual(erroresPaso(paso()), []);
  assert.deepEqual(erroresPaso(paso({ antes: "Antes las correas sin tag quedaban con `tag: null` en el YAML." })), [], "null citado como código no es marcador");
  assert.ok(erroresPaso(paso({ antes: "El valor queda null sin explicar." })).some((x) => /marcador/.test(x)));
  const e = erroresPaso(paso({ titulo: "", explicacion: "Una sola frase.", fuentes: [], confianza: "total", encaja: "escribe a x@example.com por si acaso." }));
  for (const t of [/título/, /explicacion tiene 1 frases/, /sin fuentes/, /confianza/, /correo/]) assert.ok(e.some((x) => t.test(x)), `${t} en ${e.join(" | ")}`);
});

test("estructura: conserva número y capítulo; lo nuevo va junto a su vecino del mismo archivo", () => {
  const h = (key, a, b) => ({ key, plan: [a, b], hoy: null });
  const viejos = [h("a.py", 1, 3), h("a.py", 10, 12), h("b.py", 5, 6)];
  const previo = {
    capitulos: [{ id: "c1", titulo: "Uno" }, { id: "c2", titulo: "Dos" }],
    pasos: [
      { n: "1.1", orden: 1, capitulo: "c1", archivo: "a.py", plan: [1, 3], hoy: null, pieza: "A" },
      { n: "1.2", orden: 2, capitulo: "c1", archivo: "a.py", plan: [10, 12], hoy: null },
      { n: "2.1", orden: 3, capitulo: "c2", archivo: "b.py", plan: [5, 6], hoy: null },
    ],
  };
  const nuevo = h("a.py", 5, 7), suelto = h("z.py", 1, 1);
  const r = estructura([...viejos, nuevo, suelto], previo);
  const por = new Map(r.pasos.map((p) => [llave(p.h), p]));
  assert.equal(por.get(llave(viejos[0])).n, "1.1");
  assert.equal(por.get(llave(viejos[0])).pieza, "A");
  assert.equal(por.get(llave(nuevo)).n, "1.2", "entra después de a.py:1-3");
  assert.equal(por.get(llave(viejos[1])).n, "1.3");
  assert.equal(por.get(llave(suelto)).capitulo, "c2", "sin vecino va al último capítulo");
  const hermano = h("b2.py", 1, 2), r2 = estructura([...viejos, hermano], { capitulos: [...previo.capitulos, { id: "c3", titulo: "Tres" }], pasos: previo.pasos });
  assert.equal(r2.pasos.find((p) => llave(p.h) === llave(hermano)).capitulo, "c2", "sin vecino en su archivo: junto a su carpeta");
  assert.equal(r.nuevos, 2);
  assert.deepEqual(r.pasos.map((p) => p.orden), [1, 2, 3, 4, 5]);
});

test("motor de flujos: definir, archivos y extras", () => {
  const c = { console }; c.window = c; vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(AQUI, "..", "src", "pizarra", "static", "flujos.js"), "utf8"), c);
  const F = c.Flujos;
  assert.ok(F && typeof F.definir === "function");
  assert.equal(F.especificaciones().length, 0);
  F.definir({ archivos: { x: { k: "demo/x.yml" } }, especificaciones: () => [{ id: "f1" }], extras: [{ titulo: "Sin flujo" }] });
  assert.equal(F.especificaciones().length, 1);
  assert.equal(F.extras()[0].titulo, "Sin flujo");
  assert.ok(F.archivos().x);
});

test("secciones: un archivo nuevo largo se corta por def/class y uno corto queda entero", () => {
  assert.deepEqual(secciones("a\nb\nc", "x.py"), [[1, 3]]);
  const fn = (nombre, n) => [`def ${nombre}():`, ...Array.from({ length: n - 1 }, (_, i) => `    x = ${i}`)];
  const L = [...fn("uno", 90), ...fn("dos", 5), ...fn("tres", 90), ...fn("cuatro", 90)];
  const r = secciones(L.join("\n"), "m.py");
  assert.equal(r[0][0], 1);
  assert.equal(r.at(-1)[1], L.length);
  for (let i = 1; i < r.length; i++) assert.equal(r[i][0], r[i - 1][1] + 1, "sin huecos ni solapes");
  assert.ok(r.every(([a, b]) => b - a + 1 <= 160), "ninguna pasa de 160 líneas");
  assert.ok(r.length >= 3, "corta en las funciones");
  assert.deepEqual(secciones(L.join("\n"), "datos.bin"), [[1, L.length]], "sin regla para la extensión: entero");
});
