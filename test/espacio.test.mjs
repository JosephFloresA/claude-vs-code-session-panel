import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { armarPrompt, parsearRespuesta, planEnTranscripcion } from "../src/espacio/espacio.mjs";
import { normalizar } from "../src/espacio/contenido.mjs";
import { armarPromptCodigo, extractoDiffs, normalizarCodigo, parsearPatch, recolectar } from "../src/espacio/codigo.mjs";

const ejemplo = () => normalizar({
  objetivo: "Migrar el servicio de facturas a colas",
  contexto: { problema: "Las facturas se procesan en línea y se caen con picos", glosario: [{ termino: "cola", def: "buzón de mensajes" }, { termino: "", def: "sin término" }] },
  ahora: { linea: "Paso 2 de 3", alerta: "x".repeat(200), pregunta: { texto: "¿Uso SQS o Kafka?", cuando: "10:42" } },
  plan: { titulo: "Migración", pasos: [{ texto: "Productor", estado: "hecho", repo: "facturas" }, { texto: "Consumidor", estado: "en_curso" }, { texto: "Corte", estado: "raro" }] },
  arquitectura: {
    grupos: [{ id: "app", nombre: "Aplicación" }, { id: "infra", nombre: "Infraestructura" }],
    nodos: [{ id: "api", nombre: "API", grupo: "app", estado: "existia" }, { id: "cola", nombre: "Cola", grupo: "infra", estado: "en_curso" },
      { id: "worker", nombre: "Worker", grupo: "fantasma", estado: "pendiente" }, { id: "viejo", nombre: "Nodo v1", tipo: "datos" }, { id: "api", nombre: "repetido" }],
    flujos: [{ de: "api", a: "cola", verbo: "publica", estado: "hecho" }, { de: "cola", a: "worker", verbo: "entrega" }, { de: "api", a: "nadie" }],
  },
  mediciones: { series: [{ titulo: "Latencia", unidad: "ms", barras: [{ etiqueta: "hoy", valor: "120,5" }, { etiqueta: "malo", valor: "n/a" }] }, { titulo: "vacía", barras: [] }] },
  riesgos: [{ texto: "Mensajes duplicados", prob: "alta", impacto: "enorme" }],
  pendientes: [{ texto: "Elegir broker", quien: "usuario", tipo: "pregunta", critico: true }],
  errores: [{ cuando: "04-dic", que: "timeout del consumidor", arreglo: "subir visibilidad" }],
  inconsistencias: ["73 vs 54 tests", { texto: "otra" }],
  repos: [{ ruta: "C:/repos/facturas", rama: "feat/colas" }, { rama: "sin ruta" }],
});

test("normalizar v2: estados, grupos, ids únicos, flujos válidos, números y valores por defecto", () => {
  const c = ejemplo();
  assert.equal(c.plan.pasos[2].estado, "pendiente");
  assert.deepEqual(c.arquitectura.nodos.map((n) => n.id), ["api", "cola", "worker", "viejo"]);
  assert.equal(c.arquitectura.nodos[2].grupo, "", "grupo inexistente queda vacío");
  assert.equal(c.arquitectura.nodos[3].estado, "existia", "un nodo v1 sin estado queda como existia");
  assert.equal(c.arquitectura.flujos.length, 2);
  assert.equal(c.arquitectura.flujos[1].estado, "existia");
  assert.equal(c.mediciones.series.length, 1);
  assert.deepEqual(c.mediciones.series[0].barras, [{ etiqueta: "hoy", valor: 120.5, nota: "" }]);
  assert.equal(c.riesgos[0].impacto, "medio");
  assert.equal(c.ahora.alerta.length, 90);
  assert.equal(c.ahora.pregunta, "¿Uso SQS o Kafka?");
  assert.equal(c.contexto.glosario.length, 1);
  assert.deepEqual(c.inconsistencias, ["73 vs 54 tests", "otra"]);
  assert.equal(c.repos.length, 1);
  assert.equal(c.pendientes[0].critico, true);
});

test("normalizar: un contenido v1 guardado antes sigue siendo válido", () => {
  const v1 = { objetivo: "x", ahora: { haciendo: "a", espera: "", siguiente: "b" }, plan: { pasos: [{ texto: "p", estado: "hecho" }] },
    arquitectura: { resumen: "r", nodos: [{ id: "a", nombre: "A", tipo: "componente" }], flujos: [], decisiones: [] }, decisiones: [], pendientes: [], datos: [] };
  const c = normalizar(v1);
  assert.equal(c.arquitectura.nodos[0].estado, "existia");
  assert.deepEqual(c.historia.antes.pasos, []);
  assert.deepEqual(c.riesgos, []);
  assert.deepEqual(normalizar({}).repos, []);
});

test("parsearRespuesta: SIN_CAMBIOS, JSON envuelto y basura", () => {
  assert.deepEqual(parsearRespuesta("SIN_CAMBIOS"), { sinCambios: true });
  const r = parsearRespuesta('Aquí va:\n```json\n{"objetivo":"hola","plan":{"pasos":[{"texto":"a","estado":"hecho"}]}}\n```');
  assert.equal(r.contenido.objetivo, "hola");
  assert.equal(r.contenido.plan.pasos[0].estado, "hecho");
  assert.ok(parsearRespuesta("no sé").error);
  assert.ok(parsearRespuesta("{malo}").error);
  assert.ok(parsearRespuesta("[1,2]").error);
});

test("planEnTranscripcion: toma el último plan no rechazado del modo plan", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "espacio-")), "t.jsonl");
  const uso = (id, plan) => JSON.stringify({ type: "assistant", timestamp: "2026-12-04T10:00:00Z", message: { content: [{ type: "tool_use", id, name: "ExitPlanMode", input: { plan } }] } });
  const res = (id, err) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: err, content: "x" }] } });
  fs.writeFileSync(f, [uso("a", "# Plan A"), res("a", false), uso("b", "# Plan B"), res("b", true), ""].join("\n"));
  assert.equal(planEnTranscripcion(f).texto, "# Plan A");
  fs.appendFileSync(f, `${uso("c", "# Plan C")}\n`);
  assert.equal(planEnTranscripcion(f).texto, "# Plan C");
  assert.equal(planEnTranscripcion(f, fs.statSync(f).size), null);
});

test("armarPrompt: esquema v2, reglas nuevas, plan aprobado una sola vez", () => {
  const c = ejemplo();
  c.plan.texto = "TEXTO LITERAL DEL PLAN";
  const p = armarPrompt({ titulo: "t", cwd: "c", vigente: c, plan: { texto: c.plan.texto }, todos: [{ status: "in_progress", content: "algo" }], delta: "hola" });
  assert.match(p, /PLAN APROBADO/);
  assert.match(p, /"repos"/);
  assert.match(p, /«riesgos»/);
  assert.equal(p.split("TEXTO LITERAL DEL PLAN").length - 1, 1);
  assert.match(p, /\[in_progress\] algo/);
});

const PATCH = `diff --git a/app/cola.py b/app/cola.py
new file mode 100644
--- /dev/null
+++ b/app/cola.py
@@ -0,0 +1,2 @@
+def publicar(m):
+    return m
diff --git a/app/api.py b/app/api.py
--- a/app/api.py
+++ b/app/api.py
@@ -1,3 +1,3 @@
 def crear(f):
-    procesar(f)
+    publicar(f)
     return f
\\ No newline at end of file
`;

test("parsearPatch: archivos nuevos, +/− y líneas de contexto", () => {
  const a = parsearPatch(PATCH);
  assert.equal(a.length, 2);
  assert.deepEqual([a[0].ruta, a[0].nuevo, a[0].mas, a[0].menos], ["app/cola.py", true, 2, 0]);
  assert.deepEqual([a[1].ruta, a[1].nuevo, a[1].mas, a[1].menos], ["app/api.py", false, 1, 1]);
  assert.deepEqual(a[1].hunks[0].lineas.map(([t]) => t).join(""), " -+ ");
});

test("recolectar: commits desde la base, cambios sin commit y archivos nuevos; huella estable", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "espacio-git-"));
  const g = (...a) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe" });
  g("init", "-q", "-b", "main"); g("config", "user.email", "t@example.com"); g("config", "user.name", "t"); g("config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(dir, "api.py"), "def crear(f):\n    procesar(f)\n");
  g("add", "."); g("commit", "-qm", "base");
  g("branch", "base-ref");
  fs.writeFileSync(path.join(dir, "api.py"), "def crear(f):\n    publicar(f)\n");
  g("commit", "-qam", "usa la cola");
  fs.writeFileSync(path.join(dir, "cola.py"), "def publicar(m):\n    return m\n");
  const r = await recolectar([{ ruta: dir, base: "base-ref" }, { ruta: path.join(dir, "no-existe") }]);
  assert.equal(r.repos.length, 1);
  assert.equal(r.repos[0].commits.length, 1);
  assert.equal(r.repos[0].commits[0].msg, "usa la cola");
  assert.equal(r.repos[0].sin_commit, true);
  assert.deepEqual(r.archivos.map((a) => [a.ruta, a.origen === "wt", a.nuevo, a.mas, a.menos]), [["api.py", false, false, 1, 1], ["cola.py", true, true, 2, 0]]);
  const r2 = await recolectar([{ ruta: dir, base: "base-ref" }]);
  assert.equal(r2.huella, r.huella);
  assert.equal(await recolectar([{ ruta: path.join(dir, "no-existe") }]), null);

  const ext = extractoDiffs(r);
  assert.match(ext, /usa la cola/);
  assert.match(ext, /cola\.py \(nuevo\)/);
  assert.match(armarPromptCodigo({ titulo: "t", extracto: ext, vigente: null }), /<diffs>/);

  const hunkApi = Object.keys(r.hunks).find((k) => r.hunks[k].archivo === r.archivos[0].id);
  const cod = normalizarCodigo({
    grupos: [{ id: "app", nombre: "App" }],
    piezas: [{ id: "api", nombre: "API", grupo: "app", estado: "cambiado", archivos: [r.archivos[0].id, "inventado"], hunks: [hunkApi, "x_h9"], antes: ["llama a procesar"], despues: ["publica en la cola"] },
      { id: "cola", nombre: "Cola", estado: "agregado" }, { id: "swap", nombre: "Swap", estado: "raro" }],
    flujos: [{ de: "api", a: "cola", verbo: "publica", estado: "agregado" }, { de: "api", a: "nadie" }],
    clave: ["api", "fantasma"],
  }, r);
  assert.deepEqual(cod.piezas[0].archivos, [r.archivos[0].id]);
  assert.deepEqual(cod.piezas[0].hunks, [hunkApi]);
  assert.equal(cod.piezas[2].estado, "sin_cambio");
  assert.equal(cod.flujos.length, 1);
  assert.deepEqual(cod.clave, ["api"]);
  assert.deepEqual(Object.keys(cod.hunks), [hunkApi]);
  assert.ok(cod.hunks[hunkApi].lineas.some(([t, l]) => t === "+" && l.includes("publicar(f)")), "el hunk sale tal cual de git");
});

test("armarPrompt: un espacio v1 se rehace completo y no admite SIN_CAMBIOS", () => {
  const p = armarPrompt({ titulo: "t", cwd: "c", vigente: { objetivo: "x" }, delta: "", primera: true, rehacer: true });
  assert.match(p, /REHAZLO COMPLETO/);
  assert.doesNotMatch(p, /responde solo: SIN_CAMBIOS/);
});
