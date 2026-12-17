/**
 * Rutas de pseudoproyectos (ficha + hilos), escribano, historial y apertura de chats.
 *   GET  /api/flujos                              proyectos (sin el texto de fichas e hilos), choques, etiquetas
 *   GET  /api/flujos/texto?project=&file=         texto de la ficha (file vacio) o de hilos/<file>
 *   POST /api/flujos/proyecto                     { slug, title, objetivo, semillas, etiquetas }
 *   POST /api/flujos/hilo                         { project, name, objetivo }
 *   POST /api/flujos/hilo/guardar                 { project, file, markdown, mtime }
 *   POST /api/flujos/hilo/mover                   { project, file, destino }
 *   POST /api/flujos/hilo/sacar                   { project, file }
 *   POST /api/flujos/liberar                      { project, line }
 *   POST /api/flujos/etiquetas                    { project, etiquetas[] }   proyecto.json
 *   POST /api/flujos/historia                     { project, id }   vincula un work item (lo lee de ADO, solo lectura)
 *   POST /api/flujos/historia/lote                { project, ids[] } varias en un commit
 *   POST /api/flujos/historia/quitar              { project, id }
 *   POST /api/flujos/historia/refrescar           { project }       vuelve a leer de ADO sus historias
 *   GET  /api/flujos/sesiones                     { sid: { project, hilo, via } | { sugerencias[] } } de las sesiones de 7 dias
 *   POST /api/flujos/asignar                      { session, project, hilo, nuevo_hilo, objetivo, reciente }
 *   POST /api/flujos/desasignar                   { session }
 *   GET  /api/flujos/sesion/<id>                  estado del escribano para esa sesion
 *   GET  /api/flujos/<slug>/espacio               espacio del proyecto: { on, activo, contenido, version, estado, chats[] } (espacio/proyecto.mjs)
 *   GET  /api/flujos/<slug>/espacio/pagina?hist=&tema=   su pagina
 *   GET  /api/flujos/<slug>/espacio/hist          versiones anteriores
 *   POST /api/flujos/<slug>/espacio/ahora         actualizar ya (lo crea si no existe)
 *   POST /api/flujos/<slug>/espacio/activo        { activo } actualizacion automatica cuando cambian sus fuentes
 *   POST /api/flujos/sesion/guardar               { session }  fuerza su pasada del escribano
 *   POST /api/flujos/sesion/terminar              { session, cerrar? }  hilo → ficha → cierra la pestaña (flujos/terminar.mjs)
 *   GET  /api/flujos/sesion/<id>/terminar         progreso de ese cierre (paso, detalle, error)
 *   POST /api/escriba/ahora                       { project, hilo }
 *   GET  /api/flujos/historial?project=&file=&limit=   commits (actor, accion, archivos); file = ruta relativa a flujos/
 *   GET  /api/flujos/historial/diff?hash=&file=        diff de un commit
 *   POST /api/flujos/restaurar                    { hash, file }  ficha, hilo o proyecto.json a su version en ese commit
 *   POST /api/abrir                               { url, send }   chat de Claude Code en VS Code (flujos/abrir.mjs)
 *   POST /api/flujos/hilo/estado                  { project, hilo, resuelto }   marca resuelto / reabre (flujos/estados.mjs)
 *   POST /api/flujos/ajustes                      { project, archivado?, avisos?, perfil? }   proyecto.json
 *   POST /api/flujos/instrucciones                { project, markdown, mtime }  instrucciones.md (reglas fijas)
 *   POST /api/flujos/instrucciones/proponer       { project }  borrador del escribano (no guarda)
 *   GET  /api/flujos/costos?mes=AAAA-MM           costo equivalente por proyecto e hilo (costos.mjs + asignacion de chats)
 *   POST /api/flujos/estado/proponer              borrador para el jefe (el modelo redacta los marcados «para el jefe» con ficha, hilos, notas y PPT; no guarda)
 *   POST /api/flujos/estado/madura                { proyectos[], titulo?, redaccion? }  congela la versión revisada (.estado/)
 *   POST /api/flujos/estado/ppt                   { id, variante? }  convierte esa versión en PPT con estadoPpt.comando (config local)
 *   GET  /api/flujos/frentes                      estado de «Resumen de la actividad real»: { configurado, job, carpeta, frentes[], cambios[] }
 *   POST /api/flujos/frentes/iniciar              { fase: 1|2, solo[], tipos[], variante, sinContexto }  lanza resumenFrentes.comando en segundo plano
 *   POST /api/flujos/frentes/cancelar             detiene la tarea en curso
 *   GET  /api/flujos/estado/versiones             versiones guardadas (más recientes primero)
 *   GET  /api/flujos/estado/version?id=           una versión completa
 *   GET  /api/flujos/avisos                       { sid: "turnos" | "solo_input" | "silencio" } para los avisos del navegador
 */
import path from "node:path";
import { collectSessions, esIncognito } from "../core.mjs";
import { FLUJOS_DIR, INSTRUCCIONES_FILE, SLUG, listFlujos, read } from "../flujos/modelo.mjs";
import { archiveHilo, asignarSesion, createHilo, createProyecto, desasignarSesion, desvincularHistoria, moveHilo, parseWorkItemId,
  releaseReserva, restaurar, saveHilo, saveInstrucciones, setAjustes, setEtiquetas, setHiloResuelto, vincularHistoria, vincularHistorias } from "../flujos/cambios.mjs";
import { anotarEstados, prsCitados } from "../flujos/estados.mjs";
import { prInfo } from "../git.mjs";
import { analizarMes } from "../costos.mjs";
import { herencias, registrarHerencia } from "../herencia.mjs";
import { consultar, infoDe } from "../flujos/ado.mjs";
import { annotate, runClaude, estadoSesion, forceHilo, forceSesion, proponerInstrucciones, sembrar } from "../flujos/escriba.mjs";
import { diffCommit, estadoHistorial, historial } from "../flujos/historial.mjs";
import { asignaciones } from "../flujos/sugerir.mjs";
import { detectarChoques } from "../choques.mjs";
import { openInVsCode } from "../flujos/abrir.mjs";
import { estadoTerminar, terminar } from "../flujos/terminar.mjs";
import * as frentes from "../flujos/frentes.mjs";
import { convertirEnPpt, guardarVersion, leerVersion, listarVersiones, proponer } from "../flujos/estado.mjs";
import { activarProyecto, historialProyecto, leerProyecto, paginaProyecto, pedirProyecto } from "../espacio/proyecto.mjs";

const sesiones7d = () => collectSessions({ hours: 168, includeArchived: true }).sessions;
const SIDP = /^\/api\/flujos\/sesion\/([0-9a-f-]{36})$/i;
const PESP = (suf = "") => new RegExp(`^/api/flujos/([\\w.-]+)/espacio${suf}$`, "i");
const conSlug = (fn) => (c) => { try { fn(c); } catch (e) { c.json(400, { ok: false, reason: e.message }); } };
const SIDT = /^\/api\/flujos\/sesion\/([0-9a-f-]{36})\/terminar$/i;

/** Quita el texto completo (se pide aparte con /api/flujos/texto): de ~330 KB a ~30 KB por consulta. */
function aligerar(data) {
  for (const p of data.projects) {
    delete p.markdown;
    if (p.instrucciones) delete p.instrucciones.markdown;
    for (const h of p.hilos) delete h.markdown;
    for (const c of p.chats ?? []) delete c.transcript_path;
  }
  return data;
}

export function register(router) {
  router.get("/api/flujos", (c) => {
    const sessions = sesiones7d();
    const data = annotate(listFlujos(sessions));
    anotarEstados(data, prInfo(prsCitados(data)));
    data.historial = estadoHistorial();
    // Historias: lo vinculado + titulo/tipo/estado desde la cache de ADO (lo vencido se refresca en segundo plano).
    for (const p of data.projects) {
      const info = infoDe(p.historias.map((h) => h.id));
      p.historias = p.historias.map((h, i) => ({ ...info[i], ...h }));
      p.us_detectadas = infoDe(p.us_detectadas);
    }
    data.etiquetas = [...new Set(data.projects.flatMap((p) => p.etiquetas))].sort();
    data.choques = detectarChoques(sessions);
    c.json(200, aligerar(data));
  });
  router.get("/api/flujos/texto", (c) => {
    const project = c.query.get("project") ?? "", file = c.query.get("file") ?? "";
    if (!SLUG.test(project) || project.startsWith(".") || (file && file !== "@instrucciones" && !/^[\w.-]+\.md$/.test(file))) return c.json(400, { ok: false, reason: "parametros" });
    const p = file === "@instrucciones" ? path.join(FLUJOS_DIR, project, INSTRUCCIONES_FILE)
      : file ? path.join(FLUJOS_DIR, project, "hilos", file) : path.join(FLUJOS_DIR, project, "ficha.md");
    const text = read(p);
    c.json(200, text === null ? { ok: false, reason: "no_existe" } : { ok: true, text });
  });

  router.post("/api/flujos/proyecto", (c) => c.json(200, createProyecto(c.body.slug, c.body.title, c.body.objetivo, c.body.semillas,
    { etiquetas: c.body.etiquetas })));
  router.post("/api/flujos/hilo", (c) => c.json(200, createHilo(c.body.project, c.body.name, c.body.objetivo)));
  router.post("/api/flujos/hilo/guardar", (c) => c.json(200, saveHilo(c.body.project, c.body.file, c.body.markdown, c.body.mtime)), { limit: 200_000 });
  router.post("/api/flujos/hilo/mover", (c) => c.json(200, moveHilo(c.body.project, c.body.file, c.body.destino)));
  router.post("/api/flujos/hilo/sacar", (c) => c.json(200, archiveHilo(c.body.project, c.body.file)));
  router.post("/api/flujos/liberar", (c) => c.json(200, releaseReserva(c.body.project, c.body.line)));

  router.post("/api/flujos/etiquetas", (c) => c.json(200, setEtiquetas(c.body.project, c.body.etiquetas)));
  router.post("/api/flujos/historia", async (c) => {
    const id = parseWorkItemId(c.body.id);
    if (!id) return c.json(200, { ok: false, reason: "id_invalido" });
    const info = await consultar(id);
    const r = vincularHistoria(c.body.project, id, info);
    c.json(200, r.ok ? { ...r, info } : r);
  });
  router.post("/api/flujos/historia/lote", async (c) => {
    const ids = (Array.isArray(c.body.ids) ? c.body.ids : []).map(parseWorkItemId).filter(Boolean).slice(0, 40);
    if (!ids.length) return c.json(200, { ok: false, reason: "sin_ids" });
    const infos = Object.fromEntries(infoDe(ids).map((x) => [x.id, x]));
    for (const id of ids) if (!infos[id]?.title) infos[id] = await consultar(id);   // lo que no estaba en cache
    c.json(200, vincularHistorias(c.body.project, ids, infos));
  }, { limit: 16 * 1024 });
  router.post("/api/flujos/historia/quitar", (c) => c.json(200, desvincularHistoria(c.body.project, c.body.id)));
  router.post("/api/flujos/historia/refrescar", async (c) => {
    const p = listFlujos([]).projects.find((x) => x.slug === c.body.project);
    if (!p) return c.json(200, { ok: false, reason: "no_existe" });
    for (const h of p.historias) await consultar(h.id);
    c.json(200, { ok: true, n: p.historias.length });
  }, { limit: 4096 });

  // ---------- sesiones <-> proyectos ----------
  router.get("/api/flujos/sesiones", (c) => {
    const sessions = sesiones7d();
    const flujos = listFlujos(sessions);
    c.json(200, { asignaciones: asignaciones(sessions, flujos),
      proyectos: flujos.projects.map((p) => ({ slug: p.slug, title: p.title, etiquetas: p.etiquetas, hilos: p.hilos.map((h) => h.name) })) });
  });
  router.post("/api/flujos/asignar", (c) => {
    const sid = String(c.body.session ?? "").toLowerCase();
    const s = sesiones7d().find((x) => x.session_id === sid);
    if (esIncognito(s)) return c.json(200, { ok: false, reason: "incognito" });   // no deja rastro: no entra a proyectos
    let hilo = c.body.hilo || null;
    if (c.body.nuevo_hilo) {
      const r = createHilo(c.body.project, c.body.nuevo_hilo, c.body.objetivo ?? "");
      if (!r.ok) return c.json(200, { ...r, paso: "crear_hilo" });
      hilo = String(c.body.nuevo_hilo).trim();
    }
    const r = asignarSesion(c.body.project, sid, hilo, { titulo: s?.title ?? "" });
    if (r.ok && hilo && s?.transcript_path) r.escriba = sembrar(sid, { project: c.body.project, hilo, transcript: s.transcript_path, reciente: !!c.body.reciente });
    c.json(200, r);
  });
  router.post("/api/flujos/desasignar", (c) => c.json(200, desasignarSesion(c.body.session)));
  router.get(SIDP, (c) => c.json(200, estadoSesion(c.params[0].toLowerCase())));
  router.get(PESP(), conSlug((c) => c.json(200, leerProyecto(c.params[0]))));
  router.get(PESP("/hist"), conSlug((c) => c.json(200, historialProyecto(c.params[0]))));
  router.post(PESP("/ahora"), conSlug((c) => c.json(200, pedirProyecto(c.params[0]))));
  router.post(PESP("/activo"), conSlug((c) => c.json(200, activarProyecto(c.params[0], c.body.activo !== false))));
  router.get(PESP("/pagina"), conSlug((c) => {
    const html = paginaProyecto(c.params[0], { hist: c.query.get("hist"), tema: c.query.get("tema") });
    if (!html) { c.send(404, "text/html; charset=utf-8", "<!doctype html><meta charset=utf-8><p style='font:14px system-ui;padding:24px;color:#64748b'>Este proyecto todavía no tiene espacio. Ábrelo desde la vista de proyectos del panel.</p>"); return; }
    c.send(200, "text/html; charset=utf-8", html);
  }));
  router.post("/api/flujos/sesion/guardar", (c) => c.json(200, forceSesion(String(c.body.session ?? "").toLowerCase())));
  router.post("/api/flujos/sesion/terminar", (c) => c.json(200, terminar(c.body.session, { cerrar: c.body.cerrar !== false })));
  router.get(SIDT, (c) => c.json(200, estadoTerminar(c.params[0])));

  router.post("/api/escriba/ahora", (c) => c.json(200, forceHilo(c.body.project, c.body.hilo)));

  router.get("/api/flujos/historial", async (c) => {
    const project = c.query.get("project"), file = c.query.get("file");
    c.json(200, await historial({
      proyecto: /^[\w-]+$/.test(project ?? "") ? project : null,
      archivo: /^[\w.-]+\/(ficha\.md|proyecto\.json|instrucciones\.md|hilos\/[\w.-]+\.md)$/.test(file ?? "") ? file : null,
      limit: c.query.get("limit"),
    }));
  });
  router.get("/api/flujos/historial/diff", async (c) => c.json(200, await diffCommit(c.query.get("hash"), c.query.get("file") || null)));
  router.post("/api/flujos/restaurar", async (c) => c.json(200, await restaurar(c.body.hash, c.body.file)));

  router.post("/api/abrir", async (c) => c.json(200, await openInVsCode(c.body.url, { send: !!c.body.send })), { limit: 64 * 1024 });

  // ---------- Proyectos v2: estado de hilos, ajustes, instrucciones, costos y avisos ----------
  router.post("/api/flujos/hilo/estado", (c) => c.json(200, setHiloResuelto(c.body.project, c.body.hilo, !!c.body.resuelto)));
  router.post("/api/flujos/ajustes", (c) => {
    const cambios = Object.fromEntries(["archivado", "avisos", "perfil", "jefe"].filter((k) => k in (c.body ?? {})).map((k) => [k, c.body[k]]));
    c.json(200, setAjustes(c.body.project, cambios));
  });
  router.post("/api/flujos/estado/proponer", async (c) => {
    const flujos = listFlujos(sesiones7d());
    c.json(200, await proponer(flujos, (p, sys) => runClaude(p, sys, 280_000, { modelo: "sonnet", esfuerzo: "high" })));
  });
  router.post("/api/flujos/estado/madura", (c) => c.json(200, guardarVersion(c.body ?? {})), { limit: 200_000 });
  router.post("/api/flujos/estado/ppt", async (c) => c.json(200, await convertirEnPpt(String(c.body?.id ?? ""), { variante: String(c.body?.variante ?? "contexto") })));
  router.get("/api/flujos/frentes", (c) => c.json(200, { ok: true, ...frentes.estado() }));
  router.post("/api/flujos/frentes/iniciar", (c) => c.json(200, frentes.iniciar(c.body ?? {})));
  router.post("/api/flujos/frentes/cancelar", (c) => c.json(200, frentes.cancelar()));
  router.get("/api/flujos/estado/versiones", (c) => c.json(200, { ok: true, versiones: listarVersiones() }));
  router.get("/api/flujos/estado/version", (c) => {
    const v = leerVersion(c.query.get("id"));
    c.json(v ? 200 : 404, v ? { ok: true, version: v } : { ok: false, reason: "no_existe" });
  });
  router.post("/api/flujos/instrucciones", (c) => c.json(200, saveInstrucciones(c.body.project, c.body.markdown, c.body.mtime ?? null)), { limit: 80_000 });
  router.post("/api/flujos/instrucciones/proponer", async (c) => {
    const project = String(c.body.project ?? "");
    if (!SLUG.test(project) || project.startsWith(".")) return c.json(400, { ok: false, reason: "parametros" });
    c.json(200, await proponerInstrucciones(project));
  });
  router.get("/api/flujos/costos", (c) => {
    const mes = c.query.get("mes") || new Date().toISOString().slice(0, 7);
    try { c.json(200, costosPorProyecto(mes)); }
    catch (e) { c.json(400, { ok: false, reason: String(e.message ?? e) }); }
  });
  router.get("/api/flujos/avisos", (c) => c.json(200, avisosPorSesion()));

  // «Seguir desde la ficha»: la sesión nueva hereda nota, fijada, auto-aceptar, título y proyecto/hilo (herencia.mjs).
  router.post("/api/herencia", (c) => c.json(200, registrarHerencia({ parent: c.body.parent, project: c.body.project || null, hilo: c.body.hilo || null })));
  router.get("/api/herencia", (c) => c.json(200, herencias()));
}

/** Asigna la sesión hija al proyecto/hilo del padre y, con hilo, la siembra en el escribano (desde su comienzo). */
export function asignarHija(project, hija, hilo) {
  const r = asignarSesion(project, hija.session_id, hilo || null, { titulo: hija.title ?? "" });
  if (r.ok && hilo && hija.transcript_path) r.escriba = sembrar(hija.session_id, { project, hilo, transcript: hija.transcript_path, reciente: false });
  return r;
}

/** Sesión -> { project, hilo } de los proyectos (con las sesiones de las últimas `horas`). */
function mapaSesiones(horas) {
  const sessions = collectSessions({ hours: horas, includeArchived: true }).sessions;
  const data = listFlujos(sessions);
  const map = new Map();
  for (const p of data.projects) for (const ch of p.chats ?? []) if (!map.has(ch.session_id)) map.set(ch.session_id, { p, hilo: ch.hilo });
  return { data, map };
}

let cacheCostos = new Map();   // mes -> { at, data }
/** Costo equivalente del mes por proyecto y por hilo. Se recalcula como mucho cada 2 minutos. */
function costosPorProyecto(mes) {
  const prev = cacheCostos.get(mes);
  if (prev && Date.now() - prev.at < 120_000) return prev.data;
  const m = analizarMes(mes);
  const desde = Date.parse(`${mes}-01T00:00:00Z`);
  const horas = Math.max(24, Math.ceil((Date.now() - desde) / 36e5) + 24);
  const { map } = mapaSesiones(horas);
  const proyectos = {};
  let fuera = 0;
  for (const [sid, x] of Object.entries(m.por_sesion ?? {})) {
    const a = map.get(sid);
    if (!a) { fuera += x.usd; continue; }
    const t = proyectos[a.p.slug] ??= { usd: 0, mensajes: 0, recache_usd: 0, sesiones: 0, por_hilo: {}, sin_hilo_usd: 0 };
    t.usd += x.usd; t.mensajes += x.mensajes; t.recache_usd += x.recache_usd; t.sesiones++;
    if (a.hilo) { const h = t.por_hilo[a.hilo] ??= { usd: 0, mensajes: 0, sesiones: 0 }; h.usd += x.usd; h.mensajes += x.mensajes; h.sesiones++; }
    else t.sin_hilo_usd += x.usd;
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  for (const t of Object.values(proyectos)) {
    t.usd = r2(t.usd); t.recache_usd = r2(t.recache_usd); t.sin_hilo_usd = r2(t.sin_hilo_usd);
    t.usd_por_mensaje = t.mensajes ? r2(t.usd / t.mensajes) : null;
    for (const h of Object.values(t.por_hilo)) { h.usd = r2(h.usd); h.usd_por_mensaje = h.mensajes ? r2(h.usd / h.mensajes) : null; }
  }
  const data = { ok: true, mes, generado: new Date().toISOString(), total_usd: m.total_usd, fuera_de_proyectos_usd: r2(fuera), proyectos };
  cacheCostos.set(mes, { at: Date.now(), data });
  return data;
}

let cacheAvisos = { at: 0, data: {} };
/** Sesiones de proyectos con avisos distintos de «normal» (los archivados quedan en silencio). Cache de 30 s. */
function avisosPorSesion() {
  if (Date.now() - cacheAvisos.at < 30_000) return cacheAvisos.data;
  const data = {};
  for (const p of listFlujos(sesiones7d()).projects) {
    const modo = p.archivado ? "silencio" : p.avisos;
    if (!modo || modo === "normal") continue;
    for (const ch of p.chats ?? []) data[ch.session_id] = modo;
  }
  cacheAvisos = { at: Date.now(), data };
  return data;
}
