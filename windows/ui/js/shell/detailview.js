// DetailView.swift: a box's Overview tab, and what a locked box shows.
import { html, cls, hexCSS, rgba, useObservable, useState, useEffect, useRef } from "../lib.js";
import { call } from "../bridge.js";
import { store } from "../store.js";
import { Icon, BoxAvatar, PrimaryButton, OutlineButton, TextLink, Hairline, Spinner, suiteInfo } from "../components.js";
import { jumpKey } from "../platform.js";
import { MCPPanel } from "../engineview/index.js";
import { words, shellWords } from "./words.js";
import { fileSize, relativeNamed, shortDate } from "./format.js";
import { authFor, sessionFor } from "./engines.js";
import { chat } from "./chatview.js";
import { openInTerminal, revealBox, editCodexConfig, editDesktopMCP, copyText } from "./core.js";
import { Popover, usePresence } from "./ui.js";
import { ImportSheet } from "./importview.js";
import { Secrets, SecretsPanel } from "./secrets.js";
import { PINField, PINStatus, TouchIDButton, useShake } from "./sheets.js";

const noSnapshot = { accountUUID: null, signedIn: false, everLaunched: false, usage: null };
const noExtras = { desktopMCP: [], codeMCP: [] };

export function DetailView({ box }) {
  const state = store.state;
  const [copied, setCopied] = useState(false);
  const [showMCP, setShowMCP] = useState(false);
  const [showSecrets, setShowSecrets] = useState(false);
  const [secretNames, setSecretNames] = useState([]);
  const secretsAnchor = useRef(null);
  const [showImport, setShowImport] = useState(false);
  const [importedCount, setImportedCount] = useState(0);
  const [shared, setShared] = useState([]);
  const mcpAnchor = useRef(null);
  const [importSheet, importLeaving] = usePresence(showImport);

  const audit = store.audit(box);
  const extras = state.extras[box.id] || noExtras;
  const snap = state.snapshots[box.id] || noSnapshot;
  const chatSignedIn = state.chatStates[box.id]?.signedIn === true;
  const engineState = state.engineStates[box.id] || null;
  const isRunning = store.isRunning(box);
  const isLaunching = store.isLaunching(box);
  const tint = hexCSS(box.colorHex);
  const suite = suiteInfo[box.kind];
  const index = store.visibleBoxes.findIndex(other => other.id === box.id);
  const shortcut = index >= 0 && index < 9 ? jumpKey(index + 1) : null;
  const account = box.kind === "codex" ? "ChatGPT" : "Claude";

  // store.boxesSharingAccount(with:). Other boxes signed in to the same account as this one. Should be empty.
  useEffect(() => {
    let current = true;
    call("store.boxesSharingAccount", { id: box.id }).then(boxes => { if (current) setShared(boxes || []); }).catch(() => {});
    return () => { current = false; };
  }, [box.id, state.snapshots, state.chatStates, state.engineStates]);

  // Re-read for each box: this view is reused when you switch boxes.
  const canImport = !!state.canImport[box.id];
  useEffect(() => {
    if (!canImport) { setImportedCount(0); return undefined; }
    let current = true;
    call("import.records", { id: box.id }).then(records => { if (current) setImportedCount((records || []).length); }).catch(() => {});
    return () => { current = false; };
  }, [box.id, showImport, canImport]);

  // MARK: Hero

  const fails = audit.filter(item => item.state === "fail").length;
  const warns = audit.filter(item => item.state === "warn").length;
  const hero = html`<div class="hero">
    <${BoxAvatar} box=${box} size=${60} style=${{ boxShadow: `0 8px 44px ${rgba(box.colorHex, 0.4)}` }} />
    <div class="hero-text">
      <div class="hero-name">${box.name}</div>
      <div class="hero-line">
        ${fails > 0 ? html`
          <${Icon} name="exclamationmark.shield.fill" size=${13} style=${{ color: "var(--danger)" }} />
          <span>Needs attention</span>
          <span class="dim">· see Isolation below</span>` : html`
          <${Icon} name="lock.shield.fill" size=${13} style=${{ color: tint }} />
          <span>Isolated box</span>
          <span class="dim">· its own account, chats, MCP servers and ${suite.engineName}</span>`}
      </div>
    </div>
  </div>`;

  // MARK: Notices

  const notices = [];
  if (state.accountChanged[box.id]) {
    notices.push(html`<${Banner} key="changed" color="danger" icon="person.crop.circle.badge.exclamationmark.fill"
      title=${`${box.name} is on a different account than it was set up with`}
      detail="If you switched accounts on purpose, tell GBox to keep this one. If not, sign out of this box now: it may be on the wrong account."
      actionTitle="Keep this account" action=${() => store.do("trustCurrentAccount", { id: box.id })} />`);
  }
  if (shared.length) {
    notices.push(html`<${Banner} key="shared" color="danger" icon="exclamationmark.triangle.fill"
      title=${`Same ${account} account as ${shared.map(other => other.name).join(" and ")}`}
      detail="These boxes are signed in to one account or organisation, so they can see the same chats. Sign out in the box that has the wrong account, then sign in again." />`);
  } else if (state.freshlySignedIn.includes(box.id)) {
    notices.push(html`<${Banner} key="fresh" class="arriving" color="ok" icon="checkmark.circle.fill"
      title=${`${box.name}'s desktop app is signed in`}
      detail="Its chats, Cowork and Code sessions stay in this box, on this account only." />`);
  }

  // MARK: The three ways into the box

  /** A Codex box's desktop app runs on the same sign-in as its Chat and Code. */
  const appReady = box.kind === "codex" ? engineState?.signedIn === true : snap.signedIn;
  const installed = store.appInstalled(box);
  const appStatus = isLaunching ? ["Opening…", "var(--dim)"]
    : isRunning ? ["Open", "var(--ok)"]
    : !installed ? ["Not installed", "var(--faint)"]
    : appReady ? ["Ready", "var(--dim)"] : ["Not set up", "var(--faint)"];
  const surfaces = html`<div class="surfaces">
    <${EngineSurface} box=${box} auth=${authFor(box)} />
    <${SurfaceCard} symbol="macwindow" hex=${box.colorHex} title="Desktop app" status=${appStatus}
        detail=${box.kind === "codex" ? "The ChatGPT app with Codex, on this box's sign-in, settings and history."
                                      : "Claude's own app, with Cowork and Code, running on this box."}>
      <${OutlineButton} compact disabled=${!installed || isLaunching} onClick=${() => store.do("open", { id: box.id })}>
        ${isRunning ? "Switch to it" : (appReady || box.kind === "codex" ? "Open" : "Set up")}
      <//>
      ${isRunning ? html`<${TextLink} onClick=${() => store.do("quit", { id: box.id })}>Quit<//>` : null}
    <//>
    <${SurfaceCard} symbol="terminal.fill" hex=${box.colorHex} title=${words.terminal} status=${[box.command, "var(--dim)"]} monoStatus
        detail=${`${suite.engineName} in your terminal, on this box's settings and history.`}>
      <${OutlineButton} compact onClick=${() => openInTerminal(box)}>Open ${words.terminal}<//>
    <//>
  </div>`;

  // MARK: Usage

  const usage = snap.usage ? html`<div class="section">
    <div class="section-head">
      <${SectionTitle}>Usage<//>
      <span class="grow" />
      ${snap.usage.asOf ? html`<span class="section-note">As of ${relativeNamed(snap.usage.asOf)}</span>` : null}
    </div>
    <${Hairline} />
    ${snap.usage.fiveHour != null ? html`<${UsageRow} label="5-hour limit" percent=${snap.usage.fiveHour} hex=${box.colorHex} />` : null}
    ${snap.usage.weekly != null ? html`<${UsageRow} label="Weekly limit" percent=${snap.usage.weekly} hex=${box.colorHex} />` : null}
  </div>` : null;

  // MARK: Connectors & MCP

  const serverList = names => names.length === 0
    ? html`<span class="dim">No MCP servers yet</span>`
    : html`<span>${names.length} MCP server${names.length === 1 ? "" : "s"}</span>
        <span class="dim clip">${"· " + names.slice(0, 4).join(", ") + (names.length > 4 ? ` +${names.length - 4}` : "")}</span>`;
  const manageWeb = () => {
    const page = chat.controller(box);
    page.open(page.connectors);
    store.setTab(box.id, "web");
  };
  const connectors = html`<div class="section">
    <div class="section-head">
      <${SectionTitle}>Connectors & MCP<//>
      <span class="grow" />
      <span class="section-note">Set up per box. Nothing here is shared.</span>
    </div>
    <${Hairline} />
    <${InfoRow} label="Chat & Code" trailing=${html`
        <span ref=${mcpAnchor} class="anchor"><${TextLink} data-help="Add or remove MCP servers for this box's built-in Chat and Code"
          onClick=${() => setShowMCP(!showMCP)}>Manage<//></span>
        ${showMCP ? html`<${Popover} anchor=${mcpAnchor} arrowEdge="trailing" onClose=${() => setShowMCP(false)}>
          <${MCPPanel} box=${box} session=${sessionFor(box, "chat")} />
        <//>` : null}`}>
      ${serverList(extras.codeMCP)}
    <//>
    <${InfoRow} label=${suite.webName} trailing=${html`
        <${TextLink} disabled=${!chatSignedIn} onClick=${manageWeb}
          data-help=${chatSignedIn ? `Open connector settings in this box's ${suite.webName}` : `Sign in to ${suite.webName} in this box first`}>Manage<//>`}>
      <span>Connectors</span>
      <span class="dim">· tied to this box's ${account} account</span>
    <//>
    ${box.kind === "codex" ? html`
      <${InfoRow} label=${"App & " + words.terminal} trailing=${html`
          <${TextLink} data-help="Opens this box's own Codex config.toml" onClick=${() => editCodexConfig(box)}>Edit config<//>`}>
        <span>Same MCP servers as Chat & Code</span>
        <span class="dim">· one list for everything Codex in this box</span>
      <//>` : html`
      <${InfoRow} label="Desktop app" trailing=${html`
          <${TextLink} data-help="Opens this box's own claude_desktop_config.json" onClick=${() => editDesktopMCP(box)}>Edit config<//>`}>
        ${serverList(extras.desktopMCP)}
      <//>`}
  </div>`;

  // MARK: Secrets

  // Re-read for each box: this view is reused when you switch boxes.
  const readSecrets = () => Secrets.load(box).then(list => list.map(entry => entry.name));
  useEffect(() => {
    let current = true;
    setSecretNames([]);
    readSecrets().then(names => { if (current) setSecretNames(names); });
    return () => { current = false; };
  }, [box.id]);
  /** API keys and the like that this box hands to its own tools. No other box is ever given them. */
  const secrets = html`<div class="section">
    <div class="section-head">
      <${SectionTitle}>Secrets<//>
      <span class="grow" />
      <span class="section-note">Handed to this box's own tools. No other box can read them.</span>
    </div>
    <${Hairline} />
    <${InfoRow} label="API keys" trailing=${html`
        <span ref=${secretsAnchor} class="anchor"><${TextLink} data-help="Give this box a key, such as one an MCP server needs. Like a .env, for this box only."
          onClick=${() => setShowSecrets(!showSecrets)}>${secretNames.length === 0 ? "Add" : "Manage"}<//></span>
        ${showSecrets ? html`<${Popover} anchor=${secretsAnchor} arrowEdge="trailing" onClose=${() => setShowSecrets(false)}>
          <${SecretsPanel} box=${box} onChange=${() => readSecrets().then(setSecretNames)} />
        <//>` : null}`}>
      ${secretNames.length === 0 ? html`<span class="dim">None yet</span>` : html`
        <span>${secretNames.length} key${secretNames.length === 1 ? "" : "s"}</span>
        <span class="dim clip">${"· " + secretNames.slice(0, 3).join(", ") + (secretNames.length > 3 ? ` +${secretNames.length - 3}` : "")}</span>`}
    <//>
  </div>`;

  // MARK: Import

  /** Every open box can import. What a box imports is copied into that box alone. */
  const importing = canImport ? html`<div class="section">
    <div class="section-head">
      <${SectionTitle}>Import<//>
      <span class="grow" />
      <span class="section-note">Copied into this box only. Never shared with another box.</span>
    </div>
    <${Hairline} />
    <${InfoRow} label="Regular Claude app" trailing=${html`<${TextLink} color=${tint} onClick=${() => setShowImport(true)}>Import sessions…<//>`}>
      ${importedCount === 0 ? html`<span>Bring over your existing Code sessions</span>` : html`
        <span>${importedCount} session${importedCount === 1 ? "" : "s"} imported</span>
        <span class="dim">· files and conversations now live in this box</span>`}
    <//>
    ${importSheet ? html`<${ImportSheet} box=${box} leaving=${importLeaving} onDismiss=${() => setShowImport(false)} />` : null}
  </div>` : null;

  // MARK: Isolation

  const isolation = html`<div class="section">
    <div class="section-head tight">
      <${SectionTitle}>Isolation<//>
      <span class="grow" />
      <span class="dot" style=${{ background: fails > 0 ? "var(--danger)" : (warns > 0 ? "var(--warn)" : "var(--ok)") }} />
      <span class="section-note" style=${{ color: fails > 0 ? "var(--danger)" : "var(--dim)" }}>
        ${fails > 0 ? `${fails} problem${fails === 1 ? "" : "s"} to fix`
          : warns > 0 ? `${audit.length - warns} of ${audit.length} checks passed`
          : `All ${audit.length} checks passed`}
      </span>
    </div>
    <${Hairline} />
    ${audit.map(item => html`<${AuditRow} key=${item.id} item=${item} />`)}
    <div class="section-foot">Checked continuously while GBox is open.</div>
  </div>`;

  // MARK: Rows

  const root = state.root || "";
  const slash = root.includes("\\") ? "\\" : "/";
  const shortPath = `~${slash}…${slash}GBox${slash}Boxes${slash}${box.id.slice(0, 8)}…`;
  const fullPath = root ? root.replace(/[\\/]+$/, "") + slash + "Boxes" + slash + box.id : "";
  const sizeText = state.sizes[box.id] == null ? "measuring" : fileSize(state.sizes[box.id]);
  const always = box.webPictures === true;

  let accountRow;
  if (box.kind === "codex") {
    if (engineState?.signedIn === true) {
      accountRow = html`<span>Codex signed in</span>${engineState.account ? html`<span class="dim clip">· ${engineState.account}</span>` : null}`;
    } else if (chatSignedIn) {
      accountRow = html`<span>chatgpt.com signed in</span><span class="dim">· Chat and Code not signed in yet</span>`;
    } else {
      accountRow = html`<span class="dim">Not signed in yet</span>`;
    }
  } else if (snap.accountUUID) {
    accountRow = html`<span>Desktop app signed in</span><span class="dim">· ID ending ${snap.accountUUID.slice(-4)}</span>
      ${state.sharesRegular[box.id] ? html`<span class="dim">· also used by the regular Claude app</span>` : null}`;
  } else if (chatSignedIn) {
    accountRow = html`<span>claude.ai signed in</span><span class="dim">· desktop app not set up</span>`;
  } else {
    accountRow = html`<span class="dim">Not signed in yet</span>`;
  }

  const copy = () => {
    copyText(box.command);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };
  const rows = html`<div class="section last">
    <div class="section-head"><${SectionTitle}>Details<//></div>
    <${Hairline} />
    <${InfoRow} label="Account">${accountRow}<//>
    <${InfoRow} label=${suite.engineName}>
      <span>Separate</span>
      <span class="dim">· own settings, memory, skills and history</span>
    <//>
    <${InfoRow} label=${words.terminal + " command"} trailing=${html`<${TextLink} onClick=${copy}>${copied ? "Copied" : "Copy"}<//>`}>
      <span class="command-chip mono selectable">${box.command}</span>
      ${state.pathInstalled ? null : html`<${TextLink} color=${tint} data-help=${shellWords.addToPathHelp(box.command)}
        onClick=${() => store.do("addToPath")}>Add to my shell<//>`}
    <//>
    ${shortcut ? html`<${InfoRow} label="Shortcut">
      <span>${shortcut}</span>
      <span class="dim">· jumps to this box from any app</span>
    <//>` : null}
    <${InfoRow} label="Privacy" trailing=${html`<${TextLink} onClick=${() => store.set({ editor: { mode: "edit", box } })}>${box.hasPIN ? "Change" : "Add a PIN"}<//>`}>
      ${box.hasPIN ? html`
        <${Icon} name="lock.fill" size=${12} style=${{ color: tint }} />
        <span>${box.usesTouchID ? `PIN or ${words.biometric}` : "PIN required"}</span>
        <span class="dim">${box.isHidden ? "· hidden when locked" : "· visible when locked"}</span>` : html`<span class="dim">No PIN</span>`}
    <//>
    <${InfoRow} label="Web pictures" trailing=${html`
        <${TextLink} onClick=${() => store.do("setWebPictures", { id: box.id, always: !always })}>${always ? "Ask first" : "Always show"}<//>`}>
      <span>${always ? "Always shown" : "Shown when safe"}</span>
      <span class="dim clip">${always ? "· any picture a reply links to loads by itself" : "· one the AI may have made up waits for a click"}</span>
    <//>
    <${InfoRow} label="Data folder" trailing=${html`<${TextLink} onClick=${() => revealBox(box)}>${words.showInFileManager}<//>`}>
      <span class="mono path clip" data-help=${fullPath}>${shortPath}</span>
      <span class="dim keep">· ${sizeText}</span>
    <//>
  </div>`;

  // MARK: Manage

  const manage = html`<div class="manage">
    <${TextLink} onClick=${() => store.set({ editor: { mode: "edit", box } })}>Edit box<//>
    <span class="grow" />
    <span class="section-note">Created ${shortDate(box.createdAt)}</span>
    <${TextLink} color="var(--faint)" disabled=${isRunning} onClick=${() => store.set({ pendingDelete: box })}
      data-help=${isRunning ? "Quit this box's desktop app before deleting it" : `Move this box to the ${words.trash}`}>Delete…<//>
  </div>`;

  return html`<div class="detail no-scrollbar">
    <div class="detail-body">
      ${hero}
      ${notices}
      ${surfaces}
      ${box.kind === "claude" && !snap.signedIn && (isRunning || isLaunching)
        ? html`<${SetupCard} box=${box} isRunning=${isRunning} isLaunching=${isLaunching} />` : null}
      ${usage}
      ${connectors}
      ${secrets}
      ${importing}
      ${isolation}
      ${rows}
      ${manage}
    </div>
  </div>`;
}

/** The built-in Chat and Code, which share one sign-in per box. */
function EngineSurface({ box, auth }) {
  useObservable(auth);
  useEffect(() => { auth.refresh(); }, [auth]);
  const status = {
    signedIn: ["Signed in", "var(--ok)"],
    checking: ["Checking…", "var(--dim)"],
    signingIn: ["Signing in…", "var(--dim)"],
    noEngine: ["Not installed", "var(--faint)"],
    signedOut: ["Sign in needed", "var(--warn)"],
  }[auth.state.kind] || ["Checking…", "var(--dim)"];
  return html`<${SurfaceCard} symbol="bubble.left.and.bubble.right.fill" hex=${box.colorHex} title="Chat & Code" status=${status}
      detail=${`${suiteInfo[box.kind].name} built into GBox, with this box's MCP servers in both.`}>
    <${PrimaryButton} hex=${box.colorHex} compact onClick=${() => store.setTab(box.id, "chat")}>Chat<//>
    <${OutlineButton} compact onClick=${() => store.setTab(box.id, "code")}>Code<//>
  <//>`;
}

function SurfaceCard({ symbol, hex, title, status, monoStatus = false, detail, children }) {
  return html`<div class="surface-card surface lift edge">
    <div class="surface-card-top">
      <span class="surface-card-glyph" style=${{
          color: hexCSS(hex),
          background: `linear-gradient(to bottom, ${rgba(hex, 0.26)}, ${rgba(hex, 0.1)})`,
          "--rim": `linear-gradient(to bottom, ${rgba(hex, 0.5)}, ${rgba(hex, 0.06)})` }}>
        <${Icon} name=${symbol} size=${16} />
      </span>
      <span class="surface-card-status">
        ${monoStatus ? null : html`<span class="dot" style=${{ background: status[1] }} />`}
        <span class=${cls("surface-card-status-text", { mono: monoStatus })}>${status[0]}</span>
      </span>
    </div>
    <div class="surface-card-title">${title}</div>
    <div class="surface-card-detail">${detail}</div>
    <div class="surface-card-space" />
    <div class="surface-card-actions">${children}</div>
  </div>`;
}

// MARK: Sign-in setup

/** Walks a new box through its first sign-in and ticks the steps off by itself. */
function SetupCard({ box, isRunning, isLaunching }) {
  const hex = box.colorHex;
  return html`<div class="setup-card" style=${{
      "--tint": hexCSS(hex),
      background: `linear-gradient(to bottom right, ${rgba(hex, 0.10)}, ${rgba(hex, 0.03)})`,
      borderColor: rgba(hex, 0.22) }}>
    <div class="setup-title">Set up the desktop app for ${box.name}</div>
    <div class="setup-note">One time only. After this, it opens straight into this box's account.</div>
    <${Step} number=${1} state=${isRunning ? "done" : (isLaunching ? "active" : "next")} hex=${hex}
      title="Open the desktop app" detail="A fresh Claude starts, connected to no other box." />
    <${Step} number=${2} state=${isRunning ? "active" : "pending"} hex=${hex}
      title="Sign in the way you normally do" detail="Okta / SSO, Google or email. Claude sends you to your browser and brings you back." />
    <${Step} number=${3} state="pending" hex=${hex} last
      title="GBox confirms it" detail="This page updates by itself the moment you're in." />
    <div class="setup-actions">
      <${PrimaryButton} hex=${hex} disabled=${!store.state.claudeApp || isLaunching} onClick=${() => store.do("open", { id: box.id })}>
        ${isRunning ? "Show the desktop app" : "Open & sign in"}
      <//>
      ${isRunning ? html`<span class="setup-waiting"><${Spinner} /><span>Waiting for you to sign in…</span></span>` : null}
    </div>
    <div class="setup-tip">Tip: if your browser is already signed in to a different Claude account, finish sign-in in a private window so the right account lands here.</div>
  </div>`;
}

/** state: "pending", "next", "active" or "done" */
function Step({ number, state, hex, last = false, title, detail }) {
  const marker = state === "done"
    ? html`<span class="step-marker done"><${Icon} name="checkmark" size=${12} /></span>`
    : html`<span class=${cls("step-marker", state)} style=${state === "pending" ? null : { borderColor: hexCSS(hex), background: state === "active" ? rgba(hex, 0.18) : null }}>${number}</span>`;
  return html`<div class=${cls("step", { last })}>
    <div class="step-rail">
      ${marker}
      ${last ? null : html`<span class=${cls("step-line", { done: state === "done" })} />`}
    </div>
    <div class="step-text">
      <div class=${cls("step-title", { pending: state === "pending" })}>${title}</div>
      <div class="step-detail">${detail}</div>
    </div>
  </div>`;
}

// MARK: Locked

/** What a PIN-protected box shows until its PIN is entered: its name and nothing else. */
export function LockedView({ box }) {
  const state = store.state;
  const [pin, setPin] = useState("");
  const [wrong, setWrong] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const shake = useShake(attempts);
  const canTouch = state.touchIDAvailable && box.usesTouchID;
  const onPin = value => { setPin(value); setWrong(false); };
  const submit = async () => {
    if (pin.length < 4) return;
    if (!(await store.do("unlock", { id: box.id, pin }))) {
      setPin("");
      setWrong(true);
      setAttempts(count => count + 1);
    }
  };
  // Offer the fingerprint straight away, once, when you land on a locked box.
  useEffect(() => {
    const timer = setTimeout(() => {
      const now = store.box(box.id);
      if (!now || !(store.state.touchIDAvailable && now.usesTouchID) || !document.hasFocus() || store.showUnlock) return;
      store.do("unlockWithTouchID", { id: box.id });
    }, 700);
    return () => clearTimeout(timer);
  }, [box.id]);
  const hex = box.colorHex;
  return html`<div class="locked" style=${{ background: `radial-gradient(circle 420px at 50% 36%, ${rgba(hex, 0.13)}, ${rgba(hex, 0)})` }}>
    <div class="grow" />
    <div class="locked-tile">
      <span class="locked-glow" style=${{ boxShadow: `0 12px 80px ${rgba(hex, 0.35 * 0.72)}` }}>
        <${BoxAvatar} box=${box} size=${84} style=${{ filter: "saturate(0.55)", opacity: 0.72 }} />
      </span>
      <span class="locked-badge"><${Icon} name="lock.fill" size=${15} /></span>
    </div>
    <div class="locked-name">${box.name}</div>
    <div class="locked-note">${state.pendingOpen === box.id
      ? (canTouch ? `Use ${words.biometric} or the PIN to open this box` : "Enter the PIN to open this box")
      : "This box is locked"}</div>
    <div ref=${shake} class="locked-field"><${PINField} pin=${pin} onPin=${onPin} tint=${hex} onSubmit=${submit} width=${200} /></div>
    <div class="locked-status"><${PINStatus} wrong=${wrong} wrongText="That PIN isn't right" /></div>
    <${PrimaryButton} hex=${hex} class="locked-unlock" disabled=${pin.length < 4} onClick=${submit}>Unlock<//>
    ${canTouch ? html`<div class="locked-touch"><${TouchIDButton} tint=${hexCSS(hex)} action=${() => store.do("unlockWithTouchID", { id: box.id })} /></div>` : null}
    <div class="grow" />
    <div class="grow" />
  </div>`;
}

// MARK: Pieces

export function SectionTitle({ children }) { return html`<div class="section-title">${children}</div>`; }

function InfoRow({ label, trailing, children }) {
  return html`<div class="info-row">
    <div class="info-row-line">
      <span class="info-row-label">${label}</span>
      ${children}
      <span class="info-row-space" />
      ${trailing ? html`<span class="info-row-trailing">${trailing}</span>` : null}
    </div>
    <${Hairline} />
  </div>`;
}

function UsageRow({ label, percent, hex }) {
  const color = percent >= 95 ? "var(--danger)" : percent >= 80 ? "var(--warn)" : hexCSS(hex);
  return html`<div class="info-row">
    <div class="info-row-line">
      <span class="info-row-label">${label}</span>
      <span class="usage-track"><span class="usage-fill" style=${{ background: color, width: `max(${percent > 0 ? 5 : 0}px, ${Math.min(100, Math.max(0, percent))}%)` }} /></span>
      <span class="usage-value">${Math.round(percent)}%</span>
    </div>
    <${Hairline} />
  </div>`;
}

function AuditRow({ item }) {
  const mark = {
    pass: ["checkmark.circle.fill", "var(--ok)"],
    warn: ["exclamationmark.circle.fill", "var(--warn)"],
    fail: ["xmark.octagon.fill", "var(--danger)"],
  }[item.state];
  return html`<div class="audit-row">
    <div class="audit-row-line">
      <span class="audit-mark" style=${{ color: mark[1] }}><${Icon} name=${mark[0]} size=${15.5} /></span>
      <div class="audit-text">
        <div class="audit-title">${item.title}</div>
        <div class="audit-detail">${item.detail}</div>
      </div>
    </div>
    <${Hairline} />
  </div>`;
}

/** Banner(color:icon:title:detail:actionTitle:action:). `color` is a theme colour's name: "danger", "ok", "warn". */
export function Banner({ color, icon, title, detail, actionTitle, action, class: extra }) {
  return html`<div class=${cls("banner", color, extra)}>
    <${Icon} name=${icon} size=${17} class="banner-icon" />
    <div class="banner-text">
      <div class="banner-title">${title}</div>
      <div class="banner-detail">${detail}</div>
      ${actionTitle && action ? html`<${OutlineButton} compact class="banner-action" onClick=${action}>${actionTitle}<//>` : null}
    </div>
  </div>`;
}
