// Versión para el celular (/m). Pestañas: Sesiones, Proyectos, Buscar y Más (nueva sesión, VS Code, versión completa).
// Pantallas por hash: #s=<id> sesión · #p=<slug> proyecto · #p=<slug>&f=<archivo> ficha o hilo · #buscar · #nueva · #vscode · #mas.
// Usa la misma API que el panel de escritorio; las sesiones nuevas corren con el CLI del panel en el PC.
import "./token.js";   // fetch con el token vigente (se renueva solo si el panel se reinició)
import { renderMarkdown } from "./markdown.js";
import { CFG } from "./config.js";
import { prompts, slugHilo } from "./prompts.js";
import { PERFILES, perfil, sugerirPerfil } from "./perfiles.js";

const TOKEN = () => document.querySelector('meta[name="monitor-token"]')?.content ?? "";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const plano = (s) => String(s ?? "").replace(/```[\s\S]*?```/g, " ").replace(/[#*_`>|]+/g, " ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
function ago(iso) {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? "ahora" : s < 3600 ? `hace ${Math.floor(s / 60)} min` : s < 86400 ? `hace ${Math.round(s / 3600)} h` : `hace ${Math.round(s / 86400)} d`;
}
const getJ = (u) => fetch(u, { cache: "no-store" }).then((r) => r.json());
const post = (u, body) => fetch(u, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN() }, body: JSON.stringify(body) })
  .then((r) => r.json()).catch(() => ({ ok: false, reason: "red" }));
const md = (t) => renderMarkdown(t, { headingOffset: 2 });
const viewUrl = (p) => "/ver/" + String(p).replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

let tt = null;
function toast(msg, ms = 3200) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, ms);
}

const RAZON = {
  title_mismatch: "VS Code estaba mostrando otra pestaña", no_vscode: "VS Code no quedó al frente en el PC", not_open: "la sesión ya no está abierta",
  focus_lost: "otra ventana del PC tomó el foco", not_confirmed: "VS Code no registró el mensaje", no_dialog: "no vi la pregunta en VS Code",
  no_button: "no encontré esa opción", not_applied: "la pregunta sigue abierta", red: "sin conexión con el PC", keyboard_off: "el envío por teclado está apagado",
  cli_desactivado: "las sesiones con CLI están desactivadas en el PC", cwd: "esa carpeta no existe en el PC",
};
const razon = (r) => RAZON[r?.reason] ?? r?.error ?? r?.reason ?? "error";

const LABEL = { necesita_input: "Te necesita", esperando: "Tu turno", trabajando: "Trabajando", en_pausa: "En pausa", vacia: "Sin uso", cerrada: "Cerrada" };
const titulo = (s) => s.custom_title || s.title || s.auto_title || s.first_prompt?.slice(0, 60) || s.session_id.slice(0, 8);
const teEspera = (s) => s.state === "necesita_input" || (s.state === "esperando" && s.asks_question);
const puedeEscribir = (s) => s.motor === "panel" || (!!s.pid && s.entrypoint === "claude-vscode");

// ---------- estado y navegación ----------
let sesiones = [];
let todasLasSesiones = [];   // sin filtrar (para saber cuáles son incógnito)
let flujos = null;          // /api/flujos (proyectos), se carga al entrar a Proyectos
let ruta = leerRuta();
let firma = "";
let timer = null;
let busqueda = { q: "", dias: "7", res: null, cargando: false };

function leerRuta() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("s")) return { v: "sesion", id: h.get("s") };
  if (h.get("p")) return { v: h.get("f") ? "texto" : "proyecto", slug: h.get("p"), f: h.get("f") };
  const v = location.hash.slice(1);
  return { v: ["proyectos", "buscar", "mas", "nueva", "vscode"].includes(v) ? v : "sesiones" };
}
const TAB_DE = { sesiones: "sesiones", sesion: "sesiones", proyectos: "proyectos", proyecto: "proyectos", texto: "proyectos", buscar: "buscar", mas: "mas", nueva: "mas", vscode: "mas" };

function ir(hash) {
  if (`#${hash}` === location.hash || (!hash && !location.hash)) { firma = ""; refrescar(true); return; }
  history.pushState({ dentro: true }, "", hash ? `#${hash}` : location.pathname);
  ruta = leerRuta(); firma = ""; window.scrollTo(0, 0); refrescar(true);
}
window.addEventListener("popstate", () => { ruta = leerRuta(); firma = ""; refrescar(true); });
// Un cambio de hash a mano (o un enlace #…) también navega.
window.addEventListener("hashchange", () => { const r = leerRuta(); if (JSON.stringify(r) !== JSON.stringify(ruta)) { ruta = r; firma = ""; window.scrollTo(0, 0); refrescar(true); } });
function atras() {
  if (history.state?.dentro) { history.back(); return; }
  ir(ruta.v === "sesion" ? "" : ruta.v === "texto" ? `p=${ruta.slug}` : ruta.v === "proyecto" ? "proyectos" : ruta.v === "nueva" || ruta.v === "vscode" ? "mas" : "");
}

function marco({ titulo: t, atrasVisible, composer = false, fab = false }) {
  $("#title").textContent = t;
  $("#back").hidden = !atrasVisible;
  $("#composer").hidden = !composer;
  $("#tabbar").hidden = composer;
  $("#fab").hidden = !fab || !CFG.sesiones_cli;
  for (const b of document.querySelectorAll("#tabbar [data-tab]")) b.classList.toggle("on", b.dataset.tab === TAB_DE[ruta.v]);
}
const pintar = (html, f) => { if (f !== undefined && f === firma) return false; firma = f ?? ""; $("#main").innerHTML = html; return true; };

// ---------- Sesiones ----------
async function cargarSesiones() {
  const j = await getJ("/api/sesiones?hours=48");
  todasLasSesiones = j.sessions ?? [];
  // Fuera: archivadas, incógnito, vacías y las llamadas sueltas sin interfaz (escribano: claude -p de otro proceso).
  sesiones = (j.sessions ?? []).filter((s) => !s.archived && !s.incognito && s.state !== "vacia" && !(s.entrypoint === "sdk-cli" && s.motor === "otro"));
}

function tarjeta(s) {
  const esp = teEspera(s);
  const snip = s.state === "necesita_input" ? s.needs_input_detail : plano(s.last_response) || plano(s.last_prompt);
  const repo = s.repos?.[0] ?? s.workspace ?? "";
  return `<button class="m-card ${esp ? "espera" : ""}" data-s="${esc(s.session_id)}">
    <div class="t"><i class="dot ${esc(s.state)}"></i><span>${esc(titulo(s))}</span>${s.unseen ? `<b class="unseen">nuevo</b>` : ""}</div>
    <div class="meta">${esc(LABEL[s.state] ?? s.state)}${s.motor === "panel" ? " · CLI" : ""}${repo ? ` · ${esc(repo)}` : ""} · ${esc(ago(s.last_activity))}</div>
    ${snip ? `<div class="snip">${esc(String(snip).slice(0, 220))}</div>` : ""}
  </button>`;
}

function vistaSesiones() {
  marco({ titulo: "Sesiones", atrasVisible: false, fab: true });
  const vivas = sesiones.filter((s) => s.state !== "cerrada");
  const grupos = [
    ["Te esperan", "espera", vivas.filter(teEspera)],
    ["Trabajando", "", vivas.filter((s) => s.state === "trabajando")],
    ["Tu turno", "", vivas.filter((s) => s.state === "esperando" && !s.asks_question)],
    ["En pausa", "", vivas.filter((s) => s.state === "en_pausa")],
    ["Cerradas hoy", "", sesiones.filter((s) => s.state === "cerrada" && Date.now() - Date.parse(s.last_activity ?? 0) < 12 * 3600e3).slice(0, 8)],
  ].filter(([, , xs]) => xs.length);
  const ord = (xs) => xs.sort((a, b) => (b.pinned - a.pinned) || Date.parse(b.last_activity ?? 0) - Date.parse(a.last_activity ?? 0));
  const html = (grupos.length ? grupos.map(([t, cls, xs]) => `<div class="m-group ${cls}">${t}<span class="n">${xs.length}</span></div>${ord(xs).map(tarjeta).join("")}`).join("")
    : `<div class="m-empty">No hay sesiones abiertas.</div>`) + `<div class="m-pad"></div>`;
  pintar(html, JSON.stringify(["L", sesiones.map((s) => [s.session_id, s.state, s.last_activity, s.unseen, s.asks_question])]));
}

async function vistaSesion(id, forzar) {
  const s = sesiones.find((x) => x.session_id === id);
  const [det, pend] = await Promise.all([getJ(`/api/sesiones/${id}/detalle`).catch(() => ({})), getJ(`/api/sesiones/${id}/pendiente`).catch(() => ({}))]);
  if (ruta.v !== "sesion" || ruta.id !== id) return;
  const turnos = (det.turns ?? []).slice(-8);
  const f = JSON.stringify(["S", id, s?.state, s?.last_activity, pend?.id ?? null, turnos.length, turnos.at(-1)?.reply?.length, turnos.at(-1)?.tool_count, (s?.assets ?? []).length]);
  const escribe = s ? puedeEscribir(s) : false;
  marco({ titulo: s ? titulo(s) : "Sesión", atrasVisible: true, composer: escribe });
  if (f === firma && !forzar) return;

  let ask = "";
  if (pend && pend.kind) {
    const p = pend;
    const cuerpo = p.kind === "command" ? `<pre>${esc(p.detail?.command)}</pre>` : p.kind === "plan" ? `<pre>${esc(p.detail?.plan)}</pre>`
      : p.kind === "edit" ? `<div class="m-note">${esc(p.detail?.file_path ?? "")}</div>` : p.kind === "tool" ? `<pre>${esc(p.detail?.input)}</pre>` : "";
    if (p.kind === "choice") {
      ask = `<div class="m-ask">${(p.questions ?? []).slice(0, 1).map((q) => `<div class="q">${esc(q.question)}</div>
        <div class="m-btns">${q.options.map((o) => `<button class="m-btn opt" data-opt="${esc(o.label)}">${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</button>`).join("")}</div>`).join("")}
        ${(p.questions ?? []).length > 1 ? `<div class="m-note">Tiene más preguntas: respóndelas en el PC.</div>` : ""}</div>`;
    } else {
      ask = `<div class="m-ask"><div class="q">${esc(p.summary ?? "Pide permiso")}</div>${cuerpo}
        <div class="m-btns"><button class="m-btn ok" data-keys="1">Aprobar</button><button class="m-btn no" data-keys="2">Rechazar</button></div></div>`;
    }
  } else if (s?.state === "necesita_input" && s.needs_input_detail) {
    ask = `<div class="m-ask"><div class="q">${esc(s.needs_input_detail)}</div>
      <div class="m-btns"><button class="m-btn ok" data-keys="1">Aprobar</button><button class="m-btn no" data-keys="2">Rechazar</button></div></div>`;
  }
  const archivos = (s?.assets ?? []).filter((a) => a.exists).slice(0, 12);
  const archivosHtml = archivos.length ? `<div class="m-sec">Archivos de la sesión</div><div class="m-box">${archivos.map(archivoHtml).join("")}</div>` : "";
  const conv = turnos.map((t) => `<div class="m-turn">
      ${t.prompt ? `<div class="m-you">${esc(t.prompt)}</div>` : ""}
      ${t.tool_count ? `<div class="m-tools">· ${t.tool_count} herramienta${t.tool_count === 1 ? "" : "s"}${t.tools?.at(-1)?.label ? ` · última: ${esc(t.tools.at(-1).label)}` : ""}</div>` : ""}
      ${t.reply ? `<div class="m-reply">${md(t.reply)}</div>` : ""}
      <div class="m-at">${esc(ago(t.end_at ?? t.at))}</div>
    </div>`).join("");
  const abajo = window.innerHeight + window.scrollY >= document.body.scrollHeight - 140;
  pintar(`<div class="m-state"><i class="dot ${esc(s?.state ?? "")}"></i>${esc(LABEL[s?.state] ?? "")}${s?.repos?.[0] ? ` · ${esc(s.repos[0])}` : ""}${s?.git_branch ? ` · ${esc(s.git_branch)}` : ""}</div>
    ${ask}
    ${!escribe && s ? `<div class="m-note" style="margin-top:10px">${s.motor === "otro" ? "La maneja otro proceso (una terminal): respóndela ahí." : "No está abierta en VS Code: no se puede responder desde aquí."}</div>` : ""}
    ${conv || `<div class="m-empty">Sin conversación todavía.</div>`}
    ${archivosHtml}
    <div class="m-pad"></div>`, f);
  if (abajo || forzar) window.scrollTo(0, document.body.scrollHeight);
  if (s?.unseen) post(`/api/sesiones/${id}/meta`, { seen: true });
}

function archivoHtml(a) {
  const nombre = a.name ?? String(a.path).split(/[\\/]/).pop();
  const sub = `${esc(a.op ?? "")} · ${esc(ago(a.mtime ?? a.at))}${a.servable ? "" : " · solo en el PC"}`;
  return a.servable ? `<a class="m-file" href="${esc(viewUrl(a.path))}" target="_blank" rel="noopener"><span class="ext">${esc(a.ext ?? "")}</span><span class="grow">${esc(nombre)}<span>${sub}</span></span><span class="chev">›</span></a>`
    : `<div class="m-file"><span class="ext">${esc(a.ext ?? "")}</span><span class="grow">${esc(nombre)}<span>${sub}</span></span></div>`;
}

async function responder(body) {
  document.querySelectorAll(".m-ask .m-btn").forEach((b) => { b.disabled = true; });
  toast(body.keys?.[0] === "2" ? "Rechazando…" : body.options ? "Eligiendo…" : "Aprobando…", 15000);
  const r = await post(`/api/sesiones/${ruta.id}/responder`, body);
  toast(r.ok ? "Listo" : `No se pudo: ${razon(r)}. Respóndela en el PC.`, r.ok ? 2000 : 6000);
  if (!r.ok) document.querySelectorAll(".m-ask .m-btn").forEach((b) => { b.disabled = false; });
  await refrescar(true);
}

async function enviar(e) {
  e.preventDefault();
  const ta = $("#text"), text = ta.value.trim();
  if (!text || ruta.v !== "sesion") return;
  const btn = $("#send"); btn.disabled = true;
  toast("Enviando…", 20000);
  const r = await post(`/api/sesiones/${ruta.id}/enviar`, { text });
  btn.disabled = false;
  if (r.ok) { ta.value = ""; autoAlto(); toast("Enviado", 1800); await refrescar(true); }
  else toast(`No se envió: ${razon(r)}. Tu texto sigue en la caja.`, 7000);
}
function autoAlto() { const ta = $("#text"); ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight, window.innerHeight * 0.4)}px`; }

// ---------- Proyectos ----------
async function cargarFlujos() { flujos = await getJ("/api/flujos"); }
const proyectosVisibles = () => (flujos?.projects ?? []).filter((p) => !p.archivado && p.slug !== "sueltos");

function vistaProyectos() {
  marco({ titulo: "Proyectos", atrasVisible: false });
  if (!flujos) { pintar(`<div class="m-empty">Cargando…</div>`); return; }
  const ps = proyectosVisibles().sort((a, b) => ((b.overview?.te_espera ?? 0) - (a.overview?.te_espera ?? 0)) || Date.parse(b.ficha_mtime ?? 0) - Date.parse(a.ficha_mtime ?? 0));
  const html = ps.length ? `<div class="m-box" style="margin-top:12px">${ps.map((p) => {
    const vivos = (p.chats ?? []).filter((c) => c.alive).length, esp = p.overview?.te_espera ?? 0;
    return `<button class="m-row" data-p="${esc(p.slug)}"><span class="grow"><b>${esc(p.title || p.slug)}</b><span>${esc(plano(p.estado).slice(0, 90) || p.slug)}</span></span>
      ${esp ? `<span class="m-pill red">${esp} te espera${esp === 1 ? "" : "n"}</span>` : vivos ? `<span class="m-pill blue">${vivos} abierto${vivos === 1 ? "" : "s"}</span>` : ""}<span class="chev">›</span></button>`;
  }).join("")}</div><div class="m-pad"></div>` : `<div class="m-empty">No hay proyectos.</div>`;
  pintar(html, JSON.stringify(["P", ps.map((p) => [p.slug, p.ficha_mtime, p.overview?.te_espera, (p.chats ?? []).filter((c) => c.alive).length])]));
}

function vistaProyecto(slug) {
  const p = (flujos?.projects ?? []).find((x) => x.slug === slug);
  marco({ titulo: p ? (p.title || p.slug) : slug, atrasVisible: true });
  if (!flujos) { pintar(`<div class="m-empty">Cargando…</div>`); return; }
  if (!p) { pintar(`<div class="m-empty">No encontré el proyecto ${esc(slug)}.</div>`); return; }
  const cli = !!CFG.sesiones_cli;
  const hilos = (p.hilos ?? []).filter((h) => h.overview?.estado !== "resuelto");
  const resueltos = (p.hilos ?? []).length - hilos.length;
  const chats = (p.chats ?? []).slice(0, 8);
  const html = `
    ${p.estado ? `<div class="m-note m-clamp" style="margin-top:12px">${esc(plano(p.estado))}</div>` : ""}
    <div class="m-actions" style="margin-top:12px">
      ${cli ? `<button class="m-btn primary" data-nueva="retomar">▶ Retomar proyecto</button>` : ""}
      <button class="m-btn" data-texto="">Ver ficha</button>
    </div>
    ${(p.reservas ?? []).length ? `<div class="m-sec">En curso / reservas</div><div class="m-box">${p.reservas.map((r) => `<div>${esc(r.hilo || "—")} · <span class="mono">${esc(r.target || r.raw)}</span>${r.stale ? " · <b>vencida</b>" : ""}</div>`).join("")}</div>` : ""}
    ${(p.proximos ?? []).length ? `<div class="m-sec">Próximos pasos</div><div class="m-box"><ol>${p.proximos.map((x, i) => `<li>${md(x).replace(/^<p>|<\/p>$/g, "")}${cli ? ` <button class="m-pill blue" data-paso="${i}">▶ iniciar</button>` : ""}</li>`).join("")}</ol></div>` : ""}
    ${(p.bloqueos ?? []).length ? `<div class="m-sec">Bloqueos</div><div class="m-box"><ol>${p.bloqueos.map((x) => `<li>${md(x).replace(/^<p>|<\/p>$/g, "")}</li>`).join("")}</ol></div>` : ""}
    <div class="m-sec">Hilos${resueltos ? ` <span style="text-transform:none;font-weight:400">· ${resueltos} resuelto${resueltos === 1 ? "" : "s"}</span>` : ""}</div>
    <div class="m-box">${hilos.length ? hilos.map((h) => `<button class="m-row" data-texto="${esc(h.file)}"><span class="grow"><b>${esc(h.name)}</b><span>${esc(h.overview?.estado ?? "")}${h.overview?.motivo ? ` · ${esc(h.overview.motivo)}` : ""}</span></span>${h.session_info?.alive ? `<span class="m-pill blue">abierto</span>` : ""}<span class="chev">›</span></button>`).join("") : `<div class="m-note">Sin hilos abiertos.</div>`}</div>
    ${chats.length ? `<div class="m-sec">Chats del proyecto</div><div class="m-box">${chats.map((c) => `<button class="m-row" data-s="${esc(c.session_id)}"><i class="dot ${esc(c.alive ? c.state : "cerrada")}"></i><span class="grow"><b>${esc(c.tema && c.tema !== "(sin resumir)" ? c.tema : c.title ?? c.session_id.slice(0, 8))}</b><span>${c.hilo ? `hilo ${esc(c.hilo)} · ` : ""}${esc(c.alive ? LABEL[c.state] ?? c.state : ago(c.last_activity))}</span></span><span class="chev">›</span></button>`).join("")}</div>` : ""}
    <div class="m-pad"></div>`;
  pintar(html, JSON.stringify(["PR", slug, p.ficha_mtime, p.proximos, (p.hilos ?? []).map((h) => [h.file, h.mtime, h.overview?.estado, h.session_info?.alive]), chats.map((c) => [c.session_id, c.state, c.alive])]));
}

async function vistaTexto(slug, f) {
  const p = (flujos?.projects ?? []).find((x) => x.slug === slug);
  const h = f && f !== "ficha" ? (p?.hilos ?? []).find((x) => x.file === f) : null;
  marco({ titulo: h ? h.name : "Ficha", atrasVisible: true });
  const fsig = JSON.stringify(["T", slug, f, h?.mtime ?? p?.ficha_mtime]);
  if (fsig === firma) return;
  const r = await getJ(`/api/flujos/texto?project=${encodeURIComponent(slug)}&file=${encodeURIComponent(h ? h.file : "")}`).catch(() => ({ ok: false }));
  if (ruta.v !== "texto" || ruta.slug !== slug || ruta.f !== f) return;
  const acciones = CFG.sesiones_cli && h && p ? `<div class="m-actions" style="margin-top:12px"><button class="m-btn primary" data-nueva="hilo" data-hilo="${esc(h.file)}">▶ Seguir este hilo</button></div>` : "";
  pintar(`${acciones}<div class="m-prose" style="margin-top:12px">${r.ok ? md(r.text) : `<p>No se pudo leer (${esc(r.reason ?? "error")}).</p>`}</div><div class="m-pad"></div>`, fsig);
}

/** Abre «Nueva sesión» con el prompt y la carpeta ya puestos. */
function nuevaCon(prompt, cwd) {
  try { sessionStorage.setItem("m-nueva", JSON.stringify({ prompt, cwd })); } catch {}
  ir("nueva");
}
function cwdDeProyecto(p) {
  for (const c of p?.chats ?? []) { const s = sesiones.find((x) => x.session_id === c.session_id); if (s?.cwd) return s.cwd; }
  return null;
}

// ---------- Buscar ----------
function vistaBuscar() {
  marco({ titulo: "Buscar", atrasVisible: false });
  const b = busqueda;
  const res = b.cargando ? `<div class="m-empty">Buscando…</div>` : !b.res ? `<div class="m-empty">Busca una palabra en todas las conversaciones.</div>`
    : !b.res.length ? `<div class="m-empty">Sin resultados.</div>`
      : b.res.map((r) => `<button class="m-card" data-s="${esc(r.session_id)}"><div class="t"><span>${esc(r.title ?? r.session_id.slice(0, 8))}</span></div>
        <div class="meta">${esc((r.repos ?? [])[0] ?? "")}${(r.repos ?? []).length ? " · " : ""}${esc(ago(r.last_activity))} · ${r.total} coincidencia${r.total === 1 ? "" : "s"}</div>
        ${(r.hits ?? []).slice(0, 2).map((h) => `<div class="m-hit">${h.role === "user" ? "Tú: " : ""}${marcar(h.snippet, b.q)}</div>`).join("")}</button>`).join("");
  pintar(`<form class="m-search" id="buscar"><input name="q" type="search" placeholder="Buscar en conversaciones" value="${esc(b.q)}" enterkeyhint="search">
    <select name="dias">${[["1", "1 d"], ["7", "7 d"], ["30", "30 d"]].map(([v, l]) => `<option value="${v}" ${v === b.dias ? "selected" : ""}>${l}</option>`).join("")}</select></form>
    ${res}<div class="m-pad"></div>`, JSON.stringify(["B", b.q, b.dias, b.cargando, b.res?.length, b.res?.[0]?.session_id]));
  if (!b.res && !b.cargando) $("#buscar input")?.focus();
}
function marcar(snip, q) {
  const t = esc(snip);
  const terms = String(q).trim().split(/\s+/).filter((x) => x.length > 1).map((x) => esc(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return terms.length ? t.replace(new RegExp(`(${terms.join("|")})`, "gi"), "<mark>$1</mark>") : t;
}
async function buscar(q, dias) {
  busqueda = { q, dias, res: null, cargando: true }; firma = ""; vistaBuscar();
  const r = await getJ(`/api/buscar?q=${encodeURIComponent(q)}&dias=${dias}`).catch(() => ({ results: [] }));
  // Incógnito no aparece en ninguna vista del celular (tampoco en la búsqueda).
  const ocultas = new Set(todasLasSesiones.filter((s) => s.incognito).map((s) => s.session_id));
  const res = (r.results ?? []).filter((x) => !ocultas.has(x.session_id) && !/^\[inc[oó]gnito\]/i.test(String(x.title ?? "")));
  busqueda = { q, dias, res, cargando: false }; firma = ""; if (ruta.v === "buscar") vistaBuscar();
}

// ---------- Más: nueva sesión, VS Code ----------
function vistaMas() {
  marco({ titulo: "Más", atrasVisible: false });
  pintar(`<div class="m-box" style="margin-top:12px">
      ${CFG.sesiones_cli ? `<button class="m-row" data-ir="nueva"><span class="grow"><b>＋ Nueva sesión</b><span>Un chat nuevo que corre en el PC con el CLI de Claude</span></span><span class="chev">›</span></button>` : ""}
      <button class="m-row" data-ir="vscode"><span class="grow"><b>VS Code</b><span>Estado, traer al frente o reiniciar</span></span><span class="chev">›</span></button>
      <a class="m-row" href="/?completo=1" style="color:inherit;text-decoration:none"><span class="grow"><b>Versión completa</b><span>El panel de escritorio</span></span><span class="chev">›</span></a>
    </div>`, "M");
}

function vistaNueva() {
  marco({ titulo: "Nueva sesión", atrasVisible: true });
  if (firma === "N") return;
  if (!CFG.sesiones_cli) { pintar(`<div class="m-empty">Las sesiones con el CLI están desactivadas en el PC (config.cliSessions).</div>`, "N"); return; }
  let pre = {};
  try { pre = JSON.parse(sessionStorage.getItem("m-nueva") || "{}"); sessionStorage.removeItem("m-nueva"); } catch {}
  const dirs = [...new Set([pre.cwd, store.get("panel-cli:cwd"), ...sesiones.map((s) => s.cwd), ...(CFG.roots ?? [])].filter(Boolean))];
  const cwd = pre.cwd || store.get("panel-cli:cwd") || dirs[0] || "";
  const sug = pre.prompt ? sugerirPerfil(pre.prompt).id : "general";
  pintar(`<form class="m-form" id="nueva" autocomplete="off">
      <label>Carpeta <input name="cwd" list="m-dirs" required value="${esc(cwd)}"><datalist id="m-dirs">${dirs.map((d) => `<option value="${esc(d)}">`).join("")}</datalist>
        <small>Ruta del repo o carpeta en el PC.</small></label>
      <label>Mensaje <textarea name="prompt" required placeholder="Qué quieres que haga…">${esc(pre.prompt ?? "")}</textarea></label>
      <label>Tipo de tarea <select name="perfil">${PERFILES.map((p) => `<option value="${p.id}" ${p.id === sug ? "selected" : ""}>${esc(p.nombre)}</option>`).join("")}</select>
        <small data-porque>${esc(perfil(sug).porque ?? "")}</small></label>
      <div class="dos">
        <label>Modelo <select name="model">${["sonnet", "opusplan", "opus", "haiku", "fable"].map((m) => `<option ${m === perfil(sug).model ? "selected" : ""}>${m}</option>`).join("")}</select></label>
        <label>Esfuerzo <select name="effort">${["low", "medium", "high", "xhigh"].map((m) => `<option ${m === perfil(sug).effort ? "selected" : ""}>${m}</option>`).join("")}</select></label>
      </div>
      <label>Permisos <select name="modo"><option value="default">Pedir permisos (los apruebas aquí)</option><option value="acceptEdits">Aceptar ediciones</option><option value="plan">Solo planificar</option></select></label>
      <button class="m-btn primary" type="submit">Lanzar</button>
      <small>Corre en el PC con el CLI de Claude, no en VS Code: la ves y la respondes desde aquí.</small>
    </form><div class="m-pad"></div>`, "N");
}

async function lanzar(form) {
  const f = new FormData(form);
  const btn = form.querySelector("[type=submit]"); btn.disabled = true;
  toast("Lanzando…", 20000);
  const r = await post("/api/sesiones/nueva", { cwd: f.get("cwd"), prompt: f.get("prompt"), model: f.get("model"), effort: f.get("effort"), modo: f.get("modo") });
  btn.disabled = false;
  if (!r.ok) { toast(`No se pudo lanzar: ${razon(r)}`, 6000); return; }
  store.set("panel-cli:cwd", String(f.get("cwd")));
  toast("Sesión lanzada", 2000);
  history.replaceState({ dentro: false }, "", "#s=" + r.session_id);
  ruta = leerRuta(); firma = ""; refrescar(true);
}

async function vistaVscode(forzar) {
  marco({ titulo: "VS Code", atrasVisible: true });
  if (firma.startsWith("V") && !forzar) return;
  pintar(`<div class="m-empty">Consultando el PC…</div>`, "V0");
  const st = await getJ("/api/vscode").catch(() => ({ ok: false, texto: "sin conexión con el PC" }));
  if (ruta.v !== "vscode") return;
  const trab = st.sesiones?.trabajando ?? [];
  pintar(`<div class="m-box" style="margin-top:12px"><b>${esc(st.texto ?? (st.ok ? "OK" : "No se pudo consultar"))}</b>
      ${st.sugerencia ? `<div class="m-note" style="margin:6px 0 0">${esc(st.sugerencia)}</div>` : ""}
      <div class="m-note" style="margin:6px 0 0">${st.procesos ?? 0} procesos · ${(st.ventanas ?? []).length} ventana(s) · ${st.sesiones?.vivas ?? 0} sesión(es) abiertas</div></div>
    <div class="m-actions">
      <button class="m-btn" data-vs="mostrar">Traer al frente</button>
      <button class="m-btn danger" data-vs="reiniciar">Reiniciar VS Code</button>
    </div>
    ${trab.length ? `<div class="m-sec">Se cortarían al reiniciar</div><div class="m-box">${trab.map((t) => `<div>• ${esc(t.title ?? t.id.slice(0, 8))}</div>`).join("")}</div>` : ""}
    <p class="m-note">Reiniciar cierra todos los Code.exe y lo vuelve a abrir. Las conversaciones se conservan; un turno que esté trabajando se corta.</p>`, "V1");
}

async function accionVs(cual) {
  if (cual === "reiniciar") {
    const st = await getJ("/api/vscode").catch(() => ({}));
    const n = st.sesiones?.trabajando?.length ?? 0;
    if (!confirm(n ? `Hay ${n} sesión(es) trabajando: se cortará su turno. ¿Reiniciar VS Code?` : "¿Reiniciar VS Code en el PC?")) return;
    toast("Reiniciando VS Code…", 45000);
    const r = await post("/api/vscode/reiniciar", { confirmar: true, force: n > 0 });
    toast(r.ok ? (r.texto ?? "VS Code reiniciado") : `No se pudo: ${r.texto ?? razon(r)}`, 6000);
  } else {
    toast("Trayendo VS Code al frente…", 15000);
    const r = await post("/api/vscode/mostrar", {});
    toast(r.ok ? (r.texto ?? "Listo") : `No se pudo: ${r.texto ?? razon(r)}`, 5000);
  }
  firma = ""; vistaVscode(true);
}

// ---------- ciclo ----------
async function refrescar(forzar = false) {
  clearTimeout(timer);
  try {
    if (ruta.v !== "buscar" || !sesiones.length) await cargarSesiones();
    if (["proyectos", "proyecto", "texto"].includes(ruta.v) && (!flujos || forzar || ruta.v !== "texto")) await cargarFlujos();
    switch (ruta.v) {
      case "sesion": await vistaSesion(ruta.id, forzar); break;
      case "proyectos": vistaProyectos(); break;
      case "proyecto": vistaProyecto(ruta.slug); break;
      case "texto": await vistaTexto(ruta.slug, ruta.f); break;
      case "buscar": vistaBuscar(); break;
      case "mas": vistaMas(); break;
      case "nueva": vistaNueva(); break;
      case "vscode": await vistaVscode(forzar); break;
      default: vistaSesiones();
    }
  } catch { if (forzar) toast("Sin conexión con el PC"); }
  const s = ruta.v === "sesion" ? sesiones.find((x) => x.session_id === ruta.id) : null;
  const pausa = ["buscar", "nueva", "vscode", "mas", "texto"].includes(ruta.v);
  if (!pausa) timer = setTimeout(refrescar, document.hidden ? 30000 : s?.state === "trabajando" ? 3000 : ruta.v.startsWith("proyecto") ? 15000 : 6000);
}

$("#main").addEventListener("click", (e) => {
  const t = (sel) => e.target.closest(sel);
  let x;
  if ((x = t("[data-keys]"))) { responder({ keys: [x.dataset.keys] }); return; }
  if ((x = t("[data-opt]"))) { responder({ options: [x.dataset.opt] }); return; }
  if ((x = t("[data-paso]"))) {
    const p = proyectosVisibles().find((y) => y.slug === ruta.slug) ?? flujos.projects.find((y) => y.slug === ruta.slug);
    const paso = plano(p.proximos[Number(x.dataset.paso)]);
    nuevaCon(prompts.nuevo(p, slugHilo(paso.split(/[.:(]/)[0]) || "paso", paso), cwdDeProyecto(p)); return;
  }
  if ((x = t("[data-nueva]"))) {
    const p = flujos.projects.find((y) => y.slug === ruta.slug);
    const h = x.dataset.hilo ? p.hilos.find((y) => y.file === x.dataset.hilo) : null;
    nuevaCon(h ? prompts.hilo(p, h) : prompts.retomar(p), cwdDeProyecto(p)); return;
  }
  if ((x = t("[data-texto]"))) { ir(`p=${encodeURIComponent(ruta.slug)}&f=${encodeURIComponent(x.dataset.texto || "ficha")}`); return; }
  if ((x = t("[data-s]"))) { ir(`s=${x.dataset.s}`); return; }
  if ((x = t("[data-p]"))) { ir(`p=${encodeURIComponent(x.dataset.p)}`); return; }
  if ((x = t("[data-ir]"))) { ir(x.dataset.ir); return; }
  if ((x = t("[data-vs]"))) accionVs(x.dataset.vs);
});
$("#main").addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "buscar") { const q = e.target.q.value.trim(); if (q.length >= 2) buscar(q, e.target.dias.value); e.target.q.blur(); }
  if (e.target.id === "nueva") lanzar(e.target);
});
$("#main").addEventListener("change", (e) => {
  const f = e.target.form;
  if (f?.id === "buscar" && e.target.name === "dias" && busqueda.q) buscar(busqueda.q, e.target.value);
  if (f?.id === "nueva" && e.target.name === "perfil") {
    const p = perfil(e.target.value); f.model.value = p.model; f.effort.value = p.effort;
    f.querySelector("[data-porque]").textContent = p.porque ?? "";
  }
});
$("#tabbar").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) { history.replaceState({}, "", b.dataset.tab === "sesiones" ? location.pathname : `#${b.dataset.tab}`); ruta = leerRuta(); firma = ""; window.scrollTo(0, 0); refrescar(true); } });
$("#fab").addEventListener("click", () => ir("nueva"));
$("#back").addEventListener("click", atras);
$("#refresh").addEventListener("click", () => { firma = ""; if (ruta.v === "buscar" && busqueda.q) buscar(busqueda.q, busqueda.dias); else refrescar(true); });
$("#composer").addEventListener("submit", enviar);
$("#text").addEventListener("input", autoAlto);
document.addEventListener("visibilitychange", () => { if (!document.hidden && !["nueva", "buscar"].includes(ruta.v)) refrescar(); });

refrescar(true);
