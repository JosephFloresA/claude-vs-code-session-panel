#!/usr/bin/env node
/**
 * Panel web del monitor de sesiones y de los pseudoproyectos. Escucha en 127.0.0.1; en la red solo si se prende el
 * acceso del celular (lan.mjs: Wi-Fi de casa, apagado por defecto, solo dispositivos emparejados con QR).
 *
 *   node src/dashboard.mjs [--port 7820]
 *   PANEL_CONFIG=<otro config.json> node src/dashboard.mjs     otro perfil (p. ej. un sandbox con su propio puerto)
 *
 * Estructura (cada pieza se puede tocar sin leer las demas):
 *   config.mjs            perfil, puertos, rutas e interruptores (unica fuente)
 *   http/base.mjs         respuestas, cuerpo con limite, token, enrutador
 *   rutas/panel.mjs       HTML, estaticos, /ver, /health, /api/config
 *   rutas/sesiones.mjs    sesiones, actividad, busqueda, git, permisos, teclado
 *   rutas/flujos.mjs      pseudoproyectos, escribano, historial, abrir chats
 *   rutas/lan.mjs, lan.mjs, qr.mjs   panel desde el celular en el Wi-Fi de casa (emparejar con QR)
 *   rutas/jefe.mjs        «Jefe»: un mensaje → proyecto e hilo → sesión del panel (flujos/jefe.mjs)
 *   agente.mjs, motor.mjs sesiones del panel: claude -p manejado sin VS Code (config.cliSessions)
 *   teclado.mjs           enviar/aprobar en pestanas abiertas + auto-aceptar (solo perfil real)
 *   flujos/               modelo (lectura) · cambios (escrituras) · historial (git) · escriba · abrir
 *   core.mjs, actividad.mjs, buscar.mjs, git.mjs, hoy.mjs, permisos.mjs   nucleo de sesiones
 *   workspace.mjs         raices de trabajo (que repo toca cada sesion, que archivos se pueden previsualizar)
 *   integrations/cli.mjs  az / gh opcionales, siempre sin shell
 *   ../test/              npm test
 *
 * Seguridad: toda escritura (POST) exige X-Monitor-Token, un token aleatorio por arranque que solo va dentro del
 * HTML del panel (otra pagina no puede leerlo). Ademas el Host debe ser 127.0.0.1/localhost (anti DNS-rebinding).
 * Normalmente se levanta con scripts/panel.ps1.
 */
import http from "node:http";
import { CLI_SESIONES, CONFIG_FILE, ESCRIBA, PROFILE, PORT, FLUJOS_DIR, VERSION, WORKSPACE_ROOTS, ADO_ORG, panelElevado } from "./config.mjs";
import { openSessionsDb } from "./core.mjs";
import { setMode } from "./permisos.mjs";
import { createRouter, createToken, send } from "./http/base.mjs";
import * as rutasPanel from "./rutas/panel.mjs";
import * as rutasSesiones from "./rutas/sesiones.mjs";
import * as rutasFlujos from "./rutas/flujos.mjs";
import * as rutasLan from "./rutas/lan.mjs";
import * as rutasJefe from "./rutas/jefe.mjs";
import * as rutasPizarra from "./rutas/pizarra.mjs";
import { cerrarLan, configurarLan } from "./lan.mjs";
import { gestor, versionCli } from "./agente.mjs";
import { startAutoAccept } from "./teclado.mjs";
import { startEscriba } from "./flujos/escriba.mjs";
import { startEspacio } from "./espacio/espacio.mjs";
import { startIncognito } from "./incognito.mjs";
import { startHerencia } from "./herencia.mjs";
import { startHistorial } from "./flujos/historial.mjs";

// Crea las tablas una vez al arrancar: las lecturas posteriores son de solo lectura.
openSessionsDb().close();
// Al reiniciar el servidor el modo de aprobacion remota se apaga: nadie aprueba sin el panel abierto.
setMode(false);

const token = createToken();
const router = createRouter({ token });
for (const m of [rutasPanel, rutasSesiones, rutasFlujos, rutasLan, rutasJefe, rutasPizarra]) m.register(router, { token });

const server = http.createServer(async (req, res) => {
  const host = String(req.headers.host ?? "").toLowerCase();
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) { send(res, 421, "text/plain", "host no permitido"); return; }
  await atender(req, res, new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`));
});

/** Enrutador comun del servidor local y del de la red (este ultimo ya valido Host y dispositivo). */
async function atender(req, res, url) {
  try {
    if (!(await router.handle(req, res, url))) send(res, 404, "text/plain", "no encontrado");
  } catch (e) {
    if (!res.headersSent) send(res, 500, "text/plain; charset=utf-8", `error: ${e?.message ?? e}`);
  }
}

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") console.error(`El puerto ${PORT} ya está en uso (¿el panel ya corre?). Usa --port N o "port" en ${CONFIG_FILE}.`);
  else console.error(`No se pudo levantar el servidor: ${e.message}`);
  process.exit(1);
});

// Apagado limpio: deja de aceptar conexiones y sale (la tarea programada o panel.ps1 lo vuelven a levantar).
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { gestor.cerrarTodo(); cerrarLan(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
process.on("unhandledRejection", (e) => console.error(`[${new Date().toISOString()}] promesa rechazada sin manejar:`, e));

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[${new Date().toISOString()}] Claude session panel v${VERSION} (${PROFILE}) en http://127.0.0.1:${PORT}/`);
  console.log(`  config: ${CONFIG_FILE} · proyectos: ${FLUJOS_DIR} · escribano: ${ESCRIBA.on ? ESCRIBA.model : "apagado"}`);
  console.log(`  raices de trabajo: ${WORKSPACE_ROOTS.length ? WORKSPACE_ROOTS.join(", ") : "(automaticas)"} · Azure DevOps: ${ADO_ORG ?? "apagado"}`);
  if (panelElevado()) console.warn("  ATENCION: el panel corre como administrador. Las sesiones claude que abre salen elevadas; «Reiniciar VS Code» lo abre sin elevar. Arráncalo con la tarea programada o desde una consola normal.");
  configurarLan(atender);   // celular en el Wi-Fi de casa, si se prendio en Ajustes › Celular
  startHistorial();    // flujos/ en git: commit por cambio + barrido de ediciones externas cada minuto
  startEscriba();      // mantiene hilos/*.md desde las transcripciones
  startEspacio();      // espacio de trabajo de los chats con el switch prendido
  startAutoAccept();   // solo perfil real
  startHerencia(rutasFlujos.asignarHija);   // «Seguir desde la ficha»: la sesión nueva hereda los atributos de la anterior
  startIncognito({ esPropia: (sid) => CLI_SESIONES.on && gestor.esPropia(sid) });   // borra los chats incógnito al cerrarse
  // Sesiones del panel: el protocolo de claude -p no es una API publica; avisar si el CLI no es el probado.
  if (CLI_SESIONES.on) versionCli().then((v) => {
    if (!v) console.warn("  sesiones del panel: no se pudo leer la version del CLI de Claude");
    else if (v !== CLI_SESIONES.probado) console.warn(`  sesiones del panel: CLI ${v}, probado con ${CLI_SESIONES.probado}; revisa test/agente.test.mjs y una sesion real`);
    else console.log(`  sesiones del panel: CLI ${v} (probado)`);
  });
});
