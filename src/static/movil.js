// Pantalla angosta (celular, src/lan.mjs): las vistas de lista + detalle muestran una cosa a la vez.
// Tocar un elemento de la lista pasa al detalle; el botón «← Lista» vuelve. Sobre 820 px no cambia nada.
const ANGOSTA = window.matchMedia("(max-width: 820px)");

// Desde el celular (no desde el PC) el panel abre la versión para el celular, salvo que se pida la completa.
try {
  if (new URLSearchParams(location.search).has("completo")) sessionStorage.setItem("panel-completo", "1");
  const enPc = ["127.0.0.1", "localhost"].includes(location.hostname);
  if (!enPc && ANGOSTA.matches && sessionStorage.getItem("panel-completo") !== "1") location.replace("/m");
} catch {}

const volver = document.createElement("button");
volver.className = "btn movil-volver";
volver.type = "button";
volver.textContent = "← Lista";
volver.addEventListener("click", () => { document.body.classList.remove("movil-detalle"); window.scrollTo(0, 0); });
document.body.appendChild(volver);

document.addEventListener("click", (e) => {
  if (!ANGOSTA.matches) return;
  const item = e.target.closest(".bandeja .list .item");
  // Los botones dentro del elemento (fijar, abrir…) no cambian de pantalla.
  if (!item || e.target.closest("button, a, input, select, textarea, label")) return;
  document.body.classList.add("movil-detalle");
}, true);

ANGOSTA.addEventListener("change", () => { if (!ANGOSTA.matches) document.body.classList.remove("movil-detalle"); });
