/**
 * Vista «Estado» (para el jefe), fase 2: redacción y versiones «maduras».
 *   proponer()          por cada proyecto marcado «para el jefe» (en paralelo) le da al modelo la ficha, los hilos, las notas de
 *                       chat y las láminas de los PPT recientes para que lo redacte para jefatura; devuelve
 *                       un BORRADOR (no guarda). Sin modelo o si falla, el borrador es el texto de la ficha tal cual.
 *   guardarVersion()    congela lo que el usuario revisó en flujos/.estado/<AAAA-MM-DD_HHMM>.json (queda en el historial git).
 * La versión es la entrada de la fase 3 (generar el PPT). Nunca escribe en fichas ni hilos.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ESTADO_PPT } from "../config.mjs";
import { FLUJOS_DIR, SEMAFOROS, SLUG } from "./modelo.mjs";
import { registrar } from "./historial.mjs";
import { matarArbol } from "./proceso.mjs";
import { colaChat, decksRecientes, laminasDe, mejorDeck, resumenHilo, urlsEn } from "./estado-fuentes.mjs";

export const ESTADO_DIR = ".estado";
const MAX_ITEMS = 5, MAX_TXT = 200, MAX_TITULAR = 110;
const ID_RE = /^\d{4}-\d{2}-\d{2}_\d{4}(-\d+)?$/;
/** Quita el markdown de la ficha (negritas, comillas invertidas, enlaces): en una lámina no se ve. */
export const sinMd = (s) => String(s ?? "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "");
/** Recorta a `n` caracteres en el último espacio (nunca a media palabra) y agrega «…». */
const clip = (s, n) => {
  const t = sinMd(s).replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const c = t.slice(0, n - 1), i = c.lastIndexOf(" ");
  return `${(i > n * 0.6 ? c.slice(0, i) : c).replace(/[\s,;:]+$/, "")}…`;
};
const lista = (a) => (Array.isArray(a) ? a : []).map((x) => clip(x, MAX_TXT)).filter(Boolean).slice(0, MAX_ITEMS);

/** Proyectos marcados «para el jefe», con lo que dice su ficha. Ordenados como la vista (orden, luego título). */
export function entradas(flujos) {
  return flujos.projects.filter((p) => !p.archivado && !p.sueltos && p.jefe?.incluir)
    .sort((a, b) => ((a.jefe.orden ?? 1e9) - (b.jefe.orden ?? 1e9)) || a.title.localeCompare(b.title, "es"))
    .map((p) => ({ slug: p.slug, titulo: p.title, semaforo: p.jefe.semaforo ?? semaforoAuto(p), mensaje: p.jefe.mensaje ?? "",
      avances: lista(p.avances), bloqueos: lista(p.bloqueos), siguiente: lista(p.proximos), _p: p }));
}

/** Igual que static/estado.js: rojo con bloqueos, amarillo con inconsistencias o reservas vigentes, verde si no. */
export function semaforoAuto(p) {
  if ((p.bloqueos ?? []).length) return "rojo";
  if ((p.inconsistencias ?? []).length || (p.reservas ?? []).some((r) => !r.stale)) return "amarillo";
  return "verde";
}

/** Borrador sin modelo: lo que dice la ficha, con el mensaje del usuario como titular si lo escribió. */
/** Las URLs que el autor escribió en su mensaje son enlaces de la lámina (y no texto). */
export const linksDeMensaje = (m) => urlsEn(m).map((url) => ({ texto: "Enlace", url }));
/** Quita las URLs de un texto (para la conclusión de la lámina). */
export const sinUrls = (t) => String(t ?? "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();

/**
 * Camino del proyecto: de 3 a 6 hitos en orden, de lo ya hecho a lo que falta para cerrarlo. Cada uno: { texto, quien, estado, nota }.
 * estado: hecho | curso | bloqueado | pendiente. quien = quién lo hace o lo destraba ("" si las fuentes no lo dicen).
 * nota = qué falta exactamente (solo para el hito bloqueado o en curso).
 */
export const ESTADOS_ETAPA = ["hecho", "curso", "bloqueado", "pendiente"];
export function etapasLimpias(arr) {
  return (Array.isArray(arr) ? arr : []).map((e) => ({
    texto: clip(e?.texto, 58), quien: clip(e?.quien, 24), estado: ESTADOS_ETAPA.includes(e?.estado) ? e.estado : "pendiente", nota: clip(e?.nota, 110),
  })).filter((e) => e.texto).slice(0, 6);
}
/** Camino sin modelo: hasta 2 avances (hechos), 1 o 2 bloqueos y 2 pasos siguientes, tal como están en la ficha. */
export const caminoCrudo = (e) => etapasLimpias([
  ...e.avances.slice(0, 2).map((texto) => ({ texto, estado: "hecho" })),
  ...e.bloqueos.slice(0, 1).map((texto) => ({ texto, estado: "bloqueado" })),
  ...e.siguiente.slice(0, 2).map((texto) => ({ texto, estado: "pendiente" })),
]);

/** Contexto de un proyecto para quien no lo conoce: qué es y por qué importa. */
export const contextoLimpio = (c) => ({ que: clip(c?.que, MAX_CTX), porque: clip(c?.porque, MAX_CTX) });
const MAX_CTX = 260;

export const crudo = (e) => ({ slug: e.slug, titulo: e.titulo, semaforo: e.semaforo, titular: clip(sinUrls(e.mensaje) || e.avances[0] || "", MAX_TITULAR),
  mensaje: e.mensaje, avances: e.avances, bloqueos: e.bloqueos, siguiente: e.siguiente, links: linksDeMensaje(e.mensaje), deck: null,
  contexto: contextoLimpio({ que: e._p?.objetivo ?? "", porque: "" }), etapas: caminoCrudo(e) });

export const SYSTEM = `Redactas el estado de UN proyecto de datos para una lámina que verá una jefatura que NO conoce el detalle técnico.
Recibes las fuentes del proyecto (ficha, hilos, notas del autor y láminas de presentaciones anteriores) y devuelves SOLO un JSON:
{"titular":"…","avances":["…"],"bloqueos":["…"],"siguiente":["…"],"links":[{"texto":"…","url":"…"}],"contexto":{"que":"…","porque":"…"},"etapas":[{"texto":"…","quien":"…","estado":"hecho|curso|bloqueado|pendiente","nota":"…"}]}
Reglas:
- "etapas": el CAMINO del proyecto como un diagrama de hitos en orden, de lo ya hecho a lo que falta para cerrarlo (de 4 a 6 hitos; p. ej. «App en prod» → «ServiceNow crea el grupo» → «MABI lo asigna» → «Bundles dan lectura»). "texto": el hito en menos de 55 caracteres, en lenguaje simple. "estado": hecho, curso (se está haciendo), bloqueado (espera algo ajeno) o pendiente. "quien": quién lo hace o lo destraba (persona, equipo o sistema) solo si las fuentes lo dicen; si no, "". "nota": solo en el hito bloqueado o en curso, qué falta exactamente (máx. 100 caracteres). Como máximo un hito bloqueado a la vez: el que frena a los siguientes. Ordena por dependencia: cada hito habilita al siguiente. En "quien" y en todo el texto usa el nombre de la persona o del equipo, nunca un ID de usuario o login (p. ej. «ABC001», «XYZ123»): si la fuente solo trae el ID, omite a la persona.
- "contexto": para alguien que NO conoce el proyecto. "que": qué es, en una o dos frases sin siglas internas (si usas una sigla, defínela); "porque": por qué existe o por qué importa (qué problema resuelve, quién lo pidió o quién lo usa). Máx. 250 caracteres cada uno. Sale del objetivo de la ficha y de las otras fuentes, sin inventar; si una de las dos partes no está en las fuentes, déjala "".
- "titular": una frase de 100 caracteres como máximo (cabe en una línea de la lámina; que termine en una idea completa, sin cortarla), conclusión primero: dónde está el proyecto y qué se necesita de la jefatura, si algo.
- Cada proyecto va en UNA sola lámina, así que sé breve: cada lista tiene de 2 a 4 puntos y TODA la lista, sumados sus puntos, no puede pasar de 420 caracteres (p. ej. 3 puntos de unos 130; elige lo esencial y junta los puntos parecidos; el detalle ya está en las fichas), en español claro, sin markdown, sin hashes de commit, rutas ni nombres de rama. Conserva lo concreto que importa: cifras, fechas, nombres de personas o equipos, números de ticket o PR (AB#, PR #).
- Las NOTAS DEL AUTOR son lo que él piensa hacer o está esperando, escrito por él mismo en una línea: cada una debe quedar reflejada, con su verbo, en "siguiente" (o en "bloqueos" si es una espera, tipo «en espera de…»). El detalle de cada nota está en la ÚLTIMA CONVERSACIÓN del chat (qué se pide exactamente, el nombre del grupo, recurso o ticket, y para qué): nómbralo de forma concreta en vez de decir «permisos» o «un grupo». Si la conversación define un plan en pasos, resúmelo en 1 o 2 puntos.
- La ÚLTIMA CONVERSACIÓN es lo más reciente que se habló y manda sobre la ficha si difieren; trata como definitivo solo lo que el usuario dijo o aprobó, y como plan lo que Claude propuso.
- Las LÁMINAS ANTERIORES son lo que ya se le presentó a la jefatura. Úsalas para no perder lo ya dicho y para marcar lo que cambió desde entonces; si una ficha es más reciente que una lámina, manda la ficha. No repitas por repetir.
- Cada dato sale de las fuentes; NO inventes cifras, fechas, responsables ni estados. Si dos fuentes se contradicen, usa la más reciente y no menciones la contradicción.
- "bloqueos": lo que impide avanzar y quién o qué lo destraba. Si no hay, [].
- "links": hasta 3 enlaces que la jefatura pueda abrir para ver el detalle (un PR, la propuesta, un documento). Elige SOLO de la lista ENLACES DISPONIBLES, copiando la URL exacta; "texto" es una etiqueta corta (máx. 40 caracteres, p. ej. «PR 31869»). Si ninguno aplica, [].
- Sin relleno: si hay poco que decir, pocos puntos.`;

/** Chats cuya conversación se lee: los con nota primero, luego los más recientes (de los últimos 14 días); máx. 3. */
export function elegirChats(p, ahora = Date.now()) {
  const ms = (c) => Date.parse(c.last_activity ?? 0) || 0;
  return (p.chats ?? []).filter((c) => c.transcript_path && (c.note || ahora - ms(c) < 14 * 864e5))
    .sort((a, b) => (Number(!!b.note) - Number(!!a.note)) || (ms(b) - ms(a))).slice(0, 3);
}

/** Todo lo que se sabe de un proyecto, en un texto: ficha, hilos activos, notas de chats y láminas anteriores. */
export function fuentesDe(e, decks, { cola = colaChat } = {}) {
  const p = e._p ?? {};
  const chatsConv = (q) => elegirChats(q).map((c) => ({ c, txt: cola(c.transcript_path) })).filter((x) => x.txt);
  const partes = [`PROYECTO: ${e.titulo} (${e.slug})`];
  if (e.mensaje) partes.push(`MENSAJE DEL AUTOR PARA EL JEFE (respétalo):\n${e.mensaje}`);
  const notas = (p.chats ?? []).filter((c) => c.note).map((c) => `- ${c.note}${c.note_kind ? ` [${c.note_kind}]` : ""} (chat «${clip(c.title, 60)}», ${c.last_activity ? String(c.last_activity).slice(0, 10) : "s/f"})`);
  if (notas.length) partes.push(`NOTAS DEL AUTOR EN SUS CHATS:\n${notas.join("\n")}`);
  const conv = chatsConv(p).map(({ c, txt }) => `[chat «${clip(c.title, 70)}»${c.note ? `, nota: ${clip(c.note, 120)}` : ""}, ${c.last_activity ? String(c.last_activity).slice(0, 10) : "s/f"}]\n${txt}`);
  if (conv.length) partes.push(`ÚLTIMA CONVERSACIÓN DE LOS CHATS DEL PROYECTO:\n${conv.join("\n\n---\n\n")}`);
  if (p.markdown) partes.push(`FICHA (estado vivo, actualizada ${p.updated ?? "s/f"}):\n${String(p.markdown).slice(0, 5500)}`);
  const hilos = (p.hilos ?? []).filter((h) => h.markdown && !p.hilos_meta?.[h.name]?.resuelto).slice(0, 6)
    .map((h) => ({ h, txt: resumenHilo(h.markdown) })).filter((x) => x.txt)
    .map(({ h, txt }) => `[hilo ${h.name}${h.mtime ? `, ${h.mtime.slice(0, 10)}` : ""}]\n${txt}`);
  if (hilos.length) partes.push(`HILOS ACTIVOS:\n${hilos.join("\n\n")}`);
  const ls = laminasDe(p, decks);
  if (ls.length) partes.push(`LÁMINAS ANTERIORES (ya presentadas):\n${ls.map((l) => `[${l.deck}, lámina ${l.n}, ${l.fecha}]\n${l.texto}`).join("\n\n")}`);
  const urls = urlsEn(partes.join("\n"));
  if (urls.length) partes.push(`ENLACES DISPONIBLES (los únicos que puedes poner en "links"):\n${urls.join("\n")}`);
  return partes.join("\n\n");
}

/** Enlaces http(s) con etiqueta. Con `fuentes`, solo los que aparecen literalmente en ellas (el modelo no inventa URLs). */
export function linksValidos(arr, fuentes = null) {
  const out = [];
  for (const l of Array.isArray(arr) ? arr : []) {
    const url = String(l?.url ?? "").trim(), texto = clip(l?.texto, 40);
    if (!/^https?:\/\/\S+$/.test(url) || !texto || url.length > 1500 || out.some((x) => x.url === url)) continue;
    if (fuentes !== null && !fuentes.includes(url)) continue;
    out.push({ texto, url });
  }
  return out.slice(0, 4);
}

/** `a` primero y luego los de `b` cuya URL no esté ya (máx. 4). */
export const unirLinks = (a, b) => [...a, ...b.filter((l) => !a.some((x) => x.url === l.url))].slice(0, 4);

/** Una respuesta del modelo para UN proyecto -> campos validados, o null si no sirve. */
export function normalizarUno(texto, e, fuentes = "") {
  let j = null;
  try { const m = String(texto ?? "").match(/\{[\s\S]*\}/); j = m ? JSON.parse(m[0]) : null; } catch {}
  if (!j || typeof j !== "object") return null;
  const base = crudo(e), titular = clip(j.titular, MAX_TITULAR);
  const av = lista(j.avances), sg = lista(j.siguiente);
  if (!titular && !av.length && !sg.length) return null;
  return { ...base, titular: titular || base.titular, avances: av.length ? av : base.avances,
    bloqueos: Array.isArray(j.bloqueos) ? lista(j.bloqueos) : base.bloqueos, siguiente: sg.length ? sg : base.siguiente,
    links: unirLinks(linksValidos(j.links, fuentes), linksDeMensaje(e.mensaje)),
    contexto: (() => { const c = contextoLimpio(j.contexto); return c.que || c.porque ? c : base.contexto; })(),
    etapas: (() => { const t = etapasLimpias(j.etapas); return t.length >= 3 ? t : base.etapas; })(), origen: "modelo" };
}

/** El aviso del CLI («Managed settings notices…») no es la causa del fallo: se oculta para que el error se lea. */
const causa = (err) => (!err || /managed settings notices/i.test(String(err)) ? "el modelo no respondió a tiempo" : String(err).slice(0, 160));

/** Borrador para revisar: una llamada por proyecto, en paralelo. `modelo(prompt, system)` -> { ok, text, cost } (inyectable). */
export async function proponer(flujos, modelo, { decks = decksRecientes() } = {}) {
  const es = entradas(flujos);
  if (!es.length) return { ok: false, reason: "sin_proyectos" };
  const sinModelo = () => es.map((e) => ({ ...crudo(e), origen: "ficha", deck: mejorDeck(e._p ?? {}, decks) }));
  if (!modelo) return { ok: true, redaccion: "ficha", aviso: "sin_modelo", proyectos: sinModelo(), cost: 0 };
  let cost = 0;
  const errores = [];
  const proyectos = await Promise.all(es.map(async (e) => {
    const fuentes = fuentesDe(e, decks);
    const r = await modelo(fuentes, SYSTEM).catch((x) => ({ ok: false, error: String(x?.message ?? x) }));
    cost += r?.cost ?? 0;
    const n = r?.ok ? normalizarUno(r.text, e, fuentes) : null;
    if (!n) errores.push(`${e.titulo}: ${r?.ok ? "respuesta inválida" : causa(r?.error)}`);
    return { ...(n ?? { ...crudo(e), origen: "ficha" }), deck: mejorDeck(e._p ?? {}, decks) };
  }));
  const hechos = proyectos.filter((p) => p.origen === "modelo").length;
  return { ok: true, redaccion: hechos ? "modelo" : "ficha", aviso: errores.length ? errores.join(" · ") : null, proyectos, cost };
}

/** { carpeta, archivo } de un PPT: nombres simples (sin rutas), o null. */
const NOMBRE = /^[\w .()\-áéíóúñÁÉÍÓÚÑ]+$/;
export const deckLimpio = (d) => (d && typeof d.carpeta === "string" && typeof d.archivo === "string" && NOMBRE.test(d.carpeta) && NOMBRE.test(d.archivo) && !d.carpeta.includes("..") && /\.pptx$/i.test(d.archivo)
  ? { carpeta: d.carpeta, archivo: d.archivo } : null);

/** Limpia lo que vino del navegador (ya revisado por el usuario). */
export function limpiarProyectos(arr) {
  if (!Array.isArray(arr)) return [];
  const vistos = new Set();
  return arr.filter((p) => SLUG.test(String(p?.slug ?? "")) && !vistos.has(p.slug) && vistos.add(p.slug)).slice(0, 40).map((p) => ({
    slug: p.slug, titulo: clip(p.titulo, 120) || p.slug, semaforo: SEMAFOROS.includes(p.semaforo) ? p.semaforo : "verde",
    titular: clip(p.titular, MAX_TITULAR), mensaje: clip(p.mensaje, 600), avances: lista(p.avances), bloqueos: lista(p.bloqueos), siguiente: lista(p.siguiente),
    links: linksValidos(p.links), deck: deckLimpio(p.deck), contexto: contextoLimpio(p.contexto), etapas: etapasLimpias(p.etapas),
    origen: p.origen === "modelo" ? "modelo" : "ficha" }));
}

const dir = () => path.join(FLUJOS_DIR, ESTADO_DIR);
const pad = (n) => String(n).padStart(2, "0");
const idDe = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;

/** Congela una versión revisada. { proyectos[], titulo?, redaccion? } -> { ok, id } */
export function guardarVersion({ proyectos, titulo = "", redaccion = "ficha" }, { actor = "panel", ahora = new Date() } = {}) {
  const ps = limpiarProyectos(proyectos);
  if (!ps.length) return { ok: false, reason: "sin_proyectos" };
  fs.mkdirSync(dir(), { recursive: true });
  let id = idDe(ahora), n = 1;
  while (fs.existsSync(path.join(dir(), `${id}.json`))) id = `${idDe(ahora)}-${++n}`;
  const out = { id, creada: ahora.toISOString(), titulo: clip(titulo, 120), redaccion: redaccion === "modelo" ? "modelo" : "ficha", proyectos: ps };
  const p = path.join(dir(), `${id}.json`);
  fs.writeFileSync(p, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  registrar({ accion: "estado_madura", actor, detalle: `versión ${id} · ${ps.length} proyectos`, rutas: [p] });
  return { ok: true, id, proyectos: ps.length };
}

export function listarVersiones() {
  let fs_ = [];
  try { fs_ = fs.readdirSync(dir()).filter((f) => f.endsWith(".json") && ID_RE.test(f.slice(0, -5))); } catch {}
  // Se ordena por id (sin ".json"): «…_1530-2» es posterior a «…_1530».
  return fs_.sort((a, b) => (a.slice(0, -5) < b.slice(0, -5) ? 1 : -1)).slice(0, 30).map((f) => {
    const v = leerVersion(f.slice(0, -5));
    return v ? { id: v.id, creada: v.creada, titulo: v.titulo, redaccion: v.redaccion, proyectos: v.proyectos.length, ppt: v.ppt ?? null } : null;
  }).filter(Boolean);
}

export function leerVersion(id) {
  if (!ID_RE.test(String(id ?? ""))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(dir(), `${id}.json`), "utf8")); } catch { return null; }
}

/**
 * Convierte una versión madura en PPT con el comando que cada usuario define en su config local (estadoPpt.comando),
 * porque la plantilla y el generador no viven en este repo. El comando recibe {version} (ruta del JSON) y {id}, y su
 * última línea de salida es un JSON { ok, archivo, url?, aviso? }. {variante}: disposición de la lámina de cada proyecto (VARIANTES). Sin shell: los argumentos van tal cual.
 * `cfg` es inyectable para pruebas. El resultado se guarda en la versión (campo ppt).
 */
export const VARIANTES = ["contexto", "columnas", "narrativa", "ficha", "visual", "mapa"];
export async function convertirEnPpt(id, { cfg = ESTADO_PPT, actor = "panel", variante = "contexto" } = {}) {
  if (!VARIANTES.includes(variante)) return { ok: false, reason: "variante_invalida" };
  const v = leerVersion(id);
  if (!v) return { ok: false, reason: "no_existe" };
  if (!cfg.comando) return { ok: false, reason: "sin_comando" };
  const file = path.join(dir(), `${id}.json`);
  const [exe, ...args] = cfg.comando.map((a) => a.replaceAll("{version}", file).replaceAll("{id}", id).replaceAll("{variante}", variante));
  const r = await new Promise((resolve) => {
    let out = "", err = "";
    const ch = spawn(exe, args, { windowsHide: true });
    const timer = setTimeout(() => { matarArbol(ch); resolve({ ok: false, reason: "tiempo_agotado" }); }, (cfg.timeoutS || 300) * 1000);
    ch.stdout.on("data", (d) => (out += d));
    ch.stderr.on("data", (d) => (err += d));
    ch.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, reason: "no_se_pudo_ejecutar", detalle: String(e.message) }); });
    ch.on("close", (code) => {
      clearTimeout(timer);
      const ult = out.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
      let j = null; try { j = JSON.parse(ult); } catch {}
      if (j && typeof j === "object") return resolve(j.ok === false ? { ok: false, reason: j.reason ?? "fallo", detalle: clip(j.detalle ?? j.error ?? "", 300) } : { ok: true, ...j });
      resolve({ ok: false, reason: "salida_invalida", detalle: clip(err || out || `código ${code}`, 300) });
    });
  });
  if (!r.ok) return r;
  const res = { variante, archivo: String(r.archivo ?? ""), url: /^https?:\/\//.test(String(r.url ?? "")) ? r.url : null, aviso: r.aviso ? clip(r.aviso, 300) : null, at: new Date().toISOString() };
  fs.writeFileSync(file, `${JSON.stringify({ ...v, ppt: res }, null, 2)}\n`, "utf8");
  registrar({ accion: "estado_ppt", actor, detalle: `versión ${id} → ${path.basename(res.archivo)}`, rutas: [file] });
  return { ok: true, ...res };
}
