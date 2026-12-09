/**
 * Pizarra de arquitectura de un proyecto (pizarra/pizarra.mjs).
 *   GET  /api/flujos/<slug>/pizarra/estado     { existe, archivos, codigo_at, recorrido, modelo, esfuerzo, tarea }
 *   GET  /api/flujos/<slug>/pizarra/           la página (y sus archivos relativos bajo la misma ruta)
 *   POST /api/flujos/<slug>/pizarra/codigo     rehace la copia del código (git de solo lectura)
 *   POST /api/flujos/<slug>/pizarra/recorrido  { modo: "todo" | "nuevos" } regenera el recorrido (Sonnet alto)
 * Las POST corren en segundo plano; el estado trae la tarea en curso o la última.
 */
import { actualizarCodigo, estado, regenerarRecorrido, servir } from "../pizarra/pizarra.mjs";

const BASE = "^/api/flujos/([\\w.-]+)/pizarra";
const intentar = (c, fn) => { try { return fn(); } catch (e) { c.json(400, { ok: false, reason: String(e?.message ?? e) }); return undefined; } };

export function register(router) {
  router.get(new RegExp(`${BASE}/estado$`), (c) => intentar(c, () => c.json(200, estado(c.params[0]))));
  // Sin barra final, las rutas relativas de la página no resolverían: se redirige.
  router.get(new RegExp(`${BASE}$`), (c) => c.send(302, "text/plain", "", { location: `${c.url.pathname}/` }));
  router.get(new RegExp(`${BASE}/((?:[\\w.-]+/)*[\\w.-]*)$`), (c) => intentar(c, () => {
    const r = servir(c.params[0], c.params[1]);
    c.send(r.status, r.tipo, r.cuerpo);
  }));
  router.post(new RegExp(`${BASE}/codigo$`), (c) => intentar(c, () => { const r = actualizarCodigo(c.params[0]); c.json(r.ok ? 202 : 409, r); }));
  router.post(new RegExp(`${BASE}/recorrido$`), (c) => intentar(c, () => {
    const r = regenerarRecorrido(c.params[0], c.body?.modo === "nuevos" ? "nuevos" : "todo");
    c.json(r.ok ? 202 : 409, r);
  }));
}
