/**
 * «Resumen de la actividad real»: corre en segundo plano el comando que cada usuario define en su config local (resumenFrentes.comando)
 * y deja ver su progreso. El comando hace el trabajo (junta work items, PR y conversaciones, agrupa en frentes, resume y arma el PPT);
 * aquí solo se lanza, se sigue y se leen sus resultados. Dos fases, con una pausa para elegir qué frentes mostrar:
 *   fase 1: busca y agrupa los frentes de trabajo  -> frentes_ia.json en la carpeta del día
 *   fase 2: resume los frentes elegidos y arma el PPT (-Solo 1,3,4) -> { url, pptx, resumen, avisos }
 * Contrato del comando: acepta -Fase, -Carpeta, -Solo, -Tipos, -Variante, -SinContexto; imprime "PASO: <etapa>" al empezar cada etapa y
 * termina con una línea JSON { ok, carpeta, ... } (o { ok:false, etapa, detalle }). Solo hay una tarea a la vez. Sin shell.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { DATA_DIR, RESUMEN_FRENTES } from "../config.mjs";
import { VARIANTES } from "./estado.mjs";

export const TIPOS = ["entrega", "soporte", "herramienta_interna"];
const ARCHIVO = () => path.join(DATA_DIR, "frentes_job.json");
const MAX_LINEAS = 40;

let job = null;      // { fase, estado: corriendo|listo|error|cancelado, etapa, inicio, fin, lineas[], resultado, error }
let hijo = null;
let ultimo = { carpeta: null, frentes: null, cambios: [], buscado: null };

try { const g = JSON.parse(fs.readFileSync(ARCHIVO(), "utf8")); if (g?.ultimo) ultimo = g.ultimo; if (g?.job && g.job.estado !== "corriendo") job = g.job; } catch { /* primera vez */ }
const guardar = () => { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(ARCHIVO(), JSON.stringify({ ultimo, job }, null, 1), "utf8"); } catch { /* no es crítico */ } };

/** Frentes de <carpeta>/frentes_ia.json como los muestra la lista: n es la posición (la que usa -Solo). */
export function leerFrentes(carpeta) {
  let g; try { g = JSON.parse(fs.readFileSync(path.join(carpeta, "frentes_ia.json"), "utf8")); } catch { return null; }
  return {
    frentes: (g.frentes ?? []).map((f, i) => ({ n: i + 1, nombre: String(f.nombre ?? ""), que_es: String(f.que_es ?? ""), tipo: TIPOS.includes(f.tipo) ? f.tipo : "soporte",
      prs: (f.prs ?? []).length, items: (f.items ?? []).length, chats: (f.chats ?? []).length, ultima: f.ultima ?? null })),
    cambios: (g.cambios ?? []).map(String).slice(0, 12),
  };
}

/** Qué ve el navegador. */
export function estado({ cfg = RESUMEN_FRENTES } = {}) {
  return {
    configurado: !!cfg.comando,
    job: job ? { fase: job.fase, estado: job.estado, etapa: job.etapa, inicio: job.inicio, transcurrido_s: Math.round(((job.fin ? Date.parse(job.fin) : Date.now()) - Date.parse(job.inicio)) / 1000),
      lineas: job.lineas.slice(-12), resultado: job.resultado ?? null, error: job.error ?? null } : null,
    carpeta: ultimo.carpeta, frentes: ultimo.frentes, cambios: ultimo.cambios, buscado: ultimo.buscado,
  };
}

const ultimaLineaJson = (lineas) => { for (let i = lineas.length - 1; i >= 0; i--) { const l = lineas[i].trim(); if (l.startsWith("{")) { try { return JSON.parse(l); } catch { /* sigue */ } } } return null; };

/** Valida lo que llega del navegador y arma los argumentos que se agregan al comando base. */
export function argumentos({ fase, solo, tipos, variante, sinContexto }, carpeta) {
  if (!["1", "2"].includes(String(fase))) return { error: "fase" };
  const a = ["-Fase", String(fase)];
  if (String(fase) === "2") {
    if (!carpeta || !fs.existsSync(path.join(carpeta, "frentes_ia.json"))) return { error: "sin_fase_1" };
    a.push("-Carpeta", carpeta);
    const s = [...new Set((Array.isArray(solo) ? solo : []).map(Number))].filter((n) => Number.isInteger(n) && n >= 1 && n <= 99);
    if (!s.length) return { error: "sin_frentes" };
    a.push("-Solo", s.sort((x, y) => x - y).join(","));
    const t = (Array.isArray(tipos) ? tipos : []).filter((x) => TIPOS.includes(x));
    if (t.length) a.push("-Tipos", t.join(","));
    if (variante != null && variante !== "") { if (!VARIANTES.includes(variante)) return { error: "variante" }; a.push("-Variante", variante); }
    if (sinContexto) a.push("-SinContexto");
  }
  return { args: a };
}

export function iniciar(opciones, { cfg = RESUMEN_FRENTES } = {}) {
  if (!cfg.comando) return { ok: false, reason: "sin_comando" };
  if (job?.estado === "corriendo") return { ok: false, reason: "ocupado" };
  const v = argumentos(opciones, ultimo.carpeta);
  if (v.error) return { ok: false, reason: v.error };
  const [exe, ...base] = cfg.comando;
  job = { fase: String(opciones.fase), estado: "corriendo", etapa: "Iniciando…", inicio: new Date().toISOString(), fin: null, lineas: [] };
  let resto = "";
  const alLinea = (l) => {
    job.lineas.push(l); if (job.lineas.length > MAX_LINEAS) job.lineas.shift();
    const m = l.match(/^PASO:\s*(.+)$/); if (m) job.etapa = m[1].trim();
  };
  const entrada = (d) => { resto += d.toString("utf8"); const ls = resto.split(/\r?\n/); resto = ls.pop(); ls.forEach(alLinea); };
  hijo = spawn(exe, [...base, ...v.args], { windowsHide: true });
  const timer = setTimeout(() => { job.error = "tiempo_agotado"; hijo?.kill(); }, (cfg.timeoutS || 1800) * 1000);
  hijo.stdout.on("data", entrada);
  hijo.stderr.on("data", entrada);
  hijo.on("error", (e) => { clearTimeout(timer); job.estado = "error"; job.error = `no_se_pudo_ejecutar: ${e.message}`; job.fin = new Date().toISOString(); hijo = null; guardar(); });
  hijo.on("close", () => {
    clearTimeout(timer);
    if (resto) alLinea(resto);
    hijo = null;
    job.fin = new Date().toISOString();
    if (job.estado === "cancelado") return guardar();
    const r = ultimaLineaJson(job.lineas);
    if (job.error === "tiempo_agotado") job.estado = "error";
    else if (r?.ok) {
      job.estado = "listo"; job.resultado = r;
      if (job.fase === "1" && r.carpeta) { const g = leerFrentes(r.carpeta); ultimo = { carpeta: r.carpeta, frentes: g?.frentes ?? [], cambios: g?.cambios ?? [], buscado: job.fin }; }
    } else { job.estado = "error"; job.error = r ? `${r.etapa ?? "error"}: ${String(r.detalle ?? "").slice(0, 400)}` : "salida_invalida"; }
    guardar();
  });
  return { ok: true };
}

export function cancelar() {
  if (job?.estado !== "corriendo" || !hijo) return { ok: false, reason: "nada_que_cancelar" };
  job.estado = "cancelado"; job.etapa = "Cancelado"; hijo.kill();
  return { ok: true };
}

/** Solo para pruebas: deja el módulo como recién cargado. */
export function _reiniciar() { job = null; hijo = null; ultimo = { carpeta: null, frentes: null, cambios: [], buscado: null }; }
