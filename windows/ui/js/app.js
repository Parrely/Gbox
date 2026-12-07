// Starts the interface: the core's stand-ins when opened in a plain browser, then the store, then the shell.
import { html, render } from "./lib.js";
import { inApp } from "./bridge.js";
import { store } from "./store.js";

// In the app this page is the window itself, not a web page: no browser menu, no reloading it, no dropping a
// file onto it to navigate away. (Text fields keep their own menu, for paste.)
if (inApp) {
  window.addEventListener("contextmenu", event => {
    if (!event.target.closest?.("input, textarea, [contenteditable]")) event.preventDefault();
  });
  window.addEventListener("keydown", event => {
    const key = event.key.toLowerCase();
    if (key === "f5" || key === "f12" || ((event.ctrlKey || event.metaKey) && event.shiftKey && (key === "r" || key === "i"))) event.preventDefault();
  }, true);
  for (const kind of ["dragover", "drop"]) window.addEventListener(kind, event => event.preventDefault());
}

async function boot() {
  if (!inApp) await import("./dev/index.js");
  const { App } = await import("./shell/app.js");
  await store.start();
  render(html`<${App} />`, document.getElementById("app"));
}
boot().catch(error => {
  console.error(error);
  document.getElementById("app").textContent = "GBox could not start: " + (error?.message || error);
});
