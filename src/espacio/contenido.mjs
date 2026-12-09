/**
 * Contenido del espacio de trabajo (v2): el esquema que pide Haiku en cada turno y su normalizacion.
 *
 * El JSON de Haiku se deja siempre en esta forma (largos maximos, valores permitidos, ids que existen), asi la pagina
 * (pagina.mjs) nunca recibe algo inesperado. Un contenido v1 guardado antes (sin contexto, piezas con tipo, etc.) se
 * normaliza igual: lo que falta queda vacio y la pagina oculta esa seccion.
 *
 * Las preguntas y respuestas de la pagina no vienen de Haiku: se arman de estos mismos campos (pagina.mjs).
 * El codigo (diffs) tampoco: lo trae codigo.mjs desde git y lo explica una pasada aparte.
 */

const s = (v, n) => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const uno = (v, permitidos, def) => (permitidos.includes(v) ? v : def);
const lista = (v, max, fn) => (Array.isArray(v) ? v : []).map(fn).filter(Boolean).slice(0, max);
const ident = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24);
const unicos = (xs) => xs.filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i);
const num = (v) => { const n = typeof v === "number" ? v : Number(String(v ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };

export const MAX_PLAN = 14_000;
export const ESTADOS_PASO = ["hecho", "en_curso", "pendiente", "descartado"];
export const ESTADOS_PIEZA = ["hecho", "en_curso", "pendiente", "existia"];
export const TIPOS_PEND = ["bloqueo", "pendiente", "pregunta"];
export const NIVEL_P = ["baja", "media", "alta"];
export const NIVEL_I = ["bajo", "medio", "alto"];
export const ESTADOS_RIESGO = ["por_validar", "aceptado", "mitigado"];

/** Deja el JSON de Haiku en la forma y los largos esperados; descarta lo que no cumple. */
export function normalizar(o = {}) {
  const a = o.arquitectura ?? {};
  const grupos = unicos(lista(a.grupos, 6, (g) => (ident(g?.id) && s(g?.nombre, 40) ? { id: ident(g.id), nombre: s(g.nombre, 40) } : null)));
  const gids = new Set(grupos.map((g) => g.id));
  const nodos = unicos(lista(a.nodos, 16, (n) => {
    const id = ident(n?.id);
    if (!id || !s(n?.nombre, 22)) return null;
    return {
      id, nombre: s(n.nombre, 22), detalle: s(n.detalle, 34),
      grupo: gids.has(ident(n.grupo)) ? ident(n.grupo) : "",
      // v1 traía «tipo» y no «estado»: esos nodos quedan como «existia»
      estado: uno(n.estado, ESTADOS_PIEZA, "existia"),
      fase: s(n.fase, 24), riesgo: n.riesgo === true,
      que: s(n.que, 300),
      archivos: lista(n.archivos, 8, (f) => s(f, 140) || null),
      commits: lista(n.commits, 4, (c) => s(c, 40) || null),
      notas: lista(n.notas, 4, (t) => s(t, 220) || null),
    };
  }));
  const ids = new Set(nodos.map((n) => n.id));
  const flujos = lista(a.flujos, 24, (f) => {
    const de = ident(f?.de), al = ident(f?.a);
    return ids.has(de) && ids.has(al) && de !== al ? { de, a: al, verbo: s(f.verbo, 18), estado: uno(f.estado, ESTADOS_PIEZA, "existia") } : null;
  });
  const cuadro = (c) => ({ titulo: s(c?.titulo, 60), texto: s(c?.texto, 360), pasos: lista(c?.pasos, 5, (p) => s(p, 26) || null) });
  const m = o.mediciones ?? {};
  return {
    objetivo: s(o.objetivo, 200),
    contexto: {
      problema: s(o.contexto?.problema, 400), meta: s(o.contexto?.meta, 300),
      glosario: lista(o.contexto?.glosario, 8, (g) => (s(g?.termino, 30) && s(g?.def, 200) ? { termino: s(g.termino, 30), def: s(g.def, 200) } : null)),
    },
    ahora: {
      linea: s(o.ahora?.linea, 160), haciendo: s(o.ahora?.haciendo, 240), espera: s(o.ahora?.espera, 160),
      siguiente: s(o.ahora?.siguiente, 200), alerta: s(o.ahora?.alerta, 90),
      pregunta: s(o.ahora?.pregunta?.texto ?? o.ahora?.pregunta, 300), pregunta_cuando: s(o.ahora?.pregunta?.cuando, 16),
    },
    plan: {
      titulo: s(o.plan?.titulo, 100), resumen: s(o.plan?.resumen, 60),
      notas: lista(o.plan?.notas, 4, (t) => s(t, 220) || null),
      pasos: lista(o.plan?.pasos, 14, (p) => (s(p?.texto, 120) ? {
        texto: s(p.texto, 120), estado: uno(p.estado, ESTADOS_PASO, "pendiente"),
        repo: s(p.repo, 40), entrega: s(p.entrega, 220), evidencia: s(p.evidencia, 220),
      } : null)),
      texto: typeof o.plan?.texto === "string" ? o.plan.texto.slice(0, MAX_PLAN) : "",
      fuente: o.plan?.texto ? "modo_plan" : "resumen",
      plan_at: o.plan?.plan_at ?? null,
    },
    arquitectura: {
      titulo: s(a.titulo, 120), resumen: s(a.resumen, 400), grupos, nodos, flujos,
      decisiones: lista(a.decisiones, 6, (d) => (s(d?.decision, 160) ? { decision: s(d.decision, 160), porque: s(d.porque, 200) } : null)),
    },
    historia: { antes: cuadro(o.historia?.antes), ahora: cuadro(o.historia?.ahora), despues: cuadro(o.historia?.despues) },
    mediciones: {
      titulo: s(m.titulo, 120), conclusion: s(m.conclusion, 300),
      series: lista(m.series, 4, (se) => {
        const barras = lista(se?.barras, 6, (b) => (s(b?.etiqueta, 40) && num(b?.valor) != null ? { etiqueta: s(b.etiqueta, 40), valor: num(b.valor), nota: s(b.nota, 60) } : null));
        return s(se?.titulo, 80) && barras.length ? { titulo: s(se.titulo, 80), unidad: s(se.unidad, 16), barras } : null;
      }),
    },
    riesgos: lista(o.riesgos, 10, (r) => (s(r?.texto, 200) ? {
      texto: s(r.texto, 200), prob: uno(r.prob, NIVEL_P, "media"), impacto: uno(r.impacto, NIVEL_I, "medio"),
      cobertura: s(r.cobertura, 220), estado: uno(r.estado, ESTADOS_RIESGO, "por_validar"),
    } : null)),
    decisiones: lista(o.decisiones, 12, (d) => (s(d?.texto, 160) ? {
      texto: s(d.texto, 160), porque: s(d.porque, 200), cuando: s(d.cuando, 16), quien: s(d.quien, 30), descartado: s(d.descartado, 160),
    } : null)),
    pendientes: lista(o.pendientes, 10, (p) => (s(p?.texto, 160) ? { texto: s(p.texto, 160), quien: s(p.quien, 40), tipo: uno(p.tipo, TIPOS_PEND, "pendiente"), critico: p.critico === true } : null)),
    errores: lista(o.errores, 10, (e) => (s(e?.que, 200) ? { cuando: s(e.cuando, 20), que: s(e.que, 200), arreglo: s(e.arreglo, 220) } : null)),
    inconsistencias: lista(o.inconsistencias, 5, (t) => s(t?.texto ?? t, 220) || null),
    datos: lista(o.datos, 20, (d) => (s(d?.etiqueta, 30) && s(d?.valor, 160) ? { etiqueta: s(d.etiqueta, 30), valor: s(d.valor, 160) } : null)),
    // chat que pertenece a un proyecto de flujos/: slug lo pone el servidor; fase = la fase del proyecto que avanza
    proyecto: { slug: s(o.proyecto?.slug, 60), fase: s(o.proyecto?.fase ?? o.fase_proyecto, 120) },
    repos: lista(o.repos, 4, (r) => (s(r?.ruta, 260) ? { ruta: s(r.ruta, 260), rama: s(r.rama, 120), base: s(r.base, 80) } : null)),
  };
}

export const ESQUEMA = `{
  "objetivo": "una frase: qué se quiere lograr en este chat",
  "contexto": {
    "problema": "por qué existe este trabajo: el problema de hoy, con sus cifras si las hay (1-2 frases)",
    "meta": "qué cambia cuando esté listo (1 frase)",
    "glosario": [ { "termino": "palabra del dominio que el lector necesita", "def": "definición corta" } ]
  },
  "ahora": {
    "linea": "estado en una línea, p. ej. «Fase 3 de 5 · re-ejecución en el mirror · run 123 RUNNING desde 11:40»",
    "haciendo": "en qué está el trabajo en este momento", "espera": "qué espera y de quién (vacío si nada)",
    "siguiente": "el próximo paso concreto", "alerta": "lo más urgente o crítico en ≤ 80 caracteres (vacío si nada)",
    "pregunta": { "texto": "la última pregunta de Claude al usuario que sigue SIN respuesta (vacío si no hay)", "cuando": "hh:mm" }
  },
  "plan": {
    "titulo": "nombre corto del plan vigente", "resumen": "≤ 60 caracteres, p. ej. «5 fases, 2 PR»",
    "notas": [ "reglas o acuerdos del plan que importan para leerlo (≤ 4)" ],
    "pasos": [ { "texto": "paso o fase", "estado": "hecho|en_curso|pendiente|descartado", "repo": "dónde ocurre", "entrega": "qué entrega", "evidencia": "commit, prueba o run que lo respalda" } ]
  },
  "arquitectura": {
    "titulo": "una frase que resume lo que muestra el plano",
    "resumen": "cómo queda armado lo que se construye o cambia, 1 a 3 frases",
    "grupos": [ { "id": "snake_case", "nombre": "zona del sistema (repo, job, volumen, catálogo…)" } ],
    "nodos": [ { "id": "snake_case", "nombre": "≤ 22", "detalle": "≤ 34", "grupo": "id de grupo",
                 "estado": "hecho|en_curso|pendiente|existia", "fase": "fase en que se construye", "riesgo": false,
                 "que": "qué es y qué hace", "archivos": ["ruta"], "commits": ["hash"], "notas": ["decisión, error o prueba ligada a esta pieza"] } ],
    "flujos": [ { "de": "id", "a": "id", "verbo": "≤ 18", "estado": "hecho|en_curso|pendiente|existia" } ],
    "decisiones": [ { "decision": "decisión de diseño", "porque": "su motivo" } ]
  },
  "historia": {
    "antes": { "titulo": "cómo era", "texto": "1-2 frases", "pasos": [ "3 a 5 pasos cortos del flujo de antes (≤ 26)" ] },
    "ahora": { "titulo": "dónde va", "texto": "...", "pasos": [ "..." ] },
    "despues": { "titulo": "cómo quedará", "texto": "...", "pasos": [ "..." ] }
  },
  "mediciones": {
    "titulo": "qué muestran las cifras", "conclusion": "qué se concluyó de ellas",
    "series": [ { "titulo": "qué se mide", "unidad": "s/bucket, h, GB…", "barras": [ { "etiqueta": "caso", "valor": 0, "nota": "contexto corto" } ] } ]
  },
  "riesgos": [ { "texto": "riesgo", "prob": "baja|media|alta", "impacto": "bajo|medio|alto", "cobertura": "qué se hace", "estado": "por_validar|aceptado|mitigado" } ],
  "decisiones": [ { "texto": "decisión", "porque": "motivo", "cuando": "dd-mmm hh:mm", "quien": "usuario | Claude | otra persona", "descartado": "alternativa descartada (vacío si no se dijo)" } ],
  "pendientes": [ { "texto": "qué falta", "quien": "usuario | Claude | otra persona", "tipo": "bloqueo|pendiente|pregunta", "critico": false } ],
  "errores": [ { "cuando": "dd-mmm hh:mm", "que": "qué falló", "arreglo": "cómo se resolvió o qué no repetir" } ],
  "inconsistencias": [ "cifras o hechos de la conversación que se contradicen y nadie aclaró" ],
  "datos": [ { "etiqueta": "Rama, Commit, PR, Run, Ruta, Tabla, Cifra…", "valor": "literal" } ],
  "repos": [ { "ruta": "carpeta local del repo o worktree donde el chat cambia código", "rama": "rama", "base": "rama base (origin/develop, origin/main…) o commit" } ]
}`;

export const REGLAS = [
  "- Parte del espacio vigente y corrígelo con lo nuevo de la conversación. Lo que la conversación nueva no toca, se queda igual.",
  "- «arquitectura»: solo si el chat diseña, construye o cambia un sistema. Hasta 6 grupos (las zonas, de izquierda a derecha en el orden en que fluyen los datos), 16 nodos y 24 flujos; cada flujo une dos ids que existen. «estado» de un nodo: lo que ya existía y no cambia = existia; lo que el chat construyó = hecho; lo que construye ahora = en_curso; lo que falta = pendiente. Si el chat no trata de un sistema, todo vacío.",
  "- «historia»: solo si el chat cambia cómo funciona algo (antes → ahora → después). «mediciones»: solo cifras numéricas que aparecen en la conversación, con su unidad; nunca inventes ni estimes valores.",
  "- «riesgos»: los que el chat menciona. prob e impacto son un juicio cualitativo tuyo a partir de lo dicho.",
  "- «decisiones» se acumulan (las 12 más importantes, la más reciente primero). «pendientes» y «ahora.pregunta» solo lo que sigue abierto: borra lo resuelto. «critico» solo si la conversación lo marca como crítico o bloqueante.",
  "- «errores»: fallas reales y su arreglo (sirven de «no repetir»). «inconsistencias»: solo contradicciones explícitas.",
  "- «repos»: las carpetas locales (rutas absolutas tal cual aparecen) donde el chat edita o commitea código, con su rama. Vacío si no cambia código.",
  "- «datos»: IDs, commits, ramas, PR, runs, rutas, tablas, URLs y cifras, copiados tal cual. Hasta 20, los más útiles para retomar.",
  "- «ahora» describe el último estado de la conversación, no el primero.",
  "- Escribe para alguien que conoce la técnica pero no este proyecto: frases cortas, sin relleno.",
];
