// Prompts de los chats de un proyecto (Retomar, Seguir hilo, Nuevo hilo, Consolidar, Condensar).
// Los usan el panel de escritorio (proyectos-dialogos.js) y la versión para el celular (m.js): un solo texto.
import { CFG } from "./config.js";

const usTxt = (p) => ((p.historias ?? []).length ? ` Historias de usuario vinculadas: ${p.historias.map((h) => `AB#${h.id}`).join(", ")}.` : "");
// Instrucciones del proyecto (instrucciones.md): reglas fijas que todo chat nuevo del proyecto debe seguir.
const insTxt = (p) => `${p.instrucciones?.exists ? ` Sigue las instrucciones del proyecto (${p.instrucciones.path}).` : ""} Antes de proponer, revisa «No repetir» y «Errores y lo que se probó».`;

export const prompts = {
  retomar: (p) => `Proyecto ${p.slug}. Lee la ficha (${p.ficha_path}) y dime en qué estamos y qué sigue.${insTxt(p)}${usTxt(p)}`,
  hilo: (p, h) => `Proyecto ${p.slug}, sigo el hilo ${h.name}. Lee la ficha y hilos/${h.file}.${insTxt(p)}`,
  nuevo: (p, n, obj) => `Proyecto ${p.slug}, hilo ${n} (nuevo). Lee la ficha (${p.ficha_path}).${insTxt(p)}${obj ? ` Objetivo: ${obj}` : ""}`,
  consolidar: (p) => `Eres la sesión principal del proyecto ${p.slug}. Consolida la ficha (${p.ficha_path}) a partir de sus hilos según la regla 4: máximo ${CFG.limits.ficha.toLocaleString("es-CL")} caracteres, contradicciones a Inconsistencias, borra reservas vencidas y actualiza la tabla Hilos.`,
  condensar: (p, h) => `Proyecto ${p.slug}: el hilo ${h.name} pasa del límite (${h.chars}/${CFG.limits.hilo.toLocaleString("es-CL")} caracteres). Condénsalo sin perder datos literales; el detalle va en "Dónde buscar detalle exacto". (Edición pedida por el usuario: excepción a la regla del escribano.)`,
};

/** Nombre de hilo a partir de un texto libre: minúsculas, números y guiones (máx. 60). */
export const slugHilo = (t) => String(t ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
