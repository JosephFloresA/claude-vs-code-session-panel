#!/usr/bin/env node
/**
 * claude-sessions: el panel en la terminal, pensado tambien para que otros chats de Claude lo usen.
 * Todas las ordenes aceptan --json (una sola salida JSON en stdout) y devuelven codigos de salida estables.
 *
 *   claude-sessions [sesiones]             sesiones vivas + cerradas en 12 h (tabla legible)
 *       --md | --json                      Markdown (lo usa /sesiones) o JSON crudo
 *       --hours 48 | --vivas | --activas   ventana de cerradas, solo vivas, solo las que importan ahora
 *       --excluir <id>                     marca esa sesion como "(esta sesion)" (por defecto, la que llama)
 *       --hoy                              resumen del dia por proyecto (PRs, AB#, archivos)
 *   claude-sessions choques <ruta>         ¿otra sesion abierta esta tocando esa ruta o repo? (antes de editar)
 *       --horas N  --excluir <id>          ruta: absoluta, "repo", "repo/carpeta" o "repo/carpeta/archivo"
 *   claude-sessions proyectos              pseudoproyectos: ficha, tamaño, reservas, hilos
 *   claude-sessions ficha <proyecto>       texto de la ficha (con --json: secciones utiles y reservas)
 *   claude-sessions vscode [estado|mostrar|reiniciar]
 *       reiniciar exige --si (corta los turnos en curso); --force reinicia aunque haya una ventana sana
 *   claude-sessions terminar <id>          «Terminar» del panel: guarda el hilo, consolida la ficha y cierra la pestaña
 *       --sin-cerrar                       guarda y consolida sin cerrar la pestaña (necesita el panel corriendo)
 *   claude-sessions pendientes | responder | enviar | archivar | hilo | nueva | derivar
 *                                          actúan sobre el panel en marcha (cli-acciones.mjs; las usa Jarvis)
 *   claude-sessions ayuda
 *
 * Codigos de salida: 0 ok o nada que atender · 1 error · 2 uso incorrecto · 3 hay algo que atender
 * (choques: otra sesion toca la ruta; vscode estado: oculto o fantasma).
 */
import { collectSessions, ago, clip } from "./core.mjs";
import { ACCIONES_CLI, accion } from "./cli-acciones.mjs";

const argv = process.argv.slice(2);
const SUB = new Set(["sesiones", "choques", "proyectos", "ficha", "vscode", "terminar", "ayuda", "help", ...ACCIONES_CLI]);
const sub = SUB.has(argv[0]) ? argv[0] : argv.includes("--help") || argv.includes("-h") ? "ayuda" : "sesiones";
const args = SUB.has(argv[0]) ? argv.slice(1) : argv;
const flag = (f) => args.includes(f);
const val = (f) => {
  const i = args.indexOf(f);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v && !v.startsWith("--") ? v : undefined;
};
// Posicionales: lo que no es una opcion ni el valor de una opcion con valor.
const CON_VALOR = new Set(["--hours", "--horas", "--excluir", "--opcion", "--cwd", "--model", "--effort", "--modo"]);
const pos = args.filter((a, i) => !a.startsWith("--") && !CON_VALOR.has(args[i - 1]));
const JSON_OUT = flag("--json");
const yoId = val("--excluir") ?? process.env.CLAUDE_CODE_SESSION_ID ?? process.env.CLAUDE_SESSION_ID ?? null;

const out = (obj, text, code = 0) => {
  process.stdout.write(JSON_OUT ? JSON.stringify(obj, null, 2) + "\n" : text.endsWith("\n") ? text : text + "\n");
  process.exit(code);
};
const fail = (code, reason, text) => out({ ok: false, reason }, text ?? `error: ${reason}`, code);

switch (sub) {
  case "ayuda": case "help": ayuda(); break;
  case "choques": await choques(); break;
  case "proyectos": await proyectos(); break;
  case "ficha": await ficha(); break;
  case "vscode": await vscode(); break;
  case "terminar": await terminar(); break;
  default: if (ACCIONES_CLI.includes(sub)) await accion(sub, { pos, flag, val, out, fail }); else sesiones();
}

function ayuda() {
  process.stdout.write(`claude-sessions: el panel de sesiones en la terminal (todas las ordenes aceptan --json)

  sesiones [--md|--json] [--hours N] [--vivas|--activas] [--hoy]   sesiones de Claude Code
  choques <ruta> [--horas N] [--excluir <id>]                      ¿otra sesion abierta toca esa ruta o repo?
  proyectos                                                         pseudoproyectos (fichas, reservas, hilos)
  ficha <proyecto>                                                  texto de la ficha
  vscode [estado|mostrar|reiniciar --si [--force]]                  VS Code oculto o «fantasma»
  terminar <id> [--sin-cerrar]                                      «Terminar» del panel (necesita el panel corriendo)

Acciones sobre el panel en marcha:
  pendientes                                                        permisos y preguntas que esperan decisión
  responder <id> --aprobar | --rechazar | --opcion "<etiqueta>"     responde un permiso o una pregunta
  enviar <id> <texto…>                                              escribe en un chat abierto (panel o VS Code)
  archivar <id> [--no]                                              archiva o desarchiva un chat
  hilo <proyecto> <hilo> --resuelto | --reabrir                     marca un hilo
  nueva <texto…> --cwd <dir> [--model m] [--effort e] [--modo m]    sesión del panel (CLI)
  derivar <texto…> [--lanzar [--opcion N | --todas]]                el Jefe: a qué proyecto/hilo/chat va; --lanzar lo lanza

Salida: 0 ok · 1 error · 2 uso incorrecto · 3 hay algo que atender (choque, VS Code oculto)
`);
  process.exit(0);
}

// ---------------- choques ----------------
async function choques() {
  const { detectarChoques, quienEdita } = await import("./choques.mjs");
  const ruta = pos[0];
  if (!ruta) fail(2, "falta_ruta", "uso: claude-sessions choques <ruta> [--horas N] [--excluir <id>]");
  const horas = Number(val("--horas")) || undefined;
  const sessions = collectSessions({ hours: 48 }).sessions;
  const otras = quienEdita(sessions, ruta, { horas, excluir: yoId });
  // Choques ya existentes entre otras sesiones (no cuenta el que solo incluye a quien pregunta).
  const choquesRuta = detectarChoques(sessions, { ruta, horas });
  const libre = !otras.length && !choquesRuta.length;
  const lines = [];
  if (libre) lines.push(`libre: ninguna otra sesión abierta tocó ${ruta}${horas ? ` en ${horas} h` : ""}`);
  for (const s of otras) {
    lines.push(`${s.nivel === "archivo" ? "ARCHIVO" : "repo   "}  ${s.title}  [${s.session_id.slice(0, 8)}] ${s.state}${s.git_branch ? `  rama ${s.git_branch}` : ""}`);
    if (s.archivos.length) lines.push(`         ${s.archivos.join(", ")}`);
  }
  for (const c of choquesRuta) {
    lines.push(`choque ${c.nivel}: ${c.file ?? c.repo} entre ${c.sesiones.map((s) => `${s.title} [${s.session_id.slice(0, 8)}]`).join(", ")}`);
  }
  out({ ok: true, ruta, libre, excluida: yoId, otras, choques: choquesRuta }, lines.join("\n"), libre ? 0 : 3);
}

// ---------------- proyectos y ficha ----------------
async function proyectos() {
  const { listFlujos } = await import("./flujos/modelo.mjs");
  const ps = listFlujos([]).projects.map((p) => ({
    slug: p.slug, title: p.title, updated: p.updated, ficha_chars: p.ficha_chars, ficha_over: p.ficha_over,
    reservas: p.reservas.map((r) => ({ hilo: r.hilo, target: r.target, motivo: r.motivo, at: r.at, vencida: r.stale })),
    hilos: p.hilos.map((h) => ({ name: h.name, estado: h.estado, chars: h.chars, over: h.over })),
  }));
  const text = ps.map((p) => `${p.slug.padEnd(34)} ${String(p.ficha_chars).padStart(5)} car${p.ficha_over ? " (pasada)" : ""}  ${p.hilos.length} hilos` +
    `${p.reservas.length ? `  ${p.reservas.length} reserva(s)` : ""}  ${p.updated ?? ""}`).join("\n");
  out({ ok: true, proyectos: ps }, text || "sin proyectos");
}

async function ficha() {
  const { listFlujos } = await import("./flujos/modelo.mjs");
  const slug = pos[0];
  if (!slug) fail(2, "falta_proyecto", "uso: claude-sessions ficha <proyecto>");
  const p = listFlujos([]).projects.find((x) => x.slug.toLowerCase() === slug.toLowerCase());
  if (!p) fail(1, "no_existe", `no existe el proyecto «${slug}» (claude-sessions proyectos)`);
  out({ ok: true, slug: p.slug, title: p.title, updated: p.updated, path: p.ficha_path, chars: p.ficha_chars, over: p.ficha_over,
    bloqueos: p.bloqueos, inconsistencias: p.inconsistencias, proximos: p.proximos,
    reservas: p.reservas.map((r) => ({ raw: r.raw, hilo: r.hilo, target: r.target, at: r.at, vencida: r.stale })),
    hilos: p.hilos.map((h) => ({ name: h.name, estado: h.estado, file: h.file, chars: h.chars })), markdown: p.markdown }, p.markdown);
}

// ---------------- vscode ----------------
async function vscode() {
  const V = await import("./vscode.mjs");
  const accion = pos[0] ?? "estado";
  if (!["estado", "mostrar", "reiniciar"].includes(accion)) fail(2, "accion", "uso: claude-sessions vscode [estado|mostrar|reiniciar --si [--force]]");
  if (!V.VSCODE_ON) fail(1, "solo_windows", "solo funciona en Windows");
  if (accion === "reiniciar" && !flag("--si")) {
    fail(2, "confirmar", "reiniciar cierra todos los procesos de VS Code y corta los turnos en curso de Claude: agrega --si para confirmarlo");
  }
  const r = accion === "estado" ? await V.estadoVscode() : accion === "mostrar" ? await V.mostrarVscode() : await V.reiniciarVscode({ force: flag("--force") });
  if (r.reason === "script_error") fail(1, "script_error", `error: ${r.detail}`);
  const ventanas = (r.ventanas ?? []).map((w) => `  ${w.sana ? "ok " : "!! "} ${w.titulo}${w.sana ? "" : `  (${[!w.visible && "oculta", w.minimizada && "minimizada", w.fuera_pantalla && "fuera de pantalla", w.cloaked && "otro escritorio"].filter(Boolean).join(", ")})`}`);
  const head = accion === "estado" ? r.texto
    : r.reason === "ya_visible" ? "VS Code ya estaba visible: no se tocó"
    : r.ok ? (accion === "mostrar" ? `VS Code a la vista${r.hechos?.length ? ` (${r.hechos.join(", ")})` : ""}` : `VS Code reiniciado (${r.cerrados ?? 0} procesos cerrados)`)
    : `no se pudo: ${r.reason}${r.reason === "sana" ? " (hay una ventana visible; usa --force para reiniciarlo igual)" : ""}`;
  const sug = accion === "estado" && r.sugerencia ? `sugerencia: claude-sessions vscode ${r.sugerencia}${r.sugerencia === "reiniciar" ? " --si" : ""}` : "";
  const code = accion === "estado" ? (r.diagnostico === "ok" || r.diagnostico === "sin_vscode" ? 0 : 3) : r.ok ? 0 : 1;
  out(r, [head, `${r.procesos ?? 0} procesos Code.exe`, ...ventanas, sug].filter(Boolean).join("\n"), code);
}

// ---------------- terminar (via el panel en marcha) ----------------
async function terminar() {
  const id = pos[0];
  if (!id || !/^[0-9a-f-]{8,36}$/i.test(id)) fail(2, "falta_id", "uso: claude-sessions terminar <id de sesion> [--sin-cerrar]");
  const s = collectSessions({ hours: 72 }).sessions.find((x) => x.session_id.toLowerCase().startsWith(id.toLowerCase()));
  if (!s) fail(1, "no_encontrada", `no encontré la sesión ${id}`);
  const { PORT } = await import("./config.mjs");
  const base = `http://127.0.0.1:${PORT}`;
  let r;
  try {
    // El token de escritura va dentro del HTML del panel (solo se sirve en 127.0.0.1; lo mismo hace static/token.js).
    const html = await (await fetch(`${base}/`, { cache: "no-store" })).text();
    const token = html.match(/name="monitor-token"\s+content="([0-9a-f]+)"/i)?.[1];
    if (!token) fail(1, "sin_token", "el panel respondió sin token");
    const res = await fetch(`${base}/api/flujos/sesion/terminar`, { method: "POST",
      headers: { "content-type": "application/json", "x-monitor-token": token },
      body: JSON.stringify({ session: s.session_id, cerrar: !flag("--sin-cerrar") }) });
    r = await res.json();
  } catch (e) {
    fail(1, "panel_caido", `el panel no responde en ${base} (${e.cause?.code ?? e.message})`);
  }
  out({ ...r, session_id: s.session_id, title: s.title },
    r.ok ? `«${s.title}»: terminando en segundo plano (avance: GET ${base}/api/flujos/sesion/${s.session_id}/terminar)` : `no se pudo: ${r.reason ?? r.error}`,
    r.ok ? 0 : 1);
}

// ---------------- sesiones (orden por defecto, la de siempre) ----------------
function sesiones() {
  const hours = Number(val("--hours")) || 12;
  const exclude = yoId;

  if (flag("--hoy")) {
    import("./hoy.mjs").then(({ dailyMarkdown }) => { process.stdout.write(dailyMarkdown()); process.exit(0); });
    return;
  }

  const data = collectSessions({ hours });
  let rows = data.sessions;
  if (flag("--vivas")) rows = rows.filter((r) => r.state !== "cerrada");
  if (flag("--activas")) rows = rows.filter((r) => !["cerrada", "vacia", "en_pausa"].includes(r.state));

  const ICON = {
    necesita_input: "🔴 necesita tu input",
    esperando: "🟡 esperando tu respuesta",
    trabajando: "🔵 trabajando",
    monitoreando: "👁 monitoreando subagentes o un comando",
    en_pausa: "💤 en pausa",
    vacia: "⚪ abierta sin uso",
    cerrada: "⚫ cerrada",
  };

  if (JSON_OUT) {
    process.stdout.write(JSON.stringify({ ...data, sessions: rows }, null, 2) + "\n");
    process.exit(0);
  }

  const counts = rows.reduce((a, r) => ((a[r.state] = (a[r.state] ?? 0) + 1), a), {});
  const resumen = Object.entries(ICON)
    .filter(([k]) => counts[k])
    .map(([k, v]) => `${counts[k]} ${v.split(" ").slice(1).join(" ")}`)
    .join(" · ");

  const proyecto = (r) => (r.repos.length ? r.repos.join(", ") : r.workspace ?? "—");
  const yo = (r) => (exclude && r.session_id.startsWith(exclude) ? " (esta sesión)" : "");
  const q = (r) => (r.unseen ? " 🔵 sin ver" : "") + (r.asks_question ? " ❓" : "");
  const unseenCount = rows.filter((r) => r.unseen).length;
  const tick = "`";

  if (flag("--md")) {
    const o = [];
    o.push(`**${rows.length} sesiones** — ${resumen || "ninguna"}${unseenCount ? ` · **${unseenCount} terminaron y no las has visto**` : ""}  `);
    o.push(`_Generado ${new Date(data.generated_at).toLocaleString("es-CL")}. ❓ = terminó con una pregunta para ti. El título abre la conversación en VS Code._`);
    o.push("");
    o.push("| Estado | Tema | Proyecto | Último pedido | Actividad |");
    o.push("|---|---|---|---|---|");
    for (const r of rows) {
      const extra = r.state === "trabajando" && r.turn_started_at ? ` (turno ${ago(r.turn_started_at)})` : "";
      o.push(`| ${ICON[r.state]}${extra}${q(r)} | **[${esc(r.title)}](${r.open_url})**${yo(r)} ${tick}${r.short_id}${tick} | ${esc(proyecto(r))} | ${esc(clip(r.last_prompt, 110) ?? "—")} | hace ${ago(r.last_activity)} |`);
    }
    const urgentes = rows.filter((r) => r.state === "necesita_input" || r.state === "esperando" || r.unseen)
      .sort((a, b) => Number(b.state === "necesita_input") - Number(a.state === "necesita_input") || Number(b.unseen) - Number(a.unseen));
    if (urgentes.length) {
      o.push("");
      o.push("### Pendientes de ti");
      for (const r of urgentes) {
        const tag = r.state === "necesita_input" ? "🔴" : r.unseen ? "🔵 sin ver" : r.asks_question ? "❓" : "🟡";
        o.push(`- ${tag} **[${esc(r.title)}](${r.open_url})** ${tick}${r.short_id}${tick}: ${esc(r.needs_input_detail ?? clip(r.last_response, 220) ?? "—")}`);
      }
    }
    const conflicted = rows.filter((r) => r.conflicts.length && r.state !== "cerrada");
    if (conflicted.length) {
      o.push("");
      o.push("### ⚠ Sesiones que editaron los mismos archivos");
      for (const r of conflicted) {
        for (const c of r.conflicts) o.push(`- **${esc(r.title)}** y ${c.with.map((w) => `**${esc(w.title)}**`).join(", ")}: ${tick}${c.file}${tick}`);
      }
    }
    const llenas = rows.filter((r) => r.state !== "cerrada" && (r.context_pct ?? 0) >= 85);
    if (llenas.length) {
      o.push("");
      o.push(`_Contexto casi lleno (≥85 %, pronto se compacta): ${llenas.map((r) => `${esc(r.title)} ${r.context_pct} %`).join(" · ")}_`);
    }
    if (data.archived_count) o.push(`\n_${data.archived_count} archivadas ocultas._`);
    process.stdout.write(o.join("\n") + "\n");
    process.exit(0);
  }

  console.log(`${rows.length} sesiones — ${resumen || "ninguna"}\n`);
  for (const r of rows) {
    console.log(`${ICON[r.state]}${q(r)}  ${r.title}${yo(r)}  [${r.short_id}]`);
    console.log(`   proyecto: ${proyecto(r)}   actividad: hace ${ago(r.last_activity)}${r.pid ? `   pid ${r.pid}` : ""}`);
    if (r.last_prompt) console.log(`   tú:      ${clip(r.last_prompt, 140)}`);
    const resp = r.needs_input_detail ?? r.last_response;
    if (resp) console.log(`   claude:  ${clip(resp, 140)}`);
    console.log(`   abrir:   ${r.open_url}`);
    console.log("");
  }
}

function esc(s) {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
}
