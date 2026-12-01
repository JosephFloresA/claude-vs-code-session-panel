// Panel desde el celular (src/lan.mjs) y codificador QR (src/qr.mjs). Sin abrir puertos: pedidos simulados.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lan-test-"));
process.env.PANEL_DATA_DIR = DIR;
process.env.PANEL_CONFIG = path.join(DIR, "no-config.json");
process.env.PANEL_PORT = "7999";

const L = await import("../src/lan.mjs");
const { qrMatriz, qrSvg } = await import("../src/qr.mjs");
after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const IP = "192.168.1.50";
const req = ({ url = "/", host = `${IP}:7999`, cookie = "", method = "GET", ua = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A)" } = {}) =>
  ({ url, method, headers: { host, cookie, "user-agent": ua }, socket: { remoteAddress: "192.168.1.77" } });
function res() {
  const r = { code: null, headers: {}, body: "", setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    writeHead(c, h = {}) { this.code = c; for (const [k, v] of Object.entries(h)) this.headers[k.toLowerCase()] = v; }, end(b = "") { this.body = String(b); } };
  return r;
}

test("direcciones: solo privadas, Wi-Fi primero, virtuales al final", () => {
  const ds = L.direcciones({
    "vEthernet (WSL)": [{ family: "IPv4", address: "172.20.0.1", internal: false }],
    "Wi-Fi": [{ family: "IPv4", address: "192.168.1.50", internal: false }, { family: "IPv6", address: "fe80::1", internal: false }],
    "Ethernet": [{ family: "IPv4", address: "8.8.8.8", internal: false }],
    "Loopback": [{ family: "IPv4", address: "127.0.0.1", internal: true }],
  });
  assert.deepEqual(ds.map((d) => d.address), ["192.168.1.50", "172.20.0.1"]);
  assert.equal(ds[1].virtual, true);
  assert.equal(L.esPrivada("172.32.0.1"), false);
  assert.equal(L.esPrivada("10.1.2.3"), true);
});

test("sin emparejar: todo responde 401 (también las lecturas) y el Host se valida", async () => {
  let llamado = 0;
  L._pruebas.escuchar(IP, async (_q, r) => { llamado++; r.writeHead(200); r.end("panel"); });
  for (const url of ["/", "/api/sessions", "/static/app.js"]) {
    const r = res(); await L.atenderRed(req({ url }), r, IP);
    assert.equal(r.code, 401, url);
  }
  const r = res(); await L.atenderRed(req({ host: "evil.example:7999" }), r, IP);
  assert.equal(r.code, 421);
  assert.equal(llamado, 0, "el panel nunca se toca sin dispositivo");
});

test("emparejar: código de un solo uso, cookie HttpOnly y acceso; /api/lan nunca desde la red; revocar corta", async () => {
  let llamado = 0;
  L._pruebas.escuchar(IP, async (q, r) => { llamado++; assert.equal(q.panelLan, true); r.writeHead(200); r.end("panel"); });
  const e = L.crearEmparejamiento();
  assert.equal(e.ok, true);
  assert.match(e.url, /^http:\/\/192\.168\.1\.50:7999\/emparejar\?c=[0-9a-f]{32}$/);
  assert.match(e.qr, /^<svg /);
  const c = new URL(e.url).searchParams.get("c");

  const r1 = res(); await L.atenderRed(req({ url: `/emparejar?c=${c}` }), r1, IP);
  assert.equal(r1.code, 302);
  const ck = r1.headers["set-cookie"];
  assert.match(ck, /HttpOnly/); assert.match(ck, /SameSite=Strict/);
  const cookie = ck.split(";")[0];

  const r2 = res(); await L.atenderRed(req({ url: `/emparejar?c=${c}` }), r2, IP);
  assert.equal(r2.code, 403, "el código no se reutiliza");

  const r3 = res(); await L.atenderRed(req({ cookie }), r3, IP);
  assert.equal(r3.code, 200); assert.equal(llamado, 1);

  const r4 = res(); await L.atenderRed(req({ url: "/api/lan/emparejar", method: "POST", cookie }), r4, IP);
  assert.equal(r4.code, 403, "emparejar otro dispositivo solo desde el PC");

  const r5 = res(); await L.atenderRed(req({ cookie: cookie.replace(/.$/, (x) => (x === "0" ? "1" : "0")) }), r5, IP);
  assert.equal(r5.code, 401, "secreto alterado");

  const st = L.estadoLan();
  assert.equal(st.dispositivos.length, 1);
  assert.equal(st.dispositivos[0].nombre, "Pixel 8");
  assert.equal("hash" in st.dispositivos[0], false, "el hash no sale por la API");
  const guardado = JSON.parse(fs.readFileSync(path.join(DIR, "lan.json"), "utf8"));
  assert.equal(JSON.stringify(guardado).includes(cookie.split(".")[1]), false, "el secreto no se guarda en claro");

  assert.equal(L.revocar(st.dispositivos[0].id).ok, true);
  const r6 = res(); await L.atenderRed(req({ cookie }), r6, IP);
  assert.equal(r6.code, 401);
});

test("qr: tamaño por versión, buscadores en las tres esquinas y SVG con zona de silencio", () => {
  const q = qrMatriz(`http://${IP}:7820/emparejar?c=${"a".repeat(32)}`);
  assert.equal(q.size, q.version * 4 + 17);
  const finder = (x0, y0) => [0, 1, 2, 3, 4, 5, 6].every((d) => q.modules[y0][x0 + d] && q.modules[y0 + 6][x0 + d] && q.modules[y0 + d][x0] && q.modules[y0 + d][x0 + 6]);
  assert.ok(finder(0, 0) && finder(q.size - 7, 0) && finder(0, q.size - 7));
  assert.equal(q.modules[q.size - 8][8], true, "módulo oscuro fijo");
  assert.match(qrSvg("hola"), /viewBox="0 0 29 29"/);
  assert.throws(() => qrMatriz("x".repeat(200)), /demasiado largo/);
});
