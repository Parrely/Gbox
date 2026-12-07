// Stand-ins for the frame of the Chat and Code tabs (js/engineview/index.js and the files beside it).
//
// Two things live here:
//   1. A stand-in for every core call the frame makes (windows/bridge/frame.md), registered with mock().
//      Importing this file is enough to make them answer in a plain browser.
//   2. A pretend engine: FakeSession and FakeAuth, with the Mac model's property and method names, and a
//      FakeHub that hands them out. dev-frame.html uses them (through fake-frame-engine.js) to show the frame
//      in each of its states without the real model, the shell or the conversation being there.
import { Observable, baseName } from "../lib.js";
import { mock } from "../bridge.js";

// MARK: The core's calls

const home = "/Users/dev";
const pretend = { branch: "main", clipboard: [], saved: {} };
/** Lets a page decide what the stand-ins answer: fakeCore.branch = null, fakeCore.clipboard = [{path, isDirectory}] … */
export const fakeCore = pretend;

/** A small picture drawn on the spot, standing in for a picture file's bytes. */
function samplePicture(seed) {
  const canvas = document.createElement("canvas");
  canvas.width = 640; canvas.height = 420;
  const context = canvas.getContext("2d");
  const hue = [...String(seed)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
  const fill = context.createLinearGradient(0, 0, 640, 420);
  fill.addColorStop(0, `hsl(${hue}, 70%, 62%)`);
  fill.addColorStop(1, `hsl(${(hue + 60) % 360}, 70%, 38%)`);
  context.fillStyle = fill;
  context.fillRect(0, 0, 640, 420);
  context.fillStyle = "rgba(255, 255, 255, 0.85)";
  context.beginPath(); context.arc(470, 130, 70, 0, Math.PI * 2); context.fill();
  return canvas.toDataURL("image/png").split(",")[1];
}

mock("frame.pickFolder", () => {
  const typed = window.prompt("Stand-in for the folder picker. A folder's path:", home + "/Projects/site");
  return typed ? typed.trim() : null;
});
mock("frame.pickFiles", ({ directories }) => {
  const typed = window.prompt(`Stand-in for the file picker${directories ? " (folders end in /)" : ""}. Paths, separated by commas:`,
                              home + "/Desktop/notes.txt, " + home + "/Desktop/shot.png");
  if (!typed) return [];
  return typed.split(",").map(one => one.trim()).filter(Boolean)
    .map(path => ({ path: path.replace(/[\\/]+$/, ""), isDirectory: /[\\/]$/.test(path) }));
});
mock("frame.pictureData", ({ path }) => ({ data: samplePicture(baseName(path)), mediaType: "image/png" }));
mock("frame.clipboardFiles", () => pretend.clipboard);
mock("frame.gitBranch", ({ folder }) => (folder ? pretend.branch : null));
mock("frame.showInFileManager", ({ path }) => { console.info("show in file manager:", path); });
mock("frame.savedMCP", ({ box }) => [...(pretend.saved[box] || [])].sort());

// MARK: A pretend engine

export const CodexModes = {
  readOnly: "codex-read", standard: "codex-auto", full: "codex-full",
  all: [{ value: "codex-read", name: "Read only" }, { value: "codex-auto", name: "Auto" }, { value: "codex-full", name: "Full access" }],
};

export const ToolText = {
  oneLine(text, limit = 160) {
    const flat = String(text).split(/\r?\n/).filter(Boolean).join(" ");
    return [...flat].length > limit ? [...flat].slice(0, limit).join("") + "…" : flat;
  },
  modelName(id) {
    const wordsOut = [], numbers = [];
    for (const part of String(id).replace("claude-", "").split("-").filter(Boolean)) {
      if (/^\d+$/.test(part)) { if (part.length < 6) numbers.push(part); }
      else wordsOut.push(part.slice(0, 1).toUpperCase() + part.slice(1));
    }
    return [...wordsOut, ...(numbers.length ? [numbers.join(".")] : [])].join(" ");
  },
};

export const KnownMCP = {
  available: [{ name: "Roblox_Studio", label: "Roblox Studio", command: ["C:\\Program Files\\Roblox\\StudioMCP.exe"] }],
  split(line) {
    const out = [];
    let current = "", quote = null, started = false;
    for (const character of String(line)) {
      if (quote) { if (character === quote) quote = null; else current += character; }
      else if (character === '"' || character === "'") { quote = character; started = true; }
      else if (character === " " || character === "\t") { if (started || current) { out.push(current); current = ""; started = false; } }
      else current += character;
    }
    if (started || current) out.push(current);
    return out;
  },
};

/** UsageLimit.resetText */
export function resetText(limit) {
  if (limit.resets == null) return "";
  const when = new Date(limit.resets), today = new Date();
  const time = when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (when.toDateString() === today.toDateString()) return "Resets at " + time;
  return "Resets " + when.toLocaleDateString("en-US", { weekday: "short" }) + " " + time;
}

let counter = 0;
const nextID = prefix => `${prefix}-${++counter}`;

export class FakeSession extends Observable {
  items = [];
  busy = false;
  asks = [];
  servers = [];
  models = [];
  model = null;
  sessionID = null;
  failure = null;
  preview = null;
  recents = [];
  live = false;
  steps = [];
  turnStarted = null;
  lastTurnSeconds = null;
  contextUsed = null;
  commands = [];
  limits = [];
  plan = null;
  permissionMode = "default";
  chosenModel = null;
  effort = null;
  folder = null;
  resumedTitle = null;
  recentFolders = [];
  files = ["README.md", "src/", "src/app.js", "src/styles.css", "package.json", "docs/", "docs/setup.md"];

  constructor(box, mode) {
    super();
    this.box = box;
    this.mode = mode;
    if (mode === "chat") this.folder = home + "/GBox/boxes/" + box.slug + "/chat";
    if (box.kind === "codex") this.permissionMode = CodexModes.standard;
  }

  get modeChoices() {
    return this.box.kind === "codex" ? CodexModes.all
      : [{ value: "default", name: "Ask before acting" }, { value: "acceptEdits", name: "Accept edits" }, { value: "plan", name: "Plan only" }, { value: "auto", name: "Auto" }];
  }
  get isEmpty() { return this.items.length === 0; }
  get title() {
    if (this.resumedTitle) return this.resumedTitle;
    const first = this.items.find(item => item.kind === "user");
    return first ? ToolText.oneLine(first.text, 70) : null;
  }
  get otherFolders() { return this.recentFolders.filter(path => path !== this.folder); }
  get modelMenu() {
    const seen = new Set(), out = [];
    for (const choice of this.models) {
      if (choice.value === "default") continue;
      const key = choice.resolved ?? choice.value;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(choice.resolved ? { ...choice, name: ToolText.modelName(choice.resolved) } : choice);
    }
    return out.length ? out : this.models;
  }
  isCurrent(choice) {
    if (this.model && choice.resolved) return choice.resolved === this.model;
    return choice.value === (this.chosenModel ?? this.model);
  }
  get currentModelName() {
    if (this.box.kind === "codex") {
      const current = this.chosenModel ?? this.model;
      return this.models.find(choice => choice.value === current)?.name ?? current ?? "Model";
    }
    if (this.model) return ToolText.modelName(this.model);
    const match = this.chosenModel ? this.models.find(choice => choice.value === this.chosenModel) : null;
    if (match) return match.resolved ? ToolText.modelName(match.resolved) : match.name;
    return this.models[0]?.resolved ? ToolText.modelName(this.models[0].resolved) : "Model";
  }
  get effortLevels() { return (this.models.find(choice => this.isCurrent(choice)) ?? this.models[0])?.efforts ?? []; }

  warmUp() { this.live = true; this.loadRecents(); }
  loadRecents() { this.emit(); }
  askUsage() { console.info("askUsage"); }
  send(text, attachments = []) {
    const clean = String(text).trim();
    if ((!clean && !attachments.length) || this.folder == null) return;
    if (!attachments.length && ["/new", "/clear"].includes(clean.toLowerCase())) { this.newConversation(); return; }
    if (attachments.length) this.items = [...this.items, { id: nextID("a"), kind: "media", media: attachments.map(one => ({ id: one.id, name: one.name, thumbnail: one.thumbnail })) }];
    if (clean) this.items = [...this.items, { id: nextID("u"), kind: "user", text: clean }];
    this.busy = true;
    this.turnStarted ??= Date.now();
    this.lastTurnSeconds = null;
    if (!this.sessionID) {
      this.sessionID = nextID("session");
      this.recents = [{ id: this.sessionID, title: ToolText.oneLine(clean || attachments[0].name, 70), date: Date.now(), file: "", folder: this.mode === "code" ? this.folder : null, imported: false }, ...this.recents];
    }
    this.emit();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish("Here is a stand-in reply to “" + (clean || "your files") + "”."), 2600);
  }
  finish(reply) {
    if (!this.busy) return;
    this.items = [...this.items, { id: nextID("r"), kind: "assistant", text: reply }];
    this.lastTurnSeconds = Math.round((Date.now() - (this.turnStarted ?? Date.now())) / 1000);
    this.busy = false;
    this.turnStarted = null;
    this.contextUsed = Math.min(1, (this.contextUsed ?? 0.05) + 0.04);
    this.emit();
  }
  interrupt() { if (this.busy) { clearTimeout(this.timer); this.busy = false; this.turnStarted = null; this.emit(); } }
  reset() {
    clearTimeout(this.timer);
    Object.assign(this, { items: [], busy: false, asks: [], preview: null, steps: [], turnStarted: null, lastTurnSeconds: null,
                          contextUsed: null, sessionID: null, resumedTitle: null, failure: null });
    this.emit();
  }
  newConversation() { this.reset(); this.warmUp(); }
  setFolder(path) {
    if (this.mode !== "code") return;
    this.recentFolders = [path, ...this.recentFolders.filter(one => one !== path)].slice(0, 12);
    this.folder = path;
    this.newConversation();
  }
  resume(summary) {
    this.reset();
    if (this.mode === "code" && summary.folder && summary.folder !== this.folder) this.folder = summary.folder;
    this.items = [{ id: nextID("u"), kind: "user", text: summary.title }, { id: nextID("r"), kind: "assistant", text: "This is where that conversation would be read back." }];
    this.resumedTitle = summary.title;
    this.sessionID = summary.id;
    this.emit();
  }
  chooseModel(value) {
    this.chosenModel = value;
    const choice = this.models.find(one => one.value === value);
    this.model = choice?.resolved ?? value;
    this.emit();
  }
  chooseEffort(value) { this.effort = value; this.emit(); }
  choosePermissionMode(value) { this.permissionMode = value; this.emit(); }
  commandMatches(draft) {
    if (!draft.startsWith("/") || draft.includes(" ") || draft.includes("\n")) return [];
    const query = draft.slice(1).toLowerCase();
    const all = [{ name: "new", detail: this.mode === "chat" ? "Start a new chat" : "Start a new session", hint: "" }, ...this.commands];
    if (!query) return all;
    return [...all.filter(one => one.name.toLowerCase().startsWith(query)),
            ...all.filter(one => !one.name.toLowerCase().startsWith(query) && one.name.toLowerCase().includes(query))];
  }
  suggestFiles(query) {
    const wanted = query.toLowerCase();
    return new Promise(resolve => setTimeout(() => resolve(this.files.filter(file => file.toLowerCase().includes(wanted))), 60));
  }
  placed(attachment) { return attachment.path; }
}

export class FakeAuth extends Observable {
  state = { kind: "checking" };
  signInURL = null;
  signInProblem = null;
  account = "dev@example.com";
  constructor(box) { super(); this.box = box; }
  get isSignedIn() { return this.state.kind === "signedIn"; }
  set(state, more = {}) { this.state = state; Object.assign(this, more); this.emit(); }
  refresh() { console.info("auth.refresh"); }
  signIn({ show } = {}) {
    if (this.state.kind === "signingIn") return Promise.resolve(false);
    this.set({ kind: "signingIn" }, { signInProblem: null });
    show?.("https://example.com/sign-in");
    return new Promise(resolve => {
      this.pending = setTimeout(() => { this.set({ kind: "signedIn", name: this.account }); resolve(true); }, 3000);
    });
  }
  cancelSignIn() { clearTimeout(this.pending); if (this.state.kind === "signingIn") this.set({ kind: "signedOut" }); }
  signOut(done) {
    return new Promise(resolve => setTimeout(() => { this.set({ kind: "signedOut" }); done?.(); resolve(); }, 300));
  }
}

export class FakeHub {
  sessions = new Map();
  auths = new Map();
  session(box, mode) {
    const key = box.id + "|" + mode;
    if (!this.sessions.has(key)) this.sessions.set(key, new FakeSession(box, mode));
    return this.sessions.get(key);
  }
  auth(box) {
    if (!this.auths.has(box.id)) this.auths.set(box.id, new FakeAuth(box));
    return this.auths.get(box.id);
  }
  stop(id) { for (const [key, session] of this.sessions) if (key.startsWith(id)) session.reset(); }
  restart(id) { console.info("restart engines of", id); }
  close(id) { this.stop(id); }
  closeAll() {}
  addMCP(box, name, command) {
    return new Promise(resolve => setTimeout(() => {
      if (!command.length) { resolve("Enter the command that starts the server."); return; }
      if (name.toLowerCase() === "bad") { resolve("error: a server named bad could not be added (stand-in failure)"); return; }
      pretend.saved[box.id] = [...new Set([...(pretend.saved[box.id] || []), name])];
      for (const mode of ["chat", "code"]) {
        const session = this.session(box, mode);
        if (!session.servers.some(server => server.name === name)) session.servers = [...session.servers, { name, status: "pending" }];
        session.emit();
        setTimeout(() => { session.servers = session.servers.map(server => server.name === name ? { ...server, status: "connected" } : server); session.emit(); }, 1200);
      }
      resolve(null);
    }, 500));
  }
  removeMCP(box, name) {
    return new Promise(resolve => setTimeout(() => {
      pretend.saved[box.id] = (pretend.saved[box.id] || []).filter(one => one !== name);
      for (const mode of ["chat", "code"]) {
        const session = this.session(box, mode);
        session.servers = session.servers.filter(server => server.name !== name);
        session.emit();
      }
      resolve();
    }, 300));
  }
}
export const fakeHub = new FakeHub();
