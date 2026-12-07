// ContentView.swift: the window. The rail of boxes, the stage beside it, the sheets over it.
// Also the window's own chrome, which macOS draws for the Mac app (the three buttons at the top left).
import { html, cls, hexCSS, rgba, useObservable, useState, useEffect, useLayoutEffect, useRef } from "../lib.js";
import { call, on } from "../bridge.js";
import { store } from "../store.js";
import { Icon, LogoTile, GLogo, BoxAvatar, SuiteMark, PrimaryButton, OutlineButton, Spinner, suiteInfo } from "../components.js";
import { key, jumpKey } from "../platform.js";
import { words } from "./words.js";
import { bezier } from "./format.js";
import { standIn } from "./standin.js";
import { engines, signInEngine, cancelEngineSignIn } from "./engines.js";
import { chat } from "./chatview.js";
import { openInTerminal } from "./core.js";
import { useCommands, lockBoxes } from "./commands.js";
import { BoxPane } from "./boxpane.js";
import { LockedView } from "./detailview.js";
import { UnlockSheet, BoxEditorSheet, SignInGuardSheet } from "./sheets.js";
import { ConfirmationDialog, Alert, ContextMenuHost, HelpTags, Popover, contextMenu, usePresence, editable } from "./ui.js";

// What the Swift reaches through the store (`store.chat`, `store.engines`, `store.signInEngine`): the other
// areas' views call these by the same names.
store.chat = chat;
store.signInEngine = signInEngine;
store.cancelEngineSignIn = cancelEngineSignIn;
if (!Object.getOwnPropertyDescriptor(store, "engines")) Object.defineProperty(store, "engines", { get: engines, configurable: true });
export { signInEngine, cancelEngineSignIn, engines, chat };

/** Stage.inset: the strip of glass left showing around the workspace (var(--stage-inset)). */
export const Stage = { inset: 8 };

export function App() {
  useObservable(store);
  const [introDone, setIntroDone] = useState(() => !!standIn()?.skipIntro);
  useCommands();

  const state = store.state;
  const boxes = store.visibleBoxes;
  const box = store.selectedBox;
  const locked = box ? store.isLocked(box) : null;

  // Locking closes the editor (BoxStore.lockAll), whoever asked for the lock.
  const wasUnlocked = useRef(state.anyUnlocked);
  useEffect(() => {
    if (wasUnlocked.current && !state.anyUnlocked && store.editor) store.set({ editor: null });
    wasUnlocked.current = state.anyUnlocked;
  }, [state.anyUnlocked]);

  // A pane changing between locked and open eases in (Motion.glide); switching between boxes does not.
  const page = useRef(null);
  const lastLocked = useRef(locked);
  useLayoutEffect(() => {
    const was = lastLocked.current;
    lastLocked.current = locked;
    if (was == null || locked == null || was === locked || !page.current) return;
    page.current.classList.add(locked ? "arrive-locked" : "arrive-pane");
  }, [locked]);

  const [editor, editorLeaving] = usePresence(store.editor);
  const [signInGuard, guardLeaving] = usePresence(store.signInGuard);
  const [showUnlock, unlockLeaving] = usePresence(store.showUnlock);
  const [pendingDelete, deleteLeaving] = usePresence(store.pendingDelete);
  const [errorMessage, errorLeaving] = usePresence(store.errorMessage);

  let content = null;
  if (boxes.length === 0) {
    content = html`<div class="stage-page" key="welcome"><${WelcomeView} /></div>`;
  } else if (box) {
    content = locked
      ? html`<div ref=${page} class="stage-page" key=${"locked:" + box.id}><${LockedView} box=${box} /></div>`
      // One pane for every box: switching swaps the page it shows.
      : html`<div ref=${page} class="stage-page" key="pane"><${BoxPane} box=${box} /></div>`;
  }

  // The glass is dark, lit by the box you are in. The stage is the workspace, floating on it.
  return html`<div class="window" onContextMenu=${event => { if (!editable(event.target)) event.preventDefault(); }}>
    <div class="glass"><${Aura} hex=${box ? box.colorHex : null} class="glide" /></div>
    <${Rail} />
    <div class="stage edge">
      ${content}
      <${SwitchVeil} />
    </div>
    ${introDone ? null : html`<${IntroView} done=${() => setIntroDone(true)} />`}
    <${TrafficLights} />

    ${editor ? html`<${BoxEditorSheet} key=${editor.mode === "edit" ? editor.box.id : "new"} mode=${editor} leaving=${editorLeaving} />` : null}
    ${signInGuard ? html`<${SignInGuardSheet} key=${signInGuard.id} box=${signInGuard} leaving=${guardLeaving} />` : null}
    ${showUnlock ? html`<${UnlockSheet} leaving=${unlockLeaving} />` : null}
    ${pendingDelete ? html`<${ConfirmationDialog} leaving=${deleteLeaving}
      title=${`Delete ${pendingDelete.name}?`}
      message=${`${pendingDelete.name}'s sign-ins, sessions and settings are removed and its folder moves to the ${words.trash}. The ${pendingDelete.kind === "codex" ? "ChatGPT" : "Claude"} account itself isn't affected.`}
      buttons=${[
        { title: words.moveToTrash, role: "destructive", action: () => store.do("delete", { id: pendingDelete.id }) },
        { title: "Cancel", role: "cancel" },
      ]}
      onDismiss=${() => store.set({ pendingDelete: null })} />` : null}
    ${errorMessage ? html`<${Alert} leaving=${errorLeaving} title="GBox" message=${errorMessage} onDismiss=${() => store.set({ errorMessage: null })} />` : null}
    <${ContextMenuHost} />
    <${HelpTags} />
  </div>`;
}

/** Aura(hex:strength:): the light a box casts on the glass. Its own colour, from the corner its tile sits in. */
export function Aura({ hex, strength = 1, class: extra }) {
  return html`<div class=${cls("aura", extra)} style=${{ "--aura": hex ? hexCSS(hex) : "var(--mint)", "--strength": strength }} />`;
}

// MARK: Window buttons

/**
 * Close, minimise and zoom, where macOS draws them for the Mac app (ChromeView.placeTrafficLights in
 * GBoxApp.swift): three 12-point circles over the rail's top strip. Grey while the window is not in front.
 */
function TrafficLights() {
  const [active, setActive] = useState(() => document.hasFocus());
  useEffect(() => {
    // The core knows best (a native web view having the keyboard still means the window is in front).
    let told = false;
    const off = on("window.active", message => { told = true; setActive(!!message?.active); });
    const focus = () => { if (!told) setActive(true); };
    const blur = () => { if (!told) setActive(false); };
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => { off(); window.removeEventListener("focus", focus); window.removeEventListener("blur", blur); };
  }, []);
  const ask = name => () => { call(name).catch(error => console.warn(name, error)); };
  return html`<div class=${cls("lights", { inactive: !active })}>
    <button type="button" class="light close" aria-label="Close" tabindex="-1" onClick=${ask("window.close")}>
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.6 3.6l4.8 4.8M8.4 3.6l-4.8 4.8" /></svg>
    </button>
    <button type="button" class="light minimise" aria-label="Minimise" tabindex="-1" onClick=${ask("window.minimize")}>
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 6h6.8" /></svg>
    </button>
    <button type="button" class="light zoom" aria-label="Zoom" tabindex="-1" onClick=${ask("window.toggleMaximize")}>
      <svg viewBox="0 0 12 12" aria-hidden="true"><path class="solid" d="M3.4 3.4h3.7L3.4 7.1zM8.6 8.6H4.9l3.7-3.7z" /></svg>
    </button>
  </div>`;
}

// MARK: Rail

/** The account rail: one tile per box, nothing else competing with Claude. */
function Rail() {
  const state = store.state;
  const boxes = store.visibleBoxes;
  const [showIsolation, setShowIsolation] = useState(false);
  const shield = useRef(null);
  const list = useRef(null);
  const [ring, setRing] = useState(null);
  const nothingUnlocked = !state.anyUnlocked;

  // The box you are in sits in a ring of its own light; the ring slides from box to box.
  useLayoutEffect(() => {
    const item = list.current?.querySelector(".rail-item.selected");
    if (!item) { if (ring) setRing(null); return; }
    const top = item.offsetTop;
    if (!ring || ring.top !== top) setRing({ top, moved: !!ring });
  });
  const selected = store.selectedBox;

  // The lock is always here, locked boxes or not, so it gives nothing away.
  const toggleLock = () => { if (nothingUnlocked) store.set({ showUnlock: true }); else lockBoxes(); };
  return html`<div class="rail">
    <div class="rail-top" data-tauri-drag-region />
    <div class="rail-scroll no-scrollbar">
      <div ref=${list} class="rail-list">
        ${ring && selected ? html`<span class=${cls("rail-ring", { moved: ring.moved })}
          style=${{ transform: `translateY(${ring.top}px)`, "--ring": hexCSS(selected.colorHex) }} />` : null}
        ${boxes.map((box, index) => html`<${RailItem} key=${box.id} box=${box} index=${index} />`)}
        <${RailAdd} />
      </div>
    </div>
    <div class="rail-space" data-tauri-drag-region />
    <div class="rail-tools">
      <button type="button" class=${cls("rail-button", { active: !nothingUnlocked })} onClick=${toggleLock}
          aria-label=${nothingUnlocked ? "Unlock a box" : "Lock boxes"}
          data-help=${nothingUnlocked ? `Unlock a box  ${key("U")}` : `Lock boxes  ${key("L")}`}
          onContextMenu=${event => contextMenu(event, [
            { title: "Unlock a Box…", action: () => store.set({ showUnlock: true }) },
            { title: "Lock Boxes", action: lockBoxes, disabled: nothingUnlocked },
          ])}>
        <${Icon} name=${nothingUnlocked ? "lock.fill" : "lock.open.fill"} size=${15} />
      </button>
      <button ref=${shield} type="button" class="rail-button" aria-label="How isolation works" data-help="How isolation works"
          onClick=${() => setShowIsolation(!showIsolation)}>
        <${Icon} name="shield.lefthalf.filled" size=${15} />
      </button>
      ${showIsolation ? html`<${Popover} anchor=${shield} arrowEdge="trailing" onClose=${() => setShowIsolation(false)}><${IsolationNotes} /><//>` : null}
    </div>
    <div class="rail-logo" data-help=${`GBox ${state.version || ""}`}><${LogoTile} size=${28} /></div>
  </div>`;
}

function RailItem({ box, index }) {
  const state = store.state;
  const locked = store.isLocked(box);
  const selected = state.selection === box.id;
  const running = store.isRunning(box);
  const hex = box.colorHex;
  const suite = suiteInfo[box.kind];
  // With both kinds of box on the rail, each carries its suite's mark. Counted over
  // the boxes you can see, so a hidden box never gives itself away through the others.
  const mixed = store.visibleBoxes.some(other => other.kind !== "claude");
  const go = tab => () => { store.select(box.id); store.setTab(box.id, tab); };

  let badge = null;
  if (locked) {
    badge = html`<span class="rail-badge lock"><${Icon} name="lock.fill" size=${9.5} /></span>`;
  } else if (store.audit(box).some(item => item.state === "fail")) {
    badge = html`<span class="rail-badge alert" data-help="Isolation needs attention"><${Icon} name="exclamationmark" size=${10} /></span>`;
  } else if (store.isLaunching(box)) {
    badge = html`<span class="rail-badge busy"><${Spinner} mini /></span>`;
  } else if (running) {
    badge = html`<span class="rail-badge open" data-help="Desktop app is open"><span /></span>`;
  }

  const menu = event => contextMenu(event, locked ? [
    { title: "Unlock…", action: () => store.select(box.id) },
  ] : [
    { title: "Chat", action: go("chat") },
    { title: "Code", action: go("code") },
    { title: suite.webName, action: go("web") },
    { title: "Overview", action: go("overview") },
    "divider",
    { title: running ? "Switch to Desktop App" : "Open Desktop App", action: () => store.do("open", { id: box.id }) },
    { title: `Open in ${words.terminal}`, action: () => openInTerminal(box) },
    "divider",
    { title: "Edit…", action: () => store.set({ editor: { mode: "edit", box } }) },
    { title: "Delete…", action: () => store.set({ pendingDelete: box }), disabled: running },
  ]);

  return html`<button type="button" class=${cls("rail-item", { selected, locked })} aria-label=${locked ? `${box.name}, locked` : box.name}
      aria-current=${selected ? "true" : null}
      data-help=${`${box.name} · ${suite.name}` + (index < 9 ? `  ${jumpKey(index + 1)}` : "")}
      onClick=${() => store.select(box.id)} onContextMenu=${menu}>
    <span class="rail-tile-slot">
      <span class="rail-tile" style=${{ boxShadow: selected ? `0 3px 24px ${rgba(hex, 0.55)}` : null }}>
        <${BoxAvatar} box=${box} size=${40} quiet=${!selected} />
      </span>
      ${badge}
      ${mixed ? html`<${SuiteMark} suite=${box.kind} size=${16} dimmed=${locked} class="rail-suite" />` : null}
    </span>
    <span class="rail-name">${box.name}</span>
  </button>`;
}

function RailAdd() {
  return html`<button type="button" class="rail-add" aria-label="New box" data-help=${`New box  ${key("N")}`}
      onClick=${() => store.set({ editor: { mode: "new" } })}>
    <span class="rail-add-tile edge"><${Icon} name="plus" size=${15} /></span>
  </button>`;
}

function IsolationNotes() {
  const section = (title, color, items) => html`<div class="notes-section">
    <div class="notes-title">${title}</div>
    ${items.map(item => html`<div class="notes-item" key=${item}><span class="notes-dot" style=${{ background: color }} /><span>${item}</span></div>`)}
  </div>`;
  return html`<div class="isolation-notes">
    ${section("Separate for every box", "var(--ok)", [
      "Built-in chat: its own cookies, sign-in and site data",
      "Desktop app: its own data folder, sessions and Cowork",
      "Claude Code or Codex: its own settings, memory, skills and history",
      "Connectors and MCP servers: configured per box",
      `${words.terminal} sign-in: kept per box, never in a store boxes share`,
      "Temporary files: a private folder per box",
    ])}
    ${section(`Shared, because it belongs to the ${words.computer}`, "var(--warn)", [
      "Files on disk: a box can open any folder you give it",
      "A project's own .mcp.json, CLAUDE.md or AGENTS.md, if two boxes open that project",
      "The clipboard, your web browser, Git and SSH identity",
    ])}
    ${section("About PINs", "var(--azure)", [
      "A PIN locks a box inside GBox, and can hide it completely",
      `${words.biometric}, if you turn it on for a box, opens it without the PIN`,
      `It doesn't encrypt the box's folder, so it won't stop someone who can browse your ${words.computer}'s files`,
    ])}
    <div class="notes-foot">Each box's Overview runs live isolation checks and flags anything that crosses.</div>
  </div>`;
}

// MARK: Welcome

function WelcomeView() {
  const createBoth = async () => {
    const blank = { suite: "claude", pin: null, hidden: false, touchID: false, glyph: null };
    await store.do("addBox", { name: "Personal", colorHex: "F5A524", ...blank });
    const work = await store.do("addBox", { name: "Work", colorHex: "4C8DFF", ...blank });
    if (work) store.select(work.id);
  };
  return html`<div class="welcome">
    <${Aura} hex=${null} strength=${0.35} />
    <div class="grow" />
    <${LogoTile} size=${84} class="welcome-logo" />
    <div class="welcome-title">One ${words.computer}. Every account in its own box.</div>
    <div class="welcome-text">Each box is a complete Claude or Codex on its own account: chat and code built in,<br />plus the desktop app and the terminal. Nothing crosses between boxes.</div>
    <div class="welcome-buttons">
      <${PrimaryButton} hex="35E0A1" onClick=${createBoth}>Create Work + Personal<//>
      <${OutlineButton} onClick=${() => store.set({ editor: { mode: "new" } })}>Create a custom box<//>
    </div>
    ${store.state.claudeApp ? null : html`<div class="welcome-warning">The Claude desktop app isn't installed. Chat works without it; get it from claude.ai/download for Cowork and Code.</div>`}
    <div class="grow" />
  </div>`;
}

// MARK: Switching boxes

/**
 * A beat of confirmation when the box changes: which account you are in now.
 * It also covers the instant the page underneath is swapped.
 */
function SwitchVeil() {
  const selection = store.state.selection;
  const [shown, setShown] = useState(null);
  const last = useRef(selection);
  const token = useRef(0);
  // Before the page underneath is drawn, so the swap itself is never seen.
  useLayoutEffect(() => {
    const old = last.current;
    last.current = selection;
    if (old == null || selection == null || old === selection) return undefined;
    const box = store.visibleBoxes.find(other => other.id === selection);
    if (!box) return undefined;
    token.current += 1;
    const mine = token.current;
    setShown({ box, token: mine });
    const timer = setTimeout(() => { if (mine === token.current) setShown(null); }, 640);
    return () => clearTimeout(timer);
  }, [selection]);
  if (!shown) return null;
  const { box } = shown, hex = box.colorHex;
  return html`<div class="veil" key=${shown.token}>
    <div class="veil-light" style=${{ background: `radial-gradient(circle 320px at center, ${rgba(hex, 0.22)}, ${rgba(hex, 0)})` }} />
    <div class="veil-who">
      <${BoxAvatar} box=${box} size=${76} style=${{ boxShadow: `0 6px 48px ${rgba(hex, 0.5)}` }} />
      <div class="veil-name">${box.name}</div>
    </div>
  </div>`;
}

// MARK: Launch

/** The mark draws itself, the name settles in, and the app opens underneath. */
function IntroView({ done }) {
  const [draw, setDraw] = useState(0);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const start = performance.now(), ease = bezier(0.42, 0, 0.58, 1);
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / 800);
      setDraw(ease(t));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    const leave = setTimeout(() => setLeaving(true), 1350);
    const finish = setTimeout(done, 1700);
    return () => { cancelAnimationFrame(frame); clearTimeout(leave); clearTimeout(finish); };
  }, []);
  return html`<div class=${cls("intro", { leaving })}>
    <div class="intro-light" />
    <div class="intro-stack">
      <div class="intro-tile edge"><${GLogo} draw=${draw} /></div>
      <div class="intro-word">GBox</div>
    </div>
  </div>`;
}
