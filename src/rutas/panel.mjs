/**
 * Rutas del esqueleto: HTML del panel (con token y configuracion publica), archivos estaticos, /ver y /health.
 *   GET /                 panel HTML (se relee en cada pedido: editarlo no exige reiniciar)
 *   GET /m                version para el celular (movil.html + static/m.js): sesiones, responder y aprobar
 *   GET /static/<archivo> front (solo nombres simples dentro de static/)
 *   GET /ver/<ruta>       archivo generado por una sesion (solo los autorizados por resolveServable)
 *   GET /api/config       configuracion publica (perfil, rutas de flujos, interruptores)
 *   GET /health           ok
 *   GET /api/diagnostico  version, rutas efectivas e integraciones activas
 *   GET  /api/vscode            estado de VS Code (procesos, ventanas, diagnostico) + sesiones que se cortarian
 *   POST /api/vscode/mostrar    hace visibles, restaura y trae al frente sus ventanas (vscode.mjs)
 *   POST /api/vscode/reiniciar  { confirmar: true, force? }  cierra todos los Code.exe y lo abre de nuevo
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION, describeConfig, publicConfig } from "../config.mjs";
import { collectSessions, resolveServable } from "../core.mjs";
import { hasConfiguredRoots, roots } from "../workspace.mjs";
import { enColaTeclado } from "../teclado.mjs";
import { estadoVscode, mostrarVscode, reiniciarVscode } from "../vscode.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const HTML = path.join(ROOT, "dashboard.html");
const HTML_MOVIL = path.join(ROOT, "movil.html");
const STATIC = path.join(ROOT, "static");
const MIME = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
const VIEW_MIME = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", md: "text/plain; charset=utf-8", markdown: "text/plain; charset=utf-8",
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon",
  pdf: "application/pdf", json: "application/json; charset=utf-8", csv: "text/plain; charset=utf-8",
  yml: "text/plain; charset=utf-8", yaml: "text/plain; charset=utf-8", txt: "text/plain; charset=utf-8",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf",
};
const attr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function register(router, { token }) {
  const page = (c) => {
    // Celular por el Wi-Fi (lan.mjs marca req.panelLan): va a la version para el celular, salvo que pida la completa
    // (?completo=1 deja una cookie de sesion; ?completo=0 la borra). Desde el PC nunca se redirige.
    if (c.req.panelLan) {
      const q = c.query.get("completo");
      const cookie = String(c.req.headers.cookie ?? "");
      if (q === "1") c.res.setHeader("set-cookie", "panel_vista=completa; Path=/; SameSite=Strict");
      else if (q === "0" || (!/(?:^|;\s*)panel_vista=completa/.test(cookie) && /Mobi|Android|iPhone|iPad/i.test(String(c.req.headers["user-agent"] ?? "")))) {
        // ?chat=<id> (enlaces de Jarvis): en el celular, esa conversación.
        const chat = /^[0-9a-f-]{36}$/i.test(c.query.get("chat") ?? "") ? `#s=${c.query.get("chat")}` : "";
        c.send(302, "text/plain", "", { location: `/m${chat}`, ...(q === "0" ? { "set-cookie": "panel_vista=; Path=/; Max-Age=0" } : {}) });
        return;
      }
    }
    const cfg = publicConfig();
    let html = fs.readFileSync(HTML, "utf8").replace("{{MONITOR_TOKEN}}", token.value).replace("{{PANEL_CONFIG}}", attr(JSON.stringify(cfg)));
    // Un perfil distinto del normal (p. ej. un sandbox) se marca en el titulo para no confundirlo.
    if (cfg.perfil !== "default") html = html.replace("<title>Sesiones de Claude</title>", `<title>${attr(cfg.perfil.toUpperCase())} · Sesiones de Claude</title>`);
    c.send(200, "text/html; charset=utf-8", html);
  };
  router.get("/", page);
  router.get("/m", (c) => c.send(200, "text/html; charset=utf-8", fs.readFileSync(HTML_MOVIL, "utf8").replace("{{MONITOR_TOKEN}}", token.value).replace("{{PANEL_CONFIG}}", attr(JSON.stringify(publicConfig())))));
  router.get("/index.html", page);
  router.get("/health", (c) => c.send(200, "text/plain", "ok"));
  router.get("/api/config", (c) => c.json(200, publicConfig()));
  // Rutas efectivas e integraciones activas: para diagnosticar una instalacion (sin secretos).
  router.get("/api/diagnostico", (c) => c.json(200, { version: VERSION, node: process.version, ...describeConfig(),
    workspace_roots_effective: roots(), workspace_roots_mode: hasConfiguredRoots() ? "configuradas" : "automaticas" }));

  // VS Code oculto o «fantasma» (docs/problemas-conocidos.md). Reiniciar corta los turnos en curso de las sesiones
  // abiertas en VS Code: el panel muestra cuales y exige confirmar.
  const sesionesVs = () => {
    const vivas = collectSessions({ hours: 12 }).sessions.filter((s) => s.pid && s.entrypoint === "claude-vscode" && s.state !== "cerrada");
    return { vivas: vivas.length, trabajando: vivas.filter((s) => s.state === "trabajando").map((s) => ({ id: s.session_id, title: s.title })) };
  };
  router.get("/api/vscode", async (c) => c.json(200, { ...(await estadoVscode()), sesiones: sesionesVs() }));
  router.post("/api/vscode/mostrar", async (c) => c.json(200, await enColaTeclado(() => mostrarVscode())));
  router.post("/api/vscode/reiniciar", async (c) => {
    if (c.body.confirmar !== true) { c.json(400, { ok: false, reason: "confirmar" }); return; }
    c.json(200, await enColaTeclado(() => reiniciarVscode({ force: c.body.force === true })));
  });

  router.get(/^\/static\/([a-z0-9_-]+\.(?:js|css|svg))$/i, (c) => {
    const file = path.join(STATIC, c.params[0]);
    if (!fs.existsSync(file)) { c.send(404, "text/plain", "no encontrado"); return; }
    c.send(200, MIME[path.extname(file)] ?? "application/octet-stream", fs.readFileSync(file));
  });

  // /ver/C:/ruta/al/archivo.html. Las rutas relativas de un HTML (css, imagenes) caen en la misma ruta.
  router.get(/^\/ver\/(.+)$/, (c) => {
    const requested = decodeURIComponent(c.url.pathname.slice(5));
    const real = resolveServable(requested, collectSessions({ hours: 168, includeArchived: true }).sessions);
    if (!real) { c.send(404, "text/plain; charset=utf-8", "No disponible: el archivo no fue generado por una sesión, no existe o no se permite."); return; }
    const ext = path.extname(real).slice(1).toLowerCase();
    c.res.writeHead(200, {
      "content-type": VIEW_MIME[ext] ?? "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      // El contenido corre en un origen opaco: no puede llamar a la API del panel.
      "content-security-policy": "sandbox allow-scripts allow-popups allow-forms allow-modals",
    });
    fs.createReadStream(real).pipe(c.res);
  });
}
