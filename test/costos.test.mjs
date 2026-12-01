// Caché por sesión y análisis del mes (src/costos.mjs) sobre transcripciones de prueba en una carpeta temporal.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "panel-costos-"));
Object.assign(process.env, { PANEL_CONFIG: path.join(TMP, "no-config.json"), PANEL_DATA_DIR: path.join(TMP, "data"),
  PANEL_PROJECTS_DIR: path.join(TMP, "projects"), PANEL_SCRIBE: "0", CLAUDE_CONFIG_DIR: path.join(TMP, "claude") });
const { estadoCache, analizarMes, CTX_AMARILLO, CTX_ROJO } = await import("../src/costos.mjs");

const AHORA = Date.parse("2026-11-30T12:00:00Z");
const fila = (o) => ({ state: "esperando", model: "claude-opus-5-5", context_tokens: 300_000, finished_at: new Date(AHORA - 20 * 60e3).toISOString(), ...o });

test("estadoCache: vigente, por vencer, vencida y trabajando", () => {
  const v = estadoCache(fila(), { ahora: AHORA, ttlMin: 60 });
  assert.equal(v.vigente, true);
  assert.equal(v.min_restantes, 40);
  assert.equal(v.volver_usd, 0.06);           // 300k × US$ 0,20/M
  assert.equal(v.reescribir_usd, 2.4);        // 300k × US$ 8/M (escritura 1 h = 2× entrada)
  assert.equal(v.mensaje_usd, 1.2);           // lectura × 10 llamadas × 2
  assert.equal(v.nivel_ctx, "amarillo");
  assert.equal(v.seguir_ficha, true, "contexto ≥ 250k: conviene seguir desde la ficha aunque la caché siga vigente");

  const p = estadoCache(fila({ finished_at: new Date(AHORA - 55 * 60e3).toISOString() }), { ahora: AHORA, ttlMin: 60 });
  assert.equal(p.min_restantes, 5);

  const x = estadoCache(fila({ context_tokens: 160_000, finished_at: new Date(AHORA - 3 * 3600e3).toISOString() }), { ahora: AHORA, ttlMin: 60 });
  assert.equal(x.vigente, false);
  assert.equal(x.vencida_hace_min, 120);
  assert.equal(x.volver_usd, x.reescribir_usd);
  assert.equal(x.nivel_ctx, "ok");
  assert.equal(x.seguir_ficha, true, "vencida y ≥150k");

  const chica = estadoCache(fila({ context_tokens: 80_000, finished_at: new Date(AHORA - 3 * 3600e3).toISOString() }), { ahora: AHORA });
  assert.equal(chica.seguir_ficha, false);

  const t = estadoCache(fila({ state: "trabajando", finished_at: new Date(AHORA - 5 * 3600e3).toISOString() }), { ahora: AHORA, ttlMin: 60 });
  assert.equal(t.vigente, true);
  assert.equal(estadoCache(fila({ context_tokens: CTX_ROJO }), { ahora: AHORA }).nivel_ctx, "rojo");
  assert.equal(estadoCache(fila({ context_tokens: CTX_AMARILLO - 1 }), { ahora: AHORA }).nivel_ctx, "ok");
  assert.equal(estadoCache(fila({ context_tokens: null }), { ahora: AHORA }), null);
  assert.equal(estadoCache(fila({ state: "vacia" }), { ahora: AHORA }), null);
});

// ---------- transcripciones de prueba ----------
const PROJ = path.join(TMP, "claude", "projects", "C--repo");
fs.mkdirSync(path.join(PROJ, "aaaaaaaa-0000-4000-8000-000000000001", "subagents"), { recursive: true });
let n = 0;
const asst = (ts, u, { side = false, id } = {}) => JSON.stringify({ type: "assistant", isSidechain: side, sessionId: "aaaaaaaa-0000-4000-8000-000000000001",
  message: { id: id ?? `msg_${++n}`, model: "claude-opus-5-5", role: "assistant", content: [{ type: "text", text: "ok" }],
    usage: { input_tokens: 0, output_tokens: u.out ?? 0, cache_read_input_tokens: u.cr ?? 0, cache_creation_input_tokens: u.cw ?? 0,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: u.cw ?? 0 } } }, timestamp: ts });
const user = (ts, text) => JSON.stringify({ type: "user", sessionId: "aaaaaaaa-0000-4000-8000-000000000001", message: { role: "user", content: text }, timestamp: ts });
fs.writeFileSync(path.join(PROJ, "aaaaaaaa-0000-4000-8000-000000000001.jsonl"), [
  user("2026-11-10T10:00:00Z", "hola"),
  asst("2026-11-10T10:00:05Z", { cw: 50_000, out: 1000 }),                  // inicio
  asst("2026-11-10T10:01:00Z", { cr: 50_000, cw: 10_000, out: 1000 }),      // ≤5 min, crecimiento
  user("2026-11-10T13:00:00Z", "no, está mal: sigue fallando"),
  asst("2026-11-10T13:00:10Z", { cw: 60_000, out: 1000 }),                  // >60 min: re-caché de todo
  asst("2026-10-31T10:00:00Z", { cr: 1_000_000 }),                          // otro mes: no cuenta
].join("\n") + "\n");
// Subagente: cadena propia; el mismo id repetido en la principal se cuenta una vez.
fs.writeFileSync(path.join(PROJ, "aaaaaaaa-0000-4000-8000-000000000001", "subagents", "agent-1.jsonl"),
  [asst("2026-11-10T10:00:30Z", { cw: 20_000, out: 500 }, { side: true, id: "msg_sub" }), asst("2026-11-10T10:00:30Z", { cw: 20_000, out: 500 }, { side: true, id: "msg_sub" })].join("\n") + "\n");

test("analizarMes: categorías, re-caché tras pausa, subagentes y dedupe", () => {
  const d = analizarMes("2026-11", { raiz: path.join(TMP, "claude", "projects"), ttlMin: 60, forzar: true });
  assert.equal(d.llamadas, 4, "3 principales + 1 subagente (deduplicado); la de octubre no cuenta");
  assert.equal(d.mensajes, 2);
  // Escritura 1 h Opus 5.5 = US$ 8/M: 50k+10k+60k+20k = 140k → 1,12; lectura 50k × 0,20 = 0,01; salida 3,5k × 20 = 0,07.
  assert.equal(d.categorias.escritura_cache, 1.12);
  assert.equal(d.categorias.lectura_cache, 0.01);
  assert.equal(d.categorias.salida, 0.07);
  assert.equal(d.total_usd, 1.2);
  assert.equal(d.recache.eventos, 1);
  assert.equal(d.recache.usd, 0.48);                          // 60k × 8/M
  assert.equal(d.recache.perdido_usd, 0.47);                  // menos lo que costaba leerlo (60k × 0,20/M)
  assert.equal(d.escritura_por_pausa[">60 min"], 0.48);
  assert.equal(d.escritura_por_pausa.inicio, 0.56);           // 50k principal + 20k subagente
  assert.equal(d.top_sesiones[0].session_id, "aaaaaaaa-0000-4000-8000-000000000001");
  assert.equal(d.top_sesiones[0].recache, 1);
  assert.equal(d.top_sesiones[0].subagentes, 0.17);
  assert.deepEqual(d.por_modelo_principal, [{ modelo: "opus-5-5", sesiones: 1, mensajes: 2, usd: 1.2, usd_por_mensaje: 0.6, correcciones: 1, correcciones_pct: 50 }]);
  assert.throws(() => analizarMes("noviembre"), /mes inválido/);
});
