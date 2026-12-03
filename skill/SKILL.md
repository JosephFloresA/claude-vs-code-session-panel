---
name: claude-sessions
description: Consulta el panel de sesiones de Claude Code desde un chat con la CLI claude-sessions. Úsala antes de editar un archivo o repo para saber si otra sesión abierta lo está tocando (choques), para leer la ficha y las reservas de un pseudoproyecto, para ver qué sesiones están abiertas y en qué estado, para rescatar un VS Code oculto o «fantasma», o para cerrar una sesión con «Terminar». Todas las órdenes aceptan --json.
---

# claude-sessions

CLI del panel de sesiones de Claude Code (`src/cli.mjs` del repo del panel). Lee lo mismo que el panel: las
sesiones de `~/.claude`, sus transcripciones y la carpeta de proyectos. Solo `terminar` necesita el panel corriendo.

Invocación (no hace falta instalar nada global):

```
node <repo del panel>/src/cli.mjs <orden> [opciones] --json
```

Con `npm link` en el repo del panel queda también como `claude-sessions`.

## Órdenes

| Orden | Para qué | Salida |
|---|---|---|
| `choques <ruta>` | **Antes de editar**: ¿otra sesión abierta editó esa ruta (o, viva, otro archivo del mismo repo)? | 0 libre · 3 ocupado |
| `sesiones --activas` | Sesiones abiertas que importan ahora (sin pausadas, vacías ni cerradas) | 0 |
| `sesiones --md` | Resumen en Markdown con pendientes y choques | 0 |
| `proyectos` | Pseudoproyectos: tamaño de la ficha, hilos y reservas | 0 |
| `ficha <proyecto>` | Texto de la ficha; con `--json`: bloqueos, inconsistencias, próximos pasos, reservas e hilos | 0 · 1 no existe |
| `vscode estado` | ¿VS Code está visible, minimizado, oculto, en otro escritorio o «fantasma»? | 0 ok · 3 hay que actuar |
| `vscode mostrar` | Hace visibles, restaura y trae al frente las ventanas de VS Code (no corta nada) | 0 · 1 |
| `vscode reiniciar --si` | Cierra todos los `Code.exe` y abre VS Code de nuevo | 0 · 1 |
| `terminar <id>` | Lo mismo que el botón «Terminar» del panel (guardar hilo, consolidar ficha, cerrar pestaña) | 0 · 1 |
| `pendientes` | Permisos y preguntas que esperan decisión (id, sesión, qué piden) | 0 · 1 |
| `responder <id> --aprobar \| --rechazar \| --opcion "<etiqueta>"` | Responde ese permiso o esa pregunta | 0 · 1 |
| `enviar <id> <texto…>` | Escribe en un chat abierto (sesión del panel o pestaña de VS Code) | 0 · 1 |
| `archivar <id> [--no]` | Archiva o desarchiva un chat en el panel | 0 · 1 |
| `hilo <proyecto> <hilo> --resuelto \| --reabrir` | Marca un hilo como resuelto o lo reabre | 0 · 1 |
| `nueva <texto…> --cwd <dir> [--model] [--effort] [--modo]` | Lanza una sesión del panel (CLI) | 0 · 1 |
| `derivar <texto…> [--lanzar [--opcion N \| --todas]]` | El «Jefe»: a qué proyecto, hilo o chat abierto va el mensaje; con `--lanzar`, lo lanza o lo envía | 0 · 1 |

Códigos comunes: `1` error, `2` uso incorrecto.

## Reglas

1. **`choques` antes de editar.** `ruta` puede ser absoluta, `repo`, `repo/carpeta` o `repo/carpeta/archivo`. La
   sesión que pregunta se excluye sola (`CLAUDE_CODE_SESSION_ID`). Con código 3, **detente y avisa a la persona**:
   qué sesión (título e id), qué archivos y en qué rama. No sigas editando sin su confirmación.
2. `choques` solo ve lo editado con las herramientas de edición de Claude (Edit, Write, MultiEdit, NotebookEdit). Lo
   que una sesión cambió con comandos de terminal no aparece: «libre» no garantiza que nadie más lo tocó.
3. **`vscode reiniciar` corta los turnos en curso** de todas las sesiones de Claude abiertas en VS Code, incluida
   quizá la tuya. Primero prueba `vscode mostrar`. Reinicia solo si la persona lo pide o lo confirma, y nunca con
   `--force` por tu cuenta (`--force` reinicia aunque haya una ventana sana).
4. `terminar <id>` cierra la pestaña de esa sesión. No la uses sobre otra sesión sin que la persona lo pida.
5. Lee la salida `--json` en vez de interpretar el texto: los campos son estables.
6. `responder`, `enviar`, `archivar`, `hilo`, `nueva` y `derivar --lanzar` **actúan**: úsalas solo cuando la persona lo
   pidió o lo confirmó. Aprobar un permiso ejecuta lo que esa otra sesión pedía: léelo antes con `pendientes`.

## Ejemplos

```
node src/cli.mjs choques my-api/src/server.js --json
node src/cli.mjs ficha mi_proyecto --json
node src/cli.mjs vscode estado
```
