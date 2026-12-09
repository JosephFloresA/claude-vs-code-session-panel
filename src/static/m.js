// Panel para el celular (/m), hecho desde cero. Pensado para una mano y para la pregunta «¿quién me necesita y qué hago?».
//   Inicio    «Jefe» arriba (escribes qué quieres → proyecto e hilo → sesión nueva) y lo que te necesita, con la acción en la misma tarjeta (aprobar, rechazar, elegir, responder rápido);
//             debajo lo que está trabajando y lo que espera tu turno.
//   Chats     todas las sesiones, con filtro; al tocar una, la conversación como app de mensajería.
//   Proyectos estado, próximos pasos (▶ arrancar uno), hilos, chats y ficha.
//   ＋        sesión nueva con el CLI del panel (corre en el PC).  🔎 búsqueda en todas las conversaciones.
//   ⋯         VS Code (estado, al frente, reiniciar), actualizar y versión completa.
// Rutas por hash: #chats · #proyectos · #s=<id> · #p=<slug>[&t=pasos|hilos|chats|ficha] · #h=<slug>&f=<hilo.md> · #nueva · #buscar[&q=]
// No comparte código de interfaz con el panel de PC: solo la API, los textos de prompts y perfiles, y el render de Markdown.
import "./token.js";   // fetch con el token vigente (se renueva solo si el panel se reinició)
import { renderMarkdown } from "./markdown.js";
import { CFG } from "./config.js";
import { prompts, slugHilo } from "./prompts.js";
import { PERFILES, perfil, sugerirPerfil } from "./perfiles.js";
import { describir, lanzarOpcion, lanzarTareas, motorDe, razonJefe } from "./jefe.js";

// ---------- utilidades ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const plano = (s) => String(s ?? "").replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#*_`>|~]+/g, " ").replace(/\s+/g, " ").trim();
const md = (t) => `<div class="md">${renderMarkdown(t, { headingOffset: 2 })}</div>`;
const mdLinea = (t) => renderMarkdown(t).replace(/^<p>|<\/p>\s*$/g, "");
const viewUrl = (p) => "/ver/" + String(p).replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
const TOKEN = () => $('meta[name="monitor-token"]')?.content ?? "";
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } },
};
function ago(iso, corto = false) {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 45) return "ahora";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return corto ? `${Math.round(s / 86400)} d` : `${Math.round(s / 86400)} d`;
}
const ICO = {
  chev: `<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>`,
  play: `<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z" fill="currentColor" stroke="none"/></svg>`,
  check: `<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  x: `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  open: `<svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg>`,
  monitor: `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>`,
  restart: `<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.6M20 4v4.6h-4.6M20 12a8 8 0 0 1-13.7 5.7L4 15.4M4 20v-4.6h4.6"/></svg>`,
  desktop: `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M3 13h18"/></svg>`,
  file: `<svg viewBox="0 0 24 24"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></svg>`,
  info: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>`,
  search: `<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>`,
};

let toastT = null;
function toast(msg, ms = 2800) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms);
}
function online(ok) { $("#offline").hidden = ok; }
async function getJ(u) {
  try { const r = await fetch(u, { cache: "no-store" }); if (r.status === 401) location.reload(); const j = await r.json(); online(true); return j; }
  catch (e) { online(false); throw e; }
}
const post = (u, body) => fetch(u, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN() }, body: JSON.stringify(body ?? {}) })
  .then((r) => r.json()).catch(() => ({ ok: false, reason: "red" }));

const RAZON = {
  title_mismatch: "VS Code estaba mostrando otra pestaña", no_vscode: "VS Code no quedó al frente en el PC", not_open: "la sesión ya no está abierta",
  focus_lost: "otra ventana del PC tomó el foco", not_confirmed: "VS Code no registró el mensaje", no_dialog: "no vi la pregunta en VS Code",
  no_button: "no encontré esa opción", not_applied: "la pregunta sigue abierta", red: "sin conexión con el PC", keyboard_off: "el envío por teclado está apagado",
  cli_desactivado: "las sesiones con CLI están desactivadas en el PC",
};
const razon = (r) => RAZON[r?.reason] ?? r?.error ?? r?.reason ?? "error";

// ---------- modelo ----------
const LABEL = { necesita_input: "Te necesita", esperando: "Tu turno", trabajando: "Trabajando", monitoreando: "Monitoreando", en_pausa: "En pausa", vacia: "Sin uso", cerrada: "Cerrada" };
const titulo = (s) => s?.custom_title || s?.title || s?.auto_title || plano(s?.first_prompt).slice(0, 60) || s?.session_id?.slice(0, 8) || "Sesión";
const repoDe = (s) => s?.repos?.[0] ?? s?.workspace ?? "";
const puedeEscribir = (s) => s?.motor === "panel" || (!!s?.pid && s?.entrypoint === "claude-vscode");
const RAPIDAS = ["Sí, dale", "Sigue", "No, espera", "Explícame más corto"];

const S = { todas: [], sesiones: [], pend: [], flujos: null, firma: "", timer: null, turnos: {}, abiertas: new Set(), filtro: "", verTodas: false, busq: { q: "", dias: "7", res: null, cargando: false } };
let ruta = leerRuta();

async function cargarSesiones() {
  const [j, p] = await Promise.all([getJ("/api/sesiones?hours=48"), getJ("/api/pendientes").catch(() => ({ pendientes: [] }))]);
  S.todas = j.sessions ?? [];
  // Fuera: archivadas, incógnito, vacías y las llamadas sin interfaz (escribano: claude -p de otro proceso).
  S.sesiones = S.todas.filter((s) => !s.archived && !s.incognito && s.state !== "vacia" && !(s.entrypoint === "sdk-cli" && s.motor === "otro"));
  S.pend = p.pendientes ?? [];
}
async function cargarFlujos() { S.flujos = await getJ("/api/flujos"); }
const sesionDe = (id) => S.sesiones.find((s) => s.session_id === id) ?? S.todas.find((s) => s.session_id === id);

/** Lo que te necesita: permisos/preguntas pendientes + sesiones que terminaron con una pregunta para ti. */
function necesitan() {
  const out = S.pend.map((p) => ({ tipo: "pend", p, s: sesionDe(p.session_id) }));
  const ya = new Set(S.pend.map((p) => p.session_id));
  for (const s of S.sesiones) {
    if (ya.has(s.session_id) || s.state === "cerrada") continue;
    if (s.state === "necesita_input") out.push({ tipo: "input", s });
    else if (s.state === "esperando" && s.asks_question) out.push({ tipo: "pregunta", s });
  }
  return out.sort((a, b) => Date.parse(b.s?.last_activity ?? 0) - Date.parse(a.s?.last_activity ?? 0));
}

// ---------- navegación ----------
function leerRuta() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("s")) return { v: "chat", id: h.get("s") };
  if (h.get("h")) return { v: "hilo", slug: h.get("h"), f: h.get("f") };
  if (h.get("p")) return { v: "proyecto", slug: h.get("p"), t: h.get("t") || "pasos" };
  if (h.has("buscar")) return { v: "buscar", q: h.get("q") ?? "" };
  const v = location.hash.slice(1);
  return { v: ["chats", "proyectos", "nueva"].includes(v) ? v : "inicio" };
}
const TAB = { inicio: "inicio", chats: "chats", chat: "chats", buscar: "chats", proyectos: "proyectos", proyecto: "proyectos", hilo: "proyectos", nueva: "inicio" };
function ir(hash, { reemplazar = false } = {}) {
  const url = hash ? `#${hash}` : location.pathname;
  if (reemplazar) history.replaceState({ dentro: history.state?.dentro ?? false }, "", url);
  else history.pushState({ dentro: true }, "", url);
  ruta = leerRuta(); S.firma = ""; window.scrollTo(0, 0); cambioDeChat(); refrescar(true);
}
window.addEventListener("popstate", () => { ruta = leerRuta(); S.firma = ""; refrescar(true); });
window.addEventListener("hashchange", () => { const r = leerRuta(); if (JSON.stringify(r) !== JSON.stringify(ruta)) { ruta = r; S.firma = ""; refrescar(true); } });
function atras() {
  if (history.state?.dentro) { history.back(); return; }
  const padre = { chat: "chats", buscar: "chats", hilo: `p=${encodeURIComponent(ruta.slug ?? "")}&t=hilos`, proyecto: "proyectos", nueva: "" }[ruta.v] ?? "";
  ir(padre, { reemplazar: true });
}

function marco({ t, sub = "", atras: conAtras = false, fab = false, buscar = true }) {
  $("#title").textContent = t;
  $("#subtitle").textContent = sub;
  $("#back").hidden = !conAtras;
  $("#act-search").hidden = !buscar;
  $("#fab").hidden = !fab || !CFG.sesiones_cli;
  document.body.classList.toggle("en-chat", ruta.v === "chat");
  $("#dock").hidden = ruta.v !== "chat";
  for (const b of document.querySelectorAll("#tabs [data-tab]")) b.classList.toggle("on", b.dataset.tab === TAB[ruta.v]);
}
/** Pinta la vista solo si cambió algo (firma), para no mover el scroll ni el foco en cada refresco. */
function pintar(html, firma) {
  if (firma !== undefined && firma === S.firma) return false;
  S.firma = firma ?? "";
  $("#view").innerHTML = html;
  return true;
}
function insignia() {
  const n = necesitan().length;
  const b = $("#badge"); b.hidden = !n; b.textContent = n > 9 ? "9+" : String(n);
  document.title = n ? `(${n}) Claude · Sesiones` : "Claude · Sesiones";
}

// ---------- Inicio ----------
function tarjetaNecesita(x) {
  const s = x.s, id = s?.session_id ?? x.p?.session_id;
  const head = `<div class="head"><i class="dot necesita_input"></i><b>${esc(titulo(s ?? x.p))}</b><time>${esc(ago(s?.last_activity))}</time></div>
    <div class="where">${esc(repoDe(s) || x.p?.workspace || "")}${s?.motor === "panel" ? " · CLI" : ""}</div>`;
  const abrir = `<button class="btn ghost sm" data-ir="s=${esc(id)}">Abrir ${ICO.open}</button>`;
  if (x.tipo === "pend") {
    const p = x.p, d = p.detail ?? {};
    if (p.kind === "choice") {
      const q = (p.questions ?? [])[0];
      return `<div class="card urge">${head}<div class="what">${esc(q?.question ?? p.summary)}</div>
        <div class="acts">${(q?.options ?? []).map((o) => `<button class="btn opt" data-opt="${esc(o.label)}" data-sid="${esc(id)}">${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</button>`).join("")}</div>
        ${(p.questions ?? []).length > 1 ? `<div class="why">Tiene ${p.questions.length} preguntas: la primera aquí, el resto en el PC.</div>` : ""}
        <div class="acts">${abrir}</div></div>`;
    }
    const cuerpo = d.command ?? d.plan ?? (p.kind === "edit" ? d.file_path : d.input) ?? "";
    return `<div class="card urge">${head}<div class="what">${esc(p.summary ?? "Pide permiso")}</div>
      ${cuerpo ? `<pre data-expand>${esc(cuerpo)}</pre>` : ""}
      ${p.risky ? `<div class="why">⚠ Revísalo: ${esc(p.risk_reason ?? "comando con riesgo")}</div>` : ""}
      <div class="acts"><button class="btn ok grow" data-keys="1" data-sid="${esc(id)}">${ICO.check}Aprobar</button>
        <button class="btn no grow" data-keys="2" data-sid="${esc(id)}">${ICO.x}Rechazar</button></div>
      <div class="acts">${abrir}</div></div>`;
  }
  if (x.tipo === "input") {
    return `<div class="card urge">${head}<div class="what">${esc(s.needs_input_detail ?? "Espera tu respuesta en VS Code")}</div>
      <div class="acts"><button class="btn ok grow" data-keys="1" data-sid="${esc(id)}">${ICO.check}Aprobar</button>
        <button class="btn no grow" data-keys="2" data-sid="${esc(id)}">${ICO.x}Rechazar</button></div>
      <div class="acts">${abrir}</div></div>`;
  }
  // Terminó con una pregunta: lo último que dijo + respuestas rápidas.
  const final = plano(s.last_response);
  const cola = final.length > 320 ? `…${final.slice(-320)}` : final;
  return `<div class="card urge">${head}<div class="quote">${esc(cola)}</div>
    <div class="acts">${puedeEscribir(s) ? RAPIDAS.slice(0, 3).map((r) => `<button class="btn sm" data-rapida="${esc(r)}" data-sid="${esc(id)}">${esc(r)}</button>`).join("") : ""}
      <button class="btn pri sm" data-ir="s=${esc(id)}">Responder…</button></div></div>`;
}

function filaSesion(s, { sub } = {}) {
  const linea = sub ?? (s.state === "trabajando" ? (s.last_action?.label ?? s.last_action?.tool ?? "Trabajando…") : plano(s.last_response) || plano(s.last_prompt));
  return `<button class="row" data-ir="s=${esc(s.session_id)}"><i class="dot ${esc(s.state)}"></i>
    <span class="main"><b><span>${esc(titulo(s))}</span><time>${esc(ago(s.last_activity))}</time></b><span class="sub">${esc(repoDe(s))}${repoDe(s) && linea ? " · " : ""}${esc(String(linea ?? "").slice(0, 160))}</span></span>
    ${s.unseen ? `<i class="new"></i>` : ""}</button>`;
}

function vistaInicio() {
  marco({ t: "Inicio", fab: true });
  const nec = necesitan();
  const vivas = S.sesiones.filter((s) => s.state !== "cerrada");
  const enNec = new Set(nec.map((x) => x.s?.session_id ?? x.p?.session_id));
  const trab = vivas.filter((s) => (s.state === "trabajando" || s.state === "monitoreando") && !enNec.has(s.session_id));
  const turno = vivas.filter((s) => s.state === "esperando" && !enNec.has(s.session_id))
    .sort((a, b) => Date.parse(b.last_activity ?? 0) - Date.parse(a.last_activity ?? 0));
  const pausa = vivas.filter((s) => s.state === "en_pausa").length;
  const html = `
    ${nec.length ? `<div class="sec urge">Te necesitan <span class="n">${nec.length}</span></div>${nec.map(tarjetaNecesita).join("")}`
      : `<div class="hero-ok"><div class="big">✓</div><b>Nada te espera</b>${trab.length ? `${trab.length} sesión${trab.length === 1 ? "" : "es"} trabajando` : "Todo tranquilo"}</div>`}
    ${trab.length ? `<div class="sec">Trabajando <span class="n">${trab.length}</span></div><div class="list">${trab.map((s) => filaSesion(s)).join("")}</div>` : ""}
    ${turno.length ? `<div class="sec">Tu turno <span class="n">${turno.length}</span>${turno.length > 5 ? `<button class="more" data-ir="chats">Ver todas</button>` : ""}</div>
      <div class="list">${turno.slice(0, 5).map((s) => filaSesion(s)).join("")}</div>` : ""}
    ${pausa ? `<div class="sec">En pausa <span class="n">${pausa}</span><button class="more" data-ir="chats">Ver en Chats</button></div>` : ""}`;
  const firma = JSON.stringify(["I", S.pend.map((p) => [p.session_id, p.summary]), S.sesiones.map((s) => [s.session_id, s.state, s.last_activity, s.unseen, s.asks_question, s.last_action?.at])]);
  // El «Jefe» queda fijo arriba (no se repinta, para no perder lo que escribes); solo cambia la lista.
  if (!$("#view #f-jefe")) {
    S.firma = "";
    let borrador = ""; try { borrador = sessionStorage.getItem("m-jefe") ?? ""; } catch {}
    $("#view").innerHTML = `<form class="jefe" id="f-jefe" autocomplete="off">
      <div class="jefe-modo" role="tablist">${Object.entries(MODOS_JEFE).map(([k, m]) => `<button type="button" data-jefe-modo="${k}">${esc(m.nombre)}</button>`).join("")}</div>
      <textarea name="texto" rows="2" enterkeyhint="send" aria-label="Mensaje para el Jefe">${esc(borrador)}</textarea>
      <button type="submit" class="btn pri" aria-label="Ir">${ICO.open}</button>
      <small data-jefe-ayuda></small></form><div id="inicio-lista"></div>`;
    pintarModoJefe();
  }
  if (firma === S.firma) return;
  S.firma = firma;
  $("#inicio-lista").innerHTML = html;
}

// ---------- Jefe (dos modos: Derivar y Jarvis) ----------
const MODOS_JEFE = {
  derivar: { nombre: "Derivar", ph: "¿Qué necesitas? Te llevo al proyecto y al hilo", ayuda: "Elige proyecto, hilo o chat abierto, lanza en el PC y te lleva." },
  jarvis: { nombre: "Jarvis", ph: "Pregúntale o pídele algo del panel", ayuda: "Conversa y maneja el panel: estado, derivar, aprobar, archivar. Confirma antes de actuar." },
};
const modoJefe = () => (store.get("m-jefe-modo") === "jarvis" ? "jarvis" : "derivar");
function pintarModoJefe() {
  const f = $("#f-jefe"); if (!f) return;
  const m = modoJefe();
  for (const b of f.querySelectorAll("[data-jefe-modo]")) b.classList.toggle("on", b.dataset.jefeModo === m);
  f.texto.placeholder = MODOS_JEFE[m].ph;
  $("[data-jefe-ayuda]", f).innerHTML = `${esc(MODOS_JEFE[m].ayuda)}${m === "jarvis" ? ` <button type="button" class="link" data-jarvis-nuevo>Conversación nueva</button>` : ""}`;
}
async function jarvis(form) {
  const texto = form.texto.value.trim(), btn = $("[type=submit]", form);
  if (texto.length < 2) { form.texto.focus(); return; }
  btn.disabled = true; toast("Hablando con Jarvis…", 20000);
  const r = await post("/api/jarvis", { texto });
  btn.disabled = false;
  if (!r.ok) { toast(`No se pudo: ${razonJefe(r)}`, 6000); return; }
  limpiarJefe(); toast(r.nueva ? "Jarvis empezó una conversación" : "Enviado a Jarvis", 2000);
  ir(`s=${r.session_id}`);
}
async function jefe(form) {
  if (modoJefe() === "jarvis") { jarvis(form); return; }
  const texto = form.texto.value.trim(), btn = $("[type=submit]", form);
  if (texto.length < 3) { form.texto.focus(); return; }
  btn.disabled = true; form.classList.add("busy"); toast("Buscando el proyecto…", 60000);
  const r = await post("/api/jefe", { texto });
  btn.disabled = false; form.classList.remove("busy");
  if (!r.ok) { toast(`No se pudo: ${razonJefe(r)}`, 6000); return; }
  if (!r.cli) { toast("Las sesiones con el CLI están desactivadas en el PC (config.cliSessions)", 7000); return; }
  S.jefe = { texto, ops: [r.decision, ...r.alternativas], tareas: r.tareas ?? [] };
  if (!S.jefe.ops.some((o) => o.accion === "suelto")) S.jefe.ops.push({ accion: "suelto", motivo: "", cwd: r.decision.cwd, info: null });
  if (r.auto) { await lanzarJefe(0); return; }
  $("#toast").hidden = true;
  if (S.jefe.tareas.length) { hojaTareas(); return; }
  hojaJefe(r);
}
function hojaTareas() {
  const ts = S.jefe.tareas;
  abrirHoja(`<h3>${ts.length} tareas</h3><div class="note">Cada una va a su lugar. Revisa y lanza:</div>
    ${ts.map((t) => { const d = describir(t.decision); return `<div class="item tarea">${ICO.chev}<span>${esc(d.titulo)}<small>${esc(d.detalle)} · «${esc(t.texto.slice(0, 120))}»</small></span></div>`; }).join("")}
    <button class="btn pri" data-jefe-todas style="width:100%;margin-top:10px">${ICO.play} Lanzar las ${ts.length}</button>
    <button class="item" data-jefe-una>${ICO.file}<span>Tratarlo como una sola tarea<small>Elegir un solo destino</small></span></button>`);
}
async function lanzarTodas() {
  cerrarHoja(); toast(`Lanzando ${S.jefe.tareas.length} tareas en el PC…`, 60000);
  const res = await lanzarTareas(post, S.jefe.tareas);
  const ok = res.filter((x) => x.r.ok), mal = res.filter((x) => !x.r.ok);
  toast(mal.length ? `${ok.length} lanzadas · ${mal.length} fallaron: ${mal.map((x) => razonJefe(x.r)).join(", ")}` : `${ok.length} lanzadas`, 6000);
  if (ok.length) { limpiarJefe(); ir(`s=${ok[0].r.session_id}`); }
}
function limpiarJefe() {
  const f = $("#f-jefe"); if (f) f.texto.value = "";
  try { sessionStorage.removeItem("m-jefe"); } catch {}
}
function hojaJefe(r) {
  const op = (o, i) => { const d = describir(o), m = motorDe(S.jefe.texto, o);
    return `<button class="item" data-jefe-op="${i}">${i === 0 ? ICO.play : ICO.chev}<span>${esc(d.titulo)}<small>${esc(d.detalle)}${o.motivo ? ` · ${esc(o.motivo)}` : ""} · ${esc(m.model)} ${esc(m.effort)}</small></span></button>`; };
  abrirHoja(`<h3>¿A dónde lo llevo?</h3>
    <div class="note">${r.fuente === "modelo" ? `No estoy seguro (confianza ${Math.round((r.decision.confianza ?? 0) * 100)} %).` : "El modelo no respondió; estas opciones salen de las palabras del mensaje."} Elige una:</div>
    ${S.jefe.ops.map(op).join("")}
    <button class="item" data-jefe-mano>${ICO.file}<span>Armarla a mano<small>Abre «Nueva sesión» con tu mensaje</small></span></button>`);
}
async function lanzarJefe(i) {
  const o = S.jefe?.ops?.[i];
  if (!o) return;
  cerrarHoja();
  toast(o.accion === "enviar_chat" ? `Escribiendo en ${describir(o).titulo}…` : `→ ${describir(o).titulo} · lanzando en el PC…`, 30000);
  const r = await lanzarOpcion(post, S.jefe.texto, o);
  if (!r.ok) { toast(`No se pudo lanzar: ${razonJefe(r)}`, 7000); return; }
  limpiarJefe();
  toast(r.enviado ? `Enviado a ${describir(r.opcion ?? o).titulo}` : `→ ${describir(r.opcion ?? o).titulo}`, 3500);
  ir(`s=${r.session_id}`);
}

// ---------- Chats ----------
function vistaChats() {
  marco({ t: "Chats", fab: true });
  const f = S.filtro.trim().toLowerCase();
  const base = S.verTodas ? S.sesiones : S.sesiones.filter((s) => s.state !== "cerrada");
  const xs = base.filter((s) => !f || `${titulo(s)} ${repoDe(s)} ${s.git_branch ?? ""}`.toLowerCase().includes(f))
    .sort((a, b) => (b.pinned - a.pinned) || Date.parse(b.last_activity ?? 0) - Date.parse(a.last_activity ?? 0));
  const lista = xs.length ? `<div class="list" style="margin-top:12px">${xs.map((s) => filaSesion(s)).join("")}</div>`
    : `<div class="empty">${f ? "Ningún chat coincide." : "No hay chats abiertos."}</div>`;
  const cuerpo = `${lista}${f ? `<div style="text-align:center;margin:16px"><button class="btn" data-buscar-todo>${ICO.search} Buscar «${esc(S.filtro.trim())}» en las conversaciones</button></div>` : ""}`;
  const firma = JSON.stringify(["C", f, S.verTodas, xs.map((s) => [s.session_id, s.state, s.last_activity, s.unseen])]);
  if (!$("#view .filter[data-chats]")) {
    S.firma = "";
    $("#view").innerHTML = `<div class="filter" data-chats>${ICO.search}<input type="search" id="filtro" placeholder="Filtrar por nombre o repo" value="${esc(S.filtro)}" enterkeyhint="search"></div>
      <div class="seg"><button data-ver="0" class="${S.verTodas ? "" : "on"}">Abiertos</button><button data-ver="1" class="${S.verTodas ? "on" : ""}">Últimas 48 h</button></div>
      <div id="chats-lista"></div>`;
  }
  if (firma === S.firma) return;
  S.firma = firma;
  for (const b of document.querySelectorAll("[data-ver]")) b.classList.toggle("on", (b.dataset.ver === "1") === S.verTodas);
  $("#chats-lista").innerHTML = cuerpo;
}

// ---------- Chat ----------
async function vistaChat(id, forzar) {
  const n = S.turnos[id] ?? 10;
  const [det, pend] = await Promise.all([getJ(`/api/sesiones/${id}/detalle?turnos=${n}`).catch(() => ({})), getJ(`/api/sesiones/${id}/pendiente`).catch(() => ({}))]);
  if (ruta.v !== "chat" || ruta.id !== id) return;
  const s = sesionDe(id);
  marco({ t: titulo(s), sub: [repoDe(s), s?.git_branch, s ? LABEL[s.state] : ""].filter(Boolean).join(" · "), atras: true, buscar: false });
  pintarDock(s, pend);
  const turnos = det.turns ?? [];
  const firma = JSON.stringify(["S", id, s?.state, s?.last_activity, s?.last_action?.at, turnos.length, turnos.at(-1)?.reply?.length, turnos.at(-1)?.tool_count, [...S.abiertas]]);
  if (firma === S.firma && !forzar) return;
  const abajo = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
  const msgs = turnos.map((t, i) => {
    const k = `${id}:${i}:${t.at}`;
    const tools = t.tools ?? [];
    return `${t.prompt ? `<div class="msg you"><div class="bubble">${esc(t.prompt)}</div><div class="meta">${esc(ago(t.at))}</div></div>` : ""}
      ${tools.length ? `<button class="tools" data-tools="${esc(k)}">⚙ ${tools.length} paso${tools.length === 1 ? "" : "s"}${tools.at(-1)?.label ? ` · ${esc(tools.at(-1).label)}` : ""}</button>
        ${S.abiertas.has(k) ? `<div class="tools-list">${tools.slice(-40).map((x) => `<div>${esc(x.tool)} · ${esc(x.label ?? "")}</div>`).join("")}</div>` : ""}` : ""}
      ${t.reply ? `<div class="msg claude"><div class="bubble">${md(t.reply)}</div><div class="meta">${esc(ago(t.end_at ?? t.at))}</div></div>` : ""}`;
  }).join("");
  const trabajando = s?.state === "trabajando" ? `<div class="working"><i class="dot trabajando"></i>Trabajando${s.last_action?.label ? ` · ${esc(s.last_action.label)}` : "…"}</div>` : "";
  pintar(`<div class="thread">${det.hay_mas ? `<button class="btn sm ghost load-more" data-mas>Ver mensajes anteriores</button>` : ""}
    ${msgs || `<div class="empty">Sin mensajes todavía.</div>`}${trabajando}</div>`, firma);
  if (abajo || forzar) requestAnimationFrame(() => window.scrollTo(0, document.documentElement.scrollHeight));
  if (s?.unseen) post(`/api/sesiones/${id}/meta`, { seen: true });
}

function pintarDock(s, pend) {
  const ask = $("#ask"), chips = $("#chips"), comp = $("#composer");
  let html = "";
  if (pend?.kind) {
    const d = pend.detail ?? {};
    if (pend.kind === "choice") {
      const q = (pend.questions ?? [])[0];
      html = `<div class="t"><i class="dot necesita_input"></i>${esc(q?.question ?? pend.summary)}</div>
        <div class="acts">${(q?.options ?? []).map((o) => `<button class="btn opt" data-opt="${esc(o.label)}" data-sid="${esc(s?.session_id)}">${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ""}</button>`).join("")}</div>`;
    } else {
      const cuerpo = d.command ?? d.plan ?? (pend.kind === "edit" ? d.file_path : d.input) ?? "";
      html = `<div class="t"><i class="dot necesita_input"></i>${esc(pend.summary ?? "Pide permiso")}</div>${cuerpo ? `<pre>${esc(cuerpo)}</pre>` : ""}
        <div class="acts"><button class="btn ok grow" data-keys="1" data-sid="${esc(s?.session_id)}">${ICO.check}Aprobar</button><button class="btn no grow" data-keys="2" data-sid="${esc(s?.session_id)}">${ICO.x}Rechazar</button></div>`;
    }
  } else if (s?.state === "necesita_input") {
    html = `<div class="t"><i class="dot necesita_input"></i>${esc(s.needs_input_detail ?? "Espera tu respuesta")}</div>
      <div class="acts"><button class="btn ok grow" data-keys="1" data-sid="${esc(s.session_id)}">${ICO.check}Aprobar</button><button class="btn no grow" data-keys="2" data-sid="${esc(s.session_id)}">${ICO.x}Rechazar</button></div>`;
  }
  if (ask.dataset.html !== html) { ask.innerHTML = html; ask.dataset.html = html; }
  ask.hidden = !html;
  const escribe = puedeEscribir(s);
  const chipsHtml = escribe && s?.state === "esperando" ? RAPIDAS.map((r) => `<button type="button" data-rapida="${esc(r)}" data-sid="${esc(s.session_id)}">${esc(r)}</button>`).join("") : "";
  if (chips.dataset.html !== chipsHtml) { chips.innerHTML = chipsHtml; chips.dataset.html = chipsHtml; }
  chips.hidden = !chipsHtml;
  comp.hidden = !escribe;
  let nope = $("#dock .nope");
  if (!escribe) {
    if (!nope) { nope = document.createElement("div"); nope.className = "nope"; $("#dock").appendChild(nope); }
    nope.textContent = !s ? "" : s.motor === "otro" ? "La maneja otro proceso (una terminal): respóndela ahí." : s.state === "cerrada" ? "Sesión cerrada." : "No está abierta en VS Code: no se puede responder desde aquí.";
  } else nope?.remove();
}

async function responder(sid, body) {
  const btns = document.querySelectorAll(`[data-sid="${CSS.escape(sid)}"]`);
  btns.forEach((b) => { b.disabled = true; });
  toast(body.keys?.[0] === "2" ? "Rechazando…" : body.options ? "Eligiendo…" : "Aprobando…", 15000);
  const r = await post(`/api/sesiones/${sid}/responder`, body);
  toast(r.ok ? "Listo" : `No se pudo: ${razon(r)}. Hazlo en el PC.`, r.ok ? 1800 : 6000);
  if (!r.ok) btns.forEach((b) => { b.disabled = false; });
  S.firma = ""; await refrescar(true);
}

async function enviarTexto(sid, text) {
  const r = await post(`/api/sesiones/${sid}/enviar`, { text });
  if (!r.ok) toast(`No se envió: ${razon(r)}.`, 6500);
  else toast("Enviado", 1500);
  return r.ok;
}
async function enviarComposer(e) {
  e?.preventDefault();
  const ta = $("#text"), text = ta.value.trim();
  if (!text || ruta.v !== "chat") return;
  const btn = $("#send"); btn.disabled = true;
  const ok = await enviarTexto(ruta.id, text);
  btn.disabled = false;
  if (ok) { ta.value = ""; guardarBorrador(); alto(); S.firma = ""; await refrescar(true); }
}
function alto() {
  const ta = $("#text"), max = innerHeight * 0.38;
  ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight, max)}px`;
  ta.style.overflowY = ta.scrollHeight > max ? "auto" : "hidden";
}
function guardarBorrador() { if (ruta.v === "chat") { try { sessionStorage.setItem(`m-borrador:${ruta.id}`, $("#text").value); } catch {} } }
function cargarBorrador() { try { $("#text").value = ruta.v === "chat" ? sessionStorage.getItem(`m-borrador:${ruta.id}`) ?? "" : ""; } catch {} alto(); }

// ---------- Proyectos ----------
const proyectos = () => (S.flujos?.projects ?? []).filter((p) => !p.archivado && p.slug !== "sueltos");
const proyecto = (slug) => (S.flujos?.projects ?? []).find((p) => p.slug === slug);

function vistaProyectos() {
  marco({ t: "Proyectos" });
  if (!S.flujos) { pintar(`<div class="skel"></div><div class="skel"></div><div class="skel"></div>`, "Pcarga"); return; }
  const ps = proyectos().map((p) => ({ p, esp: p.overview?.te_espera ?? 0, vivos: (p.chats ?? []).filter((c) => c.alive).length }))
    .sort((a, b) => (b.esp - a.esp) || (b.vivos - a.vivos) || Date.parse(b.p.ficha_mtime ?? 0) - Date.parse(a.p.ficha_mtime ?? 0));
  const html = ps.length ? `<div class="list" style="margin-top:12px">${ps.map(({ p, esp, vivos }) => `<button class="row" data-ir="p=${esc(encodeURIComponent(p.slug))}">
      <span class="main"><b><span>${esc(p.title || p.slug)}</span><time>${esc(ago(p.ficha_mtime))}</time></b><span class="sub two">${esc(plano(p.estado) || "—")}</span></span>
      ${esp ? `<span class="pill red">${esp}</span>` : vivos ? `<span class="pill blue">${vivos} abierto${vivos === 1 ? "" : "s"}</span>` : ""}<span class="chev">${ICO.chev}</span></button>`).join("")}</div>`
    : `<div class="empty">No hay proyectos.</div>`;
  pintar(html, JSON.stringify(["P", ps.map(({ p, esp, vivos }) => [p.slug, p.ficha_mtime, esp, vivos])]));
}

async function vistaProyecto(slug, tab) {
  const p = proyecto(slug);
  marco({ t: p ? (p.title || p.slug) : slug, sub: p ? `${(p.hilos ?? []).length} hilos · ${(p.chats ?? []).length} chats` : "", atras: true });
  if (!S.flujos) { pintar(`<div class="skel"></div><div class="skel"></div>`, "PRcarga"); return; }
  if (!p) { pintar(`<div class="empty">No encontré el proyecto «${esc(slug)}».</div>`, "PRx"); return; }
  const cli = !!CFG.sesiones_cli;
  const tabs = [["pasos", "Pasos"], ["hilos", "Hilos"], ["chats", "Chats"], ["ficha", "Ficha"]];
  let cuerpo = "";
  if (tab === "pasos") {
    cuerpo = `${(p.proximos ?? []).length ? `<div class="sec">Próximos pasos</div><ol class="steps">${p.proximos.map((x, i) => `<li><span class="num">${i + 1}</span><span class="txt">${mdLinea(x)}</span>
        ${cli ? `<button class="go" data-paso="${i}" aria-label="Arrancar este paso">${ICO.play}</button>` : ""}</li>`).join("")}</ol>` : `<div class="empty">Sin próximos pasos en la ficha.</div>`}
      ${(p.bloqueos ?? []).length ? `<div class="sec">Bloqueos</div><ol class="steps warn">${p.bloqueos.map((x) => `<li><span class="num">!</span><span class="txt">${mdLinea(x)}</span></li>`).join("")}</ol>` : ""}
      ${(p.reservas ?? []).length ? `<div class="sec">En curso</div><div class="list">${p.reservas.map((r) => `<div class="row"><span class="main"><b><span>${esc(r.hilo || "—")}</span>${r.stale ? `<span class="pill amber">vencida</span>` : ""}</b><span class="sub mono">${esc(r.target || r.raw)}</span></span></div>`).join("")}</div>` : ""}`;
  } else if (tab === "hilos") {
    const hs = (p.hilos ?? []).slice().sort((a, b) => (a.overview?.estado === "resuelto") - (b.overview?.estado === "resuelto") || Date.parse(b.mtime ?? 0) - Date.parse(a.mtime ?? 0));
    cuerpo = hs.length ? `<div class="list" style="margin-top:12px">${hs.map((h) => {
      const est = h.overview?.estado ?? "", cls = est === "te_espera" ? "red" : est === "trabajando" ? "blue" : est === "resuelto" ? "green" : "";
      return `<button class="row" data-ir="h=${esc(encodeURIComponent(p.slug))}&f=${esc(encodeURIComponent(h.file))}"><span class="main"><b><span>${esc(h.name)}</span><time>${esc(ago(h.mtime))}</time></b>
        <span class="sub">${esc(h.overview?.motivo ?? plano(h.estado))}</span></span>${est ? `<span class="pill ${cls}">${esc(est.replace("_", " "))}</span>` : ""}<span class="chev">${ICO.chev}</span></button>`;
    }).join("")}</div>` : `<div class="empty">Sin hilos.</div>`;
  } else if (tab === "chats") {
    const cs = p.chats ?? [];
    cuerpo = cs.length ? `<div class="list" style="margin-top:12px">${cs.map((c) => `<button class="row" data-ir="s=${esc(c.session_id)}"><i class="dot ${esc(c.alive ? c.state : "cerrada")}"></i>
      <span class="main"><b><span>${esc(c.tema && c.tema !== "(sin resumir)" ? c.tema : c.title ?? c.session_id.slice(0, 8))}</span><time>${esc(ago(c.last_activity))}</time></b>
      <span class="sub">${c.hilo ? `hilo ${esc(c.hilo)}` : "principal"}${c.alive ? ` · ${esc(LABEL[c.state] ?? c.state)}` : ""}</span></span><span class="chev">${ICO.chev}</span></button>`).join("")}</div>`
      : `<div class="empty">Sin chats en este proyecto.</div>`;
  } else {
    const r = await getJ(`/api/flujos/texto?project=${encodeURIComponent(slug)}&file=`).catch(() => ({ ok: false }));
    if (ruta.v !== "proyecto" || ruta.slug !== slug || ruta.t !== "ficha") return;
    cuerpo = `<div class="prose">${r.ok ? md(r.text) : "<p>No se pudo leer la ficha.</p>"}</div>`;
  }
  const html = `<div class="p-hero">${p.estado ? `<div class="estado" data-toggle-open>${esc(plano(p.estado))}</div>` : ""}
      <div class="acts">${cli ? `<button class="btn pri grow" data-retomar>${ICO.play} Retomar proyecto</button>` : ""}</div></div>
    <div class="seg">${tabs.map(([k, l]) => `<button data-ptab="${k}" class="${k === tab ? "on" : ""}">${l}${k === "hilos" ? ` · ${(p.hilos ?? []).length}` : k === "chats" ? ` · ${(p.chats ?? []).length}` : ""}</button>`).join("")}</div>
    ${cuerpo}`;
  pintar(html, JSON.stringify(["PR", slug, tab, p.ficha_mtime, p.proximos, (p.hilos ?? []).map((h) => [h.file, h.mtime, h.overview?.estado]), (p.chats ?? []).map((c) => [c.session_id, c.state, c.alive])]));
}

async function vistaHilo(slug, file) {
  const p = proyecto(slug), h = (p?.hilos ?? []).find((x) => x.file === file);
  marco({ t: h?.name ?? file, sub: p ? (p.title || p.slug) : "", atras: true });
  const firma = JSON.stringify(["H", slug, file, h?.mtime]);
  if (firma === S.firma) return;
  const r = await getJ(`/api/flujos/texto?project=${encodeURIComponent(slug)}&file=${encodeURIComponent(file)}`).catch(() => ({ ok: false }));
  if (ruta.v !== "hilo" || ruta.f !== file) return;
  pintar(`${CFG.sesiones_cli && p && h ? `<div class="p-hero"><div class="acts"><button class="btn pri grow" data-seguir="${esc(file)}">${ICO.play} Seguir este hilo</button></div></div>` : ""}
    <div class="prose">${r.ok ? md(r.text) : "<p>No se pudo leer el hilo.</p>"}</div>`, firma);
}

/** La carpeta donde suele trabajar el proyecto: la del chat más reciente que la tenga. */
function cwdDe(p) {
  for (const c of p?.chats ?? []) { const s = sesionDe(c.session_id); if (s?.cwd) return s.cwd; }
  return null;
}
function nuevaCon(prompt, cwd) {
  try { sessionStorage.setItem("m-nueva", JSON.stringify({ prompt, cwd })); } catch {}
  ir("nueva");
}

// ---------- Nueva sesión ----------
const nombreCorto = (p) => String(p.nombre).split(" (")[0];
function vistaNueva() {
  marco({ t: "Nueva sesión", sub: "Corre en el PC con el CLI de Claude", atras: true, buscar: false });
  if (S.firma === "N") return;
  if (!CFG.sesiones_cli) { pintar(`<div class="empty">Las sesiones con el CLI están desactivadas en el PC (config.cliSessions).</div>`, "N"); return; }
  let pre = {};
  try { pre = JSON.parse(sessionStorage.getItem("m-nueva") || "{}"); sessionStorage.removeItem("m-nueva"); } catch {}
  const dirs = [...new Set([pre.cwd, store.get("panel-cli:cwd"), ...S.sesiones.map((s) => s.cwd), ...(CFG.roots ?? [])].filter(Boolean))];
  const cwd = pre.cwd || store.get("panel-cli:cwd") || dirs[0] || "";
  const sug = perfil(pre.prompt ? sugerirPerfil(pre.prompt).id : "general");
  pintar(`<form class="form" id="f-nueva" autocomplete="off">
    <label class="field"><span>Qué quieres que haga</span><textarea name="prompt" required placeholder="Ej.: revisa por qué falla el job de alertas en dev…">${esc(pre.prompt ?? "")}</textarea></label>
    <label class="field"><span>Carpeta en el PC</span><input name="cwd" list="m-dirs" required value="${esc(cwd)}" class="mono"><datalist id="m-dirs">${dirs.map((d) => `<option value="${esc(d)}">`).join("")}</datalist></label>
    <div class="field"><span>Tipo de tarea</span><div class="perfiles">${PERFILES.map((p) => `<button type="button" data-perfil="${p.id}" class="${p.id === sug.id ? "on" : ""}">${esc(nombreCorto(p))}<small>${esc(p.model)} · ${esc(p.effort)}</small></button>`).join("")}</div>
      <small data-porque>${esc(sug.porque ?? "")}</small></div>
    <details class="adv"><summary>Ajustes avanzados</summary><div>
      <div class="duo"><label class="field"><span>Modelo</span><select name="model">${["sonnet", "opusplan", "opus", "haiku", "fable"].map((m) => `<option ${m === sug.model ? "selected" : ""}>${m}</option>`).join("")}</select></label>
        <label class="field"><span>Esfuerzo</span><select name="effort">${["low", "medium", "high", "xhigh"].map((m) => `<option ${m === sug.effort ? "selected" : ""}>${m}</option>`).join("")}</select></label></div>
      <label class="field"><span>Permisos</span><select name="modo"><option value="default">Pedir permisos (los apruebas desde el celular)</option><option value="acceptEdits">Aceptar ediciones solo</option><option value="plan">Solo planificar</option></select></label>
    </div></details>
    <button class="btn pri" type="submit" style="min-height:50px">${ICO.play} Lanzar</button>
  </form>`, "N");
}
function elegirPerfil(id) {
  const f = $("#f-nueva"), p = perfil(id);
  for (const b of f.querySelectorAll("[data-perfil]")) b.classList.toggle("on", b.dataset.perfil === p.id);
  f.model.value = p.model; f.effort.value = p.effort; $("[data-porque]", f).textContent = p.porque ?? "";
}
async function lanzar(form) {
  const f = new FormData(form), btn = $("[type=submit]", form);
  btn.disabled = true; toast("Lanzando en el PC…", 20000);
  const r = await post("/api/sesiones/nueva", { cwd: f.get("cwd"), prompt: f.get("prompt"), model: f.get("model"), effort: f.get("effort"), modo: f.get("modo") });
  btn.disabled = false;
  if (!r.ok) { toast(`No se pudo lanzar: ${razon(r)}`, 6000); return; }
  store.set("panel-cli:cwd", String(f.get("cwd")));
  toast("Sesión lanzada", 1800);
  ir(`s=${r.session_id}`, { reemplazar: true });
}

// ---------- Buscar ----------
function marcar(t, q) {
  const terms = String(q).trim().split(/\s+/).filter((x) => x.length > 1).map((x) => esc(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const e = esc(t);
  return terms.length ? e.replace(new RegExp(`(${terms.join("|")})`, "gi"), "<mark>$1</mark>") : e;
}
function vistaBuscar() {
  marco({ t: "Buscar", sub: "En todas las conversaciones", atras: true, buscar: false });
  const b = S.busq;
  const res = b.cargando ? `<div class="skel"></div><div class="skel"></div>` : !b.res ? `<div class="empty">Escribe al menos dos letras.</div>`
    : !b.res.length ? `<div class="empty">Sin resultados en ${b.dias} día${b.dias === "1" ? "" : "s"}.</div>`
      : `<div class="list" style="margin-top:12px">${b.res.map((r) => `<button class="row" data-ir="s=${esc(r.session_id)}"><span class="main">
        <b><span>${esc(r.title ?? r.session_id.slice(0, 8))}</span><time>${esc(ago(r.last_activity))}</time></b>
        <span class="sub">${esc((r.repos ?? [])[0] ?? "")}${(r.repos ?? []).length ? " · " : ""}${r.total} coincidencia${r.total === 1 ? "" : "s"}</span>
        ${(r.hits ?? []).slice(0, 2).map((h) => `<div class="hit">${h.role === "user" ? "<b>Tú:</b> " : ""}${marcar(h.snippet, b.q)}</div>`).join("")}</span></button>`).join("")}</div>`;
  if (!$("#view #f-buscar")) {
    S.firma = "";
    $("#view").innerHTML = `<form class="filter" id="f-buscar">${ICO.search}<input type="search" name="q" placeholder="Palabra o frase" value="${esc(b.q)}" enterkeyhint="search"></form>
      <div class="seg">${[["1", "Hoy"], ["7", "7 días"], ["30", "30 días"]].map(([v, l]) => `<button data-dias="${v}" class="${v === b.dias ? "on" : ""}">${l}</button>`).join("")}</div>
      <div id="b-res"></div>`;
    if (!b.q) setTimeout(() => $("#f-buscar input")?.focus(), 50);
  }
  for (const x of document.querySelectorAll("[data-dias]")) x.classList.toggle("on", x.dataset.dias === b.dias);
  const inp = $("#f-buscar input");
  if (inp && document.activeElement !== inp && inp.value !== b.q) inp.value = b.q;
  const firma = JSON.stringify(["B", b.q, b.dias, b.cargando, (b.res ?? []).map((r) => r.session_id)]);
  if (firma === S.firma) return;
  S.firma = firma; $("#b-res").innerHTML = res;
}
async function buscar(q, dias = S.busq.dias) {
  q = String(q ?? "").trim();
  if (q.length < 2) return;
  S.busq = { q, dias, res: null, cargando: true }; vistaBuscar();
  const r = await getJ(`/api/buscar?q=${encodeURIComponent(q)}&dias=${dias}`).catch(() => ({ results: [] }));
  const ocultas = new Set(S.todas.filter((s) => s.incognito).map((s) => s.session_id));
  S.busq = { q, dias, res: (r.results ?? []).filter((x) => !ocultas.has(x.session_id) && !/^\[inc[oó]gnito\]/i.test(String(x.title ?? ""))), cargando: false };
  if (ruta.v === "buscar") vistaBuscar();
}

// ---------- hojas inferiores ----------
function abrirHoja(html) {
  $("#sheet").innerHTML = `<div class="grip"></div>${html}`;
  $("#sheet").hidden = false; $("#sheet-bg").hidden = false;
}
function cerrarHoja() { $("#sheet").hidden = true; $("#sheet-bg").hidden = true; }

async function hojaMenu() {
  abrirHoja(`<h3>Más</h3><div class="status" id="vs-estado"><b>${ICO.monitor} VS Code</b><div class="note" style="margin:6px 0 0">Consultando el PC…</div></div>
    <button class="item" data-vs="mostrar">${ICO.monitor}<span>Traer VS Code al frente<small>Si quedó minimizado u oculto en el PC</small></span></button>
    <button class="item danger" data-vs="reiniciar">${ICO.restart}<span>Reiniciar VS Code<small>Cierra todos los Code.exe y lo abre de nuevo</small></span></button>
    <button class="item" data-recargar>${ICO.refresh}<span>Actualizar</span></button>
    <a class="item" href="/?completo=1">${ICO.desktop}<span>Versión completa<small>El panel de escritorio</small></span></a>`);
  const st = await getJ("/api/vscode").catch(() => null);
  const box = $("#vs-estado");
  if (!box) return;
  const trab = st?.sesiones?.trabajando ?? [];
  box.innerHTML = st ? `<b><i class="dot ${st.diagnostico === "ok" ? "esperando" : "necesita_input"}" style="${st.diagnostico === "ok" ? "background:var(--green)" : ""}"></i>${esc(st.texto ?? "VS Code")}</b>
    <div class="note" style="margin:6px 0 0">${st.procesos ?? 0} procesos · ${(st.ventanas ?? []).length} ventana(s) · ${st.sesiones?.vivas ?? 0} sesión(es) abiertas${trab.length ? ` · <b>${trab.length} trabajando</b>` : ""}</div>
    ${st.sugerencia ? `<div class="note" style="margin:6px 0 0">${esc(st.sugerencia)}</div>` : ""}`
    : `<b>${ICO.monitor} VS Code</b><div class="note" style="margin:6px 0 0">No se pudo consultar.</div>`;
  box.dataset.trab = JSON.stringify(trab.map((t) => t.title ?? t.id.slice(0, 8)));
}
async function accionVs(cual) {
  if (cual === "reiniciar") {
    let trab = []; try { trab = JSON.parse($("#vs-estado")?.dataset.trab ?? "[]"); } catch {}
    const aviso = trab.length ? `Se cortará el turno de:\n• ${trab.join("\n• ")}\n\nLas conversaciones se conservan. ¿Reiniciar VS Code?` : "¿Reiniciar VS Code en el PC? Las conversaciones se conservan.";
    if (!confirm(aviso)) return;
    cerrarHoja(); toast("Reiniciando VS Code…", 45000);
    const r = await post("/api/vscode/reiniciar", { confirmar: true, force: trab.length > 0 });
    toast(r.ok ? (r.texto ?? "VS Code reiniciado") : `No se pudo: ${r.texto ?? razon(r)}`, 6000);
  } else {
    cerrarHoja(); toast("Trayendo VS Code al frente…", 15000);
    const r = await post("/api/vscode/mostrar", {});
    toast(r.ok ? (r.texto ?? "Listo") : `No se pudo: ${r.texto ?? razon(r)}`, 5000);
  }
}
function hojaChat() {
  const s = sesionDe(ruta.id);
  if (!s) return;
  const archivos = (s.assets ?? []).filter((a) => a.exists).slice(0, 20);
  abrirHoja(`<h3>${esc(titulo(s))}</h3>
    <dl class="kv"><dt>Estado</dt><dd>${esc(LABEL[s.state] ?? s.state)}${s.motor === "panel" ? " · CLI del panel" : s.entrypoint === "claude-vscode" ? " · VS Code" : ""}</dd>
      ${repoDe(s) ? `<dt>Repo</dt><dd>${esc(repoDe(s))}${s.git_branch ? ` · <span class="mono">${esc(s.git_branch)}</span>` : ""}</dd>` : ""}
      ${s.model ? `<dt>Modelo</dt><dd>${esc(String(s.model).replace(/^claude-/, ""))}</dd>` : ""}
      ${s.context_pct != null ? `<dt>Contexto</dt><dd>${esc(s.context_pct)} % usado</dd>` : ""}
      <dt>Actividad</dt><dd>hace ${esc(ago(s.last_activity))}</dd>
      ${(s.prs ?? []).length ? `<dt>PR</dt><dd>${s.prs.map((p) => esc(p.title ?? p.id ?? p.url ?? "")).join(", ")}</dd>` : ""}</dl>
    ${archivos.length ? `<h3 style="margin-top:18px">Archivos (${archivos.length})</h3>${archivos.map((a) => {
      const nombre = a.name ?? String(a.path).split(/[\\/]/).pop();
      const sub = `${esc(a.op ?? "")} · ${esc(ago(a.mtime ?? a.at))}${a.servable ? "" : " · solo en el PC"}`;
      return a.servable ? `<a class="file" href="${esc(viewUrl(a.path))}" target="_blank" rel="noopener"><span class="ext">${esc(a.ext ?? "")}</span><span class="main">${esc(nombre)}<span>${sub}</span></span>${ICO.chev}</a>`
        : `<div class="file"><span class="ext">${esc(a.ext ?? "")}</span><span class="main">${esc(nombre)}<span>${sub}</span></span></div>`;
    }).join("")}` : `<p class="note">Esta sesión no generó archivos.</p>`}`);
}

// ---------- ciclo ----------
async function refrescar(forzar = false) {
  clearTimeout(S.timer);
  try {
    await cargarSesiones();
    insignia();
    if (["proyectos", "proyecto", "hilo"].includes(ruta.v) && (!S.flujos || forzar || ruta.v === "proyectos")) await cargarFlujos();
    switch (ruta.v) {
      case "chat": await vistaChat(ruta.id, forzar); break;
      case "chats": vistaChats(); break;
      case "proyectos": vistaProyectos(); break;
      case "proyecto": await vistaProyecto(ruta.slug, ruta.t); break;
      case "hilo": await vistaHilo(ruta.slug, ruta.f); break;
      case "nueva": vistaNueva(); break;
      case "buscar": vistaBuscar(); if (ruta.q && !S.busq.res && !S.busq.cargando && S.busq.q !== ruta.q) buscar(ruta.q); break;
      default: vistaInicio();
    }
  } catch { if (!$("#view").innerHTML.trim()) $("#view").innerHTML = `<div class="empty">No se pudo conectar con el PC.</div>`; }
  const s = ruta.v === "chat" ? sesionDe(ruta.id) : null;
  const ms = document.hidden ? 30000 : ruta.v === "chat" ? (s?.state === "trabajando" ? 2500 : 5000) : ["inicio", "chats"].includes(ruta.v) ? 5000 : ["proyectos", "proyecto"].includes(ruta.v) ? 20000 : 0;
  if (ms) S.timer = setTimeout(refrescar, ms);
}

// ---------- eventos ----------
document.addEventListener("click", (e) => {
  const t = (sel) => e.target.closest(sel);
  let x;
  if (t("#sheet-bg")) { cerrarHoja(); return; }
  if ((x = t("[data-keys]"))) { responder(x.dataset.sid, { keys: [x.dataset.keys] }); return; }
  if ((x = t("[data-opt]"))) { responder(x.dataset.sid, { options: [x.dataset.opt] }); return; }
  if ((x = t("[data-rapida]"))) {
    const sid = x.dataset.sid;
    x.disabled = true;
    enviarTexto(sid, x.dataset.rapida).then((ok) => { x.disabled = false; if (ok) { S.firma = ""; refrescar(true); } });
    return;
  }
  if ((x = t("[data-vs]"))) { accionVs(x.dataset.vs); return; }
  if (t("[data-recargar]")) { cerrarHoja(); location.reload(); return; }
  if ((x = t("#sheet a.item, #sheet a.file"))) { cerrarHoja(); return; }
  if ((x = t("[data-expand]"))) { x.classList.toggle("open"); return; }
  if ((x = t("[data-toggle-open]"))) { x.classList.toggle("open"); return; }
  if ((x = t("[data-tools]"))) { const k = x.dataset.tools; if (S.abiertas.has(k)) S.abiertas.delete(k); else S.abiertas.add(k); S.firma = ""; vistaChat(ruta.id); return; }
  if (t("[data-mas]")) { S.turnos[ruta.id] = (S.turnos[ruta.id] ?? 10) + 15; S.firma = ""; vistaChat(ruta.id); return; }
  if ((x = t("[data-ver]"))) { S.verTodas = x.dataset.ver === "1"; vistaChats(); return; }
  if (t("[data-buscar-todo]")) { S.busq = { q: "", dias: "7", res: null, cargando: false }; ir(`buscar&q=${encodeURIComponent(S.filtro.trim())}`); return; }
  if ((x = t("[data-dias]"))) { S.busq.dias = x.dataset.dias; if (S.busq.q) buscar(S.busq.q, x.dataset.dias); else vistaBuscar(); return; }
  if ((x = t("[data-ptab]"))) { ir(`p=${encodeURIComponent(ruta.slug)}&t=${x.dataset.ptab}`, { reemplazar: true }); return; }
  if ((x = t("[data-perfil]"))) { elegirPerfil(x.dataset.perfil); return; }
  if (t("[data-retomar]")) { const p = proyecto(ruta.slug); nuevaCon(prompts.retomar(p), cwdDe(p)); return; }
  if ((x = t("[data-seguir]"))) { const p = proyecto(ruta.slug), h = p.hilos.find((y) => y.file === x.dataset.seguir); nuevaCon(prompts.hilo(p, h), cwdDe(p)); return; }
  if ((x = t("[data-paso]"))) {
    const p = proyecto(ruta.slug), paso = plano(p.proximos[Number(x.dataset.paso)]);
    nuevaCon(prompts.nuevo(p, slugHilo(paso.split(/[.:(]/)[0]) || "paso", paso), cwdDe(p)); return;
  }
  if ((x = t("[data-jefe-modo]"))) { store.set("m-jefe-modo", x.dataset.jefeModo); pintarModoJefe(); $("#f-jefe")?.texto.focus(); return; }
  if (t("[data-jarvis-nuevo]")) {
    if (confirm("¿Empezar una conversación nueva con Jarvis? La anterior queda archivada.")) post("/api/jarvis/nuevo", {}).then((r) => toast(r.ok ? "Listo: el próximo mensaje empieza de cero" : `No se pudo: ${razonJefe(r)}`, 3500));
    return;
  }
  // Enlaces que deja Jarvis: [Abrir chat](/?chat=<id>) → esa conversación, sin recargar.
  if ((x = t('a[href^="/?chat="]'))) { e.preventDefault(); ir(`s=${new URLSearchParams(x.getAttribute("href").slice(1)).get("chat")}`); return; }
  if (t("[data-jefe-todas]")) { lanzarTodas(); return; }
  if (t("[data-jefe-una]")) { hojaJefe({ fuente: "modelo", decision: S.jefe.ops[0] }); return; }
  if ((x = t("[data-jefe-op]"))) { lanzarJefe(Number(x.dataset.jefeOp)); return; }
  if (t("[data-jefe-mano]")) { cerrarHoja(); nuevaCon(S.jefe.texto, S.jefe.ops[0]?.cwd); return; }
  if ((x = t("[data-ir]"))) { ir(x.dataset.ir); return; }
  if ((x = t("#tabs [data-tab]"))) {
    const tab = x.dataset.tab;
    if (TAB[ruta.v] === tab && ruta.v === tab) { window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    history.replaceState({}, "", tab === "inicio" ? location.pathname : `#${tab}`);
    ruta = leerRuta(); S.firma = ""; window.scrollTo(0, 0); refrescar(true);
  }
});
document.addEventListener("submit", (e) => {
  if (e.target.id === "composer") { enviarComposer(e); return; }
  e.preventDefault();
  if (e.target.id === "f-nueva") lanzar(e.target);
  if (e.target.id === "f-jefe") jefe(e.target);
  if (e.target.id === "f-buscar") { const q = e.target.q.value; buscar(q); e.target.q.blur(); history.replaceState(history.state, "", `#buscar&q=${encodeURIComponent(q.trim())}`); }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "filtro") { S.filtro = e.target.value; vistaChats(); }
  if (e.target.id === "text") { alto(); guardarBorrador(); }
  if (e.target.closest?.("#f-jefe")) { try { sessionStorage.setItem("m-jefe", e.target.value); } catch {} }
});
document.addEventListener("keydown", (e) => {
  if (e.target.closest?.("#f-jefe") && e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) { e.preventDefault(); e.target.form.requestSubmit(); }
});
$("#text").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(pointer: fine)").matches) { e.preventDefault(); enviarComposer(); } });
$("#back").addEventListener("click", atras);
$("#act-search").addEventListener("click", () => ir("buscar"));
$("#act-menu").addEventListener("click", () => (ruta.v === "chat" ? hojaChat() : hojaMenu()));
$("#fab").addEventListener("click", () => ir("nueva"));
document.addEventListener("visibilitychange", () => { if (!document.hidden && !["nueva", "buscar"].includes(ruta.v)) refrescar(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#sheet").hidden) cerrarHoja(); });

// Borrador por chat: se guarda al escribir (evento input) y se repone al entrar a otro chat.
let chatPrevio = "";
const cambioDeChat = () => { const k = ruta.v === "chat" ? ruta.id : ""; if (k !== chatPrevio) { chatPrevio = k; cargarBorrador(); } };
window.addEventListener("popstate", cambioDeChat);
window.addEventListener("hashchange", cambioDeChat);
refrescar(true).then(cambioDeChat);
