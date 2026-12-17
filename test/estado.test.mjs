// Vista «Estado» (para el jefe): borrador, validación de la respuesta del modelo y versiones maduras. Carpeta temporal.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "estado-test-"));
process.env.PANEL_PROJECTS_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_SCRIBE = "0";

const { listFlujos } = await import("../src/flujos/modelo.mjs");
const C = await import("../src/flujos/cambios.mjs");
const H = await import("../src/flujos/historial.mjs");
const E = await import("../src/flujos/estado.mjs");

before(async () => { await H.iniciarHistorial("inicial: prueba"); });
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

function proyecto(slug, estado, bloqueos) {
  C.createProyecto(slug, `Proyecto ${slug}`, "obj");
  const fp = path.join(DIR, slug, "ficha.md");
  let t = fs.readFileSync(fp, "utf8").replace(/## Estado actual[\s\S]*?(?=\n## )/, `## Estado actual\n${estado}\n`);
  t = t.replace(/## Bloqueos[\s\S]*?(?=\n## )/, `## Bloqueos\n${bloqueos.map((b) => `- ${b}`).join("\n") || "- (ninguno)"}\n`);
  fs.writeFileSync(fp, t);
}

test("entradas: solo los marcados «para el jefe», con semáforo automático y mensaje", () => {
  proyecto("pe_a", "Avanza bien.", []);
  proyecto("pe_b", "Detenido.", ["Falta acceso al catálogo"]);
  proyecto("pe_c", "No va al jefe.", []);
  C.setAjustes("pe_a", { jefe: { incluir: true, mensaje: "Listo para producción" } });
  C.setAjustes("pe_b", { jefe: { incluir: true } });
  const es = E.entradas(listFlujos([]));
  assert.deepEqual(es.map((e) => e.slug), ["pe_a", "pe_b"]);
  assert.equal(es[0].semaforo, "verde");
  assert.equal(es[1].semaforo, "rojo");
  assert.equal(es[0].mensaje, "Listo para producción");
  assert.deepEqual(es[1].bloqueos, ["Falta acceso al catálogo"]);
});

test("proponer: sin modelo o con error devuelve la ficha tal cual; el mensaje del autor es el titular", async () => {
  const flujos = listFlujos([]);
  const r = await E.proponer(flujos, null);
  assert.equal(r.redaccion, "ficha");
  assert.equal(r.proyectos[0].titular, "Listo para producción");
  assert.equal(r.proyectos[0].origen, "ficha");
  const f = await E.proponer(flujos, async () => ({ ok: false, error: "timeout" }));
  assert.match(f.aviso, /Proyecto pe_a: timeout · Proyecto pe_b: timeout/);
  assert.equal(E.entradas({ projects: [] }).length, 0);
  assert.equal((await E.proponer({ projects: [] }, null)).reason, "sin_proyectos");
});

// PPTX mínimo (zip con una lámina) para probar el lector de texto sin depender de archivos reales.
function pptxDe(laminas) {
  const zlib = require("node:zlib");
  const partes = [], central = [];
  let off = 0;
  laminas.forEach((txt, i) => {
    const name = Buffer.from(`ppt/slides/slide${i + 1}.xml`);
    const xml = `<p:sld><a:p><a:r><a:t>${txt.replace(/&/g, "&amp;")}</a:t></a:r></a:p></p:sld>`;
    const data = zlib.deflateRawSync(Buffer.from(xml));
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(xml.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(xml.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    partes.push(h, name, data); central.push(c, name);
    off += 30 + name.length + data.length;
  });
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(laminas.length, 8); e.writeUInt16LE(laminas.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...partes, cd, e]);
}
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

test("textoPptx lee el texto de cada lámina y laminasDe elige las que hablan del proyecto", async () => {
  const F = await import("../src/flujos/estado-fuentes.mjs");
  const f = path.join(DIR, "deck.pptx");
  fs.writeFileSync(f, pptxDe(["Pool de agentes CI/CD dedicado para Data Science & MLOps", "Otro tema sin relación", "Circuit Designer: pedir grupo de seguridad por ServiceNow"]));
  const ls = F.textoPptx(f);
  assert.deepEqual(ls.map((l) => l.n), [1, 2, 3]);
  assert.equal(ls[0].texto, "Pool de agentes CI/CD dedicado para Data Science & MLOps");
  const decks = [{ archivo: "deck.pptx", mtime: Date.now(), laminas: ls }];
  const pool = F.laminasDe({ slug: "mlops_cicd_pool_separado", title: "Pool separado para aislar CI/CD de Data Science" }, decks);
  assert.deepEqual(pool.map((l) => l.n), [1]);
  const cd = F.laminasDe({ slug: "circuit_designer", title: "Circuit designer web y Databricks App" }, decks);
  assert.deepEqual(cd.map((l) => l.n), [3]);
  assert.equal(F.textoPptx(path.join(DIR, "no-existe.pptx")).length, 0);
});

test("fuentesDe: el prompt lleva las notas de chat, la ficha, los hilos activos y las láminas anteriores", () => {
  const p = { slug: "pe_a", title: "Circuit designer web", markdown: "# Ficha\n## Estado actual\nProd listo.", updated: "2026-12-09",
    chats: [{ note: "pedir permisos por service now", note_kind: "bloqueo", title: "Chat uno", last_activity: "2026-12-10T10:00:00Z" }, { note: null }],
    hilos: [{ name: "h1", mtime: "2026-12-09T00:00:00Z", markdown: "# Hilo\n## Estado al cierre\nApp desplegada.\n## Pendientes y bloqueos\nFalta MANAGE." },
      { name: "h2", mtime: null, markdown: "# Hilo\n## Estado al cierre\nresuelto" }], hilos_meta: { h2: { resuelto: "2026-12-01" } } };
  const e = { slug: "pe_a", titulo: "Circuit designer web", mensaje: "Ojo con el permiso", _p: p };
  const decks = [{ archivo: "d.pptx", mtime: Date.now(), laminas: [{ n: 4, texto: "Circuit designer web: solicitar el grupo por ServiceNow" }] }];
  const t = E.fuentesDe(e, decks);
  assert.match(t, /NOTAS DEL AUTOR EN SUS CHATS:\n- pedir permisos por service now \[bloqueo\]/);
  assert.match(t, /MENSAJE DEL AUTOR PARA EL JEFE \(respétalo\):\nOjo con el permiso/);
  assert.match(t, /FICHA[^\n]*2026-12-09/);
  assert.match(t, /\[hilo h1, 2026-12-09\]\nEstado al cierre:\nApp desplegada\./);
  assert.doesNotMatch(t, /hilo h2/, "los hilos resueltos no entran");
  assert.match(t, /LÁMINAS ANTERIORES[\s\S]*d\.pptx, lámina 4/);
});

test("proponer con modelo: una llamada por proyecto; lo que falla o viene mal queda con la ficha, sin ruido del CLI", async () => {
  const vistos = [];
  const modelo = async (prompt) => {
    vistos.push(prompt);
    if (prompt.includes("(pe_a)")) return { ok: true, cost: 0.01, text: "```json\n" + JSON.stringify({ titular: "**Producción** lista", avances: ["Todo `probado`"], bloqueos: [], siguiente: ["Desplegar"] }) + "\n```" };
    return { ok: false, error: 'Managed settings notices: "opusplan" in availableModels was ignored' };
  };
  const r = await E.proponer(listFlujos([]), modelo, { decks: [] });
  assert.equal(vistos.length, 2);
  assert.equal(r.redaccion, "modelo");
  assert.deepEqual(r.proyectos.map((p) => [p.slug, p.origen]), [["pe_a", "modelo"], ["pe_b", "ficha"]]);
  assert.equal(r.proyectos[0].titular, "Producción lista", "sin markdown");
  assert.deepEqual(r.proyectos[0].avances, ["Todo probado"]);
  assert.deepEqual(r.proyectos[1].bloqueos, ["Falta acceso al catálogo"]);
  assert.equal(r.aviso, "Proyecto pe_b: el modelo no respondió a tiempo");
  assert.equal(r.cost, 0.01);
  const basura = await E.proponer(listFlujos([]), async () => ({ ok: true, text: "no es json" }), { decks: [] });
  assert.equal(basura.redaccion, "ficha");
  assert.match(basura.aviso, /respuesta inválida/);
});

test("guardarVersion: congela en .estado/, limpia lo recibido, queda en git y se puede leer", async () => {
  const ahora = new Date(2026, 11, 10, 15, 30);
  const bad = E.guardarVersion({ proyectos: [] });
  assert.equal(bad.reason, "sin_proyectos");
  const r = E.guardarVersion({ titulo: "Follow-up", redaccion: "modelo", proyectos: [
    { slug: "pe_a", titulo: "A", semaforo: "azul", titular: "T", avances: ["a", "", "b"], bloqueos: [], siguiente: ["s"], origen: "modelo" },
    { slug: "../mal", titulo: "X" }, { slug: "pe_a", titulo: "duplicado" }] }, { ahora });
  assert.equal(r.ok, true);
  assert.equal(r.id, "2026-12-10_1530");
  assert.equal(r.proyectos, 1);
  assert.equal(E.guardarVersion({ proyectos: [{ slug: "pe_a" }] }, { ahora }).id, "2026-12-10_1530-2");
  const v = E.leerVersion(r.id);
  assert.equal(v.proyectos[0].semaforo, "verde");
  assert.deepEqual(v.proyectos[0].avances, ["a", "b"]);
  assert.equal(E.leerVersion("../../etc/passwd"), null);
  assert.deepEqual(E.listarVersiones().map((x) => x.id), ["2026-12-10_1530-2", "2026-12-10_1530"]);
});

test("colaChat: devuelve lo último hablado (usuario y Claude, sin herramientas ni recordatorios) y fuentesDe lo incluye", async () => {
  const F = await import("../src/flujos/estado-fuentes.mjs");
  const f = path.join(DIR, "chat.jsonl");
  const L = (o) => JSON.stringify(o);
  fs.writeFileSync(f, [
    L({ type: "user", message: { content: "mensaje viejo sin importancia" } }),
    L({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }),
    L({ type: "user", message: { content: [{ type: "text", text: "<system-reminder>ruido</system-reminder>Pide el grupo sg-aa-ejemplo por ServiceNow" }] } }),
    L({ type: "assistant", message: { content: [{ type: "text", text: "Pedido 1: crear el grupo sg-aa-ejemplo como grupo de cuenta." }] } }),
    L({ type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "subagente" }] } }),
  ].join("\n") + "\n");
  const t = F.colaChat(f);
  assert.match(t, /USUARIO: Pide el grupo sg-aa-ejemplo por ServiceNow/);
  assert.match(t, /CLAUDE: Pedido 1: crear el grupo sg-aa-ejemplo/);
  assert.doesNotMatch(t, /ruido|subagente|Bash/);
  assert.equal(F.colaChat(path.join(DIR, "nada.jsonl")), "");
  const p = { slug: "x", title: "X", chats: [{ title: "c1", note: "pedir permisos", last_activity: new Date().toISOString(), transcript_path: f },
    { title: "viejo", last_activity: "2020-01-01T00:00:00Z", transcript_path: f }, { title: "sin ruta", note: "n" }] };
  assert.deepEqual(E.elegirChats(p).map((c) => c.title), ["c1"], "solo con transcript y con nota o reciente");
  const txt = E.fuentesDe({ slug: "x", titulo: "X", mensaje: "", _p: p }, [], { cola: F.colaChat });
  assert.match(txt, /ÚLTIMA CONVERSACIÓN DE LOS CHATS DEL PROYECTO:\n\[chat «c1», nota: pedir permisos/);
  assert.match(txt, /sg-aa-ejemplo/);
});

test("enlaces: urlsEn los extrae sin puntuación; linksValidos solo deja las URLs que están en las fuentes; deckLimpio rechaza rutas", async () => {
  const F = await import("../src/flujos/estado-fuentes.mjs");
  assert.deepEqual(F.urlsEn("Mira https://ejemplo.com/a?x=1, y (https://ejemplo.com/b). Otra https://ejemplo.com/a?x=1"), ["https://ejemplo.com/a?x=1", "https://ejemplo.com/b"]);
  const fuentes = "ver https://ejemplo.com/pr/31869 para el detalle";
  const ls = E.linksValidos([{ texto: "PR 31869", url: "https://ejemplo.com/pr/31869" }, { texto: "Inventado", url: "https://malo.example.com/x" },
    { texto: "", url: "https://ejemplo.com/pr/31869" }, { texto: "js", url: "javascript:alert(1)" }], fuentes);
  assert.deepEqual(ls, [{ texto: "PR 31869", url: "https://ejemplo.com/pr/31869" }]);
  assert.equal(E.linksValidos([{ texto: "ok", url: "https://a.example.com" }]).length, 1, "sin fuentes (lo escrito por el usuario) solo exige http(s)");
  assert.deepEqual(E.deckLimpio({ carpeta: "2026-12-03_pool", archivo: "Pool_v4.pptx" }), { carpeta: "2026-12-03_pool", archivo: "Pool_v4.pptx" });
  assert.equal(E.deckLimpio({ carpeta: "../x", archivo: "a.pptx" }), null);
  assert.equal(E.deckLimpio({ carpeta: "a", archivo: "b/c.pptx" }), null);
  assert.equal(E.deckLimpio({ carpeta: "a", archivo: "b.exe" }), null);
  const decks = [{ carpeta: "2026-12-03_pool_cicd_ds", archivo: "Pool_CICD_DS_v4.pptx", mtime: 1, laminas: [{ n: 1, texto: "Propuesta técnica: pool de agentes CI/CD dedicado" }] },
    { carpeta: "2026-12-05_plan_trabajo", archivo: "Plan_Trabajo_v9.pptx", mtime: 2, laminas: [{ n: 1, texto: "Plan de trabajo" }, { n: 5, texto: "Pool separado CI/CD de Data Science: pendiente" }] }];
  assert.deepEqual(F.mejorDeck({ slug: "pool_cicd", title: "Pool separado CI/CD de Data Science" }, decks), { carpeta: "2026-12-03_pool_cicd_ds", archivo: "Pool_CICD_DS_v4.pptx" });
  assert.equal(F.mejorDeck({ slug: "circuit_designer", title: "Circuit designer web y Databricks App" }, decks), null, "un deck general que solo lo menciona no cuenta");
  assert.equal(F.mejorDeck({ slug: "nada", title: "Tema inexistente" }, decks), null);
});

test("convertirEnPpt: sin comando avisa; con comando lo ejecuta, guarda el resultado en la versión y rechaza ids inválidos", async () => {
  const v = E.guardarVersion({ titulo: "Para PPT", proyectos: [{ slug: "pe_a", titulo: "A", titular: "T", avances: ["a"], links: [{ texto: "x", url: "https://a.example.com" }], deck: { carpeta: "d1", archivo: "uno.pptx" } }] }, { ahora: new Date(2026, 11, 11, 9, 0) });
  assert.equal((await E.convertirEnPpt("../x")).reason, "no_existe");
  assert.equal((await E.convertirEnPpt(v.id, { cfg: { comando: null } })).reason, "sin_comando");
  const script = "const j=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log('ruido');console.log(JSON.stringify({ok:true,archivo:'C:/x/Estado_'+j.id+'_'+process.argv[2]+'.pptx',url:'https://sp.example.com/x'}))";
  const r = await E.convertirEnPpt(v.id, { cfg: { comando: [process.execPath, "-e", script, "{version}", "{variante}"], timeoutS: 30 }, variante: "narrativa" });
  assert.equal(r.ok, true);
  assert.equal(r.archivo, `C:/x/Estado_${v.id}_narrativa.pptx`);
  assert.equal(r.variante, "narrativa");
  assert.equal((await E.convertirEnPpt(v.id, { cfg: { comando: [process.execPath, "-v"] }, variante: "otra" })).reason, "variante_invalida");
  assert.equal(E.leerVersion(v.id).ppt.url, "https://sp.example.com/x");
  assert.equal(E.listarVersiones().find((x) => x.id === v.id).ppt.archivo, r.archivo);
  const mal = await E.convertirEnPpt(v.id, { cfg: { comando: [process.execPath, "-e", "console.log('no json')"], timeoutS: 30 } });
  assert.equal(mal.reason, "salida_invalida");
  const fallo = await E.convertirEnPpt(v.id, { cfg: { comando: [process.execPath, "-e", "console.log(JSON.stringify({ok:false,reason:'sin_plantilla'}))"], timeoutS: 30 } });
  assert.deepEqual([fallo.ok, fallo.reason], [false, "sin_plantilla"]);
});

test("mensaje con URL: la URL pasa a enlaces de la lámina y no queda como texto del titular", () => {
  const e = { slug: "x", titulo: "X", semaforo: "verde", mensaje: "la presentación está acá; https://ejemplo.com/ppt?web=1", avances: ["Listo."], bloqueos: [], siguiente: [] };
  const c = E.crudo(e);
  assert.deepEqual(c.links, [{ texto: "Enlace", url: "https://ejemplo.com/ppt?web=1" }]);
  assert.equal(E.sinUrls(e.mensaje), "la presentación está acá;");
  const fuentes = E.fuentesDe({ ...e, _p: { slug: "x", title: "X" } }, []);
  assert.match(fuentes, /ENLACES DISPONIBLES[^\n]*\nhttps:\/\/ejemplo\.com\/ppt\?web=1/);
  const n = E.normalizarUno(JSON.stringify({ titular: "Listo", avances: ["a"], siguiente: ["b"], links: [] }), e, fuentes);
  assert.deepEqual(n.links, [{ texto: "Enlace", url: "https://ejemplo.com/ppt?web=1" }], "si el modelo la omite, se agrega igual");
  const m = E.normalizarUno(JSON.stringify({ titular: "Listo", avances: ["a"], siguiente: ["b"], links: [{ texto: "Presentación v4", url: "https://ejemplo.com/ppt?web=1" }] }), e, fuentes);
  assert.deepEqual(m.links, [{ texto: "Presentación v4", url: "https://ejemplo.com/ppt?web=1" }], "sin duplicar");
});

test("recortes: el titular y los puntos se cortan en una palabra completa, nunca a media palabra", () => {
  const largo = "Replay batch encendido en prod desde el 15-dic y estable; falta repetir 2 pruebas y limpiar; sin pedido a jefatura por ahora";
  const n = E.normalizarUno(JSON.stringify({ titular: largo, avances: ["a"], siguiente: ["b"] }), { slug: "x", titulo: "X", semaforo: "verde", mensaje: "", avances: [], bloqueos: [], siguiente: [] }, "");
  assert.ok(n.titular.length <= 110);
  assert.match(n.titular, /… ?$/);
  assert.doesNotMatch(n.titular, /jef…$/);
  assert.equal(n.titular, "Replay batch encendido en prod desde el 15-dic y estable; falta repetir 2 pruebas y limpiar; sin pedido a…");
});

test("camino del proyecto: etapasLimpias valida estados y largos; sin modelo el camino sale de la ficha", () => {
  const et = E.etapasLimpias([
    { texto: "App en prod", quien: "Felipe", estado: "hecho" },
    { texto: "x".repeat(90), quien: "y".repeat(40), estado: "inventado", nota: "n".repeat(300) },
    { texto: "", estado: "hecho" }, null,
    ...Array.from({ length: 8 }, (_, i) => ({ texto: `Hito ${i}`, estado: "pendiente" })),
  ]);
  assert.equal(et.length, 6, "máximo 6 hitos y sin vacíos");
  assert.equal(et[1].estado, "pendiente", "estado inválido -> pendiente");
  assert.ok(et[1].texto.length <= 58 && et[1].quien.length <= 24 && et[1].nota.length <= 110);
  const e = { slug: "x", titulo: "X", semaforo: "verde", mensaje: "", avances: ["a1", "a2", "a3"], bloqueos: ["b1", "b2"], siguiente: ["s1", "s2", "s3"] };
  assert.deepEqual(E.caminoCrudo(e).map((x) => x.estado), ["hecho", "hecho", "bloqueado", "pendiente", "pendiente"]);
  assert.deepEqual(E.crudo(e).etapas, E.caminoCrudo(e));
  const poco = E.normalizarUno(JSON.stringify({ titular: "T", avances: ["a"], siguiente: ["b"], etapas: [{ texto: "solo uno", estado: "hecho" }] }), e, "");
  assert.deepEqual(poco.etapas, E.caminoCrudo(e), "con menos de 3 hitos usa el camino de la ficha");
  const bien = E.normalizarUno(JSON.stringify({ titular: "T", avances: ["a"], siguiente: ["b"], etapas: [{ texto: "A", estado: "hecho" }, { texto: "B", estado: "bloqueado", quien: "MABI" }, { texto: "C", estado: "pendiente" }] }), e, "");
  assert.deepEqual(bien.etapas.map((x) => x.texto), ["A", "B", "C"]);
  const ps = E.limpiarProyectos([{ slug: "x", etapas: [{ texto: "A", estado: "curso" }, { texto: "B", estado: "zzz" }] }]);
  assert.deepEqual(ps[0].etapas.map((x) => x.estado), ["curso", "pendiente"]);
});
