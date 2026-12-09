// Espacio de trabajo (espacio/espacio.mjs y espacio/proyecto.mjs en el servidor): modal con la página que arma Haiku.
// Dos niveles en el mismo modal:
//   - chat: lo que hace ese chat (se prende por chat con el switch; se actualiza al final de cada turno). Si el chat es
//     de un proyecto, la página queda acotada y el botón «Ver proyecto» salta al espacio del proyecto.
//   - proyecto: la vista global (objetivo, todas las fases, plano completo, código de todos sus repos). Se crea la
//     primera vez que se abre y luego se pone al día cuando cambian la ficha, los hilos o los espacios de sus chats.
//   - pizarra (solo proyecto): botones para abrir la pizarra de arquitectura en otra pestaña, rehacer la copia del
//     código y regenerar el recorrido (Sonnet alto). Ver pizarra/pizarra.mjs.
// Mientras el modal está abierto se consulta el estado cada 4 s.
import { $, esc, toast } from "./ui.js";
import { icon } from "./icons.js";
import { TOKEN } from "./perms.js";

let abierto = null;   // { tipo: "chat"|"proyecto", id, version, hist, timer, volver? }
let deps = { load: async () => {} };

const base = (a) => (a.tipo === "proyecto" ? `/api/flujos/${encodeURIComponent(a.id)}/espacio` : `/api/sesiones/${a.id}/espacio`);
const post = async (url, body = {}) => {
  try { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN }, body: JSON.stringify(body) }); return await r.json(); }
  catch { return { ok: false }; }
};
const hace = (t) => {
  const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
  return s < 60 ? "hace un momento" : s < 3600 ? `hace ${Math.round(s / 60)} min` : s < 86400 ? `hace ${Math.round(s / 3600)} h` : new Date(t).toLocaleString("es-CL", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

function dialogo() {
  let d = $("#dlg-espacio");
  if (d) return d;
  document.body.insertAdjacentHTML("beforeend", `<dialog id="dlg-espacio" class="espacio">
    <div class="dh"><button class="btn ghost small" type="button" data-ew="volver" hidden title="Volver al espacio del chat">←</button><h2 id="ew-titulo">${icon("kanban")}Espacio de trabajo</h2>
      <label class="ew-switch" id="ew-switch"><input type="checkbox" name="activo"><span></span><b id="ew-switch-txt">Actualizar en cada turno</b></label>
      <span class="ew-estado muted small" id="ew-estado"></span>
      <span class="spacer"></span>
      <button class="btn ghost small" type="button" data-ew="proy" hidden title="Objetivo global, todas las fases, plano completo y código de todos los repos">${icon("layers", { size: 14 })}Ver proyecto</button>
      <span class="ew-pizarra" id="ew-pizarra" hidden>
        <button class="btn ghost small" type="button" data-ew="piz" title="Pizarra de arquitectura: tablero, espejo del código y recorrido numerado (otra pestaña)">${icon("external", { size: 14 })}Pizarra</button>
        <button class="btn ghost small" type="button" data-ew="piz-codigo" title="Rehacer la copia del código de la pizarra desde los repos (git de solo lectura)">${icon("branch", { size: 14 })}Código</button>
        <button class="btn ghost small" type="button" data-ew="piz-rec" title="Regenerar las tarjetas del recorrido">${icon("sparkles", { size: 14 })}Recorrido</button>
        <span class="muted small" id="ew-piz-estado"></span>
      </span>
      <select class="input ew-hist" id="ew-hist" title="Versiones anteriores (cuando cambió el plan o la arquitectura)" hidden></select>
      <button class="btn ghost small" type="button" data-ew="ahora" title="Actualizar ya">${icon("rotate", { size: 14 })}Actualizar ahora</button>
      <button class="btn ghost icon" type="button" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
    <div class="ew-cuerpo"><div class="ew-vacio" id="ew-vacio" hidden></div><iframe id="ew-frame" title="Espacio de trabajo" hidden></iframe></div>
  </dialog>`);
  d = $("#dlg-espacio");
  d.addEventListener("close", () => { clearInterval(abierto?.timer); abierto = null; });
  d.addEventListener("click", async (e) => {
    if (e.target.closest("[data-dclose]")) { d.close(); return; }
    if (!abierto) return;
    if (e.target.closest("[data-ew=ahora]") || e.target.closest("[data-ew=crear]")) {
      const j = await post(`${base(abierto)}/ahora`);
      if (j.ok) toast(abierto.tipo === "proyecto" ? "Espacio del proyecto en cola: Sonnet lo arma en uno o dos minutos" : "Actualización en cola: Haiku la hace en unos segundos", "rotate");
      refrescar();
      return;
    }
    if (abierto.tipo === "proyecto") {
      const pz = `/api/flujos/${encodeURIComponent(abierto.id)}/pizarra`;
      if (e.target.closest("[data-ew=piz]")) { window.open(`${pz}/`, "_blank", "noopener"); return; }
      if (e.target.closest("[data-ew=piz-codigo]")) {
        const j = await post(`${pz}/codigo`);
        toast(j.ok ? "Copiando el código de los repos (solo lectura)…" : `No se pudo: ${j.reason ?? "error"}`, j.ok ? "branch" : "alert");
        refrescarPizarra(abierto); return;
      }
      if (e.target.closest("[data-ew=piz-rec]")) {
        const j = await post(`${pz}/recorrido`, { modo: "todo" });
        toast(j.ok ? "Regenerando el recorrido: tarda varios minutos" : `No se pudo: ${j.reason ?? "error"}`, j.ok ? "sparkles" : "alert");
        refrescarPizarra(abierto); return;
      }
    }
    const pr = e.target.closest("[data-ew=proy]");
    if (pr && pr.dataset.slug) { abrir({ tipo: "proyecto", id: pr.dataset.slug, volver: abierto.tipo === "chat" ? abierto.id : null }); return; }
    if (e.target.closest("[data-ew=volver]") && abierto.volver) abrir({ tipo: "chat", id: abierto.volver });
  });
  d.querySelector("[name=activo]").addEventListener("change", async (e) => {
    if (!abierto) return;
    const on = e.target.checked;
    if (abierto.tipo === "proyecto") {
      await post(`${base(abierto)}/activo`, { activo: on });
      toast(on ? "Se pondrá al día cuando cambien la ficha, los hilos o sus chats" : "Actualización automática apagada: queda el último estado", "kanban");
    } else {
      await post(`/api/sesiones/${abierto.id}/meta`, { espacio: on });
      toast(on ? "Espacio activo: se actualiza al final de cada turno" : "Espacio apagado: queda el último estado", "kanban");
      deps.load();
    }
    refrescar();
  });
  $("#ew-hist").addEventListener("change", (e) => { if (!abierto) return; abierto.hist = e.target.value || null; abierto.version = -1; refrescar(); });
  return d;
}

const ESTADO = { actualizando: "Actualizando…", en_cola: "En cola…", error: "Falló la última actualización" };

async function refrescar() {
  if (!abierto) return;
  const a = abierto;
  let e;
  try { e = await (await fetch(base(a))).json(); } catch { return; }
  if (abierto !== a) return;
  const d = $("#dlg-espacio"), proy = a.tipo === "proyecto";
  $("#ew-titulo").innerHTML = `${icon(proy ? "layers" : "kanban")}${proy ? `Proyecto · ${esc(e.titulo ?? a.id)}` : "Espacio de trabajo"}`;
  $("#ew-switch-txt").textContent = proy ? "Actualizar solo" : "Actualizar en cada turno";
  $("#ew-switch").title = proy
    ? "Sonnet (esfuerzo alto) rehace el espacio del proyecto cuando cambian la ficha, los hilos o los espacios de sus chats (como mucho cada 10 min)"
    : "Haiku actualiza este espacio al final de cada turno del agente (cuesta una llamada barata por turno)";
  d.querySelector("[data-ew=volver]").hidden = !(proy && a.volver);
  $("#ew-pizarra").hidden = !proy;
  if (proy) refrescarPizarra(a);
  const bp = d.querySelector("[data-ew=proy]"), slug = !proy ? e.contenido?.proyecto?.slug : null;
  bp.hidden = !slug; bp.dataset.slug = slug ?? "";
  d.querySelector("[name=activo]").checked = !!e.activo;
  d.querySelector("[name=activo]").disabled = !e.on;
  d.querySelector("[data-ew=ahora]").disabled = !e.on || (!proy && !e.activo);
  const est = $("#ew-estado");
  est.textContent = !e.on ? "El escribano está apagado en la configuración" : ESTADO[e.estado] ?? (e.updated_at ? `actualizado ${hace(e.updated_at)} · v${e.version}${e.costo_usd ? ` · US$ ${e.costo_usd.toFixed(3)}` : ""}` : "");
  est.title = e.estado === "error" || e.error ? e.error ?? "" : "";
  est.classList.toggle("err", e.estado === "error");
  est.classList.toggle("vivo", e.estado === "actualizando" || e.estado === "en_cola");

  const vacio = $("#ew-vacio"), frame = $("#ew-frame");
  if (!e.contenido) {
    frame.hidden = true; vacio.hidden = false;
    const enMarcha = e.estado === "actualizando" || e.estado === "en_cola";
    vacio.innerHTML = proy
      ? (enMarcha || e.activo
        ? `<p>${icon("rotate")} Armando el espacio del proyecto con la ficha, los hilos y los espacios de sus chats…</p><p class="muted small">Tarda uno o dos minutos, más la pasada de código si sus chats cambian repos.</p>`
        : `<p>Este proyecto no tiene espacio todavía.</p><p class="muted small">Sonnet (esfuerzo alto) lee la ficha, los hilos y los espacios de sus chats (no las conversaciones) y arma la vista global: objetivo, todas las fases con su estado, el plano completo, antes · ahora · después, mediciones, riesgos y el código de todos sus repos. No escribe en la ficha.</p><p><button class="btn primary" type="button" data-ew="crear">${icon("layers")}Crear el espacio del proyecto</button></p>`)
      : e.activo
        ? `<p>${icon("rotate")} Armando el primer estado con lo más reciente de la conversación…</p>`
        : `<p>Este chat no tiene espacio de trabajo.</p><p class="muted small">Prende «Actualizar en cada turno»: Haiku arma el objetivo, el plan vigente, la arquitectura, las decisiones, los pendientes y los datos clave, y los pone al día al final de cada turno.</p>`;
  } else {
    vacio.hidden = true; frame.hidden = false;
    const v = `${a.hist ? `h${a.hist}` : e.version}:${e.codigo_huella ?? ""}:${(e.chats ?? []).map((c) => `${c.version}${c.alive ? 1 : 0}`).join("")}`;
    if (a.version !== v) {
      a.version = v;
      const tema = document.documentElement.dataset.theme === "light" ? "light" : "dark";
      frame.src = `${base(a)}/pagina?${a.hist ? `hist=${a.hist}&` : ""}tema=${tema}&v=${encodeURIComponent(v)}`;
      cargarHist(a);
    }
  }
}

const PIZ_PASO = { codigo: "copiando código", recorrido: "recorrido" };
async function refrescarPizarra(a) {
  let p;
  try { p = await (await fetch(`/api/flujos/${encodeURIComponent(a.id)}/pizarra/estado`)).json(); } catch { return; }
  if (abierto !== a) return;
  const d = $("#dlg-espacio"), t = p.tarea, enCurso = !!(t && !t.fin), est = $("#ew-piz-estado");
  d.querySelector("[data-ew=piz]").disabled = !p.existe;
  d.querySelector("[data-ew=piz-codigo]").disabled = !p.existe || enCurso;
  d.querySelector("[data-ew=piz-rec]").disabled = !p.existe || enCurso || !p.archivos;
  d.querySelector("[data-ew=piz-rec]").title = `Regenerar las tarjetas del recorrido con ${p.modelo}${p.esfuerzo ? ` (esfuerzo ${p.esfuerzo})` : ""}`;
  est.textContent = !p.existe ? "sin pizarra"
    : enCurso ? `${PIZ_PASO[t.tipo.split(" ")[0]] ?? t.tipo}: ${t.paso}…`
    : t && !t.ok ? "falló la última tarea"
    : p.recorrido ? `${p.recorrido.pasos} pasos` : "sin recorrido";
  est.title = t?.error ?? (t?.avisos?.length ? t.avisos.join("\n") : "");
  est.classList.toggle("err", !!(t && t.fin && !t.ok));
  est.classList.toggle("vivo", enCurso);
}

async function cargarHist(a) {
  const sel = $("#ew-hist");
  let h = [];
  try { h = await (await fetch(`${base(a)}/hist`)).json(); } catch {}
  if (abierto !== a) return;
  sel.hidden = !h.length;
  sel.innerHTML = `<option value="">Versión vigente</option>${h.map((x) => `<option value="${x.id}" ${String(x.id) === String(a.hist) ? "selected" : ""}>v${x.version} · antes del cambio de ${esc(x.motivo)} · ${esc(hace(x.created_at))}</option>`).join("")}`;
}

function abrir({ tipo, id, volver = null }) {
  const d = dialogo();
  clearInterval(abierto?.timer);
  abierto = { tipo, id, volver, version: null, hist: null, timer: setInterval(refrescar, 4000) };
  $("#ew-frame").removeAttribute("src");
  $("#ew-hist").hidden = true;
  if (!d.open) d.showModal();
  refrescar();
}

/** Abre el modal del espacio de trabajo de la sesión `r`. */
export function abrirEspacio(r) { abrir({ tipo: "chat", id: r.session_id }); }

/** Abre el modal del espacio del proyecto `slug` (vista de proyectos). */
export function abrirEspacioProyecto(slug) { abrir({ tipo: "proyecto", id: slug }); }

export function initEspacio(d = {}) { deps = { ...deps, ...d }; }
