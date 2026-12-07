// EngineView.swift, the conversation: Conversation, FailureLine, Transcript, Elapsed, ActivityRow, TaskCard,
// ItemRow, ReplyRow, DiffView, ThinkingRow, ToolRow and AskCard. Beside this file:
//   rows-logic.js     Segment and the other deciding parts, free of the screen
//   rows-pictures.js  PictureGallery, BuiltStrip, WebPictureTile, FileCard, PictureTile
//   markdown.js       MarkdownView
//   previews.js       what a row can open beside the conversation
// The message box (Composer) is the frame's.
import { html, cls, hexCSS, useEffect, useLayoutEffect, useRef, useState, useObservable } from "../lib.js";
import { Icon, Hairline, Spinner, PrimaryButton, OutlineButton, suiteInfo } from "../components.js";
import { tilde } from "../platform.js";
import { store } from "../store.js";
import { ToolText, Activity } from "../engine/index.js";
import { Composer } from "./composer.js";
import { Clip, help } from "./frame-parts.js";
import { MarkdownView } from "./markdown.js";
import { Built, BuiltChanges, Scope, TileGrid, Paths, scopeOf, noteScope, copyText } from "./previews.js";
import { PictureGallery, BuiltStrip, PictureTile } from "./rows-pictures.js";
import { Segment, elapsedText, diffRows, toolSymbol, taskDone, taskTitle, pickOption, typeAnswer, askAnswers, askUnanswered } from "./rows-logic.js";
import { equatable, sameItems, Sym, useFlash, usePresence } from "./rows-parts.js";
import { useContextMenu } from "./rows-menu.js";

// MARK: Conversation

/** Conversation.margin */
const margin = 34;

export function Conversation({ box, mode, session }) {
  useObservable(session);
  const root = useRef(null);
  const scope = scopeOf(box, session.folder);
  noteScope(scope);

  // .onExitCommand { session.interrupt() }
  useEffect(() => {
    const keys = event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const element = root.current;
      if (!element || !element.isConnected) return;
      const at = event.target;
      if (at && at !== document.body && at !== document.documentElement && !element.contains(at)) return;
      session.interrupt();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [session]);

  const steps = session.steps || [];
  const ask = (session.asks || [])[0] || null;
  const failure = session.failure ?? null;
  const tint = hexCSS(box.colorHex);

  let body;
  if (session.isEmpty) {
    body = html`
      <div class="er-spring" />
      <div class="er-hello">
        <div class="er-hello-title">${mode === "chat" ? "What can I help with?" : "What are we building?"}</div>
        <${Clip} mode="middle" class="er-hello-line" text=${mode === "chat"
          ? `${suiteInfo[box.kind].name} in ${box.name}, with this box's tools and MCP servers.`
          : `${suiteInfo[box.kind].engineName} in ${session.folder ? Paths.tilde(session.folder, store.state.home) : ""}`} />
      </div>
      <div class="er-inset"><${Composer} box=${box} mode=${mode} session=${session} /></div>
      ${failure != null ? html`<div class="er-inset er-hello-failure"><${FailureLine} text=${failure} /></div>` : null}
      <div class="er-spring two" />`;
  } else {
    body = html`
      <${Transcript} session=${session} tint=${tint} />
      <${Slot} present=${steps.length > 0} class="er-inset" values=${{ steps }}
        draw=${held => html`<${TaskCard} steps=${held.steps} busy=${session.busy} tint=${tint} />`} />
      <${Slot} present=${ask != null} rise class="er-inset" token=${ask?.id} values=${{ ask }}
        draw=${held => html`<${AskCard} key=${held.ask.id} ask=${held.ask} session=${session} hex=${box.colorHex} />`} />
      <div class="er-inset er-foot"><${Composer} box=${box} mode=${mode} session=${session} /></div>`;
  }
  return html`<${Scope.Provider} value=${scope}>
    <div ref=${root} class="er-conversation" style=${{ "--tint": tint }}>${body}</div>
  <//>`;
}

/**
 * Something above the message box that comes and goes over 0.2 s (`.animation(.easeOut(duration: 0.2), …)`):
 * the room it takes opens and closes, it fades, and with `rise` it also slides up from the bottom edge.
 * `draw` draws it from `values`; the last values are kept while it leaves.
 */
function Slot({ present, rise = false, class: extra, token, draw, values }) {
  const held = useRef(values);
  if (present) held.current = values;
  const { mounted, shown } = usePresence(present, 200);
  // A different card in the same place comes up afresh.
  const [fresh, setFresh] = useState(0);
  const last = useRef(token);
  useEffect(() => { if (present && last.current !== token) setFresh(count => count + 1); last.current = token; }, [token, present]);
  if (!mounted) return null;
  return html`<div class=${cls("er-slot", extra, { shown, rise })}>
    <div class="er-slot-inner"><div class=${cls("er-slot-card", { again: fresh > 0 })} key=${fresh}>${draw(held.current)}</div></div>
  </div>`;
}

function FailureLine({ text }) {
  return html`<div class="er-failure">
    <${Icon} name="exclamationmark.triangle.fill" size=${12} class="er-failure-symbol" />
    <span class="er-failure-text">${text}</span>
  </div>`;
}

// MARK: Transcript

/** What changes when the transcript's items do, cheaply: enough to know to follow the end. */
function signature(items) {
  let sum = items.length;
  for (const item of items) {
    sum = (sum * 31 + (item.text ? item.text.length : 0)) | 0;
    const tool = item.tool;
    if (tool) sum = (sum * 31 + (tool.result ? tool.result.length : 0) + (tool.running ? 7 : 0) + (tool.input ? tool.input.length : 0) + tool.pictures.length * 13) | 0;
    const picture = item.picture;
    if (picture) sum = (sum * 31 + (picture.path ? picture.path.length : 0) + (picture.running ? 3 : 0) + (picture.problem ? 5 : 0)) | 0;
  }
  return sum + ":" + (items.length ? items[items.length - 1].id : "");
}

function Transcript({ session, tint }) {
  useObservable(session);
  useObservable(BuiltChanges);
  // An answer can come before this view has begun to listen: it looks once more after each time it is drawn.
  const answers = BuiltChanges.version;
  const [, again] = useState(0);
  useEffect(() => { if (BuiltChanges.version !== answers) again(count => count + 1); });
  const scroller = useRef(null);
  const items = session.items;
  const asks = session.asks || [];
  const segments = Segment.make(items, session.busy, session.box, session.folder, Built.things);
  const lastSegment = segments[segments.length - 1];

  // proxy.scrollTo("end", anchor: .bottom)
  const toEnd = smooth => {
    const element = scroller.current;
    if (!element) return;
    if (Transcript.followOnlyAtEnd && !Transcript.atEnd) return;
    if (smooth) glide(element, 150); else element.scrollTop = endOf(element);
  };
  // .onChange(of: session.items), and .onAppear
  useLayoutEffect(() => { toEnd(false); }, [signature(items)]);
  // .onChange(of: session.busy): on the next pass, once the "Thinking…" line or what was built is laid out.
  useEffect(() => {
    const frame = requestAnimationFrame(() => toEnd(false));
    return () => cancelAnimationFrame(frame);
  }, [session.busy]);
  // .onChange(of: session.asks.count): the card takes room from the transcript; follow once it has.
  const firstAsk = useRef(true);
  useEffect(() => {
    if (firstAsk.current) { firstAsk.current = false; return undefined; }
    const timer = setTimeout(() => toEnd(true), 250);
    return () => clearTimeout(timer);
  }, [asks.length]);
  // What a turn built arrives a moment after the turn ends (the core is asked which files are there).
  const built = segments.filter(one => one.type === "built").length;
  useLayoutEffect(() => { toEnd(false); }, [built]);

  return html`<div ref=${scroller} class="er-transcript no-scrollbar"
      onScroll=${event => { const el = event.currentTarget; Transcript.atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
    <div class="er-transcript-rows">
      ${segments.map(segment => {
        switch (segment.type) {
          case "item": return html`<${ItemRow} key=${segment.id} item=${segment.item} tint=${tint} />`;
          case "gallery": return html`<${PictureGallery} key=${segment.id} items=${segment.items} tint=${tint} />`;
          case "built": return html`<${BuiltStrip} key=${segment.id} things=${segment.things} tint=${tint} box=${session.box} />`;
          default: return html`<${ActivityRow} key=${segment.id} items=${segment.items} active=${session.busy && segment.id === lastSegment?.id}
            since=${session.turnStarted ?? null} tint=${tint} />`;
        }
      })}
      ${session.busy && asks.length === 0 && !Segment.isActivity(lastSegment) ? html`<div class="er-thinking">
        <${Spinner} mini />
        <span class="er-thinking-text">Thinking…</span>
        <${Elapsed} since=${session.turnStarted ?? null} />
      </div>` : null}
      ${!session.busy && session.lastTurnSeconds != null && session.lastTurnSeconds >= 3
        ? html`<div class="er-worked">Worked for ${elapsedText(session.lastTurnSeconds)}</div>` : null}
      ${session.failure != null ? html`<${FailureLine} text=${session.failure} />` : null}
      <div class="er-end" />
    </div>
  </div>`;
}
// The Mac follows the end of the transcript on every change, wherever the reader has scrolled to, and so does
// this. Set to true, a reader who has scrolled up is left where they are until they come back to the end.
Transcript.followOnlyAtEnd = false;
Transcript.atEnd = true;
/** The one switch for that: followOnlyAtEnd(true). */
export function followOnlyAtEnd(value) { Transcript.followOnlyAtEnd = !!value; }

/** Where scrollTo("end", anchor: .bottom) stops: the bottom of the "end" marker at the bottom of what shows (the padding under it stays out of sight). */
function endOf(element) {
  const end = element.querySelector(".er-end");
  if (!end) return element.scrollHeight;
  const bottom = end.getBoundingClientRect().bottom - element.getBoundingClientRect().top + element.scrollTop;
  return Math.max(0, bottom - element.clientHeight);
}

/** withAnimation(.easeOut(duration: 0.15)) { proxy.scrollTo("end") } */
function glide(element, ms) {
  const from = element.scrollTop, start = performance.now();
  const step = now => {
    const to = endOf(element);
    const t = Math.min(1, (now - start) / ms);
    element.scrollTop = from + (to - from) * (1 - (1 - t) * (1 - t));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** A ticking "12s" / "3m 05s" since the turn began. `since` is in milliseconds. */
function Elapsed({ since }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (since == null) return undefined;
    let timer = 0;
    const next = () => {
      tick(count => count + 1);
      // TimelineView(.periodic(from: since, by: 1)): on the second, counted from when the turn began.
      const past = Date.now() - since;
      timer = setTimeout(next, 1000 - (((past % 1000) + 1000) % 1000) + 4);
    };
    next();
    return () => clearTimeout(timer);
  }, [since]);
  if (since == null) return null;
  return html`<span class="er-elapsed">${elapsedText(Math.max(0, Math.floor((Date.now() - since) / 1000)))}</span>`;
}
/** Elapsed.text */
Elapsed.text = elapsedText;

/** One line standing for a run of tool calls; click to see each step. */
const ActivityRow = equatable(function ActivityRow({ items, active, since, tint }) {
  const [open, setOpen] = useState(false);
  const steps = usePresence(open, 150);
  const summary = Activity.summary(items, active);
  return html`<div class="er-activity">
    <button type="button" class=${cls("er-activity-line", { active, open })} aria-expanded=${open} onClick=${() => setOpen(!open)}>
      ${active ? html`<span class="er-sym" style=${{ width: "14px" }}><${Spinner} mini /></span>`
               : html`<${Sym} name=${summary.failed ? "exclamationmark.circle" : "checkmark.circle"} size=${13.5} w=${14}
                        class=${summary.failed ? "er-warn" : "er-faint"} />`}
      <span class="er-activity-text">${summary.text}</span>
      ${summary.added > 0 ? html`<span class="er-activity-added">+${summary.added}</span>` : null}
      ${summary.removed > 0 ? html`<span class="er-activity-removed">−${summary.removed}</span>` : null}
      ${active ? html`<${Elapsed} since=${since} />` : null}
      <${Icon} name="chevron.right" size=${9.5} class="er-chevron" />
    </button>
    ${steps.mounted ? html`<div class=${cls("er-fold", { shown: steps.shown })}><div class="er-fold-inner">
      <div class="er-activity-steps">
        ${items.map(item => item.kind === "tool" ? html`<${ToolRow} key=${item.id} call=${item.tool} tint=${tint} />`
          : item.kind === "thinking" ? html`<${ThinkingRow} key=${item.id} text=${item.text} />` : null)}
      </div>
    </div></div>` : null}
  </div>`;
}, (a, b) => sameItems(a.items, b.items) && a.active === b.active && a.since === b.since);

/** The engine's own checklist for the job in hand, pinned above the message box. */
function TaskCard({ steps, busy, tint }) {
  const [folded, setFolded] = useState(null);
  const done = taskDone(steps);
  const isFolded = folded ?? (done === steps.length && !busy);
  const list = usePresence(!isFolded, 150);
  const icon = status => {
    if (status === "completed") return html`<${Icon} name="checkmark.circle.fill" size=${14.5} class="er-faint" />`;
    if (status === "in_progress") return busy ? html`<${Spinner} mini />` : html`<${Icon} name="circle.lefthalf.filled" size=${14.5} class="er-tint" />`;
    return html`<${Icon} name="circle.dashed" size=${14.5} class="er-faint" />`;
  };
  return html`<div class="er-tasks surface lift edge">
    <button type="button" class=${cls("er-tasks-head", { open: !isFolded })} aria-expanded=${!isFolded} onClick=${() => setFolded(!isFolded)}>
      <${Icon} name=${done === steps.length ? "checkmark.circle.fill" : "checklist"} size=${13.5} class=${done === steps.length ? "er-ok" : "er-dim"} />
      <span class="er-tasks-title">${taskTitle(steps, isFolded)}</span>
      <span class="er-space six" />
      <span class="er-tasks-count">${done} of ${steps.length}</span>
      <${Icon} name="chevron.right" size=${9.5} class="er-chevron" />
    </button>
    ${list.mounted ? html`<div class=${cls("er-fold", { shown: list.shown })}><div class="er-fold-inner">
      <div class="er-tasks-steps">
        ${steps.map(step => html`<div class="er-tasks-step" key=${step.id}>
          <span class="er-tasks-icon">${icon(step.status)}</span>
          <span class=${cls("er-tasks-text", { doing: step.status === "in_progress" })}>${step.status === "in_progress" ? step.doing : step.text}</span>
        </div>`)}
      </div>
    </div></div>` : null}
  </div>`;
}

const ItemRow = equatable(function ItemRow({ item, tint }) {
  switch (item.kind) {
    case "user":
      return html`<div class="er-user"><div class="er-user-bubble edge selectable">${item.text}</div></div>`;
    case "assistant":
      return html`<${ReplyRow} text=${item.text} />`;
    case "thinking":
      return html`<${ThinkingRow} text=${item.text} />`;
    case "tool":
      return html`<${ToolRow} call=${item.tool} tint=${tint} />`;
    case "media":
      return html`<div class="er-media">
        ${(item.media || []).map(ref => ref.thumbnail
          ? html`<img key=${ref.id} class="er-media-picture" src=${ref.thumbnail} alt=${ref.name} draggable=${false} ...${help(ref.name)} />`
          : html`<span key=${ref.id} class="er-media-file edge">
              <${Icon} name="doc" size=${12.5} class="er-tint" />
              <${Clip} text=${ref.name} mode="middle" class="er-media-name" />
            </span>`)}
      </div>`;
    case "picture":
      return html`<${PictureGallery} items=${[item]} tint=${tint} />`;
    case "notice":
      return html`<div class="er-notice">
        ${item.isError ? html`<${Icon} name="exclamationmark.circle.fill" size=${13.5} class="er-danger" />` : null}
        <span class="er-notice-text selectable">${item.text}</span>
      </div>`;
    default:
      return null;
  }
}, (a, b) => sameItems([a.item], [b.item]));

/** One piece of the engine's reply, with a copy button that appears in the margin on hover. */
function ReplyRow({ text }) {
  const [copied, flash] = useFlash(1200);
  const [menu, openMenu] = useContextMenu(() => [{ title: "Copy reply", action: () => copyText(text) }]);
  return html`<div class=${cls("er-reply", { copied })} onContextMenu=${openMenu}>
    <${MarkdownView} text=${text} />
    <button type="button" class=${cls("er-reply-copy", { ok: copied })} aria-label="Copy this reply" ...${help("Copy this reply")}
        onClick=${() => { copyText(text); flash(); }}>
      <${Icon} name=${copied ? "checkmark" : "doc.on.doc"} size=${copied ? 10.5 : 12} />
    </button>
    ${menu}
  </div>`;
}

/** What a file edit takes out (red) and puts in (green). */
export function DiffView({ path = null, removed = null, added = null, limit = 60 }) {
  const rows = diffRows(removed, added, limit);
  return html`<div class="er-diff">
    ${path != null ? html`<div class="er-diff-path"><${Clip} text=${path} mode="head" class="er-diff-path-text" /></div><${Hairline} />` : null}
    <div class="er-diff-rows selectable">
      ${rows.map(row => html`<div class=${"er-diff-row " + row.color + (row.sign === " " ? " plain" : "")}>
        <span class="er-diff-sign">${row.sign}</span><span class="er-diff-text">${row.text === "" ? " " : row.text}</span>
      </div>`)}
    </div>
  </div>`;
}

function ThinkingRow({ text }) {
  const [open, setOpen] = useState(false);
  return html`<div class="er-thought">
    <button type="button" class=${cls("er-thought-line", { open })} aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <${Icon} name="chevron.right" size=${9.5} class="er-chevron now" /><span>Thinking</span>
    </button>
    ${open ? html`<div class="er-thought-text selectable">${text}</div>` : null}
  </div>`;
}

function ToolRow({ call, tint }) {
  const [open, setOpen] = useState(false);
  const mono = (label, text) => html`<div class="er-tool-mono">
    <div class="er-tool-label">${label}</div>
    <div class="er-tool-text selectable">${text}</div>
  </div>`;
  return html`<div class="er-tool surface edge">
    <button type="button" class=${cls("er-tool-head", { open })} aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <${Sym} name=${toolSymbol(call)} size=${12.5} w=${16} class="er-tint" />
      <span class="er-tool-title">${call.title}</span>
      ${call.path != null
        ? html`<${Clip} text=${tilde(call.path, store.state.home)} mode="head" class="er-tool-summary" />`
        : html`<span class="er-tool-summary tail">${call.summary}</span>`}
      <span class="er-space six" />
      ${call.running ? html`<${Spinner} mini />`
        : call.isError ? html`<${Icon} name="xmark.circle.fill" size=${13.5} class="er-danger" />`
        : html`<${Icon} name="checkmark" size=${10} class="er-faint" />`}
      <${Icon} name="chevron.right" size=${9.5} class="er-chevron now" />
    </button>
    ${open ? html`
      <${Hairline} />
      <div class="er-tool-body">
        ${call.removed != null || call.added != null ? html`<${DiffView} removed=${call.removed} added=${call.added} />`
          : call.input !== "" ? mono("Input", call.input) : null}
        ${call.result != null && call.result !== "" ? mono(call.isError ? "Error" : "Result", call.result) : null}
        ${call.pictures.length ? html`<${TileGrid} least=${170} most=${300} gap=${8}>
          ${call.pictures.map(path => html`<${PictureTile} key=${path} picture=${{ path, caption: "", running: false, problem: null }} tint=${tint} />`)}
        <//>` : null}
      </div>` : null}
  </div>`;
}

// MARK: The engine asks first

function AskCard({ ask, session, hex }) {
  // Which labels are picked for each question, and what was typed where there is nothing to pick from.
  const [picks, setPicks] = useState({});
  const [typed, setTyped] = useState({});
  const kind = session.box.kind;

  let body;
  if (ask.questions.length === 0) {
    const edit = ToolText.edit(ask.toolName, ask.input || {});
    body = html`
      <div class="er-ask-head">
        <${Icon} name="hand.raised.fill" size=${13.5} class="er-tint" />
        <span class="er-ask-title">${ask.headline ?? `${suiteInfo[kind].name} wants to use ${ask.title}`}</span>
      </div>
      ${edit.removed != null || edit.added != null
        ? html`<${DiffView} path=${edit.path} removed=${edit.removed} added=${edit.added} limit=${14} />`
        : ask.detail !== "" ? html`<div class="er-ask-detail selectable">${ask.detail}</div>` : null}
      <div class="er-ask-buttons">
        <${OutlineButton} compact onClick=${() => session.deny(ask)}>Deny<//>
        <span class="er-space" />
        ${ask.suggestions.length ? html`<${OutlineButton} compact onClick=${() => session.allow(ask, { always: true })}
            ...${help(kind === "codex" ? "Allow now and stop asking for the rest of this conversation" : "Allow now and stop asking for this in this box")}>Always allow<//>` : null}
        <${PrimaryButton} compact hex=${hex} onClick=${() => session.allow(ask)}>Allow<//>
      </div>`;
  } else {
    body = html`
      ${ask.questions.map(question => html`<div class="er-ask-question" key=${question.id}>
        <div class="er-ask-title">${question.text}</div>
        ${question.options.length === 0 ? html`<input class="er-ask-field selectable" type="text" placeholder="Your answer" spellcheck=${false}
            value=${typed[question.id] ?? ""}
            onInput=${event => { const text = event.currentTarget.value; setTyped({ ...typed, [question.id]: text }); setPicks(typeAnswer(picks, question, text)); }} />` : null}
        ${question.options.map(option => {
          const chosen = (picks[question.id] || []).includes(option.label);
          return html`<button type="button" class=${cls("er-ask-option", { chosen })} role=${question.multi ? "checkbox" : "radio"} aria-checked=${chosen}
              onClick=${() => setPicks(pickOption(picks, question, option.label))}>
            <${Icon} name=${chosen ? "checkmark.circle.fill" : "circle"} size=${13.5} class=${chosen ? "er-tint" : "er-faint"} />
            <span class="er-ask-option-words">
              <span class="er-ask-option-label">${option.label}</span>
              ${option.detail ? html`<span class="er-ask-option-detail">${option.detail}</span>` : null}
            </span>
          </button>`;
        })}
      </div>`)}
      <div class="er-ask-buttons">
        <${OutlineButton} compact onClick=${() => session.deny(ask)}>Skip<//>
        <span class="er-space" />
        <${PrimaryButton} compact hex=${hex} disabled=${askUnanswered(ask, picks)}
            onClick=${() => session.allow(ask, { answers: askAnswers(ask, picks) })}>Send answer<//>
      </div>`;
  }
  return html`<div class="er-ask">${body}</div>`;
}
