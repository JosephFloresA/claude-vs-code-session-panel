// Secciones de la Bandeja (puro, sin DOM: lo prueban los tests de node).
// Orden pedido: (te necesitan) → terminadas sin ver → trabajando → tu turno → en pausa → cerradas → en espera de validación.

export const ACTIVA = (r) => r.state === "trabajando" || r.state === "monitoreando";

/**
 * Chat aparcado «En validación» (note_kind = validacion): baja a la última sección y deja de contar como pendiente.
 * Si pide permiso o vuelve a trabajar, sube a su sección normal para no tapar un aviso real.
 */
export const enEspera = (r) => r.note_kind === "validacion" && r.state !== "necesita_input" && !ACTIVA(r);

export const SECTIONS = [
  { key: "necesita_input", title: "Te necesitan", test: (r) => r.state === "necesita_input" },
  { key: "sinver", title: "Terminaron sin que las vieras", test: (r) => r.unseen && r.state !== "necesita_input" && !ACTIVA(r) && !enEspera(r) },
  { key: "trabajando", title: "Trabajando o monitoreando subagentes", test: ACTIVA },
  { key: "esperando", title: "Tu turno · vistas, la más reciente primero", test: (r) => r.state === "esperando" && !r.unseen && !enEspera(r) },
  { key: "en_pausa", title: "En pausa", test: (r) => r.state === "en_pausa" && !r.unseen && !enEspera(r) },
  { key: "cerrada", title: "Sin uso y cerradas", test: (r) => (r.state === "vacia" || r.state === "cerrada") && !enEspera(r) },
  { key: "validacion", title: "En espera de validación", test: enEspera },
];

/** Clave de la sección donde cae una fila (la primera que la acepta), o null. */
export const seccionDe = (r) => SECTIONS.find((s) => s.test(r))?.key ?? null;

/** Conteos de la cabecera (KPIs, título de la pestaña y favicon): los chats en espera de validación no avisan. */
export function conteos(all) {
  const n = (fn) => all.filter(fn).length;
  return {
    needs: n((r) => r.state === "necesita_input"),
    unseen: n((r) => r.unseen && !enEspera(r)),
    turn: n((r) => r.state === "esperando" && !enEspera(r)),
    work: n(ACTIVA),
    validacion: n(enEspera),
  };
}
