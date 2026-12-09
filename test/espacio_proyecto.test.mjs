import { test } from "node:test";
import assert from "node:assert/strict";
import { armarPrompt } from "../src/espacio/espacio.mjs";
import { normalizar } from "../src/espacio/contenido.mjs";
import { anclarFases, armarPromptProyecto } from "../src/espacio/proyecto.mjs";
import { paginaHtml } from "../src/espacio/pagina.mjs";

const fases = (estados) => normalizar({
  objetivo: "Migrar el servicio de facturas a colas",
  plan: { titulo: "Migración", pasos: estados.map((e, i) => ({ texto: `Fase ${i + 1} · paso ${i + 1}`, estado: e })) },
});

test("anclarFases: conserva objetivo, nombres y orden; toma estado y evidencia nuevos", () => {
  const vig = fases(["hecho", "en_curso", "pendiente"]);
  const nuevo = normalizar({
    objetivo: "Fase 2 en prueba esta semana",
    plan: { titulo: "otro", pasos: [{ texto: "fase 2 · PASO 2", estado: "hecho", evidencia: "run 123" }, { texto: "Fase X inventada", estado: "en_curso" }] },
  });
  const r = anclarFases(vig, nuevo);
  assert.equal(r.objetivo, "Migrar el servicio de facturas a colas");
  assert.equal(r.plan.titulo, "Migración");
  assert.deepEqual(r.plan.pasos.map((p) => [p.texto, p.estado]), [["Fase 1 · paso 1", "hecho"], ["Fase 2 · paso 2", "hecho"], ["Fase 3 · paso 3", "pendiente"]]);
  assert.equal(r.plan.pasos[1].evidencia, "run 123");
  const mismo = anclarFases(vig, fases(["hecho", "hecho", "en_curso"]).plan && normalizar({ plan: { pasos: [{ texto: "A", estado: "hecho" }, { texto: "B", estado: "hecho" }, { texto: "C", estado: "en_curso" }] } }));
  assert.deepEqual(mismo.plan.pasos.map((p) => [p.texto, p.estado]), [["Fase 1 · paso 1", "hecho"], ["Fase 2 · paso 2", "hecho"], ["Fase 3 · paso 3", "en_curso"]], "mismo largo: por posición");
  assert.equal(anclarFases(null, nuevo), nuevo);
});

const fuentes = (n = 2) => ({
  ficha: "# Ficha · Facturas\n## Objetivo\nColas para facturas", hilos: [{ name: "productor", estado: "activo", md: "# Hilo productor\nhecho" }], historias: [{ id: 101, title: "Colas", state: "Active" }],
  chats: Array.from({ length: n }, (_, i) => ({ title: `chat ${i}`, hilo: "productor", alive: i === 0, state: "quieto", last_activity: `2026-12-0${i + 1}T10:00:00Z`,
    e: normalizar({ objetivo: `obj ${i}`, proyecto: { slug: "facturas", fase: "Fase 2 · paso 2" }, ahora: { linea: `linea ${i}` }, decisiones: [{ texto: "usar SQS", porque: "gestionado" }] }) })),
});

test("armarPromptProyecto: solo fuentes (sin el vigente) y fases ancladas", () => {
  const p = armarPromptProyecto({ titulo: "Facturas", f: fuentes(), ancla: ["Fase 1 · paso 1", "Fase 2 · paso 2"] });
  assert.match(p, /FASES ANCLADAS: .*«Fase 1 · paso 1», «Fase 2 · paso 2»/);
  assert.match(p, /<ficha>\n# Ficha · Facturas/);
  assert.match(p, /# Hilo productor/);
  assert.match(p, /AB#101 Colas \(Active\)/);
  assert.match(p, /"fase_que_avanza":"Fase 2 · paso 2"/);
  assert.doesNotMatch(p, /espacio_vigente|SIN_CAMBIOS/, "el vigente no vuelve al prompt");
  assert.match(p, /no supongas que terminó/);
  assert.doesNotMatch(p, /«repos»: las carpetas locales/, "la regla de repos del chat no va");
  const sin = armarPromptProyecto({ titulo: "Facturas", f: fuentes(0), ancla: null });
  assert.doesNotMatch(sin, /FASES ANCLADAS/);
  assert.match(sin, /ningún chat del proyecto tiene espacio/);
});

test("armarPrompt de un chat de proyecto: acotado y con fase_proyecto de la lista", () => {
  const p = armarPrompt({ titulo: "t", cwd: "c", vigente: null, delta: "hola", primera: true, proyecto: { slug: "facturas", titulo: "Facturas", fases: ["Fase 1 · productor", "Fase 2 · consumidor"] } });
  assert.match(p, /parte del proyecto «Facturas»/);
  assert.match(p, /Deja vacíos «contexto», «arquitectura», «historia», «mediciones» y «riesgos»/);
  assert.match(p, /«fase_proyecto».*«Fase 2 · consumidor»/);
  assert.doesNotMatch(armarPrompt({ titulo: "t", cwd: "c", vigente: null, delta: "x" }), /fase_proyecto/);
});

test("normalizar: proyecto del chat (slug + fase, acepta fase_proyecto suelto)", () => {
  assert.deepEqual(normalizar({ proyecto: { slug: "facturas" }, fase_proyecto: "Fase 2" }).proyecto, { slug: "facturas", fase: "Fase 2" });
  assert.deepEqual(normalizar({}).proyecto, { slug: "", fase: "" });
});

const conPlano = () => normalizar({
  objetivo: "Migrar facturas a colas", ahora: { linea: "Fase 2 de 3" },
  plan: { pasos: [{ texto: "Fase 1", estado: "hecho" }, { texto: "Fase 2", estado: "en_curso" }] },
  arquitectura: { nodos: [{ id: "api", nombre: "API", estado: "existia" }, { id: "cola", nombre: "Cola", estado: "en_curso" }], flujos: [{ de: "api", a: "cola", verbo: "publica" }] },
  historia: { antes: { titulo: "en línea", texto: "se caía" }, despues: { titulo: "con cola", texto: "aguanta picos" } },
  riesgos: [{ texto: "duplicados", prob: "alta", impacto: "alto" }],
});

test("página de un chat de proyecto: franja con enlace y sin las secciones globales", () => {
  const html = paginaHtml(conPlano(), null, { modo: "chat", titulo: "chat", proyecto: { slug: "facturas", titulo: "Facturas", fase: "Fase 2", url: "/api/flujos/facturas/espacio/pagina" } });
  assert.match(html, /id="proyecto"/);
  assert.match(html, /href="\/api\/flujos\/facturas\/espacio\/pagina"/);
  assert.match(html, /este chat avanza <b>Fase 2<\/b>/);
  for (const id of ["plano", "historia", "riesgos"]) assert.doesNotMatch(html, new RegExp(`<section[^>]*id="${id}"`), id);
  assert.match(html, /id="ahora"/);
  const solo = paginaHtml(conPlano(), null, { modo: "chat", titulo: "chat" });
  assert.match(solo, /<section[^>]*id="plano"/, "un chat sin proyecto conserva su plano");
});

test("página del proyecto: encabezado con el objetivo, chats y plano", () => {
  const chats = [{ session_id: "11111111-1111-1111-1111-111111111111", title: "productor", hilo: "productor", alive: true, state: "trabajando", last_activity: "2026-12-05T10:00:00Z", fase: "Fase 2", linea: "corre la prueba", tiene_espacio: true },
    { session_id: "22222222-2222-2222-2222-222222222222", title: "viejo", alive: false, last_activity: "2026-12-01T10:00:00Z", tiene_espacio: false }];
  const html = paginaHtml(conPlano(), null, { modo: "proyecto", titulo: "Facturas", workspace: "Proyecto · Facturas", chats });
  assert.match(html, /Espacio del proyecto · Proyecto · Facturas/);
  assert.match(html, /<h1>Migrar facturas a colas<\/h1>/);
  assert.match(html, /id="chats"/);
  assert.match(html, /corre la prueba/);
  assert.match(html, /Sin espacio de chat/);
  assert.match(html, /<section[^>]*id="plano"/);
  assert.match(html, /no lee las conversaciones ni escribe en la ficha/);
  assert.ok(html.indexOf('id="chats"') < html.indexOf('id="plano"'), "chats antes del plano");
});

test("faseDeLista: lleva la fase del chat a un nombre exacto de la lista", async () => {
  const { faseDeLista } = await import("../src/espacio/espacio.mjs");
  const L = ["Fase 1 · Config", "Fase 3A · Re-ejecución", "Fase 3B · Validación", "Fase 4 · Swap + rollback"];
  assert.equal(faseDeLista("Fase 3 · Re-ejecución batch | Fase 4 · Swap + rollback automático", L), "Fase 4 · Swap + rollback");
  assert.equal(faseDeLista("fase 1 · config", L), "Fase 1 · Config");
  assert.equal(faseDeLista("Fase 3", L), "Fase 3A · Re-ejecución");
  assert.equal(faseDeLista("Otra cosa", L), "Otra cosa");
  assert.equal(faseDeLista("Fase 4 · Swap + rollback", L), "Fase 4 · Swap + rollback");
  assert.equal(faseDeLista("Fase 9", []), "Fase 9");
});

test("acotar: vacía lo global del chat y deja la fase exacta", async () => {
  const { acotar } = await import("../src/espacio/espacio.mjs");
  const c = conPlano();
  const r = normalizar({ ...c, ...acotar({ ...c, fase_proyecto: "Fase 1 | Fase 2" }, { slug: "facturas", fases: ["Fase 1 · productor", "Fase 2 · consumidor"] }) });
  assert.equal(r.arquitectura.nodos.length, 0);
  assert.equal(r.riesgos.length, 0);
  assert.equal(r.historia.antes.titulo, "");
  assert.deepEqual(r.proyecto, { slug: "facturas", fase: "Fase 2 · consumidor" });
  assert.equal(r.plan.pasos.length, 2, "los pasos del chat se quedan");
});

test("resumenGit: commits por repo, lo sin commit y la regla de que git manda", async () => {
  const { resumenGit } = await import("../src/espacio/proyecto.mjs");
  const r = { repos: [{ i: 0, nombre: "facturas", rama: "feat/colas", base: "origin/main", commits: [{ corto: "abc1234", fecha: "2026-12-05T10:00:00Z", msg: "feat: productor" }] },
    { i: 1, nombre: "infra", rama: "main", base: null, commits: [] }],
    archivos: [{ repo: 0, origen: "wt", ruta: "app/consumidor.py" }] };
  const g = resumenGit(r);
  assert.match(g, /### facturas · rama feat\/colas · desde origin\/main\n- abc1234 \(2026-12-05\) feat: productor\n- SIN COMMIT: 1 archivos \(consumidor\.py\)/);
  assert.match(g, /### infra · rama main\n- \(sin commits desde la base\)/);
  assert.equal(resumenGit(null), "");
  const p = armarPromptProyecto({ titulo: "F", f: fuentes(0), ancla: null, git: g });
  assert.match(p, /<commits_git>\n### facturas/);
  assert.match(p, /<commits_git> sale de git y MANDA/);
  assert.doesNotMatch(armarPromptProyecto({ titulo: "F", f: fuentes(0), ancla: null }), /<commits_git>\n/);
});
