// EngineSidebar (EngineView.swift, "Sidebar"): New chat, for Code the folder, Recents, and the account this
// box's engine is signed in to. Also SidebarButton and RecentRow.
import { html, cls, baseName, useEffect, useLayoutEffect, useRef, useState, useObservable } from "../lib.js";
import { Hairline, suiteInfo } from "../components.js";
import { tilde } from "../platform.js";
import { store } from "../store.js";
import { hub } from "../engine/index.js";
import { MenuButton } from "./frame-menu.js";
import { Sym, Clip, tintStyle, help, settle, relativeNamed } from "./frame-parts.js";
import { FolderPicker } from "./header.js";

export function EngineSidebar({ box, mode, session, auth }) {
  useObservable(session);
  useObservable(auth);
  const home = store.state.home;
  const recents = session.recents || [];
  const selected = recents.find(summary => summary.id === session.sessionID) || null;

  // Whatever changed while this was out of sight (an import, say) is listed on return.
  useEffect(() => { session.loadRecents(); }, [session]);

  // One highlight, which slides to the session you open.
  const list = useRef(null);
  const [pill, setPill] = useState(null);   // { top, height, slides }
  const before = useRef(null);
  useLayoutEffect(() => {
    const row = selected ? list.current?.querySelector(`[data-session="${CSS.escape(selected.id)}"]`) : null;
    const next = row ? { top: row.offsetTop, height: row.offsetHeight } : null;
    const old = before.current;
    before.current = next;
    if (!next) { if (old) setPill(null); return; }
    if (old && old.top === next.top && old.height === next.height) return;
    // It slides between rows, and simply appears on the first one.
    setPill({ ...next, slides: !!old });
  }, [selected?.id, recents]);

  const accountName = auth.state?.kind === "signedIn" && auth.state.name ? auth.state.name : "Signed in";
  const accountItems = [{
    title: `Sign ${suiteInfo[box.kind].name} out of this box`,
    action: () => settle(done => auth.signOut(done), () => hub.stop(box.id)),
  }];

  return html`<div class="ef-sidebar" style=${tintStyle(box)}>
    <${SidebarButton} symbol="plus@regular" title=${mode === "chat" ? "New chat" : "New session"} action=${() => session.newConversation()} />
    ${mode === "code" ? html`<${SidebarButton} symbol="folder" title=${session.folder ? baseName(session.folder) : "Choose folder…"} trailing="Change"
      helpText=${session.folder ? tilde(session.folder, home) : ""} action=${() => FolderPicker.pick(path => session.setFolder(path))} />` : null}
    <div class="ef-recents-label eyebrow">Recents</div>
    <div class="ef-recents no-scrollbar">
      <div class="ef-recents-list" ref=${list}>
        ${pill ? html`<div class=${cls("ef-recent-pill edge", { slides: pill.slides })} style=${{ transform: `translateY(${pill.top}px)`, height: pill.height + "px" }} />` : null}
        ${recents.length === 0 ? html`<div class="ef-recents-none">${mode === "chat" ? "Your chats in this box show up here." : "Sessions in this box show up here."}</div>` : null}
        ${recents.map(summary => html`<${RecentRow} key=${summary.id} summary=${summary} selected=${summary === selected}
          showsFolder=${mode === "code"} home=${home} action=${() => session.resume(summary)} />`)}
      </div>
    </div>
    <${Hairline} />
    <${MenuButton} class="ef-account" items=${accountItems} menuStyle=${tintStyle(box)} data-menu="account">
      <${Sym} name="person.crop.circle.fill" w=${16} h=${16} size=${17.25} class="ef-account-symbol" />
      <${Clip} text=${accountName} mode="middle" class="ef-account-name" />
      <span class="ef-grow" />
      <${Sym} name="ellipsis" w=${13} h=${12} size=${15} class="ef-account-more" />
    <//>
  </div>`;
}

export function SidebarButton({ symbol, title, trailing, action, helpText }) {
  return html`<button type="button" class="ef-sidebar-button" onClick=${action} ...${help(helpText)}>
    <span class="ef-sidebar-button-row">
      <${Sym} name=${symbol} w=${18} h=${16} size=${symbol === "folder" ? 17 : 14} class="ef-sidebar-symbol" />
      <span class="ef-sidebar-title">${title}</span>
      <span class="ef-grow four" />
      ${trailing ? html`<span class="ef-sidebar-trailing">${trailing}</span>` : null}
    </span>
  </button>`;
}

export function RecentRow({ summary, selected, showsFolder = false, home, action }) {
  /** Where a Code session lives: its folder, or that it was imported. */
  const place = !showsFolder ? null : summary.imported ? "Imported" : summary.folder ? baseName(summary.folder) : null;
  // Worked out again when the pointer arrives, so "5 minutes ago" is true then.
  const [, freshen] = useState(0);
  const when = relativeNamed(summary.date);
  const tip = showsFolder && summary.folder ? when + "\n" + tilde(summary.folder, home) : when;
  return html`<button type="button" class=${cls("ef-recent", { selected, tall: place != null })} data-session=${summary.id}
      onClick=${action} onMouseEnter=${() => freshen(count => count + 1)} ...${help(tip)}>
    <span class="ef-recent-row">
      <span class="ef-recent-title">${summary.title}</span>
      ${place != null ? html`<span class="ef-recent-place">
        <${Sym} name=${summary.imported ? "square.and.arrow.down" : "folder"} w=${summary.imported ? 9.5 : 12} h=${10} size=${summary.imported ? 12 : 12.5} />
        <${Clip} text=${place} mode="middle" class="ef-recent-place-name" />
      </span>` : null}
    </span>
  </button>`;
}
