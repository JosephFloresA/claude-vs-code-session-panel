/**
 * Aprendizajes del escribano: lo que una conversación deja para cualquier chat futuro del proyecto.
 *
 *  - «No repetir» (ficha.md): errores e intentos fallidos de la sesión PRINCIPAL (sin hilo). Los chats con hilo ya los
 *    guardan en «Errores y lo que se probó» de su hilo; aquí se cubre el hueco de la principal, que antes solo llegaba a
 *    la ficha al pulsar «Terminar».
 *  - «Reglas aprendidas» (instrucciones.md): reglas que el USUARIO dijo explícitamente («siempre…», «no toques…»,
 *    «usa X», «no, eso no») y que valen más allá de la tarea del momento. Solo se AGREGAN líneas a esa sección; el resto
 *    de instrucciones.md (lo escrito a mano) no se toca.
 *
 * Este módulo es puro (sin modelo ni disco): arma el prompt, interpreta la respuesta y aplica los cambios al texto.
 * La llamada a Haiku, el turno y la escritura con actor «escriba» viven en escriba.mjs.
 */

export const MAX_NO_REPETIR = 6;
export const MAX_REGLAS_POR_PASADA = 5;
export const SECCION_REGLAS = "Reglas aprendidas";

export const APRENDIZAJES_SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Lees lo nuevo de una conversacion entre el usuario y Claude Code y extraes solo dos cosas: errores que no hay que repetir y reglas de trabajo que el usuario dijo explicitamente. Escribes en espanol, conciso, con datos literales. Nunca inventas ni deduces. Respondes solo JSON.`;

const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/\(\s*\[?\d{4}-\d{2}-\d{2}[^)]*\)\s*$/, "").replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();

/** Límites de una sección «## <nombre…>» (comparación sin tildes ni mayúsculas) o null. */
export function seccionMd(md, nombre) {
  const lines = String(md ?? "").replace(/\r/g, "").split("\n");
  const key = norm(nombre);
  const i = lines.findIndex((l) => /^##\s+/.test(l) && norm(l.replace(/^##\s+/, "")).startsWith(key));
  if (i < 0) return null;
  let j = i + 1; while (j < lines.length && !/^##\s+/.test(lines[j])) j++;
  return { i, j, lines };
}

/** Viñetas («- …») de una sección. */
export function vinetas(md, nombre) {
  const s = seccionMd(md, nombre);
  if (!s) return [];
  return s.lines.slice(s.i + 1, s.j).filter((l) => /^\s*[-*]\s+\S/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, "").trim());
}

export function buildAprendizajesPrompt({ project, sid, principal, noRepetir = [], reglas = [], texto, fecha }) {
  return `Proyecto: ${project} · Chat: ${String(sid ?? "").slice(0, 8)} · ${principal ? "Sesion principal (sin hilo)" : "Chat de un hilo"} · Fecha: ${fecha}

Responde SOLO con un objeto JSON, sin texto ni bloque de codigo:
{"no_repetir": ${principal ? "[...] o null" : "null"}, "reglas_nuevas": [...]}
Si no hay nada que cambiar, responde exactamente: SIN_CAMBIOS

no_repetir${principal ? "" : " (en este chat va SIEMPRE null: sus errores ya los guarda su hilo)"}:
- La lista COMPLETA y actualizada (maximo ${MAX_NO_REPETIR} lineas): las actuales mas los errores nuevos de la conversacion.
- Un error vale si otra sesion del proyecto podria repetirlo: comandos que fallaron, enfoques descartados, correcciones del usuario ("no, eso no"), limites encontrados.
- Formato de cada linea: "<que evitar o hacer> (por que; [AAAA-MM-DD])". Usa la fecha del error.
- No borres una linea porque se resolvio; fusiona las del mismo problema. Si sobran, quita las menos utiles.
- null si la conversacion no trae errores nuevos.

reglas_nuevas:
- SOLO reglas que el USUARIO dijo explicitamente y que valen para trabajos futuros del proyecto: "siempre...", "nunca...", "de ahora en adelante...", "no toques...", "usa X en vez de Y", o una correccion de como trabajar.
- No cuentan: pedidos de la tarea del momento, decisiones de diseno puntuales, cosas que propuso Claude y el usuario solo acepto, ni lo que ya esta en las reglas actuales.
- Una linea cada una, en imperativo, cercana a las palabras del usuario, maximo 200 caracteres. Maximo ${MAX_REGLAS_POR_PASADA}.
- [] si no hay.

<no_repetir_actual>
${principal ? (noRepetir.length ? noRepetir.map((l) => `- ${l}`).join("\n") : "(vacio)") : "(no aplica)"}
</no_repetir_actual>

<reglas_actuales>
${reglas.length ? reglas.map((l) => `- ${l}`).join("\n") : "(vacio)"}
</reglas_actuales>

<conversacion_nueva>
${String(texto ?? "").trim()}
</conversacion_nueva>`;
}

/** Interpreta la respuesta del modelo. Devuelve { ok, sin_cambios?, no_repetir: string[]|null, reglas: string[] }. */
export function parseAprendizajes(raw) {
  const t = String(raw ?? "").trim();
  if (t === "SIN_CAMBIOS") return { ok: true, sin_cambios: true, no_repetir: null, reglas: [] };
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return { ok: false, reason: "sin_json" };
  let j; try { j = JSON.parse(t.slice(a, b + 1)); } catch { return { ok: false, reason: "json_invalido" }; }
  const limpia = (x) => String(x ?? "").replace(/\s+/g, " ").replace(/^[-*]\s+/, "").trim();
  const lista = (v, max, largo) => (Array.isArray(v) ? v.map(limpia).filter((s) => s.length >= 8 && s.length <= largo) : []).slice(0, max);
  const no_repetir = Array.isArray(j.no_repetir) ? lista(j.no_repetir, MAX_NO_REPETIR, 400) : null;
  const reglas = lista(j.reglas_nuevas, MAX_REGLAS_POR_PASADA, 240);
  return { ok: true, sin_cambios: !reglas.length && no_repetir === null, no_repetir, reglas };
}

/** Reemplaza (o crea antes de «## Hilos», o al final) la sección «## No repetir» de la ficha. null si no cambia. */
export function aplicarNoRepetir(ficha, lineas) {
  if (!Array.isArray(lineas)) return null;
  const md = String(ficha ?? "").replace(/\r/g, "");
  const actuales = vinetas(md, "No repetir");
  if (actuales.length === lineas.length && actuales.every((l, k) => norm(l) === norm(lineas[k]))) return null;
  const cuerpo = lineas.length ? lineas.map((l) => `- ${l}`) : ["- (vacío)"];
  const s = seccionMd(md, "No repetir");
  if (s) {
    const lines = s.lines.slice();
    lines.splice(s.i + 1, s.j - s.i - 1, ...cuerpo, "");
    return lines.join("\n");
  }
  if (!lineas.length) return null;
  const h = seccionMd(md, "Hilos");
  const bloque = ["## No repetir", ...cuerpo, ""];
  if (h) { const lines = h.lines.slice(); lines.splice(h.i, 0, ...bloque); return lines.join("\n"); }
  return `${md.replace(/\s*$/, "")}\n\n${bloque.join("\n")}`;
}

/**
 * Agrega reglas a «## Reglas aprendidas» de instrucciones.md (la crea, y crea el archivo, si falta). No duplica lo que
 * ya diga el archivo en cualquier parte. Devuelve { text, agregadas } o null si no hay nada nuevo o se pasaría de max.
 */
export function aplicarReglas(instr, reglas, { project, fecha, sid = "", max = 16000 } = {}) {
  const md = String(instr ?? "").replace(/\r/g, "");
  const existentes = new Set(md.split("\n").map((l) => norm(l.replace(/^\s*[-*]\s+/, ""))).filter(Boolean));
  const nuevas = [];
  for (const r of reglas ?? []) { const k = norm(r); if (k && !existentes.has(k)) { existentes.add(k); nuevas.push(r); } }
  if (!nuevas.length) return null;
  const marca = `([${fecha}]${sid ? `, chat ${String(sid).slice(0, 8)}` : ""})`;
  const lineas = nuevas.map((r) => `- ${r.replace(/\s*\(\s*\[?\d{4}-\d{2}-\d{2}[^)]*\)\s*$/, "")} ${marca}`);
  const nota = "> Las agrega el escribano con lo que dijiste explícitamente en los chats. Edítalas o bórralas desde la tarjeta.";
  let text;
  const s = seccionMd(md, SECCION_REGLAS);
  if (s) {
    const lines = s.lines.slice();
    let k = s.j; while (k > s.i + 1 && !lines[k - 1].trim()) k--;
    lines.splice(k, 0, ...lineas);
    text = lines.join("\n");
  } else if (md.trim()) {
    text = `${md.replace(/\s*$/, "")}\n\n## ${SECCION_REGLAS}\n${nota}\n\n${lineas.join("\n")}\n`;
  } else {
    text = `# Instrucciones · ${project}\n\n## ${SECCION_REGLAS}\n${nota}\n\n${lineas.join("\n")}\n`;
  }
  if (!text.endsWith("\n")) text += "\n";
  if (text.length > max) return null;
  return { text, agregadas: nuevas.length };
}

// ---------- «Proponer»: borrador de instrucciones.md para proyectos que ya existen ----------
export const PROPONER_SYSTEM = `Eres el escribano de un pseudoproyecto de trabajo. Redactas las INSTRUCCIONES del proyecto: reglas fijas que todo chat nuevo debe seguir. Escribes en espanol, conciso, con datos literales. Nunca inventas: solo reglas que se desprenden claramente de los textos.`;

export function buildProponerPrompt({ project, ficha, hilos = [], actual = "", max = 16000 }) {
  const lim = Math.min(3000, max - 500);
  return `Proyecto: ${project}

Redacta instrucciones.md: las reglas fijas del proyecto (convenciones, rutas y repos, que no tocar, como probar, como entregar). NO es el estado del proyecto (eso es la ficha): nada de pendientes, avances ni fechas de trabajo.

REGLAS
1. Responde SOLO con el markdown, sin bloque de codigo. Empieza con "# Instrucciones · ${project}".
2. Secciones sugeridas (omite las vacias): "## Contexto" (2-3 lineas: que es y donde vive), "## Convenciones", "## No tocar", "## Como probar", "## Entregas".
3. Una viñeta por regla, en imperativo. Copia literal rutas, comandos, ramas y nombres.
4. Usa solo lo que dicen los textos: decisiones vigentes, "No repetir", errores de los hilos, reglas que el usuario dio. Si algo no esta claro, no lo pongas.
4b. Cada viñeta le dice a un chat nuevo QUE HACER o QUE EVITAR al trabajar en el proyecto. NO describas funciones del sistema ("el panel hace X"), ni bloqueos, bugs abiertos o pendientes (eso es estado: va en la ficha). "No tocar" es solo lo que no se debe modificar (archivos, ramas, tablas, config). Mejor 10 reglas utiles que 30 descripciones.
5. Si ya hay instrucciones, conservalas (incluida "## ${SECCION_REGLAS}" tal cual) y agrega lo que falte sin duplicar.
6. Maximo ${lim} caracteres.

<instrucciones_actuales>
${String(actual ?? "").trim() || "(vacio)"}
</instrucciones_actuales>

<ficha>
${String(ficha ?? "").trim()}
</ficha>
${hilos.map((h) => `\n<hilo nombre="${h.nombre}">\n${String(h.texto ?? "").trim().slice(0, 6000)}\n</hilo>`).join("\n")}`;
}

export function limpiarPropuesta(raw, project) {
  let s = String(raw ?? "").trim().replace(/^```(?:markdown|md)?\s*\n/, "").replace(/\n```\s*$/, "").trim();
  const k = s.indexOf("# Instrucciones");
  if (k > 0) s = s.slice(k);
  if (!s.startsWith("# ")) s = `# Instrucciones · ${project}\n\n${s}`;
  return `${s}\n`;
}
