// Pulso de sesion: CLI muerto vs. vivo esperando, con subagentes. Funciones puras + subagentes en disco temporal.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { calcularPulso, comandosHijos, estadoConPulso, estadoSubagente, mismoProceso, subagentesDe } from "../src/pulso.mjs";

const AHORA = Date.parse("2026-12-09T15:00:00Z");
const base = { alive: true, status: "busy", statusAtMs: AHORA - 30e3, transcriptMtimeMs: AHORA - 20e3, ahora: AHORA };
const sub = (o = {}) => ({ id: "a1", tipo: "explorador", ultimo_latido_seg: 10, estado: "activo", ...o });

test("muerta: sin proceso o con PID reutilizado", () => {
  assert.equal(calcularPulso({ ...base, alive: false }).nivel, "muerta");
  assert.equal(calcularPulso({ ...base, mismoProceso: false }).nivel, "muerta");
  assert.equal(calcularPulso({ ...base, mismoProceso: null }).nivel, "viva");   // sin dato no se condena
});

test("monitoreando: subagente activo aunque el padre lleve minutos sin escribir", () => {
  const p = calcularPulso({ ...base, transcriptMtimeMs: AHORA - 329e3, statusAtMs: AHORA - 329e3, subagentes: [sub()] });
  assert.equal(p.nivel, "monitoreando");
  assert.match(p.detalle, /1 subagente \(explorador\)/);
});

test("monitoreando: comando hijo en curso; conhost y cmd no cuentan", () => {
  assert.equal(calcularPulso({ ...base, statusAtMs: 0, transcriptMtimeMs: AHORA - 900e3, comandos: ["python.exe"] }).nivel, "monitoreando");
  assert.deepEqual(comandosHijos(["conhost.exe", "cmd.exe", "node.exe"]), ["node.exe"]);
});

test("silenciosa: busy sin latido, sin hijos ni subagentes activos", () => {
  const largo = { ...base, statusAtMs: AHORA - 15 * 60e3, transcriptMtimeMs: AHORA - 15 * 60e3 };
  assert.equal(calcularPulso(largo).nivel, "silenciosa");
  assert.equal(calcularPulso({ ...largo, subagentes: [sub({ estado: "silencioso", ultimo_latido_seg: 400 })] }).nivel, "silenciosa");
});

test("reposo: idle es tu turno, no un problema", () => {
  assert.equal(calcularPulso({ ...base, status: "idle", statusAtMs: AHORA - 3600e3, transcriptMtimeMs: AHORA - 3600e3 }).nivel, "reposo");
});

test("los subagentes terminados no se arrastran al pulso", () => {
  const p = calcularPulso({ ...base, status: "idle", subagentes: [sub({ estado: "terminado" })] });
  assert.equal(p.nivel, "reposo");
  assert.deepEqual(p.subagentes, []);
});

test("estadoSubagente: cerrado gana a la edad; activo, silencioso, perdido", () => {
  assert.equal(estadoSubagente({ edadSeg: 5, cerrado: true }), "terminado");
  assert.equal(estadoSubagente({ edadSeg: 5, cerrado: false }), "activo");
  assert.equal(estadoSubagente({ edadSeg: 300, cerrado: false }), "silencioso");
  assert.equal(estadoSubagente({ edadSeg: 9999, cerrado: false }), "perdido");
});

test("mismoProceso: FILETIME contra ms epoch, con tolerancia", () => {
  const ms = Date.parse("2026-12-09T12:00:00Z");
  const ft = String((BigInt(ms) + 11644473600000n) * 10000n);
  assert.equal(mismoProceso(ft, ms + 500), true);
  assert.equal(mismoProceso(ft, ms + 60000), false);
  assert.equal(mismoProceso(null, ms), null);
});

test("subagentesDe: segundo plano cerrado por task-notification, el otro sigue activo", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulso-"));
  try {
    const tr = path.join(dir, "sid.jsonl");
    fs.writeFileSync(tr, `{"x":"<task-id>aaa</task-id> completed"}\n`);
    const sd = path.join(dir, "sid", "subagents");
    fs.mkdirSync(sd, { recursive: true });
    for (const id of ["aaa", "bbb"]) {
      fs.writeFileSync(path.join(sd, `agent-${id}.jsonl`), "{}\n");
      fs.writeFileSync(path.join(sd, `agent-${id}.meta.json`), JSON.stringify({ agentType: "explorador", requestShape: "background", toolUseId: `t_${id}` }));
    }
    const r = Object.fromEntries(subagentesDe(tr, Date.now()).map((s) => [s.id, s.estado]));
    assert.deepEqual(r, { aaa: "terminado", bbb: "activo" });
    assert.deepEqual(subagentesDe(path.join(dir, "no.jsonl")), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("estadoConPulso: «tu turno» con subagentes o comando vivo pasa a monitoreando; el resto no cambia", () => {
  assert.equal(estadoConPulso("esperando", { nivel: "monitoreando" }), "monitoreando");
  assert.equal(estadoConPulso("esperando", { nivel: "reposo" }), "esperando");
  assert.equal(estadoConPulso("esperando", null), "esperando");
  assert.equal(estadoConPulso("trabajando", { nivel: "monitoreando" }), "trabajando");
  assert.equal(estadoConPulso("necesita_input", { nivel: "monitoreando" }), "necesita_input");
  assert.equal(estadoConPulso("en_pausa", { nivel: "monitoreando" }), "en_pausa");
});
