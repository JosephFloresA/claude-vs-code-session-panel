// Pruebas de los aprendizajes del escribano (lógica pura: prompt, respuesta y aplicación a ficha e instrucciones).
import { test } from "node:test";
import assert from "node:assert/strict";
import { aplicarNoRepetir, aplicarReglas, buildAprendizajesPrompt, buildProponerPrompt, limpiarPropuesta, parseAprendizajes,
  vinetas, MAX_NO_REPETIR, SECCION_REGLAS } from "../src/flujos/aprendizajes.mjs";

const FICHA = `# Ficha · demo

## Estado actual
Algo.

## En curso / reservas
- (vacío)

## Hilos
| Hilo | Estado | Bitácora |
|---|---|---|
| a | Activo | [hilos/a.md](hilos/a.md) |
`;

test("parseAprendizajes: SIN_CAMBIOS, JSON con ruido, límites y JSON roto", () => {
  assert.deepEqual(parseAprendizajes("SIN_CAMBIOS"), { ok: true, sin_cambios: true, no_repetir: null, reglas: [] });
  const r = parseAprendizajes('Aquí va:\n```json\n{"no_repetir": ["- No usar Stop-Process sin admin (acceso denegado; [2026-12-01])"], "reglas_nuevas": ["Responde siempre en español", "x"]}\n```');
  assert.equal(r.ok, true);
  assert.deepEqual(r.no_repetir, ["No usar Stop-Process sin admin (acceso denegado; [2026-12-01])"]);
  assert.deepEqual(r.reglas, ["Responde siempre en español"], "descarta líneas demasiado cortas");
  const muchas = parseAprendizajes(JSON.stringify({ no_repetir: Array.from({ length: 9 }, (_, i) => `error número ${i} largo`), reglas_nuevas: [] }));
  assert.equal(muchas.no_repetir.length, MAX_NO_REPETIR);
  assert.equal(parseAprendizajes('{"no_repetir": null, "reglas_nuevas": []}').sin_cambios, true);
  assert.equal(parseAprendizajes("{roto").ok, false);
  assert.equal(parseAprendizajes("nada").reason, "sin_json");
});

test("aplicarNoRepetir: crea la sección antes de Hilos, la reemplaza y no reescribe si es igual", () => {
  const a = aplicarNoRepetir(FICHA, ["Evitar X (falla Y; [2026-12-01])"]);
  assert.ok(a.indexOf("## No repetir") < a.indexOf("## Hilos"));
  assert.deepEqual(vinetas(a, "No repetir"), ["Evitar X (falla Y; [2026-12-01])"]);
  assert.ok(a.includes("hilos/a.md"), "la tabla de hilos queda");
  assert.equal(aplicarNoRepetir(a, ["Evitar X (falla Y; [2026-12-01])"]), null, "igual: no se escribe");
  const b = aplicarNoRepetir(a, ["Evitar X (falla Y; [2026-12-01])", "Hacer Z antes de W (rompe; [2026-12-01])"]);
  assert.equal(vinetas(b, "No repetir").length, 2);
  assert.equal(b.match(/## No repetir/g).length, 1);
  assert.equal(aplicarNoRepetir(FICHA, null), null);
  assert.equal(aplicarNoRepetir(FICHA, []), null, "sin sección y sin líneas: nada");
  const sinHilos = aplicarNoRepetir("# Ficha\n\n## Estado\nx\n", ["Algo que evitar aquí"]);
  assert.ok(sinHilos.trimEnd().endsWith("- Algo que evitar aquí"));
});

test("aplicarReglas: crea el archivo, agrega a la sección, no duplica y respeta lo escrito a mano", () => {
  const a = aplicarReglas(null, ["Responde siempre en español"], { project: "demo", fecha: "2026-12-01", sid: "abcdef1234" });
  assert.equal(a.agregadas, 1);
  assert.ok(a.text.startsWith("# Instrucciones · demo"));
  assert.deepEqual(vinetas(a.text, SECCION_REGLAS), ["Responde siempre en español ([2026-12-01], chat abcdef12)"]);
  assert.equal(aplicarReglas(a.text, ["responde SIEMPRE en espanol."], { project: "demo", fecha: "2026-12-02" }), null, "duplicada (sin tildes ni mayúsculas)");
  const mano = "# Instrucciones · demo\n\n## Convenciones\n- No toques la rama main\n";
  const b = aplicarReglas(mano, ["No toques la rama main", "Corre npm test antes de cada commit"], { project: "demo", fecha: "2026-12-01" });
  assert.equal(b.agregadas, 1, "lo que ya está a mano no se repite");
  assert.ok(b.text.startsWith(mano.trimEnd()), "lo escrito a mano queda igual");
  const c = aplicarReglas(b.text, ["Usa pnpm en vez de npm"], { project: "demo", fecha: "2026-12-03" });
  assert.deepEqual(vinetas(c.text, SECCION_REGLAS).map((l) => l.split(" (")[0]), ["Corre npm test antes de cada commit", "Usa pnpm en vez de npm"]);
  assert.equal(c.text.match(/## Reglas aprendidas/g).length, 1);
  assert.equal(aplicarReglas("", ["Una regla bastante larga"], { project: "demo", fecha: "2026-12-01", max: 20 }), null, "se pasaría del límite");
});

test("prompts: principal pide no_repetir, hilo no; proponer conserva Reglas aprendidas", () => {
  const p = buildAprendizajesPrompt({ project: "demo", sid: "abcdef1234", principal: true, noRepetir: ["A evitar"], reglas: [], texto: "USUARIO: hola", fecha: "2026-12-01" });
  assert.match(p, /"no_repetir": \[\.\.\.\] o null/);
  assert.match(p, /- A evitar/);
  const h = buildAprendizajesPrompt({ project: "demo", sid: "abcdef1234", principal: false, texto: "x", fecha: "2026-12-01" });
  assert.match(h, /SIEMPRE null/);
  const q = buildProponerPrompt({ project: "demo", ficha: "# Ficha", hilos: [{ nombre: "a", texto: "# Hilo a" }], actual: "" });
  assert.match(q, /Reglas aprendidas/);
  assert.match(q, /<hilo nombre="a">/);
  assert.equal(limpiarPropuesta("```markdown\n# Instrucciones · demo\n- x\n```", "demo"), "# Instrucciones · demo\n- x\n");
  assert.ok(limpiarPropuesta("- solo una regla", "demo").startsWith("# Instrucciones · demo"));
});
