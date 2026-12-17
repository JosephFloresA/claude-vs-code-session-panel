// Modo «Resumen de la actividad real» de la vista Estado: busca los frentes de trabajo reales (work items, PR y conversaciones), te deja elegir
// cuáles mostrar y genera el PPT. Corre en segundo plano en el servidor (flujos/frentes.mjs); aquí solo se lanza, se sigue su progreso y se
// muestran los resultados. No escribe en fichas ni en hilos.
import { esc, ago, toast } from "./ui.js";
import { TOKEN } from "./perms.js";

const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-monitor-token": TOKEN }, body: JSON.stringify(body ?? {}) })
  .then((x) => x.json()).catch(() => ({ ok: false, reason: "red" }));

const F = { activo: false, d: null, sel: new Set(), selDe: null, variante: "mapa", sinContexto: false, timer: null };
export const frActivo = () => F.activo;

const TIPO = { entrega: ["Entrega", "ok"], soporte: ["Soporte", "info"], herramienta_interna: ["Herramienta propia", "muted"] };
const MOTIVOS = { ocupado: "Ya hay una tarea en curso.", sin_comando: "Falta configurar resumenFrentes.comando en la config local del panel.", sin_fase_1: "Primero busca los frentes (paso 1).",
  nada_que_cancelar: "La tarea ya había terminado.", sin_frentes: "Elige al menos un frente.", variante: "Variante no válida.", fase: "Fase no válida.", red: "No se pudo hablar con el panel." };
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

async function cargar() {
  const r = await fetch("/api/flujos/frentes", { cache: "no-store" }).then((x) => x.json()).catch(() => null);
  if (!r?.ok) return false;
  F.d = r;
  // La selección parte de lo que se muestra por defecto (todo menos las herramientas propias) y se rehace con cada búsqueda nueva.
  if (r.frentes && F.selDe !== `${r.carpeta}|${r.buscado}`) { F.selDe = `${r.carpeta}|${r.buscado}`; F.sel = new Set(r.frentes.filter((f) => f.tipo !== "herramienta_interna").map((f) => f.n)); }
  return true;
}

function sondear(host) {
  clearTimeout(F.timer);
  if (!F.activo || host.dataset.layout !== "estado") return;
  if (F.d?.job?.estado !== "corriendo") return;
  F.timer = setTimeout(async () => { await cargar(); pintar(host); sondear(host); }, 3000);
}

export async function frAbrir(host) {
  F.activo = true;
  host.querySelector(".es-body").dataset.sig = "";
  await cargar();
  host._es?.rerender();
  sondear(host);
}

const progresoHtml = (j) => `<div class="fr-prog">
  <span class="fr-spin"></span> <strong>${j.fase === "1" ? "Buscando frentes" : "Generando el PPT"}</strong> · ${esc(j.etapa)} <span class="muted small">· ${mmss(j.transcurrido_s)}</span>
  <button class="btn" data-fr-act="cancelar">Cancelar</button>
  <details class="small"><summary class="muted">Ver detalle</summary><pre class="fr-log">${esc(j.lineas.join("\n"))}</pre></details></div>`;

function resultadoHtml(j) {
  if (!j || j.estado === "corriendo") return "";
  if (j.estado === "error") return `<div class="fr-res mal"><strong>No se pudo completar</strong> · ${esc(j.error ?? "error")}<details class="small"><summary class="muted">Ver detalle</summary><pre class="fr-log">${esc(j.lineas.join("\n"))}</pre></details></div>`;
  if (j.estado === "cancelado") return `<div class="fr-res medio">Tarea cancelada.</div>`;
  if (j.fase !== "2") return "";
  const r = j.resultado ?? {};
  return `<div class="fr-res bien"><strong>PPT listo</strong> · ${r.frentes ?? "?"} frentes${r.laminas_insertadas ? ` · ${r.laminas_insertadas} láminas tuyas de contexto` : ""}
    ${r.url ? `<div><a class="btn primary" href="${esc(r.url)}" target="_blank" rel="noopener">Abrir en PowerPoint Online</a></div>` : `<div class="muted small">No se subió a SharePoint.</div>`}
    <div class="small muted">Archivo: ${esc(String(r.pptx ?? "").split(/[\\/]/).pop())} · Texto del resumen: <code>${esc(r.resumen ?? "")}</code></div>
    ${(r.avisos ?? []).length ? `<div class="small"><strong>Avisos</strong><ul>${r.avisos.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div>` : ""}</div>`;
}

function frentesHtml(d, ocupado) {
  const fr = d.frentes ?? [];
  const filas = fr.map((f) => {
    const [tt, tc] = TIPO[f.tipo] ?? [f.tipo, "muted"];
    return `<tr class="${F.sel.has(f.n) ? "" : "fr-off"}"><td><input type="checkbox" data-fr-sel="${f.n}" ${F.sel.has(f.n) ? "checked" : ""} ${ocupado ? "disabled" : ""}></td>
      <td class="muted">${f.n}</td><td><strong>${esc(f.nombre)}</strong><div class="muted small">${esc(f.que_es)}</div></td>
      <td><span class="chip fr-tipo ${tc}">${esc(tt)}</span></td><td class="small">${f.prs} PR · ${f.items} US · ${f.chats} chat${f.chats === 1 ? "" : "s"}</td><td class="small">${esc(f.ultima ?? "—")}</td></tr>`;
  }).join("");
  return `<section class="fr-paso"><h3>2 · Elegir qué mostrar y generar</h3>
    ${(d.cambios ?? []).length ? `<details class="small"><summary class="muted">Cambios respecto de la búsqueda anterior (${d.cambios.length})</summary><ul>${d.cambios.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></details>` : ""}
    <table class="fr-tabla"><thead><tr><th></th><th>#</th><th>Frente de trabajo</th><th>Tipo</th><th>Actividad</th><th>Última</th></tr></thead><tbody>${filas}</tbody></table>
    <div class="fr-opc">
      <label class="small">Dibujo de cada frente <select data-fr-var ${ocupado ? "disabled" : ""}>${[["mapa", "Mapa (camino con hitos)"], ["contexto", "Con contexto"], ["visual", "Visual (tablero y flechas)"], ["narrativa", "Narrativa"], ["ficha", "Ficha 2×2"], ["columnas", "Solo columnas"]]
        .map(([k, t]) => `<option value="${k}" ${k === F.variante ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="es-inc"><input type="checkbox" data-fr-ctx ${F.sinContexto ? "" : "checked"} ${ocupado ? "disabled" : ""}> Incluir las láminas de mis PPT como contexto</label>
      <button class="btn primary" data-fr-act="generar" ${ocupado || !F.sel.size ? "disabled" : ""}>Generar PPT con ${F.sel.size} frente${F.sel.size === 1 ? "" : "s"}</button>
    </div>
    <div class="muted small">Tarda de 6 a 10 minutos y usa el modelo (alrededor de US$ 1 a 2). Se sube un borrador a SharePoint y se te da el enlace.</div></section>`;
}

export function frRender(host, bar, body) {
  const d = F.d;
  const j = d?.job ?? null, ocupado = j?.estado === "corriendo";
  const sig = JSON.stringify(["fr", d?.configurado, j && [j.estado, j.fase, j.etapa, j.transcurrido_s], d?.buscado, [...F.sel], F.variante, F.sinContexto, j?.resultado?.url]);
  if (body.dataset.sig === sig) return;
  body.dataset.sig = sig;
  bar.innerHTML = `<strong>Resumen de la actividad real</strong><span class="muted small">lo que se hizo de verdad, no lo que dicen las fichas</span><span class="spacer"></span><button class="btn" data-fr-act="volver">Volver</button>`;
  if (!d) { body.innerHTML = `<div class="empty">Cargando…</div>`; return; }
  body.innerHTML = `<div class="es-rev-note">Parte de los <strong>work items y PR de Azure DevOps</strong> y de <strong>todas tus conversaciones con Claude</strong> de los últimos 21 días
      (y hasta 60 para encontrar bloqueos que siguen abiertos). No usa las fichas ni las notas del panel. Un frente de trabajo sale en una sola lámina.</div>
    ${d.configurado ? "" : `<div class="fr-res mal">Falta configurar <code>resumenFrentes.comando</code> en la config local del panel (ver <code>docs/resumen_frentes.md</code>).</div>`}
    <section class="fr-paso"><h3>1 · Buscar mis frentes de trabajo</h3>
      <div class="muted small">Junta lo que hiciste y lo agrupa en frentes. Tarda unos 3 minutos y no genera ningún PPT.</div>
      <div><button class="btn ${d.frentes ? "" : "primary"}" data-fr-act="buscar" ${ocupado || !d.configurado ? "disabled" : ""}>${d.frentes ? "Buscar de nuevo" : "Buscar frentes"}</button>
        ${d.buscado ? `<span class="muted small"> Última búsqueda ${esc(ago(d.buscado))} · ${d.frentes.length} frentes</span>` : ""}</div></section>
    ${ocupado ? progresoHtml(j) : ""}
    ${d.frentes?.length ? frentesHtml(d, ocupado) : ""}
    ${resultadoHtml(j)}`;
}

const pintar = (host) => frRender(host, host.querySelector(".es-bar"), host.querySelector(".es-body"));
const redibujar = (host) => { host.querySelector(".es-body").dataset.sig = ""; pintar(host); };

/** Devuelve true si el evento era de este modo. */
export function frOnEvent(host, e) {
  const t = e.target;
  if (e.type === "change" && t.matches("[data-fr-sel]")) { const n = Number(t.dataset.frSel); t.checked ? F.sel.add(n) : F.sel.delete(n); redibujar(host); return true; }
  if (e.type === "change" && t.matches("[data-fr-var]")) { F.variante = t.value; return true; }
  if (e.type === "change" && t.matches("[data-fr-ctx]")) { F.sinContexto = !t.checked; return true; }
  const a = e.type === "click" ? t.closest("[data-fr-act]")?.dataset.frAct : null;
  if (!a) return false;
  (async () => {
    if (a === "volver") { F.activo = false; clearTimeout(F.timer); host.querySelector(".es-body").dataset.sig = ""; host._es?.rerender(); return; }
    let r = { ok: true };
    if (a === "buscar") r = await post("/api/flujos/frentes/iniciar", { fase: 1 });
    else if (a === "generar") r = await post("/api/flujos/frentes/iniciar", { fase: 2, solo: [...F.sel], variante: F.variante, sinContexto: F.sinContexto });
    else if (a === "cancelar") r = await post("/api/flujos/frentes/cancelar");
    if (!r.ok) toast(MOTIVOS[r.reason] ?? `No se pudo: ${r.reason ?? "error"}`);
    await cargar(); redibujar(host); sondear(host);
  })();
  return true;
}
