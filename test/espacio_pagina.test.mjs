import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { normalizar } from "../src/espacio/contenido.mjs";
import { normalizarCodigo } from "../src/espacio/codigo.mjs";
import { anchoTexto, layoutPlano, mapaRiesgos, mdHtml, paginaHtml, preguntasDe } from "../src/espacio/pagina.mjs";

const ej = JSON.parse(fs.readFileSync(new URL("./fixtures/espacio_ejemplo.json", import.meta.url), "utf8"));
const contenido = normalizar(ej.contenido);
const codigo = normalizarCodigo(ej.codigo_haiku, ej.recoleccion);
const meta = { titulo: "Facturas por cola", workspace: "facturas", version: 3, updated_at: "2026-12-04T15:00:00Z", costo_usd: 0.31, hist: false };

test("el ejemplo se normaliza y trae datos", () => {
  assert.ok(contenido.arquitectura.nodos.length >= 6);
  assert.ok(codigo && codigo.piezas.length >= 6 && Object.keys(codigo.hunks).length === 3);
});

test("contenido vacio renderiza sin errores y queda corto", () => {
  const html = paginaHtml(normalizar({}), null, {}, { tema: null });
  assert.match(html, /^<!doctype html>/);
  assert.ok(!/id="plano"/.test(html) && !/id="codigo"/.test(html) && !/id="riesgos"/.test(html));
  assert.ok(!/<html[^>]*data-theme/.test(html));
});

test("contenido v1 viejo (nodos con tipo y sin estado) renderiza", () => {
  const v1 = normalizar({
    objetivo: "algo viejo",
    ahora: { haciendo: "trabajando" },
    arquitectura: { resumen: "r", nodos: [{ id: "a", nombre: "A", tipo: "servicio" }, { id: "b", nombre: "B", tipo: "datos" }], flujos: [{ de: "a", a: "b", verbo: "usa" }] },
    plan: { pasos: [{ texto: "paso", estado: "hecho" }] },
  });
  const html = paginaHtml(v1, null, { titulo: "x" }, { tema: "dark" });
  assert.match(html, /<html lang="es" data-theme="dark">/);
  assert.match(html, /id="plano"/);
  assert.match(html, /ya existía/);
});

test("el ejemplo completo trae todas las secciones", () => {
  const html = paginaHtml(contenido, codigo, meta, { tema: "light" });
  for (const id of ["ahora", "plano", "historia", "por-que", "riesgos", "preguntas", "codigo", "plano-cambios"]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /<a href="#plano-cambios">/);
  assert.match(html, /data-theme="light"/);
  assert.match(html, /Hoy, síncrono/);
  assert.match(html, /class="punto"/);
  assert.match(html, /Inconsistencia por aclarar/);
  assert.equal((html.match(/<section class="q[ "]/g) ?? []).length, 9);
  assert.equal((html.match(/<script>/g) ?? []).length, 1);
});

test("las preguntas se omiten si no tienen datos", () => {
  const poco = normalizar({ objetivo: "Probar", decisiones: [{ texto: "Usar X", porque: "porque sí" }], pendientes: [{ texto: "Falta Y", quien: "Claude" }] });
  const qs = preguntasDe(poco, null).map((q) => q.t);
  assert.deepEqual(qs, ["¿Qué se busca y por qué?", "¿Qué falta?", "¿Qué se decidió y por qué?"]);
  const todas = preguntasDe(contenido, codigo);
  assert.equal(todas.length, 9);
  assert.ok(todas.find((q) => q.t === "¿Qué me toca a mí?").ans.includes("reintentos"));
});

test("el texto <script> de Haiku y de git sale escapado", () => {
  const html = paginaHtml(contenido, codigo, meta, {});
  assert.ok(!html.includes("<script>alert(1)"), "campo de Haiku sin escapar");
  assert.ok(!html.includes("<script>alert('x')"), "linea de git sin escapar");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;"));
  const atacante = normalizar({ objetivo: '"><img src=x onerror=alert(1)>', plan: { texto: "<script>x()</script>\n- **a** `b`" }, ahora: { linea: "<b>x</b>" } });
  const h2 = paginaHtml(atacante, null, { titulo: "</title><script>1</script>" }, {});
  assert.ok(!h2.includes("<img src=x"));
  assert.ok(!h2.includes("<script>x()"));
  assert.ok(!h2.includes("<script>1</script>"));
  assert.match(mdHtml("**a** `b`\n```\n<i>\n```"), /<b>a<\/b> <code>b<\/code>[\s\S]*&lt;i&gt;/);
});

test("el layout no produce columnas vacias ni nodos montados", () => {
  const a = contenido.arquitectura;
  const L = layoutPlano({ grupos: [...a.grupos, { id: "vacio", nombre: "sin nodos" }], nodos: a.nodos, flujos: a.flujos });
  assert.equal(L.cols.length, a.grupos.length);
  assert.ok(L.cols.every((c) => c.ns.length > 0));
  assert.ok(!L.cols.some((c) => c.id === "vacio"));
  const rects = [...L.pos.values()];
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const p = rects[i], q = rects[j];
    assert.ok(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, "nodos montados");
  }
  for (const n of a.nodos) {
    const p = L.pos.get(n.id);
    assert.ok(p.w >= anchoTexto(n.nombre) + 20 && p.w >= anchoTexto(n.detalle, true) + 20, `ancho de ${n.id}`);
  }
  assert.equal(L.flujos.length, a.flujos.length);
  for (const f of L.flujos) assert.ok(f.puntos.length >= 2 && f.puntos.every(([x, y]) => x >= 0 && x <= L.W && y >= 0 && y <= L.H));
});

test("sin grupos se arma por niveles y los nodos sueltos van a «otros»", () => {
  const nodos = [{ id: "a", nombre: "A", detalle: "", grupo: "" }, { id: "b", nombre: "B", detalle: "", grupo: "" }, { id: "c", nombre: "C", detalle: "", grupo: "" }];
  const flujos = [{ de: "a", a: "b", verbo: "x", estado: "existia" }, { de: "b", a: "c", verbo: "y", estado: "existia" }, { de: "c", a: "a", verbo: "vuelve", estado: "existia" }];
  const L = layoutPlano({ nodos, flujos });
  assert.equal(L.cols.length, 3);
  assert.equal(L.conGrupos, false);
  const L2 = layoutPlano({ grupos: [{ id: "g", nombre: "G" }], nodos: [{ ...nodos[0], grupo: "g" }, nodos[1]], flujos: [] });
  assert.deepEqual(L2.cols.map((c) => c.nombre), ["G", "otros"]);
  assert.deepEqual(layoutPlano({ nodos: [], flujos: [] }).cols, []);
});

test("el mapa de riesgos apila varios riesgos en una celda", () => {
  const r = [{ texto: "a", prob: "media", impacto: "alto", estado: "por_validar" }, { texto: "b", prob: "media", impacto: "alto", estado: "aceptado" }, { texto: "c", prob: "baja", impacto: "bajo", estado: "mitigado" }];
  const celdas = mapaRiesgos(r).split('<div class="celda"').slice(1);
  assert.equal(celdas.length, 9);
  assert.equal((celdas[1].match(/class="punto/g) ?? []).length, 2);
  assert.equal((celdas[6].match(/class="punto/g) ?? []).length, 1);
});

test("los hunks referenciados se muestran con su codigo", () => {
  const html = paginaHtml(contenido, codigo, meta, {});
  for (const [id, h] of Object.entries(codigo.hunks)) {
    assert.ok(html.includes(`id="h-${id}"`), `hunk ${id}`);
    assert.ok(html.includes(h.header.replace(/&/g, "&amp;").replace(/</g, "&lt;")), `encabezado de ${id}`);
    for (const [, texto] of h.lineas.filter(([, t]) => t.trim()).slice(0, 3)) assert.ok(html.includes(texto.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")), `linea de ${id}: ${texto}`);
  }
  assert.ok(html.includes('<span class="l d">-  await correo.enviar(factura);</span>'));
  assert.ok(html.includes('<span class="l a">+  await publicarFactura(cola, factura);</span>'));
});

test("sin codigo no hay secciones de codigo y con codigo sin piezas tampoco falla", () => {
  const html = paginaHtml(contenido, null, meta, {});
  assert.ok(!/id="codigo"/.test(html) && !/id="plano-cambios"/.test(html));
  const html2 = paginaHtml(contenido, { ...codigo, piezas: [], flujos: [], clave: [] }, meta, {});
  assert.ok(!/id="plano-cambios"/.test(html2));
});

test("codigoEnLinea: `x` pasa a <code> en el texto, no en <pre>, ni en atributos; en el SVG solo se quita", async () => {
  const { codigoEnLinea } = await import("../src/espacio/pagina.mjs");
  assert.equal(
    codigoEnLinea('<p>usa `a&lt;b` y</p><pre>x `no`</pre><svg><text>`s`</text></svg><i title="`t`">`q`</i>'),
    '<p>usa <code>a&lt;b</code> y</p><pre>x `no`</pre><svg><text>s</text></svg><i title="`t`"><code>q</code></i>');
});
