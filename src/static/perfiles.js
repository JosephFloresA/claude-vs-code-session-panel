// Perfiles de tarea: qué modelo y qué esfuerzo conviene según el tipo de trabajo, decidido AL EMPEZAR la sesión
// (cambiar de modelo a mitad de sesión reescribe toda la caché; cambiar el esfuerzo no, en Opus 5.5 y Sonnet 5.5).
// Base: guía de costos de Claude Code («Sonnet handles most coding tasks well… reserve Opus for complex
// architectural decisions») y lo medido en las transcripciones (src/costos.mjs).

export const PERFILES = [
  { id: "mecanica", nombre: "Mecánica (PPT, documentos, datos, git, fichas)", model: "sonnet", effort: "medium",
    porque: "Sigue una plantilla o un procedimiento conocido: Sonnet cuesta la mitad por token." },
  { id: "consulta", nombre: "Consulta o exploración (buscar, entender, estado)", model: "sonnet", effort: "low",
    porque: "Leer y resumir no necesita razonamiento profundo." },
  { id: "implementacion", nombre: "Implementación (planificar y escribir código)", model: "opusplan", effort: "medium",
    porque: "Opus planifica en modo plan y Sonnet ejecuta: cada paso de un modo al otro reescribe la caché, conviene un plan y una ejecución." },
  { id: "dificil", nombre: "Arquitectura, depuración difícil o revisión de PR", model: "opus", effort: "high",
    porque: "Decisiones caras de equivocar: el modelo más capaz." },
  { id: "general", nombre: "General (Opus, esfuerzo medio)", model: "opus", effort: "medium", porque: "Lo de siempre." },
];
export const perfil = (id) => PERFILES.find((p) => p.id === id) ?? PERFILES.at(-1);

// Palabras que delatan el tipo de tarea. Se cuenta cuántas aparecen de cada grupo; gana el de más puntos y, si
// empatan o no hay ninguna, «general». Es una sugerencia: la persona elige.
const SENALES = {
  dificil: /\b(arquitect\w*|diseñ\w*|propuesta|decid\w*|adr|ds-\d+|revisar[- ]pr|revisa(r)? el pr|pull request|migraci\w*|estrategi\w*|depur\w*|por qu[eé] falla|race|concurren\w*|seguridad)\b/gi,
  implementacion: /\b(implement\w*|agreg\w*|añad\w*|crea(r)? (un|una|el|la) (función|endpoint|módulo|script|test|feature)|refactor\w*|arregl\w*|corrig\w*|bug|fix|test(s)?|prueba(s)?|feature|integr\w*)\b/gi,
  mecanica: /\b(ppt\w*|presentaci\w*|lámina\w*|diapositiva\w*|deck|document\w*|redact\w*|ficha|hilo|resum\w*|tabla|consulta\w* sql|sql|query|poblar|cargar datos|copiar|renombr\w*|git|commit|readme|traduc\w*|formato|plantilla|excel|csv|explicaci\w*|guía|manual|informe|reporte|correo|mail)\b/gi,
  consulta: /\b(busca\w*|dónde|donde está|qué hace|que hace|lista\w*|estado de|en qué estamos|qué sigue|explora\w*|entend\w*|revisa(r)? (el|la|los|las) (código|archivo|repo|carpeta)|lee la ficha)\b/gi,
};

/** Sugiere un perfil para el primer mensaje. → { id, puntos, motivo } */
export function sugerirPerfil(texto) {
  const t = String(texto ?? "");
  const puntos = Object.fromEntries(Object.entries(SENALES).map(([k, re]) => [k, (t.match(re) ?? []).length]));
  const orden = Object.entries(puntos).sort((a, b) => b[1] - a[1]);
  const [primero, segundo] = orden;
  if (!primero[1] || primero[1] === segundo[1]) return { id: "general", puntos, motivo: "sin señales claras" };
  return { id: primero[0], puntos, motivo: `${primero[1]} palabra(s) de «${perfil(primero[0]).nombre.split(" (")[0]}»` };
}

/** Texto corto para VS Code (donde el panel no puede fijar el modelo): qué escribir al empezar. */
export function comoEnVsCode(p) {
  const m = p.model === "opusplan" ? "/model opusplan" : `/model ${p.model}`;
  return `${m} y /effort ${p.effort}`;
}
