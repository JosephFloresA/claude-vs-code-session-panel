# Novedades

Lo nuevo y lo ajustado en cada versión del panel, contado para quien lo usa. El detalle técnico (archivos, rutas de
la API, configuración) está en el [CHANGELOG](CHANGELOG.md).

---

## Próxima versión

### ✨ Nuevo

**Estado de tus proyectos, listo para presentar**
En la vista **Estado** ves cada proyecto con sus avances, bloqueos y qué sigue, y marcas cuáles quieres mostrar a tu jefe (todo parte apagado). Armas
una versión, la revisas y la conviertes en un PPT con un botón.

**Resumen de la actividad real**
Un botón nuevo en la vista Estado arma el resumen a partir de lo que se hizo de verdad (work items y PR de Azure DevOps y todas tus conversaciones con
Claude), no de las fichas. Primero **buscas tus frentes de trabajo**, eliges cuáles mostrar y luego **generas el PPT**. Ves el avance mientras corre, puedes
cancelarlo y, si cierras el panel, la lista de frentes se recuerda.

**Chats en espera de validación**
- Marca un chat como **«En validación»** (botón en Estado / Nota, la tecla `l` o, con varios seleccionados, el botón de
  la barra de abajo) y baja a una sección propia, **«En espera de validación»**, al final de la Bandeja.
- Esos chats dejan de sumar en «sin ver» y «tu turno», y en el número de la pestaña. Si alguno te pide algo o vuelve
  a trabajar, sube solo a su lugar normal (y, si termina, te avisa como siempre).
- Para sacarlo, aprieta de nuevo «En validación» (o `l`).

**Espacio de trabajo de un chat**
- Un botón en la cabecera del chat (o la tecla `w`) abre su **espacio de trabajo**: qué se está haciendo ahora, el
  plan con sus fases, un plano de la arquitectura, el código que cambió, los riesgos y las mediciones.
- Viene apagado. Prende «Actualizar en cada turno» en los chats que quieras seguir: se pone al día solo al final de
  cada respuesta, con un costo bajo por turno.
- Si el chat es de un proyecto, el espacio muestra solo lo de ese chat y enlaza al espacio del proyecto.

**Espacio del proyecto**
- En la vista de proyectos, «Espacio del proyecto» muestra el panorama completo: objetivo, todas las fases con su
  estado, el plano entero, cómo era antes y cómo queda, mediciones, riesgos y qué chats empujan cada fase.
- Se arma solo desde la ficha, los hilos y los espacios de sus chats, y se pone al día cuando cambian. Nunca escribe
  en la ficha.

**Pizarra de arquitectura**
- Desde el espacio del proyecto, «Pizarra» abre en otra pestaña un tablero del sistema, el código tal como queda con
  el plan comparado con el de hoy, y un **recorrido numerado** que explica cada cambio: qué hace, cómo era antes, cómo
  encaja y de dónde sale.
- «Código» vuelve a copiar el código de los repos (solo lectura) y «Recorrido» reescribe las explicaciones.
- Se activa por proyecto importando su modelo de arquitectura una vez (ver la guía de uso).
- Sirve también para proyectos ya terminados: se le puede fijar el código del plan (antes y después) aunque la rama
  ya esté en develop.
- Los archivos nuevos largos se explican por partes, una tarjeta por cada sección, en vez de una sola tarjeta.

### 🐞 Arreglado
- «Código» de la pizarra ya no falla cuando la arquitectura incluye fuentes externas sin repo propio.

### 🔧 Ajustado
- **Explicaciones de mejor calidad:** el espacio del proyecto y el recorrido de la pizarra usan Sonnet con esfuerzo
  alto. En una comparación a ciegas entre modelos dio casi la calidad del más caro a menos de la mitad del precio.
  A cambio, cada pasada tarda algo más.

---

## 0.2.0 · 9 de diciembre de 2026

### Lo destacado

- 👁 **¿Murió el CLI o sigue esperando?** Ahora se distingue. Cada sesión abierta tiene un **pulso** junto a su
  estado, y las que dicen «tu turno» pero en realidad esperan a sus subagentes pasan a **Monitoreando**.
- 📱 **El panel en el celular.** Ábrelo desde el teléfono en el Wi-Fi de casa escaneando un QR, con una versión
  móvil propia.
- 🧑‍✈️ **Jefe y Jarvis.** Escribe un solo mensaje y el panel elige proyecto e hilo, abre la sesión y te lleva a ella.
  O conversa con Jarvis, también por voz.
- 🗂 **Proyectos más completos:** estados por hilo, instrucciones fijas, costo del mes y avisos por proyecto.
- 💸 **Menos gasto:** indicador de caché y contexto por sesión, perfiles de modelo por tarea y la pestaña «Costos del mes».

### ✨ Nuevo

**Saber si una sesión sigue viva**
- **Pulso** junto al estado de cada sesión abierta. Pasa el mouse encima para ver el detalle.
  - «con latido»: está trabajando y escribió hace poco.
  - «quieta»: está viva y espera tu turno.
  - «N subagente(s)» o «monitoreando»: espera a sus subagentes o a un comando.
  - «sin señal»: dice que trabaja, pero hace rato que no escribe.
  - «CLI muerto»: el proceso ya no es el de Claude.
  - «sin proceso»: está dormida y el próximo mensaje la retoma.
- **Estado nuevo, Monitoreando.** Una sesión que cerró su turno pero dejó subagentes o un comando trabajando ya no
  aparece como «Tu turno». Va junto a las que trabajan, cuenta como «trabajando» y no te pide nada. Cuando sus
  subagentes terminan, el panel te avisa igual que cuando termina un turno.

**Desde el celular**
- Abre el panel desde el teléfono en el Wi-Fi de casa. Se empareja con un código QR.
- Versión móvil hecha para el teléfono (`/m`): bandeja, chat, proyectos, sesión nueva, búsqueda, archivos y VS Code.

**Jefe y Jarvis**
- **Jefe:** escribes lo que quieres y elige el proyecto y el hilo, abre una sesión del panel y te lleva a ella. También
  puede mandar el mensaje a un chat que ya está abierto o dividirlo en varias tareas.
- **Jarvis:** una conversación larga que maneja el panel por ti. Te dice qué te espera, deriva trabajo y te pide
  confirmación antes de actuar.
- **Voz de Jarvis en el PC:** mantén Alt+J para hablarle o di «Jarvis…» con manos libres. Te responde en voz alta,
  puedes aprobar permisos hablando y elegir la velocidad de la voz.

**Proyectos**
- **Hilos por estado:** Te espera, Trabajando, Listo para revisión, Aterrizando, Quieto y Resuelto. Se calculan solos
  a partir de los chats y de los PR. También puedes resolver o reabrir un hilo a mano.
- **Instrucciones del proyecto:** reglas fijas, aparte de la ficha, que todos los chats del proyecto leen al empezar.
  El escribano propone reglas nuevas a partir de lo que vas corrigiendo.
- **«No repetir» y «Errores y lo que se probó»:** el escribano anota lo que falló y lo que se intentó, para que el
  próximo chat no lo repita.
- **Próximos pasos con ▶:** cada paso de la ficha abre un hilo nuevo con el nombre y el objetivo ya puestos.
- **Por proyecto:** uso y costo del mes, avisos propios (normal, solo cuando te necesita o en silencio), archivar y
  perfil de modelo por defecto.
- **Seguir desde la ficha** con la sesión nueva heredando la nota, la fijación, el auto-aceptar, el título y el hilo.
- **Chats sueltos:** los chats sin proyecto quedan en un índice agrupado por tema, que sugiere cuáles parecen un
  proyecto.
- **Chats incógnito:** no entran a proyectos ni al escribano, y al cerrarse se borran del equipo.

**Sesiones del panel (CLI) y costos**
- **«Nueva CLI»:** sesiones que maneja el panel sin abrir una pestaña en VS Code, con los mismos botones (enviar,
  aprobar, responder, interrumpir). Puedes pasar una sesión de VS Code al CLI y de vuelta.
- **Perfiles por tarea:** Mecánica, Consulta, Implementación, Difícil y General. Cada uno elige modelo y esfuerzo, y
  el panel sugiere uno según tu primer mensaje.
- **Tarea verificable:** pones un comando de verificación y, si falla, el panel insiste subiendo primero el esfuerzo
  y después el modelo.
- **Caché y contexto a la vista:** «caché vence en N min», «caché fría · ~US$ X» y aviso cuando el contexto se pone
  caro.
- **Costos del mes:** en qué se va el gasto, por día, por modelo y las sesiones más caras.

**VS Code y herramientas**
- **Botón VS Code:** encuentra un VS Code minimizado, oculto o «fantasma» y lo trae al frente o lo reinicia.
- **CLI `claude-sessions`** para que otros chats consulten choques, proyectos y fichas, y también actúen sobre el
  panel: responder, enviar, archivar, abrir y derivar.

### 🔧 Ajustado
- **«Terminar»** cierra la pestaña al instante y guarda el hilo en segundo plano.
- **Choques:** avisan apenas otra sesión abierta tocó el mismo archivo o repo, sin esperar a que haya dos, también
  fuera de las carpetas de trabajo.
- **Detalle de la sesión:** con zoom o con la ventana baja, la pregunta pendiente y la respuesta ya no tapan la
  conversación.
- **Tarjetas de hilos y chats** más anchas en Proyectos.
- **Reiniciar VS Code** usa la misma lógica que el botón y ya no reinicia una ventana sana.

### 🐞 Arreglado
- VS Code se volvía a abrir como «[Administrator]» cuando el panel corría elevado.
- La CLI no reconocía «(esta sesión)».
- Los chats incógnito dejaban la carpeta de adjuntos del panel.

---

## 0.1.0 · 26 de noviembre de 2026

Primera versión pública, **beta**. El panel sale del repo de gestión donde vivía y pasa a ser un proyecto propio.

- **Instalación** en un paso (`scripts/panel.ps1 -Action Install`), con un `config.json` único y varios perfiles.
- **Estado de los PR** de GitHub y Azure DevOps (este último, opcional).
- **Mensajes claros** si el puerto está ocupado o la configuración está mal.
- **Arreglos encontrados al probar en un Windows limpio:**
  - Responder preguntas con opciones desde el panel.
  - Enviar texto al chat.
  - Abrir un chat sin carpeta.
  - El escribano sin el CLI instalado.
