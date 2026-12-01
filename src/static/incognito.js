// «Incógnito»: chat nuevo que no entra a proyectos ni al escribano y cuyo rastro local se borra al cerrarlo
// (src/incognito.mjs). La marca es «[incognito]» al comienzo del primer mensaje.
import { $, toast, CLI_ON } from "./ui.js";
import { icon } from "./icons.js";
import { openVs } from "./abrir.js";
import { nuevaConTexto } from "./panel-cli.js";

export const MARCA = "[incognito]";
const conMarca = (t) => `${MARCA} ${String(t ?? "").trim()}`;

function dialogo() {
  let d = $("#dlg-incognito");
  if (!d) {
    document.body.insertAdjacentHTML("beforeend", `<dialog id="dlg-incognito" class="nueva">
      <div class="dh"><h2>${icon("incognito")}Chat incógnito</h2><span class="spacer"></span><button class="btn ghost icon" data-dclose aria-label="Cerrar">${icon("x")}</button></div>
      <form class="nueva-form" id="incognito-form" autocomplete="off">
        <label>Primer mensaje <textarea class="input" name="prompt" rows="5" required placeholder="Lo que quieras preguntar"></textarea></label>
        <p class="muted small">No entra a ningún proyecto, ni a «sueltos», ni al escribano. Al cerrarlo (o con «Terminar») se borran su transcripción, su historial de prompts y lo que el panel guardó de él. Lo que no se borra: lo que viajó a la API, como en cualquier chat, y los archivos que el chat cree o edite.</p>
        <div class="nueva-acc"><span class="spacer"></span><button class="btn" type="button" data-dclose>Cancelar</button>
          ${CLI_ON ? `<button class="btn" type="button" data-inc="cli">${icon("terminal")}Con el CLI del panel</button>` : ""}
          <button class="btn primary" type="submit">${icon("send")}Abrir en VS Code</button></div>
      </form></dialog>`);
    d = $("#dlg-incognito");
    d.querySelectorAll("[data-dclose]").forEach((b) => b.addEventListener("click", () => d.close()));
    const form = $("#incognito-form");
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const t = form.prompt.value.trim();
      if (!t) return;
      openVs(`vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(conMarca(t))}`, "Chat incógnito abierto", { send: true });
      form.prompt.value = ""; d.close();
    });
    d.querySelector("[data-inc=cli]")?.addEventListener("click", () => {
      const t = form.prompt.value.trim();
      if (!t) { toast("Escribe el primer mensaje", "alert"); return; }
      form.prompt.value = ""; d.close();
      nuevaConTexto({ prompt: conMarca(t) });
    });
  }
  d.showModal();
  d.querySelector("[name=prompt]").focus();
}

export function initIncognito() {
  const b = $("#btn-incognito");
  if (b) b.addEventListener("click", dialogo);
}
