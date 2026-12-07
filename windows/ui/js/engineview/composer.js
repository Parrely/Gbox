// Composer (EngineView.swift, "Composer"): the message box, with attachments, the slash-command and @file
// menus, the model / effort, permission-mode and MCP chips, the usage ring, and the send and stop buttons.
// Also Suggestion, SuggestionMenu, AttachmentChip and Chip.
import { html, cls, shade, inkOn, hexCSS, useEffect, useLayoutEffect, useRef, useState, useObservable } from "../lib.js";
import { Icon, suiteInfo } from "../components.js";
import { isMac, commandDown } from "../platform.js";
import { call } from "../bridge.js";
import { CodexModes } from "../engine/index.js";
import { MenuButton, Popover } from "./frame-menu.js";
import { Sym, Clip, tintStyle, help, capitalized } from "./frame-parts.js";
import { Attachment, useDropTarget } from "./frame-attachment.js";
import { UsagePanel } from "./usage.js";
import { MCPPanel } from "./mcp.js";

const efforts = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const effortName = level => efforts[level] ?? capitalized(level);

/** What is being typed after an "@" at the end of the message, if anything. */
function mentionIn(draft) {
  const last = draft.split(/[ \n]/).pop();
  return last.startsWith("@") ? last.slice(1) : null;
}
const isFolderHit = hit => hit.endsWith("/") || hit.endsWith("\\");

/** session.modeChoices as [{ value, name }], whether the model keeps pairs or objects. */
function modeChoices(session) {
  return (session.modeChoices || []).map(choice => Array.isArray(choice) ? { value: choice[0], name: choice[1] } : choice);
}

export function Composer({ box, mode, session }) {
  useObservable(session);
  const [draft, setDraft] = useState("");
  const [showMCP, setShowMCP] = useState(false);
  const [showUsage, setShowUsage] = useState(false);
  const [attachments, setAttachments] = useState([]);
  const [pick, setPick] = useState(0);
  const [fileHits, setFileHits] = useState([]);
  const [dismissed, setDismissed] = useState(false);
  const [focused, setFocused] = useState(false);
  const root = useRef(null), field = useRef(null), mcpChip = useRef(null), ring = useRef(null);
  // What the asynchronous parts (reading a picture, the engine's file suggestions) see when they come back.
  const now = useRef({});
  now.current = { draft, attachments };

  const canSend = draft.trim() !== "" || attachments.length > 0;
  const mention = mentionIn(draft);

  /** @type {{id:string, title:string, hint:string, detail:string, symbol:string|null}[]} Suggestion */
  let suggestions = [];
  if (!dismissed) {
    const commands = session.commandMatches(draft) || [];
    if (commands.length) {
      suggestions = commands.map(command => ({ id: "/" + command.name, title: "/" + command.name, hint: command.hint, detail: command.detail, symbol: null }));
    } else if (mention !== null) {
      suggestions = fileHits.map(hit => ({ id: "@" + hit, title: hit, hint: "", detail: "", symbol: isFolderHit(hit) ? "folder" : "doc" }));
    }
  }

  const focus = () => field.current?.focus({ preventScroll: true });
  const setList = next => { now.current.attachments = next; setAttachments(next); };

  // .onChange(of: draft). Before the next key is heard, so an arrow pressed right after a letter still moves.
  const firstDraft = useRef(true);
  useLayoutEffect(() => {
    if (firstDraft.current) { firstDraft.current = false; return; }
    setPick(0);
    setDismissed(false);
    const query = mentionIn(draft);
    if (query !== null) {
      Promise.resolve(session.suggestFiles(query)).then(hits => {
        if (mentionIn(now.current.draft) === query) setFileHits((hits || []).slice(0, 30));
      }, () => {});
    } else {
      setFileHits(old => (old.length ? [] : old));
    }
  }, [draft]);

  // The box grows with what is typed, one line to ten (.lineLimit(1...10)).
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = Math.min(element.scrollHeight, 180) + "px";
  }, [draft]);

  // .onAppear { focused = true }
  useEffect(() => { const timer = setTimeout(focus, 0); return () => clearTimeout(timer); }, []);

  const send = () => {
    if (!canSend) return;
    session.send(draft, attachments);
    setDraft("");
    setList([]);
  };

  /** Files, as the core names them: [{ path, isDirectory }]. */
  const attach = async entries => {
    focus();
    for (const entry of entries) {
      const full = () => now.current.attachments.some(one => one.path !== null && one.path === entry.path) || now.current.attachments.length >= 12;
      if (full()) continue;
      const made = await Attachment.file(entry);
      if (full()) continue;
      setList([...now.current.attachments, made]);
    }
  };

  const chooseFiles = event => {
    // NSOpenPanel: files, and in Code folders too; several at once. Windows has one dialog for files and
    // another for folders, so in Code a Shift-click asks for folders there.
    const folders = mode === "code" && !isMac && event?.shiftKey;
    call("frame.pickFiles", { directories: mode === "code", kind: folders ? "folders" : "files" }).then(entries => { if (entries?.length) attach(entries); else focus(); }, () => focus());
  };

  /** Files or a picture on the clipboard become attachments; plain text pastes as usual. */
  const pasteAttachments = async (text, files) => {
    let entries = [];
    try { entries = (await call("frame.clipboardFiles")) || []; } catch { entries = []; }
    if (entries.length) { attach(entries); return; }
    const image = files.find(file => file.type.startsWith("image/"));
    if (!text && image) {
      const made = await Attachment.picture(image, "Pasted image");
      if (made) { setList([...now.current.attachments, made]); return; }
    }
    if (text) { focus(); document.execCommand("insertText", false, text); }
  };
  const onPaste = event => {
    const data = event.clipboardData;
    if (!data || !Array.from(data.types || []).includes("Files")) return;
    // Something other than text is on the clipboard. Whether it is files is the core's to say, so the paste
    // is taken over here; if it turns out to be neither files nor a lone picture the text goes in after all.
    event.preventDefault();
    pasteAttachments(data.getData("text/plain"), Array.from(data.files || []));
  };

  /** Puts the highlighted suggestion into the message. A command that needs nothing more is sent at once. */
  const accept = (row, sendNow) => {
    if (row.id.startsWith("/")) {
      if (sendNow && row.hint === "") {
        setDraft("");
        session.send(row.title, []);
      } else {
        setDraft(row.title + " ");
      }
    } else if (mention !== null) {
      setDraft(draft.slice(0, draft.length - mention.length) + row.title + (isFolderHit(row.title) ? "" : " "));
    }
    setPick(0);
    focus();
  };

  /** Keys the message box doesn't handle itself: moving through suggestions, sending, and new lines. */
  const onKeyDown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    const rows = suggestions;
    if (rows.length && !event.metaKey && !event.altKey && !event.ctrlKey) {
      const at = Math.min(pick, rows.length - 1);
      let handled = true;
      switch (event.key) {
        case "ArrowDown": setPick(Math.min(pick + 1, rows.length - 1)); break;
        case "ArrowUp": setPick(Math.max(pick - 1, 0)); break;
        case "Tab": accept(rows[at], false); break;
        case "Enter": accept(rows[at], true); break;
        case "Escape": setDismissed(true); break;
        default: handled = false;
      }
      if (handled) { event.preventDefault(); event.stopPropagation(); return; }
    }
    if (event.key !== "Enter") return;
    if (commandDown(event)) return;   // the app's own shortcut
    if (event.shiftKey) return;       // a new line, typed by the box itself
    event.preventDefault();
    if (event.altKey || event.ctrlKey) document.execCommand("insertText", false, "\n");   // ⌥⏎, and ⌃⏎ on a Mac
    else send();
  };

  const dropping = useDropTarget(root, {
    accepts: () => true,
    onDrop: items => { if (items.length) attach(items); },
  });

  // The chips.
  const models = session.modelMenu || [];
  const current = models.find(choice => session.isCurrent(choice));
  const levels = session.effortLevels || [];
  const modelItems = models.map(choice => ({ title: choice.name, checked: choice === current, action: () => session.chooseModel(choice.value) }));
  if (levels.length) {
    modelItems.push({ divider: true }, {
      title: "Effort",
      submenu: levels.map(level => ({ title: effortName(level), checked: session.effort === level, action: () => session.chooseEffort(level) })),
    });
  }
  const modes = modeChoices(session);
  const modeItems = modes.map(choice => ({ title: choice.name, checked: choice.value === session.permissionMode, action: () => session.choosePermissionMode(choice.value) }));
  const modeSymbol = ["auto", CodexModes.full].includes(session.permissionMode) ? "bolt"
    : (session.permissionMode === CodexModes.readOnly ? "eye" : "hand.raised");

  const servers = session.servers || [];
  const mcpLabel = servers.length === 0 ? "MCP" : `MCP · ${servers.length}`;
  let mcpDot = null;
  if (servers.length) {
    if (servers.some(server => server.status === "failed")) mcpDot = "var(--danger)";
    else if (servers.some(server => server.status === "needs-auth")) mcpDot = "var(--warn)";
    else mcpDot = servers.some(server => server.status === "connected") ? "var(--ok)" : "var(--faint)";
  }

  const limits = session.limits || [];
  const used = limits.length ? limits[0].percent / 100 : session.contextUsed;
  const keepKeyboard = event => event.preventDefault();   // a press on a button doesn't take the keyboard from the box

  return html`<div ref=${root} class=${cls("ef-composer edge", { focused, dropping })} style=${tintStyle(box)}
      onMouseDown=${event => {
        // A press on the box's own background leaves the keyboard where it is, as on the Mac.
        if (event.target === event.currentTarget || event.target.classList?.contains("ef-composer-tools") || event.target.classList?.contains("ef-grow")) event.preventDefault();
      }}>
    ${suggestions.length ? html`<${SuggestionMenu} rows=${suggestions} selected=${Math.min(pick, suggestions.length - 1)} onPick=${row => accept(row, true)} />` : null}
    ${attachments.length ? html`<div class="ef-attachments no-scrollbar">
      ${attachments.map(attachment => html`<${AttachmentChip} key=${attachment.id} attachment=${attachment}
        remove=${() => setList(now.current.attachments.filter(one => one.id !== attachment.id))} />`)}
    </div>` : null}
    <textarea ref=${field} class="ef-composer-field selectable" rows="1" spellcheck=${true}
      placeholder=${mode === "chat" ? `Message ${suiteInfo[box.kind].name}` : "Describe what to build or fix"}
      aria-label=${mode === "chat" ? `Message ${suiteInfo[box.kind].name}` : "Describe what to build or fix"}
      value=${draft} onInput=${event => { now.current.draft = event.target.value; setDraft(event.target.value); }}
      onKeyDown=${onKeyDown} onPaste=${onPaste} onFocus=${() => setFocused(true)} onBlur=${() => setFocused(false)} />
    <div class="ef-composer-tools">
      <button type="button" class="ef-attach" aria-label="Attach files" onMouseDown=${keepKeyboard} onClick=${chooseFiles}
          ...${help(mode === "code" && !isMac ? "Attach images or files  ·  Shift-click for a folder  ·  or paste or drop them" : "Attach images or files  ·  you can also paste or drop them")}>
        <${Icon} name="paperclip" size=${15.5} />
      </button>
      ${(session.models || []).length ? html`<${MenuButton} class="ef-chip-button" items=${modelItems} menuStyle=${tintStyle(box)} data-menu="model"
          ...${help("Model and effort for this conversation")}>
        <${Chip} symbol="sparkle" text=${session.currentModelName} note=${session.effort ? effortName(session.effort) : null} />
      <//>` : null}
      <${MenuButton} class="ef-chip-button" items=${modeItems} menuStyle=${tintStyle(box)} data-menu="mode"
          ...${help(box.kind === "codex" ? "Read only: looks, never changes. Auto: works in this folder, asks before reaching outside it. Full access: never asks."
                                         : "How much Claude may do without asking")}>
        <${Chip} symbol=${modeSymbol} text=${modes.find(choice => choice.value === session.permissionMode)?.name ?? "Ask before acting"} />
      <//>
      <button ref=${mcpChip} type="button" class="ef-chip-button" data-menu="mcp" aria-expanded=${showMCP ? "true" : "false"}
          onMouseDown=${keepKeyboard} onClick=${() => setShowMCP(!showMCP)} ...${help(showMCP ? null : "MCP servers in this box")}>
        <${Chip} symbol="puzzlepiece.extension" text=${mcpLabel} dot=${mcpDot} />
      </button>
      <${Popover} open=${showMCP} anchor=${mcpChip} onClose=${() => setShowMCP(false)} arrowEdge="top">
        <${MCPPanel} box=${box} session=${session} />
      <//>
      <span class="ef-grow four" />
      ${used != null ? html`<button ref=${ring} type="button" class="ef-ring" data-menu="usage" aria-label="Plan usage and conversation memory"
          aria-expanded=${showUsage ? "true" : "false"} onMouseDown=${keepKeyboard}
          onClick=${() => { session.askUsage(); setShowUsage(!showUsage); }} ...${help(showUsage ? null : "Plan usage and conversation memory")}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <circle cx="8" cy="8" r="7" fill="none" stroke="rgba(255, 255, 255, 0.12)" stroke-width="2" />
          <circle cx="8" cy="8" r="7" fill="none" stroke=${used > 0.85 ? "var(--warn)" : "var(--tint)"} stroke-width="2" stroke-linecap="round"
            pathLength="1" stroke-dasharray=${`${Math.min(1, Math.max(0.03, used))} 1`} transform="rotate(-90 8 8)" />
        </svg>
      </button>
      <${Popover} open=${showUsage} anchor=${ring} onClose=${() => setShowUsage(false)} arrowEdge="top">
        <${UsagePanel} box=${box} session=${session} />
      <//>` : null}
      ${session.busy ? html`<button type="button" class="ef-stop" aria-label="Stop" onMouseDown=${keepKeyboard} onClick=${() => session.interrupt()} ...${help("Stop")}>
        <${Icon} name="stop.fill" size=${12.5} />
      </button>` : null}
      <button type="button" class=${cls("ef-send", { on: canSend })} aria-label="Send" disabled=${!canSend} onMouseDown=${keepKeyboard} onClick=${send}
          style=${{ "--send-top": shade(box.colorHex, 0.14), "--send-mid": hexCSS(box.colorHex), "--send-foot": shade(box.colorHex, -0.14), "--send-ink": inkOn(box.colorHex) }}
          ...${help(isMac ? "Send  ⏎   ·   New line  ⌥⏎" : "Send  Enter   ·   New line  Shift+Enter")}>
        <span class="ef-send-fill" aria-hidden="true" />
        <${Icon} name="arrow.up" size=${14.5} />
      </button>
    </div>
  </div>`;
}

/** Slash commands or files, floating just above the message box. */
export function SuggestionMenu({ rows, selected, onPick }) {
  const visible = 7;
  const first = Math.max(0, Math.min(selected - Math.trunc(visible / 2), rows.length - visible));
  const shown = rows.slice(first, first + visible);
  return html`<div class="ef-suggest edge" role="listbox" onMouseDown=${event => event.preventDefault()}>
    ${shown.map(row => html`<button type="button" key=${row.id} role="option" aria-selected=${row.id === rows[selected].id ? "true" : "false"}
        class=${cls("ef-suggest-row", { selected: row.id === rows[selected].id })} onClick=${() => onPick(row)}>
      ${row.symbol ? html`<${Sym} name=${row.symbol} w=${16} h=${14} size=${14.5} class="ef-suggest-symbol" />` : null}
      <${Clip} text=${row.title} mode="head" class="ef-suggest-title" />
      ${row.hint ? html`<span class="ef-suggest-hint">${row.hint}</span>` : null}
      <span class="ef-grow eight" />
      <span class="ef-suggest-detail">${row.detail}</span>
    </button>`)}
    ${rows.length > visible ? html`<div class="ef-suggest-foot">${isMac
      ? `${selected + 1} of ${rows.length}   ·   ↑↓ to move   ⇥ to fill in   ⏎ to run`
      : `${selected + 1} of ${rows.length}   ·   ↑↓ to move   Tab to fill in   Enter to run`}</div>` : null}
  </div>`;
}

/** An attachment waiting in the message box: a thumbnail for a picture, a named chip for a file. */
export function AttachmentChip({ attachment, remove }) {
  return html`<div class=${cls("ef-attachment edge", { picture: !!attachment.thumbnail })} ...${help(attachment.path ?? attachment.name)}>
    ${attachment.thumbnail
      ? html`<img src=${attachment.thumbnail} alt=${attachment.name} draggable=${false} />`
      : html`<div class="ef-attachment-file">
          <${Sym} name=${attachment.isDirectory ? "folder" : "doc"} w=${attachment.isDirectory ? 16 : 12} h=${14} size=${16} class="ef-attachment-symbol" />
          <${Clip} text=${attachment.name} mode="middle" class="ef-attachment-name" />
        </div>`}
    <button type="button" class="ef-attachment-remove" aria-label="Remove" onMouseDown=${event => event.preventDefault()}
        onClick=${event => { event.stopPropagation(); remove(); }} ...${help("Remove")}>
      <${Icon} name="xmark" size=${9} />
    </button>
  </div>`;
}

// What each chip's symbol takes up on the Mac, and how large the stand-in is drawn to look the same size.
const chipSymbols = {
  "sparkle": { w: 12, size: 13 },
  "hand.raised": { w: 12.5, size: 14 },
  "bolt": { w: 9.5, size: 14 },
  "eye": { w: 15.5, size: 15.5 },
  "puzzlepiece.extension": { w: 16.5, size: 15 },
  "folder": { w: 15.5, size: 15.5 },
};

/** The small capsule a menu or panel hangs from: a symbol, a name, and sometimes a quieter note or a dot. */
export function Chip({ symbol, text, note, dot }) {
  const look = chipSymbols[symbol] || { w: 12, size: 13 };
  return html`<span class="ef-chip">
    <${Sym} name=${symbol} w=${look.w} h=${13} size=${look.size} />
    <span class="ef-chip-text">${text}</span>
    ${note ? html`<span class="ef-chip-note">${note}</span>` : null}
    ${dot ? html`<span class="ef-chip-dot" style=${{ background: dot }} />` : null}
  </span>`;
}
