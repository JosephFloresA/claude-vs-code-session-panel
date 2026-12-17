// Vista "Estado": avances, bloqueos y qué sigue de los proyectos que el usuario marca «para el jefe», en vivo desde /api/flujos.
// Solo lee las fichas (las reescribe el escribano). Lo propio de esta vista (incluir, semáforo, mensaje, orden) vive en
// proyecto.json -> jefe y se guarda con POST /api/flujos/ajustes. Todo arranca APAGADO: ningún proyecto va al jefe hasta marcarlo.
import { esc, ago, toast } from "./ui.js";
import { icon } from "./icons.js";
import { TOKEN } from "./perms.js";
import { frAbrir, frActivo, frOnEvent, frRender } from "./frentes.js";

let DATA = null, lastFetch = 0, fetching = false, error = null;
let rev = null;         // revisión en curso: { cargando, proyectos[], redaccion, aviso, titulo } (borrador sin guardar)
let versiones = [], versionesAt = 0, ultima = null;   // versiones maduras guardadas y la última que se congeló en esta sesión
let verSel = null, pptMsg = null, varSel = "contexto";   // versión elegida para convertir en PPT y el resultado de la última conversión
let soloJefe = false;   // false = lista todos para poder marcarlos; true = lo que vería el jefe

async function load(force = false) {
  if (fetching || (!force && Date.now() - lastFetch < 5000)) return false;
  fetching = true;
  try { DATA = await fetch("/api/flujos", { cache: "no-store" }).then((r) => r.json()); error = null; } catch (e) { error = String(e); }
  lastFetch = Date.now(); fetching = false;
  return true;
}

const SEM = { verde: "Al día", amarillo: "Atención", rojo: "Bloqueado" };
/** Semáforo automático: rojo si la ficha tiene bloqueos; amarillo si hay inconsistencias o reservas vigentes; verde si no. */
export function semaforoAuto(p) {
  if ((p.bloqueos ?? []).length) return "rojo";
  if ((p.inconsistencias ?? []).length || (p.reservas ?? []).some((r) => !r.stale)) return "amarillo";
  return "verde";
}
export const semaforoDe = (p) => p.jefe?.semaforo ?? semaforoAuto(p);

const lista = (items, vacio) => (items?.length
  ? `<ul class="es-list">${items.slice(0, 8).map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`
  : `<div class="muted small">${vacio}</div>`);

function cardHtml(p) {
  const j = p.jefe ?? {}, sem = semaforoDe(p), auto = !j.semaforo;
  const semBtns = ["", "verde", "amarillo", "rojo"].map((s) =>
    `<button class="es-sem ${s || "auto"} ${(j.semaforo ?? "") === s ? "on" : ""}" data-sem="${s}" title="${s ? SEM[s] : `Automático (hoy: ${SEM[semaforoAuto(p)]})`}">${s ? SEM[s] : "Auto"}</button>`).join("");
  return `<article class="pj-card es-card ${j.incluir ? "" : "es-off"}" data-slug="${esc(p.slug)}">
    <header class="es-head">
      <label class="es-inc"><input type="checkbox" data-inc ${j.incluir ? "checked" : ""}> Para el jefe</label>
      <h3>${esc(p.title)}</h3>
      <span class="es-dot ${sem}" title="${SEM[sem]}${auto ? " (automático)" : ""}"></span>
      <span class="muted small">${p.ficha_mtime ? `ficha ${esc(ago(p.ficha_mtime))}` : ""}</span>
      <span class="es-semwrap">${semBtns}</span>
    </header>
    <div class="es-cols">
      <section><h4>${icon("check", { size: 12 })}Avances</h4>${lista(p.avances, "Sin estado en la ficha.")}</section>
      <section><h4>${icon("hand", { size: 12 })}Bloqueos</h4>${lista(p.bloqueos, "Sin bloqueos.")}</section>
      <section><h4>${icon("flag", { size: 12 })}Qué sigue</h4>${lista(p.proximos, "Sin próximos pasos.")}</section>
    </div>
    <label class="es-msg"><span class="muted small">Mensaje para el jefe (opcional; va en la lámina)</span>
      <textarea rows="2" maxlength="600" data-msg placeholder="Qué quieres que se entienda de este proyecto">${esc(j.mensaje ?? "")}</textarea></label>
  </article>`;
}

async function guardar(slug, jefe) {
  const r = await post("/api/flujos/ajustes", { project: slug, jefe });
  if (!r.ok) toast(`No se guardó: ${r.reason ?? "error"}`);
  return r.ok;
}

const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN }, body: JSON.stringify(body ?? {}) })
  .then((x) => x.json()).catch(() => ({ ok: false, reason: "red" }));
const lineas = (a) => (a ?? []).join("\n");

// ¿Cabe el proyecto en UNA lámina? Misma estimación que el generador del PPT (caracteres por línea y líneas por zona, según la
// letra), con la geometría de la disposición «Con contexto»: tres columnas de 3,85 × 3,0 pulgadas. Cada punto cuenta ceil(largo/cpl) + 0,5.
const cplDe = (w, sz) => Math.floor((w * 144) / sz);
const maxLDe = (h, sz) => (h - 0.4) / ((sz * 1.2) / 72) - 0.3;
const lineasDe = (items, cpl) => items.reduce((n, t) => n + Math.ceil(t.length / cpl) + 0.5, 0);
export function ajusteLamina(p) {
  const listas = [p.avances ?? [], p.bloqueos ?? [], p.siguiente ?? []];
  const cabe = (sz) => listas.every((l) => lineasDe(l, cplDe(3.85, sz)) <= maxLDe(3.0, sz));
  let sz = 12;
  while (sz > 10.5 && !cabe(sz)) sz -= 0.5;
  return { sz, ok: cabe(sz) };
}
function ajusteHtml(p) {
  const a = ajusteLamina(p);
  if (!a.ok) return `<span class="es-fit mal">No cabe en una lámina: se omitirían los últimos puntos. Acorta las listas.</span>`;
  if (a.sz < 12) return `<span class="es-fit medio">Cabe en una lámina con letra de ${a.sz} pt. Si la acortas, se lee mejor.</span>`;
  return `<span class="es-fit bien">Cabe en una lámina.</span>`;
}
const deLineas = (t) => String(t ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

async function cargarVersiones(force = false) {
  if (!force && Date.now() - versionesAt < 30_000) return false;
  versionesAt = Date.now();
  const r = await fetch("/api/flujos/estado/versiones", { cache: "no-store" }).then((x) => x.json()).catch(() => null);
  if (r?.ok) { versiones = r.versiones; return true; }
  return false;
}

function revisionHtml() {
  if (rev.cargando) return `<div class="empty">Redactando para jefatura con fichas, hilos, tus notas y los PPT recientes… (puede tardar un par de minutos)</div>`;
  const aviso = rev.redaccion === "modelo" ? (rev.aviso ? `Algunos proyectos no se pudieron redactar y quedaron con el texto de la ficha: ${esc(rev.aviso)}` : "Redactado a partir de las fichas, hilos, tus notas de chat y los PPT recientes. Revísalo: puede equivocarse.")
    : `Sin redacción del modelo (${esc(rev.aviso ?? "sin_modelo")}): es el texto de la ficha tal cual. Puedes editarlo igual.`;
  return `<div class="es-rev-note ${rev.redaccion === "modelo" ? "" : "warn"}">${aviso} Nada se guarda hasta «Marcar madura».</div>` + rev.proyectos.map((p, i) => `
    <article class="pj-card es-card" data-rev="${i}">
      <header class="es-head"><h3>${esc(p.titulo)}</h3><span class="es-dot ${esc(p.semaforo)}"></span>
        <select data-r="semaforo">${["verde", "amarillo", "rojo"].map((s) => `<option value="${s}" ${p.semaforo === s ? "selected" : ""}>${SEM[s]}</option>`).join("")}</select></header>
      <label class="es-msg"><span class="muted small">Titular (la conclusión, una frase)</span>
        <input class="input" data-r="titular" maxlength="140" value="${esc(p.titular)}"></label>
      <div class="es-cols es-ctx">
        <label class="es-msg"><span class="muted small">Qué es (para quien no conoce el proyecto)</span>
          <textarea rows="2" maxlength="260" data-r="ctx_que">${esc(p.contexto?.que ?? "")}</textarea></label>
        <label class="es-msg"><span class="muted small">Por qué importa</span>
          <textarea rows="2" maxlength="260" data-r="ctx_porque">${esc(p.contexto?.porque ?? "")}</textarea></label>
      </div>
      <div class="es-cols">
        ${[["avances", "Avances"], ["bloqueos", "Bloqueos"], ["siguiente", "Qué sigue"]].map(([k, t]) => `<section><h4>${t}</h4>
          <textarea rows="5" data-r="${k}" placeholder="Un punto por línea">${esc(lineas(p[k]))}</textarea></section>`).join("")}
      </div>
      <div class="es-fitrow" data-fit>${ajusteHtml(p)}</div>
      <label class="es-msg"><span class="muted small">Camino del proyecto: un hito por línea, <b>estado | hito | quién | qué falta</b> (estado: hecho, curso, bloqueado o pendiente). Es el dibujo de la variante «Mapa».</span>
        <textarea rows="5" data-r="etapas" placeholder="hecho | App en producción | Felipe |&#10;bloqueado | MABI asigna el grupo | MABI | Esperando respuesta del ticket">${esc((p.etapas ?? []).map((e) => `${e.estado} | ${e.texto} | ${e.quien} | ${e.nota}`.replace(/( \| )+$/, "")).join("\n"))}</textarea></label>
      <div class="es-cols es-links">
        <label class="es-msg"><span class="muted small">Enlaces de la lámina (uno por línea: texto | url)</span>
          <textarea rows="2" data-r="links" placeholder="PR 31869 | https://…">${esc((p.links ?? []).map((l) => `${l.texto} | ${l.url}`).join("\n"))}</textarea></label>
        <label class="es-inc es-deck">${p.deck ? `<input type="checkbox" data-r="deck" checked> Enlazar el PPT <b>${esc(p.deck.archivo)}</b> <span class="muted small">(${esc(p.deck.carpeta)})</span>` : `<span class="muted small">Ningún PPT anterior habla de este proyecto.</span>`}</label>
      </div>
    </article>`).join("");
}

function barHtml(marcados, todos) {
  if (rev) return `<strong>Versión para el jefe</strong>
    <input class="input es-titulo" data-r-titulo maxlength="120" placeholder="Título (ej.: Follow-up DS Lead)" value="${esc(rev.titulo ?? "")}">
    <span class="spacer"></span>
    <button class="btn" data-act="volver">Volver</button>
    <button class="btn primary" data-act="madura" ${rev.cargando ? "disabled" : ""}>${icon("check", { size: 13 })}Marcar madura</button>`;
  const v = versiones.find((x) => x.id === verSel) ?? versiones[0];
  const pr = pptMsg?.cargando ? `<span class="muted small">Generando el PPT… (1 a 3 minutos)</span>`
    : pptMsg?.ok === false ? `<span class="es-err small">No se pudo generar: ${esc(pptMsg.reason ?? "error")}${pptMsg.detalle ? ` · ${esc(pptMsg.detalle)}` : ""}</span>`
    : pptMsg?.ok ? `<span class="small">PPT listo: <b>${esc(String(pptMsg.archivo).split(/[\\/]/).pop())}</b>${pptMsg.url ? ` · <a href="${esc(pptMsg.url)}" target="_blank" rel="noopener">Abrir en PowerPoint Online</a>` : ""}${pptMsg.aviso ? ` · <span class="muted">${esc(pptMsg.aviso)}</span>` : ""}</span>`
    : v?.ppt?.archivo ? `<span class="muted small">PPT de esta versión: ${esc(String(v.ppt.archivo).split(/[\\/]/).pop())}${v.ppt.url ? ` · <a href="${esc(v.ppt.url)}" target="_blank" rel="noopener">abrir</a>` : ""}</span>` : "";
  return `<strong>Estado de los desarrollos</strong>
    <span class="muted small">${marcados.length} de ${todos.length} marcados «para el jefe» · en vivo desde las fichas</span>
    <span class="spacer"></span>
    <button class="btn primary" data-act="real" title="Resumen de lo que se hizo de verdad (Azure DevOps y tus conversaciones), no de las fichas">Resumen de la actividad real</button>
    <label class="es-inc"><input type="checkbox" data-solo ${soloJefe ? "checked" : ""}> Ver solo lo del jefe</label>
    <button class="btn" data-act="preparar" ${marcados.length ? "" : "disabled title=\"Marca al menos un proyecto «para el jefe»\""}>Preparar versión</button>
    ${versiones.length ? `<span class="es-ver"><select data-ver title="Versión madura">${versiones.map((x) => `<option value="${esc(x.id)}" ${x.id === v?.id ? "selected" : ""}>${esc(x.titulo || x.id)} · ${esc(ago(x.creada))} · ${x.proyectos} proy.</option>`).join("")}</select>
      <select data-var title="Cómo se ve la lámina de cada proyecto">${[["contexto", "Con contexto"], ["mapa", "Mapa (camino con hitos)"], ["visual", "Visual (tablero y flechas)"], ["narrativa", "Narrativa"], ["ficha", "Ficha 2×2"], ["columnas", "Solo columnas"]].map(([k, t]) => `<option value="${k}" ${k === varSel ? "selected" : ""}>${t}</option>`).join("")}</select>
      <button class="btn primary" data-act="ppt" ${pptMsg?.cargando ? "disabled" : ""}>${icon("table", { size: 13 })}Convertir en PPT</button></span>` : ""}
    ${pr ? `<div class="es-pptres">${pr}</div>` : ""}`;
}

export function estado(host, rows, ctx) {
  ctx.setOrder?.([]);
  if (!host.querySelector(".es-view")) {
    host.innerHTML = `<div class="es-view"><div class="es-bar"></div><div class="es-body"></div></div>`;
  }
  if (!host._esWired) { host._esWired = true; host.addEventListener("change", onEvent); host.addEventListener("click", onEvent); host.addEventListener("input", (e) => { if (rev) leerRevision(host, e.target); }); }
  const rerender = () => { if (host.dataset.layout === "estado") estado(host, rows, ctx); };
  host._es = { rerender };
  load().then((changed) => { if (changed) rerender(); });
  cargarVersiones().then((changed) => { if (changed) { host.querySelector(".es-body").dataset.sig = ""; rerender(); } });
  const bar = host.querySelector(".es-bar"), body = host.querySelector(".es-body");
  if (frActivo()) { frRender(host, bar, body); return; }   // modo «Resumen de la actividad real»
  if (!DATA) { body.innerHTML = `<div class="empty">${error ? esc(error) : "Cargando proyectos…"}</div>`; return; }
  const todos = DATA.projects.filter((p) => !p.archivado && !p.sueltos);
  const marcados = todos.filter((p) => p.jefe?.incluir);
  const shown = (soloJefe ? marcados : todos).slice().sort((a, b) =>
    (Number(!!b.jefe?.incluir) - Number(!!a.jefe?.incluir)) || ((a.jefe?.orden ?? 1e9) - (b.jefe?.orden ?? 1e9)));
  if (rev) {
    // La revisión se pinta una vez (y al cambiar de paso); no se toca mientras editas.
    const rsig = `rev|${rev.cargando}|${rev.redaccion}|${rev.proyectos?.length}`;
    if (body.dataset.sig === rsig) return;
    body.dataset.sig = rsig; bar.innerHTML = barHtml(marcados, todos); body.innerHTML = revisionHtml(); return;
  }
  const sig = JSON.stringify([ultima, versiones.map((x) => [x.id, x.ppt?.at]), verSel, pptMsg, soloJefe, shown.map((p) => [p.slug, p.title, p.ficha_mtime, p.avances, p.bloqueos, p.proximos, p.inconsistencias, p.jefe,
    (p.reservas ?? []).map((r) => r.stale)])]);
  if (body.dataset.sig === sig) return;
  // No repintar mientras escribes un mensaje: se aplica en la siguiente actualización.
  if (host.contains(document.activeElement) && document.activeElement.tagName === "TEXTAREA") return;
  body.dataset.sig = sig;
  bar.innerHTML = barHtml(marcados, todos);
  const sc = body.scrollTop;
  body.innerHTML = shown.length ? shown.map(cardHtml).join("")
    : `<div class="empty">${soloJefe ? "Ningún proyecto marcado «para el jefe». Desmarca «Ver solo lo del jefe» y activa los que quieras presentar." : "No hay proyectos."}</div>`;
  body.scrollTop = sc;
}

async function onEvent(e) {
  const host = e.currentTarget, t = e.target;
  if (frActivo() && frOnEvent(host, e)) return;
  if (t.matches("[data-solo]")) { soloJefe = t.checked; host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender(); return; }
  const act = e.type === "click" ? t.closest("[data-act]")?.dataset.act : null;
  if (act === "real") return frAbrir(host);
  if (act === "preparar") return preparar(host);
  if (act === "volver") { rev = null; host.querySelector(".es-body").dataset.sig = ""; return host._es?.rerender(); }
  if (act === "madura") return madura(host);
  if (act === "ppt") return convertir(host);
  if (e.type === "change" && t.matches("[data-var]")) { varSel = t.value; return; }
  if (e.type === "change" && t.matches("[data-ver]")) { verSel = t.value; pptMsg = null; host.querySelector(".es-body").dataset.sig = ""; return host._es?.rerender(); }
  if (rev) return leerRevision(host, t);
  const card = t.closest("[data-slug]");
  if (!card) return;
  const slug = card.dataset.slug;
  let cambio = null;
  if (e.type === "change" && t.matches("[data-inc]")) cambio = { incluir: t.checked };
  else if (e.type === "change" && t.matches("[data-msg]")) cambio = { mensaje: t.value.trim() };
  else if (e.type === "click" && t.closest("[data-sem]")) cambio = { semaforo: t.closest("[data-sem]").dataset.sem || null };
  if (!cambio) return;
  if (await guardar(slug, cambio)) { await load(true); host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender(); }
}

async function preparar(host) {
  rev = { cargando: true, proyectos: [], titulo: "" };
  host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender();
  const r = await post("/api/flujos/estado/proponer");
  if (!r.ok) { rev = null; toast(r.reason === "sin_proyectos" ? "Marca al menos un proyecto «para el jefe»." : "No se pudo preparar la versión."); }
  else rev = { cargando: false, proyectos: r.proyectos, redaccion: r.redaccion, aviso: r.aviso, titulo: "" };
  host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender();
}

/** Pasa lo que escribes en la revisión al borrador en memoria (cada cambio, sin repintar). */
function leerRevision(host, t) {
  if (t.matches("[data-r-titulo]")) { rev.titulo = t.value; return; }
  const card = t.closest("[data-rev]"), k = t.dataset?.r;
  if (!card || !k) return;
  const p = rev.proyectos[Number(card.dataset.rev)];
  if (k === "ctx_que" || k === "ctx_porque") { p.contexto = { ...(p.contexto ?? {}), [k === "ctx_que" ? "que" : "porque"]: t.value }; return; }
  if (k === "deck") { p._deck ??= p.deck; p.deck = t.checked ? p._deck : null; return; }
  if (k === "etapas") {
    p.etapas = deLineas(t.value).map((l) => { const [estado, texto, quien = "", nota = ""] = l.split("|").map((x) => x.trim()); return { estado: (estado ?? "").toLowerCase(), texto: texto ?? "", quien, nota }; })
      .filter((e) => e.texto);
    return;
  }
  if (k === "links") { p.links = deLineas(t.value).map((l) => { const i = l.lastIndexOf("|"); return i < 0 ? null : { texto: l.slice(0, i).trim(), url: l.slice(i + 1).trim() }; }).filter(Boolean); return; }
  p[k] = ["avances", "bloqueos", "siguiente"].includes(k) ? deLineas(t.value) : t.value;
  if (["avances", "bloqueos", "siguiente"].includes(k)) { const f = card.querySelector("[data-fit]"); if (f) f.innerHTML = ajusteHtml(p); }
  if (k === "semaforo") card.querySelector(".es-dot").className = `es-dot ${t.value}`;
}

async function madura(host) {
  host.querySelectorAll("[data-r],[data-r-titulo]").forEach((el) => leerRevision(host, el));
  const r = await post("/api/flujos/estado/madura", { proyectos: rev.proyectos, titulo: rev.titulo, redaccion: rev.redaccion });
  if (!r.ok) return toast(`No se guardó: ${r.reason ?? "error"}`);
  ultima = r.id; verSel = r.id; pptMsg = null; rev = null;
  await cargarVersiones(true);
  toast(`Versión madura ${r.id} guardada (${r.proyectos} proyectos).`);
  host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender();
}

async function convertir(host) {
  const id = verSel ?? versiones[0]?.id;
  if (!id) return;
  pptMsg = { cargando: true };
  host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender();
  const r = await post("/api/flujos/estado/ppt", { id, variante: varSel });
  pptMsg = r.ok ? r : { ok: false, reason: r.reason === "sin_comando" ? "falta configurar estadoPpt.comando en la config local" : r.reason, detalle: r.detalle };
  await cargarVersiones(true);
  host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender();
}
