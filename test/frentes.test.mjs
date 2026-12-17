// «Resumen de la actividad real»: gestor de la tarea en segundo plano, con un comando falso que cumple el contrato. Carpetas temporales.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "frentes-test-"));
process.env.PANEL_DATA_DIR = path.join(DIR, "datos");
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
const F = await import("../src/flujos/frentes.mjs");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// Comando falso: según el argumento -Fase imprime pasos y un JSON final; con SLOW espera; con FALLA termina mal.
const SCRIPT = `
const a = process.argv.slice(1), v = (k) => { const i = a.indexOf(k); return i < 0 ? undefined : a[i + 1]; };
const fase = v("-Fase"), carpeta = v("-Carpeta") ?? process.env.CARPETA;
console.log("PASO: Recolectar");
setTimeout(() => {
  console.log("PASO: Agrupar");
  if (process.env.FALLA) { console.log(JSON.stringify({ ok: false, etapa: "Agrupar", detalle: "el modelo no respondió" })); return; }
  console.log(JSON.stringify({ ok: true, fase, carpeta, argv: a, url: "https://ejemplo.com/x.pptx" }));
}, Number(process.env.ESPERA ?? 20));
`;
const cfg = (env = {}) => ({ comando: [process.execPath, "-e", SCRIPT, "--"], timeoutS: 30, env });
async function esperar(pred, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = F.estado({ cfg: cfg() }); if (pred(e)) return e; await new Promise((r) => setTimeout(r, 40)); } throw new Error("se agotó la espera"); }
const carpeta = path.join(DIR, "resumen");
fs.mkdirSync(carpeta, { recursive: true });
fs.writeFileSync(path.join(carpeta, "frentes_ia.json"), JSON.stringify({ cambios: ["Se conservan los frentes"], frentes: [
  { nombre: "Frente A", que_es: "Hace A", tipo: "entrega", prs: [1, 2], items: [3], chats: ["c1"], ultima: "2026-12-16" },
  { nombre: "Frente B", que_es: "Hace B", tipo: "herramienta_interna", prs: [], items: [], chats: ["c2", "c3"] },
  { nombre: "Frente C", tipo: "raro", prs: [], items: [], chats: [] }] }));

test("sin comando configurado avisa y no lanza nada", () => {
  assert.equal(F.estado({ cfg: { comando: null } }).configurado, false);
  assert.equal(F.iniciar({ fase: 1 }, { cfg: { comando: null } }).reason, "sin_comando");
});

test("argumentos: valida la fase, exige la fase 1 antes de la 2 y limpia lo que llega del navegador", () => {
  assert.equal(F.argumentos({ fase: 3 }, null).error, "fase");
  assert.equal(F.argumentos({ fase: 2, solo: [1] }, null).error, "sin_fase_1");
  assert.equal(F.argumentos({ fase: 2, solo: [1] }, path.join(DIR, "no-existe")).error, "sin_fase_1");
  assert.equal(F.argumentos({ fase: 2, solo: [] }, carpeta).error, "sin_frentes");
  assert.equal(F.argumentos({ fase: 2, solo: ["x", 0, 100] }, carpeta).error, "sin_frentes", "solo números de 1 a 99");
  assert.equal(F.argumentos({ fase: 2, solo: [1], variante: "rm -rf" }, carpeta).error, "variante");
  const ok = F.argumentos({ fase: 2, solo: [4, "2", 2, 4], tipos: ["entrega", "x"], variante: "mapa", sinContexto: true }, carpeta);
  assert.deepEqual(ok.args, ["-Fase", "2", "-Carpeta", carpeta, "-Solo", "2,4", "-Tipos", "entrega", "-Variante", "mapa", "-SinContexto"]);
  assert.deepEqual(F.argumentos({ fase: 1 }, null).args, ["-Fase", "1"]);
});

test("leerFrentes numera por posición y normaliza el tipo", () => {
  const g = F.leerFrentes(carpeta);
  assert.deepEqual(g.frentes.map((f) => [f.n, f.tipo, f.prs, f.items, f.chats]), [[1, "entrega", 2, 1, 1], [2, "herramienta_interna", 0, 0, 2], [3, "soporte", 0, 0, 0]]);
  assert.deepEqual(g.cambios, ["Se conservan los frentes"]);
  assert.equal(F.leerFrentes(path.join(DIR, "nada")), null);
});

test("fase 1: corre en segundo plano, informa la etapa y deja los frentes leídos del archivo", async () => {
  F._reiniciar();
  process.env.CARPETA = carpeta;
  assert.equal(F.iniciar({ fase: 1 }, { cfg: cfg() }).ok, true);
  assert.equal(F.estado({ cfg: cfg() }).job.estado, "corriendo");
  assert.equal(F.iniciar({ fase: 1 }, { cfg: cfg() }).reason, "ocupado", "solo una tarea a la vez");
  const e = await esperar((x) => x.job.estado !== "corriendo");
  assert.equal(e.job.estado, "listo");
  assert.equal(e.job.etapa, "Agrupar");
  assert.equal(e.carpeta, carpeta);
  assert.equal(e.frentes.length, 3);
  assert.ok(e.buscado);
});

test("fase 2: pasa -Carpeta y -Solo al comando y devuelve el enlace", async () => {
  const r = F.iniciar({ fase: 2, solo: [1, 3], variante: "mapa", tipos: ["entrega", "soporte"] }, { cfg: cfg() });
  assert.equal(r.ok, true);
  const e = await esperar((x) => x.job.estado !== "corriendo");
  assert.equal(e.job.estado, "listo");
  assert.equal(e.job.resultado.url, "https://ejemplo.com/x.pptx");
  assert.deepEqual(e.job.resultado.argv.slice(e.job.resultado.argv.indexOf("-Fase")), ["-Fase", "2", "-Carpeta", carpeta, "-Solo", "1,3", "-Tipos", "entrega,soporte", "-Variante", "mapa"]);
  assert.equal(e.frentes.length, 3, "los frentes de la fase 1 se conservan para otra generación");
});

test("un error del comando queda con su etapa y su detalle", async () => {
  const c = { comando: [process.execPath, "-e", SCRIPT, "--"], timeoutS: 30 };
  process.env.FALLA = "1";
  assert.equal(F.iniciar({ fase: 1 }, { cfg: c }).ok, true);
  const e = await esperar((x) => x.job.estado !== "corriendo");
  delete process.env.FALLA;
  assert.equal(e.job.estado, "error");
  assert.match(e.job.error, /Agrupar: el modelo no respondió/);
});

test("cancelar detiene la tarea en curso", async () => {
  process.env.ESPERA = "5000";
  assert.equal(F.iniciar({ fase: 1 }, { cfg: cfg() }).ok, true);
  assert.equal(F.cancelar().ok, true);
  const e = await esperar((x) => x.job.estado === "cancelado");
  delete process.env.ESPERA;
  assert.equal(e.job.estado, "cancelado");
  assert.equal(F.cancelar().reason, "nada_que_cancelar");
});

test("tras cancelar, no se inicia otra hasta que el proceso viejo termina, y su cierre no pisa a la nueva", async () => {
  F._reiniciar();
  process.env.CARPETA = carpeta;
  process.env.ESPERA = "5000";
  assert.equal(F.iniciar({ fase: 1 }, { cfg: cfg() }).ok, true);
  assert.equal(F.cancelar().ok, true);
  assert.equal(F.iniciar({ fase: 1 }, { cfg: cfg() }).reason, "ocupado", "el proceso cancelado aún no cierra");
  delete process.env.ESPERA;
  // Reintenta hasta que el viejo cierre; la nueva debe terminar «listo», no con el error del cierre viejo.
  const t0 = Date.now();
  let r; while ((r = F.iniciar({ fase: 1 }, { cfg: cfg() })).reason === "ocupado" && Date.now() - t0 < 8000) await new Promise((res) => setTimeout(res, 40));
  assert.equal(r.ok, true);
  const e = await esperar((x) => x.job.estado !== "corriendo");
  assert.equal(e.job.estado, "listo");
});

test("el tope de tiempo termina la tarea con error y libera el gestor", async () => {
  F._reiniciar();
  process.env.ESPERA = "10000";
  assert.equal(F.iniciar({ fase: 1 }, { cfg: { ...cfg(), timeoutS: 0.3 } }).ok, true);
  const e = await esperar((x) => x.job.estado !== "corriendo");
  delete process.env.ESPERA;
  assert.equal(e.job.estado, "error");
  assert.equal(e.job.error, "tiempo_agotado");
  const t0 = Date.now();
  let r; while ((r = F.iniciar({ fase: 1 }, { cfg: cfg() })).reason === "ocupado" && Date.now() - t0 < 8000) await new Promise((res) => setTimeout(res, 40));
  assert.equal(r.ok, true, "se puede volver a lanzar");
  await esperar((x) => x.job.estado !== "corriendo");
});
