// Estados de hilo al estilo Overview de Claude Code Projects (src/flujos/estados.mjs). Funciones puras.
//   npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { anotarEstados, estadoHilo, prsCitados, RESUELVE_DIAS } from "../src/flujos/estados.mjs";

const AHORA = Date.parse("2026-12-01T12:00:00Z");
const hace = (h) => new Date(AHORA - h * 36e5).toISOString();
const chat = (o = {}) => ({ alive: true, state: "esperando", last_activity: hace(1), prs: [], ...o });
const pr = (id, repo = "repo") => ({ provider: "ado", org: "https://dev.azure.com/x", repo, id });
const est = (h, opts = {}) => estadoHilo(h, { ahora: AHORA, ...opts }).estado;

test("te espera: permiso pendiente o pregunta al terminar", () => {
  assert.equal(est({ chats: [chat({ state: "necesita_input" })] }), "te_espera");
  assert.equal(est({ chats: [chat({ state: "esperando", asks_question: true })] }), "te_espera");
  // Un chat cerrado con pregunta no espera a nadie.
  assert.equal(est({ chats: [chat({ alive: false, asks_question: true })] }), "quieto");
});

test("trabajando gana a los PR, te espera gana a trabajando", () => {
  const prs = { "repo#1": { state: { key: "revision" } } };
  assert.equal(est({ chats: [chat({ state: "trabajando", prs: [pr(1)] })] }, { prs }), "trabajando");
  assert.equal(est({ chats: [chat({ state: "trabajando" }), chat({ state: "necesita_input" })] }), "te_espera");
});

test("PR: revisión, aterrizando y resuelto cuando todos se completan", () => {
  const c = [chat({ alive: false, prs: [pr(1), pr(2)] })];
  assert.equal(est({ chats: c }, { prs: { "repo#1": { state: { key: "revision" } }, "repo#2": { state: { key: "completado" } } } }), "revision");
  assert.equal(est({ chats: c }, { prs: { "repo#1": { state: { key: "aprobado" } }, "repo#2": { state: { key: "revision" } } } }), "aterrizando");
  assert.equal(est({ chats: c }, { prs: { "repo#1": { state: { key: "completado" } }, "repo#2": { state: { key: "abandonado" } } } }), "resuelto");
  // Sin datos del PR todavía: no se declara resuelto.
  assert.equal(est({ chats: c }, { prs: { "repo#1": { state: { key: "completado" } } } }), "quieto");
});

test("resuelto automático por inactividad y por la tabla de la ficha", () => {
  const viejo = hace(24 * (RESUELVE_DIAS + 1));
  assert.equal(est({ mtime: viejo, chats: [chat({ alive: false, last_activity: viejo })] }), "resuelto");
  assert.equal(est({ mtime: hace(2), chats: [] }), "quieto");
  assert.equal(est({ estado: "Cerrado en lo base", mtime: hace(2), chats: [] }), "resuelto");
});

test("marca manual: resuelto, se reabre solo con actividad posterior, y reabrir anula lo automático", () => {
  const manual = { resuelto: hace(5) };
  assert.equal(est({ chats: [chat({ alive: false, last_activity: hace(6) })] }, { manual }), "resuelto");
  assert.equal(est({ chats: [chat({ state: "trabajando", last_activity: hace(1) })] }, { manual }), "trabajando");
  const viejo = hace(24 * 30);
  assert.equal(est({ estado: "Cerrado", mtime: viejo, chats: [] }, { manual: { resuelto: hace(48), reabierto: hace(1) } }), "quieto");
});

test("anotarEstados cuenta por proyecto y prsCitados junta los PR sin repetir", () => {
  const data = { projects: [{ slug: "a", hilos_meta: { h2: { resuelto: hace(1) } },
    chats: [chat({ prs: [pr(7)] }), chat({ prs: [pr(7), pr(8, "otro")] })],
    hilos: [{ name: "h1", chats: [chat({ state: "necesita_input" })] }, { name: "h2", chats: [] }, { name: "h3", mtime: hace(1), chats: [] }] }] };
  anotarEstados(data, {}, { ahora: AHORA });
  const p = data.projects[0];
  assert.deepEqual([p.hilos[0].overview.estado, p.hilos[1].overview.estado, p.hilos[2].overview.estado], ["te_espera", "resuelto", "quieto"]);
  assert.equal(p.overview.te_espera, 1);
  assert.equal(p.overview.conteo.resuelto, 1);
  assert.deepEqual(prsCitados(data).map((x) => `${x.repo}#${x.id}`).sort(), ["otro#8", "repo#7"]);
});
