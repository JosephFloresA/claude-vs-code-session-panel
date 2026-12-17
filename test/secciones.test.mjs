// Secciones de la Bandeja (src/static/secciones.js): «En espera de validación» abajo del todo y sin avisar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SECTIONS, seccionDe, enEspera, conteos } from "../src/static/secciones.js";

const fila = (state, extra = {}) => ({ state, unseen: false, note_kind: null, ...extra });
const val = (state, extra = {}) => fila(state, { note_kind: "validacion", ...extra });

test("la sección de validación es la última", () => {
  assert.equal(SECTIONS.at(-1).key, "validacion");
  assert.equal(SECTIONS.at(-1).title, "En espera de validación");
});

test("un chat En validación aparcado cae en la última sección, venga de donde venga", () => {
  for (const s of ["esperando", "en_pausa", "cerrada", "vacia"]) assert.equal(seccionDe(val(s)), "validacion", s);
  assert.equal(seccionDe(val("esperando", { unseen: true })), "validacion");
});

test("si pide permiso o vuelve a trabajar, sube a su sección normal", () => {
  assert.equal(seccionDe(val("necesita_input")), "necesita_input");
  assert.equal(seccionDe(val("trabajando")), "trabajando");
  assert.equal(seccionDe(val("monitoreando")), "trabajando");
  assert.equal(enEspera(val("trabajando")), false);
});

test("cada fila cae en una sola sección (sin duplicados)", () => {
  const filas = [];
  for (const s of ["necesita_input", "trabajando", "monitoreando", "esperando", "en_pausa", "vacia", "cerrada"])
    for (const unseen of [false, true]) for (const k of [null, "validacion", "bloqueo"]) filas.push(fila(s, { unseen, note_kind: k }));
  // Ya de antes, una cerrada sin ver sale en «Sin ver» y en «Cerradas»; esa regla no es de este cambio.
  for (const r of filas.filter((x) => !(x.unseen && x.note_kind !== "validacion" &&["vacia", "cerrada"].includes(x.state)))) assert.equal(SECTIONS.filter((s) => s.test(r)).length, 1, JSON.stringify(r));
});

test("otros estados de nota no cambian la sección", () => {
  assert.equal(seccionDe(fila("esperando", { note_kind: "bloqueo" })), "esperando");
  assert.equal(seccionDe(fila("esperando", { note_kind: "listo", unseen: true })), "sinver");
});

test("los aparcados no cuentan como sin ver ni tu turno", () => {
  const c = conteos([fila("esperando"), val("esperando"), val("esperando", { unseen: true }), fila("en_pausa", { unseen: true }), val("necesita_input"), fila("trabajando")]);
  assert.deepEqual(c, { needs: 1, unseen: 1, turn: 1, work: 1, validacion: 2 });
});
