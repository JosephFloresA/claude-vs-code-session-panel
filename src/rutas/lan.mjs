/**
 * Panel en el Wi-Fi de casa (lan.mjs). Solo desde el PC: lan.mjs no deja pasar /api/lan desde la red, y aquí se
 * vuelve a comprobar (req.panelLan lo marca el servidor de la red).
 *   GET  /api/lan             estado: prendido, IP, dispositivos emparejados
 *   POST /api/lan/activar     { on, address? }   prende o apaga (sin reiniciar el panel)
 *   POST /api/lan/emparejar   {}                 código de un solo uso (5 min) + QR en SVG
 *   POST /api/lan/revocar     { id }             quita un dispositivo
 */
import { activarLan, crearEmparejamiento, estadoLan, revocar } from "../lan.mjs";

export function register(router) {
  const soloPc = (fn) => async (c) => { if (c.req.panelLan) return c.json(403, { ok: false, reason: "solo_desde_el_pc" }); await fn(c); };
  router.get("/api/lan", soloPc((c) => c.json(200, estadoLan())));
  router.post("/api/lan/activar", soloPc(async (c) => c.json(200, await activarLan(!!c.body.on, "address" in (c.body ?? {}) ? { address: c.body.address ?? null } : {}))));
  router.post("/api/lan/emparejar", soloPc((c) => c.json(200, crearEmparejamiento())));
  router.post("/api/lan/revocar", soloPc((c) => c.json(200, revocar(String(c.body.id ?? "")))));
}
