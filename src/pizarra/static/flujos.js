/* Flujos: antes y después (Pizarra v2 · c1). Sin DOM ni librerías: funciona en el navegador (window.Flujos) y en node (require).
 *
 * Qué hace
 *  1. parseYaml: subconjunto de YAML suficiente para los jobs de un DAB (mapas, listas, anclas &x / alias *x, listas {…} y […] en línea,
 *     comentarios) con el número de línea de cada nodo. Lanza Error si ve algo que no soporta (no adivina).
 *  2. grafoJob / difGrafo: tareas, depends_on, notebook, parámetros, schedule de un job en las dos versiones (hoy y plan) y su diferencia.
 *  3. construir(fuente, DATOS): los flujos. Cada paso sale de (a) el YAML (automático), (b) el código del plan, con ancla archivo+líneas
 *     hallada buscando en el texto, o (c) datos.js. Un paso cuya ancla no se halla se omite y queda en «Dudas del flujo».
 *  4. disponer(flujo, modo): posiciones (carriles x columnas) y flechas; puro, se prueba con node.
 *
 * fuente(clave) → { hoy: {sha, texto}|null, plan: {sha, texto}|null } con clave «repo:ruta» (la de codigo/indice.js).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.Flujos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ============================== YAML (subconjunto) ==============================
  function quitarComentario(s) {
    var q = null, prev = ' ', i, c;
    for (i = 0; i < s.length; i++) {
      c = s.charAt(i);
      if (q) { if (c === q) q = null; }
      else if ((c === '"' || c === "'") && /[\s:\-,\[\{]/.test(prev)) q = c;
      else if (c === '#' && (i === 0 || /\s/.test(s.charAt(i - 1)))) return s.slice(0, i);
      if (!/\s/.test(c) || q) prev = c; else prev = ' ';
    }
    return s;
  }
  function esItem(t) { return t === '-' || t.indexOf('- ') === 0; }
  function posDosPuntos(t) {
    var q = null, i, c, prev = ' ', depth = 0;
    for (i = 0; i < t.length; i++) {
      c = t.charAt(i);
      if (q) { if (c === q) q = null; continue; }
      if ((c === '"' || c === "'") && /[\s:\-,\[\{]/.test(prev)) { q = c; prev = c; continue; }
      if (c === '[' || c === '{') depth++; else if (c === ']' || c === '}') depth--;
      if (c === ':' && depth === 0 && (i === t.length - 1 || /\s/.test(t.charAt(i + 1)))) return i;
      prev = /\s/.test(c) ? ' ' : c;
    }
    return -1;
  }
  function escalar(raw) {
    var t = raw.trim(), m;
    if (t === '') return { v: null, q: false };
    if (t.charAt(0) === '"' && t.charAt(t.length - 1) === '"' && t.length >= 2) return { v: t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\'), q: true };
    if (t.charAt(0) === "'" && t.charAt(t.length - 1) === "'" && t.length >= 2) return { v: t.slice(1, -1).replace(/''/g, "'"), q: true };
    if (t === 'true' || t === 'false') return { v: t === 'true', q: false };
    if (t === 'null' || t === '~') return { v: null, q: false };
    m = /^-?\d+(\.\d+)?$/.exec(t); if (m) return { v: Number(t), q: false };
    return { v: t, q: false };
  }
  // lista o mapa en línea: [a, "b"] {k: v, k2: [..]}
  function parseFlujo(txt, n) {
    var i = 0;
    function esp() { while (i < txt.length && /\s/.test(txt.charAt(i))) i++; }
    function valor() {
      esp(); var c = txt.charAt(i), r, s;
      if (c === '[') {
        i++; r = { k: 'seq', i: [], a: n, b: n }; esp();
        while (txt.charAt(i) !== ']') { if (i >= txt.length) throw new Error('YAML línea ' + n + ': lista en línea sin cerrar'); r.i.push(valor()); esp(); if (txt.charAt(i) === ',') i++; esp(); }
        i++; return r;
      }
      if (c === '{') {
        i++; r = { k: 'map', e: [], a: n, b: n }; esp();
        while (txt.charAt(i) !== '}') {
          if (i >= txt.length) throw new Error('YAML línea ' + n + ': mapa en línea sin cerrar');
          var ini = i; while (i < txt.length && txt.charAt(i) !== ':') i++;
          var key = escalar(txt.slice(ini, i)).v; i++;
          r.e.push({ key: String(key), val: valor(), n: n }); esp(); if (txt.charAt(i) === ',') i++; esp();
        }
        i++; return r;
      }
      var j = i, q = null;
      if (c === '"' || c === "'") { q = c; j = i + 1; while (j < txt.length && txt.charAt(j) !== q) j++; j++; s = txt.slice(i, j); i = j; return { k: 'sc', v: escalar(s).v, a: n, b: n }; }
      while (j < txt.length && ',]}'.indexOf(txt.charAt(j)) < 0) j++;
      s = txt.slice(i, j); i = j; return { k: 'sc', v: escalar(s).v, a: n, b: n };
    }
    return valor();
  }

  function parseYaml(text) {
    var L = [], anclas = {};
    String(text).split('\n').forEach(function (s, i) {
      s = s.replace(/\r$/, ''); var t = quitarComentario(s).replace(/\s+$/, '');
      if (!t.trim()) return;
      if (/\t/.test(/^\s*/.exec(t)[0])) throw new Error('YAML línea ' + (i + 1) + ': tabulación en la sangría');
      L.push({ ind: /^ */.exec(t)[0].length, txt: t.trim(), n: i + 1 });
    });
    function fin(nodo) { return nodo.b; }
    function valorTrasClave(i, ind, rest, nLinea) {
      // rest = lo que sigue a «clave:» en la misma línea (sin comentario); devuelve [nodo, siguiente]
      var anc = null, m;
      m = /^&([\w-]+)\s*(.*)$/.exec(rest); if (m) { anc = m[1]; rest = m[2]; }
      var r;
      if (rest === '') {
        if (i + 1 < L.length && L[i + 1].ind > ind) r = bloque(i + 1, L[i + 1].ind);
        else if (i + 1 < L.length && L[i + 1].ind === ind && esItem(L[i + 1].txt)) r = seq(i + 1, ind);
        else r = [{ k: 'sc', v: null, a: nLinea, b: nLinea }, i + 1];
      } else if (rest.charAt(0) === '*') {
        var ref = anclas[rest.slice(1)]; if (!ref) throw new Error('YAML línea ' + nLinea + ': alias sin ancla ' + rest);
        r = [{ k: 'alias', ref: ref, a: nLinea, b: nLinea, nombre: rest.slice(1) }, i + 1];
      } else if (rest.charAt(0) === '[' || rest.charAt(0) === '{') {
        r = [parseFlujo(rest, nLinea), i + 1];
      } else if (rest.charAt(0) === '|' || rest.charAt(0) === '>') {
        throw new Error('YAML línea ' + nLinea + ': bloque literal no soportado');
      } else {
        if (i + 1 < L.length && L[i + 1].ind > ind && !esItem(L[i + 1].txt) && posDosPuntos(L[i + 1].txt) < 0) throw new Error('YAML línea ' + L[i + 1].n + ': escalar de varias líneas no soportado');
        r = [{ k: 'sc', v: escalar(rest).v, a: nLinea, b: nLinea }, i + 1];
      }
      if (anc) anclas[anc] = r[0];
      return r;
    }
    function bloque(i, ind) { return esItem(L[i].txt) ? seq(i, ind) : map(i, ind); }
    function seq(i, ind) {
      var r = { k: 'seq', i: [], a: L[i].n, b: L[i].n }, rest, off, sub;
      while (i < L.length && L[i].ind === ind && esItem(L[i].txt)) {
        rest = L[i].txt === '-' ? '' : L[i].txt.slice(1).replace(/^\s+/, '');
        off = L[i].txt.length - rest.length;
        if (rest === '') {
          i++;
          if (i < L.length && L[i].ind > ind) { sub = bloque(i, L[i].ind); r.i.push(sub[0]); i = sub[1]; } else r.i.push({ k: 'sc', v: null, a: L[i - 1].n, b: L[i - 1].n });
        } else if (posDosPuntos(rest) >= 0 && rest.charAt(0) !== '[' && rest.charAt(0) !== '{' && rest.charAt(0) !== '"' && rest.charAt(0) !== "'") {
          L[i] = { ind: ind + off, txt: rest, n: L[i].n };
          sub = map(i, ind + off); r.i.push(sub[0]); i = sub[1];
        } else {
          var nodo = (rest.charAt(0) === '[' || rest.charAt(0) === '{') ? parseFlujo(rest, L[i].n) : { k: 'sc', v: escalar(rest).v, a: L[i].n, b: L[i].n };
          r.i.push(nodo); i++;
        }
        r.b = r.i[r.i.length - 1].b;
      }
      return [r, i];
    }
    function map(i, ind) {
      var r = { k: 'map', e: [], a: L[i].n, b: L[i].n }, p, key, rest, sub;
      while (i < L.length && L[i].ind === ind && !esItem(L[i].txt)) {
        p = posDosPuntos(L[i].txt);
        if (p < 0) throw new Error('YAML línea ' + L[i].n + ': se esperaba «clave: valor» y hay «' + L[i].txt.slice(0, 40) + '»');
        key = escalar(L[i].txt.slice(0, p)).v; rest = L[i].txt.slice(p + 1).trim();
        sub = valorTrasClave(i, ind, rest, L[i].n);
        r.e.push({ key: String(key), val: sub[0], n: L[i].n }); i = sub[1];
        r.b = Math.max(r.b, fin(sub[0]));
      }
      if (i < L.length && L[i].ind > ind && !esItem(L[i].txt) === false && false) return [r, i];
      return [r, i];
    }
    if (!L.length) return { k: 'map', e: [], a: 1, b: 1 };
    var res = bloque(0, L[0].ind);
    if (res[1] < L.length) throw new Error('YAML línea ' + L[res[1]].n + ': sangría inesperada («' + L[res[1]].txt.slice(0, 40) + '»)');
    return res[0];
  }
  function real(n) { while (n && n.k === 'alias') n = n.ref; return n; }
  function aJs(n) {
    n = real(n); if (!n) return undefined;
    if (n.k === 'sc') return n.v;
    if (n.k === 'seq') return n.i.map(aJs);
    var o = {}; n.e.forEach(function (e) { o[e.key] = aJs(e.val); }); return o;
  }
  function hijo(n, key) { n = real(n); if (!n || n.k !== 'map') return null; for (var i = 0; i < n.e.length; i++) if (n.e[i].key === key) return n.e[i]; return null; }
  function lineaDe(texto, regex) { var l = String(texto).split('\n'), i; for (i = 0; i < l.length; i++) if (regex.test(l[i])) return i + 1; return null; }

  // ============================== grafo de un job ==============================
  var CLAVES_TAREA = ['max_retries', 'min_retry_interval_millis', 'run_if', 'retry_on_timeout', 'timeout_seconds', 'disabled'];
  function corta(k) { return String(k).replace(/^mt-\$\{bundle\.target\}-/, ''); }
  function grafoJob(text) {
    var doc = parseYaml(text), res = hijo(doc, 'resources'), jobs = res && hijo(res.val, 'jobs'), out = [];
    if (!jobs) return { jobs: [] };
    real(jobs.val).e.forEach(function (je) {
      var jn = real(je.val), tareasE = hijo(jn, 'tasks'), job = { clave: je.key, nombre: null, a: je.n, b: jn.b, tareas: [], atributos: {} }, ne = hijo(jn, 'name');
      job.nombre = ne ? aJs(ne.val) : je.key;
      ['schedule', 'trigger', 'continuous', 'max_concurrent_runs', 'timeout_seconds', 'performance_target', 'queue', 'email_notifications'].forEach(function (k) {
        var e = hijo(jn, k); if (e) job.atributos[k] = { v: aJs(e.val), n: e.n, b: real(e.val).b };
      });
      if (tareasE) real(tareasE.val).i.forEach(function (tn) {
        tn = real(tn);
        var kE = hijo(tn, 'task_key'), t = { key: aJs(kE.val), corta: null, deps: [], notebook: null, nb: null, params: {}, paramLinea: {}, extra: {}, a: tn.a, b: tn.b, notebookLinea: null };
        t.corta = corta(t.key);
        var d = hijo(tn, 'depends_on');
        if (d) real(d.val).i.forEach(function (x) { var v = aJs(x); t.deps.push(typeof v === 'string' ? v : v.task_key); });
        var nt = hijo(tn, 'notebook_task');
        if (nt) {
          var np = hijo(nt.val, 'notebook_path'); if (np) { t.notebook = aJs(np.val); t.nb = String(t.notebook).split('/').pop(); t.notebookLinea = np.n; }
          var bp = hijo(nt.val, 'base_parameters');
          if (bp) { var bn = real(bp.val); bn.e.forEach(function (pe) { t.params[pe.key] = aJs(pe.val); t.paramLinea[pe.key] = pe.n; }); t.paramsAlias = bp.val.k === 'alias' ? bp.val.nombre : null; t.paramsA = bp.n; t.paramsB = bn.b; }
        }
        CLAVES_TAREA.forEach(function (k) { var e = hijo(tn, k); if (e) t.extra[k] = aJs(e.val); });
        job.tareas.push(t);
      });
      out.push(job);
    });
    return { jobs: out };
  }
  function igual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function difParams(h, p) {
    var o = [], k;
    Object.keys(p).forEach(function (k) { if (!(k in h)) o.push('+ parámetro ' + k + ' = ' + JSON.stringify(p[k])); else if (!igual(h[k], p[k])) o.push('≠ parámetro ' + k + ': ' + JSON.stringify(h[k]) + ' → ' + JSON.stringify(p[k])); });
    Object.keys(h).forEach(function (k) { if (!(k in p)) o.push('− parámetro ' + k); });
    return o;
  }
  function difTarea(h, p) {
    var c = [];
    if (h.notebook !== p.notebook) c.push('≠ notebook: ' + h.nb + ' → ' + p.nb);
    var dh = h.deps.slice().sort(), dp = p.deps.slice().sort();
    if (!igual(dh, dp)) c.push('≠ depende de: [' + dh.map(corta).join(', ') + '] → [' + dp.map(corta).join(', ') + ']');
    c = c.concat(difParams(h.params, p.params));
    CLAVES_TAREA.forEach(function (k) { if (!igual(h.extra[k], p.extra[k])) c.push('≠ ' + k + ': ' + JSON.stringify(h.extra[k]) + ' → ' + JSON.stringify(p.extra[k])); });
    return c;
  }
  // gHoy/gPlan: salida de grafoJob (o null). Devuelve por job: {clave, nombre, marca, cambios, tareas:[{key, corta, marca, cambios, h, p}]}
  function difGrafo(gH, gP) {
    var res = [], porH = {}, porP = {};
    ((gH && gH.jobs) || []).forEach(function (j) { porH[j.clave] = j; }); ((gP && gP.jobs) || []).forEach(function (j) { porP[j.clave] = j; });
    var claves = Object.keys(porP); Object.keys(porH).forEach(function (k) { if (claves.indexOf(k) < 0) claves.push(k); });
    claves.forEach(function (ck) {
      var h = porH[ck] || null, p = porP[ck] || null, r = { clave: ck, nombre: (p || h).nombre, h: h, p: p, marca: !h ? '+' : !p ? '−' : '=', cambios: [], tareas: [] }, ks = [];
      ((p || h).tareas).forEach(function (t) { ks.push(t.key); }); if (h && p) h.tareas.forEach(function (t) { if (ks.indexOf(t.key) < 0) ks.push(t.key); });
      var th = {}, tp = {}; (h ? h.tareas : []).forEach(function (t) { th[t.key] = t; }); (p ? p.tareas : []).forEach(function (t) { tp[t.key] = t; });
      ks.forEach(function (k) {
        var a = th[k] || null, b = tp[k] || null, o = { key: k, corta: corta(k), h: a, p: b, marca: '=', cambios: [] };
        if (!a && b) o.marca = '+'; else if (a && !b) o.marca = '−'; else { o.cambios = difTarea(a, b); if (o.cambios.length) o.marca = '≠'; }
        r.tareas.push(o);
      });
      if (h && p) {
        Object.keys(p.atributos).concat(Object.keys(h.atributos).filter(function (k) { return !(k in p.atributos); })).forEach(function (k) {
          var vh = h.atributos[k] && h.atributos[k].v, vp = p.atributos[k] && p.atributos[k].v;
          if (!igual(vh, vp)) r.cambios.push('≠ ' + k + ': ' + JSON.stringify(vh) + ' → ' + JSON.stringify(vp));
        });
        if (r.tareas.some(function (t) { return t.marca !== '='; })) r.marca = '≠'; else if (r.cambios.length) r.marca = '≠';
      }
      res.push(r);
    });
    return res;
  }
  // claves de un YAML de configuración (rutas con punto) con su línea: para mostrar qué claves agrega el plan
  function claveLineas(text) {
    var out = {};
    (function rec(n, pre) {
      n = real(n); if (!n) return;
      if (n.k === 'map') n.e.forEach(function (e) { var p = pre ? pre + '.' + e.key : e.key; out[p] = { n: e.n, v: aJs(e.val), b: real(e.val).b }; rec(e.val, p); });
    })(parseYaml(text), '');
    return out;
  }
  function difClaves(tH, tP) {
    var h = tH ? claveLineas(tH) : {}, p = claveLineas(tP), o = { agregadas: [], quitadas: [], cambiadas: [] };
    Object.keys(p).forEach(function (k) {
      if (!(k in h)) { if (typeof p[k].v !== 'object' || p[k].v === null) o.agregadas.push({ clave: k, v: p[k].v, n: p[k].n }); }
      else if (typeof p[k].v !== 'object' && !igual(h[k].v, p[k].v)) o.cambiadas.push({ clave: k, de: h[k].v, a: p[k].v, n: p[k].n });
    });
    Object.keys(h).forEach(function (k) { if (!(k in p) && (typeof h[k].v !== 'object' || h[k].v === null)) o.quitadas.push({ clave: k, n: h[k].n }); });
    return o;
  }

  // ============================== anclas en código ==============================
  function lineas(t) { var l = String(t == null ? '' : t).split('\n'); if (l.length && l[l.length - 1] === '') l.pop(); return l; }
  function coincide(s, pat) { return pat instanceof RegExp ? pat.test(s) : s.indexOf(pat) >= 0; }
  function sangria(s) { return /^\s*/.exec(s)[0].length; }
  // spec: {def:'nombre'} | {ini, n} | {ini, fin} | {ini} ; desde: línea (1-based) a partir de la cual buscar
  function ancla(texto, spec) {
    var L = lineas(texto), i, a = -1, b, desde = (spec.desde || 1) - 1, ini = spec.def ? new RegExp('^\\s*(async\\s+)?def ' + spec.def + '\\(') : spec.ini;
    for (i = desde; i < L.length; i++) if (coincide(L[i], ini)) { a = i; break; }
    if (a < 0) throw new Error('ancla no encontrada: ' + (spec.def ? 'def ' + spec.def : String(spec.ini)));
    b = a;
    if (spec.def) {
      var ind = sangria(L[a]), j = a + 1;
      while (j < L.length && (L[j].trim() === '' || sangria(L[j]) > ind || /^\s*[)\]]/.test(L[j]))) j++;
      b = j - 1; while (b > a && L[b].trim() === '') b--;
    } else if (spec.fin) {
      for (j = a; j < L.length; j++) if (coincide(L[j], spec.fin)) { b = j; break; }
      if (j >= L.length) throw new Error('ancla sin fin: ' + String(spec.fin));
    } else if (spec.n) b = Math.min(L.length - 1, a + spec.n - 1);
    return { a: a + 1, b: b + 1 };
  }
  function conComentario(texto, a) {
    var L = lineas(texto); while (a > 1 && /^\s*#/.test(L[a - 2])) a--; return a;
  }

  // ============================== definición de los flujos ==============================
  // Archivos y flujos del proyecto: los entrega flujos_def.js con Flujos.definir (son datos del proyecto, no del panel).
  var F = {}, DEF = null, EXTRAS = [];
  function definir(d) { F = (d && d.archivos) || {}; DEF = (d && d.especificaciones) || null; EXTRAS = (d && d.extras) || []; }
  function extras() { return EXTRAS; }
  function claves() { return Object.keys(F).map(function (k) { return F[k]; }); }
  function nombreArchivo(k) { return k.split('/').pop(); }

  // A(clave, spec, version) → especificación de cita de código
  function A(k, spec, v) { return { tipo: 'codigo', k: F[k] || k, spec: spec, v: v || 'plan' }; }
  function Y(k, spec, v) { return { tipo: 'yaml', k: F[k] || k, spec: spec, v: v || 'plan' }; }
  function D(ref, buscar) { return { tipo: 'datos', ref: ref, buscar: buscar }; }

  function especificaciones() { return DEF ? DEF({ A: A, Y: Y, D: D }) : []; }

  // ============================== construcción ==============================
  function sha7(d) { return d && d.sha ? String(d.sha).slice(0, 7) : '?'; }
  function citar(fuente, spec, errores, ctx) {
    var ent = fuente(spec.k);
    if (!ent) throw new Error('archivo sin copia de código: ' + spec.k);
    var ver = ent[spec.v];
    if (!ver || ver.texto == null) throw new Error('el archivo no tiene versión «' + spec.v + '»: ' + spec.k);
    var r;
    if (spec.tipo === 'yaml' && spec.rango) r = spec.rango; else r = ancla(ver.texto, spec.spec);
    var a = spec.tipo === 'yaml' && spec.spec && spec.spec.conComentario ? conComentario(ver.texto, r.a) : r.a;
    return { tipo: 'codigo', k: spec.k, v: spec.v, sha7: sha7(ver), a: a, b: r.b, archivo: nombreArchivo(spec.k), ref: ver.ref || null,
      etiqueta: nombreArchivo(spec.k) + '@' + sha7(ver) + ' líneas ' + a + (r.b !== a ? '–' + r.b : '') + (spec.v === 'hoy' ? ' (hoy)' : '') };
  }
  function citaRango(fuente, k, v, a, b) {
    var ent = fuente(k), ver = ent && ent[v];
    return { tipo: 'codigo', k: k, v: v, sha7: sha7(ver), a: a, b: b, archivo: nombreArchivo(k), etiqueta: nombreArchivo(k) + '@' + sha7(ver) + ' líneas ' + a + (b !== a ? '–' + b : '') + (v === 'hoy' ? ' (hoy)' : '') };
  }
  function resumenTarea(t) {
    var o = [];
    if (t.nb) o.push('notebook ' + t.nb);
    if (t.deps.length) o.push('después de ' + t.deps.map(corta).join(', ')); else o.push('sin dependencias');
    var kp = Object.keys(t.params); if (kp.length) o.push(kp.length + ' parámetros');
    Object.keys(t.extra).forEach(function (k) { o.push(k + ' ' + t.extra[k]); });
    return o.join(' · ');
  }
  function paramsClave(t) { return Object.keys(t.params).map(function (k) { return k + ' = ' + JSON.stringify(t.params[k]); }); }

  function construir(fuente, DATOS) {
    var specs = especificaciones(), out = [], datos = (DATOS && DATOS.contenido) || {};
    specs.forEach(function (sp) {
      var flujo = { id: sp.id, titulo: sp.titulo, corto: sp.corto, resumen: sp.resumen, carriles: sp.carriles, piezas: sp.piezas, comps: sp.comps, fases: sp.fases, pasos: [], dudas: (sp.dudas || []).slice(), grafos: [], conteo: { yaml: 0, codigo: 0, datos: 0 } };
      var grafos = {}, difs = {}, claveDif = {};
      (sp.jobs || []).forEach(function (j) {
        var ent = fuente(F[j.clave]); if (!ent) { flujo.dudas.push('Sin copia de código de ' + F[j.clave]); return; }
        var gh = ent.hoy ? grafoJob(ent.hoy.texto) : null, gp = ent.plan ? grafoJob(ent.plan.texto) : (ent.hoy ? grafoJob(ent.hoy.texto) : null);
        var d = difGrafo(gh, gp).filter(function (x) { return x.clave === j.job; })[0];
        grafos[j.id] = { ent: ent, k: F[j.clave], dif: d }; difs[j.id] = d;
      });
      (sp.claves || []).forEach(function (c) {
        var ent = fuente(F[c.clave]); if (ent) claveDif[c.id] = { ent: ent, k: F[c.clave], dif: difClaves(ent.hoy && ent.hoy.texto, (ent.plan || ent.hoy).texto) };
      });
      function omitir(p, e) { flujo.dudas.push('Paso omitido «' + p.t + '»: ' + e.message); }
      function citas(lista, p) {
        var o = [];
        (lista || []).forEach(function (s) { o.push(citar(fuente, s)); });
        return o;
      }
      function lado(l, p) { return { q: l.q, f: citas(l.f, p) }; }

      // YAML: tarea / job / claves del archivo de configuración
      sp.pasos.forEach(function (p) {
        var paso = { id: p.id, carril: p.carril, t: p.t, comp: p.comp || null, pieza: p.pieza || null, deps: [], tras: p.tras || [], en: p.en || null, flujo: p.flujo || null, origen: 'codigo', marca: '=', cambios: [], h: null, p: null, pendiente: false, extra: null };
        (p.deps || []).forEach(function (d) { paso.deps.push(typeof d === 'string' ? { de: d } : d); });
        try {
          if (p.yaml) {
            var g = grafos[p.yaml.job]; if (!g) throw new Error('job sin grafo');
            var t = g.dif.tareas.filter(function (x) { return x.corta === p.yaml.tarea; })[0]; if (!t) throw new Error('tarea no hallada en el YAML: ' + p.yaml.tarea);
            paso.origen = 'yaml'; paso.marca = t.marca; paso.cambios = t.cambios.slice(); paso.tarea = { key: t.key, corta: t.corta };
            paso.t = 'Tarea ' + p.t;
            var tp = t.p, th = t.h;
            if (tp) {
              var a = conComentario(g.ent.plan.texto, tp.a);
              var f0 = citaRango(fuente, g.k, 'plan', a, tp.b);
              var desc = resumenTarea(tp);
              paso.p = { q: p.gloss + ' [' + desc + ']', f: [f0], params: paramsClave(tp) };
              if (tp.paramsAlias) paso.p.q += ' (parámetros compartidos con otra tarea: ancla ' + tp.paramsAlias + ')';
              (p.extra || []).forEach(function (s) { paso.p.f.push(citar(fuente, s)); });
            }
            if (th) {
              var fh = citaRango(fuente, g.k, 'hoy', conComentario(g.ent.hoy.texto, th.a), th.b);
              paso.h = { q: p.gloss ? 'En el YAML de hoy [' + resumenTarea(th) + ']' : '', f: [fh] };
            }
            flujo.conteo.yaml++;
          } else if (p.yamlJob) {
            var gj = grafos[p.yamlJob.job]; if (!gj) throw new Error('job sin grafo');
            var d = gj.dif; paso.origen = 'yaml'; paso.marca = d.marca; paso.cambios = [];
            d.tareas.forEach(function (t) { if (t.marca !== '=') t.cambios.forEach(function (c) { paso.cambios.push(t.corta + ': ' + c); }); if (t.marca === '+') paso.cambios.push('+ tarea ' + t.corta); if (t.marca === '−') paso.cambios.push('− tarea ' + t.corta); });
            d.cambios.forEach(function (c) { paso.cambios.push('job: ' + c); });
            var sch = d.p.atributos.schedule; var cron = sch && sch.v && sch.v.quartz_cron_expression;
            var tx = p.gloss + ' [cron ' + cron + ' (' + (sch.v.timezone_id || '') + ') · ' + d.p.tareas.length + ' tareas]';
            paso.p = { q: tx, f: [citaRango(fuente, gj.k, 'plan', d.p.a, d.p.b)] };
            paso.h = { q: 'Igual salvo lo listado en «Diferencias» [' + d.h.tareas.length + ' tareas]', f: [citaRango(fuente, gj.k, 'hoy', d.h.a, d.h.b)] };
            paso.extra = { tareas: d.tareas.map(function (t) { return { corta: t.corta, marca: t.marca, nb: (t.p || t.h).nb, deps: (t.p || t.h).deps.map(corta), cambios: t.cambios }; }) };
            flujo.conteo.yaml++;
          } else if (p.catalogo) {
            var cd = claveDif.cat; if (!cd) throw new Error('catálogo sin diferencias');
            paso.origen = 'yaml'; var lst = cd.dif.agregadas;
            paso.marca = lst.length || cd.dif.cambiadas.length ? '≠' : '=';
            paso.cambios = lst.map(function (x) { return '+ ' + x.clave + ' = ' + JSON.stringify(x.v) + ' (línea ' + x.n + ')'; }).concat(cd.dif.cambiadas.map(function (x) { return '≠ ' + x.clave + ': ' + JSON.stringify(x.de) + ' → ' + JSON.stringify(x.a); })).concat(cd.dif.quitadas.map(function (x) { return '− ' + x.clave; }));
            var fl = lst.map(function (x) { return x.n; }); var mn = Math.min.apply(null, fl), mx = Math.max.apply(null, fl);
            paso.p = { q: p.gloss + ' Claves nuevas: ' + lst.map(function (x) { var pre = nombreArchivo(cd.k).replace(/\.[^.]*$/, '') + '.'; return x.clave.indexOf(pre) === 0 ? x.clave.slice(pre.length) : x.clave; }).join(', ') + '.', f: lst.map(function (x) { return citaRango(fuente, cd.k, 'plan', x.n, x.n); }) };
            paso.h = { q: 'Hoy el archivo no tiene estas claves: no hay interruptor ni esquemas de configuración ni de batch.', f: [] };
            paso.agregadas = lst;
            flujo.conteo.yaml++;
          } else {
            if (p.h) paso.h = lado(p.h, p);
            if (p.p) paso.p = lado(p.p, p);
            paso.marca = paso.h && paso.p ? '≠' : paso.p ? '+' : paso.h ? '−' : '=';
            paso.cambios = (p.cambios || []).slice();
            paso.origen = 'codigo'; flujo.conteo.codigo++;
          }
        } catch (e) { omitir(p, e); return; }
        flujo.pasos.push(paso);
      });
      // pasos pendientes (por hacer): texto de datos.js
      (sp.pendientes || []).forEach(function (pd) {
        var txt = null, ref = null, i;
        if (pd.buscarPend) { var L = datos.pendientes || []; for (i = 0; i < L.length; i++) if (pd.buscarPend.test(L[i].texto)) { txt = L[i].texto; ref = 'contenido.pendientes · ' + (L[i].tipo || '') + (L[i].quien ? ' · ' + L[i].quien : ''); break; } }
        if (txt == null && pd.buscarPlan) { var ps = (datos.plan && datos.plan.pasos) || []; for (i = 0; i < ps.length; i++) if (pd.buscarPlan.test(ps[i].texto)) { txt = ps[i].texto + (ps[i].entrega ? ': ' + ps[i].entrega : ''); ref = 'contenido.plan.pasos · ' + (ps[i].estado || ''); break; } }
        if (txt == null) { flujo.dudas.push('Paso pendiente omitido «' + pd.t + '»: no está en datos.js'); return; }
        flujo.pasos.push({ id: pd.id, carril: pd.carril, t: pd.t, comp: pd.comp || null, pieza: null, deps: (pd.deps || []).map(function (d) { return { de: d }; }), tras: [], en: null, flujo: null, origen: 'datos', marca: '+', cambios: [], h: null,
          p: { q: txt, f: [{ tipo: 'datos', etiqueta: 'fuente: plan (datos.js) · ' + ref }] }, pendiente: true, extra: null });
        flujo.conteo.datos++;
      });
      // dependencias hacia pasos omitidos: se quitan
      var ids = {}; flujo.pasos.forEach(function (p) { ids[p.id] = 1; });
      flujo.pasos.forEach(function (p) { p.deps = p.deps.filter(function (d) { return ids[d.de]; }); p.tras = p.tras.filter(function (d) { return ids[d]; }); if (p.en && !ids[p.en]) p.en = null; });
      // grafos del flujo (para el resumen «Cambios del grafo»)
      Object.keys(difs).forEach(function (k) { var d = difs[k]; flujo.grafos.push({ id: k, nombre: d.nombre, marca: d.marca, cambios: d.cambios, tareas: d.tareas.map(function (t) { return { corta: t.corta, marca: t.marca, cambios: t.cambios, nb: (t.p || t.h).nb, deps: (t.p || t.h).deps.map(corta), hoy: !!t.h, plan: !!t.p, a: (t.p || t.h).a, b: (t.p || t.h).b, v: t.p ? 'plan' : 'hoy' }; }), fuente: grafos[k].k, shaHoy: grafos[k].ent.hoy ? sha7(grafos[k].ent.hoy) : null, shaPlan: grafos[k].ent.plan ? sha7(grafos[k].ent.plan) : null }); });
      if (claveDif.cat) flujo.grafos.push({ id: 'cat', nombre: nombreArchivo(claveDif.cat.k), marca: '≠', cambios: [], tareas: [], claves: claveDif.cat.dif, fuente: claveDif.cat.k });
      out.push(flujo);
    });
    return out;
  }

  // ============================== disposición (carriles x columnas) ==============================
  var LY = { colW: 176, boxW: 160, boxH: 56, gapY: 8, laneLab: 118, padL: 10, padT: 6, stripH: 24 };
  function visible(p, modo) { return modo === 'hoy' ? !!p.h : modo === 'plan' ? !!p.p : true; }
  function disponer(flujo, modo) {
    var pasos = flujo.pasos.filter(function (p) { return visible(p, modo); }), por = {}, col = {}, i;
    pasos.forEach(function (p) { por[p.id] = p; });
    function previos(p) {
      var o = [];
      if (p.en && por[p.en]) o.push(p.en);
      p.deps.forEach(function (d) { if (por[d.de] && !(p.en && por[p.en] && por[d.de].en === p.en)) o.push(d.de); });
      (p.tras || []).forEach(function (d) { if (por[d]) o.push(d); });
      return o;
    }
    function c(id, pila) {
      if (col[id] != null) return col[id];
      if (pila.indexOf(id) >= 0) throw new Error('ciclo de dependencias en ' + id);
      var p = por[id], m = -1, pila2 = pila.concat(id), pre = previos(p);
      // un sub-paso (en: tarea) va una columna después de su tarea y se apila en vertical con sus hermanos
      pre.forEach(function (d) { m = Math.max(m, c(d, pila2)); });
      // columnas topológicas compactas: con una sola dependencia en otro carril, comparte columna con ella (flecha vertical)
      var unica = !p.en && !(p.tras || []).length && pre.length === 1 && por[pre[0]].carril !== p.carril;
      return (col[id] = unica ? m : m + 1);
    }
    pasos.forEach(function (p) { c(p.id, []); });
    // orden de lectura: topológico estable (respeta el orden en que se definieron los pasos)
    var orden = [], hecho = {};
    while (orden.length < pasos.length) {
      var sig = null;
      for (i = 0; i < pasos.length; i++) { var q = pasos[i]; if (hecho[q.id]) continue; if (previos(q).every(function (d) { return hecho[d]; })) { sig = q; break; } }
      if (!sig) throw new Error('ciclo de dependencias');
      hecho[sig.id] = 1; orden.push(sig.id);
    }
    var num = {}; orden.forEach(function (id, k) { num[id] = k + 1; });
    // pila por (carril, columna), en orden de lectura
    var celdas = {}, fila = {};
    orden.forEach(function (id) { var p = por[id], k = p.carril + '|' + col[id]; celdas[k] = celdas[k] || []; fila[id] = celdas[k].length; celdas[k].push(id); });
    var yCarril = {}, y = LY.padT, nCols = 0, carr = flujo.carriles;
    carr.forEach(function (cr) {
      var mx = 0; Object.keys(celdas).forEach(function (k) { if (k.indexOf(cr.id + '|') === 0) mx = Math.max(mx, celdas[k].length); });
      yCarril[cr.id] = { y: y, h: mx ? mx * (LY.boxH + LY.gapY) + LY.gapY : LY.stripH, vacio: !mx }; y += yCarril[cr.id].h;
    });
    var pos = {};
    pasos.forEach(function (p) { nCols = Math.max(nCols, col[p.id] + 1); pos[p.id] = { x: LY.laneLab + LY.padL + col[p.id] * LY.colW, y: yCarril[p.carril].y + LY.gapY + fila[p.id] * (LY.boxH + LY.gapY), w: LY.boxW, h: LY.boxH, col: col[p.id] }; });
    var flechas = [];
    pasos.forEach(function (p) {
      p.deps.forEach(function (d) {
        if (!por[d.de]) return; var a = pos[d.de], b = pos[p.id], f;
        if (a.col === b.col) { var abajo = b.y >= a.y; f = { x1: a.x + a.w / 2, y1: abajo ? a.y + a.h : a.y, x2: b.x + b.w / 2, y2: abajo ? b.y : b.y + b.h, vert: true }; }
        else f = { x1: a.x + a.w, y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2, vert: false };
        f.de = d.de; f.a = p.id; f.et = d.et || ''; f.alt = !!d.et; flechas.push(f);
      });
    });
    var ancho = LY.laneLab + LY.padL * 2 + nCols * LY.colW - (LY.colW - LY.boxW);
    return { pos: pos, num: num, carriles: carr.map(function (cr) { return { id: cr.id, nombre: cr.nombre, y: yCarril[cr.id].y, h: yCarril[cr.id].h, vacio: yCarril[cr.id].vacio }; }), flechas: flechas, ancho: ancho, alto: y + LY.padT, orden: orden, nCols: nCols, pasos: pasos.map(function (p) { return p.id; }) };
  }

  // ---- interacción (puras) ----
  // cadena: todos los predecesores y sucesores de un paso, con las flechas del camino
  function cadena(L, id) {
    var ids = {}, edges = {}; ids[id] = 1;
    function rec(sentido) {
      var cola = [id], vis = {}; vis[id] = 1;
      while (cola.length) {
        var u = cola.shift();
        L.flechas.forEach(function (f) {
          var desde = sentido === 'abajo' ? f.de : f.a, hacia = sentido === 'abajo' ? f.a : f.de;
          if (desde !== u) return;
          edges[f.de + '>' + f.a] = 1; ids[hacia] = 1;
          if (!vis[hacia]) { vis[hacia] = 1; cola.push(hacia); }
        });
      }
    }
    rec('abajo'); rec('arriba');
    return { ids: ids, edges: edges };
  }
  // ruta de fallo: el paso destino de una flecha «si falla» y todo lo que desemboca en él por flechas alternativas
  function rutaFalla(L, destino) {
    var ids = {}, edges = {}; ids[destino] = 1;
    L.flechas.forEach(function (f) { if (f.alt && f.a === destino) { ids[f.de] = 1; edges[f.de + '>' + f.a] = 1; } });
    return { ids: ids, edges: edges };
  }
  function delCarril(L, flujo, carril) {
    var ids = {}, edges = {};
    flujo.pasos.forEach(function (p) { if (p.carril === carril && L.pos[p.id]) ids[p.id] = 1; });
    L.flechas.forEach(function (f) { if (ids[f.de] && ids[f.a]) edges[f.de + '>' + f.a] = 1; });
    return { ids: ids, edges: edges };
  }
  // vecino: 'ant' / 'sig' en el orden de lectura; 'arriba' / 'abajo' al carril contiguo con pasos (el paso más cercano en columna)
  function vecino(flujo, L, id, dir) {
    var i = L.orden.indexOf(id);
    if (dir === 'ant') return i > 0 ? L.orden[i - 1] : null;
    if (dir === 'sig') return i >= 0 && i < L.orden.length - 1 ? L.orden[i + 1] : null;
    var p = flujo.pasos.filter(function (x) { return x.id === id; })[0]; if (!p) return null;
    var lanes = L.carriles.filter(function (c) { return !c.vacio; }).map(function (c) { return c.id; }), li = lanes.indexOf(p.carril), tj = li + (dir === 'abajo' ? 1 : -1);
    if (li < 0 || tj < 0 || tj >= lanes.length) return null;
    var mejor = null, d0 = Infinity, c0 = L.pos[id].col;
    L.orden.forEach(function (o) { var q = flujo.pasos.filter(function (x) { return x.id === o; })[0]; if (q.carril !== lanes[tj]) return; var d = Math.abs(L.pos[o].col - c0); if (d < d0) { d0 = d; mejor = o; } });
    return mejor;
  }

  // Qué flujos tocan un componente, una pieza o una fase (metadatos estáticos: no necesita cargar código)
  function entradas() {
    var porComp = {}, porPieza = {}, porFase = {};
    function add(o, k, f, paso) { if (!k) return; o[k] = o[k] || []; if (!o[k].some(function (x) { return x.id === f.id; })) o[k].push({ id: f.id, titulo: f.titulo, paso: paso || null }); }
    especificaciones().forEach(function (sp) {
      (sp.comps || []).forEach(function (c) { add(porComp, c, sp, null); });
      (sp.piezas || []).forEach(function (c) { add(porPieza, c, sp, null); });
      (sp.fases || []).forEach(function (c) { add(porFase, c, sp, null); });
      sp.pasos.concat(sp.pendientes || []).forEach(function (p) { if (p.comp) { var l = porComp[p.comp] = porComp[p.comp] || []; var ex = l.filter(function (x) { return x.id === sp.id; })[0]; if (!ex) l.push({ id: sp.id, titulo: sp.titulo, paso: p.id }); else if (!ex.paso) ex.paso = p.id; }
        if (p.pieza) { var l2 = porPieza[p.pieza] = porPieza[p.pieza] || []; var ex2 = l2.filter(function (x) { return x.id === sp.id; })[0]; if (!ex2) l2.push({ id: sp.id, titulo: sp.titulo, paso: p.id }); else if (!ex2.paso) ex2.paso = p.id; } });
    });
    return { porComp: porComp, porPieza: porPieza, porFase: porFase };
  }
  function marcaEn(p, modo) {
    if (modo === 'hoy') return p.h ? (p.p ? '=' : '−') : null;
    if (modo === 'plan') return p.p ? (p.h ? '=' : '+') : null;
    return p.marca;
  }

  return { parseYaml: parseYaml, aJs: aJs, grafoJob: grafoJob, difGrafo: difGrafo, difClaves: difClaves, claveLineas: claveLineas, ancla: ancla, conComentario: conComentario, lineas: lineas,
    construir: construir, disponer: disponer, entradas: entradas, cadena: cadena, rutaFalla: rutaFalla, delCarril: delCarril, vecino: vecino, claves: claves, especificaciones: especificaciones, marcaEn: marcaEn, corta: corta, LY: LY, definir: definir, extras: extras, archivos: function () { return F; } };
});
