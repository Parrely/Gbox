// The shell's own calls to the core (windows/bridge/shell.md), each named for the Swift it stands for.
import { call } from "../bridge.js";
import { store } from "../store.js";

/** Asks the core for something. A failure the user should see becomes the alert, as `store.do` does it. */
export async function ask(name, args = {}) {
  try {
    return await call(name, args);
  } catch (error) {
    store.set({ errorMessage: String(error?.message || error) });
    return null;
  }
}

/** TerminalCommands.openInTerminal(box): a terminal window running the box's own command. */
export function openInTerminal(box) { return ask("terminal.open", { id: box.id }); }
/** NSWorkspace.activateFileViewerSelecting([Paths.boxRoot(box)]) */
export function revealBox(box) { return ask("box.reveal", { id: box.id }); }
/** DetailView.editCodexConfig(): this box's own Codex config.toml, in a plain text editor. */
export function editCodexConfig(box) { return ask("box.editCodexConfig", { id: box.id }); }
/** DetailView.editDesktopMCP(): this box's own claude_desktop_config.json (made first if it is not there). */
export function editDesktopMCP(box) { return ask("box.editDesktopMCP", { id: box.id }); }
/** NSWorkspace.shared.open(link): a web address in the user's own browser. */
export function openExternal(url) { return ask("shell.openExternal", { url }); }

/** NSPasteboard.general.setString */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const scratch = document.createElement("textarea");
    scratch.value = text;
    scratch.style.cssText = "position:fixed;left:-999px;top:0;opacity:0";
    document.body.appendChild(scratch);
    scratch.select();
    try { document.execCommand("copy"); } finally { scratch.remove(); }
  }
}
