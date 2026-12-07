// BoxPane.swift: everything for one unlocked box. Built-in Chat and Code, the suite's website, and the box's overview.
import { html, cls, hexCSS, rgba, useObservable, useLayoutEffect, useRef, useState } from "../lib.js";
import { store } from "../store.js";
import { Icon, SuiteMark, TextLink, Hairline, suiteInfo } from "../components.js";
import { key } from "../platform.js";
import { EnginePane } from "../engineview/index.js";
import { authFor, cancelEngineSignIn } from "./engines.js";
import { chat, ChatView, ChatNavButtons, inkStyle } from "./chatview.js";
import { openExternal } from "./core.js";
import { DetailView } from "./detailview.js";

/** BoxTab.engineMode */
export function engineMode(tab) { return tab === "chat" || tab === "code" ? tab : null; }

export function BoxPane({ box }) {
  return html`<${PaneBody} box=${box} controller=${chat.controller(box)} auth=${authFor(box)} tab=${store.tab(box)} />`;
}

function PaneBody({ box, controller, auth, tab }) {
  useObservable(controller);
  useObservable(auth);
  const web = tab === "web";
  const hex = box.colorHex, tint = hexCSS(hex);
  const suite = suiteInfo[box.kind];
  // On claude.ai, the strip takes the page's own colour so GBox and Claude read as one surface.
  const surface = web ? (controller.pageColor || "var(--bg)") : "var(--bg)";
  const light = web && controller.pageIsLight;
  const signingIn = auth.state.kind === "signingIn";
  const mode = engineMode(tab);
  // Which AI this box runs, once you have both kinds side by side.
  const mixed = store.visibleBoxes.some(other => other.kind !== "claude");

  return html`<div class=${cls("pane", { web, light })} style=${{ "--tint": tint, "--surface": surface, ...inkStyle(light) }}>
    <div class="pane-backdrop">
      ${web ? null : html`<div class="pane-light" style=${{ background: `linear-gradient(to bottom, ${rgba(hex, 0.085)}, ${rgba(hex, 0.02)} 50%, ${rgba(hex, 0)})` }} />`}
      ${web && controller.pageSideColor && controller.pageSplit > 0
        ? html`<div class="pane-side" style=${{ background: controller.pageSideColor, width: controller.pageSplit + "px" }} />` : null}
    </div>
    <div class="pane-bar" data-tauri-drag-region>
      <div class="pane-who" data-tauri-drag-region>
        <span class="pane-dot" data-tauri-drag-region style=${{ background: tint, boxShadow: `0 0 8px ${rgba(hex, 0.8)}` }} />
        <span class="pane-name" data-tauri-drag-region>${box.name}</span>
        ${mixed ? html`<span class="pane-suite" data-tauri-drag-region>
          <${SuiteMark} suite=${box.kind} size=${10.5} plate=${false} style=${{ color: "var(--ink-primary)", opacity: 0.94 }} />
          <span class="pane-suite-name" data-tauri-drag-region>${suite.name}</span>
        </span>` : null}
      </div>
      ${web ? html`<div class="pane-nav arriving"><${ChatNavButtons} controller=${controller} /></div>` : null}
      <div class="pane-space" data-tauri-drag-region />
      <${TabSwitch} selection=${tab} onSelect=${next => store.setTab(box.id, next)} site=${suite.webName} />
    </div>
    ${web ? null : html`<${Hairline} />`}
    ${web && signingIn ? html`<div class="pane-signin">
      <${Icon} name="person.crop.circle.badge.checkmark" size=${16} style=${{ color: tint }} />
      <span class="strong">${box.kind === "codex" ? `Sign in to ChatGPT for ${box.name} on this page.` : `Approve Claude for ${box.name} on this page.`}</span>
      <span class="soft">You'll be taken back to GBox's chat automatically.</span>
      <span class="grow" />
      ${box.kind === "codex" && auth.signInURL ? html`<${TextLink} onClick=${() => openExternal(auth.signInURL)}
        data-help="Opens this sign-in in your default browser. Check it is the account you want for this box.">Use my browser instead<//>` : null}
      <${TextLink} onClick=${() => cancelEngineSignIn(box)}>Cancel<//>
    </div>` : null}
    <div class="pane-pages">
      <${ChatView} controller=${controller} box=${box} quiet=${signingIn} shown=${web} />
      ${mode ? html`<div class="pane-page arriving" key=${mode}><${EnginePane} box=${box} mode=${mode} /></div>`
        : tab === "overview" ? html`<div class="pane-page arriving" key="overview"><${DetailView} box=${box} /></div>` : null}
    </div>
  </div>`;
}

function TabSwitch({ selection, onSelect, site = "claude.ai" }) {
  const strip = useRef(null);
  const [pill, setPill] = useState(null);
  const tabs = [
    ["chat", "Chat", "bubble.left.fill", key("1")],
    ["code", "Code", "chevron.left.forwardslash.chevron.right", key("2")],
    ["web", site, "globe", key("3")],
    ["overview", "Overview", "square.grid.2x2.fill", key("4")],
  ];
  // One pill, which slides to the tab you pick.
  useLayoutEffect(() => {
    const active = strip.current?.querySelector(".tab.active");
    if (!active) return;
    const next = { left: active.offsetLeft, width: active.offsetWidth };
    setPill(now => (now && now.left === next.left && now.width === next.width) ? now : { ...next, moved: !!now });
  });
  return html`<div ref=${strip} class="tab-switch" role="tablist">
    ${pill ? html`<span class=${cls("tab-pill", { moved: pill.moved })} style=${{ transform: `translateX(${pill.left}px)`, width: pill.width + "px" }} />` : null}
    ${tabs.map(([tab, title, symbol, shortcut]) => html`<button type="button" key=${tab} role="tab" aria-selected=${selection === tab ? "true" : "false"}
        class=${cls("tab", { active: selection === tab })} data-help=${`${title}  ${shortcut}`} onClick=${() => onSelect(tab)}>
      <${Icon} name=${symbol} size=${12} class="tab-icon" />
      <span class="tab-title">${title}</span>
    </button>`)}
  </div>`;
}
