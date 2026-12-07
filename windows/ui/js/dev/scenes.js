// Stand-ins for the conversation's rows and previews, used only in a plain browser (never in the app).
//
// 1. A stand-in for every core call in windows/bridge/rows.md, registered with mock(). They answer from a small
//    pretend disk: pictures drawn on the spot, a page's text, sizes and dates.
// 2. sceneSession(name): the exact conversation each of the Mac app's render scenes shows (RenderCheck.swift,
//    scripts/fake-claude.py, scripts/fake-codex.py), as a pretend session with the Mac model's names.
//    dev-rows.html shows them, to be compared with the Mac's pictures of the same names.
import { Observable } from "../lib.js";
import { mock, hasMock } from "../bridge.js";
import { isMac } from "../platform.js";

// MARK: A pretend disk

const sep = isMac ? "/" : "\\";
const join = (...parts) => parts.join(sep);
export const sceneHome = isMac ? "/Users/you" : "C:\\Users\\you";
export const sceneRoot = isMac ? join(sceneHome, "Library", "Application Support", "GBox") : join(sceneHome, "AppData", "Roaming", "GBox");
const temp = isMac ? "/var/folders/51/50c9z0r926n373my3h5lwjc00000gn/T" : join(sceneHome, "AppData", "Local", "Temp");

export const sceneBoxes = {
  codex: { id: "C0DE0000-0000-4000-8000-00000000C0DE", name: "Client", colorHex: "34D399", kind: "codex", slug: "client", command: "gbox-client",
           createdAt: 0, hasPIN: false, isHidden: false, usesTouchID: false, locked: false, glyph: null, webPictures: false, pinnedOrg: null, pinnedAccount: null },
  claude: { id: "C1A0DE00-0000-4000-8000-0000000C1A0D", name: "Work", colorHex: "4C8DFF", kind: "claude", slug: "work", command: "gbox-work",
            createdAt: 0, hasPIN: false, isHidden: false, usesTouchID: false, locked: false, glyph: "sf:briefcase.fill", webPictures: false, pinnedOrg: null, pinnedAccount: null },
};
const boxFolder = box => join(sceneRoot, "Boxes", box.id);
const pictures = box => join(boxFolder(box), "tmp", "pictures");

/** path (lower case on Windows) -> { picture: [width, height, [r, g, b]] } | { text } | { bytes } , with size and modified */
const disk = new Map();
const key = path => isMac ? path : String(path).toLowerCase();
function put(path, what) { disk.set(key(path), { path, modified: Date.now() - 60000, ...what }); return path; }
const drawn = new Map();

/** fake-claude.py's png(): one colour, darker towards the bottom, with a clear edge six pixels wide. */
function draw([width, height, [r, g, b]], scale = 1) {
  const id = [width, height, r, g, b, scale].join();
  if (drawn.has(id)) return drawn.get(id);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  const fill = context.createLinearGradient(0, 0, 0, canvas.height);
  fill.addColorStop(0, `rgb(${r}, ${g}, ${b})`);
  fill.addColorStop(1, `rgb(${Math.trunc(r * 0.75)}, ${Math.trunc(g * 0.75)}, ${Math.trunc(b * 0.75)})`);
  context.fillStyle = fill;
  const edge = 6 * scale;
  context.fillRect(edge, edge, canvas.width - edge * 2, canvas.height - edge * 2);
  const url = canvas.toDataURL("image/png");
  drawn.set(id, url);
  return url;
}

/** A small picture of a page, as a file manager's thumbnail of an HTML file. */
function pageThumb(side) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const context = canvas.getContext("2d");
  context.fillStyle = "#101014";
  context.fillRect(0, 0, side, side);
  context.fillStyle = "rgba(238, 238, 238, 0.85)";
  context.fillRect(side * 0.08, side * 0.1, side * 0.3, side * 0.035);
  return canvas.toDataURL("image/png");
}

/** What the core checks first on every call: the path is in the box's own folders or the session's folder. */
function allowed({ box, folder }, path) {
  const inside = (root) => !!root && (key(path) === key(root) || key(path).startsWith(key(root) + sep));
  const own = Object.values(sceneBoxes).find(one => one.id === box);
  return !!own && typeof path === "string" && (inside(boxFolder(own)) || inside(folder));
}
const fileAt = (scope, path) => allowed(scope, path) ? disk.get(key(path)) || null : null;
const wait = ms => new Promise(done => setTimeout(done, ms));

// MARK: The core's calls (windows/bridge/rows.md)

const stand = (name, handler) => { if (!hasMock(name)) mock(name, handler); };

stand("rows.stat", ({ box, folder, paths }) => (paths || []).map(path => {
  const file = fileAt({ box, folder }, path);
  return { path, isFile: !!file, size: file ? file.size ?? (file.text ? file.text.length : 4096) : 0, modified: file ? file.modified : null };
}));
stand("rows.pictureShape", ({ box, folder, path }) => {
  const file = fileAt({ box, folder }, path);
  return file?.picture ? file.picture[0] / file.picture[1] : null;
});
stand("rows.picture", async ({ box, folder, path, max }) => {
  const file = fileAt({ box, folder }, path);
  if (!file?.picture) return null;
  const [width, height] = file.picture;
  const scale = Math.min(1, max / Math.max(width, height));
  return { url: draw(file.picture, scale), width: Math.round(width * scale), height: Math.round(height * scale) };
});
stand("rows.thumbnail", ({ box, folder, path, side }) => {
  const file = fileAt({ box, folder }, path);
  if (!file) return null;
  if (file.picture) return draw(file.picture, Math.min(1, side / Math.max(file.picture[0], file.picture[1])));
  return /\.html?$/i.test(path) ? pageThumb(side) : null;
});
stand("rows.readText", ({ box, folder, path, limit }) => {
  const file = fileAt({ box, folder }, path);
  if (!file || typeof file.text !== "string") return null;
  return { text: file.text.slice(0, limit), truncated: file.text.length > limit, size: file.text.length };
});
stand("rows.open", ({ path }) => { console.info("open with its own program:", path); });
stand("rows.openLink", ({ url }) => { if (!/^https?:\/\//i.test(url)) throw new Error("Only web addresses can be opened."); console.info("open in the browser:", url); });
stand("rows.reveal", ({ path }) => { console.info("show in the file manager:", path); });
stand("rows.copyPicture", ({ path }) => { console.info("copy the picture:", path); return true; });
stand("rows.startDrag", ({ path }) => { console.info("drag out:", path); });

/** FNV-1a, 64 bits, as hex: the name a fetched picture is kept under. */
function fnv(text) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return hash.toString(16);
}
const webKept = (box, url) => { const own = Object.values(sceneBoxes).find(one => one.id === box); return own ? join(pictures(own), `web-${fnv(url)}.png`) : null; };
stand("rows.webPictureKept", ({ box, url }) => { const path = webKept(box, url); return path && disk.has(key(path)) ? path : null; });
stand("rows.webPictureLoad", async ({ box, url }) => {
  const path = webKept(box, url);
  if (!path) return { problem: "notAllowed" };
  await wait(700);
  if (/page\.png|\/docs/.test(url)) return { problem: "notAPicture" };
  if (/huge/.test(url)) return { problem: "tooBig" };
  if (/made-up|missing/.test(url)) return { problem: "unreachable" };
  put(path, { picture: [800, 400, [0, 51, 141]] });
  return { path };
});

// MARK: A pretend session

const model = {
  codex: { value: "gpt-6.2-sol", name: "GPT-6.2 Sol", resolved: null, detail: "", efforts: ["low", "medium", "high"], standardEffort: "medium" },
  claude: { value: "opus", name: "Opus 5.5", resolved: null, detail: "", efforts: ["low", "medium", "high"], standardEffort: "medium" },
};

/** EngineSession, as far as the conversation and the message box read it. Nothing here talks to an engine. */
export class SceneSession extends Observable {
  items = []; busy = false; asks = []; servers = []; models = []; model = null; sessionID = null; failure = null; preview = null;
  recents = []; live = true; steps = []; turnStarted = null; lastTurnSeconds = null; contextUsed = null; commands = []; limits = [];
  plan = null; permissionMode = "default"; chosenModel = null; effort = "medium"; folder = null; resumedTitle = null; recentFolders = [];
  /** What was asked of the session, for whoever is looking: ["allow", ask.id, {...}] … */
  log = [];

  constructor(box, mode) {
    super();
    this.box = box;
    this.mode = mode;
    this.models = [model[box.kind]];
    this.chosenModel = model[box.kind].value;
    this.permissionMode = box.kind === "codex" ? "codex-auto" : "default";
    this.folder = mode === "chat" ? join(boxFolder(box), "chat") : null;
  }
  get isEmpty() { return this.items.length === 0; }
  get title() { return this.resumedTitle ?? this.items.find(item => item.kind === "user")?.text ?? null; }
  get otherFolders() { return []; }
  get modeChoices() {
    return this.box.kind === "codex"
      ? [{ value: "codex-read", name: "Read only" }, { value: "codex-auto", name: "Auto" }, { value: "codex-full", name: "Full access" }]
      : [{ value: "default", name: "Ask before acting" }, { value: "acceptEdits", name: "Accept edits" }, { value: "plan", name: "Plan only" }, { value: "auto", name: "Auto" }];
  }
  get modelMenu() { return this.models; }
  get currentModelName() { return this.models[0].name; }
  get effortLevels() { return this.models[0].efforts; }
  isCurrent(choice) { return choice.value === this.chosenModel; }
  commandMatches() { return []; }
  suggestFiles() { return Promise.resolve([]); }
  askUsage() {}
  warmUp() {}
  chooseModel(value) { this.chosenModel = value; this.emit(); }
  chooseEffort(value) { this.effort = value; this.emit(); }
  choosePermissionMode(value) { this.permissionMode = value; this.emit(); }
  setFolder(path) { this.folder = path; this.emit(); }

  #say(what) { this.log.push(what); console.info("session:", ...what); }
  send(text) {
    this.#say(["send", text]);
    this.items = [...this.items, { id: "u" + this.items.length, kind: "user", text }];
    this.busy = true; this.turnStarted = Date.now(); this.lastTurnSeconds = null;
    this.emit();
    setTimeout(() => {
      if (!this.busy) return;
      this.items = [...this.items, { id: "a" + this.items.length, kind: "assistant", text: "This is a stand-in: no engine is running behind this page." }];
      this.busy = false; this.turnStarted = null; this.emit();
    }, 2400);
  }
  interrupt() { this.#say(["interrupt"]); if (!this.busy) return; this.busy = false; this.turnStarted = null; this.asks = []; this.#settle(); this.emit(); }
  allow(ask, { always = false, answers = null } = {}) { this.#say(["allow", ask.id, { always, answers }]); this.#answered(ask); }
  deny(ask) { this.#say(["deny", ask.id]); this.#answered(ask); }
  #answered(ask) {
    this.asks = this.asks.filter(one => one.id !== ask.id);
    this.emit();
    setTimeout(() => { if (this.asks.length === 0) { this.busy = false; this.turnStarted = null; this.#settle(); this.emit(); } }, 900);
  }
  #settle() {
    this.items = this.items.map(item => item.kind === "tool" && item.tool.running ? { ...item, tool: { ...item.tool, running: false } } : item);
  }
}

// MARK: The scenes

let count = 0;
const id = () => "scene-" + (++count);
const user = text => ({ id: id(), kind: "user", text });
const reply = text => ({ id: id(), kind: "assistant", text });
const thinking = text => ({ id: id(), kind: "thinking", text });
const tool = (name, title, more = {}) => ({ id: id(), kind: "tool", tool: { name, title, summary: "", input: "", result: null, isError: false,
  running: false, isMCP: false, path: null, removed: null, added: null, pictures: [], ...more } });
const picture = (path, caption) => ({ id: id(), kind: "picture", picture: { path, caption, running: false, problem: null } });
const shell = (command, result, more = {}) => tool("Bash", "Shell", { summary: command, input: command, result, ...more });

const greeterOld = "func greet() {\n    print(\"hello\")", greeterNew = "func greet(_ name: String) {\n    print(\"hello, \\(name)\")";
const doneSteps = [
  { id: "1", text: "Read the greeter and its tests", doing: "Reading the greeter and its tests", status: "completed" },
  { id: "2", text: "Add a name to the greeting", doing: "Adding a name to the greeting", status: "completed" },
  { id: "3", text: "Run the tests", doing: "Running the tests", status: "completed" },
];

/** Codex in Chat: "build me a tiny script", a full turn with a plan. */
function buildTurn(folder) {
  return [user("build me a tiny script"),
    thinking("Looking at how the greeting is built."),
    shell("cat Sources/App/Greeter.swift", "func greet() {\n    print(\"hello\")\n}\n"),
    tool("Edit", "Edit", { path: join(folder, "Sources", "App", "Greeter.swift"), removed: greeterOld, added: greeterNew }),
    tool("Write", "Create", { path: join(folder, "Tests", "GreetAllTests.swift"), added: "import XCTest\n\nfinal class GreetAllTests: XCTestCase {}\n" }),
    shell("swift test", "Executed 12 tests, with 0 failures\n"),
    reply("Done. `greet` now takes a name, and **all 12 tests pass**.")];
}
function cleanupTurn() {
  return [user("run the cleanup"), shell("rm -rf build", ""), reply("Done. The command ran and **removed the build folder**.")];
}
function picturesTurn(box) {
  const first = put(join(pictures(box), "ig_button-1.png"), { picture: [360, 120, [124, 92, 255]] });
  const second = put(join(pictures(box), "ig_button-2.png"), { picture: [360, 120, [52, 211, 153]] });
  return [user("make two picture buttons"), reply("I'll make two buttons."),
    picture(first, "A wide game menu button, colour 1."), picture(second, "A wide game menu button, colour 2."),
    reply("Made **two buttons** as separate pictures.")];
}

const scenes = {
  "05-codex-chat-turn"() {
    const session = new SceneSession(sceneBoxes.codex, "chat");
    session.items = buildTurn(session.folder);
    session.steps = doneSteps;
    return session;
  },
  "06-codex-command-approval"() {
    const session = new SceneSession(sceneBoxes.codex, "chat");
    session.items = [...buildTurn(session.folder), user("run the cleanup"), shell("rm -rf build", null, { running: true })];
    session.steps = doneSteps;
    session.busy = true;
    session.turnStarted = Date.now() - 1200;
    session.asks = [{ id: id(), toolName: "Bash", title: "Shell", detail: "rm -rf build\n\nThis removes files outside what the sandbox allows.",
      input: { command: "rm -rf build" }, suggestions: ["session"], questions: [], headline: "Codex wants to run a command" }];
    return session;
  },
  "07-codex-question"() {
    const session = new SceneSession(sceneBoxes.codex, "chat");
    session.items = [...buildTurn(session.folder), ...cleanupTurn(), ...picturesTurn(session.box), user("ask me something")];
    session.steps = doneSteps;
    session.busy = true;
    session.turnStarted = Date.now() - 1200;
    session.asks = [{ id: id(), toolName: "AskUserQuestion", title: "a question", detail: "", input: {}, suggestions: [], headline: null,
      questions: [{ id: 0, text: "Which flavour should I use?", header: "Flavour", multi: false, key: "flavour",
                    options: [{ label: "Vanilla", detail: "The plain one" }, { label: "Mint", detail: "The fresh one" }] }] }];
    return session;
  },
  "07a-codex-pictures"() {
    const session = new SceneSession(sceneBoxes.codex, "chat");
    session.items = [...buildTurn(session.folder), ...cleanupTurn(), ...picturesTurn(session.box)];
    session.steps = doneSteps;
    return session;
  },
  "08-codex-code-file-approval"() {
    const session = new SceneSession(sceneBoxes.codex, "code");
    session.folder = join(temp, "gbox-render-project");
    const file = join(session.folder, "Sources", "App", "Greeter.swift");
    session.items = [user("edit the greeting"), tool("Edit", "Edit", { path: file, removed: greeterOld, added: greeterNew, running: true })];
    session.busy = true;
    session.turnStarted = Date.now() - 1200;
    session.asks = [{ id: id(), toolName: "Edit", title: "Edit", detail: file, suggestions: ["session"], questions: [], headline: "Codex wants to change a file",
      input: { file_path: file, old_string: greeterOld, new_string: greeterNew } }];
    return session;
  },
  "09-codex-code-done"() {
    const session = new SceneSession(sceneBoxes.codex, "code");
    session.folder = join(temp, "gbox-render-project");
    session.items = [user("edit the greeting"),
      tool("Edit", "Edit", { path: join(session.folder, "Sources", "App", "Greeter.swift"), removed: greeterOld, added: greeterNew }),
      reply("Done. The greeting takes a name now.")];
    session.lastTurnSeconds = 6;
    return session;
  },
  "11-claude-chat"() { return new SceneSession(sceneBoxes.claude, "chat"); },
  "12-claude-tool-screenshot"() {
    const session = new SceneSession(sceneBoxes.claude, "chat");
    const shot = put(join(pictures(session.box), "toolu_shot-1.png"), { picture: [300, 180, [245, 165, 36]] });
    session.items = [user("take a screenshot"), reply("I'll capture the viewport."),
      tool("mcp__Roblox_Studio__screen_capture", "Roblox Studio · screen_capture", { isMCP: true, input: "{\n\n}", result: "Captured the viewport.", pictures: [shot] }),
      reply("Here is the viewport.")];
    return session;
  },
  "13-claude-built"() {
    const session = new SceneSession(sceneBoxes.claude, "code");
    session.folder = join(temp, "gbox-render-site");
    const html = "<!doctype html><html><body style='font:16px system-ui;background:#101014;color:#eee;padding:24px'>"
      + "<h1>Hello from the box</h1><img src='chart.png'></body></html>";
    const page = put(join(session.folder, "preview.html"), { text: html });
    put(join(session.folder, "chart.png"), { picture: [320, 160, [76, 141, 255]] });
    session.items = [user("make a page"), reply("I'll build the page and a chart for it."),
      tool("Write", "Write", { path: page, summary: page, added: html, result: "File created." }),
      tool("Bash", "Bash", { summary: "python3 chart.py", input: "python3 chart.py", result: "wrote chart.png" }),
      reply("Built [the page](preview.html) with a chart saved as `chart.png`. It is also running at http://localhost:5173.")];
    return session;
  },
  "14-claude-preview-panel"() {
    const session = scenes["13-claude-built"]();
    session.preview = { type: "file", path: join(session.folder, "preview.html") };
    return session;
  },
  // Not one of the Mac's pictures: every kind of row at once, for looking at the ones the scenes never show.
  "rows-everything"() {
    const session = new SceneSession(sceneBoxes.claude, "code");
    session.folder = join(temp, "gbox-render-site");
    put(join(session.folder, "notes.md"), { text: "# Notes\n\nA few lines of **Markdown**, shown as text.\n" });
    put(join(session.folder, "report.pdf"), { bytes: true, size: 182044 });
    put(join(session.folder, "model.usdz"), { bytes: true, size: 2400000 });
    put(join(session.folder, "tall.png"), { picture: [300, 900, [240, 98, 166]] });
    session.items = [
      { id: id(), kind: "media", media: [{ id: "m1", name: "a rather long file name for a design brief.pdf", thumbnail: null },
                                          { id: "m2", name: "shot.png", thumbnail: draw([192, 144, [163, 217, 79]]) }] },
      user("Show me every kind of row.\nOn two lines."),
      thinking("The user wants to see everything.\nI will go through each kind in turn."),
      tool("Read", "Read", { path: join(session.folder, "notes.md"), summary: "notes.md", input: "{\n  \"file_path\" : \"notes.md\"\n}", result: "# Notes" }),
      tool("Grep", "Grep", { summary: "TODO", input: "{\n  \"pattern\" : \"TODO\"\n}", result: "No such file", isError: true }),
      reply("# A heading\n## A smaller one\n### The smallest\n\nA paragraph with **bold**, *italic*, ~~struck~~, `code` and [a link](https://example.com).\nIts second line.\n\n"
        + "- one\n- two\n  - nested\n1. first\n2. second\n\n> A quote,\n> on two lines.\n\n| File | Size |\n| --- | --- |\n| notes.md | 1 KB |\n| report.pdf | 182 KB |\n\n---\n\n"
        + "```swift\nfunc greet(_ name: String) {\n    print(\"hello, \\(name)\")\n}\n```\n\nSee `notes.md`, `report.pdf`, `model.usdz` and `tall.png`. "
        + "A logo: [the logo (SVG)](https://static.example.com/logo.svg), and ![a photo](https://pictures.example.com/made-up/stadium.jpg)."),
      { id: id(), kind: "notice", text: "Switched to Opus 5.5.", isError: false },
      { id: id(), kind: "notice", text: "The engine stopped unexpectedly.", isError: true },
      { id: id(), kind: "picture", picture: { path: null, caption: "", running: true, problem: null } },
      { id: id(), kind: "picture", picture: { path: null, caption: "", running: false, problem: "The picture could not be made." } },
      { id: id(), kind: "picture", picture: { path: join(pictures(session.box), "gone.png"), caption: "", running: false, problem: null } },
    ];
    session.steps = [{ ...doneSteps[0] }, { ...doneSteps[1], status: "in_progress" }, { ...doneSteps[2], status: "pending" }];
    session.lastTurnSeconds = 75;
    session.failure = "Claude Code stopped before it finished. Send a message to carry on.";
    return session;
  },
};

export const sceneNames = Object.keys(scenes);

/** The conversation one of the Mac app's render scenes shows, as a pretend session. Null for a name that is not a scene. */
export function sceneSession(name) {
  const make = scenes[name];
  return make ? make() : null;
}
