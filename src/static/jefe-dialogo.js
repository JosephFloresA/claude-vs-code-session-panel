// «Jefe» en el panel de escritorio: escribes qué quieres, el servidor elige proyecto e hilo (/api/jefe) y se lanza
// una sesión del panel que se abre sola. Si duda, muestra las opciones en el mismo diálogo.
// Modo Jarvis: el mensaje va a una sesión del panel que sigue viva y maneja el panel (/api/jarvis).
import { $, esc, toast, CLI_ON } from "./ui.js";
import { icon } from "./icons.js";
import { TOKEN } from "./perms.js";
import { nuevaConTexto } from "./panel-cli.js";
import { describir, lanzarOpcion, lanzarTareas, motorDe, razonJefe } from "./jefe.js";
import { VOZ_OK, escucharUna, leerEnVoz, manosLibres, setLeerEnVoz, setManosLibres, velocidad, setVelocidad } from "./voz-pc.js";

const post = async (url, body = {}) => {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN }, body: JSON.stringify(body) });
    return await r.json().catch(() => ({ ok: false, reason: `http_${r.status}` }));
  } catch { return { ok: false, reason: "red" }; }
};

let deps = { load: async () => {}, openChat: async () => false };
let ultimo = null;   // { texto, ops[] }
const MODOS = {
  derivar: { ph: "Escribe lo que quieres hacer. El panel busca el proyecto, el hilo o el chat abierto, lanza y te lleva. (Ctrl+Enter)",
    ayuda: "Corre con el CLI de Claude (sesión del panel). Si no está seguro del destino, te muestra las opciones." },
  jarvis: { ph: "Pregúntale a Jarvis o pídele algo del panel: «¿qué me espera?», «aprueba el permiso de alertas», «archiva los chats de ayer»… (Ctrl+Enter)",
    ayuda: "Jarvis es una sesión del panel (Sonnet) que sigue viva y usa la CLI del panel. Confirma antes de actuar." },
};
const modo = () => { try { return localStorage.getItem("jefe:modo") === "jarvis" ? "jarvis" : "derivar"; } catch { return "derivar"; } };
function pintarModo() {
  const m = modo(), f = $("#jefe-form");
  for (const b of document.querySelectorAll("#dlg-jefe [data-modo]")) b.classList.toggle("on", b.dataset.modo === m);
  f.texto.placeholder = MODOS[m].ph;
  $("#jefe-ayuda").textContent = MODOS[m].ayuda;
  $("#jarvis-nuevo").hidden = m !== "jarvis";
  const v = $("#jarvis-voz");
  v.hidden = m !== "jarvis" || !VOZ_OK;
  v.querySelector("[name=leer]").checked = leerEnVoz();
  v.querySelector("[name=manos]").checked = manosLibres();
  v.querySelector("[name=vel]").value = velocidad();
  v.querySelector("[name=velv]").textContent = `${velocidad().toFixed(1)}×`;
  $("#jefe-ops").hidden = true;
}

function dialogo() {
  let d = $("#dlg-jefe");
  if (!d) {
    document.body.insertAdjacentHTML("beforeend", `<dialog id="dlg-jefe" class="nueva jefe">
      <div class="dh"><h2>${icon("sparkles")}Jefe</h2><nav class="seg"><button type="button" data-modo="derivar">Derivar</button><button type="button" data-modo="jarvis">Jarvis</button></nav>
        <span class="spacer"></span><button class="btn ghost icon" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
      <form class="nueva-form" id="jefe-form" autocomplete="off">
        <textarea class="input" name="texto" rows="4" required></textarea>
        <div id="jefe-ops" hidden></div>
        <p class="muted small" id="jefe-ayuda"></p>
        <div class="jarvis-voz" id="jarvis-voz" hidden>
          <button class="btn" type="button" data-hablar title="Alt+J, desde cualquier parte del panel">${icon("mic")}Hablarle</button>
          <label><input type="checkbox" name="leer"> Leer sus respuestas en voz alta</label>
          <label title="Escucha siempre y atiende lo que empieza con «Jarvis…»"><input type="checkbox" name="manos"> Manos libres («Jarvis, …»)</label>
          <label title="Qué tan rápido habla Jarvis">Velocidad <input type="range" name="vel" min="0.8" max="2" step="0.1"> <output name="velv"></output></label>
        </div>
        <div class="nueva-acc"><button class="btn ghost" type="button" id="jarvis-nuevo" hidden title="Archiva la conversación actual con Jarvis; el próximo mensaje empieza de cero">Conversación nueva</button><span class="spacer"></span><button class="btn" type="button" data-dclose>Cancelar</button><button class="btn primary" type="submit">${icon("send")}Ir</button></div>
      </form></dialog>`);
    d = $("#dlg-jefe");
    d.querySelectorAll("[data-dclose]").forEach((b) => b.addEventListener("click", () => d.close()));
    const form = $("#jefe-form");
    form.texto.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
    form.texto.addEventListener("input", () => { $("#jefe-ops").hidden = true; });
    form.addEventListener("submit", (e) => { e.preventDefault(); if (modo() === "jarvis") hablarJarvis(form); else preguntar(form); });
    d.querySelectorAll("[data-modo]").forEach((b) => b.addEventListener("click", () => {
      try { localStorage.setItem("jefe:modo", b.dataset.modo); } catch { /* sin almacenamiento */ }
      pintarModo(); form.texto.focus();
    }));
    const v = $("#jarvis-voz");
    v.querySelector("[data-hablar]").addEventListener("click", () => { d.close(); escucharUna(); });
    v.querySelector("[name=leer]").addEventListener("change", (e) => setLeerEnVoz(e.target.checked));
    v.querySelector("[name=manos]").addEventListener("change", (e) => setManosLibres(e.target.checked));
    v.querySelector("[name=vel]").addEventListener("input", (e) => { setVelocidad(Number(e.target.value)); v.querySelector("[name=velv]").textContent = `${Number(e.target.value).toFixed(1)}×`; });
    $("#jarvis-nuevo").addEventListener("click", async () => {
      if (!confirm("¿Empezar una conversación nueva con Jarvis? La anterior queda archivada.")) return;
      const r = await post("/api/jarvis/nuevo");
      toast(r.ok ? "Listo: el próximo mensaje empieza de cero" : `No se pudo: ${razonJefe(r)}`, r.ok ? "check" : "alert");
    });
    $("#jefe-ops").addEventListener("click", (e) => {
      if (e.target.closest("[data-todas]")) { lanzarTodas(); return; }
      if (e.target.closest("[data-una]")) { opciones({ fuente: "modelo", decision: ultimo.ops[0] }); return; }
      const b = e.target.closest("[data-op]");
      if (b) { lanzar(Number(b.dataset.op)); return; }
      if (e.target.closest("[data-mano]")) { d.close(); nuevaConTexto({ prompt: ultimo.texto, cwd: ultimo.ops[0]?.cwd ?? "" }); }
    });
  }
  return d;
}

async function hablarJarvis(form) {
  const texto = form.texto.value.trim(), btn = form.querySelector("[type=submit]");
  if (texto.length < 2) return;
  btn.disabled = true;
  const r = await post("/api/jarvis", { texto });
  btn.disabled = false;
  if (!r.ok) { toast(`No se pudo: ${razonJefe(r)}`, "alert"); return; }
  form.texto.value = "";
  dialogo().close();
  toast(r.nueva ? "Jarvis empezó una conversación" : "Enviado a Jarvis", "check");
  await deps.load();
  for (let k = 0; k < 10 && !(await deps.openChat(r.session_id)); k++) await new Promise((y) => setTimeout(y, 800));
}

async function preguntar(form) {
  const texto = form.texto.value.trim(), btn = form.querySelector("[type=submit]");
  if (texto.length < 3) return;
  btn.disabled = true; btn.innerHTML = `${icon("search")}Buscando el proyecto…`;
  const r = await post("/api/jefe", { texto });
  btn.disabled = false; btn.innerHTML = `${icon("send")}Ir`;
  if (!r.ok) { toast(`No se pudo: ${razonJefe(r)}`, "alert"); return; }
  ultimo = { texto, ops: [r.decision, ...r.alternativas], tareas: r.tareas ?? [] };
  if (!ultimo.ops.some((o) => o.accion === "suelto")) ultimo.ops.push({ accion: "suelto", motivo: "", cwd: r.decision.cwd, info: null });
  if (r.auto) { await lanzar(0); return; }
  if (ultimo.tareas.length) { tareas(); return; }
  opciones(r);
}

function tareas() {
  const box = $("#jefe-ops");
  box.innerHTML = `<p class="small"><b>${ultimo.tareas.length} tareas.</b> Cada una va a su lugar:</p>
    <div class="jefe-lista">${ultimo.tareas.map((t) => { const d = describir(t.decision);
      return `<div class="jefe-op jefe-tarea"><b>${esc(d.titulo)}</b><span class="muted small">${esc(d.detalle)} · «${esc(t.texto.slice(0, 160))}»</span></div>`; }).join("")}
      <div class="nueva-acc"><button type="button" class="btn ghost" data-una>Tratarlo como una sola</button><span class="spacer"></span>
        <button type="button" class="btn primary" data-todas>${icon("send")}Lanzar las ${ultimo.tareas.length}</button></div></div>`;
  box.hidden = false;
}

async function lanzarTodas() {
  toast(`Lanzando ${ultimo.tareas.length} tareas…`, "terminal");
  const res = await lanzarTareas(post, ultimo.tareas);
  const ok = res.filter((x) => x.r.ok), mal = res.filter((x) => !x.r.ok);
  toast(mal.length ? `${ok.length} lanzadas · ${mal.length} fallaron: ${mal.map((x) => razonJefe(x.r)).join(", ")}` : `${ok.length} tareas lanzadas`, mal.length ? "alert" : "check");
  if (!ok.length) return;
  dialogo().close();
  $("#jefe-form").texto.value = ""; $("#jefe-ops").hidden = true;
  await deps.load();
  for (let k = 0; k < 10 && !(await deps.openChat(ok[0].r.session_id)); k++) await new Promise((y) => setTimeout(y, 800));
}

function opciones(r) {
  const texto = ultimo.texto;
  const box = $("#jefe-ops");
  box.innerHTML = `<p class="small"><b>¿A dónde lo llevo?</b> ${r.fuente === "modelo" ? `No estoy seguro (confianza ${Math.round((r.decision.confianza ?? 0) * 100)} %).` : "El modelo no respondió; estas opciones salen de las palabras del mensaje."}</p>
    <div class="jefe-lista">${ultimo.ops.map((o, i) => { const d = describir(o), m = motorDe(texto, o);
      return `<button type="button" class="btn jefe-op" data-op="${i}"><b>${esc(d.titulo)}</b><span class="muted small">${esc(d.detalle)}${o.motivo ? ` · ${esc(o.motivo)}` : ""} · ${esc(m.model)} ${esc(m.effort)}</span></button>`; }).join("")}
      <button type="button" class="btn ghost jefe-op" data-mano><b>Armarla a mano</b><span class="muted small">Abre «Nueva CLI» con tu mensaje</span></button></div>`;
  box.hidden = false;
}

async function lanzar(i) {
  const o = ultimo?.ops?.[i];
  if (!o) return;
  const d = dialogo();
  toast(o.accion === "enviar_chat" ? `Escribiendo en ${describir(o).titulo}…` : `→ ${describir(o).titulo} · lanzando…`, "terminal");
  const r = await lanzarOpcion(post, ultimo.texto, o);
  if (!r.ok) { toast(`No se pudo lanzar: ${razonJefe(r)}`, "alert"); return; }
  d.close();
  $("#jefe-form").texto.value = ""; $("#jefe-ops").hidden = true;
  toast(r.enviado ? `Enviado a ${describir(r.opcion ?? o).titulo}` : `→ ${describir(r.opcion ?? o).titulo}`, "check");
  await deps.load();
  for (let k = 0; k < 10 && !(await deps.openChat(r.session_id)); k++) await new Promise((ok) => setTimeout(ok, 800));
}

export function abrirJefe() {
  const d = dialogo();
  pintarModo();
  d.showModal();
  $("#jefe-form").texto.focus();
}

export function initJefe(d) {
  deps = { ...deps, ...d };
  if (!CLI_ON) return;
  const b = $("#btn-jefe");
  if (b) { b.hidden = false; b.addEventListener("click", abrirJefe); }
  // Enlaces que deja Jarvis: [Abrir chat](/?chat=<id>) → abre esa conversación sin recargar.
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="/?chat="]');
    if (!a) return;
    const id = new URLSearchParams(a.getAttribute("href").slice(1)).get("chat");
    if (!/^[0-9a-f-]{36}$/i.test(id ?? "")) return;
    e.preventDefault(); deps.openChat(id);
  });
}
