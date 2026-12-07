// GBoxApp.swift: the menu commands and their keyboard shortcuts. The Mac app has a menu bar; here the same
// commands are keys handled in the window (⌘ on a Mac is Ctrl on Windows; see platform.js).
// The core can run one too, by sending the event "shell.command" (the tray menu, or a shortcut pressed while
// a native web view has the keyboard, which this page never hears).
import { useEffect } from "../lib.js";
import { on } from "../bridge.js";
import { store } from "../store.js";
import { commandDown } from "../platform.js";
import { sessionFor } from "./engines.js";
import { chat } from "./chatview.js";
import { openInTerminal } from "./core.js";
import { engineMode } from "./boxpane.js";

/** Locks every PIN-protected box again (BoxStore.lockAll). The editor closes with them. */
export function lockBoxes() {
  if (store.state.anyUnlocked || store.state.pendingOpen) store.set({ editor: null });
  return store.lockAll();
}

/** The commands of the Mac app's File and Box menus, by name. */
export const commands = {
  /** New Box  ⌘N */
  newBox() { store.set({ editor: { mode: "new" } }); },
  /** Chat ⌘1, Code ⌘2, claude.ai ⌘3, Overview ⌘4 */
  chat() { const box = store.selectedBox; if (box) store.setTab(box.id, "chat"); },
  code() { const box = store.selectedBox; if (box) store.setTab(box.id, "code"); },
  web() { const box = store.selectedBox; if (box) store.setTab(box.id, "web"); },
  overview() { const box = store.selectedBox; if (box) store.setTab(box.id, "overview"); },
  /** New Conversation  ⇧⌘N */
  newConversation() {
    const box = store.selectedBox;
    if (!box || store.isLocked(box)) return;
    const tab = store.tab(box);
    const mode = engineMode(tab) || "chat";
    if (!engineMode(tab)) store.setTab(box.id, "chat");
    sessionFor(box, mode)?.newConversation();
  },
  /** Reload claude.ai  ⌘R */
  reloadWeb() { const box = store.selectedBox; if (box) chat.live(box.id)?.reload(); },
  /** Open Desktop App  ⌘↩ */
  openDesktopApp() { const box = store.selectedBox; if (box) store.do("open", { id: box.id }); },
  /** Open in Terminal  ⌘T */
  openInTerminal() { const box = store.selectedBox; if (box && !store.isLocked(box)) openInTerminal(box); },
  /** Next Box ⌘↓, Previous Box ⌘↑ */
  nextBox() { store.do("selectAdjacent", { delta: 1 }); },
  previousBox() { store.do("selectAdjacent", { delta: -1 }); },
  /** Lock Boxes ⌘L, Unlock a Box… ⌘U */
  lockBoxes() { lockBoxes(); },
  unlockBox() { store.set({ showUnlock: true }); },
};

/** The command a key press stands for, if any. */
export function commandFor(event) {
  if (!commandDown(event) || event.altKey) return null;
  const name = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (event.shiftKey) return name === "n" ? "newConversation" : null;
  return {
    n: "newBox", 1: "chat", 2: "code", 3: "web", 4: "overview", r: "reloadWeb", Enter: "openDesktopApp", t: "openInTerminal",
    ArrowDown: "nextBox", ArrowUp: "previousBox", l: "lockBoxes", u: "unlockBox",
  }[name] || null;
}

/** Listens for the shortcuts for as long as the app is on screen. */
export function useCommands() {
  useEffect(() => {
    const down = event => {
      if (event.defaultPrevented || event.isComposing) return;
      const name = commandFor(event);
      if (!name) return;
      event.preventDefault();
      if (!event.repeat || name === "nextBox" || name === "previousBox") commands[name]();
    };
    window.addEventListener("keydown", down);
    const off = on("shell.command", message => { const run = commands[message?.command]; if (run) run(); });
    return () => { window.removeEventListener("keydown", down); off(); };
  }, []);
}
