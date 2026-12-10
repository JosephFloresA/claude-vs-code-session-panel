# Guía de uso

Para quien usa Claude Code en VS Code y nunca vio el panel. En 10 minutos sabrás qué es, cómo instalarlo y cómo
sacarle provecho en el día a día.

> **Beta y no oficial.** Es un proyecto personal, sin relación con Anthropic. Depende de detalles internos de Claude
> Code y de VS Code, así que una actualización de la extensión puede romper alguna función (sobre todo aprobar y
> enviar). Si te pasa, [repórtalo](https://github.com/JosephFloresA/claude-vs-code-session-panel/issues/new/choose): es
> la forma de que mejore.

## Qué es, en una frase

Una página en tu navegador (`http://127.0.0.1:7820`) que muestra **todas tus conversaciones de Claude Code a la vez**:
cuáles te necesitan, cuáles terminaron, qué archivos tocaron. Desde ahí puedes leerlas, responderlas y aprobar permisos
sin ir pestaña por pestaña en VS Code.

## ¿Me sirve?

Te sirve si alguna vez te pasó algo de esto:

- Tienes 5, 10 o 20 chats de Claude abiertos y no sabes cuál terminó o cuál te está esperando.
- Un chat quedó horas detenido porque pidió permiso y no lo viste.
- Dos chats editaron el mismo archivo y uno pisó el trabajo del otro.
- Retomas un tema días después y no recuerdas en qué quedó.

Si usas uno o dos chats a la vez, probablemente no lo necesitas.

## Instalación (5 minutos)

**Necesitas:** Windows 10 u 11, VS Code con la extensión **Claude Code**, [Node.js](https://nodejs.org) 22.5 o superior
y [git](https://git-scm.com). Si te falta algo:

```powershell
winget install Git.Git OpenJS.NodeJS.LTS Microsoft.VisualStudioCode
```

Después, en PowerShell:

```powershell
git clone https://github.com/JosephFloresA/claude-vs-code-session-panel.git
cd claude-vs-code-session-panel
powershell -ExecutionPolicy Bypass -File scripts\panel.ps1 -Action Install
powershell -ExecutionPolicy Bypass -File scripts\panel.ps1 -Action Open
```

- `Install` deja el panel arrancando solo cada vez que inicias sesión en Windows y agrega a VS Code el atajo que
  necesita para escribir en tus chats (`Ctrl+Alt+Shift+F9`).
- `Open` lo abre en el navegador. Guárdalo en favoritos.

No hace falta configurar nada. Si quieres ajustar algo, mira la sección «Configuración» del [README](../README.md).

## La pantalla

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Sesiones de Claude  [Bandeja][Tabla][Tablero][Archivos][Proyectos]  🔍  ☀ │  ← barra superior
│ Todo · Pendientes · Sin ver · Trabajando · Hoy · (filtros por repo)      │  ← filtros
├───────────────────────┬──────────────────────────────────────────────────┤
│ 🔴 Te necesitan       │  Título de la conversación          [VS Code]    │
│   · Arreglar el login │  estado · modelo · % de contexto usado           │
│ 🟡 Tu turno           │  ─────────────────────────────────────────────── │
│   · Informe mensual   │  Tú: ...                                         │
│   · Revisar PR 123    │  Claude: ...                                     │
│ 🔵 Trabajando         │                                                  │
│   · Migrar base       │  [ escribe aquí y Enter para responder ]         │
└───────────────────────┴──────────────────────────────────────────────────┘
        lista                                detalle
```

### Qué significa cada estado

| Estado | Qué pasa | Qué hacer |
|---|---|---|
| 🔴 **Te necesita** | Pidió permiso para algo o te hizo una pregunta con opciones | Responder ya: el chat está detenido |
| 🔵 **Sin ver** | Terminó y todavía no lo miraste | Leer la respuesta |
| 🟡 **Tu turno** | Respondió y espera tu siguiente mensaje | Seguir cuando puedas |
| ⚙️ **Trabajando** | Está en medio de una tarea | Nada |
| 👁 **Monitoreando** | Cerró su turno, pero dejó subagentes o un comando trabajando | Nada: te avisa cuando terminen |
| 💤 **En pausa** | Nadie le escribe hace más de 3 horas | Cerrarlo o archivarlo si ya no sirve |
| ⚪ **Sin uso** | Abierto pero sin ningún mensaje | Cerrarlo |
| ⚫ **Cerrada** | La pestaña ya no existe | Nada (se ve 12 h para referencia) |

Los chats que te necesitan siempre aparecen arriba.

Junto al estado, cada chat abierto muestra su **pulso**, que dice si el proceso sigue vivo. Pasa el mouse encima para
ver el detalle:

- «con latido»: trabaja y escribió hace poco.
- «quieta»: está viva y espera tu turno.
- «N subagente(s)» o «monitoreando»: espera a sus subagentes o a un comando.
- «sin señal»: dice que trabaja, pero hace rato que no escribe. Revísalo.
- «CLI muerto»: el proceso ya no es el de Claude. Retómalo en un chat nuevo.
- «sin proceso»: está dormida y el próximo mensaje la retoma.

### Las cinco vistas

Cambia de vista con los botones de arriba o con la tecla `g`.

- **Bandeja.** Lista a la izquierda y la conversación a la derecha. Es la vista para el día a día.
- **Tabla.** Todas las sesiones en filas, con repo, rama, PR, % de contexto y archivos editados. Sirve para ordenar y
  comparar.
- **Tablero.** Columnas por estado (como un tablero Kanban).
- **Archivos.** Los documentos que generaron tus chats (Markdown, HTML, PDF, imágenes), con vista previa.
- **Proyectos.** La memoria de largo plazo: ver más abajo.

## Tareas comunes

### Ver qué te necesita

Mira el contador rojo de arriba o el filtro **Pendientes**. Si activas los avisos (el botón de campana), el navegador
te notifica cuando un chat te necesita o termina.

### Leer y responder sin cambiar de pestaña

1. En la **Bandeja**, haz clic en la conversación.
2. A la derecha ves los últimos intercambios.
3. Escribe abajo y presiona `Enter`. El panel lo pega en la pestaña correcta de VS Code y confirma que llegó.

También hay respuestas rápidas («dale», «sí, continúa», «súbelo»…) debajo de la conversación. Para adjuntar un
archivo, arrástralo o pégalo con `Ctrl+V`.

> Mientras envía, el panel trae VS Code al frente un momento. Es normal: está escribiendo por ti.

### Aprobar permisos

Cuando Claude quiere ejecutar un comando o editar un archivo, la sesión se pone 🔴 y el panel muestra **qué** quiere
hacer (el comando completo o el cambio en el archivo).

- **Uno por uno:** botones **Aprobar** / **Rechazar** en la tarjeta del permiso.
- **Varios a la vez:** botón **Aprobar aquí** de la barra superior. Lista todos los pendientes; los riesgosos (borrar
  archivos, comandos peligrosos) se marcan aparte y no se aprueban en bloque.
- **Auto-aceptar (⚡):** se activa por sesión. Aprueba solo los permisos de esa sesión mientras trabaja. Úsalo en tareas
  largas que ya revisaste; nunca responde preguntas con opciones.

Aprobar desde el panel es exactamente el mismo clic que harías en VS Code: no salta ninguna regla de permisos.

### Responder preguntas con opciones

A veces Claude pregunta «¿prefieres A, B o C?». En la tarjeta aparecen las opciones como botones; elige una y el panel
la marca y la envía en VS Code. Si no puede (por ejemplo, la pregunta permite varias opciones), te avisa y te ofrece
**Abrir** para elegir en VS Code.

### Ir a la conversación en VS Code

Botón **VS Code** del detalle, o `Enter` sobre la sesión seleccionada.

### Ordenar tu lista

| Acción | Cómo | Para qué |
|---|---|---|
| Fijar | `p` o el chinche | Mantener arriba lo importante |
| Archivar | `a` | Ocultar lo que ya no importa. Vuelve sola si hay actividad nueva |
| Marcar como vista | `v` | Quitar el «Sin ver» |
| Nota | `n` | Recordatorio corto: Bloqueo, En validación, Listo o Info |
| Renombrar | `r` | Un título propio en vez del que puso Claude |

Selecciona varias con `x` (o `Ctrl+clic`) para hacerlo en lote.

### Buscar en todas tus conversaciones

Escribe en la caja de arriba (`/` para ir directo). Filtra la lista mientras escribes; con `Enter` busca el texto en
**todas** tus conversaciones de los últimos días, sin importar tildes.

### Ver tu día

Botón ☀ **Día** o tecla `h`: línea de tiempo de lo que hiciste hoy, por repo, con PRs y archivos. Sirve para el daily o
para reportar avances.

### Evitar pisarte

Si dos chats abiertos editan **el mismo archivo** o trabajan en **el mismo repo**, la sesión muestra un aviso de choque.
Revisa antes de que uno haga commit de los cambios del otro.

> Solo detecta cambios hechos con las herramientas de edición de Claude. Si Claude modifica un archivo con comandos de
> terminal, ese cambio no se ve (ver [problemas conocidos](problemas-conocidos.md)).

## Proyectos: memoria para retomar temas

Un chat largo se vuelve lento y caro, y los temas duran más que un chat. Proyectos guarda **en qué quedó cada tema**
para empezar un chat nuevo con solo lo necesario.

- **Ficha** (`ficha.md`, máximo ~4.500 caracteres): el estado actual del proyecto. Objetivo, qué está hecho, qué falta,
  decisiones y bloqueos.
- **Hilos** (`hilos/<nombre>.md`): la bitácora de cada línea de trabajo dentro del proyecto.

**Cómo se usa:**

1. En la vista **Proyectos**, crea un proyecto y uno o más hilos.
2. Asigna tus chats a un hilo (el panel sugiere a cuál pertenece cada chat).
3. El **escribano** (un modelo barato, Haiku) lee lo nuevo de cada chat asignado y actualiza su hilo solo. Cuesta
   fracciones de centavo por pasada.
4. Cuando terminas una línea de trabajo, **Terminar** cierra la pestaña al instante y, en segundo plano, guarda lo
   último en el hilo y actualiza la ficha. En la sesión principal de un proyecto (sin hilo), la conversación va
   directo a la ficha. Sin proyecto, solo cierra.
5. Para retomar otro día: abre un chat nuevo y pídele que lea la ficha (y el hilo que toque). No necesitas reabrir la
   conversación gigante.

Cada cambio en fichas e hilos queda en un historial (git) con quién lo hizo: tú, el panel o el escribano. Desde el
historial puedes ver diferencias y **restaurar** una versión anterior.

**Qué más muestra cada proyecto:**

- **Hilos por estado**: *Te espera* (un chat pide permiso o te hizo una pregunta), *Trabajando*, *Listo para revisión*
  (su PR está abierto), *Aterrizando* (su PR está aprobado), *Quieto* y *Resuelto*. Un hilo se resuelve con el botón
  ✓✓, solo cuando sus PR se completan, o tras 7 días sin actividad. El punto rojo en la lista cuenta los que te esperan.
- **Próximos pasos con ▶**: arranca un paso como hilo nuevo, con nombre y objetivo ya puestos.
- **Instrucciones del proyecto** (`instrucciones.md`): reglas fijas (convenciones, qué no tocar, cómo probar). No es el
  estado y no se pierde al consolidar la ficha. Los chats nuevos del proyecto las reciben en su primer mensaje. Se llenan
  solas: cuando dices en un chat una regla que vale para después («siempre…», «no toques…», «usa X», «no, eso no»), el
  escribano la agrega a la sección **Reglas aprendidas**, con fecha y chat, sin tocar lo que escribiste a mano. Para un
  proyecto que ya existe, **Proponer** (en el editor) arma un borrador con la ficha y los hilos; se guarda solo si lo
  apruebas.
- **No repetir** (en la ficha): errores e intentos fallidos que sirven a cualquier chat del proyecto. Los de un hilo van
  a su sección «Errores y lo que se probó»; los de la sesión principal (sin hilo) los anota el escribano mientras
  trabajas, sin esperar a «Terminar».
- **Uso del mes**: cuánto costó cada proyecto e hilo (equivalente a la API).
- **Avisos y perfil** del proyecto: elige si sus chats avisan como siempre, en cada turno o solo cuando te necesitan, y
  qué modelo se sugiere para sus chats nuevos.
- **Archivar**: oculta el proyecto y silencia sus avisos; se recupera desde el chip «Archivados».

### Espacio de trabajo de un chat

El ícono de tablero en la cabecera de un chat (o la tecla `w`) abre su **espacio de trabajo**: una página para retomar
el chat sin releerlo. De arriba hacia abajo:

1. **Ahora**: estado en una línea, lo urgente, el plan con sus fases, la pregunta que Claude te hizo y sigue sin
   respuesta, y los pendientes.
2. **Plano**: el sistema que se construye, por zonas, con cada pieza según su estado (ya existía, hecho, en curso,
   pendiente). Toca una pieza para ver qué es, sus archivos, commits y notas.
3. **Antes · Ahora · Después** y **Por qué este camino** (las cifras que se midieron), si el chat cambia cómo funciona algo.
4. **Mapa de riesgos**: probabilidad × impacto (un juicio cualitativo de Haiku a partir de lo conversado).
5. **Preguntas y respuestas**: ¿qué se busca?, ¿dónde vamos?, ¿qué me toca?, ¿qué falló?… armadas con los mismos datos.
6. **Código** y **plano de cambios**, si el chat cambia código: las piezas clave con su flujo antes y después y el diff
   real debajo, y la arquitectura completa marcando lo agregado, cambiado, quitado y pendiente.

Cada sección aparece solo si el chat tiene de qué hablar en ella.

- Viene **apagado en todos los chats**. Se prende con el switch «Actualizar en cada turno» del modal.
- Con el switch prendido, Haiku lo pone al día al final de cada turno del agente (unos 30 s después de que termina).
  La primera pasada lee el tramo más reciente de la conversación. «Actualizar ahora» no espera el fin del turno.
- **El código lo lee el panel con git, no Haiku**: commits desde la rama base (`origin/develop`, `origin/main`…) y lo
  que está sin commit, en los repos o worktrees donde el chat trabaja. Haiku solo explica; solo se le vuelve a
  preguntar cuando los diffs cambian.
- Si el chat usó el modo plan, el plan aprobado se guarda tal cual y Haiku solo marca el avance de sus pasos.
- Cuando cambia el plan o la arquitectura, la versión anterior queda en el selector de versiones (las últimas 10).
- Cada actualización cuesta una o dos llamadas a Haiku; el costo acumulado se ve en la cabecera del modal.
- **Si el chat es de un proyecto** (lo nombra en su primer mensaje o está asignado), su espacio queda acotado: una
  franja arriba dice qué fase del proyecto avanza y enlaza al espacio del proyecto, y lo global (plano, historia,
  mediciones, riesgos) no se repite aquí. El botón «Ver proyecto» del modal salta al del proyecto y «←» vuelve.

### Espacio del proyecto

En la vista de proyectos, **«Espacio del proyecto»** abre la vista global del pseudoproyecto: el objetivo, **todas las
fases de punta a punta** con su estado y evidencia, el plano completo, antes · ahora · después del sistema, las
mediciones que justifican el proyecto, los riesgos, los **chats que lo empujan** (qué fase avanza cada uno y dónde va) y
el código de todos los repos de esos chats.

- La primera vez se crea al abrirlo («Crear el espacio del proyecto»). Después se pone al día solo cuando cambian la
  ficha, un hilo o el espacio de alguno de sus chats, como mucho cada 10 minutos. El switch «Actualizar solo» lo apaga.
- **Es derivado**: Sonnet lee la ficha, los hilos, las historias vinculadas y los espacios de los chats (no las
  conversaciones). Nunca escribe en la ficha; ante una duda, mandan la ficha y los hilos.
- **Las fases quedan ancladas**: mientras la ficha no cambie, el objetivo y los nombres y el orden de las fases se
  conservan; cada pasada solo actualiza su estado. Cuando el escribano consolida la ficha, pueden volver a derivarse.
- Lo arma **Sonnet con esfuerzo alto** (el espacio de cada chat sigue con Haiku). En una comparación a ciegas de
  Opus, Sonnet y Haiku en esfuerzo medio y alto, Sonnet alto dio casi la calidad de Opus alto a menos de la mitad
  del precio. El esfuerzo deja el pensamiento prendido, así que la pasada tarda más (hasta 10 min). Para cambiarlo:
  `PANEL_ESPACIO_PROYECTO_MODEL` (`escriba` = modelo del escribano) y `PANEL_ESPACIO_PROYECTO_EFFORT`
  (`medium`, `low`, o `off` para la llamada sin pensamiento de antes).
- **Los commits los pone git**: la pasada recibe los commits de cada rama de los chats del proyecto, y esos hashes
  mandan sobre los que cite la ficha (que puede estar desactualizada).

### Pizarra de arquitectura del proyecto

El grupo **Pizarra** del espacio del proyecto abre, en otra pestaña, una pizarra interactiva: el tablero de la
arquitectura (grupos, piezas y flujos), el espejo del código con hoy · con el plan · cambios, y un **recorrido
numerado** que explica cada bloque cambiado (qué hace, cómo era antes, cómo encaja, con sus fuentes).

- **Datos**: el modelo del producto (`arquitectura.js`, y si los hay `flujos_def.js` y un recorrido) se importa una vez:
  `node scripts/pizarra_importar.mjs <carpeta> <proyecto>`. Queda en `<DATA_DIR>/pizarra/<proyecto>/`
  (`PANEL_PIZARRA_DIR` lo cambia). El objetivo, el plan y los commits salen vivos del espacio del proyecto.
- **Código**: rehace la copia del código desde los repos con git de solo lectura (rama del espacio contra su base).
- **Plan ya fusionado o chats sin repos**: si la carpeta de la pizarra trae `codigo_plan.json` (repos con su commit del
  plan y su base fijos, archivos, hunks y piezas), ese código reemplaza al del espacio del proyecto. Así la pizarra sigue
  mostrando el cambio después de que la rama entró a develop, cuando el espacio ya no ve sus commits. El importador lo
  copia si está en la carpeta de origen.
- **Recorrido**: regenera las tarjetas con **Sonnet esfuerzo alto** (`PANEL_PIZARRA_MODEL`, `PANEL_PIZARRA_EFFORT`). Se
  conservan número, orden y capítulo de cada bloque; los bloques nuevos entran junto a su vecino del mismo archivo.
  Cada tarjeta se valida (frases, español, fuentes, sin correos ni secretos); si no pasa tras un reintento, queda la
  anterior. Unas 75 tarjetas tardan varios minutos y cuestan del orden de US$ 4. Un archivo nuevo largo se reparte en
  varias tarjetas por secciones (funciones, clases o celdas; claves o ítems en YAML; títulos en Markdown), de 50 a
  160 líneas cada una.
- Ruta: `/api/flujos/<proyecto>/pizarra/`.

### Jefe: escribe qué quieres y te lleva al chat correcto

El botón **Jefe** de la barra (en el celular, la caja de arriba de Inicio) recibe un mensaje libre, por ejemplo «agrega al panel un chat que enrute mis mensajes». El panel:

1. Le pregunta a Haiku (el mismo modelo aislado del escribano, unos US$ 0,02 y pocos segundos) a qué proyecto va y si es **seguir un hilo**, **hilo nuevo**, **retomar el proyecto**, **proyecto nuevo** o **chat suelto**.
2. Si está seguro, crea el hilo si hace falta y lanza una **sesión del panel** (CLI) con el mismo primer mensaje que usan «Seguir hilo», «Nuevo hilo» o «Retomar» más lo que escribiste, así que el escribano la sigue igual que siempre. El modelo y el esfuerzo salen del perfil del proyecto o, si no tiene, de las palabras del mensaje.
3. Te abre esa sesión para seguir iterando.

Si duda (confianza bajo 0,85 con alternativas en otro proyecto, o bajo 0,75), te muestra 2 o 3 opciones y eliges con un toque; «Armarla a mano» abre «Nueva sesión» con tu mensaje. Un **proyecto nuevo** nunca se crea sin que lo elijas. Si el modelo no responde, las opciones salen de las palabras del mensaje (nombre del proyecto o del hilo, AB#). Requiere las sesiones con CLI (`config.cliSessions`) y el escribano encendido.

**Escribir en un chat abierto y varias tareas.** En modo Derivar el Jefe también ve los chats abiertos (sesiones del panel y pestañas de VS Code vivas de las últimas 48 h). Si tu mensaje es para uno de ellos («dile al chat de alertas que corra los tests»), le escribe ahí en vez de abrir otro; si ese chat está trabajando, primero pregunta. Si el mensaje pide varias cosas que van a lugares distintos, las separa y te muestra cada tarea con su destino: «Lanzar las N» o «Tratarlo como una sola».

### Jarvis: el modo que maneja el panel

Arriba del Jefe hay dos modos: **Derivar** (lo de arriba: una decisión barata por mensaje) y **Jarvis**. Jarvis es una sesión del panel (Sonnet, esfuerzo medio) que sigue viva entre mensajes y usa la CLI del panel (`node src/cli.mjs …`):

- Responde preguntas de estado («¿qué me espera?», «¿en qué va el proyecto X?») leyendo sesiones, pendientes y fichas. Esas lecturas no piden permiso.
- Deriva trabajo con `derivar` (no lo hace él: no edita archivos ni repos).
- Hace acciones: aprobar o rechazar permisos, escribir en un chat, archivar, marcar hilos, terminar. Antes te dice qué va a hacer y te pregunta; además, cada orden que cambia algo pasa por el permiso normal del panel.
- Cuando lanza o escribe en un chat, deja un enlace «Abrir chat» que te lleva a esa conversación (en el PC y en el celular).

«Conversación nueva» archiva la conversación actual con Jarvis y el próximo mensaje empieza de cero (conviene cuando la conversación se alarga: cada mensaje relee su contexto).

### Hablarle a Jarvis (PC)

En el PC, con Chrome o Edge, a Jarvis se le habla:

- **Pulsar para hablar:** el micrófono de la barra de arriba, o `Alt+J` desde cualquier parte del panel. Dices lo que quieres y Jarvis contesta en voz alta, en una o dos frases. `Esc` lo calla.
- **Manos libres:** clic derecho en el micrófono, o la casilla en el Jefe › Jarvis. El panel escucha siempre y atiende solo lo que empieza con «Jarvis…» («Jarvis, ¿qué me espera?»). Si dices solo «Jarvis», espera la orden unos segundos.
- **Permisos y preguntas por voz:** cuando Jarvis pide permiso para una acción, te lo dice y puedes contestar «sí» o «no». Si te pregunta con opciones, las lee con su número: di «la segunda» o el nombre de la opción. Si no te entiende, vuelve a preguntar; nunca adivina. Las preguntas con varias partes se responden en la pantalla.
- Abajo a la derecha aparece una burbuja con lo que oyó, lo que responde Jarvis y botones para abrir el chat o la conversación.
- «Leer sus respuestas en voz alta» y la **velocidad** de la voz (0,8× a 2×) se ajustan en el Jefe › Jarvis.

El dictado lo hace el navegador: Chrome manda el audio a Google y Edge a Microsoft, así que necesita internet. En el celular no funciona, porque el navegador solo permite el micrófono en `http://127.0.0.1` o con HTTPS; ahí usa el micrófono del teclado.

## Desde el celular (Wi-Fi de casa)

Con el celular en el **mismo Wi-Fi** que el PC puedes abrir el panel en su navegador: ver quién te espera, leer, responder y
aprobar.

1. En el PC: **Ajustes › Celular** y prende «Acceso desde el celular». Muestra la dirección, p. ej. `http://192.168.1.34:7820`.
2. Pulsa **Emparejar celular** y escanea el QR con la cámara. El código sirve una sola vez y vence en 5 minutos.
3. Listo: ese celular queda emparejado 90 días. En la misma pestaña ves los dispositivos y puedes **revocar** uno.

Desde el celular el panel abre su **versión para el celular** (`/m`), hecha aparte del panel de escritorio y pensada
para una mano. Abajo hay tres pestañas:

- **Inicio**: lo que **te necesita**, con la acción en la misma tarjeta: Aprobar o Rechazar un permiso (con el comando a
  la vista y un aviso si es riesgoso), elegir la opción de una pregunta o responder rápido («Sí, dale», «Sigue»…) a una
  sesión que terminó preguntándote algo. Debajo, lo que está **trabajando** y lo que espera **tu turno**. El número rojo
  de la pestaña cuenta lo que te necesita.
- **Chats**: todas las sesiones, con filtro. Al tocar una se ve como una app de mensajería: tus mensajes a la derecha,
  las respuestas a la izquierda, los pasos de herramientas plegados, el permiso pendiente sobre la caja de respuesta y
  respuestas rápidas. **⋯** muestra estado, repo, modelo, contexto y los archivos que generó (se abren en el celular).
- **Proyectos**: estado, **▶ Retomar proyecto** y cuatro pestañas: Pasos (▶ arranca un próximo paso como hilo nuevo),
  Hilos (se leen completos, con **▶ Seguir este hilo**), Chats y Ficha.

Arriba, **🔎** busca en todas las conversaciones y **⋯** abre VS Code (estado, traer al frente, reiniciar: avisa qué
turnos se cortarían), Actualizar y **Versión completa**. **＋** lanza una sesión nueva, que corre en el PC con el CLI de
Claude: eliges qué hacer, la carpeta y el tipo de tarea (sugiere modelo y esfuerzo).

Responder o aprobar una sesión de **VS Code** desde el celular funciona si VS Code puede traer esa pestaña al frente en el
PC; si estaba mostrando otra y no lo logra, avisa «VS Code estaba mostrando otra pestaña» y no escribe nada. Las sesiones
que corre el panel (CLI) no dependen de VS Code.

Si el celular no carga la página: la red de Windows debe ser **Privada** (Configuración › Red › Wi-Fi) y el firewall debe
dejar pasar el puerto. La primera vez Windows puede preguntar si Node.js puede usar redes privadas: acepta. Si no
pregunta, en PowerShell como administrador:

```powershell
New-NetFirewallRule -DisplayName "Claude Session Panel (Wi-Fi)" -Direction Inbound -Protocol TCP -LocalPort 7820 -Profile Private -Action Allow
```

No lo prendas en redes de oficina ni públicas: va sin cifrar y desde el panel se aprueban permisos.

## Atajos de teclado

| Tecla | Acción |
|---|---|
| `j` / `k` | Bajar / subir por las sesiones |
| `Enter` | Abrir en VS Code |
| `e` | Escribir una respuesta |
| `f` | Modo lectura (conversación a pantalla completa) |
| `g` | Cambiar de vista |
| `h` | Día |
| `Alt+J` | Hablarle a Jarvis (`Esc` lo calla) |
| `/` | Buscar |
| `x` | Seleccionar para acciones en lote |
| `v` · `p` · `a` · `n` · `r` | Vista · fijar · archivar · nota · renombrar |
| `w` | Espacio de trabajo del chat |
| `,` | Ajustes |
| `?` | Ver todos los atajos |
| `Esc` | Cerrar |

## Privacidad

- Todo queda **en tu equipo**. El panel solo escucha en `127.0.0.1`: nadie más en la red puede abrirlo. Salvo que
  prendas **Ajustes › Celular**: entonces lo abren, en tu Wi-Fi, solo los celulares que emparejaste con el QR.
- Lee las conversaciones que Claude Code ya guarda en tu carpeta `~/.claude`. No las envía a ningún lado.
- **No lo compartas como servidor** ni lo expongas en la red: vería todas tus conversaciones. Cada persona instala el
  suyo.
- La voz de Jarvis usa el dictado del navegador: el audio va al servicio de Google (Chrome) o Microsoft (Edge).
- El escribano usa tu propia cuenta de Claude (el mismo `claude` que usa VS Code).

## Si algo no funciona

| Síntoma | Solución |
|---|---|
| El navegador dice que no puede conectar | `powershell -ExecutionPolicy Bypass -File scripts\panel.ps1 -Action Start` |
| «Enviar» no llega al chat | `scripts\panel.ps1 -Action Install` (crea el atajo que falta) |
| VS Code se escondió y no se puede sacar, o desapareció pero sigue en el Administrador de tareas | Botón **VS Code** de la barra: «Traer al frente» y, si no basta, «Reiniciar VS Code». Sin panel: `powershell -ExecutionPolicy Bypass -File scripts\reiniciar-vscode.ps1` |
| Quiero ver qué está usando el panel | Abre `http://127.0.0.1:7820/api/diagnostico` |

Más casos en [problemas conocidos](problemas-conocidos.md). Los registros quedan en
`%LOCALAPPDATA%\claude-session-panel\logs`.

## Actualizar y desinstalar

```powershell
cd claude-vs-code-session-panel
git pull                                                              # actualizar
powershell -ExecutionPolicy Bypass -File scripts\panel.ps1 -Action Restart

powershell -ExecutionPolicy Bypass -File scripts\panel.ps1 -Action Uninstall   # desinstalar
```

`Uninstall` quita el arranque automático y detiene el panel. Tus proyectos quedan en
`%LOCALAPPDATA%\claude-session-panel`; bórralos a mano si ya no los quieres.
