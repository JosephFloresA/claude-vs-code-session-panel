/**
 * VS Code «fantasma» u oculto: diagnostico, traer las ventanas a la vista y reiniciar (src/vscode.ps1).
 * Lo usan el boton «VS Code» del panel (rutas/panel.mjs) y la CLI (`claude-sessions vscode`).
 *
 * Diagnosticos (diagnosticar):
 *   sin_vscode      no hay ningun Code.exe
 *   ok              hay al menos una ventana visible, en pantalla y sin minimizar
 *   minimizada      todas las ventanas estan minimizadas          → «Mostrar» la resuelve
 *   oculta          hay ventanas, pero ocultas o fuera de pantalla → «Mostrar» suele resolverla
 *   otro_escritorio la ventana esta en otro escritorio virtual (Win+Tab); «Mostrar» no la mueve
 *   fantasma        hay procesos y ninguna ventana                 → solo «Reiniciar»
 * Ver docs/problemas-conocidos.md.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { VSCODE } from "./config.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const execFileP = promisify(execFile);
export const VSCODE_ON = process.platform === "win32";

const LABEL = {
  sin_vscode: "VS Code no está abierto",
  ok: "VS Code está visible",
  minimizada: "VS Code está minimizado",
  oculta: "VS Code tiene ventanas, pero están ocultas o fuera de la pantalla",
  otro_escritorio: "La ventana de VS Code está en otro escritorio virtual (Win+Tab)",
  fantasma: "VS Code «fantasma»: hay procesos vivos y ninguna ventana",
};

const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);

/** Diagnostico a partir del estado crudo de vscode.ps1 (funcion pura: tiene pruebas). */
export function diagnosticar(raw) {
  const ventanas = arr(raw?.ventanas);
  const procesos = Number(raw?.procesos ?? 0);
  const sana = (w) => w.visible && !w.minimizada && !w.cloaked && !w.fuera_pantalla;
  let diag;
  if (!procesos) diag = "sin_vscode";
  else if (!ventanas.length) diag = "fantasma";
  else if (ventanas.some(sana)) diag = "ok";
  else if (ventanas.every((w) => w.cloaked)) diag = "otro_escritorio";
  else if (ventanas.every((w) => w.minimizada || w.cloaked)) diag = "minimizada";
  else diag = "oculta";
  return {
    diagnostico: diag,
    texto: LABEL[diag],
    procesos,
    ventanas: ventanas.map((w) => ({ titulo: w.titulo, pid: w.pid, visible: !!w.visible, minimizada: !!w.minimizada,
      fuera_pantalla: !!w.fuera_pantalla, cloaked: !!w.cloaked, sana: !!sana(w) })),
    // Que conviene hacer: mostrar primero (no corta nada); reiniciar solo si no hay ventana que rescatar.
    sugerencia: diag === "ok" || diag === "sin_vscode" ? null : diag === "fantasma" ? "reiniciar" : "mostrar",
  };
}

async function runVs(accion, { force = false, timeout = 15000 } = {}) {
  if (!VSCODE_ON) return { ok: false, reason: "solo_windows" };
  const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(here, "vscode.ps1"), "-Accion", accion];
  if (VSCODE.exe && path.isAbsolute(VSCODE.exe)) args.push("-Exe", VSCODE.exe);
  if (force) args.push("-Force");
  try {
    const { stdout } = await execFileP("powershell.exe", args, { timeout, windowsHide: true });
    return JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
  } catch (e) {
    return { ok: false, reason: "script_error", detail: String(e?.message ?? e).slice(0, 300) };
  }
}

const conDiag = (raw) => (raw?.ventanas !== undefined || raw?.procesos !== undefined
  ? { ...raw, ...diagnosticar(raw) } : raw);

/** Estado actual: procesos, ventanas y diagnostico. */
export async function estadoVscode() {
  return conDiag(await runVs("Estado"));
}

/** Muestra, restaura y mete en pantalla las ventanas de VS Code; trae la primera al frente. */
export async function mostrarVscode() {
  return conDiag(await runVs("Mostrar"));
}

/**
 * Cierra todos los Code.exe y abre VS Code de nuevo. Se niega (reason «sana») si hay una ventana sana, salvo force.
 * Corta los turnos en curso de las sesiones de Claude Code abiertas en VS Code: quien llama debe confirmarlo.
 */
export async function reiniciarVscode({ force = false } = {}) {
  return conDiag(await runVs("Reiniciar", { force, timeout: 45000 }));
}
