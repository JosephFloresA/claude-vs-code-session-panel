// «Jefe» en el panel de escritorio: escribes qué quieres, el servidor elige proyecto e hilo (/api/jefe) y se lanza
// una sesión del panel que se abre sola. Si duda, muestra las opciones en el mismo diálogo.
import { $, esc, toast, CLI_ON } from "./ui.js";
import { icon } from "./icons.js";
import { TOKEN } from "./perms.js";
import { nuevaConTexto } from "./panel-cli.js";
import { describir, lanzarOpcion, motorDe, razonJefe } from "./jefe.js";

const post = async (url, body = {}) => {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN }, body: JSON.stringify(body) });
    return await r.json().catch(() => ({ ok: false, reason: `http_${r.status}` }));
  } catch { return { ok: false, reason: "red" }; }
};

let deps = { load: async () => {}, openChat: async () => false };
let ultimo = null;   // { texto, ops[] }

function dialogo() {
  let d = $("#dlg-jefe");
  if (!d) {
    document.body.insertAdjacentHTML("beforeend", `<dialog id="dlg-jefe" class="nueva jefe">
      <div class="dh"><h2>${icon("sparkles")}Jefe: ¿qué necesitas?</h2><span class="spacer"></span><button class="btn ghost icon" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
      <form class="nueva-form" id="jefe-form" autocomplete="off">
        <textarea class="input" name="texto" rows="4" required placeholder="Escribe lo que quieres hacer. El panel busca el proyecto y el hilo, lanza la sesión y te lleva a ella. (Ctrl+Enter)"></textarea>
        <div id="jefe-ops" hidden></div>
        <p class="muted small">Corre con el CLI de Claude (sesión del panel). Si no está seguro del proyecto, te muestra las opciones.</p>
        <div class="nueva-acc"><span class="spacer"></span><button class="btn" type="button" data-dclose>Cancelar</button><button class="btn primary" type="submit">${icon("send")}Ir</button></div>
      </form></dialog>`);
    d = $("#dlg-jefe");
    d.querySelectorAll("[data-dclose]").forEach((b) => b.addEventListener("click", () => d.close()));
    const form = $("#jefe-form");
    form.texto.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } });
    form.texto.addEventListener("input", () => { $("#jefe-ops").hidden = true; });
    form.addEventListener("submit", (e) => { e.preventDefault(); preguntar(form); });
    $("#jefe-ops").addEventListener("click", (e) => {
      const b = e.target.closest("[data-op]");
      if (b) { lanzar(Number(b.dataset.op)); return; }
      if (e.target.closest("[data-mano]")) { d.close(); nuevaConTexto({ prompt: ultimo.texto, cwd: ultimo.ops[0]?.cwd ?? "" }); }
    });
  }
  return d;
}

async function preguntar(form) {
  const texto = form.texto.value.trim(), btn = form.querySelector("[type=submit]");
  if (texto.length < 3) return;
  btn.disabled = true; btn.innerHTML = `${icon("search")}Buscando el proyecto…`;
  const r = await post("/api/jefe", { texto });
  btn.disabled = false; btn.innerHTML = `${icon("send")}Ir`;
  if (!r.ok) { toast(`No se pudo: ${razonJefe(r)}`, "alert"); return; }
  ultimo = { texto, ops: [r.decision, ...r.alternativas] };
  if (!ultimo.ops.some((o) => o.accion === "suelto")) ultimo.ops.push({ accion: "suelto", motivo: "", cwd: r.decision.cwd, info: null });
  if (r.auto) { await lanzar(0); return; }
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
  toast(`→ ${describir(o).titulo} · lanzando…`, "terminal");
  const r = await lanzarOpcion(post, ultimo.texto, o);
  if (!r.ok) { toast(`No se pudo lanzar: ${razonJefe(r)}`, "alert"); return; }
  d.close();
  $("#jefe-form").texto.value = ""; $("#jefe-ops").hidden = true;
  toast(`→ ${describir(r.opcion ?? o).titulo}`, "check");
  await deps.load();
  for (let k = 0; k < 10 && !(await deps.openChat(r.session_id)); k++) await new Promise((ok) => setTimeout(ok, 800));
}

export function abrirJefe() {
  const d = dialogo();
  d.showModal();
  $("#jefe-form").texto.focus();
}

export function initJefe(d) {
  deps = { ...deps, ...d };
  if (!CLI_ON) return;
  const b = $("#btn-jefe");
  if (b) { b.hidden = false; b.addEventListener("click", abrirJefe); }
}
