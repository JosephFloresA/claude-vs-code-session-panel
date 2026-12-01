// Tarea verificable con escalamiento (src/escalamiento.mjs) sobre el gestor real con el CLI falso.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-escala-"));
Object.assign(process.env, { PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"), PANEL_SCRIBE: "0", CLAUDE_CONFIG_DIR: path.join(TMP, "claude") });
fs.mkdirSync(path.join(TMP, "data"), { recursive: true });
const { crearGestor, crearRegistro } = await import("../src/agente.mjs");
const { crearEscalamiento, peldanoInicial, ESCALERA, correrVerificacion, mensajeFallo } = await import("../src/escalamiento.mjs");

const FALSO = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "claude-falso.mjs");
const gestorFalso = () => crearGestor({ exe: process.execPath, prefijo: [FALSO], env: { ...process.env }, registro: crearRegistro({ memoria: true }), autoAceptar: () => false, idleMs: 0 });
const hasta = async (cond, ms = 8000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 40)); } };

test("peldanoInicial: parte del modelo y esfuerzo pedidos", () => {
  assert.deepEqual(ESCALERA[peldanoInicial("sonnet", "low")], { model: "sonnet", effort: "low" });
  assert.deepEqual(ESCALERA[peldanoInicial("sonnet", "medium")], { model: "sonnet", effort: "medium" });
  assert.deepEqual(ESCALERA[peldanoInicial("opus", "medium")], { model: "opus", effort: "medium" });
  assert.deepEqual(ESCALERA[peldanoInicial("opusplan", "low")], { model: "opus", effort: "medium" });
  assert.deepEqual(ESCALERA[peldanoInicial("haiku", null)], { model: "sonnet", effort: "medium" });
});

test("escala esfuerzo y luego modelo hasta que la verificación pasa", async () => {
  const g = gestorFalso();
  let llamadas = 0;
  const verificar = async () => { llamadas++; return llamadas < 4 ? { ok: false, codigo: 1, salida: `falla ${llamadas}`, ms: 1 } : { ok: true, codigo: 0, salida: "", ms: 1 }; };
  const esc = crearEscalamiento({ gestor: g, verificar });
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "arregla", model: "sonnet", effort: "low" });
  const t0 = esc.vigilar(sid, { cmd: "npm test", cwd: TMP, model: "sonnet", effort: "low", maxIntentos: 6 });
  assert.equal(t0.estado, "trabajando");
  await hasta(() => esc.estado(sid).estado === "ok");
  const t = esc.estado(sid);
  assert.equal(llamadas, 4);
  assert.equal(t.intento, 4);
  // sonnet·low → sonnet·medium → sonnet·high → opus·medium (pasa)
  assert.deepEqual(t.historial.map((h) => `${h.model}·${h.effort}:${h.ok}`), ["sonnet·low:false", "sonnet·medium:false", "sonnet·high:false", "opus·medium:true"]);
  assert.deepEqual(t.nivel, { model: "opus", effort: "medium" });
  // El proceso se relanzó con el esfuerzo nuevo y recibió la salida del fallo.
  const ecos = g.eventos(sid).filter((e) => e.tipo === "texto").map((e) => e.texto);
  assert.ok(ecos.some((x) => /^eco:La verificación automática falló/.test(x) && x.includes("|e=medium")), ecos.join("\n"));
  assert.ok(ecos.at(-1).includes("|opus|") && ecos.at(-1).includes("|e=medium"), ecos.at(-1));
  g.soltar(sid);
});

test("se detiene tras el máximo de intentos y se puede reanudar o detener", async () => {
  const g = gestorFalso();
  const esc = crearEscalamiento({ gestor: g, verificar: async () => ({ ok: false, codigo: 2, salida: "siempre falla", ms: 1 }) });
  const { session_id: sid } = g.crear({ cwd: TMP, prompt: "arregla", model: "sonnet", effort: "medium" });
  esc.vigilar(sid, { cmd: "pytest", cwd: TMP, model: "sonnet", effort: "medium", maxIntentos: 2 });
  await hasta(() => esc.estado(sid).estado === "fallo");
  assert.equal(esc.estado(sid).intento, 2);
  assert.equal(esc.estado(sid).ultima.salida, "siempre falla");
  assert.deepEqual(esc.reanudar(sid), { ok: true });
  assert.equal(esc.estado(sid).estado, "trabajando");
  assert.deepEqual(esc.detener(sid), { ok: true });
  assert.equal(esc.estado(sid).estado, "detenida");
  assert.deepEqual(esc.detener("cccccccc-0000-4000-8000-00000000dead"), { ok: false, reason: "sin_tarea" });
  assert.throws(() => esc.vigilar(sid, { cmd: "  ", cwd: TMP }), { reason: "verificacion" });
  g.soltar(sid);
});

test("correrVerificacion corre el comando en la carpeta y recorta la salida", async () => {
  fs.writeFileSync(path.join(TMP, "ok.txt"), "x");
  const ok = await correrVerificacion(`"${process.execPath}" -e "process.exit(require('fs').existsSync('ok.txt')?0:1)"`, TMP);
  assert.equal(ok.ok, true);
  const mal = await correrVerificacion(`"${process.execPath}" -e "console.error('roto');process.exit(3)"`, TMP);
  assert.equal(mal.ok, false);
  assert.equal(mal.codigo, 3);
  assert.match(mal.salida, /roto/);
  assert.match(mensajeFallo("npm test", mal, 1, { model: "sonnet", effort: "high" }), /código de salida 3[\s\S]*roto[\s\S]*sonnet y esfuerzo high/);
});
