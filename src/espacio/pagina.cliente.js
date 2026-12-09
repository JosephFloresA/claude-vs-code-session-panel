(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return [].slice.call((r || document).querySelectorAll(s)); };
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var comportamiento = reduce ? 'auto' : 'smooth';

  /* ---- barra de anclas con scrollspy ---- */
  var anc = $('#anclas');
  if (anc) {
    var fijar = function () { document.documentElement.style.setProperty('--anc', anc.offsetHeight + 'px'); };
    fijar();
    window.addEventListener('resize', fijar);
    var enlaces = $$('a', anc);
    var secciones = enlaces.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
    var espiar = function () {
      var lim = anc.offsetHeight + 40, cur = -1;
      secciones.forEach(function (s, i) { if (s && s.getBoundingClientRect().top <= lim) cur = i; });
      enlaces.forEach(function (a, i) { a.classList.toggle('on', i === cur); });
      var on = enlaces[cur];
      if (on && anc.scrollWidth > anc.clientWidth) {
        var inn = $('.in', anc);
        if (inn) inn.scrollLeft = Math.max(0, on.offsetLeft - 24);
      }
    };
    window.addEventListener('scroll', espiar, { passive: true });
    espiar();
  }

  /* ---- Ahora: abrir y cerrar ---- */
  var ahora = $('#ahora'), mas = $('#mas');
  if (ahora && mas) {
    mas.addEventListener('click', function () {
      var a = ahora.classList.toggle('abierto');
      mas.setAttribute('aria-expanded', String(a));
      mas.textContent = a ? 'ocultar ▴' : 'ver estado ▾';
    });
  }

  /* ---- planos: plano vivo y plano de cambios ---- */
  $$('[data-plano]').forEach(function (root) {
    var svg = $('svg[data-lienzo]', root), panel = $('[data-panel]', root);
    if (!svg || !panel) return;
    var els = {}, dets = {};
    $$('[data-pc]', svg).forEach(function (e) { els[e.getAttribute('data-pc')] = e; });
    $$('[data-det]', root).forEach(function (d) { dets[d.getAttribute('data-det')] = d; });
    var chips = $$('.pl-chips button[data-pc], .pc-chips button[data-pc]', root);
    var selFlujo = $('[data-flujo-sel]', root);
    var filtro = 'todo', vista = 'dif', fase = null, actual = null;

    function mostrar(id) {
      var d = dets[id];
      if (!d) return;
      var c = d.cloneNode(true);
      c.removeAttribute('hidden');
      c.removeAttribute('data-det');
      panel.replaceChildren(c);
    }
    function inicio() {
      actual = null;
      Object.keys(els).forEach(function (k) { els[k].classList.remove('sel'); els[k].classList.remove('rel'); });
      chips.forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
      if (selFlujo) selFlujo.value = '';
      mostrar('_inicio');
    }
    function elegir(id, mover) {
      if (!dets[id] || !els[id]) return;
      inicio();
      actual = id;
      els[id].classList.add('sel');
      var rel = (els[id].getAttribute('data-rel') || '').split(' ');
      rel.forEach(function (r) { if (r && els[r]) els[r].classList.add('rel'); });
      chips.forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-pc') === id)); });
      if (selFlujo && id.indexOf('f~') === 0) selFlujo.value = id;
      mostrar(id);
      if (mover) panel.scrollIntoView({ block: 'nearest', behavior: comportamiento });
    }

    /* visibilidad (plano de cambios) */
    function oculto(el) {
      var est = el.getAttribute('data-est');
      if (!est) return false;
      if (vista === 'antes') return est === 'agregado' || est === 'pendiente' || est === 'descartado';
      if (vista === 'despues') return est === 'quitado' || est === 'descartado';
      return false;
    }
    function atenuado(el) {
      if (fase) {
        var fs = (el.getAttribute('data-f') || '').split(',');
        return fs.indexOf(fase) < 0;
      }
      if (filtro === 'todo') return false;
      if (filtro === 'cambia') return el.getAttribute('data-est') === 'sin_cambio';
      if (filtro.indexOf('f:') === 0) return el.getAttribute('data-fk') !== filtro.slice(2);
      return false;
    }
    function aplicar() {
      var ocu = {};
      Object.keys(els).forEach(function (k) { ocu[k] = oculto(els[k]); });
      Object.keys(els).forEach(function (k) {
        var e = els[k], a = e.getAttribute('data-a'), b = e.getAttribute('data-b');
        if (a || b) ocu[k] = ocu[k] || !!ocu[a] || !!ocu[b];
      });
      Object.keys(els).forEach(function (k) {
        var e = els[k], a = e.getAttribute('data-a'), b = e.getAttribute('data-b');
        var off;
        if (a || b) {
          /* una flecha se atenua con el filtro de fase solo si ninguno de sus extremos es de esa fase */
          off = (filtro === 'cambia') ? e.getAttribute('data-est') === 'sin_cambio' : (filtro.indexOf('f:') === 0 ? (els[a] && atenuado(els[a])) && (els[b] && atenuado(els[b])) : false);
        } else off = atenuado(e);
        e.classList.toggle('pc-hide', !!ocu[k]);
        e.classList.toggle('pc-off', !ocu[k] && !!off);
        e.classList.toggle('off', !ocu[k] && !!off && !a && !b);
      });
      chips.forEach(function (b) { b.hidden = !!ocu[b.getAttribute('data-pc')]; });
      $$('g.gr', svg).forEach(function (g) {
        var k = g.getAttribute('data-g');
        var vis = Object.keys(els).some(function (id) { return els[id].getAttribute('data-g') === k && !ocu[id]; });
        var tiene = Object.keys(els).some(function (id) { return els[id].getAttribute('data-g') === k; });
        g.classList.toggle('pc-hide', tiene && !vis);
      });
      if (selFlujo) [].forEach.call(selFlujo.options, function (o) {
        if (!o.value) return;
        var a = o.getAttribute('data-a'), b = o.getAttribute('data-b');
        o.hidden = !!(ocu[a] || ocu[b]) || (vista === 'antes' && (o.getAttribute('data-est') === 'agregado' || o.getAttribute('data-est') === 'pendiente')) || (vista === 'despues' && o.getAttribute('data-est') === 'quitado');
      });
      svg.setAttribute('data-vista', vista);
      $$('[data-nota]', root).forEach(function (p) { p.hidden = p.getAttribute('data-nota') !== vista; });
      $$('[data-filtro]', root).forEach(function (b) { b.setAttribute('aria-pressed', String(!fase && b.getAttribute('data-filtro') === filtro)); });
      $$('[data-vista]', root).forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-vista') === vista)); });
      $$('button.fase[data-f]', root).forEach(function (b) { var on = b.getAttribute('data-f') === fase; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    }

    svg.addEventListener('click', function (ev) {
      var t = ev.target.closest ? ev.target.closest('[data-pc]') : null;
      if (t) elegir(t.getAttribute('data-pc'), true);
    });
    svg.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      var t = ev.target.closest ? ev.target.closest('[data-pc]') : null;
      if (t) { ev.preventDefault(); elegir(t.getAttribute('data-pc'), true); }
    });
    chips.forEach(function (b) { b.addEventListener('click', function () { elegir(b.getAttribute('data-pc'), true); }); });
    if (selFlujo) selFlujo.addEventListener('change', function () { if (selFlujo.value) elegir(selFlujo.value, true); });
    panel.addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-go]') : null;
      if (b) elegir(b.getAttribute('data-go'), false);
      var l = ev.target.closest ? ev.target.closest('[data-abrir]') : null;
      if (l) { var d = $(l.getAttribute('href')); if (d) { var dd = d.querySelector('details'); if (dd) dd.open = true; } }
    });
    $$('[data-filtro]', root).forEach(function (b) {
      b.addEventListener('click', function () { filtro = b.getAttribute('data-filtro'); fase = null; aplicar(); });
    });
    $$('[data-vista]', root).forEach(function (b) {
      b.addEventListener('click', function () { vista = b.getAttribute('data-vista'); aplicar(); });
    });
    $$('button.fase[data-f]', root).forEach(function (b) {
      b.addEventListener('click', function () { fase = fase === b.getAttribute('data-f') ? null : b.getAttribute('data-f'); filtro = 'todo'; aplicar(); });
    });
    var todo = $('[data-ver-todo]', root);
    if (todo) todo.addEventListener('click', function () { fase = null; filtro = 'todo'; aplicar(); inicio(); });
    aplicar();
    inicio();
  });

  /* ---- riesgos: resaltar el par punto/fila ---- */
  function marcar(id, on) {
    $$('.p10 [data-r="' + id + '"]').forEach(function (e) {
      if (e.classList.contains('punto') || e.tagName === 'LI') e.classList.toggle('on', on);
    });
  }
  $$('.p10 .punto, .p10 #lista-r li').forEach(function (e) {
    e.addEventListener('mouseenter', function () { marcar(e.getAttribute('data-r'), true); });
    e.addEventListener('mouseleave', function () { marcar(e.getAttribute('data-r'), false); });
    e.addEventListener('focus', function () { marcar(e.getAttribute('data-r'), true); });
    e.addEventListener('blur', function () { marcar(e.getAttribute('data-r'), false); });
  });

  /* ---- preguntas: abrir todos y scrollspy del indice ---- */
  var links = $$('.p07 .idx a');
  if (links.length) {
    var secs = links.map(function (a) { return document.querySelector(a.getAttribute('href')); });
    var btn = $('#todo');
    if (btn) btn.addEventListener('click', function () {
      var abrir = btn.getAttribute('data-open') !== '1';
      $$('.p07 details').forEach(function (d) { d.open = abrir; });
      btn.setAttribute('data-open', abrir ? '1' : '0');
      btn.textContent = abrir ? 'Cerrar todos los detalles' : 'Abrir todos los detalles';
    });
    var spy = function () {
      var cur = 0, lim = (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--anc'), 10) || 48) + 40;
      secs.forEach(function (s, i) { if (s && s.getBoundingClientRect().top <= lim) cur = i; });
      links.forEach(function (a, i) { a.classList.toggle('on', i === cur); });
    };
    window.addEventListener('scroll', spy, { passive: true });
    spy();
    links.forEach(function (a) { a.addEventListener('click', function () { var d = $(a.getAttribute('href') + ' details'); if (d) d.open = true; }); });
  }
  window.addEventListener('hashchange', function () {
    var s = location.hash && document.getElementById(location.hash.slice(1));
    var d = s && s.querySelector && s.querySelector('details');
    if (d) d.open = true;
  });

  /* ---- codigo: abrir o plegar todos los diffs ---- */
  var ab = $('#cod-abrir'), ce = $('#cod-cerrar');
  if (ab) ab.addEventListener('click', function () { $$('#codigo details.dd').forEach(function (d) { d.open = true; }); });
  if (ce) ce.addEventListener('click', function () { $$('#codigo details.dd').forEach(function (d) { d.open = false; }); });
})();
