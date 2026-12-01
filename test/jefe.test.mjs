// «Jefe» (src/flujos/jefe.mjs): catálogo, lectura de la respuesta, validación contra lo que existe y respaldo por pistas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { automatico, catalogo, carpetaDe, chatsAbiertos, enrutar, leerJson, normalizar, UMBRAL } from "../src/flujos/jefe.mjs";

const hilo = (name, obj, extra = {}) => ({ name, file: `${name}.md`, estado: "activo", markdown: `# Hilo: ${name}\n## Objetivo del hilo\n${obj}\n`, ...extra });
const FLUJOS = { projects: [
  { slug: "herramientas_claude", title: "Herramientas de Claude: panel de sesiones", estado: "Panel en producción", ficha_path: "F/herramientas_claude/ficha.md",
    ficha_mtime: "2026-12-01T10:00:00Z", etiquetas: ["panel"], historias: [], proximos: [], hilos_meta: {}, archivado: false,
    hilos: [hilo("panel-celular", "Ver el panel desde el celular"), hilo("escribano", "Resumir chats en hilos")],
    chats: [{ session_id: "s1", last_activity: "2026-12-01T09:00:00Z" }] },
  { slug: "alertas_dch", title: "Alertas de trazabilidad DCH", estado: "Modo config en dev", ficha_path: "F/alertas_dch/ficha.md",
    ficha_mtime: "2026-11-20T10:00:00Z", etiquetas: [], historias: [{ id: 83723, title: "Alertas" }], proximos: ["Probar en mirror"], hilos_meta: {}, archivado: false,
    hilos: [hilo("modo-config", "Configurar reglas")], chats: [] },
  { slug: "viejo", title: "Proyecto archivado", ficha_mtime: "2026-01-01T00:00:00Z", archivado: true, hilos: [], chats: [], historias: [], etiquetas: [], proximos: [] },
  { slug: "sueltos", title: "Sueltos", sueltos: true, hilos: [], chats: [], historias: [], etiquetas: [], proximos: [] },
] };
const SESS = [{ session_id: "s1", cwd: "C:\\repos\\panel" }];
const modelo = (j) => async () => ({ ok: true, text: typeof j === "string" ? j : JSON.stringify(j), cost: 0.001 });

test("catálogo: sin archivados ni sueltos, con hilos y su objetivo", () => {
  const c = catalogo(FLUJOS);
  assert.match(c, /## herramientas_claude/);
  assert.match(c, /hilo panel-celular: Ver el panel desde el celular/);
  assert.match(c, /AB#83723/);
  assert.doesNotMatch(c, /viejo|## sueltos/);
  assert.ok(c.indexOf("herramientas_claude") < c.indexOf("alertas_dch"), "el más reciente primero");
});

test("leerJson tolera texto y bloque de código alrededor", () => {
  assert.deepEqual(leerJson('Claro:\n```json\n{"accion":"suelto"}\n```'), { accion: "suelto" });
  assert.equal(leerJson("no sé"), null);
});

test("normalizar: hilo inexistente → retomar; hilo nuevo que ya existe → seguir; proyecto desconocido → null", () => {
  assert.equal(normalizar({ accion: "seguir_hilo", proyecto: "herramientas_claude", hilo: "no-existe" }, FLUJOS).accion, "retomar");
  const n = normalizar({ accion: "hilo_nuevo", proyecto: "herramientas_claude", hilo_nuevo: "Panel Celular" }, FLUJOS);
  assert.equal(n.accion, "seguir_hilo"); assert.equal(n.hilo, "panel-celular");
  assert.equal(normalizar({ accion: "hilo_nuevo", proyecto: "herramientas_claude", hilo_nuevo: "Jefe de jefes" }, FLUJOS).hilo_nuevo, "jefe-de-jefes");
  assert.equal(normalizar({ accion: "retomar", proyecto: "inventado" }, FLUJOS), null);
  assert.equal(normalizar({ accion: "retomar", proyecto: "viejo" }, FLUJOS), null, "archivado no se elige");
  assert.equal(normalizar({ accion: "proyecto_nuevo", proyecto_nuevo: "Costos Cloud", titulo: "Costos" }, FLUJOS).proyecto_nuevo, "costos_cloud");
  assert.equal(normalizar({ accion: "borrar_todo" }, FLUJOS), null);
});

test("enrutar: confianza alta lanza solo y usa la carpeta del último chat del proyecto", async () => {
  const r = await enrutar("quiero un jefe de jefes en el panel", { flujos: FLUJOS, sessions: SESS,
    modelo: modelo({ accion: "hilo_nuevo", proyecto: "herramientas_claude", hilo_nuevo: "jefe", confianza: 0.92, motivo: "habla del panel",
      alternativas: [{ accion: "seguir_hilo", proyecto: "herramientas_claude", hilo: "panel-celular" }, { accion: "retomar", proyecto: "inventado" }] }) });
  assert.equal(r.ok, true); assert.equal(r.auto, true); assert.equal(r.fuente, "modelo");
  assert.equal(r.decision.hilo_nuevo, "jefe"); assert.equal(r.decision.cwd, "C:\\repos\\panel");
  assert.deepEqual(r.alternativas.map((a) => a.hilo), ["panel-celular"], "la alternativa inventada se descarta");
});

test("enrutar: con duda no lanza; proyecto nuevo nunca se lanza solo", async () => {
  const dudosa = await enrutar("revisa algo", { flujos: FLUJOS, sessions: SESS, modelo: modelo({ accion: "retomar", proyecto: "alertas_dch", confianza: UMBRAL - 0.1 }) });
  assert.equal(dudosa.auto, false);
  const nuevo = await enrutar("arma todo el control de costos cloud", { flujos: FLUJOS, sessions: SESS,
    modelo: modelo({ accion: "proyecto_nuevo", proyecto_nuevo: "costos_cloud", titulo: "Costos cloud", confianza: 0.95 }) });
  assert.equal(nuevo.auto, false);
  assert.equal(nuevo.decision.proyecto_nuevo, "costos_cloud");
});

test("enrutar: si el modelo falla, decide por pistas (nombre del proyecto) y pregunta", async () => {
  const r = await enrutar("Proyecto alertas_dch: sigue con modo-config", { flujos: FLUJOS, sessions: SESS, modelo: async () => ({ ok: false, error: "timeout" }) });
  assert.equal(r.ok, true); assert.equal(r.fuente, "pistas"); assert.equal(r.auto, false);
  assert.equal(r.decision.proyecto, "alertas_dch"); assert.equal(r.decision.hilo, "modo-config");
  const nada = await enrutar("xyzzy plugh", { flujos: FLUJOS, sessions: SESS, modelo: modelo("basura") });
  assert.equal(nada.decision.accion, "suelto");
  assert.equal((await enrutar("", { flujos: FLUJOS })).ok, false);
});

test("carpetaDe: sin chats del proyecto, la carpeta que contiene flujos/", () => {
  assert.equal(carpetaDe("herramientas_claude", FLUJOS, SESS), "C:\\repos\\panel");
  assert.notEqual(carpetaDe("alertas_dch", FLUJOS, SESS), "");
});

test("automatico: dudar entre hilos del mismo proyecto no frena; otro proyecto sí", () => {
  const d = { accion: "seguir_hilo", proyecto: "a", hilo: "x" };
  assert.equal(automatico(d, [{ accion: "hilo_nuevo", proyecto: "a" }, { accion: "proyecto_nuevo", proyecto_nuevo: "z" }], 0.78, "modelo"), true);
  assert.equal(automatico(d, [{ accion: "retomar", proyecto: "b" }], 0.78, "modelo"), false);
  assert.equal(automatico(d, [{ accion: "retomar", proyecto: "b" }], 0.9, "modelo"), true);
  assert.equal(automatico(d, [], 0.9, "pistas"), false);
});

const AHORA = new Date().toISOString();
const VIVAS = [
  { session_id: "s1aaaaaa-0000-0000-0000-000000000001", cwd: "C:\repos\panel", motor: "panel", state: "esperando", last_activity: AHORA, title: "Panel celular" },
  { session_id: "s2bbbbbb-0000-0000-0000-000000000002", motor: "vscode", pid: 10, state: "trabajando", last_activity: AHORA, title: "Alertas" },
  { session_id: "s3cccccc-0000-0000-0000-000000000003", motor: "otro", pid: 11, state: "esperando", last_activity: AHORA, title: "Escribano" },
  { session_id: "s4dddddd-0000-0000-0000-000000000004", motor: "vscode", pid: null, state: "cerrada", last_activity: AHORA, title: "Cerrada" },
];
const FL2 = { projects: FLUJOS.projects.map((p) => (p.slug === "herramientas_claude" ? { ...p, chats: [{ session_id: VIVAS[0].session_id, hilo: "panel-celular", last_activity: AHORA }] } : p)) };

test("chatsAbiertos: solo panel o VS Code vivo, sin escribano ni cerradas, con su proyecto", () => {
  const cs = chatsAbiertos(VIVAS, FL2);
  assert.deepEqual(cs.map((c) => c.id8), ["s1aaaaaa", "s2bbbbbb"]);
  assert.equal(cs[0].proyecto, "herramientas_claude"); assert.equal(cs[0].hilo, "panel-celular");
});

test("enviar_chat: va al chat por su id8; un id que no existe se descarta", async () => {
  const r = await enrutar("dile al chat del celular que corra los tests", { flujos: FL2, sessions: VIVAS,
    modelo: modelo({ accion: "enviar_chat", chat: "s1aaaaaa", confianza: 0.9, alternativas: [{ accion: "enviar_chat", chat: "zzzzzzzz" }] }) });
  assert.equal(r.decision.accion, "enviar_chat"); assert.equal(r.decision.chat, VIVAS[0].session_id);
  assert.equal(r.decision.proyecto, "herramientas_claude"); assert.equal(r.auto, true);
  assert.equal(r.alternativas.some((a) => a.chat === "zzzzzzzz"), false);
  assert.equal(normalizar({ accion: "enviar_chat", chat: "s3cccccc" }, FL2, chatsAbiertos(VIVAS, FL2)), null, "el escribano no recibe mensajes");
});

test("tareas: 2 o más con destino propio, nunca se lanzan solas; una sola se ignora", async () => {
  const r = await enrutar("haz A en el panel y B en alertas", { flujos: FL2, sessions: VIVAS,
    modelo: modelo({ accion: "seguir_hilo", proyecto: "herramientas_claude", hilo: "panel-celular", confianza: 0.95,
      tareas: [{ texto: "haz A en el panel", accion: "seguir_hilo", proyecto: "herramientas_claude", hilo: "panel-celular" },
        { texto: "haz B en alertas", accion: "hilo_nuevo", proyecto: "alertas_dch", hilo_nuevo: "tarea b" },
        { texto: "x", accion: "retomar", proyecto: "inventado" }] }) });
  assert.equal(r.tareas.length, 2); assert.equal(r.auto, false);
  assert.equal(r.tareas[1].decision.hilo_nuevo, "tarea-b");
  const una = await enrutar("haz A", { flujos: FL2, sessions: VIVAS, modelo: modelo({ accion: "retomar", proyecto: "alertas_dch", confianza: 0.95,
    tareas: [{ texto: "haz A", accion: "retomar", proyecto: "alertas_dch" }] }) });
  assert.equal(una.tareas.length, 0); assert.equal(una.auto, true);
});

test("automatico: escribir en un chat que está trabajando siempre se confirma", () => {
  assert.equal(automatico({ accion: "enviar_chat", chat: "x", chat_estado: "trabajando" }, [], 0.95, "modelo"), false);
  assert.equal(automatico({ accion: "enviar_chat", chat: "x", chat_estado: "esperando" }, [], 0.95, "modelo"), true);
});
