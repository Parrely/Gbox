// A stand-in for the core's BoxStore, for when the interface is opened in a plain browser (never in the app).
//
// It keeps boxes in memory and behaves as BoxStore.swift does: PINs, locking, hidden boxes, the cool-down after
// five wrong tries, selection, tabs, the desktop app opening and closing, the first sign-in guard, the audit.
// It answers every `store.*` call in windows/bridge/README.md and every call in windows/bridge/shell.md, and
// sends the event "store" after each change.
//
// ?scene=<name> starts it in one of the Mac app's render scenes (RenderCheck.swift) or one of the extra
// states listed in `scenes` below; &box=<name> and &tab=<chat|code|web|overview> change which box and tab are
// in front; &intro=1 plays the launch animation even in a scene.
import { mock, deliver, hasMock } from "../bridge.js";
import { words } from "../platform.js";
import { Slug, PIN } from "../shell/format.js";
import { Secrets } from "../shell/secrets.js";

const query = new URLSearchParams(location.search);
const scene = query.get("scene") || "";
const home = words.computer === "Mac" ? "/Users/dev" : "C:\\Users\\dev";
const slash = home.includes("\\") ? "\\" : "/";
const root = words.computer === "Mac" ? home + "/Library/Application Support/GBox" : home + "\\AppData\\Local\\GBox";

// MARK: BoxStore

const core = {
  /** BoxProfile, PIN included (the real core keeps a salt and a hash, and never sends either). */
  boxes: [],
  unlocked: new Set(),
  selection: null,
  tabs: {},
  failedAttempts: 0,
  lockoutUntil: null,
  pendingOpen: null,
  running: {},        // id -> pid
  launching: new Set(),
  foreign: [],
  snapshots: {},
  sizes: {},
  mcp: {},            // id -> { desktopMCP, codeMCP }
  chatStates: {},
  engineStates: {},
  freshlySignedIn: new Set(),
  regularAccountUUID: null,
  claudeApp: true,
  codexApp: true,
  pathInstalled: false,
  touchIDAvailable: false,
  /** What the stand-in for Touch ID / Windows Hello answers: true (the finger matched) or false (cancelled). */
  touchAnswers: true,
  secrets: {},        // id -> [{ name, value }]
  imports: {},        // id -> ImportRecord[]
  pages: {},          // web view id -> { url, history, at }
};

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => (Math.random() * 16 | 0).toString(16))).toUpperCase();
let nextPid = 4100;

const hasPIN = box => box.pin != null;
const isLocked = box => hasPIN(box) && !core.unlocked.has(box.id);
const isConcealed = box => box.isHidden && isLocked(box);
const visibleBoxes = () => core.boxes.filter(box => !isConcealed(box));
const find = id => core.boxes.find(box => box.id === id) || null;
/** A box the interface may ask about: there, and not locked. */
function open(id) {
  const box = find(id);
  if (!box || isLocked(box)) throw new Error("That box is locked.");
  return box;
}
const appName = box => (box.kind === "codex" ? "ChatGPT" : "Claude");
const suiteName = box => (box.kind === "codex" ? "Codex" : "Claude");

function codexAccount(box) {
  const state = core.engineStates[box.id];
  return box.kind === "codex" && state?.signedIn === true ? (state.account || null) : null;
}
function isSignedIn(box) {
  if (box.kind === "codex") return core.engineStates[box.id]?.signedIn === true || core.chatStates[box.id]?.signedIn === true;
  return !!core.snapshots[box.id]?.signedIn || core.chatStates[box.id]?.signedIn === true;
}
function boxesSharingAccount(box) {
  if (box.kind === "codex") {
    const account = codexAccount(box);
    if (!account) return [];
    return core.boxes.filter(other => other.id !== box.id && !isConcealed(other) && codexAccount(other) === account);
  }
  const desktop = core.snapshots[box.id]?.accountUUID || null;
  const org = core.chatStates[box.id]?.signedIn === true ? core.chatStates[box.id]?.org || null : null;
  if (!desktop && !org) return [];
  return core.boxes.filter(other => {
    if (other.id === box.id || isConcealed(other)) return false;
    if (desktop && core.snapshots[other.id]?.accountUUID === desktop) return true;
    return !!org && core.chatStates[other.id]?.signedIn === true && core.chatStates[other.id]?.org === org;
  });
}
function accountChanged(box) {
  if (box.kind === "codex") {
    const now = codexAccount(box);
    return !!box.pinnedAccount && !!now && box.pinnedAccount !== now;
  }
  const uuidNow = core.snapshots[box.id]?.accountUUID;
  if (box.pinnedAccount && uuidNow && box.pinnedAccount !== uuidNow) return true;
  const chat = core.chatStates[box.id];
  return !!box.pinnedOrg && chat?.signedIn === true && !!chat.org && box.pinnedOrg !== chat.org;
}
function othersRunning(box) {
  const names = core.boxes.filter(other => other.id !== box.id && other.kind === box.kind && core.running[other.id] != null)
    .map(other => (isConcealed(other) ? `${appName(box)} (another profile)` : other.name));
  return names.concat(core.foreign.filter(item => item.suite === box.kind).map(item => item.label));
}

/** Inspector.fileAudit, as it reads for a healthy box. `core.audits[id]` replaces an item by its id (a scene's). */
function fileAudit(box) {
  const servers = core.mcp[box.id] || { desktopMCP: [], codeMCP: [] };
  const count = new Set([...servers.desktopMCP, ...servers.codeMCP]).size;
  const items = [
    { id: "folders", title: "Private folders", detail: `Only your ${words.account} can read this box's files.`, state: "pass" },
    { id: "links", title: "No links out", detail: `Nothing in this box points into another box or your regular ${suiteName(box)} folders.`, state: "pass" },
    { id: "mcp", title: "MCP servers stay in this box",
      detail: count === 0 ? "None set up yet. Any you add are stored in this box only." : `${count} set up here; none touches another box.`, state: "pass" },
    { id: "terminal", title: `${words.terminal} pinned to this box`,
      detail: `gbox-${box.slug} uses this box's settings, sign-in and temp folder, and drops inherited API keys.`, state: "pass" },
  ];
  if (box.kind === "codex") {
    items.push({ id: "keychain", title: `Sign-ins kept out of the shared ${words.keychain}`,
                 detail: "Codex in this box stores its sign-in, and its MCP servers' sign-ins, in this box's own files.", state: "pass" });
  }
  const kept = (core.secrets[box.id] || []).length;
  if (kept) items.push({ id: "secrets", title: "Secrets stay in this box", detail: `${kept} kept in this box's own folder and handed to its own tools only.`, state: "pass" });
  return items;
}
core.problems = {};   // id -> AuditItem[] a scene swaps in

/** BoxStore.audit(for:) */
function audit(box) {
  const items = [{ id: "stores", title: "Own sign-in stores",
                   detail: `Chat, desktop app and ${words.terminal} each keep this box's sign-in in a store no other box can open.`, state: "pass" }];
  const shared = boxesSharingAccount(box);
  items.push(shared.length === 0
    ? { id: "account", title: "Account used by this box only", detail: isSignedIn(box) ? "No other box is signed in to this account." : "Not signed in yet.", state: "pass" }
    : { id: "account", title: `Account shared with ${shared.map(other => other.name).join(", ")}`,
        detail: "Two boxes on one account can see the same chats. Sign out of the wrong one.", state: "fail" });
  items.push(accountChanged(box)
    ? { id: "pin", title: "Signed in to a different account than before", detail: "This box was set up with another account. If that wasn't you, sign out.", state: "fail" }
    : { id: "pin", title: "Same account as when it was set up", detail: "GBox flags it if this box is ever signed in to a different account.", state: "pass" });
  for (const item of fileAudit(box)) items.push((core.problems[box.id] || []).find(other => other.id === item.id) || item);
  if (box.kind === "codex") {
    items.push({ id: "suite", title: "Kept apart from your regular Codex",
                 detail: "This box never reads or writes ~/.codex or the regular ChatGPT app's data. API keys in your shell don't reach it.", state: "pass" });
  } else {
    items.push({ id: "import", title: "Imports stay in this box",
                 detail: "Sessions imported here are copied into this box only. A session, or its folder, can never be in two boxes.", state: "pass" });
    if (core.foreign.some(item => item.suite === "claude")) {
      items.push({ id: "regular", title: "A Claude outside GBox is open",
                   detail: "Fine day to day. Close it during a box's first desktop sign-in so the sign-in link can't land there.", state: "warn" });
    }
  }
  return items;
}

/** A box as the interface may see it (types.js Box): no PIN, only whether there is one. */
function shown(box) {
  return {
    id: box.id, name: box.name, colorHex: box.colorHex, kind: box.kind, slug: box.slug, command: "gbox-" + box.slug,
    createdAt: box.createdAt, hasPIN: hasPIN(box), isHidden: hasPIN(box) && !!box.isHidden, usesTouchID: hasPIN(box) && !!box.usesTouchID,
    locked: isLocked(box), glyph: box.glyph ?? null, webPictures: box.webPictures === true,
    pinnedOrg: box.pinnedOrg ?? null, pinnedAccount: box.pinnedAccount ?? null,
  };
}

/** Everything BoxStore publishes (types.js StoreState). A locked box is named and nothing more is said about it. */
function storeState() {
  const visible = visibleBoxes();
  if (!visible.some(box => box.id === core.selection)) core.selection = visible[0]?.id ?? null;
  const state = {
    boxes: visible.map(shown), selection: core.selection, tabs: {}, anyUnlocked: core.unlocked.size > 0,
    lockoutUntil: core.lockoutUntil && core.lockoutUntil > Date.now() ? core.lockoutUntil : null,
    pendingOpen: visible.some(box => box.id === core.pendingOpen) ? core.pendingOpen : null,
    running: {}, launching: [], foreign: core.foreign, snapshots: {}, sizes: {}, extras: {}, audits: {}, chatStates: {}, engineStates: {},
    signedIn: {}, freshlySignedIn: [], accountChanged: {}, sharesRegular: {}, canImport: {},
    claudeApp: core.claudeApp, codexApp: core.codexApp, pathInstalled: core.pathInstalled, touchIDAvailable: core.touchIDAvailable,
    platform: words.computer === "Mac" ? "macos" : "windows", version: "1.4.0", home, root,
  };
  for (const box of visible) {
    const id = box.id;
    if (core.running[id] != null) state.running[id] = true;
    if (core.launching.has(id)) state.launching.push(id);
    if (isLocked(box)) continue;
    state.tabs[id] = core.tabs[id] || "chat";
    if (core.snapshots[id]) state.snapshots[id] = core.snapshots[id];
    if (core.sizes[id] != null) state.sizes[id] = core.sizes[id];
    state.extras[id] = core.mcp[id] || { desktopMCP: [], codeMCP: [] };
    state.audits[id] = audit(box);
    if (core.chatStates[id]) state.chatStates[id] = core.chatStates[id];
    if (core.engineStates[id]) state.engineStates[id] = core.engineStates[id];
    state.signedIn[id] = isSignedIn(box);
    if (core.freshlySignedIn.has(id)) state.freshlySignedIn.push(id);
    state.accountChanged[id] = accountChanged(box);
    state.sharesRegular[id] = box.kind === "claude" && !!core.snapshots[id]?.accountUUID && core.snapshots[id].accountUUID === core.regularAccountUUID;
    state.canImport[id] = box.kind === "claude";
  }
  for (const box of visible) if (isLocked(box)) state.audits[box.id] = [];
  return state;
}
function publish() { deliver("store", storeState()); }
function fail(message) { deliver("store.error", message); }

function registerFailure() {
  core.failedAttempts += 1;
  if (core.failedAttempts >= 5) {
    core.failedAttempts = 0;
    core.lockoutUntil = Date.now() + 30000;
    setTimeout(publish, 30050);
  }
}
const lockedOut = () => !!core.lockoutUntil && core.lockoutUntil > Date.now();

function addBox({ name, colorHex, suite = "claude", pin = null, hidden = false, touchID = false, glyph = null }, id = uuid()) {
  const clean = String(name || "").trim();
  const box = {
    id, name: clean, colorHex, kind: suite === "codex" ? "codex" : "claude",
    slug: Slug.make(clean, core.boxes.map(other => other.slug)), createdAt: Date.now(),
    pin: null, isHidden: false, usesTouchID: false, glyph: glyph || null, webPictures: false, pinnedOrg: null, pinnedAccount: null,
  };
  if (pin != null && PIN.isValid(pin)) {
    box.pin = String(pin); box.isHidden = !!hidden; box.usesTouchID = !!touchID;
    core.unlocked.add(box.id);
  }
  core.boxes.push(box);
  core.selection = box.id;
  core.sizes[box.id] = 45000;
  core.snapshots[box.id] = { accountUUID: null, signedIn: false, everLaunched: false, usage: null };
  return box;
}

function launch(box) {
  if (!(box.kind === "codex" ? core.codexApp : core.claudeApp)) return;
  core.launching.add(box.id);
  publish();
  setTimeout(() => {
    core.launching.delete(box.id);
    if (find(box.id)) {
      core.running[box.id] = nextPid++;
      core.snapshots[box.id] = { ...(core.snapshots[box.id] || { accountUUID: null, signedIn: false, usage: null }), everLaunched: true };
    }
    publish();
  }, 1200);
}

/** BoxStore.open(_:) */
function openApp(box) {
  if (isLocked(box)) {
    if (box.isHidden) return;
    core.selection = box.id;
    core.pendingOpen = box.id;
    return;
  }
  if (core.running[box.id] != null) return;   // the app comes forward
  if (!(box.kind === "codex" ? core.codexApp : core.claudeApp)) {
    fail(box.kind === "codex" ? "The ChatGPT desktop app isn't installed. Get it from chatgpt.com/download, then try again."
                              : "Claude isn't installed. Get it from claude.ai/download, then try again.");
    return;
  }
  const signedIn = !!core.snapshots[box.id]?.signedIn;
  if (box.kind === "claude" && !signedIn && othersRunning(box).length) {
    deliver("store.present", { signInGuard: box.id });
    return;
  }
  launch(box);
}

function closePages(id) { delete core.pages["web:" + id]; }

function lockAll() {
  if (core.unlocked.size === 0 && core.pendingOpen == null) return;
  for (const box of core.boxes) {
    if (box.isHidden && hasPIN(box)) delete core.running[box.id];
    if (hasPIN(box)) closePages(box.id);
  }
  core.unlocked.clear();
  core.pendingOpen = null;
}

// MARK: The calls in bridge/README.md

const change = handler => args => { const answer = handler(args); publish(); return answer; };

mock("store.get", async () => { await pinEngines(); return storeState(); });
mock("store.addBox", change(args => shown(addBox(args))));
mock("store.update", change(({ id, name, colorHex, pin, hidden, touchID, glyph }) => {
  const box = open(id);
  const clean = String(name || "").trim();
  if (clean !== box.name) {
    box.name = clean;
    box.slug = Slug.make(clean, core.boxes.filter(other => other.id !== id).map(other => other.slug));
  }
  box.colorHex = colorHex;
  if (glyph !== undefined) box.glyph = glyph || null;
  if (pin?.remove) box.pin = null;
  else if (pin?.set != null && PIN.isValid(pin.set)) { box.pin = String(pin.set); core.unlocked.add(id); }
  box.isHidden = hasPIN(box) ? !!hidden : false;
  box.usesTouchID = hasPIN(box) && !!touchID;
}));
mock("store.delete", change(({ id }) => {
  const box = open(id);
  if (core.running[id] != null) { fail(`Quit ${box.name} before deleting it.`); return; }
  closePages(id);
  core.boxes = core.boxes.filter(other => other.id !== id);
  for (const map of [core.chatStates, core.engineStates, core.tabs, core.snapshots, core.sizes, core.mcp, core.secrets, core.imports]) delete map[id];
  core.unlocked.delete(id);
  if (core.selection === id) core.selection = visibleBoxes()[0]?.id ?? null;
}));
mock("store.select", change(({ id }) => { if (visibleBoxes().some(box => box.id === id)) core.selection = id; }));
mock("store.setTab", change(({ id, tab }) => { if (["chat", "code", "web", "overview"].includes(tab) && find(id) && !isLocked(find(id))) core.tabs[id] = tab; }));
mock("store.selectAdjacent", change(({ delta }) => {
  const visible = visibleBoxes();
  if (!visible.length) return;
  const current = Math.max(0, visible.findIndex(box => box.id === core.selection));
  core.selection = visible[(current + delta + visible.length) % visible.length].id;
}));
mock("store.unlock", change(({ id, pin }) => {
  const box = find(id);
  if (!box || isConcealed(box) || lockedOut()) return false;
  if (box.pin !== String(pin)) { registerFailure(); return false; }
  core.failedAttempts = 0;
  core.unlocked.add(id);
  if (core.pendingOpen === id) { core.pendingOpen = null; openApp(box); }
  return true;
}));
mock("store.unlockAny", change(({ pin }) => {
  if (lockedOut()) return false;
  const matches = core.boxes.filter(box => isLocked(box) && box.pin === String(pin));
  if (!matches.length) { registerFailure(); return false; }
  core.failedAttempts = 0;
  for (const box of matches) core.unlocked.add(box.id);
  core.selection = matches[0].id;
  return true;
}));
mock("store.unlockWithTouchID", change(({ id }) => {
  const box = find(id);
  if (!box || isConcealed(box) || !isLocked(box) || !core.touchIDAvailable || !box.usesTouchID || !core.touchAnswers) return false;
  core.unlocked.add(id);
  if (core.pendingOpen === id) { core.pendingOpen = null; openApp(box); }
  return true;
}));
mock("store.unlockAnyWithTouchID", change(() => {
  if (!core.touchIDAvailable) return "nothing";
  const matches = core.boxes.filter(box => isLocked(box) && box.usesTouchID);
  // Asked for whether or not anything will open, so the prompt itself says nothing about hidden boxes.
  if (!core.touchAnswers) return "cancelled";
  if (!matches.length) return "nothing";
  for (const box of matches) core.unlocked.add(box.id);
  core.selection = matches[0].id;
  return "unlocked";
}));
mock("store.lockAll", change(lockAll));
mock("store.open", change(({ id }) => { const box = find(id); if (box && !isConcealed(box)) openApp(box); }));
mock("store.launch", change(({ id }) => launch(open(id))));
mock("store.closeOthersAndOpen", change(({ id }) => {
  const box = open(id);
  for (const other of core.boxes) if (other.id !== id && other.kind === box.kind) delete core.running[other.id];
  core.foreign = core.foreign.filter(item => item.suite !== box.kind);
  launch(box);
}));
mock("store.quit", change(({ id }) => { open(id); delete core.running[id]; }));
mock("store.othersRunning", ({ id }) => othersRunning(open(id)));
mock("store.addToPath", change(() => { core.pathInstalled = true; }));
mock("store.setWebPictures", change(({ id, always }) => { open(id).webPictures = !!always; }));
mock("store.trustCurrentAccount", change(({ id }) => {
  const box = open(id);
  const account = codexAccount(box) || core.snapshots[id]?.accountUUID;
  if (account) box.pinnedAccount = account;
  if (core.chatStates[id]?.signedIn === true && core.chatStates[id].org) box.pinnedOrg = core.chatStates[id].org;
}));
mock("store.boxesSharingAccount", ({ id }) => boxesSharingAccount(open(id)).map(shown));
mock("store.engineSignedIn", change(({ id, name }) => {
  const box = find(id);
  if (!box || isLocked(box)) return;
  core.engineStates[id] = { codeFolder: null, recentFolders: null, ...(core.engineStates[id] || {}), signedIn: true, account: name ?? null };
  if (box.kind === "codex" && name && !box.pinnedAccount) box.pinnedAccount = name;
}));

// MARK: The calls in bridge/shell.md

mock("store.previewCommand", ({ name, id }) => "gbox-" + Slug.make(String(name || "").trim(), core.boxes.filter(box => box.id !== id).map(box => box.slug)));

mock("window.close", () => { console.info("window.close: the window would hide to the tray"); });
mock("window.minimize", () => { console.info("window.minimize"); });
mock("window.toggleMaximize", () => { console.info("window.toggleMaximize"); });
mock("window.quit", () => { console.info("window.quit"); });
mock("terminal.open", ({ id }) => { console.info("terminal.open:", "gbox-" + open(id).slug); });
mock("box.reveal", ({ id }) => { console.info("box.reveal:", root + slash + "Boxes" + slash + open(id).id); });
mock("box.editCodexConfig", ({ id }) => { console.info("box.editCodexConfig:", open(id).name); });
mock("box.editDesktopMCP", ({ id }) => { console.info("box.editDesktopMCP:", open(id).name); });
mock("shell.openExternal", ({ url }) => {
  if (!/^https?:\/\//i.test(String(url))) throw new Error("Only web addresses can be opened.");
  console.info("shell.openExternal:", url);
});

// Secrets.swift
const maskedList = id => (core.secrets[id] || []).map(entry => ({ name: entry.name, masked: Secrets.masked(entry.value) }));
mock("secrets.list", ({ id }) => { open(id); return maskedList(id); });
mock("secrets.add", ({ id, entries }) => {
  open(id);
  const adding = Array.isArray(entries) ? entries : [];
  for (const entry of adding) {
    const problem = Secrets.nameProblem(String(entry.name)) ?? Secrets.valueProblem(String(entry.value));
    if (problem) return { problem };
  }
  const names = new Set(adding.map(entry => entry.name));
  const next = (core.secrets[id] || []).filter(entry => !names.has(entry.name)).concat(adding.map(entry => ({ name: entry.name, value: String(entry.value) })));
  if (next.length > Secrets.most) return { problem: `A box holds up to ${Secrets.most} secrets.` };
  const seen = new Set();
  for (const entry of next) {
    if (seen.has(entry.name.toUpperCase())) return { problem: `${entry.name} is listed twice.` };
    seen.add(entry.name.toUpperCase());
  }
  core.secrets[id] = next;
  publish();
  return { problem: null };
});
mock("secrets.remove", ({ id, name }) => {
  open(id);
  core.secrets[id] = (core.secrets[id] || []).filter(entry => entry.name !== name);
  publish();
  return { problem: null };
});

// Importer.swift: what the regular Claude app holds on this pretend computer.
const day = 86400000;
const regular = {
  currentAccount: "b0b7c1d2-4f1a-4d0e-9c55-2f6f0d9a7e21",
  candidates: [
    ["a1", "Checkout flow redesign", "b0b7c1d2-4f1a-4d0e-9c55-2f6f0d9a7e21", "Projects/storefront", false, 482000, 3 * 3600000, false, 18400000],
    ["a2", "Fix flaky date tests", "b0b7c1d2-4f1a-4d0e-9c55-2f6f0d9a7e21", "Projects/storefront", false, 96000, day, false, 18400000],
    ["a3", "Notes on the pricing page", "b0b7c1d2-4f1a-4d0e-9c55-2f6f0d9a7e21", "Documents/Claude/scratch-41", true, 23000, 6 * day, true, 12000],
    ["b1", "Garden planner prototype", "77aa10c4-9e02-4b7b-a1f3-5d1c8e3b90ab", "Projects/garden", false, 1240000, 2 * day, false, 64800000],
    ["b2", "Recipe importer", "77aa10c4-9e02-4b7b-a1f3-5d1c8e3b90ab", "Projects/recipes", false, 310000, 20 * day, false, 2300000],
  ].map(([id, title, account, folder, scratch, bytes, ago, archived, folderBytes]) => ({
    id, title, account, folder: home + slash + folder.split("/").join(slash), scratch, folderExists: true, bytes,
    lastActive: Date.now() - ago, archived, folderBytes,
  })),
};
/** Which visible box, other than `id`, holds each session, folder or account. A hidden box is never named. */
function elsewhere(id) {
  const out = { sessions: {}, folders: {}, accounts: {} };
  for (const box of core.boxes) {
    if (box.id === id || isConcealed(box)) continue;
    for (const record of core.imports[box.id] || []) { out.sessions[record.session] = { name: box.name }; out.folders[record.source] = { name: box.name }; }
    const account = core.snapshots[box.id]?.accountUUID;
    if (account) out.accounts[account.toLowerCase()] = { name: box.name };
  }
  return out;
}
mock("import.load", ({ id }) => {
  const box = open(id);
  if (box.kind !== "claude") return { candidates: [], folderBytes: {}, imported: [], currentAccount: null, elsewhere: { sessions: {}, folders: {}, accounts: {} }, ownAccounts: [] };
  // Anything tied to a hidden, locked box is left out altogether.
  const concealed = new Set();
  for (const other of core.boxes) {
    if (!isConcealed(other)) continue;
    const account = core.snapshots[other.id]?.accountUUID;
    if (account) concealed.add(account.toLowerCase());
    for (const record of core.imports[other.id] || []) concealed.add(record.session);
  }
  const candidates = regular.candidates.filter(candidate => !concealed.has(candidate.account) && !concealed.has(candidate.id));
  const own = core.snapshots[id]?.accountUUID;
  return {
    candidates: candidates.map(({ folderBytes, ...candidate }) => candidate),
    folderBytes: Object.fromEntries(candidates.map(candidate => [candidate.id, candidate.folderBytes])),
    imported: (core.imports[id] || []).map(record => record.session),
    currentAccount: regular.currentAccount, elsewhere: elsewhere(id), ownAccounts: own ? [own.toLowerCase()] : [],
  };
});
mock("import.run", async ({ id, session }) => {
  const box = open(id);
  const candidate = regular.candidates.find(other => other.id === session);
  if (!candidate) throw new Error("That session is no longer there to import.");
  if ((core.imports[id] || []).some(record => record.session === session)) throw new Error("That session is already in this box.");
  const others = elsewhere(id);
  const owner = others.accounts[candidate.account];
  if (owner) throw new Error(`That session belongs to the account ${owner.name} uses, so it stays out of this box.`);
  const holder = others.sessions[session] || others.folders[candidate.folder];
  if (holder) throw new Error(`That session is already in ${holder.name}. A session can be in one box only.`);
  for (let step = 1; step <= 10; step++) {
    await new Promise(done => setTimeout(done, 90));
    deliver("import.progress", { id, session, fraction: step / 10 });
  }
  const name = candidate.folder.split(slash).pop();
  const record = { session, title: candidate.title, source: candidate.folder, importedAt: Date.now(),
                   folder: root + slash + "Boxes" + slash + box.id + slash + "imports" + slash + name };
  core.imports[id] = [...(core.imports[id] || []), record];
  return record;
});
mock("import.records", ({ id }) => { open(id); return core.imports[id] || []; });

// ChatController: the box's page. Here an <iframe> shows a page drawn on the spot (see webPage below).
function pageState(id) {
  const page = core.pages[id];
  return { id, url: page ? page.history[page.at] : null, title: "", loading: false, progress: 1,
           canGoBack: !!page && page.at > 0, canGoForward: !!page && page.at < page.history.length - 1, failure: null };
}
function loadPage(id, change) {
  deliver("webview.state", { ...pageState(id), loading: true, progress: 0.3 });
  setTimeout(() => { change(); deliver("webview.state", pageState(id)); }, 350);
}
const suiteHome = id => (find(id.slice(4))?.kind === "codex" ? "https://chatgpt.com/" : "https://claude.ai/");
mock("chat.controller", ({ id }) => {
  open(id);
  const view = "web:" + id;
  if (!core.pages[view]) core.pages[view] = { history: [suiteHome(view)], at: 0 };
  return pageState(view);
});
mock("webview.navigate", ({ id, url }) => {
  if (!/^https:\/\//i.test(String(url))) throw new Error("That address can't be opened here.");
  const page = core.pages[id] || (core.pages[id] = { history: [], at: -1 });
  loadPage(id, () => { page.history = page.history.slice(0, page.at + 1).concat(url); page.at = page.history.length - 1; });
});
mock("webview.back", ({ id }) => { const page = core.pages[id]; if (page && page.at > 0) loadPage(id, () => { page.at -= 1; }); });
mock("webview.forward", ({ id }) => { const page = core.pages[id]; if (page && page.at < page.history.length - 1) loadPage(id, () => { page.at += 1; }); });
mock("webview.reload", ({ id }) => {
  const page = core.pages[id] || (core.pages[id] = { history: [suiteHome(id)], at: 0 });
  loadPage(id, () => { void page; });
});
for (const name of ["webview.show", "webview.bounds", "webview.hide", "webview.close"]) if (!hasMock(name)) mock(name, () => null);

/** A page for the <iframe> that stands in for the box's web view: says where the real page would be. */
function webPage(controller) {
  const address = controller.url || controller.home;
  const signedIn = core.chatStates[controller.boxID]?.signedIn === true;
  const body = `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:grid;place-items:center;background:#262624;color:#C2C0B6;font:14px system-ui,sans-serif">
    <div style="text-align:center"><div style="font-size:22px;color:#FAF9F5;margin-bottom:8px">${address.replace(/[<&]/g, "")}</div>
    <div>${signedIn ? "This box's own page, signed in." : "This box's own sign-in page."}</div>
    <div style="margin-top:6px;color:#8a887f">In the app this is a separate web view kept in the box's own folder.</div></div></body>`;
  return "data:text/html;charset=utf-8," + encodeURIComponent(body);
}

globalThis.__gboxStandIn = {
  hub: null,
  webPage,
  skipIntro: !!scene && query.get("intro") !== "1",
  /** For trying things from the console: __gboxStandIn.core.touchAnswers = false, then publish(). */
  core, publish,
};

// MARK: Scenes

function box(name, colorHex, extra = {}, id = undefined) {
  return addBox({ name, colorHex, ...extra }, id);
}
function signInEngine(made, account) {
  core.engineStates[made.id] = { codeFolder: null, recentFolders: null, signedIn: true, account };
  if (made.kind === "codex") made.pinnedAccount = account;
}
function signInDesktop(made, account, usage = null) {
  core.snapshots[made.id] = { accountUUID: account, signedIn: true, everLaunched: true, usage };
  core.chatStates[made.id] = { signedIn: true, org: "org-" + account.slice(0, 8) };
  made.pinnedAccount = account;
}
/** The three boxes of the Mac app's render scenes 03 to 14. */
function renderBoxes({ clientSignedIn = true } = {}) {
  const work = box("Work", "4C8DFF", { glyph: "sf:briefcase.fill" });
  const personal = box("Personal", "F5A524");
  const client = box("Client", "34D399", { suite: "codex" }, "FBF6256F-3C1D-4E6B-9A55-0D2C7E41B8A3");
  client.createdAt = new Date(2026, 11, 6, 21, 30).getTime();
  signInEngine(work, "fake@example.com");
  if (clientSignedIn) signInEngine(client, "dev@example.com");
  else core.engineStates[client.id] = { codeFolder: null, recentFolders: null, signedIn: false, account: null };
  return { work, personal, client };
}
const front = (made, tab) => { core.selection = made.id; core.tabs[made.id] = tab; };

/** After the first frame: opens a sheet, as the Mac scene has one open. */
const later = [];
const present = what => later.push(() => deliver("store.present", what));

const scenes = {
  "01-welcome"() {},
  "02-new-box"() { present({ editor: { mode: "new" } }); },
  "02b-edit-box"() {
    const work = box("Work", "4C8DFF", { glyph: "sf:briefcase.fill" });
    box("Personal", "F5A524");
    core.selection = work.id;
    later.push(async () => {
      const { store } = await import("../store.js");
      store.set({ editor: { mode: "edit", box: store.box(work.id) } });
    });
  },
  "03-codex-signed-out"() { const { client } = renderBoxes({ clientSignedIn: false }); front(client, "chat"); },
  "04-codex-chat-empty"() { const { client } = renderBoxes(); front(client, "chat"); },
  "05-codex-chat-turn"() { const { client } = renderBoxes(); front(client, "chat"); },
  "06-codex-command-approval"() { const { client } = renderBoxes(); front(client, "chat"); },
  "07-codex-question"() { const { client } = renderBoxes(); front(client, "chat"); },
  "07a-codex-pictures"() { const { client } = renderBoxes(); front(client, "chat"); },
  "08-codex-code-file-approval"() { const { client } = renderBoxes(); front(client, "code"); },
  "09-codex-code-done"() { const { client } = renderBoxes(); front(client, "code"); },
  "10-codex-overview"() { const { client } = renderBoxes(); front(client, "overview"); },
  "11-claude-chat"() { const { work } = renderBoxes(); front(work, "chat"); },
  "12-claude-tool-screenshot"() { const { work } = renderBoxes(); front(work, "chat"); },
  "13-claude-built"() { const { work } = renderBoxes(); front(work, "code"); },
  "14-claude-preview-panel"() { const { work } = renderBoxes(); front(work, "code"); },
  "15-overview"() {
    const { work } = renderBoxes(); front(work, "overview");
    core.secrets[work.id] = [{ name: "ROBLOX_OPEN_CLOUD_KEY", value: "render-only-value-7f3a" }, { name: "GITHUB_TOKEN", value: "render-only-value-91c2" }];
  },

  // States the Mac app's pictures don't include.
  /** A Claude box's Overview with its desktop app signed in, usage, MCP servers and a PIN. */
  "claude-overview"() {
    const { work } = renderBoxes(); front(work, "overview");
    signInDesktop(work, "B0B7C1D2-4F1A-4D0E-9C55-2F6F0D9A7E21", { fiveHour: 42, weekly: 83, asOf: Date.now() - 5 * 60000 });
    core.mcp[work.id] = { desktopMCP: ["filesystem"], codeMCP: ["github", "linear", "sentry", "postgres", "figma"] };
    core.running[work.id] = nextPid++;
    core.pathInstalled = true;
    work.pin = "1234"; work.usesTouchID = true; core.unlocked.add(work.id); core.touchIDAvailable = true;
  },
  /** A locked box in front. Its PIN is 1234. */
  "locked"() {
    const { work, personal } = renderBoxes();
    personal.pin = "1234"; personal.usesTouchID = true; core.touchIDAvailable = true; core.touchAnswers = false;
    front(work, "chat"); core.selection = personal.id;
  },
  /** The unlock sheet, with a hidden box (PIN 2468) that only it can reach. */
  "unlock"() {
    const { work } = renderBoxes(); front(work, "overview");
    box("Secret", "9B7BFF", { pin: "2468", hidden: true });
    core.unlocked.clear(); core.selection = work.id; core.touchIDAvailable = true; core.touchAnswers = false;
    present({ showUnlock: true });
  },
  "delete"() {
    const { personal } = renderBoxes(); front(personal, "overview");
    later.push(async () => { const { store } = await import("../store.js"); store.set({ pendingDelete: store.box(personal.id) }); });
  },
  /** Another Claude is open, so a box's first desktop sign-in asks to be alone. */
  "sign-in-guard"() {
    const { work, personal } = renderBoxes(); front(personal, "overview");
    signInDesktop(work, "B0B7C1D2-4F1A-4D0E-9C55-2F6F0D9A7E21");
    core.running[work.id] = nextPid++;
    core.foreign = [{ pid: 811, label: "Claude (regular profile)", suite: "claude" }];
    present({ signInGuard: personal.id });
  },
  /** The first sign-in walk-through: the desktop app is open and not signed in yet. */
  "setup"() { const { personal } = renderBoxes(); front(personal, "overview"); core.running[personal.id] = nextPid++; },
  /** The import sheet. Personal holds one account, so its sessions stay out of Work. */
  "import"() {
    const { work, personal } = renderBoxes(); front(work, "overview");
    signInDesktop(work, "B0B7C1D2-4F1A-4D0E-9C55-2F6F0D9A7E21");
    signInDesktop(personal, "77AA10C4-9E02-4B7B-A1F3-5D1C8E3B90AB");
    later.push(() => { [...document.querySelectorAll(".info-row .btn-link")].find(node => node.textContent.startsWith("Import sessions"))?.click(); });
  },
  "web"() { const { work } = renderBoxes(); front(work, "web"); core.chatStates[work.id] = { signedIn: true, org: "org-work" }; },
  "web-sign-in"() { const { work } = renderBoxes(); front(work, "web"); core.chatStates[work.id] = { signedIn: false, org: null }; },
  /** Everything that can be wrong at once: a shared account, a changed account, a failed check, a missing app. */
  "attention"() {
    const { work, personal } = renderBoxes(); front(personal, "overview");
    signInDesktop(work, "B0B7C1D2-4F1A-4D0E-9C55-2F6F0D9A7E21");
    signInDesktop(personal, "B0B7C1D2-4F1A-4D0E-9C55-2F6F0D9A7E21");
    personal.pinnedAccount = "11111111-2222-3333-4444-555555555555";
    core.regularAccountUUID = "B0B7C1D2-4F1A-4D0E-9C55-2F6F0D9A7E21";
    core.problems[personal.id] = [{ id: "links", title: "A link leaves this box", detail: "claude-config/projects points into another box's files. Remove it.", state: "fail" },
                                  { id: "terminal", title: `${words.terminal} command missing`, detail: "gbox-personal isn't in place yet. Reopen GBox to rewrite it.", state: "warn" }];
    core.launching.add(work.id);
  },
};

if (scene) {
  const build = scenes[scene];
  if (build) build(); else console.warn(`No scene named "${scene}". There are: ${Object.keys(scenes).join(", ")}`);
  const wantedBox = query.get("box"), wantedTab = query.get("tab");
  const named = wantedBox ? core.boxes.find(other => other.name.toLowerCase() === wantedBox.toLowerCase()) : null;
  if (named) core.selection = named.id;
  if (wantedTab && core.selection && ["chat", "code", "web", "overview"].includes(wantedTab)) core.tabs[core.selection] = wantedTab;
} else {
  // No scene: the app as a first run finds it, with nothing in it.
}

/**
 * RenderCheck sets each scene's engine sign-in by hand (`store.engines.auth(for: box).state = .signedIn(…)`).
 * The same here, while there is no stand-in for the engine itself (dev/mock-engine.js) to say it.
 */
let pinned = false;
async function pinEngines() {
  if (pinned) return;
  pinned = true;
  // After the views are listening (a view starts listening a moment after it is first drawn).
  for (const run of later) setTimeout(run, 400);
  if (!scene) return;
  const open = core.boxes.filter(made => !isLocked(made));
  const signedIn = made => core.engineStates[made.id]?.signedIn === true;
  try {
    if (hasMock("engine.binary")) {
      // The engine's own stand-in (dev/mock-engine.js) is loaded: tell it who is signed in.
      const { standIn } = await import("./mock-engine.js");
      for (const made of open) { standIn.addBox({ id: made.id, kind: made.kind, locked: false }); standIn.setSignedIn(made.id, signedIn(made), made.kind);
        // The pretend Codex answers with whatever name its sign-in file holds: the scene's own.
        const account = core.engineStates[made.id]?.account;
        if (made.kind === "codex" && signedIn(made) && account) standIn.files.write(standIn.join(standIn.paths(made.id).codexHome, "fake-signed-in"), account);
      }
      return;
    }
    const { hub } = await import("../engine/index.js");
    if (!hub) return;
    for (const made of open) {
      const auth = hub.auth(shown(made));
      auth.refresh = async () => {};
      auth.state = signedIn(made) ? { kind: "signedIn", name: core.engineStates[made.id].account ?? null } : { kind: "signedOut" };
    }
  } catch (error) {
    console.warn("engine stand-in", error);
  }
}
