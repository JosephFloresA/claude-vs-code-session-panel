# Problemas conocidos

## VS Code «fantasma»: la ventana desaparece y los procesos siguen vivos

**Síntoma.** La ventana de VS Code se cierra o desaparece (no está en la barra de tareas), pero en el Administrador de
tareas siguen corriendo muchos `Code.exe`. Abrir VS Code de nuevo no muestra ninguna ventana, porque el proceso vivo
se queda con el «candado» de instancia única. El panel sigue mostrando las sesiones (sus procesos `claude` siguen
vivos), pero enviar o aprobar falla con `title_mismatch` o `no_vscode`.

**Cómo salir.** Botón **VS Code** de la barra del panel. Diagnostica el caso (minimizado, oculto, fuera de pantalla,
en otro escritorio virtual o «fantasma») y ofrece:

- **Traer al frente**: hace visibles, restaura y mete en pantalla las ventanas de VS Code. No corta nada.
- **Reiniciar VS Code**: cierra todos los `Code.exe` y lo abre de nuevo. Avisa qué sesiones están trabajando (su turno
  se corta) y pide confirmar.

Sin el panel:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\reiniciar-vscode.ps1            # reiniciar
powershell -ExecutionPolicy Bypass -File scripts\reiniciar-vscode.ps1 -Mostrar   # solo traer al frente
node src\cli.mjs vscode estado                                                   # diagnostico
```

Reiniciar cierra todos los `Code.exe` **solo si no hay una ventana sana** (visible, en pantalla y sin minimizar;
`-Force` lo hace igual) y vuelve a abrir VS Code. Las conversaciones de Claude
Code se retoman desde su historial. Equivale a forzar el cierre de la tarea en el Administrador de tareas.

**Qué se sabe (medido el 2026-11-26 en una VM con Windows 11 limpio).**

| Hora | Hecho |
|---|---|
| 16:24–16:26 y 16:39–16:41 | El panel intentó aprobar y enviar. Cada intento abre enlaces `vscode://…`, y cada enlace lanza un `Code.exe` nuevo que entrega el enlace a la instancia abierta (en `%APPDATA%\Code\logs` queda una carpeta vacía por cada uno: 11 en total). Cuando no encontraba la pestaña, reintentaba cada ~1,2 s durante todo el intento. |
| 16:41 | Último envío: encontró la ventana, pero sin el atajo `Ctrl+Alt+Shift+F9` configurado el texto no llegó al chat (`not_confirmed`). |
| 16:41–16:46 | La ventana original desapareció. A las 16:46 no había ningún VS Code en la barra de tareas. |
| 16:50:11 | Arrancó una instancia principal nueva de VS Code (todos los `Code.exe` tienen esa hora y hay un `main.log` nuevo), con su ventana. |

Además, los enlaces repetidos abrieron varias pestañas «Claude Code» vacías en VS Code.

> Ojo al diagnosticar por SSH o desde un servicio: Windows no deja ver las ventanas de otra sesión, así que ahí
> `Get-Process Code` muestra `MainWindowHandle = 0` aunque la ventana exista. Hay que mirarlo desde el escritorio (una
> tarea programada interactiva) o con una captura de pantalla.

**Causa.** No confirmada. Ningún script del panel oculta ni cierra ventanas (solo restauran y traen al frente) ni manda
`Alt+F4`, `Ctrl+W` o `Esc`. El mismo síntoma también le ocurre a la persona usuaria sin pruebas de por medio. Hipótesis:

1. Un fallo de VS Code o de Electron (proceso de render o GPU), independiente del panel.
2. La ráfaga de `Code.exe` lanzados por enlaces `vscode://` mientras la instancia principal está ocupada.
3. **Forzar el frente sobre VS Code** (`AttachThreadInput` + `BringWindowToTop` + `ShowWindow(SW_SHOW)` +
   `SetForegroundWindow`). Dato del 2026-11-29: la primera versión de «Traer al frente» hizo eso sobre un VS Code que
   **ya estaba al frente y sano**; 400 ms después su ventana daba `IsWindowVisible = false` y minutos más tarde VS Code
   no tenía ventana (`no_vscode` en `monitor-aprobar.log`) y hubo que reiniciarlo. `enviar.ps1` usa el mismo truco
   (`MonW.Force`), aunque solo cuando VS Code **no** está al frente. Un solo caso: no confirma la causa, pero la
   vuelve la sospecha principal. Desde entonces «Traer al frente» no toca una ventana sana y no usa `AttachThreadInput`.

**Mitigaciones aplicadas.**

- Los scripts del panel lanzan como máximo 3 enlaces `vscode://` por acción (antes, uno por segundo sin límite).
- `panel.ps1 -Action Install` (e `Init`) crea el atajo `Ctrl+Alt+Shift+F9 → claude-vscode.focus` que necesita el envío.
- `scripts/reiniciar-vscode.ps1` para salir del estado fantasma sin abrir el Administrador de tareas.

**Si vuelve a pasar,** anota la hora y guarda la carpeta más reciente de `%APPDATA%\Code\logs` (sobre todo `main.log`
y `window*/renderer.log`), y también `%TEMP%\monitor-aprobar.log`. Con eso se puede confirmar o descartar la hipótesis 2.

## VS Code se abre como «[Administrator]» después de reiniciarlo desde el panel

**Síntoma.** Después de «Reiniciar VS Code» (botón VS Code del panel o `claude-sessions vscode reiniciar`), la barra
de título dice `… - Visual Studio Code [Administrator]`. Sus terminales, y los chats de Claude que abre, también
quedan elevados.

**Causa (confirmada el 2026-12-01).** Alguien arrancó el panel como administrador, por ejemplo con
`node src\dashboard.mjs` o `panel.ps1 -Action Start` desde una consola elevada. Un proceso de Windows hereda el token
de quien lo lanza: el panel quedó elevado y abrió VS Code con `Start-Process`, que también lo dejó elevado. El ciclo
se repite solo. Desde ese VS Code las terminales son de administrador, y un panel arrancado desde ellas vuelve a
quedar elevado. La tarea programada «Claude Session Panel» no causa esto, porque corre con `RunLevel Limited`.

Cómo verlo: `/api/diagnostico` → `"elevated": true`, o en el registro de arranque del panel la línea
`ATENCION: el panel corre como administrador`.

**Corrección.**

- `src/vscode.ps1` (Reiniciar): si el proceso está elevado, abre `Code.exe` a través de `explorer.exe`, que lo
  abre con el token normal de la sesión de Windows. La salida JSON incluye `elevado` y `abierto_sin_elevar`.
- `scripts/panel.ps1 -Action Start|Restart`: desde una consola elevada, arranca el panel con la tarea programada (sin
  elevar). Si la tarea no está instalada, o se pasó `-Port` o `-Config`, avisa en rojo y arranca igual.
- El panel avisa al arrancar y en `/api/diagnostico` (`elevated`).
- Queda un caso sin cubrir: con el panel elevado y VS Code cerrado, abrir un chat desde el panel (`flujos/abrir.mjs`)
  todavía puede levantar VS Code elevado. La solución de fondo es no arrancar el panel como administrador.

**Para salir del estado elevado.** Cierra VS Code entero. Desde una PowerShell normal (no «Ejecutar como
administrador») corre `scripts\panel.ps1 -Action Restart` o `Start-ScheduledTask "Claude Session Panel"`, y abre VS Code
desde el menú Inicio. Si sigue diciendo «[Administrator]», revisa que el acceso directo o `Code.exe` no tenga marcado
«Ejecutar como administrador» en Propiedades → Compatibilidad.

## El envío desde el panel dice `not_confirmed`

Falta el atajo `Ctrl+Alt+Shift+F9 → claude-vscode.focus` en `%APPDATA%\Code\User\keybindings.json`. Corre
`scripts\panel.ps1 -Action Install` (lo agrega con respaldo) o agrégalo a mano:

```json
{ "key": "ctrl+alt+shift+f9", "command": "claude-vscode.focus" }
```

## VirtualBox con WSL2, Docker o Hyper-V activos

Para probar en una VM (`scripts/dev/test-vm.ps1`): con el hipervisor de Windows activo, VirtualBox corre en modo
compatible («tortuga»). Funciona, pero más lento. Por eso el script usa video `vmsvga` (con `vboxsvga`, la instalación de
Windows 11 quedó en pantalla negra), resolución fija por firmware y snapshots con la VM apagada (el snapshot en vivo se
colgó). Si la integridad de memoria (aislamiento del núcleo) está activa, el hipervisor sigue encendido aunque
`hypervisorlaunchtype` esté en `Off`.

## Los choques no ven ediciones hechas con comandos de terminal

El panel detecta que dos sesiones editan el mismo archivo por las herramientas de edición de Claude (Edit, Write,
MultiEdit, NotebookEdit). Si Claude cambia un archivo con PowerShell o bash (algo frecuente en Windows), ese cambio no
queda registrado como edición y no genera choque. Es una limitación de diseño: deducir qué archivos toca un comando
arbitrario no es fiable.
