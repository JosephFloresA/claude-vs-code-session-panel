/**
 * Estado de cada hilo de un pseudoproyecto, al estilo de la vista Overview de Claude Code Projects
 * (Waiting on you / Working / Ready for review / Landing / Idle / Resolved), calculado con lo que el panel ya sabe:
 * el estado de los chats del hilo, los PR que esos chats citan (git.mjs, solo lectura) y las marcas manuales de
 * proyecto.json ("hilos": { <hilo>: { resuelto, reabierto } }).
 *
 * Orden de prioridad (gana el primero que aplica):
 *   1. resuelto a mano (salvo que un chat del hilo haya tenido actividad después)
 *   2. te_espera     un chat vivo necesita tu input (permiso) o terminó con una pregunta
 *   3. trabajando    un chat vivo está trabajando
 *   4. aterrizando   un PR del hilo está aprobado (falta completarlo)
 *   5. revision      un PR del hilo está abierto (en revisión, borrador, esperando al autor o rechazado)
 *   6. resuelto      automático: todos sus PR completados, la tabla de la ficha lo dice cerrado, o
 *                    RESUELVE_DIAS sin actividad (salvo que lo hayas reabierto después)
 *   7. quieto        nada de lo anterior
 * Funciones puras (sin disco): se prueban en test/estados.test.mjs.
 */

export const RESUELVE_DIAS = 7;
export const ESTADOS_HILO = ["te_espera", "trabajando", "revision", "aterrizando", "quieto", "resuelto"];
export const ETIQUETA_ESTADO = {
  te_espera: "Te espera", trabajando: "Trabajando", revision: "Listo para revisión",
  aterrizando: "Aterrizando", quieto: "Quieto", resuelto: "Resuelto",
};

const ms = (iso) => Date.parse(iso ?? "") || 0;
const PR_ABIERTO = new Set(["revision", "esperando", "borrador", "rechazado"]);
const prKey = (p) => `${p.repo}#${p.id}`;

/** PR distintos que citan los chats del hilo, con su estado conocido (prs = { "repo#id": { state: { key, label } } }). */
export function prsDelHilo(chats, prs = {}) {
  const out = new Map();
  for (const c of chats ?? []) for (const p of c.prs ?? []) {
    const k = prKey(p);
    if (!out.has(k)) out.set(k, { ...p, key: k, state: prs[k]?.state ?? null, title: prs[k]?.title ?? null });
  }
  return [...out.values()];
}

/**
 * → { estado, motivo, prs[] } para un hilo.
 *   h: { estado (texto de la tabla), mtime, chats[] }   (chats con state, alive, last_activity, asks_question, prs[])
 *   manual: { resuelto?: iso, reabierto?: iso } de proyecto.json
 */
export function estadoHilo(h, { prs = {}, manual = null, ahora = Date.now() } = {}) {
  const chats = h?.chats ?? [];
  const vivos = chats.filter((c) => c.alive);
  const ultima = Math.max(ms(h?.mtime), ...chats.map((c) => ms(c.last_activity)), 0);
  const lista = prsDelHilo(chats, prs);
  const res = (estado, motivo) => ({ estado, motivo, prs: lista });

  if (manual?.resuelto && !(ms(manual.reabierto) > ms(manual.resuelto))) {
    const actividadDespues = chats.some((c) => ms(c.last_activity) > ms(manual.resuelto) + 60_000);
    if (!actividadDespues) return res("resuelto", "marcado como resuelto por ti");
  }
  const espera = vivos.find((c) => c.state === "necesita_input")
    ?? vivos.find((c) => (c.state === "esperando" || c.state === "en_pausa") && c.asks_question);
  if (espera) return res("te_espera", espera.state === "necesita_input" ? "un chat espera tu permiso o respuesta" : "un chat terminó con una pregunta");
  if (vivos.some((c) => c.state === "trabajando" || c.state === "monitoreando")) return res("trabajando", "un chat está trabajando");

  const claves = lista.map((p) => p.state?.key).filter(Boolean);
  if (claves.includes("aprobado")) return res("aterrizando", "PR aprobado: falta completarlo");
  if (claves.some((k) => PR_ABIERTO.has(k))) return res("revision", "PR abierto esperando revisión");

  const reabierto = ms(manual?.reabierto) > ms(manual?.resuelto);
  if (!reabierto) {
    // Con un chat todavía abierto, un PR completado no cierra el hilo (puede venir otro PR).
    if (!vivos.length && lista.length && claves.length === lista.length && claves.every((k) => k === "completado" || k === "abandonado"))
      return res("resuelto", "sus PR se completaron");
    if (/^cerrad/i.test(String(h?.estado ?? "").trim())) return res("resuelto", "la ficha lo marca cerrado");
  }
  const desde = Math.max(ultima, reabierto ? ms(manual.reabierto) : 0);
  if (desde && ahora - desde > RESUELVE_DIAS * 864e5) return res("resuelto", `${RESUELVE_DIAS} días sin actividad`);
  return res("quieto", vivos.length ? "chat abierto sin trabajo pendiente" : "sin chats trabajando");
}

/** Agrega h.overview a cada hilo y p.overview = { conteo por estado, te_espera } a cada proyecto. Muta y devuelve data. */
export function anotarEstados(data, prs = {}, { ahora = Date.now() } = {}) {
  for (const p of data.projects ?? []) {
    const conteo = Object.fromEntries(ESTADOS_HILO.map((k) => [k, 0]));
    for (const h of p.hilos ?? []) {
      h.overview = estadoHilo(h, { prs, manual: p.hilos_meta?.[h.name] ?? null, ahora });
      conteo[h.overview.estado]++;
    }
    p.overview = { conteo, te_espera: conteo.te_espera };
  }
  return data;
}

/** Todos los PR que citan los chats de los proyectos (para pedir su estado a git.mjs de una vez). */
export function prsCitados(data) {
  const out = new Map();
  for (const p of data.projects ?? []) for (const c of p.chats ?? []) for (const x of c.prs ?? []) out.set(prKey(x), x);
  return [...out.values()];
}
