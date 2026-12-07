// EngineView.swift, the frame: built-in Chat or Code for one box, running on that box's own engine
// (Claude Code, or Codex). EnginePane, EngineBody and Card are here; the rest of the frame is beside this file:
//   header.js    EngineHeader, GitInfo, FolderPicker
//   sidebar.js   EngineSidebar, SidebarButton, RecentRow
//   composer.js  Composer, SuggestionMenu, AttachmentChip, Chip
//   usage.js     UsagePanel
//   mcp.js       MCPPanel
// The conversation itself (conversation.js) and the preview panel (previews.js) are other files' work.
import { html, cls, hexCSS, useEffect, useRef, useState, Observable, useObservable } from "../lib.js";
import { Icon, PrimaryButton, TextLink, Spinner, suiteInfo } from "../components.js";
import { words, tilde } from "../platform.js";
import { store } from "../store.js";
import { hub } from "../engine/index.js";
import { signInEngine, cancelEngineSignIn } from "../shell/signin.js";
import { Conversation } from "./conversation.js";
import { PreviewPanel } from "./previews.js";
import * as previews from "./previews.js";
import { EngineHeader, FolderPicker, GitInfo } from "./header.js";
import { EngineSidebar } from "./sidebar.js";
import { MCPPanel } from "./mcp.js";
import { Sym, Clip, tintStyle, useSize, usePresence } from "./frame-parts.js";
import { useDropTarget } from "./frame-attachment.js";

export { MCPPanel, GitInfo, FolderPicker };

// `.environment(\.showPreview)`: how anything in a conversation opens a file or page beside it. The key is
// Previews.swift's (ShowPreviewKey), so the context comes from previews.js.
const ShowPreview = previews.ShowPreview || null;

/** @AppStorage("gbox.engineSidebar"): whether the Recents sidebar shows, for every box and both tabs. */
class SidebarSetting extends Observable {
  value = SidebarSetting.read();
  static read() {
    try { return localStorage.getItem("gbox.engineSidebar") !== "false"; } catch { return true; }
  }
  set(next) {
    this.value = !!next;
    try { localStorage.setItem("gbox.engineSidebar", this.value ? "true" : "false"); } catch { /* kept for this run only */ }
    this.emit();
  }
}
const sidebarSetting = new SidebarSetting();

/** Built-in Chat or Code for one box. */
export function EnginePane({ box, mode }) {
  // A different box or tab is a different pane: nothing one was in the middle of carries over.
  return html`<${EngineBody} key=${box.id + "|" + mode} box=${box} mode=${mode} session=${hub.session(box, mode)} auth=${hub.auth(box)} />`;
}

function EngineBody({ box, mode, session, auth }) {
  useObservable(session);
  useObservable(auth);
  useObservable(sidebarSetting);
  const showSidebar = sidebarSetting.value;
  /** Goes up each time a turn ends, so an open preview shows the newest version. */
  const [turnsDone, setTurnsDone] = useState(0);
  const root = useRef(null);
  const space = useSize(root);

  const tint = hexCSS(box.colorHex);
  const previewing = auth.isSignedIn && !session.isEmpty ? (session.preview || null) : null;

  // The preview takes a share of the width. If that leaves too little for the conversation,
  // the Recents sidebar steps aside while the preview is open.
  const panel = previewing == null ? 0 : Math.min(620, Math.max(320, space.width * 0.45));
  const roomForSidebar = previewing == null || space.width - panel - 300 >= 480;

  const showPreview = target => { session.preview = target; session.emit(); };
  const closePreview = () => { session.preview = null; session.emit(); };

  const wasBusy = useRef(session.busy);
  useEffect(() => {
    if (wasBusy.current === session.busy) return;
    wasBusy.current = session.busy;
    if (!session.busy) setTurnsDone(count => count + 1);
  }, [session.busy]);

  // Runs for every box and tab this view is shown for, not just the first.
  useEffect(() => {
    auth.refresh();
    if (auth.isSignedIn) session.warmUp();
  }, [box.id, mode]);

  const authKey = auth.state.kind + "|" + (auth.state.name ?? "");
  const firstAuth = useRef(true);
  useEffect(() => {
    if (firstAuth.current) { firstAuth.current = false; return; }
    if (auth.state.kind === "signedIn") session.warmUp();
  }, [authKey]);

  // The sidebar and the preview slide in from their own sides, and stay drawn while they slide away.
  const side = usePresence(showSidebar && auth.isSignedIn && roomForSidebar);
  const shown = usePresence(previewing != null);
  const last = useRef({ target: null, width: 0 });
  if (previewing != null) last.current = { target: previewing, width: panel };

  let content;
  switch (auth.state.kind) {
    case "checking":
      content = html`<div class="ef-center"><${Spinner} /></div>`;
      break;
    case "noEngine":
      content = html`<div class="ef-center"><${Card} symbol="shippingbox"
          title=${`${suiteInfo[box.kind].engineName} isn't on ${words.thisComputer} yet`}
          detail=${box.kind === "codex"
            ? "GBox runs this box's Chat and Code on Codex, which comes with the ChatGPT desktop app. Install it from chatgpt.com/download, then come back."
            : "GBox runs Chat and Code on Claude Code. Open the Claude desktop app's Code tab once so it downloads, then come back."}>
        <${PrimaryButton} hex=${box.colorHex} onClick=${() => auth.refresh()}>Check again<//>
      <//></div>`;
      break;
    case "signedOut":
    case "signingIn":
      content = html`<div class="ef-center"><${Card} symbol="person.crop.circle.badge.checkmark"
          title=${`Sign in ${suiteInfo[box.kind].name} for ${box.name}`}
          detail=${box.kind === "codex"
            ? "One ChatGPT sign-in powers Chat, Code, the terminal command and the desktop app in this box. It happens inside the box, so only this box's account is used."
            : "One sign-in powers Chat and Code in this box. It happens inside the box, never in your browser, so only this box's account is used."}>
        ${auth.signInProblem && auth.state.kind !== "signingIn"
          ? html`<div class="ef-card-problem selectable">That sign-in didn't go through: ${auth.signInProblem}</div>` : null}
        ${auth.state.kind === "signingIn"
          ? html`<div class="ef-card-waiting">
              <${Spinner} />
              <span>Waiting for you to approve…</span>
              <${TextLink} onClick=${() => cancelEngineSignIn(box)}>Cancel<//>
            </div>`
          : html`<${PrimaryButton} hex=${box.colorHex} onClick=${() => signInEngine(box, mode === "chat" ? "chat" : "code")}>Sign in<//>`}
      <//></div>`;
      break;
    default:
      content = session.folder == null
        ? html`<${ChooseFolder} box=${box} session=${session} />`
        : html`<${Conversation} box=${box} mode=${mode} session=${session} />`;
  }
  if (ShowPreview) content = html`<${ShowPreview.Provider} value=${showPreview}>${content}<//>`;

  return html`<div ref=${root} class="ef-pane" style=${tintStyle(box)}>
    ${side.mounted ? html`<div class=${cls("ef-side-slot", { shown: side.shown })}>
      <${EngineSidebar} box=${box} mode=${mode} session=${session} auth=${auth} />
      <div class="ef-divider" />
    </div>` : null}
    <div class="ef-main">
      ${auth.isSignedIn ? html`<${EngineHeader} box=${box} mode=${mode} session=${session}
        showSidebar=${showSidebar} setShowSidebar=${value => sidebarSetting.set(value)} />` : null}
      <div class="ef-content">${content}</div>
    </div>
    ${shown.mounted && last.current.target ? html`<div class=${cls("ef-preview-slot", { shown: shown.shown })}
        style=${{ "--panel": (previewing != null ? panel : last.current.width) + "px" }}>
      <div class="ef-divider" />
      <div class="ef-preview">
        <${PreviewPanel} target=${previewing ?? last.current.target} tint=${tint} version=${turnsDone} close=${closePreview} box=${box} session=${session} />
      </div>
    </div>` : null}
  </div>`;
}

/** Code with no folder yet: pick one, drop one, or go back to one this box has worked in. */
function ChooseFolder({ box, session }) {
  useObservable(session);
  const root = useRef(null);
  // Only a folder may be dropped here.
  useDropTarget(root, {
    accepts: items => items.some(item => item.isDirectory),
    onDrop: items => {
      const folder = items.find(item => item.isDirectory);
      if (folder) session.setFolder(folder.path);
    },
  });
  const home = store.state.home;
  return html`<div ref=${root} class="ef-center ef-drop-folder">
    <${Card} symbol="folder" title="Choose a folder to work in"
        detail=${`${suiteInfo[box.kind].engineName} reads and edits files in the folder you pick. Drop a folder here, or choose one. You can change it at any time.`}>
      <div class="ef-card-folders">
        <${PrimaryButton} hex=${box.colorHex} onClick=${() => FolderPicker.pick(path => session.setFolder(path))}>Choose folder…<//>
        ${(session.otherFolders || []).slice(0, 4).map(folder => html`<button type="button" class="ef-card-recent" key=${folder} onClick=${() => session.setFolder(folder)}>
          <${Sym} name="clock.arrow.circlepath" w=${13} h=${12} size=${14.5} />
          <${Clip} text=${tilde(folder, home)} mode="head" class="ef-card-recent-path" />
        </button>`)}
      </div>
    <//>
  </div>`;
}

/** The symbol in a tile, a title, a few lines about it, and what to do next. Colours come from the box (--tint). */
function Card({ symbol, title, detail, children }) {
  return html`<div class="ef-card">
    <div class="ef-card-tile"><${Icon} name=${symbol} size=${32} /></div>
    <div class="ef-card-title">${title}</div>
    <div class="ef-card-detail">${detail}</div>
    <div class="ef-card-actions">${children}</div>
  </div>`;
}
