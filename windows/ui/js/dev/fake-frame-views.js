// dev-frame.html loads these in place of js/engineview/conversation.js and previews.js (through an import map)
// until those are ported: just enough of Conversation to put the real Composer where the Mac app puts it, and
// a panel that stands where PreviewPanel will.
import { html, createContext, useContext, useObservable, hexCSS } from "../lib.js";
import { suiteInfo } from "../components.js";
import { tilde } from "../platform.js";
import { store } from "../store.js";
import { Composer } from "../engineview/composer.js";

export const ShowPreview = createContext(target => console.info("open", target));

const margin = 34;
const wrap = { maxWidth: 780 + margin * 2 + "px", width: "100%", margin: "0 auto", minHeight: 0, display: "flex", flexDirection: "column" };

export function Conversation({ box, mode, session }) {
  useObservable(session);
  const showPreview = useContext(ShowPreview);
  if (session.isEmpty) {
    return html`<div style=${wrap}>
      <div style=${{ flex: 1 }} />
      <div style=${{ padding: `0 ${margin}px 28px`, textAlign: "center" }}>
        <div style=${{ fontSize: "32px", lineHeight: "38px", fontWeight: 600, letterSpacing: "-0.8px",
                       background: "linear-gradient(to bottom, #F5F5F7, rgba(245, 245, 247, 0.68))", WebkitBackgroundClip: "text", color: "transparent" }}>
          ${mode === "chat" ? "What can I help with?" : "What are we building?"}</div>
        <div style=${{ marginTop: "8px", fontSize: "13.5px", lineHeight: "16px", color: "var(--dim)" }}>
          ${mode === "chat" ? `${suiteInfo[box.kind].name} in ${box.name}, with this box's tools and MCP servers.`
                            : `${suiteInfo[box.kind].engineName} in ${tilde(session.folder, store.state.home)}`}</div>
      </div>
      <div style=${{ padding: `0 ${margin}px` }}><${Composer} box=${box} mode=${mode} session=${session} /></div>
      <div style=${{ flex: 2 }} />
    </div>`;
  }
  return html`<div style=${wrap}>
    <div class="selectable" style=${{ flex: 1, minHeight: 0, overflow: "auto", padding: `10px ${margin}px 14px`, display: "flex", flexDirection: "column", gap: "14px" }}>
      ${session.items.map(item => item.kind === "user"
        ? html`<div key=${item.id} style=${{ alignSelf: "flex-end", padding: "10px 14px", borderRadius: "17px", background: "rgba(255,255,255,0.085)", fontSize: "14px", lineHeight: "17px" }}>${item.text}</div>`
        : item.kind === "assistant" ? html`<div key=${item.id} style=${{ fontSize: "14px", lineHeight: "21px" }}>${item.text}</div>`
        : item.kind === "media" ? html`<div key=${item.id} style=${{ alignSelf: "flex-end", color: "var(--dim)", fontSize: "12px" }}>${item.media.map(one => one.name).join(", ")}</div>` : null)}
      ${session.busy ? html`<div style=${{ color: "var(--dim)", fontSize: "12.5px" }}>Thinking…</div>` : null}
      ${!session.busy ? html`<button type="button" style=${{ alignSelf: "flex-start", color: "var(--faint)", fontSize: "12px" }}
          onClick=${() => showPreview({ type: "file", path: (session.mode === "code" ? session.folder : "/tmp") + "/preview.html" })}>(stand-in) open a preview</button>` : null}
    </div>
    <div style=${{ padding: `0 ${margin}px 16px` }}><${Composer} box=${box} mode=${mode} session=${session} /></div>
  </div>`;
}

export function PreviewPanel({ target, tint, version, close }) {
  return html`<div style=${{ display: "flex", flexDirection: "column", minWidth: 0 }}>
    <div style=${{ display: "flex", alignItems: "center", gap: "9px", height: "44px", padding: "0 8px 0 13px", borderBottom: "1px solid var(--line)" }}>
      <span style=${{ width: "8px", height: "8px", borderRadius: "50%", background: hexCSS(tint) }} />
      <span style=${{ fontSize: "12.5px", fontWeight: 600 }}>${String(target.path || target.url).split(/[\\/]/).pop()}</span>
      <span style=${{ color: "var(--faint)", fontSize: "11px" }}>stand-in · version ${version}</span>
      <span style=${{ flex: 1 }} />
      <button type="button" style=${{ color: "var(--dim)", padding: "4px 8px" }} onClick=${close}>Close</button>
    </div>
    <div style=${{ flex: 1, background: "#111113" }} />
  </div>`;
}
