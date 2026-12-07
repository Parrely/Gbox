// Stand-ins for the core's engine calls (windows/bridge/engine.md), used only where there is no core: a plain
// browser tab, and the tests in windows/tests/engine.
//
// `engine.start` runs a pretend engine: scripts/fake-claude.py and scripts/fake-codex.py, ported line for line,
// so the same prompts get the same replies, tool calls, permission asks, questions, pictures, task lists, usage,
// models and MCP status as the Mac app's own self-test and render scenes get. Like the Python, each pretend
// engine reads one line at a time and does nothing else while a turn is running. Files live in a small tree
// in memory. Nothing here reaches the network or the disk.
//
// `standIn` (exported) is how a scene or a test sets the stage: which boxes exist, who is signed in, what
// files are there, and "visiting" a pretend sign-in page.
import { call, deliver, hasMock, mock } from "../bridge.js";
import { platform } from "../platform.js";
import { clock, uuid } from "../engine/clock.js";
import { EngineAuth } from "../engine/auth.js";
import { CodexRuntime } from "../engine/codex.js";

// The pretend sign-in pages are on localhost; EngineAuth lets those through only when this is set.
EngineAuth.selfTest = true;

const mac = platform === "macos";
const sep = mac ? "/" : "\\";
const home = mac ? "/Users/you" : "C:\\Users\\you";
const dataRoot = mac ? home + "/Library/Application Support/GBox" : home + "\\AppData\\Roaming\\GBox";

function join(...parts) { return parts.filter(part => part !== "").join(sep); }
function norm(path) {
  let out = String(path);
  while (out.length > 1 && (out.endsWith(sep) || out.endsWith("/"))) out = out.slice(0, -1);
  return out;
}
function lastPart(path) { return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1); }
function copy(value) { return value === undefined ? null : JSON.parse(JSON.stringify(value)); }
function hex(count) { return uuid().replaceAll("-", "").toLowerCase().slice(0, count); }
function lowerUUID() { return uuid().toLowerCase(); }
function seconds() { return Math.floor(clock.now() / 1000); }

// MARK: Bytes

function toBase64(bytes) {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode.apply(null, bytes.slice(at, at + 8192));
  return btoa(binary);
}

/** Data(base64Encoded:options:.ignoreUnknownCharacters): the byte count, or null when it is not base64. */
function base64Size(text) {
  const clean = String(text).replace(/[^A-Za-z0-9+/=]/g, "");
  try { return atob(clean).length; } catch { return null; }
}
function cleanBase64(text) { return String(text).replace(/[^A-Za-z0-9+/=]/g, ""); }

function utf8(text) { return /^[\x00-\x7f]*$/.test(text) ? text : unescape(encodeURIComponent(text)); }
function fromUTF8(bytes) {
  // What a lossy reading keeps: a character cut in half at either end is dropped.
  let start = 0, end = bytes.length;
  while (start < end && (bytes.charCodeAt(start) & 0xc0) === 0x80) start += 1;
  for (let trimmed = 0; trimmed < 4; trimmed += 1) {
    try { return decodeURIComponent(escape(bytes.slice(start, end - trimmed))); } catch { /* try a little shorter */ }
  }
  return "";
}

const crcTable = (() => {
  const table = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function adler32(bytes) {
  let a = 1, b = 0;
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}
function big(value) { return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]; }

/** A small real PNG: a rounded bar of one colour on a clear background. (The Python's `png`, not compressed.) */
function png(width, height, colour) {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    rows.push(0);
    for (let x = 0; x < width; x += 1) {
      const edge = Math.min(x, y, width - 1 - x, height - 1 - y);
      const shade = 0.75 + 0.25 * (1 - y / height);
      rows.push(Math.trunc(colour[0] * shade), Math.trunc(colour[1] * shade), Math.trunc(colour[2] * shade), edge >= 6 ? 255 : 0);
    }
  }
  const packed = [0x78, 0x01];
  for (let at = 0; at < rows.length || at === 0; at += 65535) {
    const part = rows.slice(at, at + 65535);
    const last = at + 65535 >= rows.length ? 1 : 0;
    packed.push(last, part.length & 255, part.length >>> 8, ~part.length & 255, (~part.length >>> 8) & 255);
    for (const byte of part) packed.push(byte);
  }
  packed.push(...big(adler32(rows)));
  const chunk = (kind, body) => {
    const named = [...kind].map(letter => letter.charCodeAt(0)).concat(body);
    return [...big(body.length), ...named, ...big(crc32(named))];
  };
  return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
          ...chunk("IHDR", [...big(width), ...big(height), 8, 6, 0, 0, 0]), ...chunk("IDAT", packed), ...chunk("IEND", [])];
}

// MARK: Files, in memory

const tree = new Map();      // path -> {text} or {base64}, with {date, size}
const folders = new Set();

const files = {
  sep,
  join,
  /** Makes a folder and the ones above it. */
  mkdir(path) {
    let at = norm(path);
    while (at !== "" && !folders.has(at)) {
      folders.add(at);
      const cut = Math.max(at.lastIndexOf("/"), at.lastIndexOf("\\"));
      if (cut <= 0) break;
      at = at.slice(0, cut);
    }
  },
  write(path, text, date = null) {
    const at = norm(path);
    files.mkdir(at.slice(0, Math.max(at.lastIndexOf("/"), at.lastIndexOf("\\"))));
    tree.set(at, { text: String(text), date: date ?? clock.now(), size: utf8(String(text)).length });
  },
  writeBase64(path, base64, date = null) {
    const at = norm(path);
    files.mkdir(at.slice(0, Math.max(at.lastIndexOf("/"), at.lastIndexOf("\\"))));
    tree.set(at, { base64, date: date ?? clock.now(), size: base64Size(base64) ?? 0 });
  },
  copy(from, to) {
    const file = tree.get(norm(from));
    if (!file) return;
    const at = norm(to);
    files.mkdir(at.slice(0, Math.max(at.lastIndexOf("/"), at.lastIndexOf("\\"))));
    tree.set(at, { ...file, date: clock.now() });
  },
  /** A file's text, or null. */
  read(path) { return tree.get(norm(path))?.text ?? null; },
  base64(path) {
    const file = tree.get(norm(path));
    if (!file) return null;
    return file.base64 ?? btoa(utf8(file.text));
  },
  size(path) { return tree.get(norm(path))?.size ?? 0; },
  date(path) { return tree.get(norm(path))?.date ?? null; },
  touch(path, date) { const file = tree.get(norm(path)); if (file) file.date = date; },
  isFile(path) { return tree.has(norm(path)); },
  isFolder(path) { return folders.has(norm(path)); },
  exists(path) { return files.isFile(path) || files.isFolder(path); },
  remove(path) {
    const at = norm(path);
    tree.delete(at);
    folders.delete(at);
    for (const other of [...tree.keys()]) if (other.startsWith(at + sep)) tree.delete(other);
    for (const other of [...folders]) if (other.startsWith(at + sep)) folders.delete(other);
  },
  /** Every file under a folder, as paths relative to it. Folders whose name starts with "." are skipped (os.walk in the Python). */
  walk(folder) {
    const base = norm(folder) + sep;
    const out = [];
    for (const path of tree.keys()) {
      if (!path.startsWith(base)) continue;
      const rel = path.slice(base.length);
      const parts = rel.split(sep);
      if (parts.slice(0, -1).some(part => part.startsWith("."))) continue;
      out.push(rel);
    }
    return out;
  },
  /** The files and folders directly inside a folder. */
  children(folder) {
    const base = norm(folder) + sep;
    const out = new Set();
    for (const path of [...tree.keys(), ...folders]) {
      if (path.startsWith(base)) out.add(base + path.slice(base.length).split(sep)[0]);
    }
    return [...out];
  },
};

// MARK: The stage

const boxes = new Map();     // id -> {id, kind, locked}
const imports = new Map();   // box id -> [{session, title, folder}]
const ports = new Map();     // pretend localhost port -> what a visit does
const running = new Map();   // process id -> FakeProcess
const signIns = new Map();   // login id -> {box, port, live, off}
let nextPort = 49152;
let nextProcess = 0;
let nextLogin = 0;

function pathsFor(id) {
  const root = join(dataRoot, "Boxes", id);
  return {
    root,
    chatHome: join(root, "chat-home"),
    claudeConfig: join(root, "claude-config"),
    codexHome: join(root, "codex-home"),
    state: join(root, "engine.json"),
    temp: join(home, ".gbox", "t", id.slice(0, 8).toLowerCase()),
  };
}

async function boxFor(id) {
  let box = boxes.get(id) ?? null;
  if (box === null && hasMock("store.get")) {
    // A box the store's stand-in knows about.
    try {
      const found = ((await call("store.get"))?.boxes ?? []).find(other => other.id === id);
      if (found) box = { id, kind: found.kind, locked: !!found.locked };
    } catch { box = null; }
  }
  if (box === null) box = { id, kind: "claude", locked: false };
  // The core refuses every engine call about a locked box.
  if (box.locked) throw new Error("That box isn't open.");
  return box;
}

function markFile(box) {
  const paths = pathsFor(box.id);
  return join(box.kind === "codex" ? paths.codexHome : paths.claudeConfig, "fake-signed-in");
}

function prepare(box) {
  const paths = pathsFor(box.id);
  const fresh = !files.isFolder(paths.root);
  for (const folder of [paths.claudeConfig, paths.codexHome, paths.temp, paths.chatHome]) files.mkdir(folder);
  if (box.kind === "codex") {
    const config = join(paths.codexHome, "config.toml");
    if (!CodexRuntime.storesPinnedIn(files.read(config))) files.write(config, CodexRuntime.pinnedText(files.read(config)));
  }
  if (fresh && standIn.startSignedIn && !files.isFile(markFile(box))) {
    files.write(markFile(box), box.kind === "codex" ? "fake-codex@example.com" : "ok");
  }
}

export const standIn = {
  files,
  sep,
  join,
  home,
  /** A folder with a little project in it, for Code. */
  project: join(home, "Projects", "greeter"),
  /** Set to true and no box has an engine installed. */
  noEngine: false,
  /** Set before a box is first used and it starts out signed in. */
  startSignedIn: false,
  /** FAKE_NO_START in the Python: the reply after a permission answer comes without a message_start. */
  noStart: false,
  /** In a browser, a pretend sign-in page approves itself after a few seconds. */
  autoVisit: typeof window !== "undefined",
  /** What `engine.robloxStudioMCP` finds, or null. */
  robloxStudioMCP: mac ? "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP"
    : home + "\\AppData\\Local\\Roblox\\Versions\\version-0123456789abcdef\\StudioMCP.exe",
  /** Links the engine asked to have opened in the computer's browser (`engine.openLink`). */
  opened: [],
  /** Accounts the store was told about (`store.engineSignedIn`), when the store's own stand-in is not loaded. */
  accounts: [],
  /** Every `engine.start` so far: `{process, box, arguments, directory}`. */
  starts: [],

  /** Tells the stand-in about a box: `{id, kind, locked}`. */
  addBox(box) { boxes.set(box.id, { id: box.id, kind: box.kind ?? "claude", locked: !!box.locked }); },
  /** Locks or unlocks a box. Locking stops its engines without a word, as the core does. */
  setLocked(id, locked) {
    const box = boxes.get(id);
    if (box) box.locked = locked;
    if (locked) for (const process of [...running.values()]) if (process.box.id === id) process.kill();
  },
  paths: pathsFor,
  /** Signs a box in or out, as if it had been done earlier. */
  setSignedIn(id, on = true, kind = null) {
    const box = { id, kind: kind ?? boxes.get(id)?.kind ?? "claude" };
    if (on) files.write(markFile(box), box.kind === "codex" ? "fake-codex@example.com" : "ok");
    else files.remove(markFile(box));
  },
  isSignedIn(id) { return files.isFile(markFile({ id, kind: boxes.get(id)?.kind ?? "claude" })); },
  /** What was imported into a box: `[{session, title, folder}]` (Importer.records). */
  setImports(id, records) { imports.set(id, copy(records)); },
  /** Opens a pretend sign-in page, which signs the box in. True if something was listening there. */
  visit(url) {
    const match = /^http:\/\/localhost:(\d+)(\/.*)?$/.exec(String(url));
    const listener = match ? ports.get(Number(match[1])) : null;
    if (!listener) return false;
    listener(match[2] ?? "/");
    return true;
  },
  /** Ends a box's engines as if they had crashed. */
  crash(id, status = 1, tail = "") {
    for (const process of [...running.values()]) {
      if (process.box.id !== id) continue;
      process.kill();
      deliver("engine.exit", { process: process.id, status, tail });
    }
  },
  /** The engines running now: `[{process, box, arguments, directory}]`. */
  processes() { return [...running.values()].map(process => ({ process: process.id, box: process.box.id, arguments: process.argv, directory: process.cwd })); },
  png(width, height, colour) { return toBase64(png(width, height, colour)); },
  /** Forgets everything: boxes, files, engines. */
  reset() {
    for (const process of [...running.values()]) process.kill();
    for (const signIn of signIns.values()) signIn.live = false;
    signIns.clear();
    boxes.clear(); imports.clear(); ports.clear(); tree.clear(); folders.clear();
    standIn.opened = []; standIn.accounts = []; standIn.starts = [];
    standIn.noEngine = false; standIn.startSignedIn = false; standIn.noStart = false;
    seed();
  },
};

function seed() {
  const root = standIn.project;
  files.write(join(root, "Sources", "App", "Greeter.swift"), "func greet() {\n    print(\"hello\")\n}\n");
  files.write(join(root, "Tests", "GreeterTests.swift"), "import XCTest\n");
  files.write(join(root, "README.md"), "# Greeter\n");
  files.write(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
}
seed();

function offer(url) {
  if (standIn.autoVisit) clock.after(2500, () => standIn.visit(url));
}

// MARK: A pretend process

const stopped = { stopped: true };

class FakeProcess {
  constructor(box, argv, cwd) {
    nextProcess += 1;
    this.id = `fake-${nextProcess}`;
    this.box = box;
    this.argv = argv;
    this.cwd = cwd;
    this.alive = true;
    this.inbox = [];
    this.wake = null;
  }
  /** One line for the app. */
  out(object) {
    if (this.alive) deliver("engine.message", { process: this.id, message: copy(object) });
  }
  /** One line from the app. */
  push(object) {
    if (!this.alive) return;
    this.inbox.push(copy(object));
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
  /** The next line from the app; throws when the process has been stopped. */
  async read() {
    while (this.alive && this.inbox.length === 0) await new Promise(resolve => { this.wake = resolve; });
    if (!this.alive) throw stopped;
    return this.inbox.shift();
  }
  async sleep(secs) {
    await clock.sleep(secs * 1000);
    if (!this.alive) throw stopped;
  }
  kill() {
    if (this.alive) this.onKill?.();
    this.alive = false;
    running.delete(this.id);
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
  run(body) {
    running.set(this.id, this);
    body(this).then(
      () => { if (this.alive) { this.kill(); deliver("engine.exit", { process: this.id, status: 0, tail: "" }); } },
      error => {
        if (error === stopped || !this.alive) return;
        this.kill();
        deliver("engine.exit", { process: this.id, status: 1, tail: String(error?.stack ?? error) });
      });
  }
}

function chunks(text, size = 12) {
  const all = Array.from(text), out = [];
  for (let at = 0; at < all.length; at += size) out.push(all.slice(at, at + size).join(""));
  return out;
}

// MARK: scripts/fake-claude.py

function claudeSettings(config) {
  try { return JSON.parse(files.read(join(config, ".claude.json"))) ?? {}; } catch { return {}; }
}

function claudeAuth(box, args) {
  const mark = markFile(box);
  if (args[0] === "status") {
    const ok = files.isFile(mark);
    return { status: 0, output: JSON.stringify({ loggedIn: ok, authMethod: ok ? "claude.ai" : "none", email: ok ? "fake@example.com" : null }) + "\n" };
  }
  if (args[0] === "logout") {
    files.remove(mark);
    return { status: 0, output: "" };
  }
  return { status: 2, output: "" };
}

function claudeMCP(box, args) {
  const config = pathsFor(box.id).claudeConfig;
  const data = claudeSettings(config);
  if (data.mcpServers === undefined) data.mcpServers = {};
  const rest = args.slice(1);
  const scope = rest.indexOf("--scope");
  if (scope >= 0) rest.splice(scope, 2);
  if (args[0] === "add") {
    const name = rest[0];
    const cmd = rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : rest.slice(1);
    data.mcpServers[name] = { type: "stdio", command: cmd[0], args: cmd.slice(1) };
  } else if (args[0] === "remove") {
    delete data.mcpServers[rest[0]];
  } else {
    return { status: 2, output: "" };
  }
  files.write(join(config, ".claude.json"), JSON.stringify(data));
  return { status: 0, output: "" };
}

async function claudeEngine(p) {
  const argv = p.argv, cwd = p.cwd;
  const paths = pathsFor(p.box.id);
  const config = paths.claudeConfig;
  const mark = markFile(p.box);
  const out = object => p.out(object);
  const option = name => argv.includes(name) ? argv[argv.indexOf(name) + 1] : null;
  const session = option("--resume") ?? lowerUUID();
  const servers = Object.keys(claudeSettings(config).mcpServers ?? {}).map(name => ({ name, status: "connected" }));
  files.write(join(config, "fake-last-run.json"), JSON.stringify({ argv, cwd, config, tmpdir: paths.temp, code_tmpdir: paths.temp, leaked: [] }));
  let started = false;
  const waiting = new Map();
  const state = { model: "claude-opus-5-5", effort: option("--effort") ?? "medium", turns: 0 };

  const streamText = async (mid, index, text, fresh = false) => {
    if (fresh) out({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: mid } } });
    out({ type: "stream_event", parent_tool_use_id: null,
          event: { type: "content_block_start", index, content_block: { type: "text", text: "" } } });
    for (const part of chunks(text)) {
      out({ type: "stream_event", parent_tool_use_id: null,
            event: { type: "content_block_delta", index, delta: { type: "text_delta", text: part } } });
      await p.sleep(0.01);
    }
    out({ type: "assistant", parent_tool_use_id: null,
          message: { id: mid, role: "assistant", content: [{ type: "text", text }] } });
  };
  const tool = async (mid, name, toolInput, result, pause = 0.5) => {
    const toolID = "toolu_" + hex(8);
    out({ type: "assistant", parent_tool_use_id: null,
          message: { id: mid, role: "assistant", content: [{ type: "tool_use", id: toolID, name, input: toolInput }] } });
    await p.sleep(pause);
    out({ type: "user", parent_tool_use_id: null,
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolID, content: result }] } });
  };
  const todos = (mid, done) => {
    const names = ["Read the greeter and its tests", "Add a name to the greeting", "Run the tests"];
    const doing = ["Reading the greeter", "Adding a name to the greeting", "Running the tests"];
    return tool(mid, "TodoWrite", { todos: names.map((name, index) => ({
      content: name, activeForm: doing[index], status: index < done ? "completed" : index === done ? "in_progress" : "pending" })) }, "ok", 0.05);
  };
  const result = (text = "ok", extra = {}) =>
    out({ type: "result", subtype: "success", is_error: false, session_id: session, result: text, ...extra });

  for (;;) {
    const msg = await p.read();
    const kind = msg?.type;
    if (kind === "control_request") {
      const request = msg.request ?? {};
      const sub = request.subtype;
      let body = {};
      if (sub === "initialize") {
        const levels = ["low", "medium", "high", "xhigh", "max"];
        body = { commands: [
          { name: "compact", description: "Summarise the conversation to free up memory", argumentHint: "<optional instructions>" },
          { name: "context", description: "Show what is using this conversation's memory", argumentHint: "" },
          { name: "code-review", description: "Review the current changes for bugs (dynamic)", argumentHint: "[low|medium|high]", descriptionEnding: " (dynamic)" },
          { name: "init", description: "Write a CLAUDE.md for this project", argumentHint: "" },
          { name: "mcp", description: "Manage MCP servers", argumentHint: "[reconnect|enable|disable]" },
          { name: "model", description: "Switch model", argumentHint: "<model>" },
          { name: "heapdump", description: "internal", argumentHint: "" },
          { name: "__remote-workflow", description: "internal", argumentHint: "" }],
          models: [
          { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default (recommended)", supportedEffortLevels: levels },
          { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus", supportedEffortLevels: levels },
          { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable", supportedEffortLevels: levels },
          { value: "sonnet", resolvedModel: "claude-sonnet-5-5", displayName: "Sonnet", supportedEffortLevels: levels },
          { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku", supportedEffortLevels: levels }] };
      } else if (sub === "mcp_status") {
        body = { mcpServers: servers };
      } else if (sub === "set_model") {
        state.model = `claude-${request.model}-5-${request.model === "fable" ? "2" : "5"}`;
        body = { model: state.model };
      } else if (sub === "apply_flag_settings") {
        state.effort = request.settings?.effortLevel ?? state.effort;
      } else if (sub === "get_settings") {
        body = { applied: { model: state.model, effort: state.effort } };
      } else if (sub === "file_suggestions") {
        const query = String(request.query ?? "").toLowerCase();
        const found = files.walk(cwd).filter(rel => rel.toLowerCase().includes(query)).sort().map(path => ({ path }));
        body = { suggestions: found.slice(0, 20), cwd };
      } else if (sub === "get_usage") {
        const stamp = ahead => new Date((seconds() + ahead) * 1000).toISOString().slice(0, 19) + "Z";
        const soon = stamp(3 * 3600), later = stamp(3 * 86400);
        body = { subscription_type: "max", rate_limits_available: true, behaviors: null,
                 rate_limits: { five_hour: { utilization: 55, resets_at: soon },
                                seven_day: { utilization: 8, resets_at: later },
                                model_scoped: [{ display_name: "Fable", utilization: 15, resets_at: later }] } };
      } else if (sub === "get_context_usage") {
        body = { totalTokens: 14000 + 90000 * state.turns, maxTokens: 1000000 };
      } else if (sub === "set_permission_mode") {
        body = { mode: request.mode ?? null };
      }
      out({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: body } });
      if (sub === "interrupt") {
        out({ type: "result", subtype: "error_during_execution", is_error: false, session_id: session, result: "" });
      }
    } else if (kind === "control_response") {
      const rid = msg.response?.request_id;
      if (waiting.has(rid)) {
        const [toolID, mid] = waiting.get(rid);
        waiting.delete(rid);
        const answer = msg.response.response ?? {};
        if (answer.behavior === "allow") {
          out({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [
            { type: "tool_result", tool_use_id: toolID, content: [{ type: "text", text: "Part created: Baseplate/TestPart" }] }] } });
          await streamText(mid + "b", 0, "Done. The tool ran and **created the part**.", !standIn.noStart);
        } else {
          out({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [
            { type: "tool_result", tool_use_id: toolID, is_error: true, content: "Denied by the user." }] } });
          await streamText(mid + "b", 0, "Okay, I won't run that.");
        }
        result("done");
      }
    } else if (kind === "user") {
      if (!files.isFile(mark)) {
        out({ type: "assistant", parent_tool_use_id: null, error: "authentication_failed",
              message: { id: "x", role: "assistant", content: [{ type: "text", text: "Not logged in · Please run /login" }] } });
        out({ type: "result", subtype: "success", is_error: true, api_error: "no_credential",
              session_id: session, result: "Not logged in · Please run /login" });
        continue;
      }
      if (!started) {
        started = true;
        out({ type: "system", subtype: "init", session_id: session, cwd,
              model: "claude-opus-5-5", permissionMode: "default", mcp_servers: servers });
      }
      const content = msg.message.content;
      const text = typeof content === "string" ? content : content.map(block => block.text ?? "").join(" ");
      const images = typeof content === "string" ? [] : content.filter(block => block.type === "image");
      files.write(join(config, "fake-last-message.json"), JSON.stringify({ text,
        images: images.map(block => ({ media_type: block.source.media_type, bytes: Math.floor(block.source.data.length * 3 / 4) })) }));
      if (text.startsWith("/context")) {
        out({ type: "assistant", parent_tool_use_id: null,
              message: { id: "synthetic", model: "<synthetic>", role: "assistant", content: [{ type: "text", text:
                "## Context Usage\n\n**Tokens:** 14.1k / 1m (1%)\n\n| Category | Tokens |\n|---|---|\n| System prompt | 2k |\n| Free space | 952.9k |" }] } });
        result("");
        continue;
      }
      const mid = "msg_" + hex(8);
      out({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: mid } } });
      state.turns += 1;
      const low = text.toLowerCase();
      if (low.includes("page")) {
        await streamText(mid, 0, "I'll build the page and a chart for it.");
        const html = "<!doctype html><html><body style='font:16px system-ui;background:#101014;color:#eee;padding:24px'>"
          + "<h1>Hello from the box</h1><img src='chart.png'></body></html>";
        files.write(join(cwd, "preview.html"), html);
        files.writeBase64(join(cwd, "chart.png"), toBase64(png(320, 160, [76, 141, 255])));
        await tool(mid, "Write", { file_path: join(cwd, "preview.html"), content: html }, "File created.", 0.2);
        await tool(mid, "Bash", { command: "python3 chart.py", description: "Draw the chart" }, "wrote chart.png", 0.2);
        await streamText(mid + "c", 0, "Built [the page](preview.html) with a chart saved as `chart.png`. "
          + "It is also running at http://localhost:5173.", true);
        result();
      } else if (low.includes("logo")) {
        const found = "https://static.www.nfl.com/league/api/clubs/logos/BUF.svg";
        await tool(mid, "WebSearch", { query: "Buffalo Bills logo" }, "Web search results:\n- Buffalo Bills logo: " + found, 0.2);
        await streamText(mid + "c", 0, "Buffalo Bills logo, a blue charging buffalo with a red stripe\n\n"
          + "[Open the Buffalo Bills logo from the NFL (SVG)](" + found + ")\n\n"
          + "There is also [a photo of the stadium](https://pictures.example.com/made-up/stadium.jpg).", true);
        result();
      } else if (low.includes("screenshot")) {
        await streamText(mid, 0, "I'll capture the viewport.");
        const shot = toBase64(png(300, 180, [245, 165, 36]));
        await tool(mid, "mcp__Roblox_Studio__screen_capture", {},
          [{ type: "text", text: "Captured the viewport." },
           { type: "image", source: { type: "base64", media_type: "image/png", data: shot } }], 0.2);
        await streamText(mid + "c", 0, "Here is the viewport.", true);
        result();
      } else if (low.includes("build")) {
        const slow = low.includes("slow") ? 2.5 : 0.3;
        await streamText(mid, 0, "I'll add a name to the greeting and check the tests still pass.");
        await todos(mid, 0);
        const greeter = join(cwd, "Sources", "App", "Greeter.swift");
        await tool(mid, "Read", { file_path: greeter }, "func greet() {\n    print(\"hello\")\n}", slow);
        await tool(mid, "Read", { file_path: join(cwd, "Tests", "GreeterTests.swift") }, "import XCTest", 0.3);
        await tool(mid, "Grep", { pattern: "greet\\(", path: cwd }, "Sources/App/Greeter.swift:1", 0.3);
        await todos(mid, 1);
        await tool(mid, "Edit", { file_path: greeter,
          old_string: "func greet() {\n    print(\"hello\")\n}",
          new_string: "func greet(_ name: String) {\n    print(\"hello, \\(name)\")\n}\n\nfunc greetAll(_ names: [String]) {\n    names.forEach(greet)\n}" },
          "The file has been updated.", slow);
        await tool(mid, "Write", { file_path: join(cwd, "Tests", "GreetAllTests.swift"),
          content: "import XCTest\n\nfinal class GreetAllTests: XCTestCase {\n    func testGreetsEveryone() {\n        greetAll([\"a\", \"b\"])\n    }\n}" },
          "File created.", 0.3);
        await todos(mid, 2);
        await tool(mid, "Bash", { command: "swift test", description: "Run the tests" }, "Executed 12 tests, with 0 failures", slow);
        await todos(mid, 3);
        await streamText(mid + "c", 0, "Done. `greet` now takes a name, there's a new `greetAll`, and **all 12 tests pass**.", true);
        result();
      } else if (low.includes("tool") || low.includes("edit")) {
        const edit = low.includes("edit");
        await streamText(mid, 0, edit ? "I'll update the file." : "I'll use the Roblox Studio server for that.");
        const toolID = "toolu_" + hex(8);
        const name = edit ? "Edit" : "mcp__Roblox_Studio__run_code";
        const toolInput = edit
          ? { file_path: join(cwd, "Sources", "App", "Greeter.swift"),
              old_string: "func greet() {\n    print(\"hello\")\n}",
              new_string: "func greet(_ name: String) {\n    print(\"hello, \\(name)\")\n}" }
          : { command: "Instance.new('Part', workspace).Name = 'TestPart'" };
        out({ type: "stream_event", parent_tool_use_id: null,
              event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: toolID, name, input: {} } } });
        out({ type: "assistant", parent_tool_use_id: null,
              message: { id: mid, role: "assistant", content: [{ type: "tool_use", id: toolID, name, input: toolInput }] } });
        const rid = "ask_" + hex(8);
        waiting.set(rid, [toolID, mid]);
        out({ type: "control_request", request_id: rid,
              request: { subtype: "can_use_tool", tool_name: name, input: toolInput, tool_use_id: toolID,
                         permission_suggestions: [{ type: "addRules", rules: [{ toolName: name }], behavior: "allow", destination: "userSettings" }] } });
      } else {
        await streamText(mid, 0, "Hello from the **fake engine**.\n\n## What I can do\n\n- Stream text\n- Render `inline code`\n\n"
          + "```lua\nprint('hello')\n```\n\n| Mode | Works |\n|---|---|\n| Chat | yes |\n| Code | yes |\n\nYou said: " + text
          + (images.length > 0 ? `\n\nI can see ${images.length} image(s).` : ""));
        result();
      }
    }
  }
}

// MARK: scripts/fake-codex.py

const efforts = ["low", "medium", "high", "xhigh"];

function stripOverrides(argv) {
  // Drops `-c key=value` pairs, wherever they are.
  const rest = [];
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] === "-c") { at += 1; continue; }
    rest.push(argv[at]);
  }
  return rest;
}

function codexMCPNames(homeDir) {
  const names = [];
  for (const raw of (files.read(join(homeDir, "config.toml")) ?? "").split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[mcp_servers.") && line.endsWith("]")) {
      const name = line.slice("[mcp_servers.".length, -1).replace(/^"+|"+$/g, "");
      if (!name.includes(".") && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

function codexMCP(box, args) {
  const config = join(pathsFor(box.id).codexHome, "config.toml");
  let text = files.read(config) ?? "";
  if (args[0] === "add") {
    const name = args[1];
    const cmd = args.includes("--") ? args.slice(args.indexOf("--") + 1) : args.slice(2);
    if (!text.endsWith("\n") && text !== "") text += "\n";
    // json.dumps puts a space after each comma of a list.
    const list = "[" + cmd.slice(1).map(part => JSON.stringify(part)).join(", ") + "]";
    text += `\n[mcp_servers.${name}]\ncommand = ${JSON.stringify(cmd[0])}\nargs = ${list}\n`;
  } else if (args[0] === "remove") {
    const kept = [];
    let skipping = false;
    for (const line of text.split("\n")) {
      if (line.trim().startsWith("[")) {
        skipping = line.trim() === `[mcp_servers.${args[1]}]` || line.trim() === `[mcp_servers."${args[1]}"]`;
      }
      if (!skipping) kept.push(line);
    }
    text = kept.join("\n");
  } else {
    return { status: 2, output: "" };
  }
  files.write(config, text);
  return { status: 0, output: "" };
}

class CodexServer {
  /**
   * @param {{box, argv: string[], cwd: string, out: (object) => void, sleep: (seconds: number) => Promise<void>}} how
   */
  constructor({ box, argv, cwd, out, sleep }) {
    this.box = box;
    this.argv = argv;
    this.cwd = cwd;
    this.out = out;
    this.sleep = sleep;
    this.home = pathsFor(box.id).codexHome;
    this.mark = markFile(box);
    this.threads = join(this.home, "fake-threads");
    this.thread = null;
    this.turn = null;        // the turn in progress
    this.items = [];         // its finished items
    this.pending = null;     // [request id, what to do with the answer]
    this.login = null;
    this.requests = 0;
  }

  note(method, params) { this.out({ method, params }); }
  signedIn() { return files.isFile(this.mark); }

  // -- saved conversations
  threadFile(tid) { return join(this.threads, tid + ".json"); }
  loadThread(tid) {
    try { return JSON.parse(files.read(this.threadFile(tid))); } catch { return null; }
  }
  saveThread(thread) {
    files.mkdir(this.threads);
    files.mkdir(join(this.home, "sessions"));   // where the real Codex keeps its history
    thread.updatedAt = seconds();
    files.write(this.threadFile(thread.id), JSON.stringify(thread));
  }
  newThread(cwd) {
    const tid = lowerUUID();
    const now = seconds();
    return { id: tid, sessionId: tid, preview: "", ephemeral: false, parentThreadId: null, name: null,
             createdAt: now, updatedAt: now, cwd, path: this.threadFile(tid), modelProvider: "openai",
             model: "gpt-6.2-sol", status: { type: "idle" }, turns: [] };
  }

  // -- turns
  startItem(item) { this.note("item/started", { item, threadId: this.thread.id, turnId: this.turn }); }
  finishItem(item) {
    this.note("item/completed", { item, threadId: this.thread.id, turnId: this.turn });
    this.items.push(copy(item));
  }
  async say(text) {
    const item = { type: "agentMessage", id: "msg_" + hex(8), text: "" };
    this.startItem(item);
    for (const part of chunks(text)) {
      this.note("item/agentMessage/delta", { threadId: this.thread.id, turnId: this.turn, itemId: item.id, delta: part });
      await this.sleep(0.01);
    }
    item.text = text;
    this.finishItem(item);
  }
  think(text) {
    const item = { type: "reasoning", id: "rs_" + hex(8), summary: [], content: [] };
    this.startItem(item);
    this.note("item/reasoning/summaryTextDelta", { threadId: this.thread.id, turnId: this.turn, itemId: item.id, delta: text, summaryIndex: 0 });
    item.summary = [text];
    this.finishItem(item);
  }
  async command(command, output, pause = 0.2, code = 0) {
    const item = { type: "commandExecution", id: "cmd_" + hex(8), command, cwd: this.thread.cwd,
                   status: "inProgress", aggregatedOutput: null, exitCode: null, durationMs: null, commandActions: [] };
    this.startItem(item);
    await this.sleep(pause);
    this.note("item/commandExecution/outputDelta", { threadId: this.thread.id, turnId: this.turn, itemId: item.id, delta: output });
    Object.assign(item, { status: code === 0 ? "completed" : "failed", aggregatedOutput: output, exitCode: code, durationMs: 120 });
    this.finishItem(item);
  }
  greeterChange() {
    return [{ path: join(this.thread.cwd, "Sources", "App", "Greeter.swift"), kind: { type: "update", move_path: null },
              diff: "@@ -1,3 +1,3 @@\n-func greet() {\n-    print(\"hello\")\n+func greet(_ name: String) {\n+    print(\"hello, \\(name)\")\n }\n" }];
  }
  plan(done) {
    const names = ["Read the greeter and its tests", "Add a name to the greeting", "Run the tests"];
    this.note("turn/plan/updated", { threadId: this.thread.id, turnId: this.turn, explanation: null, plan:
      names.map((step, index) => ({ step, status: index < done ? "completed" : index === done ? "inProgress" : "pending" })) });
  }
  endTurn(status = "completed", error = null) {
    const tid = this.thread.id, turn = this.turn;
    if (status !== "failed" || this.items.length > 0) {
      this.thread.turns.push({ id: turn, items: this.items, status, error });
      this.saveThread(this.thread);
    }
    this.note("thread/tokenUsage/updated", { threadId: tid, turnId: turn, tokenUsage: {
      total: { totalTokens: 9000 * this.thread.turns.length }, last: { totalTokens: 12000 + 30000 * this.thread.turns.length },
      modelContextWindow: 400000 } });
    this.turn = null; this.items = []; this.pending = null;
    this.note("turn/completed", { threadId: tid, turn: { id: turn, items: [], status, error } });
  }
  ask(method, params, then) {
    this.requests += 1;
    const rid = `ask-${this.requests}`;
    this.pending = [rid, then];
    this.out({ id: rid, method, params: { ...params, threadId: this.thread.id, turnId: this.turn } });
  }

  async runTurn(params, turnID) {
    const thread = this.thread;
    this.turn = turnID;
    this.items = [];
    const input = params.input ?? [];
    const text = input.filter(part => part.type === "text").map(part => part.text ?? "").join(" ");
    const images = input.filter(part => part.type === "localImage");
    files.write(join(this.home, "fake-last-message.json"), JSON.stringify({ text,
      images: images.map(image => ({ path: image.path, exists: files.exists(image.path) })),
      approvalPolicy: params.approvalPolicy ?? null, sandbox: (params.sandboxPolicy ?? {}).type ?? null,
      model: params.model ?? null, effort: params.effort ?? null }));
    this.note("turn/started", { threadId: thread.id, turn: { id: this.turn, items: [], status: "inProgress", error: null } });
    const user = { type: "userMessage", id: "u_" + hex(8), clientId: null, content: input };
    this.startItem(user);
    this.finishItem(user);
    if (!thread.preview) thread.preview = text;
    if (!this.signedIn()) {
      const problem = { message: "Reconnecting... 1/5", codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } },
                        additionalDetails: "unexpected status 401 Unauthorized" };
      this.note("error", { error: problem, willRetry: true, threadId: thread.id, turnId: this.turn });
      const final = { message: "unexpected status 401 Unauthorized", codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } };
      this.note("error", { error: final, willRetry: false, threadId: thread.id, turnId: this.turn });
      this.items = [];
      this.endTurn("failed", final);
      return;
    }
    const low = text.toLowerCase();
    if (low.includes("picture")) {
      await this.say("I'll make two buttons.");
      const folder = join(this.home, "generated_images", thread.id);
      files.mkdir(folder);
      const colours = [[124, 92, 255], [52, 211, 153]];
      for (let index = 0; index < colours.length; index += 1) {
        const item = { type: "imageGeneration", id: "exec-" + hex(10), status: "inProgress",
                       revisedPrompt: null, result: "", transparentBackground: true, failure: null,
                       savedPath: null, generationId: null, inputImages: [] };
        this.startItem(item);
        await this.sleep(0.2);
        const data = toBase64(png(360, 120, colours[index]));
        Object.assign(item, { status: "completed", revisedPrompt: `A wide game menu button, colour ${index + 1}.`, result: data });
        // The first is saved to disk, as real Codex does; the second only travels in the message.
        if (index === 0) {
          const path = join(folder, `button-${index + 1}.png`);
          files.writeBase64(path, data);
          item.savedPath = path;
        }
        this.finishItem(item);
      }
      await this.say("Made **two buttons** as separate pictures.");
      this.endTurn();
    } else if (low.includes("page")) {
      const path = join(thread.cwd || this.cwd, "index.html");
      const body = "<!doctype html><body style='font:16px system-ui;padding:24px'><h1>Hello from Codex</h1></body>\n";
      files.write(path, body);
      const item = { type: "fileChange", id: "fc_" + hex(8), status: "inProgress", changes: [{ path, kind: { type: "add" }, diff: body }] };
      this.startItem(item);
      await this.sleep(0.2);
      item.status = "completed";
      this.finishItem(item);
      await this.say("Built the page as `index.html`. It is served at http://127.0.0.1:8080/ too.");
      this.endTurn();
    } else if (low.includes("build")) {
      this.think("Looking at how the greeting is built.");
      this.plan(0);
      await this.command("cat Sources/App/Greeter.swift", "func greet() {\n    print(\"hello\")\n}\n");
      this.plan(1);
      const change = { type: "fileChange", id: "fc_" + hex(8), status: "inProgress", changes: [...this.greeterChange(),
        { path: join(thread.cwd, "Tests", "GreetAllTests.swift"), kind: { type: "add" },
          diff: "import XCTest\n\nfinal class GreetAllTests: XCTestCase {}\n" }] };
      this.startItem(change);
      change.status = "completed";
      this.finishItem(change);
      this.plan(2);
      await this.command("swift test", "Executed 12 tests, with 0 failures\n", 0.3);
      this.plan(3);
      await this.say("Done. `greet` now takes a name, and **all 12 tests pass**.");
      this.endTurn();
    } else if (low.includes("run")) {
      const item = { type: "commandExecution", id: "cmd_" + hex(8), command: "rm -rf build", cwd: thread.cwd,
                     status: "inProgress", aggregatedOutput: null, exitCode: null, durationMs: null, commandActions: [] };
      this.startItem(item);
      this.ask("item/commandExecution/requestApproval", { itemId: item.id, command: "rm -rf build", cwd: thread.cwd,
                                                          reason: "This removes files outside what the sandbox allows." }, async answer => {
        if (answer.decision === "accept" || answer.decision === "acceptForSession") {
          Object.assign(item, { status: "completed", aggregatedOutput: "removed build\n", exitCode: 0 });
          this.finishItem(item);
          await this.say("Done. The command ran and **removed the build folder**.");
        } else {
          Object.assign(item, { status: "declined" });
          this.finishItem(item);
          await this.say("Okay, I won't run that.");
        }
        this.endTurn();
      });
    } else if (low.includes("edit")) {
      const change = { type: "fileChange", id: "fc_" + hex(8), status: "inProgress", changes: this.greeterChange() };
      this.startItem(change);
      this.ask("item/fileChange/requestApproval", { itemId: change.id, reason: null, grantRoot: null }, async answer => {
        const ok = answer.decision === "accept" || answer.decision === "acceptForSession";
        change.status = ok ? "completed" : "declined";
        this.finishItem(change);
        await this.say(ok ? "Done. The greeting takes a name now." : "Okay, I left the file alone.");
        this.endTurn();
      });
    } else if (low.includes("ask")) {
      this.ask("item/tool/requestUserInput", { itemId: "q_1", isBlocking: true, autoResolutionMs: null, questions: [
        { id: "flavour", header: "Flavour", question: "Which flavour should I use?", isOther: false, isSecret: false,
          options: [{ label: "Vanilla", description: "The plain one" }, { label: "Mint", description: "The fresh one" }] }] },
        async answer => {
          const given = ((answer.answers ?? {}).flavour ?? {}).answers;
          const picked = Array.isArray(given) && given.length > 0 ? given : ["nothing"];
          await this.say(`You picked: ${picked.join(", ")}.`);
          this.endTurn();
        });
    } else if (low.includes("mcp")) {
      const item = { type: "mcpToolCall", id: "mcp_" + hex(8), server: "Roblox_Studio", tool: "run_code",
                     status: "inProgress", arguments: { command: "Instance.new('Part', workspace).Name = 'TestPart'" },
                     result: null, error: null };
      this.startItem(item);
      await this.sleep(0.2);
      Object.assign(item, { status: "completed", result: { content: [{ type: "text", text: "Part created: Baseplate/TestPart" }],
                                                           structuredContent: null, _meta: null } });
      this.finishItem(item);
      await this.say("Done. The tool ran and **created the part**.");
      this.endTurn();
    } else if (low.includes("slow")) {
      this.think("This will take a while.");
      this.pending = [null, null];     // runs until it is interrupted
    } else {
      await this.say("Hello from the **fake Codex**.\n\n## What I can do\n\n- Stream text\n- Render `inline code`\n\n"
        + "```lua\nprint('hello')\n```\n\n| Mode | Works |\n|---|---|\n| Chat | yes |\n| Code | yes |\n\nYou said: " + text
        + (images.length > 0 ? `\n\nI can see ${images.length} image(s).` : ""));
      this.endTurn();
    }
  }

  // -- sign-in
  startLogin() {
    const loginID = lowerUUID();
    nextPort += 1;
    const port = nextPort;
    ports.set(port, path => {
      if (path.startsWith("/auth/callback") && this.login) {
        files.write(this.mark, "fake-codex@example.com");
        this.login = null;
        ports.delete(port);
        this.note("account/login/completed", { loginId: loginID, success: true, error: null });
      }
    });
    this.login = [loginID, port];
    const authUrl = `http://localhost:${port}/auth/callback?code=fake&state=fake`;
    offer(authUrl);
    return { type: "chatgpt", loginId: loginID, authUrl };
  }
  closeLogin() {
    if (this.login) ports.delete(this.login[1]);
    this.login = null;
  }

  // -- requests
  async handle(msg) {
    const method = msg.method ?? null, params = msg.params ?? {}, rid = msg.id ?? null;
    if (method === null) {
      // An answer to something this server asked.
      if (this.pending && this.pending[0] === rid) {
        const then = this.pending[1];
        this.pending = null;
        await then(msg.result ?? {});
      }
      return;
    }
    if (rid === null) return;   // a notification, such as "initialized"
    const ok = result => this.out({ id: rid, result });
    const fail = message => this.out({ id: rid, error: { code: -32600, message } });

    if (method === "initialize") {
      files.write(join(this.home, "fake-last-run.json"), JSON.stringify({ argv: this.argv, cwd: this.cwd, home: this.home,
        tmpdir: pathsFor(this.box.id).temp, claude_config: null, leaked: [] }));
      ok({ userAgent: "gbox/0.0.0 (fake)", codexHome: this.home, platformFamily: mac ? "unix" : "windows", platformOs: mac ? "macos" : "windows" });
    } else if (method === "account/read") {
      const account = this.signedIn()
        ? { type: "chatgpt", email: (files.read(this.mark) ?? "").trim() || "fake-codex@example.com", planType: "pro", workspaceName: null }
        : null;
      ok({ account, userId: null, requiresOpenaiAuth: true });
    } else if (method === "account/login/start") {
      ok(this.startLogin());
    } else if (method === "account/login/cancel") {
      this.closeLogin();
      ok({});
    } else if (method === "account/logout") {
      files.remove(this.mark);
      ok({});
    } else if (method === "account/rateLimits/read") {
      if (!this.signedIn()) { fail("codex account authentication required to read rate limits"); return; }
      const now = seconds();
      ok({ rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: now + 3 * 3600 },
                         secondary: { usedPercent: 9, windowDurationMins: 10080, resetsAt: now + 3 * 86400 },
                         planType: "pro" } });
    } else if (method === "model/list") {
      const model = (mid, name, isDefault = false, hidden = false) => ({
        id: mid, model: mid, displayName: name, description: name + " (fake)", hidden,
        supportedReasoningEfforts: efforts.map(effort => ({ reasoningEffort: effort, description: "" })),
        defaultReasoningEffort: "medium", isDefault });
      ok({ data: [model("gpt-6.2-sol", "GPT-6.2 Sol", true), model("gpt-6.2-mini", "GPT-6.2 Mini"),
                  model("gpt-internal", "Internal", false, true)], nextCursor: null });
    } else if (method === "mcpServerStatus/list") {
      ok({ data: codexMCPNames(this.home).map(name => ({ name, runtimeStatus: "connected", tools: {}, authStatus: "unsupported" })),
           nextCursor: null });
    } else if (method === "thread/start" || method === "thread/resume") {
      let thread;
      if (method === "thread/resume") {
        thread = this.loadThread(params.threadId ?? "");
        if (thread === null) { fail(`no rollout found for thread id ${params.threadId ?? "None"}`); return; }
      } else {
        thread = this.newThread(params.cwd || this.cwd);
      }
      this.thread = thread;
      files.write(join(this.home, "fake-last-thread.json"), JSON.stringify({ method, cwd: params.cwd ?? null,
        approvalPolicy: params.approvalPolicy ?? null, sandbox: params.sandbox ?? null, model: params.model ?? null,
        developerInstructions: params.developerInstructions ?? null }));
      ok({ thread, model: params.model || thread.model, modelProvider: "openai",
           approvalPolicy: params.approvalPolicy || "on-request", sandbox: { type: "workspaceWrite" }, reasoningEffort: "medium" });
      this.note("thread/started", { thread: { ...thread, turns: [] } });
      for (const name of codexMCPNames(this.home)) this.note("mcpServer/startupStatus/updated", { name, status: "ready", error: null });
    } else if (method === "thread/list") {
      const found = [];
      for (const path of files.isFolder(this.threads) ? files.children(this.threads) : []) {
        const thread = this.loadThread(lastPart(path).slice(0, -5));
        if (thread && (!params.cwd || thread.cwd === params.cwd)) found.push({ ...thread, turns: [] });
      }
      found.sort((a, b) => b.updatedAt - a.updatedAt);
      ok({ data: found.slice(0, params.limit || 50), nextCursor: null });
    } else if (method === "turn/start") {
      if (this.thread === null || this.thread.id !== params.threadId) { fail(`thread not found: ${params.threadId ?? "None"}`); return; }
      // Answer first, the way the real server does, then run the turn.
      const placeholder = lowerUUID();
      ok({ turn: { id: placeholder, items: [], status: "inProgress", error: null } });
      await this.runTurn(params, placeholder);
    } else if (method === "turn/steer") {
      ok({ turnId: this.turn });
    } else if (method === "turn/interrupt") {
      ok({});
      if (this.turn) this.endTurn("interrupted");
    } else if (method === "thread/compact/start") {
      ok({});
      this.turn = lowerUUID();
      this.note("turn/started", { threadId: this.thread.id, turn: { id: this.turn, items: [], status: "inProgress" } });
      const item = { type: "contextCompaction", id: "cc_" + hex(8) };
      this.startItem(item);
      this.finishItem(item);
      this.endTurn();
    } else if (method === "fuzzyFileSearch") {
      const query = String(params.query ?? "").toLowerCase(), found = [];
      for (const root of params.roots ?? []) {
        for (const rel of files.walk(root)) {
          if (rel.toLowerCase().includes(query)) found.push({ root, path: rel, file_name: lastPart(rel), score: 100, indices: null });
        }
      }
      found.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      ok({ files: found.slice(0, 20) });
    } else {
      fail(`Invalid request: unknown variant \`${method}\``);
    }
  }
}

/** The arguments a Codex engine is started with: the core adds the two store flags if they are not there. */
function withStoreFlags(args) {
  return CodexRuntime.storeFlags.every(flag => args.includes(flag)) ? args : [...args, ...CodexRuntime.storeFlags];
}

async function codexEngine(p) {
  const server = new CodexServer({ box: p.box, argv: p.argv, cwd: p.cwd, out: object => p.out(object), sleep: secs => p.sleep(secs) });
  p.onKill = () => server.closeLogin();
  for (;;) await server.handle(await p.read());
}

// MARK: The calls

function installed(box) {
  if (standIn.noEngine) return null;
  if (mac) return box.kind === "codex" ? "/usr/local/bin/codex" : "/usr/local/bin/claude";
  return box.kind === "codex" ? home + "\\AppData\\Roaming\\npm\\codex.exe" : home + "\\.local\\bin\\claude.exe";
}

mock("engine.binary", async ({ box }) => installed(await boxFor(box)));

mock("engine.prepareFolders", async ({ box }) => { prepare(await boxFor(box)); });

mock("engine.start", async ({ box, arguments: args, directory }) => {
  const found = await boxFor(box);
  if (installed(found) === null) throw new Error(`${found.kind === "codex" ? "Codex" : "Claude Code"} isn't installed.`);
  if (!Array.isArray(args) || typeof directory !== "string") throw new Error("engine.start needs arguments and a directory.");
  prepare(found);
  const codex = found.kind === "codex";
  const argv = codex ? withStoreFlags(args) : args;
  if (codex && stripOverrides(argv)[0] !== "app-server") throw new Error("Only Codex's app server is started this way.");
  const process = new FakeProcess(found, argv, norm(directory));
  standIn.starts.push({ process: process.id, box, arguments: copy(argv), directory });
  process.run(codex ? codexEngine : claudeEngine);
  return { process: process.id };
});

mock("engine.send", ({ process, object }) => { running.get(process)?.push(object); });

mock("engine.stop", ({ process }) => {
  const found = running.get(process);
  if (!found) return;
  found.kill();
});

mock("engine.run", async ({ box, arguments: args }) => {
  const found = await boxFor(box);
  if (installed(found) === null) return { status: 127, output: "" };
  prepare(found);
  if (found.kind === "codex") {
    const argv = stripOverrides(args);
    if (argv[0] === "mcp") return codexMCP(found, argv.slice(1));
    if (argv[0] === "login" && argv[1] === "status") {
      return { status: 0, output: (files.isFile(markFile(found)) ? "Logged in using ChatGPT" : "Not logged in") + "\n" };
    }
    if (argv.includes("--version")) return { status: 0, output: "codex-cli 0.0.0 (fake)\n" };
    return { status: 2, output: "" };
  }
  if (args[0] === "auth") return claudeAuth(found, args.slice(1));
  if (args[0] === "mcp") return claudeMCP(found, args.slice(1));
  if (args.includes("--version")) return { status: 0, output: "0.0.0 (fake engine)\n" };
  return { status: 2, output: "" };
});

mock("engine.loadState", async ({ box }) => {
  const found = await boxFor(box);
  let saved = {};
  try { saved = JSON.parse(files.read(pathsFor(found.id).state)) ?? {}; } catch { saved = {}; }
  return { codeFolder: saved.codeFolder ?? null, recentFolders: saved.recentFolders ?? null,
           signedIn: saved.signedIn ?? null, account: saved.account ?? null };
});

mock("engine.saveState", async ({ box, state }) => {
  const found = await boxFor(box);
  files.write(pathsFor(found.id).state, JSON.stringify(state ?? {}));
});

mock("engine.chatHome", async ({ box }) => {
  const found = await boxFor(box);
  return pathsFor(found.id).chatHome;
});

mock("engine.folders", async ({ box, paths }) => {
  await boxFor(box);
  return (paths ?? []).map(path => ({ path, resolved: norm(path), exists: files.exists(path) }));
});

mock("engine.placed", async ({ box, path }) => {
  const found = await boxFor(box);
  // A folder, something that is not there, or a file over 100 MB keeps its own path.
  if (!files.isFile(path) || files.size(path) > 100_000_000) return path;
  const folder = join(pathsFor(found.id).chatHome, "attachments");
  files.mkdir(folder);
  const name = lastPart(path);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot + 1) : "";
  let target = join(folder, name);
  for (let count = 2; files.exists(target); count += 1) {
    target = join(folder, ext === "" ? `${stem} ${count}` : `${stem} ${count}.${ext}`);
  }
  files.copy(path, target);
  return target;
});

mock("engine.codexPicture", async ({ box, data, mediaType }) => {
  const found = await boxFor(box);
  if (typeof data !== "string" || base64Size(data) === null) return null;
  const file = join(pathsFor(found.id).temp, "pictures", uuid() + (mediaType === "image/jpeg" ? ".jpg" : ".png"));
  files.writeBase64(file, cleanBase64(data));
  return file;
});

mock("engine.savePictures", async ({ box, files: list }) => {
  const found = await boxFor(box);
  const folder = join(pathsFor(found.id).temp, "pictures");
  return (list ?? []).map(entry => {
    const name = entry?.name;
    if (typeof name !== "string" || !/^[\p{L}\p{N}_-]+\.(png|jpg|gif|webp)$/u.test(name)) return { path: null, state: "failed" };
    const path = join(folder, name);
    if (files.isFile(path)) return { path, state: "kept" };
    if (typeof entry.data !== "string") return { path, state: "missing" };
    const size = base64Size(entry.data);
    if (size === null) return { path, state: "undecodable" };
    if (size === 0) return { path, state: "empty" };
    files.writeBase64(path, cleanBase64(entry.data));
    return { path, state: "saved" };
  });
});

mock("engine.signIn", async ({ box }) => {
  const found = await boxFor(box);
  if (found.kind === "codex") throw new Error("A Codex box signs in through its app server.");
  if (installed(found) === null) throw new Error("Claude Code isn't installed.");
  prepare(found);
  nextLogin += 1;
  nextPort += 1;
  const login = `login-${nextLogin}`, port = nextPort;
  const state = { box: found.id, port, live: true };
  signIns.set(login, state);
  const end = status => {
    if (!state.live) return;
    state.live = false;
    ports.delete(port);
    signIns.delete(login);
    deliver("engine.signInExit", { login, status });
  };
  ports.set(port, path => {
    if (!path.startsWith("/callback")) return;
    files.write(markFile(found), "ok");
    end(0);
  });
  const url = `http://localhost:${port}/callback?code=fake&state=fake`;
  // The engine takes a moment to get as far as opening the page.
  clock.after(250, () => { if (state.live) { deliver("engine.signInURL", { login, url }); offer(url); } });
  clock.after(120_000, () => end(1));
  return { login };
});

mock("engine.cancelSignIn", ({ login }) => {
  const state = signIns.get(login);
  if (!state) return;
  state.live = false;
  ports.delete(state.port);
  signIns.delete(login);
});

mock("engine.openLink", async ({ box, url }) => {
  await boxFor(box);
  if (typeof url !== "string" || !/^https:\/\//.test(url)) throw new Error("Only https links are opened.");
  standIn.opened.push(url);
});

mock("engine.robloxStudioMCP", () => standIn.robloxStudioMCP);

function transcriptFile(box, file) {
  const projects = join(pathsFor(box.id).claudeConfig, "projects") + sep;
  const path = norm(String(file));
  if (!path.startsWith(projects) || !path.endsWith(".jsonl") || path.includes(sep + ".." + sep)) {
    throw new Error("That isn't one of this box's conversations.");
  }
  return path;
}

mock("transcripts.files", async ({ box }) => {
  const found = await boxFor(box);
  const projects = join(pathsFor(found.id).claudeConfig, "projects");
  const out = [];
  for (const folder of files.children(projects)) {
    if (!files.isFolder(folder)) continue;
    for (const file of files.children(folder)) {
      if (files.isFile(file) && file.endsWith(".jsonl")) out.push({ file, date: files.date(file) });
    }
  }
  return { files: out, imported: imports.get(found.id) ?? [] };
});

mock("transcripts.lines", async ({ box, file, maxBytes }) => {
  const found = await boxFor(box);
  const text = files.read(transcriptFile(found, file));
  if (text === null) throw new Error("That conversation isn't there.");
  return fromUTF8(utf8(text).slice(0, Math.max(0, maxBytes)));
});

mock("transcripts.lastLines", async ({ box, file, maxBytes }) => {
  const found = await boxFor(box);
  const text = files.read(transcriptFile(found, file));
  if (text === null) throw new Error("That conversation isn't there.");
  const bytes = utf8(text);
  const cut = bytes.length > maxBytes;
  return { text: cut ? fromUTF8(bytes.slice(bytes.length - maxBytes)) : text, cut };
});

mock("codex.ask", async ({ box, method, params }) => {
  const found = await boxFor(box);
  if (found.kind !== "codex" || installed(found) === null) return null;
  if (!["account/read", "account/logout", "thread/list"].includes(method)) throw new Error("That isn't something to ask Codex this way.");
  prepare(found);
  // A short-lived server: initialize, the one question, and it is gone.
  const lines = [];
  const server = new CodexServer({ box: found, argv: ["app-server", ...CodexRuntime.storeFlags], cwd: pathsFor(found.id).chatHome,
                                   out: object => lines.push(copy(object)), sleep: secs => clock.sleep(secs * 1000) });
  await server.handle({ id: 1, method: "initialize", params: CodexRuntime.hello });
  await server.handle({ method: "initialized" });
  await server.handle({ id: 2, method, params: params ?? {} });
  const answer = lines.find(line => line.id === 2 && line.method === undefined);
  return answer && answer.result && typeof answer.result === "object" ? answer.result : null;
});

mock("codex.holdsSignIn", async ({ box }) => files.isFile(join(pathsFor((await boxFor(box)).id).codexHome, "auth.json")));
mock("codex.hasSessions", async ({ box }) => files.isFolder(join(pathsFor((await boxFor(box)).id).codexHome, "sessions")));
mock("codex.readConfig", async ({ box }) => files.read(join(pathsFor((await boxFor(box)).id).codexHome, "config.toml")));
mock("codex.pinStores", async ({ box }) => {
  const config = join(pathsFor((await boxFor(box)).id).codexHome, "config.toml");
  if (!CodexRuntime.storesPinnedIn(files.read(config))) files.write(config, CodexRuntime.pinnedText(files.read(config)));
});

// The real core reads the picture and scales it down; the stand-in hands it back as it is.
mock("attachment.picture", ({ path, data }) => {
  const base64 = typeof data === "string" ? cleanBase64(data) : typeof path === "string" ? files.base64(path) : null;
  if (base64 === null || base64 === "" || base64Size(base64) === null) return null;
  const head = atob(base64.slice(0, 16));
  const mediaType = head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8 ? "image/jpeg" : "image/png";
  return { imageData: base64, mediaType, thumbnail: `data:${mediaType};base64,${base64}` };
});

// BoxStore.engineSignedIn belongs to the store. When its own stand-in is not loaded (the tests), note it here.
if (!hasMock("store.engineSignedIn")) {
  mock("store.engineSignedIn", ({ id, name }) => { standIn.accounts.push({ id, name: name ?? null }); });
}
