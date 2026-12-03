// Voz de Jarvis: funciones puras (sin DOM) para pasar texto a voz y entender lo que se dictó.
// El control del micrófono y los parlantes está en voz-pc.js.

/** Le avisa a Jarvis que el mensaje se dictó y que su respuesta se va a leer en voz alta. */
export const PREFIJO_VOZ = "[por voz: contesta en una o dos frases cortas, sin tablas ni código; se leerá en voz alta]";

const sinTildes = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const limpio = (s) => sinTildes(s).replace(/[¿?¡!.,;:«»"'()]/g, " ").replace(/\s+/g, " ").trim();

// Cómo suele transcribir el navegador «Jarvis» en español.
const DESPERTAR = /^(?:oye\s+|hey\s+|ok\s+)?(?:jarvis|yarvis|jarbis|yarbis|charvis|jarvi|harvis)\b[\s,.:]*/i;

/** «Jarvis, ¿qué me espera?» → «¿qué me espera?». Sin la palabra clave → null. Solo «Jarvis» → "". */
export function despertar(texto) {
  const t = String(texto ?? "").trim();
  const m = sinTildes(t).match(DESPERTAR);
  return m ? t.slice(m[0].length).trim() : null;
}

/**
 * Markdown de Jarvis → texto para leer en voz alta: sin código, tablas ni marcas; los enlaces quedan con su nombre.
 * Si es largo, lee las primeras frases y avisa que el resto está en el chat.
 */
export function paraHablar(md, max = 450) {
  let t = String(md ?? "")
    .replace(/```[\s\S]*?```/g, " (hay código en el chat) ")
    .replace(/^\s*\|.*\|\s*$/gm, "")                  // tablas
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[[^\]]*\]\(\/\?chat=[^)]*\)/g, "")      // el enlace al chat va como botón, no se lee
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\*\*|__|~~|\*/g, "")
    .replace(/_/g, " ")
    .replace(/https?:\/\/\S+/g, "el enlace")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/[ \t]+/g, " ")
    .split(/\n+/).map((l) => l.trim()).filter(Boolean)
    .map((l) => (/[.!?:;…]$/.test(l) ? l : `${l}.`)).join(" ");
  if (t.length <= max) return t;
  const corte = t.slice(0, max);
  const fin = Math.max(corte.lastIndexOf(". "), corte.lastIndexOf("? "), corte.lastIndexOf("! "));
  return `${fin > 80 ? corte.slice(0, fin + 1) : `${corte.replace(/\s+\S*$/, "")}…`} El resto está en el chat.`;
}

const SI = /^(si|sip|dale|ok|okay|okey|ya|claro|hazlo|adelante|aprueba|apruebalo|aprobado|confirmo|confirmado|de acuerdo|perfecto|va|vale|bueno|correcto)\b/;
const NO = /^(no|nop|nones|rechaza|rechazalo|cancela|cancelalo|para|detente|espera|mejor no|todavia no|aun no)\b/;
const ORDINAL = [/\b(primer[ao]?|uno|1)\b/, /\b(segund[ao]|dos|2)\b/, /\b(tercer[ao]?|tres|3)\b/, /\b(cuart[ao]|cuatro|4)\b/];

/**
 * Lo que dijiste → respuesta al pendiente (la forma que acepta POST /api/sesiones/<id>/responder), o null si no
 * quedó claro (entonces se vuelve a preguntar; nunca se adivina).
 * pendiente: { kind: "choice" | "command" | "edit" | "plan" | "tool", questions? }
 */
export function interpretar(dicho, pendiente) {
  const t = limpio(dicho);
  if (!t || !pendiente) return null;
  if (pendiente.kind !== "choice") {
    if (NO.test(t)) return { keys: ["2"], decision: "rechazar" };
    if (SI.test(t)) return { keys: ["1"], decision: "aprobar" };
    return null;
  }
  const q = pendiente.questions?.[0];
  const ops = (q?.options ?? []).map((o) => o.label);
  if (!ops.length || pendiente.questions.length > 1 || q.multiSelect) return null;   // eso se responde en pantalla
  const norm = ops.map(limpio);
  const exacta = norm.findIndex((o) => o === t || t.includes(o));
  if (exacta >= 0) return { options: [ops[exacta]], decision: ops[exacta] };
  const ord = ORDINAL.findIndex((re) => re.test(t));
  if (ord >= 0 && ord < ops.length && /\b(la|el|opcion|numero)\b|^\S+$/.test(t)) return { options: [ops[ord]], decision: ops[ord] };
  // «sí» / «no» contra opciones que empiezan así («Sí, lánzala» / «No, espera»).
  const tipo = NO.test(t) ? NO : SI.test(t) ? SI : null;
  if (tipo) {
    const i = norm.findIndex((o) => tipo.test(o));
    if (i >= 0 && norm.filter((o) => tipo.test(o)).length === 1) return { options: [ops[i]], decision: ops[i] };
  }
  // La primera palabra con contenido de una sola opción.
  const cand = norm.map((o, i) => [i, o.split(" ").filter((w) => w.length > 3)]).filter(([, ws]) => ws.some((w) => t.split(" ").includes(w)));
  return cand.length === 1 ? { options: [ops[cand[0][0]]], decision: ops[cand[0][0]] } : null;
}

/** Lo que Jarvis dice al pedir una decisión. */
export function preguntaHablada(p) {
  if (!p) return "";
  if (p.kind === "choice") {
    const q = p.questions?.[0];
    if (!q || p.questions.length > 1 || q.multiSelect) return "Jarvis te hizo una pregunta con varias partes; respóndela en la pantalla.";
    return `${q.question} ${q.options.map((o, i) => `${i + 1}: ${o.label}.`).join(" ")}`;
  }
  const que = p.kind === "command" ? (p.detail?.description || p.summary) : p.summary;
  return `Necesito tu permiso para: ${paraHablar(que ?? "una acción", 200)} ¿Apruebo?`;
}

/** Enlace a un chat que dejó Jarvis en su respuesta: [Abrir chat](/?chat=<id>) → id. */
export const chatDeRespuesta = (md) => String(md ?? "").match(/\(\/\?chat=([0-9a-f-]{36})\)/i)?.[1] ?? null;
