// ImportView.swift: the sheet that copies sessions from the regular Claude app into one box, and its model.
// The reading and the copying happen in the core (Importer.swift); see windows/bridge/shell.md, "Import".
import { html, cls, hexCSS, rgba, Observable, useObservable, useEffect, useState } from "../lib.js";
import { call, on } from "../bridge.js";
import { store } from "../store.js";
import { Icon, PrimaryButton, OutlineButton, TextLink, Hairline, Spinner } from "../components.js";
import { tilde } from "../platform.js";
import { words } from "./words.js";
import { fileSize, relativeNamed } from "./format.js";
import { sessionFor } from "./engines.js";
import { Sheet } from "./ui.js";

/**
 * ImportCandidate, as the core sends it:
 * @typedef {Object} ImportCandidate
 * @property {string} id            Claude Code's own id for the conversation
 * @property {string} title
 * @property {string} account       the Claude account it was made under (lower-case)
 * @property {string} folder        native path
 * @property {boolean} scratch      the folder is one the Claude app made for a "No folder" session
 * @property {boolean} folderExists
 * @property {number} bytes
 * @property {number} lastActive    milliseconds since 1970
 * @property {boolean} archived
 *
 * Importer.Owner: another box that already holds something.
 * @typedef {{name: string}} Owner
 */

/** Drives a box's import sheet. */
export class ImportModel extends Observable {
  /** Phase: {kind:"loading"}, {kind:"choosing"}, {kind:"running", title, index, total} or {kind:"done"} */
  phase = { kind: "loading" };
  /** @type {ImportCandidate[]} */ candidates = [];
  /** @type {Object<string, number>} */ folderBytes = {};
  /** @type {Set<string>} */ imported = new Set();
  /** @type {Set<string>} */ chosen = new Set();
  fraction = 0;
  /** Outcome: { id, title, folder: string|null, problem: string|null } */
  outcomes = [];
  /** @type {string|null} */ currentAccount = null;
  /** What other boxes hold or own, and the accounts this box itself uses. */
  elsewhere = { sessions: {}, folders: {}, accounts: {} };
  /** @type {Set<string>} */ ownAccounts = new Set();

  constructor(box) {
    super();
    this.box = box;
    this.running = null;
  }

  /** Accounts in the order shown: this box's own first, then ones no box uses, then other boxes'. */
  get accounts() {
    const seen = [];
    for (const candidate of this.candidates) if (!seen.includes(candidate.account)) seen.push(candidate.account);
    const rank = account => this.ownAccounts.has(account) ? 0 : (this.elsewhere.accounts[account] == null ? 1 : 2);
    return seen.map((account, offset) => ({ account, offset }))
      .sort((a, b) => rank(a.account) - rank(b.account) || a.offset - b.offset)
      .map(entry => entry.account);
  }

  /** The other box whose account a session was made under, if any. */
  accountOwner(account) { return this.elsewhere.accounts[account]?.name ?? null; }

  /** The other box that already holds this session or its folder, if any. */
  holder(candidate) {
    return (this.elsewhere.sessions[candidate.id] ?? this.elsewhere.folders[candidate.folder])?.name ?? null;
  }

  selectable(candidate) {
    return !this.imported.has(candidate.id) && this.elsewhere.accounts[candidate.account] == null
      && this.elsewhere.sessions[candidate.id] == null && this.elsewhere.folders[candidate.folder] == null;
  }

  bytes(candidate) { return candidate.bytes + (this.folderBytes[candidate.id] ?? 0); }

  get chosenBytes() {
    // Sessions that share a folder copy it once.
    const folders = new Set();
    let total = 0;
    for (const candidate of this.candidates) {
      if (!this.chosen.has(candidate.id)) continue;
      total += candidate.bytes;
      if (!folders.has(candidate.folder)) { folders.add(candidate.folder); total += this.folderBytes[candidate.id] ?? 0; }
    }
    return total;
  }

  toggle(candidate) {
    if (!this.selectable(candidate)) return;
    if (this.chosen.has(candidate.id)) this.chosen.delete(candidate.id); else this.chosen.add(candidate.id);
    this.emit();
  }

  setChosen(candidates, on) {
    for (const candidate of candidates) { if (on) this.chosen.add(candidate.id); else this.chosen.delete(candidate.id); }
    this.emit();
  }

  setPhase(phase) { this.phase = phase; this.emit(); }

  async load() {
    try {
      // The core leaves out anything tied to a hidden box, so the list never hints that one exists.
      const found = await call("import.load", { id: this.box.id });
      this.elsewhere = { sessions: {}, folders: {}, accounts: {}, ...(found.elsewhere || {}) };
      this.ownAccounts = new Set(found.ownAccounts || []);
      this.candidates = found.candidates || [];
      this.imported = new Set(found.imported || []);
      this.currentAccount = found.currentAccount ?? null;
      this.folderBytes = found.folderBytes || {};
    } catch (error) {
      console.warn("import.load", error);
      this.candidates = [];
    }
    this.phase = { kind: "choosing" };
    this.emit();
  }

  async start() {
    const picked = this.candidates.filter(candidate => this.chosen.has(candidate.id) && this.selectable(candidate));
    if (!picked.length || this.phase.kind !== "choosing") return;
    this.outcomes = [];
    const stop = on("import.progress", progress => {
      if (progress.id !== this.box.id || progress.session !== this.running) return;
      this.fraction = progress.fraction;
      this.emit();
    });
    for (let index = 0; index < picked.length; index++) {
      const candidate = picked[index];
      this.fraction = 0;
      this.running = candidate.id;
      this.phase = { kind: "running", title: candidate.title, index: index + 1, total: picked.length };
      this.emit();
      const outcome = { id: candidate.id, title: candidate.title, folder: null, problem: null };
      try {
        const record = await call("import.run", { id: this.box.id, session: candidate.id });
        outcome.folder = record.folder;
      } catch (error) {
        outcome.problem = String(error?.message || error);
      }
      this.outcomes = [...this.outcomes, outcome];
      if (outcome.problem == null) this.imported.add(candidate.id);
      this.emit();
    }
    stop();
    this.running = null;
    this.chosen = new Set();
    this.phase = { kind: "done" };
    this.emit();
  }
}

/** Lets you pick sessions from the regular Claude app to copy into this box. */
export function ImportSheet({ box, leaving, onDismiss }) {
  const [model] = useState(() => new ImportModel(box));
  useObservable(model);
  const tint = hexCSS(box.colorHex);
  const phase = model.phase.kind;
  const busy = phase === "running";

  useEffect(() => { model.load(); }, []);
  // The box's Code tab lists what was just imported, even if it was already open.
  useEffect(() => { if (phase === "done") sessionFor(box, "code")?.importsChanged(); }, [phase]);

  const open = (session, folder) => {
    sessionFor(box, "code")?.reopen(session, folder);
    store.setTab(box.id, "code");
    onDismiss();
  };

  const message = (title, detail) => html`<div class="import-message">
    <div class="import-message-title">${title}</div>
    <div class="import-message-detail">${detail}</div>
  </div>`;

  const detail = (candidate, done) => {
    if (done) return "Already in this box";
    const holder = model.holder(candidate);
    if (holder) return `In ${holder}, so it can't be in this box too`;
    const place = candidate.scratch ? "No folder" : tilde(candidate.folder, store.state.home);
    const when = relativeNamed(candidate.lastActive);
    return `${place}  ·  last used ${when}` + (candidate.archived ? "  ·  archived" : "");
  };

  const accountHeader = (account, rows) => {
    const blocked = model.accountOwner(account);
    const openRows = rows.filter(candidate => model.selectable(candidate));
    const allChosen = openRows.length > 0 && openRows.every(candidate => model.chosen.has(candidate.id));
    return html`<div class="import-account" key=${"account:" + account}>
      <span class="import-account-name">Account ending ${account.slice(-4)}</span>
      ${blocked ? html`<span style=${{ color: "var(--warn)" }}>· used by ${blocked}, so it stays out of this box</span>`
        : model.ownAccounts.has(account) ? html`<span style=${{ color: tint }}>· this box's account</span>`
        : account === model.currentAccount ? html`<span style=${{ color: "var(--faint)" }}>· signed in to the Claude app now</span>` : null}
      <span class="grow" />
      ${openRows.length ? html`<${TextLink} onClick=${() => model.setChosen(openRows, !allChosen)}>${allChosen ? "Clear" : "Select all"}<//>` : null}
    </div>`;
  };

  const row = candidate => {
    const done = model.imported.has(candidate.id), canPick = model.selectable(candidate), isOn = model.chosen.has(candidate.id);
    return html`<button type="button" key=${candidate.id} class=${cls("import-row", { on: isOn })} disabled=${!canPick} aria-label=${candidate.title}
        aria-pressed=${isOn ? "true" : "false"} style=${isOn ? { background: rgba(box.colorHex, 0.10) } : null} onClick=${() => model.toggle(candidate)}>
      <span class="import-check" style=${{ color: done ? "var(--ok)" : (isOn ? tint : "var(--faint)") }}>
        <${Icon} name=${done ? "checkmark.circle.fill" : (isOn ? "checkmark.square.fill" : "square")} size=${17} />
      </span>
      <span class="import-row-text">
        <span class=${cls("import-row-title", { off: !(canPick || done) })}>${candidate.title}</span>
        <span class="import-row-detail">${detail(candidate, done)}</span>
      </span>
      <span class="import-row-size">${fileSize(model.bytes(candidate))}</span>
    </button>`;
  };

  const list = () => html`<div class="import-list no-scrollbar">
    ${model.accounts.map(account => {
      const rows = model.candidates.filter(candidate => candidate.account === account);
      return [accountHeader(account, rows), ...rows.map(row)];
    })}
  </div>`;

  const results = () => {
    const good = model.outcomes.filter(outcome => outcome.problem == null);
    const bad = model.outcomes.filter(outcome => outcome.problem != null);
    return html`<div class="import-results no-scrollbar">
      <div class="import-results-head">
        <${Icon} name=${bad.length ? "exclamationmark.circle.fill" : "checkmark.circle.fill"} size=${16} style=${{ color: bad.length ? "var(--warn)" : "var(--ok)" }} />
        <span>${good.length ? `Imported ${good.length} session${good.length === 1 ? "" : "s"} into ${box.name}` : "Nothing was imported"}</span>
      </div>
      <${Hairline} />
      ${model.outcomes.map(outcome => html`<div class="import-outcome" key=${outcome.id}>
        <span class="import-outcome-mark" style=${{ color: outcome.problem == null ? "var(--ok)" : "var(--danger)" }}>
          <${Icon} name=${outcome.problem == null ? "checkmark" : "xmark"} size=${12} />
        </span>
        <span class="import-row-text">
          <span class="import-row-title">${outcome.title}</span>
          ${outcome.problem != null ? html`<span class="import-outcome-problem">${outcome.problem}</span>` : null}
        </span>
        ${outcome.folder ? html`<${TextLink} color=${tint} onClick=${() => open(outcome.id, outcome.folder)}>Open in Code<//>` : null}
      </div>`)}
      ${good.length ? html`<div class="import-results-note">Find them any time in this box's Code tab, under Recents.</div>` : null}
    </div>`;
  };

  let content;
  if (phase === "loading") {
    content = html`<div class="import-center"><${Spinner} /></div>`;
  } else if (phase === "choosing") {
    content = model.candidates.length ? list()
      : message("No sessions found", `The regular Claude app has no Code sessions on ${words.thisComputer}.`);
  } else if (phase === "running") {
    const { title, index, total } = model.phase;
    content = html`<div class="import-center import-running">
      <div class="import-running-title">Copying ${title}</div>
      <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow=${model.fraction}>
        <div class="progress-fill" style=${{ width: Math.max(0, Math.min(1, model.fraction)) * 100 + "%", background: tint }} />
      </div>
      <div class="import-running-note">${total > 1 ? `${index} of ${total}  ·  keep GBox open until this finishes` : "Keep GBox open until this finishes"}</div>
    </div>`;
  } else {
    content = results();
  }

  const defaultAction = phase === "done" ? onDismiss : (phase === "choosing" && model.chosen.size ? () => model.start() : null);
  return html`<${Sheet} width=${600} class="import-sheet" label=${`Import into ${box.name}`} leaving=${leaving}
      onCancel=${onDismiss} onDefault=${defaultAction} dismissDisabled=${busy}>
    <div class="sheet-head import-head">
      <div class="import-glyph" style=${{ color: tint, background: rgba(box.colorHex, 0.14) }}><${Icon} name="square.and.arrow.down.on.square" size=${23} /></div>
      <div class="sheet-head-text">
        <div class="sheet-title">Import into ${box.name}</div>
        <div class="sheet-subtitle roomy">Copies sessions from the regular Claude app into this box only. The originals stay as they are, and a session can be in one box only.</div>
      </div>
    </div>
    <div class="import-content surface edge">${content}</div>
    <div class="sheet-foot import-foot">
      ${phase === "choosing" && model.chosen.size ? html`<span class="import-count">${model.chosen.size} selected  ·  ${fileSize(model.chosenBytes)}</span>` : null}
      <span class="grow" />
      ${phase === "done" ? html`
        <${OutlineButton} onClick=${() => model.setPhase({ kind: "choosing" })}>Import more<//>
        <${PrimaryButton} hex=${box.colorHex} onClick=${onDismiss}>Done<//>` : html`
        <${OutlineButton} disabled=${busy} onClick=${onDismiss}>Cancel<//>
        <${PrimaryButton} hex=${box.colorHex} disabled=${phase !== "choosing" || model.chosen.size === 0} onClick=${() => model.start()}>Import<//>`}
    </div>
  <//>`;
}
