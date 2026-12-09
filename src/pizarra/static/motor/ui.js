/* Pizarra v2 · motor · ui.js
 * Piezas de interfaz comunes. Script plano: window.UI. Estilos en ui.css (clases ui-*, fi-*, nodo).
 *
 * UI.barra(el, botones) -> {el, pulsado(id,bool), texto(id,txt), valor(id,v)}
 *     botones: [{id, texto, titulo, icono?, accion(ev), tipo:'boton'|'toggle'|'select'|'titulo', principal?, pulsado?,
 *               opciones:[{valor,texto}], valor, alCambiar(v)}, {sep:true}]. Bajo 520 px solo quedan visibles los
 *     `principal` y el resto pasa a un menú «⋯» (no se corta). Los `titulo` se ocultan bajo 520 px.
 * UI.panel() -> {abrir(titulo, html, {sub}) | abrir({titulo,html,sub}), cerrar(), abierto(), alCerrar(fn), cuerpo, el}
 *     lateral (420 px); hoja inferior bajo 720 px. Esc cierra y devuelve el foco. Mientras está abierto, <html> lleva
 *     la clase ui-panel-abierto (el minimapa se corre o se oculta, la leyenda se esconde en móvil).
 * UI.leyenda(items?) -> {el}        plegada por defecto, abajo a la izquierda. items: [{texto, clase|muestra}]; sin items
 *     usa los estados del plan (existe, cambiado, agregado, quitado, pendiente).
 * UI.tema(que?) -> 'dark'|'light'   sin argumento alterna; con 'dark'|'light' fija; se recuerda en localStorage.
 * UI.ayuda(html, {titulo}) -> {el}  botón «?» arriba a la derecha con la tarjeta «Por qué esta alternativa».
 * UI.aviso(txt, ms=2600)            toast arriba al centro (no choca con leyenda ni minimapa).
 * UI.minimapa(lz, dibujar?, {ancho,alto,bbox}) -> {el, actualizar(), mostrar(bool)}
 *     dibujar(ctx, {bbox, color}) pinta en coordenadas de mundo; por omisión dibuja los hijos de lz.mundo.
 * UI.fichaComponente(m, id) -> HTML estándar del panel (qué es, evidencia, relaciones, cambios, piezas, archivos con diff).
 * UI.activar(raiz)                   cablea botones [data-ir] y <details data-aid> (diff perezoso) dentro de raiz
 * UI.alIr(fn) / UI.emitir('ir',{id}) los botones de relación emiten 'ir' (y el evento DOM 'arq-ir' con burbuja)
 * UI.tarjetaNodo(m, id, {x,y,w,h,contenedor}) -> <button class="nodo ...">   tarjeta estándar con estado no solo por color
 * UI.claseEstado(m, id) / UI.insignia(m, id)  clases y símbolo del estado del plan
 * UI.esc(txt)  UI.chip(txt, clase) */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function chip(txt, cls) { return '<span class="ui-chip ' + (cls || '') + '">' + esc(txt) + '</span>'; }
  var raizDoc = document.documentElement;

  // ---------- eventos ----------
  var oyentes = {};
  function alIr(fn) { (oyentes.ir = oyentes.ir || []).push(fn); }
  function emitir(tipo, det) { (oyentes[tipo] || []).forEach(function (f) { try { f(det); } catch (e) { if (window.console) console.error(e); } }); }

  // ---------- tema ----------
  function temaActual() {
    var t = raizDoc.getAttribute('data-theme');
    if (t) return t;
    return window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  function tema(que) {
    if (que === 'dark' || que === 'light') raizDoc.setAttribute('data-theme', que);
    else if (que === undefined) raizDoc.setAttribute('data-theme', temaActual() === 'dark' ? 'light' : 'dark');
    var t = temaActual();
    try { if (que !== null) localStorage.setItem('arq-tema', t); } catch (e) { /* sin almacenamiento */ }
    return t;
  }
  try { var guardado = localStorage.getItem('arq-tema'); if (guardado === 'dark' || guardado === 'light') raizDoc.setAttribute('data-theme', guardado); } catch (e) { /* nada */ }

  // ---------- aviso ----------
  var avisoEl = null, avisoT = 0;
  function aviso(txt, ms) {
    if (!avisoEl) { avisoEl = el('div', 'ui-aviso'); avisoEl.setAttribute('role', 'status'); avisoEl.setAttribute('aria-live', 'polite'); document.body.appendChild(avisoEl); }
    avisoEl.textContent = txt;
    avisoEl.classList.add('visible');
    clearTimeout(avisoT);
    avisoT = setTimeout(function () { avisoEl.classList.remove('visible'); }, ms || 2600);
  }

  // ---------- barra ----------
  function barra(cont, botones) {
    var root = el('div', 'ui-barra'), fijos = el('div', 'ui-grupo ui-fijos'), lista = el('div', 'ui-grupo ui-lista');
    var mas = el('button', 'ui-b ui-mas', '<span aria-hidden="true">⋯</span>');
    mas.type = 'button'; mas.title = 'Más acciones'; mas.setAttribute('aria-label', 'Más acciones'); mas.setAttribute('aria-expanded', 'false');
    root.setAttribute('data-nopan', ''); root.setAttribute('role', 'toolbar'); root.setAttribute('aria-label', 'Herramientas');
    var porId = {};
    (botones || []).forEach(function (b) {
      var dest = b.principal || b.tipo === 'titulo' ? fijos : lista, nodo;
      if (b.sep) { dest.appendChild(el('span', 'ui-sep')); return; }
      if (b.tipo === 'titulo') { nodo = el('span', 'ui-titulo', esc(b.texto)); fijos.appendChild(nodo); return; }
      if (b.tipo === 'select') {
        var lab = el('label', 'ui-sel'); lab.title = b.titulo || '';
        lab.innerHTML = '<span>' + esc(b.texto || '') + '</span>';
        var s = el('select'); s.setAttribute('aria-label', b.titulo || b.texto || '');
        (b.opciones || []).forEach(function (o) { var op = el('option'); op.value = o.valor; op.textContent = o.texto; s.appendChild(op); });
        if (b.valor != null) s.value = b.valor;
        s.addEventListener('change', function () { if (b.alCambiar) b.alCambiar(s.value); });
        lab.appendChild(s); dest.appendChild(lab); if (b.id) porId[b.id] = { nodo: s, b: b }; return;
      }
      nodo = el('button', 'ui-b' + (b.icono ? ' ui-ico' : ''));
      nodo.type = 'button';
      nodo.innerHTML = b.icono ? '<span aria-hidden="true">' + esc(b.icono) + '</span>' + (b.texto ? '<span class="ui-bt">' + esc(b.texto) + '</span>' : '') : esc(b.texto);
      nodo.title = b.titulo || b.texto || '';
      nodo.setAttribute('aria-label', b.titulo || b.texto || '');
      if (b.tipo === 'toggle') nodo.setAttribute('aria-pressed', b.pulsado ? 'true' : 'false');
      nodo.addEventListener('click', function (ev) {
        if (b.tipo === 'toggle') nodo.setAttribute('aria-pressed', nodo.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
        if (b.accion) b.accion(ev, nodo.getAttribute('aria-pressed') === 'true');
        if (window.matchMedia && matchMedia('(max-width: 519px)').matches && !b.mantener) cerrarMenu();
      });
      dest.appendChild(nodo); if (b.id) porId[b.id] = { nodo: nodo, b: b };
    });
    root.appendChild(fijos); root.appendChild(mas); root.appendChild(lista);
    function cerrarMenu() { root.classList.remove('abierta'); mas.setAttribute('aria-expanded', 'false'); }
    mas.addEventListener('click', function (e) { e.stopPropagation(); var a = root.classList.toggle('abierta'); mas.setAttribute('aria-expanded', a ? 'true' : 'false'); });
    document.addEventListener('click', function (e) { if (!root.contains(e.target)) cerrarMenu(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && root.classList.contains('abierta')) { cerrarMenu(); mas.focus(); } });
    (cont || document.body).appendChild(root);
    return {
      el: root,
      pulsado: function (id, v) { if (porId[id]) porId[id].nodo.setAttribute('aria-pressed', v ? 'true' : 'false'); },
      texto: function (id, t) { if (porId[id]) porId[id].nodo.textContent = t; },
      valor: function (id, v) { if (porId[id]) porId[id].nodo.value = v; }
    };
  }

  // ---------- panel ----------
  function panel() {
    var root = el('aside', 'ui-panel');
    root.setAttribute('data-nopan', ''); root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Detalle'); root.setAttribute('aria-hidden', 'true');
    root.innerHTML = '<div class="ui-panel-asa" aria-hidden="true"></div><header class="ui-panel-cab"><div class="ui-panel-tit"><h2 tabindex="-1"></h2><p class="ui-panel-sub"></p></div>' +
      '<button type="button" class="ui-b ui-ico ui-panel-x" aria-label="Cerrar panel (Esc)" title="Cerrar (Esc)"><span aria-hidden="true">×</span></button></header><div class="ui-panel-cuerpo"></div>';
    document.body.appendChild(root);
    var h2 = root.querySelector('h2'), sub = root.querySelector('.ui-panel-sub'), cuerpo = root.querySelector('.ui-panel-cuerpo'), previo = null, cbs = [];
    function abierto() { return root.classList.contains('abierto'); }
    function abrir(a, b, o) {
      if (a && typeof a === 'object') { o = a; a = o.titulo; b = o.html; }
      o = o || {};
      if (!abierto()) previo = document.activeElement;
      h2.textContent = a || ''; sub.textContent = o.sub || ''; sub.hidden = !o.sub;
      cuerpo.innerHTML = b || ''; cuerpo.scrollTop = 0;
      root.classList.add('abierto'); root.setAttribute('aria-hidden', 'false'); raizDoc.classList.add('ui-panel-abierto');
      h2.focus({ preventScroll: true });
    }
    function cerrar() {
      if (!abierto()) return;
      root.classList.remove('abierto'); root.setAttribute('aria-hidden', 'true'); raizDoc.classList.remove('ui-panel-abierto');
      if (previo && previo.focus && document.contains(previo)) previo.focus({ preventScroll: true });
      previo = null;
      cbs.forEach(function (f) { f(); });
    }
    root.querySelector('.ui-panel-x').addEventListener('click', cerrar);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && abierto() && !e.defaultPrevented) cerrar(); });
    activar(root);
    return { el: root, cuerpo: cuerpo, abrir: abrir, cerrar: cerrar, abierto: abierto, alCerrar: function (f) { cbs.push(f); } };
  }

  // ---------- activar: relaciones y diff perezoso ----------
  function activar(raiz) {
    if (!raiz || raiz.__arqActivo) return;
    raiz.__arqActivo = true;
    raiz.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-ir]');
      if (!b || !raiz.contains(b)) return;
      b.dispatchEvent(new CustomEvent('arq-ir', { bubbles: true, detail: { id: b.getAttribute('data-ir') } }));
      emitir('ir', { id: b.getAttribute('data-ir') });
    });
    raiz.addEventListener('toggle', function (e) {
      var d = e.target;
      if (!d || !d.open || !d.getAttribute || !d.getAttribute('data-aid') || d.getAttribute('data-listo')) return;
      var host = d.querySelector('.df-host');
      if (host && window.Diff) { host.innerHTML = Diff.html(d.getAttribute('data-aid'), { max: 400 }); d.setAttribute('data-listo', '1'); }
    }, true);
  }

  // ---------- leyenda ----------
  var ESTADOS_LEYENDA = [
    { texto: 'Existe, sin cambios', clase: 'sw-existe' },
    { texto: 'Cambiado por el plan (borde doble)', clase: 'sw-cambiado' },
    { texto: 'Agregado por el plan (+)', clase: 'sw-agregado' },
    { texto: 'Quitado por el plan (tachado)', clase: 'sw-quitado' },
    { texto: 'Pendiente en el plan (punteado)', clase: 'sw-pendiente' }
  ];
  function leyenda(items) {
    items = items || ESTADOS_LEYENDA;
    var root = el('div', 'ui-leyenda'), id = 'ui-ley-' + Math.random().toString(36).slice(2, 7);
    root.setAttribute('data-nopan', '');
    root.innerHTML = '<button type="button" class="ui-b ui-ley-b" aria-expanded="false" aria-controls="' + id + '"><span class="ui-ley-i" aria-hidden="true">▴</span> Leyenda</button>' +
      '<ul id="' + id + '" class="ui-ley-lista" hidden>' + items.map(function (it) {
        return '<li><span class="ui-sw ' + esc(it.clase || '') + '" aria-hidden="true">' + (it.muestra || '') + '</span><span>' + esc(it.texto) + '</span></li>';
      }).join('') + '</ul>';
    var b = root.querySelector('button'), ul = root.querySelector('ul');
    b.addEventListener('click', function () {
      var a = ul.hidden; ul.hidden = !a; b.setAttribute('aria-expanded', a ? 'true' : 'false'); root.classList.toggle('abierta', a);
    });
    document.body.appendChild(root);
    return { el: root };
  }

  // ---------- ayuda ----------
  function ayuda(html, o) {
    o = o || {};
    var root = el('div', 'ui-ayuda'), id = 'ui-ayu-' + Math.random().toString(36).slice(2, 7);
    root.setAttribute('data-nopan', '');
    root.innerHTML = '<button type="button" class="ui-b ui-ico ui-ayuda-b" aria-expanded="false" aria-controls="' + id + '" aria-label="Por qué esta alternativa" title="Por qué esta alternativa"><span aria-hidden="true">?</span></button>' +
      '<div id="' + id + '" class="ui-ayuda-t" role="region" aria-label="Por qué esta alternativa" hidden><h2>' + esc(o.titulo || 'Por qué esta alternativa') + '</h2><div>' + html + '</div></div>';
    var b = root.querySelector('button'), t = root.querySelector('.ui-ayuda-t');
    function ver(v) { t.hidden = !v; b.setAttribute('aria-expanded', v ? 'true' : 'false'); }
    b.addEventListener('click', function () { ver(t.hidden); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !t.hidden) { ver(false); b.focus(); e.preventDefault(); } });
    document.body.appendChild(root);
    return { el: root };
  }

  // ---------- minimapa ----------
  function minimapa(lz, dibujar, o) {
    o = o || {};
    var W = o.ancho || 168, H = o.alto || 108, dpr = Math.min(2, window.devicePixelRatio || 1);
    var root = el('div', 'ui-mini'), cv = el('canvas');
    root.setAttribute('data-nopan', ''); root.setAttribute('aria-hidden', 'true');
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    root.appendChild(cv); document.body.appendChild(root);
    var ctx = cv.getContext('2d'), bb = null, esc_ = 1, ox = 0, oy = 0, col = {}, pend = 0;
    function colores() {
      var cs = getComputedStyle(raizDoc);
      ['--text', '--text-dim', '--accent', '--border-bright', '--surface'].forEach(function (k) { col[k] = cs.getPropertyValue(k).trim(); });
    }
    function actualizar() {
      colores();
      bb = o.bbox || lz.contenido() || { x: 0, y: 0, w: 1, h: 1 };
      var m = 6; esc_ = Math.min((W - 2 * m) / bb.w, (H - 2 * m) / bb.h);
      ox = (W - bb.w * esc_) / 2 - bb.x * esc_; oy = (H - bb.h * esc_) / 2 - bb.y * esc_;
      pintar();
    }
    function pintar() {
      pend = 0;
      if (!bb) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
      ctx.save(); ctx.translate(ox, oy); ctx.scale(esc_, esc_);
      if (dibujar) dibujar(ctx, { bbox: bb, color: col });
      else {
        ctx.fillStyle = col['--border-bright'];
        var ch = lz.mundo.children;
        for (var i = 0; i < ch.length; i++) { var c = ch[i]; if (c.tagName === 'svg' || !c.offsetWidth) continue; ctx.globalAlpha = c.classList.contains('contenedor') || c.classList.contains('lz-carril') ? 0.25 : 0.85; ctx.fillRect(c.offsetLeft, c.offsetTop, c.offsetWidth, c.offsetHeight); }
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      var r = lz.el.getBoundingClientRect(), s = lz.estado();
      var vx = (-s.x / s.k) * esc_ + ox, vy = (-s.y / s.k) * esc_ + oy, vw = (r.width / s.k) * esc_, vh = (r.height / s.k) * esc_;
      ctx.lineWidth = 1.5; ctx.strokeStyle = col['--accent']; ctx.fillStyle = col['--accent']; ctx.globalAlpha = 0.14; ctx.fillRect(vx, vy, vw, vh); ctx.globalAlpha = 1; ctx.strokeRect(vx, vy, vw, vh);
    }
    lz.alCambiar(function () { if (!pend) pend = requestAnimationFrame(pintar); });
    function ir(e) {
      var r = cv.getBoundingClientRect();
      lz.centrarEn((e.clientX - r.left - ox) / esc_, (e.clientY - r.top - oy) / esc_, 0);
    }
    var arr = false;
    cv.addEventListener('pointerdown', function (e) { arr = true; cv.setPointerCapture(e.pointerId); ir(e); });
    cv.addEventListener('pointermove', function (e) { if (arr) ir(e); });
    cv.addEventListener('pointerup', function () { arr = false; });
    setTimeout(actualizar, 0);
    return { el: root, actualizar: actualizar, mostrar: function (v) { root.hidden = !v; } };
  }

  // ---------- estado de componentes ----------
  var SIMB = { agregado: '+', cambiado: '≠', quitado: '−' };
  function faseClave(m, id) { return m.faseDe(id); }
  function claseEstado(m, id) {
    var e = m.estadoPlan(id), cs = m.cambiosDe(id), c = [];
    if (e) c.push('est-' + e);
    if (cs.length && cs.every(function (x) { return x.estado === 'pendiente'; })) c.push('pend');
    else if (cs.some(function (x) { return x.estado === 'en_curso'; })) c.push('en-curso');
    var comp = m.comp(id); if (comp && comp.plan) c.push('solo-plan');
    var f = faseClave(m, id); if (f) c.push('fase-' + f);
    return c.join(' ');
  }
  function insignia(m, id) { return SIMB[m.estadoPlan(id)] || ''; }
  function tarjetaNodo(m, id, g) {
    g = g || {};
    var c = m.comp(id) || { id: id, nombre: id }, ins = insignia(m, id), est = m.estadoPlan(id);
    var b = el('button', 'nodo ' + claseEstado(m, id) + (g.contenedor ? ' contenedor' : ''));
    b.type = 'button'; b.setAttribute('data-id', id);
    var f = m.faseDe(id);
    var desc = [c.nombre, c.tipo, est ? { agregado: 'agregado por el plan', cambiado: 'cambiado por el plan', quitado: 'quitado por el plan' }[est] : 'sin cambios del plan', f ? 'fase ' + f.slice(1) : ''].filter(Boolean).join(', ');
    b.setAttribute('aria-label', desc);
    b.innerHTML = (ins ? '<span class="n-ins" aria-hidden="true">' + ins + '</span>' : '') +
      '<span class="n-nom">' + esc(c.nombre) + '</span>' +
      '<span class="n-sub">' + esc(c.tipo || '') + (f ? ' · ' + f : '') + (c.horario ? ' · ' + esc(c.horario) : '') + '</span>';
    if (g.x != null) { b.style.left = g.x + 'px'; b.style.top = g.y + 'px'; b.style.width = g.w + 'px'; b.style.height = g.h + 'px'; }
    return b;
  }

  // ---------- ficha de componente ----------
  var NOMBRE_TIPO = { agregado: 'Agregado', cambiado: 'Cambiado', quitado: 'Quitado' };
  var NOMBRE_ESTADO = { hecho: 'hecho', en_curso: 'en curso', pendiente: 'pendiente' };
  function relBtn(m, r, lado) {
    var otro = m.comp(lado === 'de' ? r.de : r.a);
    if (!otro) return '';
    return '<li><button type="button" class="fi-ir" data-ir="' + esc(otro.id) + '"><span class="fi-verbo">' + esc(r.verbo || r.tipo || '') + '</span>' +
      '<span class="fi-nom">' + esc(otro.nombre) + '</span>' + (r.tipo ? '<span class="fi-tipo">' + esc(r.tipo) + '</span>' : '') + (r.plan ? '<span class="fi-tipo plan">plan</span>' : '') + '</button></li>';
  }
  function lista(arr, cls) { return arr && arr.length ? '<ul class="' + (cls || 'fi-ul') + '">' + arr.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : ''; }
  function sec(titulo, html, n) { return html ? '<section class="fi-sec"><h3>' + esc(titulo) + (n != null ? ' <span class="fi-n">' + n + '</span>' : '') + '</h3>' + html + '</section>' : ''; }

  function fichaComponente(m, id) {
    var c = m.comp(id);
    if (!c) return '<p class="fi-vacio">Este componente no está en los datos.</p>';
    var repo = m.repoDe(id), capa = m.capa(id), est = m.estadoPlan(id), cambios = m.cambiosDe(id), padre = m.padre(id), hijos = m.hijos(id);
    var h = [];
    var chips = [];
    if (c.tipo) chips.push(chip(c.tipo, ''));
    if (capa) chips.push(chip('capa ' + capa.nombre, ''));
    if (est) chips.push(chip((SIMB[est] || '') + ' ' + est, 'est-' + est));
    else chips.push(chip('sin cambios del plan', ''));
    if (c.plan) chips.push(chip('solo existe en el plan', 'est-agregado'));
    m.fasesDe(id).forEach(function (f) { chips.push(chip(f, 'fase')); });
    if (c.bundle) chips.push(chip('bundle ' + c.bundle, ''));
    h.push('<div class="fi-chips">' + chips.join('') + '</div>');
    if (c.que) h.push('<p class="fi-que">' + esc(c.que) + '</p>');
    var dl = [];
    if (repo || c.repo) dl.push('<dt>Repo</dt><dd>' + esc(repo ? repo.nombre : c.repo) + (repo && repo.rama ? ' <span class="fi-mono">@ ' + esc(repo.rama) + '</span>' : '') + '</dd>');
    if (c.ruta) dl.push('<dt>Ruta</dt><dd class="fi-mono">' + esc(c.ruta) + '</dd>');
    if (c.horario) dl.push('<dt>Horario</dt><dd class="fi-mono">' + esc(c.horario) + '</dd>');
    if (c.lineas) dl.push('<dt>Tamaño</dt><dd>' + esc(c.lineas) + ' líneas</dd>');
    if (dl.length) h.push('<dl class="fi-dl">' + dl.join('') + '</dl>');
    if (c.evidencia && c.evidencia.length) h.push(sec('Evidencia', '<ul class="fi-ev">' + c.evidencia.map(function (x) { return '<li><code>' + esc(x) + '</code></li>'; }).join('') + '</ul>', c.evidencia.length));
    var jer = '';
    if (padre) jer += '<p class="fi-fila"><span>Dentro de</span><button type="button" class="fi-ir" data-ir="' + esc(padre.id) + '"><span class="fi-nom">' + esc(padre.nombre) + '</span></button></p>';
    if (hijos.length) jer += '<ul class="fi-rel">' + hijos.map(function (x) { return '<li><button type="button" class="fi-ir" data-ir="' + esc(x.id) + '"><span class="fi-verbo">contiene</span><span class="fi-nom">' + esc(x.nombre) + '</span><span class="fi-tipo">' + esc(x.tipo || '') + '</span></button></li>'; }).join('') + '</ul>';
    h.push(sec('Jerarquía', jer));
    var en = m.entran(id).filter(function (r) { return r.tipo !== 'contiene'; }), sa = m.salen(id).filter(function (r) { return r.tipo !== 'contiene'; });
    h.push(sec('Entra (lo que le llega)', en.length ? '<ul class="fi-rel">' + en.map(function (r) { return relBtn(m, r, 'de'); }).join('') + '</ul>' : '', en.length || null));
    h.push(sec('Sale (lo que produce)', sa.length ? '<ul class="fi-rel">' + sa.map(function (r) { return relBtn(m, r, 'a'); }).join('') + '</ul>' : '', sa.length || null));
    h.push(sec('Cambios del plan', cambios.length ? cambios.map(function (x) {
      return '<div class="fi-cambio"><div class="fi-chips">' + chip((SIMB[x.tipo] || '') + ' ' + (NOMBRE_TIPO[x.tipo] || x.tipo || ''), 'est-' + x.tipo) +
        (x.fase ? chip(x.fase, 'fase') : '') + (x.estado ? chip(NOMBRE_ESTADO[x.estado] || x.estado, 'es-' + x.estado) : '') +
        (x.commits || []).map(function (k) { return '<code>' + esc(k) + '</code>'; }).join('') + '</div>' + (x.nota ? '<p>' + esc(x.nota) + '</p>' : '') + '</div>';
    }).join('') : '', cambios.length || null));
    var piezas = m.piezasDe(id);
    h.push(sec('Piezas del plan', piezas.length ? piezas.map(function (p) {
      return '<article class="fi-pieza"><h4>' + esc(p.nombre) + (p.estado ? ' ' + chip(p.estado.replace('_', ' '), 'est-' + p.estado) : '') + '</h4>' +
        (p.que ? '<p><b>Qué:</b> ' + esc(p.que) + '</p>' : '') + (p.porque ? '<p><b>Por qué:</b> ' + esc(p.porque) + '</p>' : '') +
        ((p.antes && p.antes.length) || (p.despues && p.despues.length) ? '<div class="fi-ad"><div><span class="fi-mini">Antes</span>' + (lista(p.antes) || '<p class="fi-vacio">No existía.</p>') + '</div><div><span class="fi-mini">Después</span>' + (lista(p.despues) || '') + '</div></div>' : '') +
        '</article>';
    }).join('') : '', piezas.length || null));
    var rs = m.riesgosDe(id);
    h.push(sec('Riesgos y dudas relacionados', rs.length ? '<ul class="fi-ries">' + rs.map(function (r) {
      return '<li class="r-' + r.tipo + '"><span class="fi-tipo">' + r.tipo + '</span> ' + esc(r.texto) + (r.detalle ? '<small>' + esc(r.detalle) + '</small>' : '') + '</li>';
    }).join('') + '</ul>' : '', rs.length || null));
    var archs = m.archivosDe(id);
    h.push(sec('Archivos del plan', archs.length ? archs.map(function (a) {
      return '<details class="fi-arch" data-aid="' + esc(a.id) + '"><summary>' + (window.Diff ? Diff.cabecera(a.id) : esc(a.ruta)) + '</summary><div class="df-host" tabindex="0"></div></details>';
    }).join('') : '', archs.length || null));
    return '<div class="fi">' + h.join('') + '</div>';
  }

  window.UI = {
    esc: esc, chip: chip, barra: barra, panel: panel, leyenda: leyenda, tema: tema, ayuda: ayuda, aviso: aviso, minimapa: minimapa,
    fichaComponente: fichaComponente, activar: activar, alIr: alIr, emitir: emitir,
    tarjetaNodo: tarjetaNodo, claseEstado: claseEstado, insignia: insignia, ESTADOS_LEYENDA: ESTADOS_LEYENDA
  };
})();
