// Procesos hijo de los comandos de la config local (resumen de frentes, PPT de Estado).
import { spawn } from "node:child_process";

/** Mata el proceso y sus hijos: en Windows `kill()` solo alcanza a powershell y los nietos (az, node) sobreviven. */
export function matarArbol(p) {
  if (!p) return;
  if (process.platform === "win32" && p.pid) {
    try { spawn("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => p.kill()); return; } catch { /* sigue con kill */ }
  }
  p.kill();
}
