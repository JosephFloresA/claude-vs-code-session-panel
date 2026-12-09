/* Pizarra v2 · motor · diff.js
 * Render del diff real (DATOS.codigo.hunks) con + (verde), − (rojo) y contexto. Script plano: window.Diff.
 *
 * Diff.usar(DATOS)                      fija la fuente (Modelo.armar ya lo hace; por omisión usa window.DATOS)
 * Diff.html(archivoId, { max:400 })     HTML (clases df-*, estilos en ui.css). max = tope de líneas mostradas en total
 * Diff.cabecera(archivoId)              HTML con ruta, +más −menos, repo y commit (o «sin commit»)
 * Diff.resumen(archivoId)               {mas, menos, hunks, recortado} o null
 * Diff.escapar(texto)                   escapa HTML */
(function () {
  'use strict';
  var D = null, idx = null, idxDe = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function datos() { var d = D || window.DATOS; if (d !== idxDe) { idx = null; idxDe = d; } return d || null; }
  function codigo() { var d = datos(); return (d && d.codigo) || {}; }
  function indices() {
    if (idx) return idx;
    var K = codigo(), a = {}, h = {};
    (K.archivos || []).forEach(function (x) { if (x && x.id) a[x.id] = x; });
    Object.keys(K.hunks || {}).forEach(function (id) { var x = K.hunks[id]; if (x) (h[x.archivo] = h[x.archivo] || []).push(id); });
    return (idx = { a: a, h: h });
  }
  function html(aid, o) {
    var max = (o && o.max) || 400, K = codigo(), I = indices(), ids = I.h[aid] || [];
    if (!ids.length) return '<p class="df-vacio">Este archivo no trae diff en los datos.</p>';
    var gastadas = 0, salida = [], corto = false;
    for (var i = 0; i < ids.length && !corto; i++) {
      var h = K.hunks[ids[i]], ls = h.lineas || [];
      salida.push('<div class="df-h">' + esc(h.header) + '</div>');
      for (var j = 0; j < ls.length; j++) {
        if (gastadas >= max) { corto = true; salida.push('<div class="df-h">… ' + (ls.length - j) + ' líneas más en este bloque (tope de ' + max + ' líneas)</div>'); break; }
        var t = ls[j][0], c = t === '+' ? 'add' : t === '-' ? 'del' : 'ctx';
        salida.push('<div class="df-l ' + c + '"><i aria-hidden="true">' + (t === ' ' ? '' : esc(t)) + '</i>' + esc(ls[j][1]) + '</div>');
        gastadas++;
      }
      if (h.recortado && !corto) salida.push('<div class="df-h">… diff recortado en los datos</div>');
    }
    if (corto && ids.length > 1) salida.push('<div class="df-h">… hay más bloques; ábralos en el repo</div>');
    return '<div class="df" role="group" aria-label="Diff del archivo">' + salida.join('') + '</div>';
  }
  function cabecera(aid) {
    var K = codigo(), a = indices().a[aid];
    if (!a) return '';
    var repo = (K.repos && K.repos[a.repo] && K.repos[a.repo].nombre) || '';
    var origen = a.origen === 'wt' ? 'sin commit' : a.origen;
    var marca = a.nuevo ? ' <span class="df-tag">nuevo</span>' : a.borrado ? ' <span class="df-tag">borrado</span>' : '';
    return '<span class="df-ruta">' + esc(a.ruta) + '</span>' + marca +
      ' <span class="df-mas">+' + (a.mas || 0) + '</span> <span class="df-menos">−' + (a.menos || 0) + '</span>' +
      ' <span class="df-meta">' + esc(repo) + (repo && origen ? ' · ' : '') + esc(origen) + '</span>';
  }
  function resumen(aid) {
    var K = codigo(), I = indices(), a = I.a[aid];
    if (!a) return null;
    var ids = I.h[aid] || [];
    return { mas: a.mas || 0, menos: a.menos || 0, hunks: ids.length, recortado: ids.some(function (i) { return K.hunks[i].recortado; }) };
  }
  window.Diff = { usar: function (d) { D = d; idx = null; idxDe = d; }, html: html, cabecera: cabecera, resumen: resumen, escapar: esc };
})();
