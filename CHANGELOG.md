# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versiones: [SemVer](https://semver.org/lang/es/).

## [Sin publicar]

### Agregado
- Botón **VS Code** en la barra del panel: diagnostica un VS Code minimizado, oculto, fuera de pantalla, en otro
  escritorio virtual o «fantasma», y ofrece «Traer al frente» o «Reiniciar VS Code» (con confirmación y aviso de las
  sesiones que están trabajando). `src/vscode.ps1` + `src/vscode.mjs`; rutas `GET /api/vscode`,
  `POST /api/vscode/mostrar` y `POST /api/vscode/reiniciar`.
- CLI para agentes: `claude-sessions choques | proyectos | ficha | vscode | terminar | ayuda`, todas con `--json` y
  códigos de salida 0/1/2/3. La orden sin subcomando sigue siendo el resumen de sesiones.
- `choques <ruta>` (y `otras` en `GET /api/choques?ruta=&excluir=`): avisa si **una** otra sesión abierta ya editó esa
  ruta o repo, sin esperar a que haya dos (`quienEdita` en `choques.mjs`). Acepta repos fuera de las raíces de trabajo.
- Skill `skill/SKILL.md` para que los chats de Claude usen la CLI.

### Seguridad
- «Traer al frente» no toca una ventana sana ni usa `AttachThreadInput`: en la primera prueba, forzar el frente sobre un
  VS Code que ya estaba al frente lo dejó invisible y terminó «fantasma» (ver problemas conocidos, hipótesis 3).

### Cambiado
- `scripts/reiniciar-vscode.ps1` usa la misma lógica que el botón (`src/vscode.ps1`), agrega `-Mostrar` y ya no
  reinicia si hay una ventana sana. Antes miraba solo `MainWindowHandle`, que no ve las ventanas ocultas.

### Corregido
- La CLI marca «(esta sesión)» con `CLAUDE_CODE_SESSION_ID`, la variable que Claude Code expone de verdad
  (`CLAUDE_SESSION_ID` nunca estaba definida).

## [0.1.0] - 2026-11-26

Primera versión pública, **beta**. Probada en Windows 11 limpio con la extensión Claude Code 2.1.332.
Antes vivía dentro de un repo de gestión personal.

### Agregado
- Configuración única (`config.json` + variables `PANEL_*`), con `config.example.json` y `/api/diagnostico`.
- Raíces de trabajo configurables o deducidas solas de las carpetas de trabajo de las sesiones (`src/workspace.mjs`).
- Estado de PR de GitHub con `gh`, además de Azure DevOps.
- `scripts/panel.ps1`: Init, Start, Open, Stop, Restart, Status, Install y Uninstall; verifica la versión de Node,
  rota logs y admite varios perfiles (un `config.json` y un puerto por perfil).
- `npm run check`: sintaxis y bloqueo de correos, rutas personales, tokens y palabras prohibidas locales.
- CI en GitHub Actions (Windows, Node 22 y 24): tests, check y análisis de los `.ps1`.
- Mensajes claros si el puerto está ocupado o el `config.json` es inválido, y apagado limpio.

### Cambiado
- Azure DevOps pasa a ser opcional (`azureDevOps.org`); cada PR se consulta con la organización de su enlace.
- Las llamadas a `az` van sin shell (antes, `az` con una cadena de comando).
- El cliente de work items ya no depende de otro paquete: usa `az boards work-item show` directamente.
- Las familias de etiquetas de Proyectos (`tags.types`, `tags.groups`) y las palabras ignoradas al sugerir proyecto
  salen de la configuración.
- El perfil «lab» deja de ser un caso especial: cualquier perfil es otro `config.json`.

### Corregido
- `aprobar.ps1`, `enviar.ps1`, `cerrar_pestana.ps1` y `toast.ps1` se guardan con BOM UTF-8: Windows PowerShell 5.1
  los leía como ANSI y el patrón `S[ií]` nunca reconocía el botón «Sí» de VS Code en español.

Encontrado al probar desde cero en una VM con Windows 11 limpio (`scripts/dev/test-vm.ps1`, `docs/prueba-desde-cero.md`):
- `panel.ps1 -Action Install` registraba la tarea con `$env:USERDOMAIN\$env:USERNAME`, que no siempre corresponde a la
  cuenta real («No mapping between account names and security IDs»). Ahora usa la identidad real del usuario.
- Responder preguntas con opciones (AskUserQuestion) desde el panel:
  - si UI Automation lanzaba «Unrecognized error», el script se caía entero (`script_error`);
  - buscaba las opciones en toda la ventana y hacía clic en preguntas ya respondidas del historial (fuera de
    pantalla), así que informaba «Elegido» sin efecto;
  - con un solo resultado, PowerShell 5.1 devuelve el objeto suelto y `.Count` queda vacío, así que encontraba la
    opción y no la pulsaba.
  Ahora busca solo dentro del cuadro de la pregunta abierta, ignora lo que está fuera de pantalla, verifica que la
  pregunta se cerró, reintenta con clics reales y, si no se cierra, responde `not_applied` en vez de decir que funcionó.
- Enviar texto a un chat necesita el atajo `Ctrl+Alt+Shift+F9 → claude-vscode.focus`, que nadie creaba (`not_confirmed`).
  `panel.ps1 -Action Install`/`Init` lo agrega a `keybindings.json` con respaldo.
- Los scripts lanzaban un enlace `vscode://` (un `Code.exe` nuevo) cada ~1 s mientras no encontraban la pestaña; ahora como
  máximo 3 por acción. Nuevo `scripts/reiniciar-vscode.ps1` para el VS Code «fantasma» (ver `docs/problemas-conocidos.md`).
- Abrir un chat nuevo con prompt desde el panel no lo enviaba si VS Code no tenía una carpeta abierta (el título de la
  ventana no trae la carpeta). El patrón del título ahora la acepta opcional.
- `/api/choques` no reportaba dos sesiones editando el mismo archivo si estaba fuera de las raíces de trabajo (sesiones
  iniciadas en la carpeta de usuario). Ahora el choque por archivo se reporta siempre, y las raíces también se aprenden
  de la carpeta de cada transcripción.
- El escribano no encontraba el CLI `claude` en equipos que solo tienen la extensión de VS Code: ahora usa también el
  binario que trae la extensión. `/api/diagnostico` informa `scribe_cli` y `scribe_cli_found`.
