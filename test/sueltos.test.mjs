// Pruebas de «sueltos» (indice de chats sin proyecto) e incógnito (no entra a proyectos, se borra su rastro).
// Corren sobre carpetas temporales: nunca los proyectos ni el ~/.claude reales.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "sueltos-test-"));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "claude-home-"));
process.env.PANEL_PROJECTS_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_DB = path.join(HOME, "panel.db");
process.env.PANEL_PROJECTS_GIT = "0";
process.env.PANEL_SCRIBE = "0";
process.env.CLAUDE_CONFIG_DIR = HOME;
process.env.PANEL_ATTACHMENTS_DIR = path.join(HOME, "adjuntos");

const { listFlujos, SUELTOS } = await import("../src/flujos/modelo.mjs");
const C = await import("../src/flujos/cambios.mjs");
const { asignaciones } = await import("../src/flujos/sugerir.mjs");
const S = await import("../src/flujos/sueltos.mjs");
const I = await import("../src/incognito.mjs");

after(() => { for (const d of [DIR, HOME]) fs.rmSync(d, { recursive: true, force: true }); });

const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const ses = (n, o = {}) => ({ session_id: id(n), title: `chat ${n}`, state: "cerrada", pid: null, last_activity: "2026-11-30T10:00:00Z", first_prompt: "", ...o });

test("listFlujos: sueltos recibe lo que ningún proyecto tomó; incógnito no entra a ninguno", () => {
  assert.equal(C.createProyecto("proy_x", "Proyecto X").ok, true);
  assert.equal(S.asegurarSueltos(), true);
  assert.equal(S.asegurarSueltos(), false);
  const sessions = [
    ses(1, { first_prompt: "Proyecto proy_x: revisar" }),
    ses(2, { first_prompt: "pregunta suelta" }),
    ses(3, { first_prompt: "[incognito] algo privado que nombra proy_x", incognito: true }),
    ses(4, { first_prompt: "[Incógnito] sin la marca calculada" }),
  ];
  const fl = listFlujos(sessions);
  const px = fl.projects.find((p) => p.slug === "proy_x"), sp = fl.projects.find((p) => p.slug === SUELTOS);
  assert.deepEqual(px.chats.map((c) => c.session_id), [id(1)]);
  assert.deepEqual(sp.chats.map((c) => c.session_id), [id(2)]);
  assert.equal(sp.chats[0].via, "suelto");
  const a = asignaciones(sessions, fl);
  assert.equal(a[id(1)].project, "proy_x");
  assert.equal(a[id(2)].project, null, "sueltos no es dueño: siguen las sugerencias");
  assert.equal(a[id(3)].incognito, true);
  assert.equal(a[id(4)].incognito, true);
  // Asignado a otro proyecto: sale de sueltos.
  assert.equal(C.asignarSesion("proy_x", id(2)).ok, true);
  assert.equal(listFlujos(sessions).projects.find((p) => p.slug === SUELTOS).chats.length, 0);
  C.desasignarSesion(id(2));
});

test("armado: índice ordenado, ficha con tabla de hilos, mapa completo y respaldo por repo", () => {
  const items = {
    [id("a")]: { fecha: "2026-11-01T00:00:00Z", repo: "repo1", tema: "Permisos UC", resumen: "pidió | MANAGE" },
    [id("b")]: { fecha: "2026-11-20T00:00:00Z", repo: "repo1", titulo: "sin resumir aún" },
    [id("c")]: { fecha: "2026-10-02T00:00:00Z", repo: null, tema: "VIGO", resumen: "recomendador" },
  };
  const ind = S.armarIndice(items, "2026-11-30 10:00");
  const filas = ind.split("\n").filter((l) => /^\| 20/.test(l));
  assert.equal(filas.length, 3);
  assert.match(filas[0], /bbbbbbbb.*\(sin resumir\).*sin resumir aún/);
  assert.match(filas[1], /pidió \/ MANAGE/, "los | se escapan");
  const mapa = S.completarMapa("## Mapa por tema\n- **Permisos** (1): x — `aaaaaaaa`\n\n## Posibles proyectos\n- (ninguno)", items);
  assert.match(mapa, /Sin agrupar\*\* \(2\): `bbbbbbbb`, `cccccccc`\n\n## Posibles proyectos/);
  const ficha = S.armarFicha(items, mapa, "2026-11-30 10:00");
  assert.match(ficha, /\*\*3 chats sueltos\*\* entre 2026-10-02 y 2026-11-20\. 1 por resumir\./);
  assert.match(ficha, /\| indice \| — \| 3 chats, uno por fila \| \[hilos\/indice\.md\]\(hilos\/indice\.md\) \|/);
  assert.match(S.mapaPorRepo(items), /\*\*repo1\*\* \(2\): Permisos UC — `aaaaaaaa`, `bbbbbbbb`/);
});

test("podarMapa: saca los chats que ya no están y los grupos vacíos", () => {
  const items = { [id("a")]: {}, [id("c")]: {} };
  const m = "## Mapa por tema\n- **Uno** (2): x — `aaaaaaaa`, `bbbbbbbb`\n- **Dos** (1): y — `dddddddd`\n- **Tres** (1): z — `cccccccc`\n\n## Posibles proyectos\n- (ninguno)";
  assert.equal(S.podarMapa(m, items), "## Mapa por tema\n- **Uno** (1): x — `aaaaaaaa`\n- **Tres** (1): z — `cccccccc`\n\n## Posibles proyectos\n- (ninguno)");
});

test("leerLinea y listos", () => {
  assert.deepEqual(S.leerLinea('ok {"tema": "Wiki ADO", "resumen": "leyó la página"}'), { tema: "Wiki ADO", resumen: "leyó la página" });
  assert.equal(S.leerLinea("SIN_CAMBIOS"), "SIN_CAMBIOS");
  assert.equal(S.leerLinea("no sé"), null);
  assert.equal(S.leerLinea('{"tema": ""}'), null);
  const ahora = Date.parse("2026-11-30T12:00:00Z");
  const xs = S.listos({
    a: { size: 1000, offset: 0, alive: false, last_activity: "2026-11-30T09:00:00Z" },
    b: { size: 1000, offset: 900, alive: false },                                                        // poco nuevo
    c: { size: 1000, offset: 0, alive: true, state: "esperando", last_activity: "2026-11-30T11:59:00Z" }, // muy reciente
    d: { size: 1000, offset: 0, alive: true, state: "esperando", last_activity: "2026-11-30T11:00:00Z" },
    e: { size: 1000, offset: 0, alive: false, retry_at: ahora + 1000 },
  }, ahora);
  assert.deepEqual(xs.map(([k]) => k), ["d", "a"]);
});

test("pasoSueltos: resume un chat, escribe el índice y después el mapa en la ficha", async () => {
  const tdir = path.join(HOME, "projects", "c--repo1");
  fs.mkdirSync(tdir, { recursive: true });
  const tp = path.join(tdir, `${id(2)}.jsonl`);
  fs.writeFileSync(tp, `${JSON.stringify({ type: "user", message: { content: "pregunta suelta ".repeat(40) } })}\n`);
  const sessions = [ses(2, { first_prompt: "pregunta suelta", transcript_path: tp, workspace: "repo1" })];
  const llamadas = [];
  const deps = {
    readDelta: (f, off) => { const t = fs.readFileSync(f, "utf8"); return { text: t.slice(off), next: Buffer.byteLength(t) }; },
    runClaude: async (prompt) => {
      llamadas.push(prompt);
      return prompt.startsWith("Indice de")
        ? { ok: true, cost: 0.001, text: "## Mapa por tema\n- **Preguntas** (1): dudas — `22222222`\n\n## Posibles proyectos\n- (ninguno)" }
        : { ok: true, cost: 0.001, text: '{"tema": "Pregunta suelta", "resumen": "respondió la duda"}' };
    },
    ocupar: () => {},
  };
  assert.equal(await S.pasoSueltos(sessions, listFlujos(sessions), deps), true);
  assert.equal(llamadas.length, 1);
  assert.match(llamadas[0], /<primer_mensaje>\npregunta suelta/);
  const ind = fs.readFileSync(path.join(DIR, SUELTOS, "hilos", "indice.md"), "utf8");
  assert.match(ind, /`22222222` \| repo1 \| Pregunta suelta \| respondió la duda \|/);
  // La ficha se actualizó con el índice (mapa por repo mientras no llega el de tema).
  assert.match(fs.readFileSync(path.join(DIR, SUELTOS, "ficha.md"), "utf8"), /\*\*1 chats sueltos\*\*[\s\S]*\*\*repo1\*\* \(1\)/);
  // La vista muestra los del índice aunque no estén en la ventana de 7 días.
  assert.deepEqual(S.chatsSueltos([]).map((c) => [c.session_id, c.tema]), [[id(2), "Pregunta suelta"]]);
  // Siguiente pasada: nada por resumir -> el mapa.
  await S.pasoSueltos(sessions, listFlujos(sessions), deps);
  assert.equal(llamadas.length, 2);
  const ficha = fs.readFileSync(path.join(DIR, SUELTOS, "ficha.md"), "utf8");
  assert.match(ficha, /\*\*Preguntas\*\* \(1\)/);
  assert.equal(S.estadoSueltos().chats, 1);
  // Sin cambios: no vuelve a llamar.
  await S.pasoSueltos(sessions, listFlujos(sessions), deps);
  assert.equal(llamadas.length, 2);
  // Asignado a un proyecto: sale del índice.
  C.asignarSesion("proy_x", id(2));
  await S.pasoSueltos(sessions, listFlujos(sessions), deps);
  assert.equal(S.estadoSueltos().chats, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(DIR, SUELTOS, "hilos", "indice.md"), "utf8"), /22222222/);
});

test("incógnito: porBorrar solo cerradas, quietas y que no son del CLI del panel", () => {
  const ahora = Date.parse("2026-11-30T12:00:00Z");
  const xs = [
    ses(5, { incognito: true, last_activity: "2026-11-30T11:00:00Z" }),
    ses(6, { incognito: true, pid: 123, last_activity: "2026-11-30T11:00:00Z" }),
    ses(7, { incognito: true, last_activity: "2026-11-30T11:59:30Z" }),
    ses(8, { incognito: true, last_activity: "2026-11-30T11:00:00Z" }),
    ses(9, { last_activity: "2026-11-30T11:00:00Z" }),
  ];
  assert.deepEqual(I.porBorrar(xs, { ahora, esPropia: (s) => s === id(8) }).map((s) => s.session_id), [id(5)]);
});

test("incógnito: borrarRastro quita transcripción, subagentes, debug, file-history, session-env, todos e historial", () => {
  const sid = id(5), otro = id(6);
  const p = path.join(HOME, "projects", "c--x");
  fs.mkdirSync(path.join(p, sid, "subagents"), { recursive: true });
  fs.writeFileSync(path.join(p, `${sid}.jsonl`), "{}\n");
  fs.writeFileSync(path.join(p, `${otro}.jsonl`), "{}\n");
  for (const d of ["debug", "todos", "file-history", "session-env"]) fs.mkdirSync(path.join(HOME, d), { recursive: true });
  fs.writeFileSync(path.join(HOME, "debug", `${sid}.txt`), "x");
  fs.mkdirSync(path.join(HOME, "adjuntos", sid), { recursive: true });
  fs.writeFileSync(path.join(HOME, "adjuntos", sid, "captura.png"), "x");
  fs.mkdirSync(path.join(HOME, "file-history", sid));
  fs.mkdirSync(path.join(HOME, "session-env", sid));
  fs.writeFileSync(path.join(HOME, "todos", `${sid}-agent-${sid}.json`), "[]");
  fs.writeFileSync(path.join(HOME, "history.jsonl"), [{ display: "secreto", sessionId: sid }, { display: "otro", sessionId: otro }].map((x) => JSON.stringify(x)).join("\n") + "\n");
  const r = I.borrarRastro(sid);
  assert.equal(r.ok, true);
  for (const f of [path.join(p, `${sid}.jsonl`), path.join(p, sid), path.join(HOME, "debug", `${sid}.txt`), path.join(HOME, "file-history", sid),
    path.join(HOME, "session-env", sid), path.join(HOME, "todos", `${sid}-agent-${sid}.json`), path.join(HOME, "adjuntos", sid)]) assert.equal(fs.existsSync(f), false, f);
  assert.equal(fs.existsSync(path.join(p, `${otro}.jsonl`)), true, "no toca otras sesiones");
  const hist = fs.readFileSync(path.join(HOME, "history.jsonl"), "utf8");
  assert.doesNotMatch(hist, /secreto/);
  assert.match(hist, /otro/);
  assert.equal(I.borrarRastro("../../etc").ok, false);
});
