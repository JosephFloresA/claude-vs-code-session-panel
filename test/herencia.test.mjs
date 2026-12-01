// Herencia de atributos al «Seguir desde la ficha» (src/herencia.mjs). Base de datos y data dir temporales.
//   npm test
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "herencia-test-"));
process.env.PANEL_DATA_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_SCRIBE = "0";
process.env.PANEL_PROJECTS_DIR = path.join(DIR, "flujos");

const H = await import("../src/herencia.mjs");
const { setSessionMeta, openSessionsDb } = await import("../src/core.mjs");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const PADRE = "aaaaaaaa-1111-4000-8000-000000000001";
const HIJA = "bbbbbbbb-2222-4000-8000-000000000002";
const OTRA = "cccccccc-3333-4000-8000-000000000003";

test("emparejar: la hija es la sesión nueva cuyo primer mensaje trae la marca del padre", () => {
  const at = "2026-12-01T10:00:00Z";
  const pend = [{ parent: PADRE, at }];
  const ses = [
    { session_id: PADRE, first_prompt: `x ${H.marca(PADRE)}`, started_at: "2026-12-01T09:00:00Z" },
    { session_id: OTRA, first_prompt: "otra cosa", started_at: "2026-12-01T10:01:00Z" },
    { session_id: HIJA, first_prompt: `Proyecto p. Lee la ficha. (${H.marca(PADRE)}.)`, started_at: "2026-12-01T10:02:00Z" },
  ];
  assert.deepEqual(H.emparejar(pend, ses).map((x) => x.hija.session_id), [HIJA]);
  // Una sesión con la marca pero anterior a la herencia (más de 1 min antes) no cuenta.
  assert.equal(H.emparejar(pend, [{ ...ses[2], started_at: "2026-12-01T09:50:00Z" }]).length, 0);
});

test("tickHerencia copia nota, tipo, fijada, auto-aceptar y título, asigna el proyecto y no repite", () => {
  setSessionMeta(PADRE, { note: "esperando prod", note_kind: "bloqueo", pinned: true, auto_accept: true, custom_title: "Mi tema" });
  const r = H.registrarHerencia({ parent: PADRE, project: "proy", hilo: "hilo-uno" });
  assert.equal(r.ok, true);
  const llamadas = [];
  const asignar = (project, hija, hilo) => { llamadas.push([project, hija.session_id, hilo]); return { ok: true }; };
  const ses = [{ session_id: HIJA, first_prompt: `… (${r.marca}.)`, started_at: new Date().toISOString() }];
  assert.deepEqual(H.tickHerencia({ sessions: ses, asignar }), [{ parent: PADRE, hija: HIJA }]);
  const db = openSessionsDb();
  const m = db.prepare("SELECT * FROM agent_session_meta WHERE session_id = ?").get(HIJA);
  db.close();
  assert.deepEqual([m.note, m.note_kind, m.pinned, m.auto_accept, m.custom_title], ["esperando prod", "bloqueo", 1, 1, "Mi tema"]);
  assert.deepEqual(llamadas, [["proy", HIJA, "hilo-uno"]]);
  assert.equal(H.herencias()[HIJA], PADRE);
  // La pendiente se consumió: otra vuelta no hace nada.
  assert.deepEqual(H.tickHerencia({ sessions: ses, asignar }), []);
});

test("registrarHerencia valida y las pendientes vencen", () => {
  assert.equal(H.registrarHerencia({ parent: "x" }).ok, false);
  assert.equal(H.registrarHerencia({ parent: PADRE, project: "../mal" }).ok, false);
  assert.equal(H.registrarHerencia({ parent: OTRA }).ok, true);
  const tarde = Date.now() + (H.PENDIENTE_H + 1) * 36e5;
  const ses = [{ session_id: HIJA, first_prompt: H.marca(OTRA), started_at: new Date(tarde).toISOString() }];
  assert.deepEqual(H.tickHerencia({ sessions: ses, ahora: tarde }), []);
});
