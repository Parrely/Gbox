// EngineHeader (EngineView.swift): the slim bar above a conversation, with the sidebar toggle, what the
// conversation is about, and for Code the folder it works in. Also GitInfo and FolderPicker.
import { html, cls, baseName, useEffect, useState, useObservable } from "../lib.js";
import { Icon } from "../components.js";
import { words, key, tilde } from "../platform.js";
import { call } from "../bridge.js";
import { store } from "../store.js";
import { MenuButton } from "./frame-menu.js";
import { Sym, tintStyle, help, copyText } from "./frame-parts.js";

export const GitInfo = {
  /**
   * The checked-out branch of a folder, read from its .git folder (the core looks in the folder and up to
   * twelve folders above it). Null when it isn't a repository. A commit that is checked out by itself comes
   * back as its first seven characters.
   * @returns {Promise<string|null>}
   */
  branch(folder) {
    if (!folder) return Promise.resolve(null);
    return call("frame.gitBranch", { folder }).then(branch => branch || null, () => null);
  },
};

export const FolderPicker = {
  /** Asks for one folder with the system's own picker ("Use this folder") and hands it to `done`. Nothing happens on Cancel. */
  pick(done) {
    return call("frame.pickFolder").then(path => { if (path) done(path); }, error => console.warn("folder picker", error));
  },
};

/** The folder's branch, asked again whenever the folder changes, a turn ends or the window comes back to the front. */
function useBranch(folder, busy) {
  const [found, setFound] = useState({ folder: null, branch: null });
  useEffect(() => {
    if (!folder) return undefined;
    let live = true;
    const ask = () => GitInfo.branch(folder).then(branch => { if (live) setFound({ folder, branch }); });
    ask();
    window.addEventListener("focus", ask);
    return () => { live = false; window.removeEventListener("focus", ask); };
  }, [folder, busy]);
  return found.folder === folder ? found.branch : null;
}

export function EngineHeader({ box, mode, session, showSidebar, setShowSidebar }) {
  useObservable(session);
  const home = store.state.home;
  const folder = mode === "code" ? session.folder : null;
  const branch = useBranch(folder, session.busy);
  const title = session.title;

  const folderItems = folder ? [
    { title: words.showInFileManager, action: () => call("frame.showInFileManager", { path: folder }).catch(error => console.warn(error)) },
    { title: "Copy path", action: () => copyText(folder) },
    { divider: true },
    ...(session.otherFolders || []).map(other => ({ title: tilde(other, home), action: () => session.setFolder(other) })),
    { title: "Change folder…", action: () => FolderPicker.pick(path => session.setFolder(path)) },
  ] : [];

  return html`<div class="ef-header" style=${tintStyle(box)}>
    <button type="button" class="ef-icon-button" aria-label=${showSidebar ? "Hide conversations" : "Show conversations"}
        onClick=${() => setShowSidebar(!showSidebar)} ...${help(showSidebar ? "Hide conversations" : "Show conversations")}>
      <${Sym} name="sidebar.left" w=${17} h=${14} size=${19} />
    </button>
    <span class=${cls("ef-header-title", { none: title == null })}>${title ?? (mode === "chat" ? "New chat" : "New session")}</span>
    <span class="ef-grow eight" />
    ${folder ? html`<${MenuButton} class="ef-folder-button" items=${folderItems} menuStyle=${tintStyle(box)} data-menu="folder" ...${help(tilde(folder, home))}>
      <span class="ef-folder-chip">
        <${Sym} name="folder" w=${15.5} h=${13} size=${15.5} />
        <span class="ef-folder-name">${baseName(folder)}</span>
        ${branch ? html`
          <${Sym} name="arrow.triangle.branch" w=${9} h=${12} size=${13} class="ef-folder-branch" />
          <span class="ef-folder-branch mono">${branch}</span>` : null}
      </span>
    <//>` : null}
    ${!session.isEmpty ? html`<button type="button" class="ef-icon-button" aria-label=${mode === "chat" ? "New chat" : "New session"}
        onClick=${() => session.newConversation()} ...${help((mode === "chat" ? "New chat  " : "New session  ") + key("N", { shift: true }))}>
      <${Sym} name="square.and.pencil@regular" w=${16.5} h=${15} size=${17.5} />
    </button>` : null}
  </div>`;
}
