// Voz de Jarvis (src/static/voz.js): palabra clave, texto para leer y respuestas dictadas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { despertar, paraHablar, interpretar, preguntaHablada, chatDeRespuesta } from "../src/static/voz.js";

test("despertar: solo atiende lo que empieza con Jarvis (y sus transcripciones típicas)", () => {
  assert.equal(despertar("Jarvis, ¿qué me espera?"), "¿qué me espera?");
  assert.equal(despertar("oye yarvis archiva los de ayer"), "archiva los de ayer");
  assert.equal(despertar("Jarvis"), "");
  assert.equal(despertar("le dije a Jarvis que no"), null);
  assert.equal(despertar("qué hora es"), null);
});

test("paraHablar: sin markdown, código, tablas ni ids; enlaces con su nombre; corta lo largo", () => {
  const md = "## Estado\n- **2** sesiones `trabajando`\n| a | b |\n|---|---|\n```bash\nnode x\n```\n[Abrir chat](/?chat=00000000-0000-4000-8000-000000000000) en alertas_trazabilidad";
  const t = paraHablar(md);
  assert.doesNotMatch(t, /[#*`|]|00000000|\/\?chat/);
  assert.match(t, /2 sesiones trabajando\./); assert.match(t, /código en el chat/); assert.match(t, /en alertas trazabilidad/); assert.doesNotMatch(t, /Abrir chat/);
  const largo = paraHablar("Una frase bastante larga para probar. ".repeat(30));
  assert.ok(largo.length < 520); assert.match(largo, /El resto está en el chat\.$/);
});

test("interpretar: sí/no para permisos; nada claro → null", () => {
  const p = { kind: "command" };
  assert.deepEqual(interpretar("Sí, dale", p).keys, ["1"]);
  assert.deepEqual(interpretar("apruébalo", p).keys, ["1"]);
  assert.deepEqual(interpretar("no, espera", p).keys, ["2"]);
  assert.equal(interpretar("mmm qué hace eso", p), null);
});

test("interpretar: preguntas por etiqueta, número o sí/no; varias preguntas se responden en pantalla", () => {
  const q = (ops, extra = {}) => ({ kind: "choice", questions: [{ question: "¿Lo lanzo?", options: ops.map((label) => ({ label })), ...extra }] });
  const sn = q(["Sí, lánzala", "No, espera"]);
  assert.deepEqual(interpretar("sí", sn).options, ["Sí, lánzala"]);
  assert.deepEqual(interpretar("no", sn).options, ["No, espera"]);
  const tres = q(["Alertas", "Follow up", "Herramientas"]);
  assert.deepEqual(interpretar("la segunda", tres).options, ["Follow up"]);
  assert.deepEqual(interpretar("herramientas", tres).options, ["Herramientas"]);
  assert.equal(interpretar("cualquiera", tres), null);
  assert.equal(interpretar("sí", q(["A", "B"], { multiSelect: true })), null);
});

test("preguntaHablada y chatDeRespuesta", () => {
  assert.match(preguntaHablada({ kind: "choice", questions: [{ question: "¿Cuál?", options: [{ label: "A" }, { label: "B" }] }] }), /¿Cuál\? 1: A\. 2: B\./);
  assert.match(preguntaHablada({ kind: "command", summary: "x", detail: { description: "Archivar el chat de ayer" } }), /permiso para: Archivar el chat de ayer\. ¿Apruebo\?/);
  assert.equal(chatDeRespuesta("listo [Abrir chat](/?chat=00000000-0000-4000-8000-000000000000)"), "00000000-0000-4000-8000-000000000000");
  assert.equal(chatDeRespuesta("sin enlace"), null);
});
