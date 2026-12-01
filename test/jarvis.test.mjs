// Jarvis (src/flujos/jarvis.mjs): una sola sesión del panel que se reutiliza, con lecturas de la CLI permitidas.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-"));
process.env.PANEL_DATA_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.CLAUDE_CONFIG_DIR = path.join(DIR, "claude");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const J = await import("../src/flujos/jarvis.mjs");

function gestorFalso() {
  const propias = new Set(), creadas = [], mensajes = [];
  let n = 0;
  return {
    creadas, mensajes,
    esPropia: (id) => propias.has(id),
    estado: (id) => (propias.has(id) ? { vivo: true, estado: "esperando" } : null),
    crear: (o) => { const id = `0000000${++n}-0000-0000-0000-000000000000`; propias.add(id); creadas.push({ ...o, id }); return { ok: true, session_id: id }; },
    mensaje: (id, t) => { mensajes.push([id, t]); return { ok: true }; },
  };
}

test("hablar: la primera vez crea la sesión con instrucciones y reglas; después le escribe a la misma", () => {
  const g = gestorFalso();
  const a = J.hablar(g, "¿qué me espera?");
  assert.equal(a.ok, true); assert.equal(a.nueva, true);
  const c = g.creadas[0];
  assert.match(c.prompt, /Eres Jarvis/); assert.match(c.prompt, /¿qué me espera\?$/);
  assert.equal(c.model, "sonnet"); assert.equal(c.modo, "default");
  assert.ok(c.reglas.includes("Bash(node src/cli.mjs pendientes:*)"));
  assert.equal(c.reglas.some((r) => /responder|enviar|archivar|derivar|terminar|reiniciar/.test(r)), false, "lo que actúa pide permiso");
  assert.ok(fs.existsSync(path.join(c.cwd, "src", "cli.mjs")), "corre en la raíz del repo del panel");

  const b = J.hablar(g, "aprueba el de alertas");
  assert.equal(b.nueva, false); assert.equal(b.session_id, a.session_id);
  assert.deepEqual(g.mensajes, [[a.session_id, "aprueba el de alertas"]]);
  assert.equal(J.estadoJarvis(g).session_id, a.session_id);
  assert.equal(J.hablar(g, " ").ok, false);
});

test("reiniciar: olvida la sesión; el próximo mensaje crea otra", () => {
  const g = gestorFalso();
  const a = J.hablar(g, "hola");
  assert.equal(J.reiniciarJarvis(g).anterior, a.session_id);
  assert.equal(J.jarvisId(g), null);
  const b = J.hablar(g, "hola de nuevo");
  assert.equal(b.nueva, true); assert.notEqual(b.session_id, a.session_id);
});
