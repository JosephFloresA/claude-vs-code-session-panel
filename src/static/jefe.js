// «Jefe»: compartido por el panel de escritorio (jefe-dialogo.js) y el celular (m.js).
// El servidor decide proyecto e hilo (/api/jefe); aquí se arma el primer mensaje con los textos de siempre
// (prompts.js) para que el escribano siga el chat, y se lanza la sesión del panel (/api/jefe/lanzar).
import { prompts } from "./prompts.js";
import { perfil, sugerirPerfil } from "./perfiles.js";

export const ACCION = {
  enviar_chat: "Enviar a chat abierto", seguir_hilo: "Seguir hilo", hilo_nuevo: "Hilo nuevo", retomar: "Retomar proyecto", proyecto_nuevo: "Proyecto nuevo", suelto: "Chat suelto",
};

/** { titulo, detalle } para mostrar una opción. */
export function describir(o) {
  const p = o.info?.slug ?? o.proyecto ?? o.proyecto_nuevo;
  if (o.accion === "suelto") return { titulo: "Chat suelto", detalle: "Sin proyecto" };
  if (o.accion === "enviar_chat") return { titulo: `Chat abierto · ${o.chat_titulo ?? String(o.chat ?? "").slice(0, 8)}`,
    detalle: `${o.proyecto ? `${o.proyecto}${o.hilo ? ` · ${o.hilo}` : ""} · ` : ""}le escribo ahí${o.chat_estado === "trabajando" ? " (está trabajando: queda en cola)" : ""}` };
  if (o.accion === "proyecto_nuevo") return { titulo: `Proyecto nuevo · ${p}`, detalle: o.titulo ?? "" };
  if (o.accion === "seguir_hilo") return { titulo: `${p} · ${o.hilo}`, detalle: "Seguir este hilo" };
  if (o.accion === "hilo_nuevo") return { titulo: `${p} · ${o.hilo_nuevo}`, detalle: "Hilo nuevo" };
  return { titulo: p, detalle: "Retomar el proyecto" };
}

/** Primer mensaje de la sesión: el texto del panel para esa acción + lo que escribiste. */
export function promptDe(texto, o) {
  const t = String(texto ?? "").trim(), p = o.info;
  if (o.accion === "suelto" || o.accion === "enviar_chat" || !p) return t;
  if (o.accion === "seguir_hilo") return `${prompts.hilo(p, { name: o.hilo, file: o.hilo_file ?? `${o.hilo}.md` })}\n\n${t}`;
  if (o.accion === "hilo_nuevo") return prompts.nuevo(p, o.hilo_nuevo, t);
  if (o.accion === "proyecto_nuevo") return `Proyecto ${p.slug} (nuevo). Lee la ficha (${p.ficha_path}), complétala con el objetivo y propón los primeros pasos. Objetivo: ${t}`;
  return `${prompts.retomar(p)}\n\n${t}`;
}

/** Modelo y esfuerzo: el perfil del proyecto manda; si no hay, el sugerido por las palabras del mensaje. */
export function motorDe(texto, o) {
  const pf = perfil(o.info?.perfil || sugerirPerfil(texto).id);
  return { model: pf.model, effort: pf.effort, perfil: pf };
}

/** Lanza la sesión de la opción elegida. `post(url, body)` → JSON. */
export function lanzarOpcion(post, texto, o, extra = {}) {
  const m = motorDe(texto, o);
  const { info, confianza, ...opcion } = o;
  return post("/api/jefe/lanzar", { texto, opcion, prompt: promptDe(texto, o), model: m.model, effort: m.effort, cwd: o.cwd, ...extra });
}

/** Varias tareas, una tras otra. → [{ tarea, r }] */
export async function lanzarTareas(post, tareas) {
  const out = [];
  for (const t of tareas) out.push({ tarea: t, r: await lanzarOpcion(post, t.texto, t.decision) });
  return out;
}

/** Explicación corta de un fallo. */
export const RAZON_JEFE = {
  no_text: "escribe un poco más", cli_desactivado: "las sesiones con el CLI están desactivadas en el PC",
  opcion_invalida: "esa opción ya no existe", parametros: "nombre no válido", ya_existe: "ese proyecto ya existe",
  no_existe: "el proyecto no existe", cwd: "la carpeta no existe", red: "sin conexión con el PC",
  title_mismatch: "VS Code mostraba otra pestaña", no_vscode: "VS Code no quedó al frente en el PC", not_open: "ese chat ya no está abierto",
};
export const razonJefe = (r) => RAZON_JEFE[r?.reason] ?? r?.error ?? r?.reason ?? "error";
