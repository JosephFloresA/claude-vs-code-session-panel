/**
 * Panel en el Wi-Fi de casa: un segundo servidor en la IP privada del PC (mismo puerto) para abrirlo desde el celular.
 *
 * Apagado por defecto. Se prende y apaga desde Ajustes › Celular (queda en <data>/lan.json) y no exige reiniciar.
 * Seguridad (desde el panel se mandan prompts y se aprueban permisos: quien entra puede ejecutar código en el PC):
 *   - Solo direcciones privadas (192.168/16, 10/8, 172.16/12) y Host igual a esa IP:puerto (anti DNS-rebinding).
 *   - TODO pedido desde la red, también las lecturas, exige un dispositivo emparejado (cookie HttpOnly, 90 días).
 *     Sin cookie solo responde la página de «no emparejado» y el canje del código.
 *   - Emparejar: el PC (solo desde 127.0.0.1) crea un código de un solo uso que vence en 5 min y lo muestra como QR.
 *     El celular abre http://<ip>:<puerto>/emparejar?c=<código> y recibe su cookie. Se guarda solo el hash del secreto.
 *   - Los POST siguen exigiendo X-Monitor-Token (va dentro del HTML, que solo ve un dispositivo emparejado).
 *   - /api/lan/* (emparejar, revocar, prender) no se atiende desde la red: solo desde el PC.
 * Es HTTP sin cifrar: pensado para una red de confianza (la de casa), no para redes de oficina ni públicas.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DATA_DIR, PORT } from "./config.mjs";
import { qrSvg } from "./qr.mjs";

const STATE_FILE = path.join(DATA_DIR, "lan.json");
const COOKIE = "panel_disp";
const DIAS = 90, CODIGO_MIN = 5, MAX_DISPOSITIVOS = 10;

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const ahora = () => new Date().toISOString();

let state = cargar();
const codigos = new Map();          // código -> vence (ms)
let servidores = [];                // { address, server }
let handler = null;                 // (req, res) del panel, lo pone configurarLan()

function cargar() {
  try { const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); if (s && Array.isArray(s.dispositivos)) return s; } catch {}
  return { enabled: false, address: null, dispositivos: [] };
}
function guardar() {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1), "utf8");
  fs.renameSync(tmp, STATE_FILE);
}

/** IPv4 privada (192.168/16, 10/8, 172.16/12). */
export function esPrivada(ip) {
  const m = String(ip ?? "").match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Direcciones privadas del PC, la del Wi-Fi primero (las de Hyper-V, WSL o VPN van al final). */
export function direcciones(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const [nombre, lista] of Object.entries(ifaces ?? {})) for (const i of lista ?? []) {
    if (i.family !== "IPv4" && i.family !== 4) continue;
    if (i.internal || !esPrivada(i.address)) continue;
    const virtual = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Docker|Loopback|Tailscale|ZeroTier|VPN|TAP/i.test(nombre);
    const wifi = /Wi-?Fi|Wireless|WLAN|Inal/i.test(nombre);
    out.push({ nombre, address: i.address, virtual, prio: (virtual ? 2 : 0) + (wifi ? 0 : 1) + (i.address.startsWith("192.168.") ? 0 : 0.5) });
  }
  return out.sort((a, b) => a.prio - b.prio).map(({ prio, ...x }) => x);
}

const direccionElegida = () => {
  const ds = direcciones();
  return (state.address && ds.find((d) => d.address === state.address)?.address) ?? ds.find((d) => !d.virtual)?.address ?? null;
};

// ---------- dispositivos y cookie ----------
function leerCookie(req) {
  const c = String(req.headers.cookie ?? "").split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`));
  const v = c ? decodeURIComponent(c.slice(COOKIE.length + 1)) : "";
  const m = v.match(/^([0-9a-f]{12})\.([0-9a-f]{64})$/);
  return m ? { id: m[1], secreto: m[2] } : null;
}

/** Dispositivo emparejado del pedido, o null. Actualiza «visto por última vez» como mucho una vez por minuto. */
export function autorizar(req) {
  const c = leerCookie(req);
  if (!c) return null;
  const d = state.dispositivos.find((x) => x.id === c.id);
  if (!d) return null;
  const a = Buffer.from(d.hash, "hex"), b = Buffer.from(sha(c.secreto), "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Date.parse(d.vence) < Date.now()) return null;
  if (!d.visto || Date.now() - Date.parse(d.visto) > 60_000) { d.visto = ahora(); d.ip = req.socket?.remoteAddress ?? null; try { guardar(); } catch {} }
  return d;
}

/** Código de emparejamiento de un solo uso (solo desde el PC). Devuelve la URL y su QR en SVG. */
export function crearEmparejamiento() {
  if (!state.enabled) return { ok: false, reason: "apagado" };
  const address = servidores[0]?.address;
  if (!address) return { ok: false, reason: "sin_direccion" };
  for (const [k, v] of codigos) if (v < Date.now()) codigos.delete(k);
  const codigo = crypto.randomBytes(16).toString("hex");
  const vence = Date.now() + CODIGO_MIN * 60_000;
  codigos.set(codigo, vence);
  const url = `http://${address}:${PORT}/emparejar?c=${codigo}`;
  return { ok: true, url, qr: qrSvg(url), vence: new Date(vence).toISOString() };
}

/** Canjea un código: crea el dispositivo y devuelve la cabecera Set-Cookie. */
export function canjear(codigo, req) {
  const v = codigos.get(String(codigo ?? ""));
  if (!v) return { ok: false, reason: "codigo_invalido" };
  codigos.delete(String(codigo));
  if (v < Date.now()) return { ok: false, reason: "codigo_vencido" };
  const id = crypto.randomBytes(6).toString("hex"), secreto = crypto.randomBytes(32).toString("hex");
  const ua = String(req.headers["user-agent"] ?? "");
  const nombre = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? (ua.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build|\))/)?.[1] ?? "Android") : "Navegador";
  const vence = new Date(Date.now() + DIAS * 86_400_000).toISOString();
  state.dispositivos.push({ id, hash: sha(secreto), nombre: nombre.slice(0, 40), creado: ahora(), visto: ahora(), vence, ip: req.socket?.remoteAddress ?? null });
  state.dispositivos = state.dispositivos.slice(-MAX_DISPOSITIVOS);
  guardar();
  return { ok: true, id, cookie: `${COOKIE}=${id}.${secreto}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DIAS * 86_400}` };
}

export function revocar(id) {
  const n = state.dispositivos.length;
  state.dispositivos = state.dispositivos.filter((d) => d.id !== id);
  if (state.dispositivos.length === n) return { ok: false, reason: "no_existe" };
  guardar();
  return { ok: true };
}

export function estadoLan() {
  return {
    ok: true, enabled: !!state.enabled, puerto: PORT,
    escuchando: servidores.map((s) => s.address), direccion: direccionElegida(), direcciones: direcciones(),
    error: state.error ?? null,
    dispositivos: state.dispositivos.map(({ hash, ...d }) => ({ ...d, vencido: Date.parse(d.vence) < Date.now() })),
  };
}

// ---------- servidor de la red ----------
const PAGINA = (titulo, cuerpo) => `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${titulo}</title><body style="font:16px system-ui;margin:0;padding:24px 16px;background:#0f1115;color:#e6e6e6"><h2 style="margin-top:0">${titulo}</h2>${cuerpo}</body></html>`;
const NO_EMPAREJADO = PAGINA("Panel de sesiones", `<p>Este dispositivo no está emparejado.</p><p>En el PC abre el panel, ve a <b>Ajustes › Celular</b>, pulsa <b>Emparejar celular</b> y escanea el código QR.</p>`);

const enviar = (res, code, body, headers = {}) => {
  res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer", ...headers });
  res.end(body);
};

/** Atiende un pedido llegado por la red (exportado para las pruebas). */
export async function atenderRed(req, res, address) {
  const host = String(req.headers.host ?? "").toLowerCase();
  if (host !== `${address}:${PORT}`) { enviar(res, 421, "host no permitido"); return; }
  const url = new URL(req.url ?? "/", `http://${address}:${PORT}`);
  if (url.pathname === "/emparejar" && req.method === "GET") {
    const r = canjear(url.searchParams.get("c"), req);
    if (!r.ok) { enviar(res, 403, PAGINA("No se pudo emparejar", `<p>${r.reason === "codigo_vencido" ? "El código venció" : "El código no es válido o ya se usó"}. Genera uno nuevo en el PC (Ajustes › Celular).</p>`)); return; }
    enviar(res, 302, "", { "set-cookie": r.cookie, location: "/" });
    return;
  }
  if (!autorizar(req)) {
    if (url.pathname.startsWith("/api/")) { res.writeHead(401, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end('{"ok":false,"reason":"no_emparejado"}'); return; }
    enviar(res, 401, NO_EMPAREJADO); return;
  }
  if (url.pathname.startsWith("/api/lan")) { res.writeHead(403, { "content-type": "application/json; charset=utf-8" }); res.end('{"ok":false,"reason":"solo_desde_el_pc"}'); return; }
  req.panelLan = true;
  res.setHeader("x-frame-options", "DENY");
  await handler(req, res, url);
}

function cerrarServidores() {
  for (const s of servidores) try { s.server.close(); } catch {}
  servidores = [];
}

function abrirServidores() {
  cerrarServidores();
  state.error = null;
  const address = direccionElegida();
  if (!address) { state.error = "No se encontró una dirección de red privada (¿el PC está conectado al Wi-Fi?)."; return Promise.resolve(false); }
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      atenderRed(req, res, address).catch((e) => { if (!res.headersSent) enviar(res, 500, `error: ${e?.message ?? e}`); });
    });
    server.on("error", (e) => { state.error = `No se pudo escuchar en ${address}:${PORT} (${e.code ?? e.message}).`; servidores = servidores.filter((s) => s.server !== server); resolve(false); });
    server.listen(PORT, address, () => { servidores.push({ address, server }); console.log(`[${ahora()}] panel también en la red: http://${address}:${PORT}/ (solo dispositivos emparejados)`); resolve(true); });
  });
}

/** Prende o apaga el acceso por la red (persiste en lan.json). address opcional: cuál IP usar. */
export async function activarLan(on, { address } = {}) {
  if (address !== undefined) {
    if (address !== null && !direcciones().some((d) => d.address === address)) return { ok: false, reason: "direccion" };
    state.address = address;
  }
  state.enabled = !!on;
  if (state.enabled) await abrirServidores(); else { cerrarServidores(); codigos.clear(); state.error = null; }
  guardar();
  return estadoLan();
}

/** Lo llama dashboard.mjs al arrancar: handler(req, res, url) es el mismo enrutador del panel. */
export async function configurarLan(h) {
  handler = h;
  if (state.enabled) await abrirServidores();
}
export const cerrarLan = cerrarServidores;

/** Solo para test/lan.test.mjs: simula estar escuchando en `address` sin abrir un puerto. */
export const _pruebas = { escuchar(address, h = null) { state.enabled = true; servidores = [{ address, server: null }]; if (h) handler = h; } };
