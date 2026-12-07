// The interface's view of BoxStore.
//
// The real BoxStore lives in the core (it holds PINs, locks and hidden boxes, which the interface must never be
// able to get around). This is its mirror: `store.state` is the latest StoreState the core sent, and every
// BoxStore method the views call is forwarded to the core as "store.<method>".
// What only the interface cares about (which sheet is open, the message in the alert) is kept here.
import { Observable, hexCSS, rgb } from "./lib.js";
import { call, on } from "./bridge.js";

/** @typedef {import("./types.js").StoreState} StoreState */
/** @typedef {import("./types.js").Box} Box */

const empty = {
  boxes: [], selection: null, tabs: {}, anyUnlocked: false, lockoutUntil: null, pendingOpen: null, running: {},
  launching: [], foreign: [], snapshots: {}, sizes: {}, extras: {}, audits: {}, chatStates: {}, engineStates: {},
  signedIn: {}, freshlySignedIn: [], accountChanged: {}, sharesRegular: {}, canImport: {}, claudeApp: false,
  codexApp: false, pathInstalled: false, touchIDAvailable: false, platform: "windows", version: "", home: "", root: "",
};

class Store extends Observable {
  /** @type {StoreState} */
  state = empty;
  ready = false;

  // Interface-only state, named as in BoxStore.
  /** null, {mode:"new"} or {mode:"edit", box} */
  editor = null;
  /** @type {Box|null} */ signInGuard = null;
  /** @type {Box|null} */ pendingDelete = null;
  showUnlock = false;
  /** @type {string|null} */ errorMessage = null;

  async start() {
    on("store", state => this.#apply(state));
    on("store.error", message => this.set({ errorMessage: message }));
    // The core can ask for a sheet (a shortcut, the tray menu): {editor}, {showUnlock}, {signInGuard: id}.
    on("store.present", what => {
      if (what.signInGuard) what = { signInGuard: this.box(what.signInGuard) };
      this.set(what);
    });
    this.#apply(await call("store.get"));
  }

  #apply(state) {
    this.state = { ...empty, ...state };
    this.ready = true;
    // A sheet about a box that is gone (deleted, or hidden again by Lock) closes.
    const has = box => box && this.state.boxes.some(other => other.id === box.id);
    if (this.editor?.mode === "edit" && !has(this.editor.box)) this.editor = null;
    if (this.signInGuard && !has(this.signInGuard)) this.signInGuard = null;
    if (this.pendingDelete && !has(this.pendingDelete)) this.pendingDelete = null;
    const colour = this.selectedBox?.colorHex || "35E0A1";
    document.documentElement.style.setProperty("--box", hexCSS(colour));
    document.documentElement.style.setProperty("--box-rgb", rgb(colour).join(", "));
    this.emit();
  }

  /** Changes interface-only state. */
  set(changes) { Object.assign(this, changes); this.emit(); }

  // Reading, as BoxStore offers it.
  get visibleBoxes() { return this.state.boxes; }
  get selectedBox() { return this.state.boxes.find(box => box.id === this.state.selection) || null; }
  box(id) { return this.state.boxes.find(box => box.id === id) || null; }
  isLocked(box) { return !!this.box(box.id)?.locked; }
  tab(box) { return this.state.tabs[box.id] || "chat"; }
  audit(box) { return this.state.audits[box.id] || []; }
  isSignedIn(box) { return !!this.state.signedIn[box.id]; }
  isRunning(box) { return !!this.state.running[box.id]; }
  isLaunching(box) { return this.state.launching.includes(box.id); }
  appInstalled(box) { return box.kind === "codex" ? this.state.codexApp : this.state.claudeApp; }

  /**
   * Forwards a BoxStore method to the core: store.do("addBox", {name, colorHex}).
   * A failure the user should see comes back as the alert, not as a thrown error.
   */
  async do(method, args = {}) {
    try {
      return await call("store." + method, args);
    } catch (error) {
      this.set({ errorMessage: String(error?.message || error) });
      return null;
    }
  }

  // The ones called from many places get a name.
  select(id) { return this.do("select", { id }); }
  setTab(id, tab) { return this.do("setTab", { id, tab }); }
  lockAll() { return this.do("lockAll"); }
}

export const store = new Store();
