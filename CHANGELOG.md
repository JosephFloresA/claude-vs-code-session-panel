# Changelog

Formato: [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versiones: [SemVer](https://semver.org/lang/es/).
Las notas para quien usa el panel (lo nuevo y lo ajustado, sin detalle técnico) están en [NOVEDADES.md](NOVEDADES.md):
cada versión se anota en los dos.

## [Sin publicar]

### Agregado
- **Vista «Estado»** (`src/static/estado.js`, `src/flujos/estado*.mjs`, `?vista=estado`): una tarjeta por proyecto con avances, bloqueos y qué sigue,
  leídos de las fichas. Cada proyecto se marca «para el jefe» (apagado por defecto; `proyecto.json` → `jefe`: incluir, mensaje, semáforo, orden).
  «Preparar versión» pide al modelo una redacción por proyecto (ficha, hilos, notas, conversaciones y láminas de PPT recientes): contexto, camino con
  hitos, avances, bloqueos, qué sigue y enlaces (solo URLs que están en las fuentes). Se revisa y se congela con «Marcar madura»
  (`flujos/.estado/<id>.json`). «Convertir en PPT» ejecuta `estadoPpt.comando` de la config local, con `{version}`, `{id}` y `{variante}`.
  Rutas: `POST /api/flujos/estado/{proponer,madura,ppt}`, `GET /api/flujos/estado/{versiones,version}`; ajustes en `POST /api/flujos/ajustes` (`jefe`).
- **«Resumen de la actividad real»** (`src/flujos/frentes.mjs`, `src/static/frentes.js`): en la vista Estado, un botón que corre en segundo plano el comando
  `resumenFrentes.comando` de la config local (el panel agrega `-Fase`, `-Carpeta`, `-Solo`, `-Tipos`, `-Variante`, `-SinContexto`). Dos fases con una
  pausa: 1) busca y agrupa los frentes de trabajo; 2) se eligen cuáles mostrar y se genera el PPT. Muestra la etapa y el tiempo en vivo, permite cancelar y
  recuerda el último resultado tras reiniciar (`frentes_job.json`). Una sola tarea a la vez; las opciones se validan antes de lanzar nada.
  El comando imprime `PASO: <etapa>` y termina con una línea JSON `{ ok, carpeta, ... }`. Rutas: `GET /api/flujos/frentes`, `POST /api/flujos/frentes/{iniciar,cancelar}`.
- **Bandeja: sección «En espera de validación»** (`src/static/secciones.js`, nuevo): los chats con
  `note_kind = validacion` que no piden permiso ni trabajan bajan a una última sección (debajo de «Sin uso y
  cerradas») y salen de los conteos de sin ver y tu turno (KPIs, título de la pestaña y favicon). Si piden permiso o
  vuelven a trabajar, suben a su sección normal. Se marca con el estado «En validación» que ya existía, con la tecla
  `l` (marca o quita; con selección, a todas) o con «En validación» / «Quitar validación» en la barra de selección.
  Sin cambios en la base: reutiliza `agent_session_meta.note_kind`. Pruebas en `test/secciones.test.mjs`.
- **Espacio de trabajo por chat** (`src/espacio/`, `src/static/espacio.js`): un botón en la cabecera (tecla `w`) abre
  un modal con el estado vivo del chat. Switch por chat, apagado por defecto (`agent_session_meta.espacio`). Con el
  switch prendido, Haiku lo actualiza al final de cada turno con lo nuevo de la transcripción (`contenido.mjs`):
  - **Ahora** (línea de estado, alerta, plan con sus fases, pregunta abierta y pendientes), **plano vivo** de la
    arquitectura (grupos, piezas por estado y detalle por pieza), **antes · ahora · después**, **mediciones**,
    **mapa de riesgos** (probabilidad × impacto) y **preguntas y respuestas**, que se arman de esos mismos datos.
  - **Código**: si el chat cambia código, el panel lee los diffs con git (solo lectura: commits desde la base y lo
    sin commit) de los repos que detecta la conversación (`codigo.mjs`). Cuando su huella cambia, una segunda llamada
    a Haiku explica cada pieza (agregada, cambiada, quitada…) con su flujo antes y después. Los hunks se muestran tal
    cual salen de git. Al final, un **plano de cambios** de la arquitectura completa.
  - El plan del modo plan se guarda literal. Versiones anteriores (cambios de plan o arquitectura) en
    `agent_session_espacio_hist`. La página la arma `pagina.mjs` (HTML propio, sin librerías) y sigue el tema del panel.
  - Rutas: `GET /api/sesiones/<id>/espacio[/pagina|/hist]`, `POST /api/sesiones/<id>/espacio/ahora`.
- **Espacio del proyecto** (`src/espacio/proyecto.mjs`): la vista global de un pseudoproyecto (botón «Espacio del
  proyecto» en la vista de proyectos). Objetivo, todas las fases de punta a punta con su estado y evidencia, plano
  completo, antes · ahora · después del sistema, mediciones, riesgos, los chats que lo empujan (qué fase avanza cada
  uno) y el código de todos los repos de sus chats.
  - **Derivado**: lo arma Sonnet desde la ficha, los hilos, `proyecto.json` y los espacios de sus chats; no lee
    conversaciones ni escribe en la ficha. Cada pasada se rehace solo desde las fuentes (el espacio vigente no va en el
    prompt, así un error no se hereda) y el **ancla** conserva objetivo, nombres y orden de las fases mientras la
    ficha no cambie.
  - Se pone al día solo cuando cambian sus fuentes (huella de ficha, hilos y versiones de los espacios de chat), como
    mucho cada 10 min, en el mismo turno que los espacios de chat.
  - **Sonnet por defecto** para la pasada del proyecto (`PANEL_ESPACIO_PROYECTO_MODEL`; `escriba` usa el modelo del
    escribano): con un proyecto real costó casi lo mismo que Haiku y sintetizó bien mediciones, plano e inconsistencias.
  - **Los commits salen de git**: la pasada recibe los commits de cada rama (y lo sin commit) y esos hashes mandan
    sobre los que citen la ficha o los hilos.
  - Tablas `agent_project_espacio` y `agent_project_espacio_hist`. Rutas: `GET /api/flujos/<slug>/espacio[/pagina|/hist]`,
    `POST /api/flujos/<slug>/espacio/ahora` y `/activo`.

- **Pizarra de arquitectura por proyecto** (`src/pizarra/`, `src/rutas/pizarra.mjs`): grupo «Pizarra» en el espacio
  del proyecto. Abre el tablero + espejo del código + recorrido numerado en otra pestaña, rehace la copia del código
  (git de solo lectura) y regenera el recorrido con Sonnet alto. Lo propio de cada producto (arquitectura y flujos) es
  dato del proyecto (`flujos_def.js` vía `Flujos.definir`), no código del panel. Importación:
  `scripts/pizarra_importar.mjs`. Rutas: `GET /api/flujos/<slug>/pizarra/[estado|<archivo>]`,
  `POST /api/flujos/<slug>/pizarra/codigo` y `/recorrido`.
- **Pizarra con código fijo** (`codigo_plan.json` en la carpeta de la pizarra): reemplaza al código del espacio del
  proyecto en `datos.js`, en «Código» y en el recorrido; `estado` lo informa como `codigo_fijo`. Para planes ya
  fusionados en su base o proyectos cuyos chats no dejaron repos. `pizarra_importar.mjs` lo copia.
- **Recorrido: archivos nuevos largos por secciones** (`recorrido.secciones`): def/class/celda, clave o ítem de YAML,
  título de Markdown; secciones seguidas juntas de 50 a 160 líneas, en vez de una sola tarjeta por archivo.
- `escriba.runClaude` acepta `esfuerzo` (`--effort`); con esfuerzo el pensamiento queda prendido.

### Cambiado
- **El espacio del proyecto usa Sonnet con esfuerzo alto** (`PANEL_ESPACIO_PROYECTO_EFFORT`, `off` para volver atrás):
  en una comparación a ciegas fue la mejor relación calidad/precio. Tiempo máximo de la pasada: 10 min.
- **El espacio de un chat que pertenece a un proyecto queda acotado** a lo que hace ese chat: una franja arriba dice
  qué fase del proyecto avanza (nombre exacto de la lista del proyecto) y enlaza al espacio del proyecto; el plano, la
  historia, las mediciones y los riesgos se vacían (viven en el proyecto). El modal tiene «Ver proyecto» y vuelta atrás.
- `escriba.runClaude` acepta `{ modelo }` para cambiar el modelo en una llamada.

### Corregido
- `pizarra/extraer.mjs` ya no se detiene con los repos sin commit ni rama de la arquitectura (fuentes externas).

## [0.2.0] - 2026-12-09

### Agregado
- **Pulso de sesión** (`src/pulso.mjs`): distingue un CLI muerto de uno vivo que espera. Une la identidad del proceso
  (`procStart` del registro contra la hora de creación real, para detectar un PID reutilizado), el latido (`mtime` de
  la transcripción y `statusUpdatedAt`), los subagentes (`<sesión>/subagents/agent-*.jsonl` + `.meta.json`; un
  `tool_use` de `Agent` sin su `tool_result` = sigue en curso) y los comandos hijos (sin `conhost`/`cmd`). Niveles:
  `viva`, `monitoreando`, `silenciosa`, `reposo`, `muerta`. Campo `pulso` en `/api/sesiones`; chip junto al estado en
  toda sesión no cerrada («con latido», «quieta», «N subagente(s)», «sin señal», «CLI muerto», «sin proceso»).
- **Estado `monitoreando`** (`estadoConPulso`): una sesión «esperando» cuyo pulso es `monitoreando` (subagentes o
  comando activos) pasa a este estado, también en las sesiones del panel (`motor.mjs`). Va con «Trabajando» en la
  bandeja, el tablero, el KPI, el celular, la CLI y el estado de los hilos; no cuenta como «tu turno» ni como
  pendiente; el aviso de «terminó» también salta al pasar de `monitoreando` a `esperando`.
- **Panel en el celular**: acceso por la red de casa emparejado con QR y versión móvil propia en `/m` (bandeja, chat,
  proyectos, sesión nueva, búsqueda, archivos y VS Code).
- **Jefe**: un mensaje elige proyecto e hilo, lanza una sesión del panel y la abre; también envía a un chat abierto o
  divide el mensaje en varias tareas. **Jarvis** (`src/flujos/jarvis.mjs`): segundo modo del Jefe, una sesión larga
  (Sonnet) que maneja el panel por la CLI, con `GET/POST /api/jarvis` y `POST /api/jarvis/nuevo`.
- **Voz de Jarvis en el PC**: pulsar para hablar (Alt+J), manos libres con «Jarvis…», respuesta en voz alta, permisos
  por voz y control de velocidad.
- **CLI que actúa sobre el panel** (`src/cli-acciones.mjs`): `pendientes`, `responder`, `enviar`, `archivar`, `hilo`,
  `nueva`, `derivar [--lanzar]`.
- **El escribano aprende de los chats del proyecto**: reglas y errores, y propone instrucciones.

### Corregido
- Detalle: con zoom o ventana baja, la pregunta pendiente y la respuesta no tapan la conversación (máximo la mitad,
  con scroll).
- **VS Code se abría como «[Administrator]»** tras «Reiniciar VS Code»: si el panel corría elevado (arrancado desde
  una consola de administrador, p. ej. una terminal de un VS Code elevado), Start-Process heredaba la elevación y el
  ciclo se repetía. Ahora `vscode.ps1` abre VS Code con `explorer.exe` (token normal) cuando está elevado,
  `panel.ps1 Start/Restart` desde una consola elevada arranca el panel con la tarea programada (RunLevel Limited), y el
  panel avisa al arrancar y en `/api/diagnostico` (`elevated`).

### Agregado
- **Seguir desde la ficha hereda los atributos** (`src/herencia.mjs`): la sesión nueva recibe la nota y su tipo,
  fijada, auto-aceptar, título propio y el proyecto/hilo de la anterior (con el escribano sembrado). El panel registra
  la herencia (`POST /api/herencia`, `<data>/herencias.json`) y reconoce a la hija por «Continúa la sesión <8>» en su
  primer mensaje. Vence a las 2 h.
- **Errores y lo que se probó**: el escribano mantiene en cada hilo la sección «Errores y lo que se probó (no
  repetir)» (error literal, intento, resultado y qué hacer; incluye correcciones del usuario) y en la ficha «No
  repetir» (hasta 6 lecciones del proyecto). Los prompts de chats nuevos piden revisarlas antes de proponer.
- **Proyectos v2** (lo útil de Claude Code Projects, sin la nube):
  - **Hilos por estado** (`src/flujos/estados.mjs`): Te espera, Trabajando, Listo para revisión (PR abierto),
    Aterrizando (PR aprobado), Quieto y Resuelto. Se calcula con el estado de los chats del hilo y los PR que citan
    (`git.mjs → prInfo`, solo lectura). La lista de proyectos muestra los conteos y un punto rojo con los hilos que te
    esperan.
  - **Resolver / reabrir** un hilo a mano (`proyecto.json → hilos.<hilo>.resuelto|reabierto`). También se resuelve
    solo cuando todos sus PR se completan (sin chats abiertos), cuando la ficha lo dice cerrado o tras 7 días sin
    actividad. Si un chat suyo vuelve a trabajar, sale de Resuelto. Los resueltos van plegados.
  - **Próximos pasos con ▶**: cada paso de la ficha abre «Nuevo hilo» con nombre y objetivo ya puestos.
  - **Instrucciones del proyecto** (`<proyecto>/instrucciones.md`, hasta 16.000 caracteres): reglas fijas aparte del
    estado. El escribano no las reescribe; los prompts de Retomar, Seguir hilo, Nuevo hilo y «Seguir desde la ficha»
    las citan. Con historial y restaurar.
  - **Uso del mes por proyecto e hilo** (`GET /api/flujos/costos?mes=`): costo equivalente a la API, mensajes, US$ por
    mensaje y re-caché. Pastilla en la lista y tarjeta en el detalle.
  - **Avisos por proyecto** (`proyecto.json → avisos`): como los del navegador, también cada vez que un chat termina,
    o solo cuando te necesita. Los proyectos archivados no avisan. `GET /api/flujos/avisos`.
  - **Archivar proyecto** (`proyecto.json → archivado`): sale de la lista (chip «Archivados») y silencia sus avisos.
  - **Perfil por defecto del proyecto** (`proyecto.json → perfil`): manda sobre la sugerencia por palabras al abrir
    chats del proyecto (en «Nueva CLI» lo aplica; en VS Code dice qué `/model` y `/effort` poner).
  - `POST /api/flujos/hilo/estado`, `POST /api/flujos/ajustes`, `POST /api/flujos/instrucciones`. Los PR de las
    sesiones guardan su URL.
- **Chats sueltos** (`src/flujos/sueltos.mjs`): el proyecto especial `sueltos` recibe los chats que ningún proyecto
  tomó (ni por asignación, nombre, US ni sesión origen). El escribano, cuando no tiene hilos por resumir, escribe una
  línea por chat (tema y resumen, con Haiku) en `sueltos/hilos/indice.md` y rehace la ficha como mapa: chats agrupados
  por tema y grupos que parecen un proyecto (si el modelo falla, agrupa por repo). La primera vez siembra también los
  chats viejos sin proyecto. Al asignar un chat a un proyecto sale del índice solo. Estado en `flujos/.sueltos.json`.
- **Chats incógnito** (`src/incognito.mjs`): botón «Incógnito» en la barra (VS Code o CLI del panel); la marca es
  «[incognito]» al comienzo del primer mensaje. No entran a proyectos, a sueltos, al escribano ni a «Terminar» (que
  solo cierra y borra). Al cerrarse se borran la transcripción, subagentes, `debug/`, `file-history/`,
  `session-env/`, `todos/`, sus líneas de `history.jsonl` y sus filas en `panel.db`.
- **Modelo correcto por tarea** (en 2026-11 todo corría en Opus 5.5; guía oficial: «Sonnet handles most coding tasks
  well… reserve Opus for complex architectural decisions»):
  - Perfiles de tarea en «Nueva CLI» (Mecánica → Sonnet·medium, Consulta → Sonnet·low, Implementación → opusplan,
    Difícil → Opus·high, General → Opus·medium), sugeridos según el primer mensaje (`static/perfiles.js`). Desde
    Proyectos: si abre en VS Code, el aviso dice qué `/model` y `/effort` conviene poner al empezar.
  - Esfuerzo por sesión CLI (`--effort`; selector junto al modelo). Cambiarlo relanza el proceso al terminar el turno
    (los mensajes esperan en cola); en Opus 5.5 y Sonnet 5.5 no pierde la caché. En sesiones de VS Code, «Subir
    esfuerzo» copia `/effort high`.
  - **Tarea verificable con escalamiento** (`src/escalamiento.mjs`): comando de verificación opcional en «Nueva CLI».
    Al terminar cada turno el panel lo corre; si falla, le pasa la salida a Claude y sube un peldaño: primero el
    esfuerzo (misma caché), al final el modelo (Sonnet → Opus). Recuadro en el detalle con intentos e historial.
    `POST /api/sesiones/<id>/tarea { accion: detener|reanudar }`.
  - «Costos del mes»: tabla por modelo principal de la sesión con costo por mensaje y % de mensajes que corrigen a
    Claude (señal aproximada de calidad para ver si un modelo barato obliga a corregir más).
- **Costo y caché** (`src/costos.mjs`; medido: en 2026-11 la caché fue el 80% del costo equivalente y volver a
  sesiones con la caché vencida, el 13%):
  - Indicador por sesión: «caché vence en N min» (en la lista, para responder esas primero), «caché fría · ~US$ X»
    (lo que cuesta volver) y, en el detalle, «caché vigente · quedan N min» o «vencida hace N h · volver ~US$ X».
    La caché dura `cacheTtlMinutes` (60) desde la última respuesta.
  - Aviso de contexto: amarillo desde 250k tokens y rojo desde 400k, con «cada mensaje aquí cuesta ~US$ X».
  - «Seguir desde la ficha» (CLI o VS Code) cuando el contexto es grande o la caché venció con más de 150k: hace
    «Terminar» (el escribano guarda el hilo) y abre una sesión nueva con el mensaje del hilo o de la ficha.
  - Pestaña «Costos del mes» en «Día» (`GET /api/costos?mes=AAAA-MM`): en qué se va (lectura, escritura, salida),
    escritura de caché según la pausa previa, lo perdido por caché vencida, costo según el tamaño del contexto, por
    día y por modelo, y las sesiones más caras.
- **Sesiones del panel**: cada sesión tiene un dueño, VS Code (pestaña + UI Automation) o el panel (`claude -p`
  manejado por stdin/stdout, sin foco ni UI Automation). Misma bandeja y mismos botones para los dos: enviar,
  aprobar, rechazar, responder preguntas (también varias preguntas y selección múltiple), aprobar planes, interrumpir.
  - «Nueva CLI» (barra superior) y, con el ajuste «Abrir los chats de Proyectos con el CLI», los chats de Proyectos.
  - «Pasar a CLI» (cierra la pestaña en VS Code y la adopta) y «Pasar a VS Code» (el panel la suelta).
  - El proceso se duerme tras `cliSessions.idleMinutes` (15) sin uso; el próximo mensaje lo retoma con `--resume`.
    El registro vive en `panel.db` (`panel_cli_sesiones`): reiniciar el panel solo corta un turno en curso.
  - Modelo y modo a mitad de sesión; «Aprobar y no volver a preguntar» (reglas solo de esa sesión, repuestas con
    `--allowedTools` al retomar); aviso de «dos dueños» si también se abre en VS Code; sesiones vivas en otro
    proceso (terminal u otro panel) marcadas «otro proceso» en vez de abrir una pestaña vacía.
  - `src/agente.mjs` (gestor y protocolo), `src/motor.mjs` (dueño y estado), `src/static/panel-cli.js`; interruptor
    `cliSessions.enabled` (o `PANEL_CLI_SESSIONS=0`). Al arrancar avisa si el CLI no es la versión probada (2.1.287).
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
