// «Jefe» (src/flujos/jefe.mjs): catálogo, lectura de la respuesta, validación contra lo que existe y respaldo por pistas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { automatico, catalogo, carpetaDe, enrutar, leerJson, normalizar, UMBRAL } from "../src/flujos/jefe.mjs";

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
