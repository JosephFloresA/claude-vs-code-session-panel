/* Pizarra v2 · motor · modelo.js
 * Índices sobre window.ARQ (arquitectura real) + window.DATOS (plan de cambios). Script plano: window.Modelo.
 * Tolera campos opcionales ausentes: nunca lanza por un dato que falte; lo anómalo queda en m.avisos.
 *
 * Modelo.armar(ARQ, DATOS) -> m
 *   m.comps, m.cambios, m.capas (ordenadas), m.raices (sin padre, ordenadas por capa), m.repos, m.fases
 *   m.comp(id)            componente o null          m.padre(id)  componente padre o null
 *   m.hijos(id)           [componente]               m.ancestros(id) / m.descendientes(id)
 *   m.entran(id)          [relación con .de .a ...] que llegan al componente   m.salen(id)  las que salen
 *   m.cambiosDe(id)       [cambio]                    m.estadoPlan(id, heredado?) null|'agregado'|'cambiado'|'quitado'
 *   m.faseDe(id)          'F1'.. (la primera) o null  m.fasesDe(id) todas
 *   m.piezasDe(id)        [pieza de DATOS.codigo.piezas]     m.archivosDe(id) [archivo de DATOS.codigo.archivos]
 *   m.hunksDeArchivo(aid) [{id, header, lineas, recortado}]  m.archivo(aid) / m.pieza(pid)
 *   m.riesgosDe(id)       [{tipo:'riesgo'|'inconsistencia'|'duda', texto, detalle}] por coincidencia de términos
 *   m.tocadosEnFase(f)    ids tocados por el plan hasta la fase f INCLUSIVE (acumulado). Es un Array con .has(id)
 *   m.fases               [{id:'F1', n:1, nombre, texto, estado, entrega, repo, evidencia}] de DATOS.contenido.plan.pasos
 *   m.faseNum(f)          'F3' | 'Fase 3 · x' | 3 -> 3        m.repoDe(id), m.capa(id), m.buscar(texto)
 *   m.avisos              problemas de datos detectados (ids que no existen, etc.)
 * Estados del plan (UI): agregado = +, cambiado = ≠ (borde doble), quitado = − (tachado); pendiente = cambio con estado 'pendiente'. */
(function () {
  'use strict';
  var STOP = {};
  ('para desde como sobre entre cuando donde porque este esta esto estos estas pero cada todo toda todos todas solo sino ' +
    'tambien mas menos muy sin con por los las del que una uno unos unas ser son esta estan fue han hay ahora antes despues ' +
    'tabla tablas modulo modulos tarea tareas datos config configuracion tracking batch runner job jobs replay esquema esquemas ' +
    'volumen volume fase plan archivo archivos notebook pipeline repo main engine readme changelog utils models lib ' +
    'test tests unittest bundle resources docs databricks src run notebooks codigo valor valores estado estados regla reglas ' +
    'with from that this have into data table tables file files code').split(' ').forEach(function (w) { STOP[w] = 1; });

  function norm(s) { return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function base(ruta) { return String(ruta || '').split(/[\\/]/).pop(); }
  function sinExt(n) { return n.replace(/\.[a-z0-9]+$/i, ''); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function faseNum(f) {
    if (typeof f === 'number') return f;
    var mt = /(\d+)/.exec(String(f == null ? '' : f));
    return mt ? +mt[1] : null;
  }
  function uniq(a) { var s = {}, o = []; a.forEach(function (x) { if (x != null && !s[x]) { s[x] = 1; o.push(x); } }); return o; }

  function armar(ARQ, DATOS) {
    ARQ = ARQ || {}; DATOS = DATOS || {};
    var C = DATOS.contenido || {}, K = DATOS.codigo || {};
    var avisos = [];
    var comps = arr(ARQ.componentes).filter(function (c) { return c && c.id; });
    var rels = arr(ARQ.relaciones).filter(function (r) { return r && r.de && r.a; });
    var cambios = arr(ARQ.cambios).filter(function (c) { return c && c.componente; });
    var porId = {}, hijosDe = {}, entra = {}, sale = {}, cambDe = {}, comentarios = {};
    var piezaPorId = {}, archPorId = {}, hunksPorArch = {}, repoPorId = {};
    comps.forEach(function (c) { porId[c.id] = c; });
    comps.forEach(function (c) {
      if (c.padre && porId[c.padre]) (hijosDe[c.padre] = hijosDe[c.padre] || []).push(c);
      else if (c.padre) avisos.push('Componente "' + c.id + '": el padre "' + c.padre + '" no existe');
    });
    rels.forEach(function (r) {
      if (!porId[r.de] || !porId[r.a]) { avisos.push('Relación ' + r.de + ' → ' + r.a + ': falta un extremo'); return; }
      (sale[r.de] = sale[r.de] || []).push(r);
      (entra[r.a] = entra[r.a] || []).push(r);
    });
    cambios.forEach(function (c) {
      if (!porId[c.componente]) { avisos.push('Cambio sobre "' + c.componente + '": el componente no existe'); return; }
      (cambDe[c.componente] = cambDe[c.componente] || []).push(c);
    });
    arr(K.piezas).forEach(function (p) { if (p && p.id) piezaPorId[p.id] = p; });
    arr(K.archivos).forEach(function (a) { if (a && a.id) archPorId[a.id] = a; });
    var hk = K.hunks || {};
    Object.keys(hk).forEach(function (id) {
      var h = hk[id]; if (!h) return;
      (hunksPorArch[h.archivo] = hunksPorArch[h.archivo] || []).push({ id: id, header: h.header, lineas: h.lineas || [], recortado: !!h.recortado });
    });
    arr(ARQ.repos).forEach(function (r) { if (r && r.id) repoPorId[r.id] = r; });
    if (window.Diff && window.Diff.usar) window.Diff.usar(DATOS);

    var capas = arr(ARQ.capas).slice().sort(function (a, b) { return (a.orden || 0) - (b.orden || 0); });
    var ordCapa = {}; capas.forEach(function (c, i) { ordCapa[c.id] = i; });
    var raices = comps.filter(function (c) { return !c.padre || !porId[c.padre]; });
    raices = raices.map(function (c, i) { return { c: c, i: i }; }).sort(function (a, b) {
      var x = ordCapa[a.c.capa], y = ordCapa[b.c.capa];
      x = x == null ? 999 : x; y = y == null ? 999 : y;
      return x - y || a.i - b.i;
    }).map(function (o) { return o.c; });

    var fases = arr(C.plan && C.plan.pasos).map(function (p, i) {
      var t = String((p && p.texto) || ''), n = faseNum(t) || i + 1;
      return { id: 'F' + n, n: n, nombre: t.replace(/^\s*Fase\s*\d+\s*[·.:-]?\s*/i, '') || t, texto: t,
        estado: p.estado || null, entrega: p.entrega || '', repo: p.repo || '', evidencia: p.evidencia || '' };
    });
    if (!fases.length) { // sin plan en DATOS: deducir las fases de los cambios
      uniq(cambios.map(function (c) { return faseNum(c.fase); })).filter(function (n) { return n != null; })
        .sort(function (a, b) { return a - b; }).forEach(function (n) {
          fases.push({ id: 'F' + n, n: n, nombre: 'Fase ' + n, texto: 'Fase ' + n, estado: null, entrega: '', repo: '', evidencia: '' });
        });
    }

    function descendientes(id) {
      var out = [];
      (function rec(i) { (hijosDe[i] || []).forEach(function (h) { out.push(h); rec(h.id); }); })(id);
      return out;
    }
    function ancestros(id) {
      var out = [], c = porId[id], g = 0;
      while (c && c.padre && porId[c.padre] && g++ < 20) { c = porId[c.padre]; out.push(c); }
      return out;
    }
    function estadoPlan(id, heredado) {
      var c = porId[id]; if (!c) return null;
      var cs = cambDe[id] || [], t = {};
      cs.forEach(function (x) { t[x.tipo] = 1; });
      if (c.plan || t.agregado) return 'agregado';
      if (t.quitado) return 'quitado';
      if (t.cambiado) return 'cambiado';
      if (heredado) {
        var d = descendientes(id);
        for (var i = 0; i < d.length; i++) if ((cambDe[d[i].id] || []).length || d[i].plan) return 'cambiado';
      }
      return null;
    }
    function fasesDe(id) {
      return uniq((cambDe[id] || []).map(function (c) { return faseNum(c.fase); }).filter(function (n) { return n != null; }))
        .sort(function (a, b) { return a - b; }).map(function (n) { return 'F' + n; });
    }
    function piezasDe(id) {
      var ids = [];
      (cambDe[id] || []).forEach(function (c) { ids = ids.concat(arr(c.piezas)); });
      return uniq(ids).map(function (p) { return piezaPorId[p]; }).filter(Boolean);
    }
    function archivosDe(id) {
      var ids = [];
      (cambDe[id] || []).forEach(function (c) { ids = ids.concat(arr(c.archivos)); });
      piezasDe(id).forEach(function (p) { ids = ids.concat(arr(p.archivos)); });
      return uniq(ids).map(function (a) { return archPorId[a]; }).filter(Boolean);
    }

    // ---- riesgos por coincidencia de términos ----
    var cacheTerm = {};
    function terminos(id) {
      if (cacheTerm[id]) return cacheTerm[id];
      var c = porId[id], fuertes = [], debiles = [];
      function fuerte(t) { t = norm(t).trim(); if (t.length >= 5 && !STOP[t]) fuertes.push(t); }
      fuerte(c.id);
      if (c.id.indexOf('_') > 0) fuerte(c.id.replace(/_/g, ' '));
      var rutas = [c.ruta];
      (cambDe[id] || []).forEach(function (x) { arr(x.archivos).forEach(function (a) { if (archPorId[a]) rutas.push(archPorId[a].ruta); }); });
      piezasDe(id).forEach(function (p) { fuerte(p.nombre); fuerte(sinExt(p.nombre || '')); });
      rutas.forEach(function (r) { if (!r) return; var b = base(r); fuerte(b); fuerte(sinExt(b)); });
      var nm = norm(c.nombre);
      if (nm.length >= 6 && nm.indexOf(' ') > 0) fuerte(nm);
      var toks = uniq(nm.split(/[^a-z0-9]+/).filter(function (t) { return t.length >= 5 && !STOP[t]; }));
      if (toks.length === 1 && toks[0].length >= 7) fuertes.push(toks[0]);
      else if (toks.length >= 2) debiles = toks;
      return (cacheTerm[id] = { fuertes: uniq(fuertes).map(function (t) { return new RegExp('(^|[^a-z0-9_])' + esc(t) + '($|[^a-z0-9_])'); }), debiles: debiles });
    }
    var fuentesRiesgo = null;
    function fuentes() {
      if (fuentesRiesgo) return fuentesRiesgo;
      var o = [];
      arr(C.riesgos).forEach(function (r) {
        if (!r) return;
        var det = [r.prob && 'prob. ' + r.prob, r.impacto && 'impacto ' + r.impacto, r.estado && String(r.estado).replace(/_/g, ' ')].filter(Boolean).join(' · ');
        o.push({ tipo: 'riesgo', texto: r.texto || '', detalle: det + (r.cobertura ? (det ? ' · ' : '') + 'cobertura: ' + r.cobertura : '') });
      });
      arr(C.inconsistencias).forEach(function (t) { o.push({ tipo: 'inconsistencia', texto: typeof t === 'string' ? t : (t && t.texto) || '', detalle: '' }); });
      arr(K.dudas).forEach(function (t) { o.push({ tipo: 'duda', texto: typeof t === 'string' ? t : (t && t.texto) || '', detalle: '' }); });
      o.forEach(function (x) { x.n = norm(x.texto); x.toks = {}; x.n.split(/[^a-z0-9]+/).forEach(function (t) { x.toks[t] = 1; }); });
      return (fuentesRiesgo = o.filter(function (x) { return x.texto; }));
    }
    function riesgosDe(id) {
      if (!porId[id]) return [];
      var t = terminos(id);
      return fuentes().filter(function (x) {
        for (var i = 0; i < t.fuertes.length; i++) if (t.fuertes[i].test(x.n)) return true;
        var n = 0; t.debiles.forEach(function (w) { if (x.toks[w]) n++; });
        return n >= 2;
      }).map(function (x) { return { tipo: x.tipo, texto: x.texto, detalle: x.detalle }; });
    }

    function tocadosEnFase(f) {
      var n = faseNum(f), out = [], vistos = {};
      cambios.forEach(function (c) {
        var fn = faseNum(c.fase);
        if (porId[c.componente] && fn != null && n != null && fn <= n && !vistos[c.componente]) { vistos[c.componente] = 1; out.push(c.componente); }
      });
      Object.defineProperty(out, 'has', { value: function (id) { return !!vistos[id]; } });
      return out;
    }
    function buscar(q) {
      q = norm(q).trim(); if (!q) return [];
      return comps.filter(function (c) { return norm(c.id + ' ' + c.nombre + ' ' + (c.ruta || '') + ' ' + (c.que || '')).indexOf(q) >= 0; });
    }

    return {
      ARQ: ARQ, DATOS: DATOS, avisos: avisos,
      comps: comps, cambios: cambios, relaciones: rels, capas: capas, raices: raices, repos: arr(ARQ.repos), fases: fases,
      comp: function (id) { return porId[id] || null; },
      padre: function (id) { var c = porId[id]; return c && c.padre ? porId[c.padre] || null : null; },
      hijos: function (id) { return hijosDe[id] || []; },
      ancestros: ancestros, descendientes: descendientes,
      entran: function (id) { return entra[id] || []; },
      salen: function (id) { return sale[id] || []; },
      cambiosDe: function (id) { return cambDe[id] || []; },
      estadoPlan: estadoPlan,
      faseDe: function (id) { return fasesDe(id)[0] || null; },
      fasesDe: fasesDe,
      piezasDe: piezasDe, archivosDe: archivosDe,
      hunksDeArchivo: function (aid) { return hunksPorArch[aid] || []; },
      archivo: function (aid) { return archPorId[aid] || null; },
      pieza: function (pid) { return piezaPorId[pid] || null; },
      riesgosDe: riesgosDe, tocadosEnFase: tocadosEnFase, faseNum: faseNum, buscar: buscar,
      repoDe: function (id) { var c = porId[id]; return c ? repoPorId[c.repo] || null : null; },
      capa: function (id) { var c = porId[id], r = null; if (c) capas.forEach(function (x) { if (x.id === c.capa) r = x; }); return r; },
      repoDeArchivo: function (a) { var r = arr(K.repos)[a && a.repo]; return r ? r.nombre : ''; }
    };
  }

  window.Modelo = { armar: armar, faseNum: faseNum };
})();
