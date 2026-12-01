// Sesiones del panel (claude -p sin VS Code): acciones, permisos, modelo/modo, «Nueva» y aviso en vivo.
// El servidor decide el motor de cada sesión (motor.mjs); aquí solo se llama a sus rutas.
import { $, esc, toast, CLI_ON, esPanel } from "./ui.js";
import { icon } from "./icons.js";
import { TOKEN } from "./perms.js";
import { openVs } from "./abrir.js";
import { CFG } from "./config.js";
import { PERFILES, perfil, sugerirPerfil } from "./perfiles.js";

const post = async (url, body = {}) => {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN }, body: JSON.stringify(body) });
    return await r.json().catch(() => ({ ok: false, reason: `http_${r.status}` }));
  } catch { return { ok: false, reason: "red" }; }
};
const RAZON = {
  no_text: "escribe algo", cwd: "la carpeta no existe", prompt: "falta el primer mensaje", no_pendiente: "ese permiso ya se resolvió",
  respuestas: "responde todas las preguntas", dormida: "el proceso está dormido", sigue_abierta: "sigue abierta en otro proceso (¿una terminal?)",
  "cerrar_pestana:title_mismatch": "VS Code mostró otra pestaña al cerrarla", "cerrar_pestana:not_open": "la pestaña ya no estaba abierta",
  no_es_del_panel: "esa sesión no corre con el CLI", cli_desactivado: "las sesiones con CLI están desactivadas",
};
const razon = (res) => RAZON[res.reason] ?? res.error ?? res.reason ?? "error";

let deps = { load: async () => {}, openChat: async () => false, rows: () => [] };

/** Enviar un mensaje a una sesión del panel (sin VS Code). */
export async function enviarPanel(r, text) {
  const res = await post(`/api/sesiones/${r.session_id}/enviar`, { text });
  if (res.ok) { toast(r.panel?.vivo ? "Enviado" : "Enviado: retomando la sesión…", "check"); setTimeout(deps.load, 600); return true; }
  toast(`No se pudo enviar: ${razon(res)}`, "alert");
  return false;
}

/** Botones de siempre (Aprobar/Rechazar/elegir opción) sobre una sesión del panel. */
export async function responderPanel(r, body) {
  const res = await post(`/api/sesiones/${r.session_id}/responder`, body);
  toast(res.ok ? "Respondido" : `No se pudo: ${razon(res)}`, res.ok ? "check" : "alert");
  setTimeout(deps.load, 500);
}

/** Acciones de la cabecera: al-panel, a-vscode, interrumpir. Devuelve true si la atendió. */
export async function accionPanel(name, r) {
  if (name === "al-panel") {
    const enVs = !!r.pid && r.entrypoint === "claude-vscode";
    if (enVs && !confirm(`Se cerrará la pestaña de «${r.title}» en VS Code y la seguirá el CLI de Claude (claude -p), desde aquí.\n\nLa conversación completa se conserva. ¿Seguir?`)) return true;
    toast(enVs ? "Cerrando la pestaña en VS Code…" : "Pasando a CLI…", "sparkles");
    const res = await post(`/api/sesiones/${r.session_id}/al-panel`);
    toast(res.ok ? "Ahora corre con el CLI de Claude: escribe abajo para seguir" : `No se pudo pasar a CLI: ${razon(res)}`, res.ok ? "check" : "alert");
    await deps.load();
    return true;
  }
  if (name === "a-vscode") {
    if (r.state === "trabajando" && !confirm("Está trabajando: abrirla en VS Code corta el turno en curso. ¿Seguir?")) return true;
    const res = await post(`/api/sesiones/${r.session_id}/a-vscode`);
    if (!res.ok) { toast(`No se pudo: ${razon(res)}`, "alert"); return true; }
    openVs(res.open_url ?? r.open_url);
    toast("Pasando a VS Code con toda la conversación", "external");
    setTimeout(deps.load, 1500);
    return true;
  }
  if (name === "interrumpir") {
    const res = await post(`/api/sesiones/${r.session_id}/interrumpir`);
    toast(res.ok ? "Interrumpido" : `No se pudo: ${razon(res)}`, res.ok ? "pause" : "alert");
    setTimeout(deps.load, 800);
    return true;
  }
  return false;
}

// ---------- aviso en vivo: el proceso avisa y el panel recarga al instante ----------
let es = null, esFor = null, pend = null;
export function seguirEnVivo(r) {
  const want = CLI_ON && esPanel(r) ? r.session_id : null;
  if (want === esFor) return;
  es?.close(); es = null; esFor = want;
  if (!want) return;
  es = new EventSource(`/api/sesiones/${want}/vivo`);
  es.onmessage = () => { clearTimeout(pend); pend = setTimeout(deps.load, 250); };
  es.onerror = () => { es?.close(); es = null; esFor = null; };   // se reabre en el próximo render
}

// ---------- «Nueva» ----------
function dialogoNueva() {
  let d = $("#dlg-nueva");
  if (!d) {
    document.body.insertAdjacentHTML("beforeend", `<dialog id="dlg-nueva" class="nueva">
      <div class="dh"><h2>${icon("terminal")}Nueva sesión con el CLI de Claude</h2><span class="spacer"></span><button class="btn ghost icon" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
      <form class="nueva-form" id="nueva-form" autocomplete="off">
        <label>Carpeta <input class="input" name="cwd" list="nueva-dirs" required placeholder="Ruta del repo o carpeta de trabajo"></label>
        <datalist id="nueva-dirs"></datalist>
        <label>Primer mensaje <textarea class="input" name="prompt" rows="5" required placeholder="Proyecto X, hilo Y (nuevo). …  — si nombras proyecto e hilo, el escribano la sigue igual que en VS Code"></textarea></label>
        <label>Tipo de tarea <select class="input" name="perfil">${PERFILES.map((p) => `<option value="${p.id}">${esc(p.nombre)}</option>`).join("")}</select></label>
        <p class="muted small" data-perfil-info></p>
        <div class="nueva-row tres">
          <label>Modelo <select class="input" name="model"><option value="sonnet">sonnet</option><option value="opusplan">opusplan (Opus planifica, Sonnet ejecuta)</option><option value="opus">opus</option><option value="haiku">haiku</option><option value="fable">fable</option></select></label>
          <label>Esfuerzo <select class="input" name="effort"><option>low</option><option>medium</option><option>high</option><option>xhigh</option></select></label>
          <label>Modo <select class="input" name="modo"><option value="default">Pedir permisos</option><option value="acceptEdits">Aceptar ediciones</option><option value="plan">Plan</option></select></label>
        </div>
        <details class="nueva-verif"><summary>Tarea verificable: escalar solo si falla (opcional)</summary>
          <label>Comando de verificación <input class="input mono" name="vcmd" placeholder="p. ej. npm test · python -m pytest -q · databricks bundle validate -t dev"></label>
          <div class="nueva-row"><label>Intentos máximos <select class="input" name="vmax"><option>2</option><option>3</option><option selected>4</option><option>6</option></select></label><span></span></div>
          <p class="muted small">Al terminar cada turno, el panel corre el comando en la carpeta de la sesión. Si falla, le pasa la salida a Claude y sube un peldaño: primero el esfuerzo (sin perder la caché) y al final el modelo (Sonnet → Opus, con caché nueva). Corre en la consola del sistema, como si lo escribieras tú.</p>
        </details>
        <p class="muted small">Corre con el CLI de Claude (claude -p) en segundo plano, no en VS Code: la ves y la respondes aquí. Se puede pasar a VS Code cuando quieras.</p>
        <div class="nueva-acc"><span class="spacer"></span><button class="btn" type="button" data-dclose>Cancelar</button><button class="btn primary" type="submit">${icon("send")}Lanzar</button></div>
      </form></dialog>`);
    d = $("#dlg-nueva");
    d.querySelectorAll("[data-dclose]").forEach((b) => b.addEventListener("click", () => d.close()));
    const form = $("#nueva-form");
    form.perfil.addEventListener("change", () => { form.dataset.manual = "1"; aplicarPerfil(form, form.perfil.value, "elegido por ti"); });
    form.model.addEventListener("change", () => { form.dataset.manual = "1"; });
    form.effort.addEventListener("change", () => { form.dataset.manual = "1"; });
    form.prompt.addEventListener("input", () => sugerir(form));
    $("#nueva-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const btn = e.target.querySelector("[type=submit]");
      btn.disabled = true;
      const vcmd = String(f.get("vcmd") ?? "").trim();
      const res = await post("/api/sesiones/nueva", { cwd: f.get("cwd"), prompt: f.get("prompt"), model: f.get("model"), modo: f.get("modo"), effort: f.get("effort"),
        verificacion: vcmd ? { cmd: vcmd, max_intentos: Number(f.get("vmax")) } : undefined });
      btn.disabled = false;
      if (!res.ok) { toast(`No se pudo lanzar: ${razon(res)}`, "alert"); return; }
      e.target.prompt.value = ""; e.target.vcmd.value = ""; delete e.target.dataset.manual;
      try { localStorage.setItem("panel-cli:cwd", String(f.get("cwd"))); } catch { /* sin almacenamiento */ }
      d.close();
      toast(vcmd ? "Sesión CLI lanzada · se verificará al terminar cada turno" : "Sesión CLI lanzada", "terminal");
      await deps.load();
      for (let i = 0; i < 10 && !(await deps.openChat(res.session_id)); i++) await new Promise((ok) => setTimeout(ok, 800));
    });
  }
  // Carpetas conocidas: las de las sesiones recientes y las raíces configuradas.
  const dirs = [...new Set([...deps.rows().map((r) => r.cwd).filter(Boolean), ...(CFG.roots ?? [])])].sort();
  $("#nueva-dirs").innerHTML = dirs.map((x) => `<option value="${esc(x)}">`).join("");
  const cwdIn = d.querySelector("[name=cwd]");
  if (!d.querySelector("[name=prompt]").value) { delete $("#nueva-form").dataset.manual; aplicarPerfil($("#nueva-form"), "general", ""); }
  if (!cwdIn.value) { try { cwdIn.value = localStorage.getItem("panel-cli:cwd") ?? ""; } catch { /* sin almacenamiento */ } }
  d.showModal();
  cwdIn.focus();
}

/** Pone modelo y esfuerzo del perfil y explica por qué. */
function aplicarPerfil(form, id, motivo) {
  const p = perfil(id);
  form.perfil.value = p.id; form.model.value = p.model; form.effort.value = p.effort;
  const info = form.querySelector("[data-perfil-info]");
  if (info) info.textContent = `${motivo ? `Sugerido (${motivo}). ` : ""}${p.porque}`;
}
/** Sugiere el perfil según el mensaje, salvo que la persona ya haya elegido a mano. */
function sugerir(form) {
  if (form.dataset.manual) return;
  const s = sugerirPerfil(form.prompt.value);
  aplicarPerfil(form, s.id, s.motivo);
}

/** Abre «Nueva» con el mensaje y la carpeta ya puestos (desde Proyectos). */
export function nuevaConTexto({ prompt = "", cwd = "", perfil: perfilId = null } = {}) {
  dialogoNueva();
  const f = $("#nueva-form");
  if (prompt) { f.prompt.value = prompt; delete f.dataset.manual; sugerir(f); }
  // Perfil por defecto del proyecto: manda sobre la sugerencia por palabras (la persona puede cambiarlo).
  if (perfilId) { f.dataset.manual = "1"; aplicarPerfil(f, perfilId, "perfil del proyecto"); }
  // Chats de Proyectos: por defecto, la carpeta que contiene la de proyectos (donde VS Code abre esos chats).
  const base = cwd || String(CFG.flujos_dir ?? "").replace(/[\\/][^\\/]+[\\/]?$/, "");
  if (base) f.cwd.value = base;
  (f.cwd.value ? f.prompt : f.cwd).focus();
}

export function initPanelCli(d) {
  deps = { ...deps, ...d };
  if (!CLI_ON) return;
  const b = $("#btn-nueva");
  if (b) { b.hidden = false; b.addEventListener("click", dialogoNueva); }
  document.addEventListener("click", async (e) => {
    const pp = e.target.closest("[data-panelperm]");
    if (pp) {
      const r = d.current();
      if (!r) return;
      const box = pp.closest(".permreq");
      const motivo = box?.querySelector("[data-motivo]")?.value.trim();
      pp.disabled = true;
      const res = await post(`/api/sesiones/${r.session_id}/permiso`, { request_id: pp.dataset.req, decision: pp.dataset.panelperm,
        recordar: pp.dataset.recordar === "1", mensaje: motivo || undefined });
      toast(res.ok ? (pp.dataset.panelperm === "allow" ? (pp.dataset.recordar ? "Aprobado; no volverá a preguntar en esta sesión" : "Aprobado") : "Rechazado") : `No se pudo: ${razon(res)}`, res.ok ? "check" : "alert");
      setTimeout(deps.load, 400);
    }
  });
  document.addEventListener("submit", async (e) => {
    const f = e.target.closest("[data-panelanswer]");
    if (!f) return;
    e.preventDefault();
    const r = d.current();
    if (!r) return;
    const respuestas = {};
    f.querySelectorAll("fieldset").forEach((fs, i) => {
      const marcadas = [...fs.querySelectorAll(`input[name="q${i}"]:checked`)].map((x) => x.value);
      const otro = fs.querySelector(`[data-otro="${i}"]`)?.value.trim();
      if (otro) marcadas.push(otro);
      if (marcadas.length) respuestas[i] = marcadas.length > 1 ? marcadas : marcadas[0];
    });
    if (Object.keys(respuestas).length < f.querySelectorAll("fieldset").length) { toast("Responde todas las preguntas", "alert"); return; }
    const res = await post(`/api/sesiones/${r.session_id}/permiso`, { request_id: f.dataset.req, decision: "allow", respuestas });
    toast(res.ok ? "Respondido" : `No se pudo: ${razon(res)}`, res.ok ? "check" : "alert");
    setTimeout(deps.load, 400);
  });
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-tarea]");
    if (!b) return;
    const r = d.current();
    if (!r) return;
    const res = await post(`/api/sesiones/${r.session_id}/tarea`, { accion: b.dataset.tarea });
    toast(res.ok ? (b.dataset.tarea === "reanudar" ? "Se verificará al terminar el próximo turno" : "Verificación detenida") : `No se pudo: ${razon(res)}`, res.ok ? "check" : "alert");
    setTimeout(deps.load, 300);
  });
  document.addEventListener("change", async (e) => {
    const s = e.target.closest("[data-motor]");
    if (!s) return;
    const r = d.current();
    if (!r || !s.value) return;
    const res = await post(`/api/sesiones/${r.session_id}/motor`, { [s.dataset.motor]: s.value });
    const que = { model: "Modelo", modo: "Modo", effort: "Esfuerzo" }[s.dataset.motor] ?? s.dataset.motor;
    const nota = s.dataset.motor === "model" ? " (la caché se reescribe en el próximo mensaje)" : s.dataset.motor === "effort" ? " (se aplica al terminar el turno; la caché se conserva)" : "";
    toast(res.ok === false ? `No se pudo: ${razon(res)}` : `${que}: ${s.value}${nota}`, res.ok === false ? "alert" : "check");
    setTimeout(deps.load, 400);
  });
}
