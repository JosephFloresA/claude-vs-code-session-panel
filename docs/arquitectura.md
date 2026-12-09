# Arquitectura

Un proceso Node (sin dependencias npm) que escucha en `127.0.0.1`, lee lo que Claude Code y VS Code ya
escriben en el equipo y sirve un front en JavaScript plano (módulos ES, sin build). Opcionalmente (Ajustes › Celular,
`lan.mjs`) escucha también en la IP privada del Wi-Fi, solo para dispositivos emparejados con QR (`qr.mjs`).

```mermaid
flowchart LR
  subgraph Equipo["Equipo de la persona"]
    CC["Claude Code<br/>~/.claude/sessions/*.json<br/>~/.claude/projects/*/*.jsonl"]
    VS["VS Code<br/>state.vscdb (no leídas)<br/>~/.claude/ide/*.lock"]
    P["Panel (Node)<br/>127.0.0.1:7820"]
    DB[("panel.db<br/>SQLite")]
    FL["Proyectos<br/>ficha.md + hilos/*.md<br/>(repo git local)"]
    PS["PowerShell + UI Automation<br/>aprobar / enviar / cerrar"]
  end
  B["Navegador"] -->|HTTP + token| P
  P -->|lee| CC
  P -->|lee| VS
  P <--> DB
  P <-->|lee, escribe, commit| FL
  P -->|claude -p (escribano)| CC
  P --> PS --> VS
  P -.->|opcional| AZ["az / gh<br/>estado de PR y work items"]
```

## Fuentes de datos (solo lectura)

| Fuente | Qué aporta |
|---|---|
| `~/.claude/sessions/<pid>.json` | Sesiones vivas: pid, cwd, ocupada/libre, esperando permiso. Nunca se abren los `*.key`. |
| `~/.claude/projects/<slug>/<id>.jsonl` | Transcripción: título, pedidos, respuestas, herramientas, archivos editados, PR y work items citados, uso de contexto. Se lee solo la cabeza y la cola, con caché por tamaño y fecha. |
| `state.vscdb` de VS Code | Qué sesiones terminaron sin que las vieras (marca de la extensión). |
| `~/.claude/ide/*.lock` | Ventanas de VS Code vivas con la extensión. |

## Lo que escribe el panel

| Dónde | Qué |
|---|---|
| `panel.db` (SQLite, `node:sqlite`) | Lo que decides en el panel: fijar, archivar, notas, título propio, «visto», auto-aceptar, espacio de trabajo. También el espacio de trabajo de cada chat (`agent_session_espacio`) y de cada proyecto (`agent_project_espacio`), con sus versiones anteriores (`*_hist`). |
| Carpeta de proyectos | Fichas e hilos. Cada cambio es un commit con su autor (`panel`, `escriba`, `chat`); las ediciones externas se barren cada minuto. |
| Adjuntos | Archivos que mandas a un chat desde el panel; se borran a los 30 días. |

## Módulos (`src/`)

| Módulo | Responsabilidad |
|---|---|
| `config.mjs` | Única fuente de rutas, puertos e interruptores (`config.json` + `PANEL_*`). |
| `workspace.mjs` | Raíces de trabajo: qué repo toca una ruta, qué se puede previsualizar, raíces aprendidas. |
| `core.mjs` | Junta las fuentes en una fila por sesión, estado derivado, detalle de conversación, permiso pendiente. |
| `choques.mjs` | Sesiones que editan el mismo archivo o repo. |
| `git.mjs` | `git status` por repo y estado de PR (ADO con `az`, GitHub con `gh`), todo en caché y en segundo plano. |
| `integrations/cli.mjs` | Lanza `az` y `gh` sin shell. |
| `actividad.mjs`, `buscar.mjs`, `hoy.mjs` | Actividad reciente, búsqueda de texto completo, resumen del día. |
| `escalamiento.mjs` | Tarea verificable: corre un comando de verificación al terminar cada turno de una sesión CLI y, si falla, sube un peldaño (esfuerzo, después modelo) y le pasa la salida a Claude. |
| `costos.mjs` | Caché por sesión (vigente, por vencer, cuánto cuesta volver y cada mensaje) y análisis del mes (`/api/costos`). Supuestos medidos: caché de 1 h, ~10 llamadas por mensaje, costo de una llamada ≈ 2× su lectura de caché. |
| `permisos.mjs`, `teclado.mjs`, `*.ps1` | Aprobar, enviar y cerrar pestañas con UI Automation; una sola cola para no pelear por el foco. |
| `flujos/` | Proyectos: `modelo` (lectura), `cambios` (escrituras), `historial` (git), `escriba` (resúmenes con `claude -p`), `aprendizajes` (No repetir y Reglas aprendidas), `sugerir`, `abrir`, `terminar`, `ado`. |
| `espacio/espacio.mjs` | Espacio de trabajo por chat (switch en la cabecera, apagado por defecto). Al final de cada turno, Haiku (`escriba.runClaude`) recibe el espacio vigente y lo nuevo de la transcripción y devuelve el espacio completo en JSON (esquema en `contenido.mjs`). El plan del modo plan (`ExitPlanMode`) se guarda literal. `PANEL_ESPACIO=0/1` lo fuerza. |
| `espacio/codigo.mjs` | Pasada de código: lee con git (`execFile`, solo lectura) los commits desde la base y lo sin commit de los repos que trae el contenido; si la huella cambió, Haiku agrupa los archivos en piezas y elige qué hunks muestran el cambio. Los hunks se guardan tal cual git (`agent_session_espacio.codigo`). |
| `pizarra/pizarra.mjs` | Pizarra de arquitectura por proyecto. Sirve la página (`pizarra/static/`, lista blanca de archivos) y sus datos desde `<DATA_DIR>/pizarra/<slug>/`; `datos.js` se arma vivo con `proyecto.datosPizarra`. Tareas en segundo plano, una por proyecto: `extraer.mjs` (proceso hijo, git de solo lectura, reemplaza `codigo/` de una vez) y `recorrido.mjs` (Sonnet alto vía `escriba.runClaude` con `--effort`; trozos de 16, 3 en paralelo, validación y un reintento por trozo). Rutas en `rutas/pizarra.mjs`. |
| `espacio/proyecto.mjs` | Espacio del proyecto (vista global de un pseudoproyecto). Fuentes: ficha, hilos, `proyecto.json` y los espacios de los chats del proyecto (no las transcripciones). Corre en el tick de `espacio.mjs` cuando no hay chats pendientes y la huella de las fuentes cambió (mínimo 10 min entre pasadas). El vigente no vuelve al prompt; `anclarFases` conserva objetivo y fases mientras la ficha no cambie. Recibe los commits de git (`resumenGit`) como fuente de verdad. Modelo: Sonnet con esfuerzo alto por defecto (`PANEL_ESPACIO_PROYECTO_MODEL`, `PANEL_ESPACIO_PROYECTO_EFFORT`). Tablas `agent_project_espacio` y `agent_project_espacio_hist`. También dice a `espacio.mjs` a qué proyecto pertenece un chat, para acotar su espacio. |
| `espacio/pagina.mjs` | Arma la página del espacio (HTML propio con CSS y JS en línea): ahora, plano, historia, mediciones, riesgos, preguntas, código y plano de cambios, con layout automático de los diagramas. |
| `http/base.mjs`, `rutas/*.mjs` | Enrutador mínimo, cuerpo con límite, token en los POST; rutas agrupadas por área. |
| `static/`, `dashboard.html` | Front sin build. |

## Sesiones del panel (`agente.mjs`, `motor.mjs`)

Cada sesión tiene un **dueño**: VS Code (pestaña, UI Automation en `teclado.mjs`) o el panel (`claude -p`, sin
ventana). Las rutas de siempre (`enviar`, `responder`, `cerrar`, `pendiente`, `/api/pendientes`) miran el dueño y
derivan; `motor.mjs` traduce el estado del gestor al formato de `/api/sesiones`, así el front usa los mismos
componentes. Interruptor: `cliSessions.enabled` en `config.json` (apagado, todo funciona como antes).

| Acción | Mensaje del protocolo (stream-json) |
|---|---|
| Mandar un mensaje | stdin `{type:"user", message:{role:"user", content}}` |
| Pedido de permiso | stdout `control_request` `can_use_tool` → stdin `control_response` `{behavior:"allow", updatedInput}` o `{behavior:"deny", message}` |
| Pregunta (AskUserQuestion) | el mismo permiso; se aprueba con `updatedInput.answers = { "<pregunta>": "<etiqueta>" }` |
| Aprobar un plan | permiso de `ExitPlanMode` |
| No volver a preguntar | allow + `updatedPermissions` (sugerencias del CLI con destino `session`); se guardan y se repasan con `--allowedTools` al retomar |
| Interrumpir | `control_request` `{subtype:"interrupt"}`; el turno cierra con `error_during_execution` y la sesión sigue |
| Modelo / modo | `control_request` `set_model` / `set_permission_mode` (probados en vivo) |

Ciclo de vida:

- **Nueva**: el panel elige el id (`--session-id`), la registra en `panel.db` (`panel_cli_sesiones`) y lanza el CLI.
- **Dormida**: sin turno ni permisos por `cliSessions.idleMinutes` (15), se cierra la entrada y el CLI termina. El
  próximo mensaje la relanza con `--resume` (mismo modelo, modo y reglas). Reiniciar el panel equivale a dormirlas.
- **Pasar a CLI**: cierra la pestaña de VS Code (`cerrar_pestana.ps1`), espera a que su proceso termine y la
  registra con la carpeta de su transcripción. No lanza nada hasta el próximo mensaje.
- **Pasar a VS Code**: el panel cierra su proceso y la borra del registro; el navegador abre `vscode://…open?session=`.
- **Terminar**: igual que en VS Code, pero el primer paso suelta la sesión del panel.
- **Un solo dueño**: dos procesos sobre la misma sesión parten su transcripción. Si aparece también en VS Code, la
  fila muestra «dos dueños». Una sesión viva en otro proceso (terminal u otra instancia del panel) se marca «otro
  proceso» y el panel no intenta responderla (abrir su enlace daría una pestaña vacía).

Las sesiones del CLI aparecen en `~/.claude/sessions` con `entrypoint: "sdk-cli"`: los choques las ven igual.
Lo que no se recupera respecto de VS Code: diagnósticos del editor (`--ide` no conecta en modo `-p`, probado con
2.1.287), selección, diffs en el editor y rebobinar. Para eso está «Pasar a VS Code».

El protocolo no es una API pública documentada: todo lo que depende de su forma vive en `agente.mjs`, lo cubre
`test/agente.test.mjs` (CLI falso en `test/fixtures/`) y el panel avisa al arrancar si el CLI no es la versión probada.

## Estados de una sesión

`necesita_input` (pidió permiso o te preguntó) → `trabajando` → `esperando` (tu turno) → `en_pausa` (sin
actividad hace `staleHours`) → `cerrada` (el proceso terminó). `vacia`: abierta sin ningún pedido.
