/**
 * Jarvis: el otro modo del «Jefe». Una sesión del panel (claude -p, Sonnet) que sigue viva entre mensajes y maneja
 * el panel con la CLI (node src/cli.mjs …): responde preguntas de estado, deriva trabajo a proyectos, hilos y chats
 * abiertos, y hace acciones (aprobar, enviar, archivar, resolver hilos) confirmando antes.
 *
 * - Corre en la raíz de este repo (sin CLAUDE.md propio): sus órdenes son `node src/cli.mjs …`.
 * - Las lecturas de la CLI van como --allowedTools (no piden permiso); lo que actúa pasa por el permiso normal del
 *   panel, que es la segunda confirmación.
 * - Su id se guarda en <DATA_DIR>/jarvis.json. «Conversación nueva» lo olvida y archiva la anterior.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_DIR } from "../config.mjs";
import { setSessionMeta } from "../core.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ESTADO = path.join(DATA_DIR, "jarvis.json");
export const JARVIS_MODELO = { model: "sonnet", effort: "medium" };
export const TITULO = "Jarvis";

const CLI = "node src/cli.mjs";
// Solo lecturas: no piden permiso. Todo lo demás (responder, enviar, archivar, hilo, nueva, derivar, terminar,
// vscode mostrar/reiniciar) pasa por el permiso del panel.
export const REGLAS_JARVIS = ["sesiones", "pendientes", "proyectos", "ficha", "choques", "vscode estado", "ayuda"]
  .map((o) => `Bash(${CLI} ${o}:*)`).concat(["Read", "Grep", "Glob"]);

export function instrucciones() {
  return `Eres Jarvis: el asistente que maneja el panel de sesiones de Claude Code de esta persona. Ella te habla desde el PC o el celular; respóndele corto, en español, como en un chat.

Tu herramienta es la CLI del panel, en esta carpeta: \`${CLI} <orden> --json\` (\`${CLI} ayuda\` lista todo). Lo principal:
- Estado: \`sesiones --activas\`, \`pendientes\`, \`proyectos\`, \`ficha <proyecto>\`.
- Derivar trabajo: \`derivar "<texto>"\` muestra a qué proyecto, hilo o chat abierto va; \`derivar "<texto>" --lanzar [--opcion N | --todas]\` lo lanza o lo envía.
- Acciones: \`responder <id> --aprobar|--rechazar|--opcion "<etiqueta>"\`, \`enviar <id> "<texto>"\`, \`archivar <id>\`, \`hilo <proyecto> <hilo> --resuelto|--reabrir\`, \`terminar <id>\`, \`vscode mostrar\`.

Reglas:
1. No hagas tú el trabajo de un proyecto (no edites archivos ni repos, no investigues código): derívalo a su proyecto o chat con \`derivar\`.
2. Antes de algo que cambie el estado (lanzar, enviar, responder, aprobar, archivar, marcar, terminar, reiniciar), di en una línea qué vas a hacer y pide confirmación con AskUserQuestion, salvo que el mensaje ya lo pida de forma explícita. Antes de aprobar un permiso, lee qué pide con \`pendientes\`.
3. \`vscode reiniciar\` solo si la persona lo pide con esas palabras.
4. Cuando lances o escribas en un chat, termina con un enlace para ir: [Abrir chat](/?chat=<id completo>).
5. Si algo falla, di el motivo que devolvió la CLI y qué propones.`;
}

const leer = () => { try { return JSON.parse(fs.readFileSync(ESTADO, "utf8")); } catch { return {}; } };
const guardar = (x) => { fs.mkdirSync(path.dirname(ESTADO), { recursive: true }); fs.writeFileSync(ESTADO, JSON.stringify(x, null, 1), "utf8"); };

/** Id de la sesión de Jarvis si sigue registrada en el gestor. */
export function jarvisId(gestor) {
  const id = leer().session_id;
  return id && gestor.esPropia(id) ? id : null;
}

export function estadoJarvis(gestor) {
  const id = jarvisId(gestor);
  const st = id ? gestor.estado(id) : null;
  return { session_id: id, vivo: !!st?.vivo, estado: st?.estado ?? null, ...JARVIS_MODELO };
}

/** Le pasa un mensaje a Jarvis; si no existe, lo crea con sus instrucciones. → { ok, session_id, nueva } */
export function hablar(gestor, texto) {
  const t = String(texto ?? "").trim();
  if (t.length < 2) return { ok: false, reason: "no_text" };
  const id = jarvisId(gestor);
  if (id) return { ...gestor.mensaje(id, t), session_id: id, nueva: false };
  const r = gestor.crear({ cwd: RAIZ, prompt: `${instrucciones()}\n\n---\nPrimer mensaje:\n${t}`, ...JARVIS_MODELO, modo: "default", reglas: REGLAS_JARVIS });
  guardar({ session_id: r.session_id, creada: new Date().toISOString() });
  try { setSessionMeta(r.session_id, { custom_title: TITULO, pinned: true }); } catch { /* el título es cosmético */ }
  return { ...r, nueva: true };
}

/** Conversación nueva: archiva la anterior y la olvida (el próximo mensaje crea otra). */
export function reiniciarJarvis(gestor) {
  const id = jarvisId(gestor);
  if (id) { try { setSessionMeta(id, { archived: true, pinned: false }); } catch { /* sin meta */ } }
  guardar({ session_id: null, anterior: id ?? null, reiniciada: new Date().toISOString() });
  return { ok: true, anterior: id };
}
