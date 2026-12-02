// Voz de Jarvis en el PC: le hablas, te contesta en voz alta y le respondes «sí», «no» o «la segunda» cuando pide
// permiso o pregunta. Usa el dictado y la voz del navegador (Chrome o Edge); necesita contexto seguro, que en el PC
// es http://127.0.0.1. En el celular por la red de la casa (http) el navegador no lo permite.
//
//   Pulsar para hablar: botón del micrófono o Alt+J. Escape corta la voz.
//   Manos libres: escucha siempre y atiende lo que empieza con «Jarvis…».
// El audio lo transcribe el servicio del navegador (Google en Chrome, Microsoft en Edge).
import { $, esc, toast, CLI_ON } from "./ui.js";
import { icon } from "./icons.js";
import { TOKEN } from "./perms.js";
import { PREFIJO_VOZ, despertar, paraHablar, interpretar, preguntaHablada, chatDeRespuesta } from "./voz.js";

const Reco = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
export const VOZ_OK = !!Reco && !!globalThis.speechSynthesis && !!globalThis.isSecureContext;

const pref = (k, def) => { try { const v = localStorage.getItem(`voz:${k}`); return v === null ? def : v === "1"; } catch { return def; } };
const guardarPref = (k, v) => { try { localStorage.setItem(`voz:${k}`, v ? "1" : "0"); } catch { /* sin almacenamiento */ } };
export const leerEnVoz = () => pref("leer", true);
export const manosLibres = () => pref("manos", false);
export const velocidad = () => { try { const n = Number(localStorage.getItem("voz:velocidad")); return n >= 0.5 && n <= 3 ? n : 1.1; } catch { return 1.1; } };
export const setVelocidad = (n) => { try { localStorage.setItem("voz:velocidad", String(n)); } catch { /* sin almacenamiento */ } };

const post = async (url, body = {}) => {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN }, body: JSON.stringify(body) });
    return await r.json().catch(() => ({ ok: false, reason: `http_${r.status}` }));
  } catch { return { ok: false, reason: "red" }; }
};

let deps = { load: async () => {}, openChat: async () => false };
// fase: quieto | escuchando | pensando | hablando | decidiendo
const st = { fase: "quieto", sid: null, es: null, porVoz: false, ultimo: "", pendiente: null, reco: null, orden: false, chat: null, texto: "" };

// ---------- burbuja de estado (abajo a la derecha) ----------
const FASE = { escuchando: ["mic", "Te escucho…"], pensando: ["sparkles", "Jarvis está pensando…"], hablando: ["volume", "Jarvis"], decidiendo: ["hand", "Jarvis espera tu respuesta"] };
function pintar(texto = st.texto) {
  st.texto = texto;
  let b = $("#voz");
  if (!b) {
    document.body.insertAdjacentHTML("beforeend", `<div id="voz" class="voz" role="status" aria-live="polite"></div>`);
    b = $("#voz");
    b.addEventListener("click", (e) => {
      const a = e.target.closest("[data-voz]")?.dataset.voz;
      if (a === "parar") parar();
      if (a === "ver" && st.sid) deps.openChat(st.sid);
      if (a === "chat" && st.chat) deps.openChat(st.chat);
      if (a === "cerrar") { b.hidden = true; }
      if (a === "hablar") escucharUna();
    });
  }
  $("#btn-voz")?.classList.toggle("on", manosLibres());
  $("#btn-voz")?.classList.toggle("vivo", st.fase === "escuchando");
  const [ic, titulo] = FASE[st.fase] ?? ["mic", manosLibres() ? "Manos libres: di «Jarvis…»" : "Jarvis"];
  b.className = `voz ${st.fase}`;
  b.innerHTML = `<div class="voz-h">${icon(ic)}<b>${esc(titulo)}</b><span class="spacer"></span>
      ${st.fase === "hablando" || st.fase === "escuchando" || st.fase === "decidiendo" ? `<button class="btn ghost icon" data-voz="parar" title="Parar (Escape)">${icon("pause")}</button>` : `<button class="btn ghost icon" data-voz="cerrar" title="Ocultar">${icon("x")}</button>`}</div>
    ${texto ? `<p>${esc(texto)}</p>` : ""}
    <div class="voz-acc">${st.chat ? `<button class="btn primary" data-voz="chat">${icon("external")}Abrir chat</button>` : ""}
      ${st.sid ? `<button class="btn ghost" data-voz="ver">Ver conversación</button>` : ""}
      ${st.fase === "quieto" ? `<button class="btn ghost" data-voz="hablar">${icon("mic")}Hablar</button>` : ""}</div>`;
  b.hidden = st.fase === "quieto" && !texto && !manosLibres();
}
const fase = (f, texto) => { st.fase = f; pintar(texto); };

// ---------- escuchar ----------
function escuchar({ continua }) {
  if (st.reco) return;
  const r = new Reco();
  r.lang = "es-CL"; r.interimResults = true; r.continuous = continua; r.maxAlternatives = 1;
  r.onresult = (e) => {
    let parcial = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript.trim();
      if (e.results[i].isFinal) oido(t, continua); else parcial += `${t} `;
    }
    if (parcial && (st.fase === "escuchando" || st.fase === "decidiendo" || (continua && st.orden))) pintar(`«${parcial.trim()}»`);
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      guardarPref("manos", false);
      toast("El navegador no dejó usar el micrófono: permítelo en el candado de la barra de direcciones", "alert");
    } else if (e.error === "network") toast("El dictado del navegador necesita internet", "alert");
  };
  r.onend = () => {
    st.reco = null;
    if (st.fase === "escuchando") fase("quieto", "");
    if (manosLibres() && st.fase !== "hablando") setTimeout(() => { if (!st.reco && manosLibres() && st.fase !== "hablando") escuchar({ continua: true }); }, 400);
  };
  st.reco = r;
  try { r.start(); } catch { st.reco = null; }
}
const callar = () => { try { st.reco?.abort(); } catch { /* ya parado */ } st.reco = null; };

/** Pulsar para hablar (botón o Alt+J). Si Jarvis está hablando, lo corta y escucha. */
export function escucharUna() {
  if (!VOZ_OK) { toast("Este navegador no tiene dictado por voz (usa Chrome o Edge en http://127.0.0.1)", "alert"); return; }
  speechSynthesis.cancel();
  callar();
  if (st.fase !== "decidiendo") fase("escuchando", "");
  else pintar("");
  escuchar({ continua: false });
}

function oido(t, continua) {
  if (!t) return;
  if (continua && st.fase !== "decidiendo") {
    // Manos libres: solo lo que empieza con «Jarvis» (o lo que sigue a un «Jarvis» suelto).
    const orden = st.orden ? t : despertar(t);
    st.orden = false;
    if (orden === null) return;
    if (orden.length < 2) { st.orden = true; fase("escuchando", "¿Sí?"); setTimeout(() => { if (st.orden) { st.orden = false; if (st.fase === "escuchando") fase("quieto", ""); } }, 8000); return; }
    t = orden;
  } else if (st.fase !== "decidiendo") t = despertar(t) || t;
  dicho(t);
}

async function dicho(t) {
  if (st.pendiente) {
    const r = interpretar(t, st.pendiente);
    if (!r) { hablar(st.pendiente.kind === "choice" ? "No te entendí. Di el número de la opción o respóndela en la pantalla." : "No te entendí. Di sí o no.", () => escucharSiDecide()); return; }
    const { decision, ...body } = r;
    const sid = st.sid;
    st.pendiente = null;
    const res = await post(`/api/sesiones/${sid}/responder`, body);
    if (!res.ok) { hablar("No pude responder; míralo en la pantalla."); return; }
    st.porVoz = true;
    fase("pensando", decision === "rechazar" ? "Rechazado." : decision === "aprobar" ? "Aprobado." : `Elegiste: ${decision}`);
    return;
  }
  callar();
  fase("pensando", `«${t}»`);
  st.chat = null;
  const r = await post("/api/jarvis", { texto: `${PREFIJO_VOZ}\n${t}` });
  if (!r.ok) { hablar(`No pude hablar con Jarvis: ${r.reason ?? "error"}.`); return; }
  st.porVoz = true; st.ultimo = "";
  seguir(r.session_id);
  if (r.nueva) deps.load();
}
const escucharSiDecide = () => { if (st.pendiente) { st.fase = "decidiendo"; pintar(); escuchar({ continua: false }); } };

// ---------- seguir a Jarvis por su canal en vivo ----------
function seguir(sid) {
  if (st.sid === sid && st.es) return;
  st.es?.close();
  st.sid = sid;
  const es = new EventSource(`/api/sesiones/${sid}/vivo`);
  st.es = es;
  es.onmessage = async (m) => {
    let e; try { e = JSON.parse(m.data); } catch { return; }
    if (e.tipo === "usuario") st.ultimo = "";
    else if (e.tipo === "texto" && e.texto) st.ultimo = e.texto;
    else if (e.tipo === "permiso" && st.porVoz) {
      let p = null;
      try { p = await (await fetch(`/api/sesiones/${sid}/pendiente`, { cache: "no-store" })).json(); } catch { /* sin detalle */ }
      if (!p || p.pending === false) return;
      st.pendiente = p;
      st.fase = "decidiendo";
      hablar(preguntaHablada(p), () => escucharSiDecide(), "decidiendo");
    } else if (e.tipo === "permiso_resuelto") {
      if (st.pendiente && st.fase === "decidiendo") { st.pendiente = null; speechSynthesis.cancel(); callar(); fase("pensando", "Respondido en la pantalla."); }
    } else if (e.tipo === "fin_turno" && st.porVoz) {
      st.porVoz = false; st.pendiente = null;
      st.chat = chatDeRespuesta(st.ultimo);
      const dicho = `${paraHablar(st.ultimo || (e.ok ? "Listo." : "Jarvis tuvo un problema; míralo en la conversación."))}${st.chat ? " Te dejé el botón para abrir el chat." : ""}`;
      if (leerEnVoz()) hablar(dicho); else fase("quieto", dicho);
    } else if ((e.tipo === "error" || e.tipo === "cerrada") && st.porVoz && e.codigo) {
      st.porVoz = false;
      hablar("Jarvis se cerró con un error; míralo en la conversación.");
    }
  };
  es.onerror = () => { es.close(); if (st.es === es) st.es = null; };
}

// ---------- hablar ----------
let voz = null;
function elegirVoz() {
  const vs = speechSynthesis.getVoices().filter((v) => /^es\b/i.test(v.lang));
  const puntos = (v) => (/natural|online|neural/i.test(v.name) ? 4 : 0) + (/es[-_]CL/i.test(v.lang) ? 3 : /es[-_](MX|US|419|AR|CO)/i.test(v.lang) ? 2 : 1);
  return vs.sort((a, b) => puntos(b) - puntos(a))[0] ?? null;
}
function hablar(texto, luego, faseDurante = "hablando") {
  callar();
  speechSynthesis.cancel();
  fase(faseDurante, texto);
  const u = new SpeechSynthesisUtterance(texto);
  voz ??= elegirVoz();
  if (voz) { u.voice = voz; u.lang = voz.lang; } else u.lang = "es-CL";
  u.rate = velocidad();
  let hecho = false;
  const fin = () => {
    if (hecho) return; hecho = true;
    if (st.fase === faseDurante && faseDurante === "hablando") st.fase = "quieto";
    pintar();
    if (luego) luego();
    else if (manosLibres()) escuchar({ continua: true });
  };
  u.onend = fin; u.onerror = fin;
  speechSynthesis.speak(u);
}

function parar() {
  speechSynthesis.cancel();
  callar();
  st.orden = false;
  if (st.fase === "decidiendo") { pintar("Respóndela en la pantalla."); return; }
  fase("quieto", "");
  if (manosLibres()) escuchar({ continua: true });
}

export function setManosLibres(on) {
  guardarPref("manos", on);
  if (on) { pintar(); escuchar({ continua: true }); toast("Manos libres: di «Jarvis…» y lo que quieras", "mic"); }
  else { callar(); fase("quieto", ""); toast("Manos libres apagado", "mic"); }
}
export const setLeerEnVoz = (on) => { guardarPref("leer", on); if (!on) speechSynthesis.cancel(); };

export function initVoz(d) {
  deps = { ...deps, ...d };
  if (!CLI_ON || !VOZ_OK) return;
  const b = $("#btn-voz");
  if (b) {
    b.hidden = false;
    b.addEventListener("click", escucharUna);
    b.addEventListener("contextmenu", (e) => { e.preventDefault(); setManosLibres(!manosLibres()); });
  }
  speechSynthesis.addEventListener?.("voiceschanged", () => { voz = elegirVoz(); });
  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "j" || e.key === "J")) { e.preventDefault(); escucharUna(); return; }
    if (e.key === "Escape" && (st.fase === "hablando" || st.fase === "escuchando")) { e.preventDefault(); parar(); }
  });
  if (manosLibres()) { pintar(); escuchar({ continua: true }); }
}
