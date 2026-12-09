/* Pizarra v2 · motor · lienzo.js
 * Lienzo con pan y zoom sobre UNA sola capa transformada (sin re-render al mover). Script plano: window.Lienzo.
 *
 * API
 *   Lienzo.crear(el, { min:0.1, max:4, fondo:'puntos'|'cuadricula'|null }) -> lz
 *     lz.el, lz.mundo (div con transform; hijos absolutos en coordenadas de mundo), lz.svg (svg en la misma capa)
 *     lz.zoom (k actual, solo lectura), lz.estado() -> {x,y,k}
 *     lz.encajar(bbox?, pad?)            ajuste inmediato; sin bbox usa lz.contenido()
 *     lz.volarA(bbox, ms=650, {pad,maxK}) vuelo suave (sin animación si prefers-reduced-motion); pad = n | {t,r,b,l}
 *     lz.centrarEn(x, y, ms?)             centra un punto del mundo
 *     lz.acercar() / lz.alejar() / lz.cien() / lz.zoomA(k, cx?, cy?)
 *     lz.aMundo(clientX, clientY) -> {x,y}   |   lz.aPantalla(x, y) -> {x,y} (coordenadas de cliente)
 *     lz.alCambiar(fn) -> quitar()        fn({x,y,k}) una vez por cuadro
 *     lz.contenido() -> {x,y,w,h}|null    caja de los hijos de lz.mundo (no cuenta el svg)
 *     lz.trazo(d, clase) -> <path>        agrega una arista con flecha en lz.svg
 *     lz.destruir()
 *   Lienzo.layoutCapas(m, {ancho,alto,sepX,sepY,...}) -> {pos:{id:{x,y,w,h}}, capas:[{id,nombre,x,y,w,h}], bbox}
 *   Lienzo.conector(rectA, rectB) -> d de un path Bézier entre los bordes más cercanos
 *
 * Interacción: arrastre del fondo (o de cualquier cosa salvo [data-nopan], inputs y summary), espacio+arrastre,
 * botón central, rueda centrada en el cursor, Ctrl+rueda / trackpad, pellizco con dos dedos, teclado (+ - 0 1 y flechas con
 * el foco en el lienzo). Un arrastre real no dispara el click de lo que había debajo. */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var RM = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function esEntrada(t) {
    if (!t || !t.tagName) return false;
    var n = t.tagName;
    return n === 'INPUT' || n === 'TEXTAREA' || n === 'SELECT' || t.isContentEditable;
  }

  function crear(el, opts) {
    opts = opts || {};
    var MIN = opts.min || 0.1, MAX = opts.max || 4;
    var fondoTipo = opts.fondo === undefined ? 'puntos' : opts.fondo;
    var TILE = opts.tile || 24;
    var st = { x: 0, y: 0, k: 1 };
    var cbs = [], raf = 0, vuelo = 0, tmoMov = 0, espacio = false, suprimir = 0;
    var ptrs = {}, nptr = 0, pan = null, pinch = null;

    el.classList.add('lz-vista');
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
    if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', 'Lienzo: arrastre para mover, rueda para acercar');
    var fondo = null;
    if (fondoTipo) {
      fondo = document.createElement('div');
      fondo.className = 'lz-fondo ' + fondoTipo;
      fondo.setAttribute('aria-hidden', 'true');
      el.appendChild(fondo);
    }
    var mundo = document.createElement('div');
    mundo.className = 'lz-mundo';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'lz-svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<defs><marker id="lz-flecha" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">' +
      '<path d="M0 1 L9 5 L0 9 z" fill="context-stroke"/></marker></defs>';
    mundo.appendChild(svg);
    el.appendChild(mundo);

    function rect() { return el.getBoundingClientRect(); }

    function pintar() {
      raf = 0;
      mundo.style.transform = 'translate3d(' + st.x + 'px,' + st.y + 'px,0) scale(' + st.k + ')';
      if (fondo) {
        var s = TILE * st.k;
        fondo.style.backgroundSize = s + 'px ' + s + 'px';
        fondo.style.backgroundPosition = (st.x % s) + 'px ' + (st.y % s) + 'px';
        fondo.style.opacity = clamp((s - 5) / 9, 0, 1);
      }
      var e = { x: st.x, y: st.y, k: st.k };
      for (var i = 0; i < cbs.length; i++) { try { cbs[i](e); } catch (err) { if (window.console) console.error(err); } }
    }
    function marcar() {
      if (!raf) raf = requestAnimationFrame(pintar);
      mundo.classList.add('lz-mov'); // will-change solo mientras se mueve (evita texto borroso en reposo)
      clearTimeout(tmoMov);
      tmoMov = setTimeout(function () { mundo.classList.remove('lz-mov'); }, 160);
    }
    function cancelarVuelo() { if (vuelo) { cancelAnimationFrame(vuelo); vuelo = 0; } }

    function zoomEn(k2, cx, cy) {
      k2 = clamp(k2, MIN, MAX);
      var f = k2 / st.k;
      st.x = cx - (cx - st.x) * f;
      st.y = cy - (cy - st.y) * f;
      st.k = k2;
      marcar();
    }
    function centroLocal() { var r = rect(); return { x: r.width / 2, y: r.height / 2 }; }

    // Espacio que tapan las capas fijas sobre el lienzo (barras, franjas, tarjetas de narración, paneles laterales),
    // para que encajar y volarA no dejen contenido debajo. Se detectan solas: elementos visibles fuera del mundo,
    // anchos (≥ 30 %) pegados arriba o abajo, o altos (≥ 40 %) pegados a un lado. data-ocupa="no" los excluye.
    // opts.insets === false: lienzo anidado (dentro de un visor o recuadro); no mira lo que tapa la página.
    function tapados() {
      var r = rect(), o = { t: 0, r: 0, b: 0, l: 0 };
      if (opts.insets === false) return o;
      var cand = document.querySelectorAll('body > *, .ui-barra, [data-ocupa]');
      for (var i = 0; i < cand.length; i++) {
        var e = cand[i];
        if (e === el || e.contains(el) || mundo.contains(e) || e.getAttribute('data-ocupa') === 'no') continue;
        var cs = getComputedStyle(e);
        if ((cs.position !== 'fixed' && cs.position !== 'absolute' && cs.position !== 'sticky') || cs.display === 'none' || cs.visibility === 'hidden' || e.hidden) continue;
        var b = e.getBoundingClientRect();
        if (b.width < 2 || b.height < 2 || b.bottom <= r.top || b.top >= r.bottom || b.right <= r.left || b.left >= r.right) continue;
        var ancho = b.width >= r.width * 0.3, alto = b.height >= r.height * 0.4;
        if (ancho && b.top - r.top < r.height * 0.25) o.t = Math.max(o.t, Math.min(b.bottom - r.top, r.height * 0.4));
        else if (ancho && r.bottom - b.bottom < r.height * 0.25) o.b = Math.max(o.b, Math.min(r.bottom - b.top, r.height * 0.45));
        else if (alto && b.left - r.left < r.width * 0.2) o.l = Math.max(o.l, Math.min(b.right - r.left, r.width * 0.4));
        else if (alto && r.right - b.right < r.width * 0.2) o.r = Math.max(o.r, Math.min(r.right - b.left, r.width * 0.4));
      }
      return o;
    }
    function pads(p) {
      var o = tapados();
      if (p && typeof p === 'object') return { t: Math.max(p.t || 0, o.t + 16), r: Math.max(p.r || 0, o.r + 16), b: Math.max(p.b || 0, o.b + 16), l: Math.max(p.l || 0, o.l + 16) };
      p = p == null ? 48 : p;
      return { t: o.t + p, r: o.r + p, b: o.b + p, l: o.l + p };
    }
    function vistaPara(b, pad, maxK) {
      var r = rect(), P = pads(pad);
      var aw = Math.max(40, r.width - P.l - P.r), ah = Math.max(40, r.height - P.t - P.b);
      var bw = Math.max(b.w, 1), bh = Math.max(b.h, 1);
      var k = clamp(Math.min(aw / bw, ah / bh, maxK || 1.5), MIN, MAX);
      var cx = b.x + b.w / 2, cy = b.y + b.h / 2, ax = P.l + aw / 2, ay = P.t + ah / 2;
      return { k: k, x: ax - cx * k, y: ay - cy * k, ax: ax, ay: ay, cx: cx, cy: cy };
    }
    function ponerVista(v) { st.x = v.x; st.y = v.y; st.k = v.k; marcar(); }
    function animar(v, ms) {
      cancelarVuelo();
      if (RM.matches || !ms || ms <= 0) { ponerVista(v); return; }
      var t0 = performance.now(), k0 = st.k;
      var cx0 = (v.ax - st.x) / st.k, cy0 = (v.ay - st.y) / st.k; // punto de mundo bajo el ancla, al inicio
      function paso(t) {
        var u = Math.min(1, (t - t0) / ms);
        var e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
        var k = k0 * Math.pow(v.k / k0, e);
        var cx = cx0 + (v.cx - cx0) * e, cy = cy0 + (v.cy - cy0) * e;
        st.k = k; st.x = v.ax - cx * k; st.y = v.ay - cy * k;
        marcar();
        vuelo = u < 1 ? requestAnimationFrame(paso) : 0;
      }
      vuelo = requestAnimationFrame(paso);
    }

    function contenido() {
      var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, ch = mundo.children;
      for (var i = 0; i < ch.length; i++) {
        var c = ch[i];
        if (c === svg || c.nodeType !== 1 || !c.offsetWidth) continue;
        var x = c.offsetLeft, y = c.offsetTop;
        if (x < x0) x0 = x; if (y < y0) y0 = y;
        if (x + c.offsetWidth > x1) x1 = x + c.offsetWidth;
        if (y + c.offsetHeight > y1) y1 = y + c.offsetHeight;
      }
      return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }

    // ---------- punteros ----------
    // Solo cuenta lo que está DENTRO del lienzo: un [data-nopan] que envuelve al lienzo entero (p. ej. un visor
    // con un lienzo anidado) no debe bloquearlo.
    function dentroNopan(t, sel) {
      var x = t && t.closest ? t.closest(sel) : null;
      while (x && x !== el && !el.contains(x)) x = x.parentElement && x.parentElement.closest(sel);
      return x && x !== el && el.contains(x) ? x : null;
    }
    function sinPan(t) { return dentroNopan(t, '[data-nopan],input,textarea,select,summary'); }
    function iniciarPinch() {
      var p = []; for (var id in ptrs) p.push(ptrs[id]);
      var a = p[0], b = p[1], r = rect();
      var cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
      pinch = { d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), k0: st.k, wx: (cx - st.x) / st.k, wy: (cy - st.y) / st.k };
    }
    function alBajar(e) {
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
      var libre = espacio || e.button === 1;
      if (!libre && sinPan(e.target)) return;
      cancelarVuelo();
      if (!ptrs[e.pointerId]) nptr++;
      ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (nptr === 1) pan = { id: e.pointerId, x0: e.clientX, y0: e.clientY, ox: st.x, oy: st.y, movido: false };
      else if (nptr === 2) { pan = null; iniciarPinch(); }
      if (libre) e.preventDefault();
    }
    function alMover(e) {
      var p = ptrs[e.pointerId];
      if (!p) return;
      p.x = e.clientX; p.y = e.clientY;
      if (pinch && nptr >= 2) {
        var q = [], id; for (id in ptrs) q.push(ptrs[id]);
        var a = q[0], b = q[1], r = rect();
        var k = clamp(pinch.k0 * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0, MIN, MAX);
        st.k = k;
        st.x = (a.x + b.x) / 2 - r.left - pinch.wx * k;
        st.y = (a.y + b.y) / 2 - r.top - pinch.wy * k;
        suprimir = 1; marcar(); return;
      }
      if (pan && pan.id === e.pointerId) {
        var dx = e.clientX - pan.x0, dy = e.clientY - pan.y0;
        if (!pan.movido) {
          if (Math.hypot(dx, dy) < 4) return;
          pan.movido = true;
          try { el.setPointerCapture(e.pointerId); } catch (x) { /* ya no está activo */ }
          el.classList.add('lz-arrastrando');
        }
        st.x = pan.ox + dx; st.y = pan.oy + dy; marcar();
      }
    }
    function alSoltar(e) {
      if (!ptrs[e.pointerId]) return;
      delete ptrs[e.pointerId]; nptr--;
      if (pan && pan.id === e.pointerId) {
        if (pan.movido) { suprimir = 1; setTimeout(function () { suprimir = 0; }, 60); }
        pan = null;
      }
      if (pinch && nptr < 2) {
        pinch = null;
        for (var id in ptrs) { // el dedo que queda sigue moviendo sin saltos
          pan = { id: +id, x0: ptrs[id].x, y0: ptrs[id].y, ox: st.x, oy: st.y, movido: true };
        }
        setTimeout(function () { suprimir = 0; }, 60);
      }
      if (!nptr) el.classList.remove('lz-arrastrando');
    }
    function alClick(e) { if (suprimir) { e.stopPropagation(); e.preventDefault(); } }
    function alRueda(e) {
      if (dentroNopan(e.target, '[data-nopan]')) return; // paneles y menús desplazan lo suyo
      e.preventDefault();
      cancelarVuelo();
      var r = rect(), dy = e.deltaY, dx = e.deltaX;
      if (e.deltaMode === 1) { dy *= 16; dx *= 16; } else if (e.deltaMode === 2) { dy *= 400; dx *= 400; }
      if (!e.ctrlKey && !e.metaKey && Math.abs(dx) > Math.abs(dy)) { st.x -= dx; marcar(); return; }
      // opts.rueda === 'desplazar': la rueda mueve (Mayús = horizontal) y Ctrl/⌘ + rueda hace zoom.
      if (opts.rueda === 'desplazar' && !e.ctrlKey && !e.metaKey) {
        if (e.shiftKey) st.x -= dy; else { st.x -= dx; st.y -= dy; }
        marcar(); return;
      }
      zoomEn(st.k * Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.0016)), e.clientX - r.left, e.clientY - r.top);
    }
    function alTecla(e) {
      // El espacio activa botones, tarjetas y <summary>: solo hace pan si el foco no está en algo activable.
      var activable = e.target !== el && e.target.closest && e.target.closest('button, a[href], summary, [role=button], [tabindex]');
      if (e.key === ' ' && !e.repeat && !esEntrada(e.target) && !activable) {
        espacio = true; el.classList.add('lz-espacio'); e.preventDefault();
      }
    }
    function alTeclaArriba(e) {
      if (e.key === ' ' && espacio) { espacio = false; el.classList.remove('lz-espacio'); e.preventDefault(); }
    }
    function alTeclaLienzo(e) {
      if (e.target !== el || e.ctrlKey || e.metaKey || e.altKey) return;
      var k = e.key, paso = 80, ok = true;
      if (k === '+' || k === '=') api.acercar();
      else if (k === '-' || k === '_') api.alejar();
      else if (k === '0') api.encajar();
      else if (k === '1') api.cien();
      else if (k === 'ArrowLeft') { st.x += paso; marcar(); }
      else if (k === 'ArrowRight') { st.x -= paso; marcar(); }
      else if (k === 'ArrowUp') { st.y += paso; marcar(); }
      else if (k === 'ArrowDown') { st.y -= paso; marcar(); }
      else ok = false;
      if (ok) e.preventDefault();
    }
    var ro = null;
    if (window.ResizeObserver) { ro = new ResizeObserver(function () { marcar(); }); ro.observe(el); }

    el.addEventListener('pointerdown', alBajar);
    window.addEventListener('pointermove', alMover);
    window.addEventListener('pointerup', alSoltar);
    window.addEventListener('pointercancel', alSoltar);
    el.addEventListener('click', alClick, true);
    el.addEventListener('wheel', alRueda, { passive: false });
    el.addEventListener('keydown', alTeclaLienzo);
    window.addEventListener('keydown', alTecla);
    window.addEventListener('keyup', alTeclaArriba);
    window.addEventListener('blur', function () { espacio = false; el.classList.remove('lz-espacio'); });

    var api = {
      el: el, mundo: mundo, svg: svg, min: MIN, max: MAX,
      estado: function () { return { x: st.x, y: st.y, k: st.k }; },
      contenido: contenido,
      encajar: function (bbox, pad) {
        bbox = bbox || contenido();
        if (!bbox) return api;
        cancelarVuelo(); ponerVista(vistaPara(bbox, pad, 1.2)); return api;
      },
      volarA: function (bbox, ms, o) {
        bbox = bbox || contenido();
        if (!bbox) return api;
        o = o || {};
        animar(vistaPara(bbox, o.pad, o.maxK || 1.5), ms == null ? 650 : ms); return api;
      },
      centrarEn: function (x, y, ms) {
        var c = centroLocal();
        animar({ k: st.k, x: c.x - x * st.k, y: c.y - y * st.k, ax: c.x, ay: c.y, cx: x, cy: y }, ms == null ? 450 : ms); return api;
      },
      zoomA: function (k, cx, cy) {
        cancelarVuelo();
        var c = centroLocal(); zoomEn(k, cx == null ? c.x : cx, cy == null ? c.y : cy); return api;
      },
      acercar: function () { return api.zoomA(st.k * 1.25); },
      alejar: function () { return api.zoomA(st.k / 1.25); },
      cien: function () { return api.zoomA(1); },
      aMundo: function (cx, cy) { var r = rect(); return { x: (cx - r.left - st.x) / st.k, y: (cy - r.top - st.y) / st.k }; },
      aPantalla: function (x, y) { var r = rect(); return { x: x * st.k + st.x + r.left, y: y * st.k + st.y + r.top }; },
      alCambiar: function (fn) {
        cbs.push(fn);
        return function () { var i = cbs.indexOf(fn); if (i >= 0) cbs.splice(i, 1); };
      },
      trazo: function (d, clase) {
        var p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        p.setAttribute('class', 'lz-arista' + (clase ? ' ' + clase : ''));
        p.setAttribute('marker-end', 'url(#lz-flecha)');
        svg.appendChild(p); return p;
      },
      destruir: function () {
        cancelarVuelo();
        el.removeEventListener('pointerdown', alBajar);
        window.removeEventListener('pointermove', alMover);
        window.removeEventListener('pointerup', alSoltar);
        window.removeEventListener('pointercancel', alSoltar);
        el.removeEventListener('click', alClick, true);
        el.removeEventListener('wheel', alRueda);
        el.removeEventListener('keydown', alTeclaLienzo);
        window.removeEventListener('keydown', alTecla);
        window.removeEventListener('keyup', alTeclaArriba);
        if (ro) ro.disconnect();
        cbs.length = 0;
      }
    };
    Object.defineProperty(api, 'zoom', { get: function () { return st.k; } });
    marcar();
    return api;
  }

  /* Camino entre dos cajas {x,y,w,h}: sale por el lado que mira al otro y llega por el opuesto. */
  function conector(a, b) {
    var ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2, x1, y1, x2, y2, h = true;
    if (a.x + a.w + 6 <= b.x) { x1 = a.x + a.w; x2 = b.x; y1 = ay; y2 = by; }
    else if (b.x + b.w + 6 <= a.x) { x1 = a.x; x2 = b.x + b.w; y1 = ay; y2 = by; }
    else { h = false; x1 = ax; x2 = bx; if (ay < by) { y1 = a.y + a.h; y2 = b.y; } else { y1 = a.y; y2 = b.y + b.h; } }
    var f = h ? Math.max(30, Math.abs(x2 - x1) * 0.5) : Math.max(30, Math.abs(y2 - y1) * 0.5);
    if (h) return 'M' + x1 + ' ' + y1 + ' C' + (x1 + (x2 > x1 ? f : -f)) + ' ' + y1 + ' ' + (x2 - (x2 > x1 ? f : -f)) + ' ' + y2 + ' ' + x2 + ' ' + y2;
    return 'M' + x1 + ' ' + y1 + ' C' + x1 + ' ' + (y1 + (y2 > y1 ? f : -f)) + ' ' + x2 + ' ' + (y2 - (y2 > y1 ? f : -f)) + ' ' + x2 + ' ' + y2;
  }

  /* Disposición simple por capas: una columna por capa (orden de ARQ.capas), raíces apiladas; los hijos van dentro de su
   * padre (una columna, dos si son más de 6). Devuelve posiciones absolutas de mundo para TODOS los componentes. */
  function layoutCapas(m, o) {
    o = o || {};
    var W = o.ancho || 190, H = o.alto || 64, SX = o.sepX || 90, SY = o.sepY || 18;
    var HEAD = o.cabecera || 34, PAD = o.relleno || 10, GAP = o.hueco || 10, TOP = o.arriba || 44, LANE = o.carril || 14;
    var pos = {}, med = {};
    function medir(id) {
      if (med[id]) return med[id];
      var hs = m.hijos(id) || [];
      if (!hs.length) return (med[id] = { w: W, h: H });
      var cols = hs.length > 6 ? 2 : 1, filas = Math.ceil(hs.length / cols), cw = [], rh = [], i;
      for (i = 0; i < hs.length; i++) {
        var s = medir(hs[i].id), c = i % cols, r = Math.floor(i / cols);
        cw[c] = Math.max(cw[c] || 0, s.w); rh[r] = Math.max(rh[r] || 0, s.h);
      }
      var w = PAD * 2 + (cols - 1) * GAP, h = HEAD + PAD * 2 + (filas - 1) * GAP;
      cw.forEach(function (v) { w += v; }); rh.forEach(function (v) { h += v; });
      return (med[id] = { w: w, h: h, cols: cols, cw: cw, rh: rh });
    }
    function poner(id, x, y) {
      var s = medir(id), hs = m.hijos(id) || [];
      pos[id] = { x: x, y: y, w: s.w, h: s.h };
      var cy = y + HEAD;
      for (var r = 0; r * s.cols < hs.length; r++) {
        var cx = x + PAD;
        for (var c = 0; c < s.cols && r * s.cols + c < hs.length; c++) {
          poner(hs[r * s.cols + c].id, cx, cy);
          cx += s.cw[c] + GAP;
        }
        cy += s.rh[r] + GAP;
      }
    }
    var capas = (m.capas || []).slice(), conocidas = {};
    capas.forEach(function (c) { conocidas[c.id] = 1; });
    var raices = m.raices || [], sueltas = raices.filter(function (c) { return !conocidas[c.capa]; });
    if (sueltas.length) capas.push({ id: '_otros', nombre: 'Otros', que: '' });
    var x = LANE, out = [], maxY = 0;
    capas.forEach(function (cp) {
      var rs = raices.filter(function (c) { return cp.id === '_otros' ? !conocidas[c.capa] : c.capa === cp.id; });
      if (!rs.length) return;
      var colW = 0, y = TOP + LANE + 14;
      rs.forEach(function (c) { colW = Math.max(colW, medir(c.id).w); });
      rs.forEach(function (c) { poner(c.id, x + LANE, y); y += medir(c.id).h + SY; });
      maxY = Math.max(maxY, y);
      out.push({ id: cp.id, nombre: cp.nombre, que: cp.que || '', x: x, y: TOP - 8, w: colW + LANE * 2, h: 0 });
      x += colW + LANE * 2 + SX;
    });
    out.forEach(function (c) { c.h = maxY - c.y; });
    return { pos: pos, capas: out, bbox: { x: 0, y: 0, w: Math.max(1, x - SX + LANE), h: maxY + LANE } };
  }

  window.Lienzo = { crear: crear, layoutCapas: layoutCapas, conector: conector };
})();
