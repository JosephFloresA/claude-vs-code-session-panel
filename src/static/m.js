// Versión para el celular (/m). Dos pantallas: la lista de sesiones (quién te espera primero) y una sesión
// (lo que pide, la conversación reciente y una caja para responder). Usa la misma API que el panel de escritorio.
import "./token.js";   // fetch con el token vigente (se renueva solo si el panel se reinició)
import { renderMarkdown } from "./markdown.js";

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

let tt = null;
function toast(msg, ms = 3200) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, ms);
}

const RAZON = {
  title_mismatch: "VS Code estaba mostrando otra pestaña", no_vscode: "VS Code no quedó al frente en el PC", not_open: "la sesión ya no está abierta",
  focus_lost: "otra ventana del PC tomó el foco", not_confirmed: "VS Code no registró el mensaje", no_dialog: "no vi la pregunta en VS Code",
  no_button: "no encontré esa opción", not_applied: "la pregunta sigue abierta", red: "sin conexión con el PC", keyboard_off: "el envío por teclado está apagado",
};
const razon = (r) => RAZON[r?.reason] ?? r?.error ?? r?.reason ?? "error";

const LABEL = { necesita_input: "Te necesita", esperando: "Tu turno", trabajando: "Trabajando", en_pausa: "En pausa", vacia: "Sin uso", cerrada: "Cerrada" };
const titulo = (s) => s.custom_title || s.title || s.auto_title || s.first_prompt?.slice(0, 60) || s.session_id.slice(0, 8);
const teEspera = (s) => s.state === "necesita_input" || (s.state === "esperando" && s.asks_question);
// Se puede escribir si VS Code la tiene abierta o si es una sesión del panel (CLI).
const puedeEscribir = (s) => s.motor === "panel" || (!!s.pid && s.entrypoint === "claude-vscode");

let sesiones = [];
let vista = { id: null };      // id = null: lista
let firma = "";
let timer = null;

// ---------- lista ----------
async function cargarLista() {
  const j = await getJ("/api/sesiones?hours=48");
  // Fuera: archivadas, incógnito, vacías y las llamadas sueltas sin interfaz (escribano: claude -p de otro proceso).
  sesiones = (j.sessions ?? []).filter((s) => !s.archived && !s.incognito && s.state !== "vacia" && !(s.entrypoint === "sdk-cli" && s.motor === "otro"));
}

function tarjeta(s) {
  const esp = teEspera(s);
  const snip = s.state === "necesita_input" ? s.needs_input_detail : plano(s.last_response) || plano(s.last_prompt);
  const repo = s.repos?.[0] ?? s.workspace ?? "";
  return `<button class="m-card ${esp ? "espera" : ""}" data-id="${esc(s.session_id)}">
    <div class="t"><i class="dot ${esc(s.state)}"></i><span>${esc(titulo(s))}</span>${s.unseen ? `<b class="unseen">nuevo</b>` : ""}</div>
    <div class="meta">${esc(LABEL[s.state] ?? s.state)}${repo ? ` · ${esc(repo)}` : ""} · ${esc(ago(s.last_activity))}</div>
    ${snip ? `<div class="snip">${esc(String(snip).slice(0, 220))}</div>` : ""}
  </button>`;
}

function pintarLista() {
  $("#title").textContent = "Sesiones";
  $("#back").hidden = true; $("#composer").hidden = true;
  const vivas = sesiones.filter((s) => s.state !== "cerrada");
  const grupos = [
    ["Te esperan", "espera", vivas.filter(teEspera)],
    ["Trabajando", "", vivas.filter((s) => s.state === "trabajando")],
    ["Tu turno", "", vivas.filter((s) => s.state === "esperando" && !s.asks_question)],
    ["En pausa", "", vivas.filter((s) => s.state === "en_pausa")],
    ["Cerradas hoy", "", sesiones.filter((s) => s.state === "cerrada" && Date.now() - Date.parse(s.last_activity ?? 0) < 12 * 3600e3).slice(0, 8)],
  ].filter(([, , xs]) => xs.length);
  const ord = (xs) => xs.sort((a, b) => (b.pinned - a.pinned) || Date.parse(b.last_activity ?? 0) - Date.parse(a.last_activity ?? 0));
  const html = grupos.length ? grupos.map(([t, cls, xs]) => `<div class="m-group ${cls}">${t}<span class="n">${xs.length}</span></div>${ord(xs).map(tarjeta).join("")}`).join("")
    : `<div class="m-empty">No hay sesiones abiertas.</div>`;
  const f = JSON.stringify(sesiones.map((s) => [s.session_id, s.state, s.last_activity, s.unseen, s.asks_question]));
  if (f === firma && $("#main").querySelector(".m-card, .m-empty")) return;
  firma = f;
  $("#main").innerHTML = html + `<div class="m-foot"><a href="/?completo=1">Versión completa</a></div>`;
}

// ---------- sesión ----------
async function pintarSesion(id, { forzar = false } = {}) {
  const s = sesiones.find((x) => x.session_id === id);
  const [det, pend] = await Promise.all([getJ(`/api/sesiones/${id}/detalle`).catch(() => ({})), getJ(`/api/sesiones/${id}/pendiente`).catch(() => ({}))]);
  if (vista.id !== id) return;
  const turnos = (det.turns ?? []).slice(-8);
  const f = JSON.stringify([s?.state, s?.last_activity, pend?.id ?? pend?.request_id ?? null, turnos.length, turnos.at(-1)?.reply?.length, turnos.at(-1)?.tool_count]);
  if (f === firma && !forzar) return;
  firma = f;
  $("#title").textContent = s ? titulo(s) : "Sesión";
  $("#back").hidden = false;
  const escribe = s ? puedeEscribir(s) : false;
  $("#composer").hidden = !escribe;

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

  const conv = turnos.map((t) => `<div class="m-turn">
      ${t.prompt ? `<div class="m-you">${esc(t.prompt)}</div>` : ""}
      ${t.tool_count ? `<div class="m-tools">· ${t.tool_count} herramienta${t.tool_count === 1 ? "" : "s"}${t.tools?.at(-1)?.label ? ` · última: ${esc(t.tools.at(-1).label)}` : ""}</div>` : ""}
      ${t.reply ? `<div class="m-reply">${renderMarkdown(t.reply, { headingOffset: 2 })}</div>` : ""}
      <div class="m-at">${esc(ago(t.end_at ?? t.at))}</div>
    </div>`).join("");
  const abajo = window.innerHeight + window.scrollY >= document.body.scrollHeight - 120;
  $("#main").innerHTML = `<div class="m-state"><i class="dot ${esc(s?.state ?? "")}"></i>${esc(LABEL[s?.state] ?? "")}${s?.repos?.[0] ? ` · ${esc(s.repos[0])}` : ""}${s?.git_branch ? ` · ${esc(s.git_branch)}` : ""}</div>
    ${ask}
    ${!escribe && s ? `<div class="m-note" style="margin-top:10px">${s.motor === "otro" ? "La maneja otro proceso (una terminal): respóndela ahí." : "No está abierta en VS Code: no se puede responder desde aquí."}</div>` : ""}
    ${conv || `<div class="m-empty">Sin conversación todavía.</div>`}
    <div class="m-pad"></div>`;
  if (abajo || forzar) window.scrollTo(0, document.body.scrollHeight);
  if (s?.unseen) post(`/api/sesiones/${id}/meta`, { seen: true });
}

async function responder(body, btn) {
  const id = vista.id;
  document.querySelectorAll(".m-ask .m-btn").forEach((b) => { b.disabled = true; });
  toast(body.keys?.[0] === "2" ? "Rechazando…" : body.options ? "Eligiendo…" : "Aprobando…", 15000);
  const r = await post(`/api/sesiones/${id}/responder`, body);
  toast(r.ok ? "Listo" : `No se pudo: ${razon(r)}. Respóndela en el PC.`, r.ok ? 2000 : 6000);
  if (!r.ok) document.querySelectorAll(".m-ask .m-btn").forEach((b) => { b.disabled = false; });
  await refrescar(true);
}

async function enviar(e) {
  e.preventDefault();
  const ta = $("#text"), text = ta.value.trim();
  if (!text || !vista.id) return;
  const btn = $("#send"); btn.disabled = true;
  toast("Enviando…", 20000);
  const r = await post(`/api/sesiones/${vista.id}/enviar`, { text });
  btn.disabled = false;
  if (r.ok) { ta.value = ""; autoAlto(); toast("Enviado", 1800); await refrescar(true); }
  else toast(`No se envió: ${razon(r)}. Tu texto sigue en la caja.`, 7000);
}

function autoAlto() { const ta = $("#text"); ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight, window.innerHeight * 0.4)}px`; }

// ---------- navegación ----------
function ir(id) {
  vista = { id }; firma = "";
  if (id) history.pushState({ id }, "", `#s=${id}`); else history.pushState({}, "", location.pathname);
  window.scrollTo(0, 0);
  refrescar(true);
}
window.addEventListener("popstate", () => { vista = { id: (location.hash.match(/^#s=([0-9a-f-]{36})$/) ?? [])[1] ?? null }; firma = ""; refrescar(true); });

async function refrescar(forzar = false) {
  clearTimeout(timer);
  try {
    await cargarLista();
    if (vista.id) await pintarSesion(vista.id, { forzar }); else pintarLista();
  } catch { if (forzar) toast("Sin conexión con el PC"); }
  const s = vista.id ? sesiones.find((x) => x.session_id === vista.id) : null;
  timer = setTimeout(refrescar, document.hidden ? 30000 : s?.state === "trabajando" ? 3000 : 6000);
}

$("#main").addEventListener("click", (e) => {
  const card = e.target.closest("[data-id]");
  if (card) { ir(card.dataset.id); return; }
  const k = e.target.closest("[data-keys]");
  if (k) { responder({ keys: [k.dataset.keys] }, k); return; }
  const o = e.target.closest("[data-opt]");
  if (o) responder({ options: [o.dataset.opt] }, o);
});
$("#back").addEventListener("click", () => { if (history.state?.id) history.back(); else ir(null); });
$("#refresh").addEventListener("click", () => { firma = ""; refrescar(true); });
$("#composer").addEventListener("submit", enviar);
$("#text").addEventListener("input", autoAlto);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refrescar(); });

vista = { id: (location.hash.match(/^#s=([0-9a-f-]{36})$/) ?? [])[1] ?? null };
refrescar(true);
