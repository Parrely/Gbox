// What dev-frame.html runs: puts the pretend engine (fake-frame.js) into one of the frame's states and mounts
// the real EnginePane where the shell would, at the size it has in the window.
import { html, render, hexCSS, rgb } from "../lib.js";
import { deliver } from "../bridge.js";
import { store } from "../store.js";
import { fakeHub, fakeCore, CodexModes } from "./fake-frame.js";
import { EnginePane } from "../engineview/index.js";

const query = new URLSearchParams(location.search);
const state = query.get("state") || "empty";
const open = query.get("open") || "";
const home = "/Users/dev";

const boxes = {
  codex: { id: "C0DE0000-0000-4000-8000-000000000001", name: "Client", colorHex: "34D399", kind: "codex", slug: "client", command: "gbox-client",
           createdAt: 0, hasPIN: false, isHidden: false, usesTouchID: false, locked: false, glyph: null, webPictures: false, pinnedOrg: null, pinnedAccount: null },
  claude: { id: "C1A0DE00-0000-4000-8000-000000000002", name: "Work", colorHex: "4C8DFF", kind: "claude", slug: "work", command: "gbox-work",
            createdAt: 0, hasPIN: false, isHidden: false, usesTouchID: false, locked: false, glyph: "sf:briefcase.fill", webPictures: false, pinnedOrg: null, pinnedAccount: null },
};
const codeStates = ["codeNoFolder", "codeFolders", "codeEmpty", "built", "preview"];
const mode = query.get("mode") || (codeStates.includes(state) ? "code" : "chat");
const box = boxes[query.get("box") || (["built", "preview", "codeEmpty"].includes(state) ? "claude" : "codex")];

// What the shell's store would hold: just enough for the frame (the home folder, the box in front).
store.state = { ...store.state, boxes: [box], selection: box.id, home, platform: "windows" };
store.ready = true;
document.documentElement.style.setProperty("--box", hexCSS(box.colorHex));
document.documentElement.style.setProperty("--box-rgb", rgb(box.colorHex).join(", "));

const auth = fakeHub.auth(box);
const session = fakeHub.session(box, mode);
auth.account = box.kind === "codex" ? "dev@example.com" : "fake@example.com";

function engine() {
  if (box.kind === "codex") {
    session.models = [
      { value: "gpt-6.2-sol", name: "GPT-6.2 Sol", resolved: null, detail: "", efforts: ["low", "medium", "high", "xhigh"], standardEffort: "medium" },
      { value: "gpt-6.2-mini", name: "GPT-6.2 Mini", resolved: null, detail: "", efforts: ["low", "medium", "high"], standardEffort: "medium" },
    ];
    session.model = "gpt-6.2-sol";
    session.permissionMode = CodexModes.standard;
    session.limits = [{ label: "5-hour limit", percent: 42, resets: Date.now() + 2 * 3600e3 }, { label: "Weekly limit", percent: 12, resets: Date.now() + 3 * 86400e3 }];
    session.plan = "Plus";
  } else {
    session.models = [
      { value: "default", name: "Default", resolved: "claude-opus-5-5", detail: "", efforts: ["low", "medium", "high", "max"], standardEffort: "medium" },
      { value: "opus", name: "Opus", resolved: "claude-opus-5-5", detail: "", efforts: ["low", "medium", "high", "max"], standardEffort: "medium" },
      { value: "fable", name: "Fable", resolved: "claude-fable-5-2", detail: "", efforts: ["low", "medium", "high"], standardEffort: "medium" },
      { value: "sonnet", name: "Sonnet", resolved: "claude-sonnet-5-5", detail: "", efforts: ["low", "medium", "high"], standardEffort: "medium" },
      { value: "haiku", name: "Haiku", resolved: "claude-haiku-5-5", detail: "", efforts: [], standardEffort: null },
    ];
    session.model = "claude-opus-5-5";
    session.limits = [{ label: "5-hour limit", percent: 55, resets: Date.now() + 3600e3 }, { label: "Weekly · all models", percent: 8, resets: Date.now() + 4 * 86400e3 },
                      { label: "Weekly · Fable", percent: 91, resets: null }];
    session.plan = "Max";
  }
  session.effort = "medium";
  session.commands = [
    { name: "compact", detail: "Clear the conversation but keep a summary", hint: "[instructions]" },
    { name: "context", detail: "Show what is filling the conversation's memory", hint: "" },
    { name: "cost", detail: "Show what this conversation has used", hint: "" },
    { name: "init", detail: "Write a guide to this project for the engine", hint: "" },
    { name: "mcp", detail: "Manage MCP servers", hint: "" },
    { name: "memory", detail: "Edit what the engine remembers", hint: "" },
    { name: "review", detail: "Review a pull request", hint: "[number]" },
    { name: "security-review", detail: "Look over pending changes for security problems", hint: "" },
    { name: "status", detail: "Show the engine's version, model and account", hint: "" },
  ];
}
function turn(text, reply) {
  session.items = [{ id: "u-1", kind: "user", text }, { id: "r-1", kind: "assistant", text: reply }];
  session.sessionID = "session-a";
  session.recents = [{ id: "session-a", title: text, date: Date.now() - 4 * 60e3, file: "", folder: mode === "code" ? session.folder : null, imported: false }, ...session.recents];
  session.lastTurnSeconds = 9;
  session.contextUsed = 0.18;
}

switch (state) {
  case "signedOut": auth.state = { kind: "signedOut" }; break;
  case "noEngine": auth.state = { kind: "noEngine" }; break;
  case "checking": auth.state = { kind: "checking" }; break;
  case "signingIn": auth.state = { kind: "signingIn" }; break;
  case "problem": auth.state = { kind: "signedOut" }; auth.signInProblem = "the sign-in was cancelled before it finished"; break;
  default:
    auth.state = { kind: "signedIn", name: auth.account };
    engine();
}
if (mode === "code") {
  if (state === "codeFolders") session.recentFolders = [home + "/Projects/site", home + "/Projects/a-folder-with-quite-a-long-name/packages/interface/components", home + "/Desktop/notes"];
  if (!["codeNoFolder", "codeFolders"].includes(state)) {
    session.folder = home + "/Projects/gbox-render-site";
    session.recentFolders = [session.folder, home + "/Projects/site", home + "/Desktop/notes"];
  }
  session.recents = [
    { id: "s-1", title: "Add a dark theme to the settings page", date: Date.now() - 3 * 3600e3, file: "", folder: home + "/Projects/site", imported: false },
    { id: "s-2", title: "Why does the build fail on Windows", date: Date.now() - 26 * 3600e3, file: "", folder: home + "/Projects/a-folder-with-quite-a-long-name", imported: false },
    { id: "s-3", title: "Tidy the README", date: Date.now() - 9 * 86400e3, file: "", folder: null, imported: true },
  ];
  if (query.has("norecents") || state === "built" || state === "preview") session.recents = [];
} else if (query.has("recents")) {
  session.recents = [
    { id: "c-1", title: "Plan a week in Lisbon", date: Date.now() - 50 * 60e3, file: "", folder: null, imported: false },
    { id: "c-2", title: "What is a monad, really", date: Date.now() - 2 * 86400e3, file: "", folder: null, imported: false },
  ];
}
if (query.has("servers")) {
  session.servers = [{ name: "Roblox_Studio", status: "connected" }, { name: "linear", status: "needs-auth" }, { name: "local_files", status: "failed" }, { name: "notes", status: "pending" }];
  fakeCore.saved[box.id] = ["Roblox_Studio", "linear", "old_one"];
}
if (query.has("nobranch")) fakeCore.branch = null;
if (state === "busy") {
  session.items = [{ id: "u-1", kind: "user", text: "build me a tiny script" }];
  session.sessionID = "session-a";
  session.recents = [{ id: "session-a", title: "build me a tiny script", date: Date.now(), file: "", folder: null, imported: false }, ...session.recents];
  session.busy = true;
  session.turnStarted = Date.now() - 12e3;
}
if (state === "done" || state === "attachments") turn("build me a tiny script", "Done. greet now takes a name, and all 12 tests pass.");
if (state === "built" || state === "preview") turn("make a page", "Built the page with a chart saved as chart.png.");
if (state === "preview") session.preview = { type: "file", path: session.folder + "/preview.html" };

// ?still: nothing moves, so a picture taken of a tab in the background shows where things end up.
if (query.has("still")) {
  const still = document.createElement("style");
  still.textContent = "*, *::before, *::after { transition: none !important; animation-duration: 0s !important; animation-delay: 0s !important; }";
  document.head.append(still);
}

const tall = query.get("h") === "win";
render(html`<div class=${"fx-window" + (tall ? " win" : "")}>
  <div class="fx-stage edge">
    <div class="fx-light" />
    <div class="fx-bar"><span class="fx-dot" />${box.name}<span class="fx-note">dev-frame · ${state} · ${mode}</span></div>
    <div class="hairline" />
    <div class="fx-pane"><${EnginePane} box=${box} mode=${mode} /></div>
  </div>
</div>`, document.getElementById("app"));

// Opening things for a picture.
const press = selector => document.querySelector(selector)?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
const click = selector => document.querySelector(selector)?.click();
const type = text => {
  const field = document.querySelector(".ef-composer-field");
  if (!field) return;
  field.focus();
  field.value = text;
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
};
setTimeout(() => {
  if (state === "attachments") {
    const where = document.querySelector(".ef-composer")?.getBoundingClientRect();
    if (where) deliver("frame.drop", { phase: "drop", x: where.left + 40, y: where.top + 20, items: [
      { path: home + "/Desktop/screenshot of the page.png", isDirectory: false }, { path: home + "/Projects/site/notes on the redesign, second draft.md", isDirectory: false },
      { path: home + "/Projects/site/assets", isDirectory: true }, { path: home + "/Desktop/logo.jpg", isDirectory: false }] });
  }
  if (query.has("dropping")) {
    const where = document.querySelector(".ef-composer")?.getBoundingClientRect();
    if (where) deliver("frame.drop", { phase: "over", x: where.left + 40, y: where.top + 20, items: [{ path: home + "/Desktop/a.png", isDirectory: false }] });
  }
  if (query.has("draft")) type(query.get("draft"));
  switch (open) {
    case "model": press('[data-menu="model"]'); break;
    case "effort":
      press('[data-menu="model"]');
      setTimeout(() => {
        const rows = document.querySelectorAll(".ef-menu-row");
        rows[rows.length - 1]?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      }, 80);
      break;
    case "mode": press('[data-menu="mode"]'); break;
    case "folder": press('[data-menu="folder"]'); break;
    case "account": press('[data-menu="account"]'); break;
    case "mcp": click('[data-menu="mcp"]'); break;
    case "usage": click('[data-menu="usage"]'); break;
    case "slash": type("/"); break;
    case "files": type("look at @s"); break;
    default:
  }
}, 250);

// ?ref=04-codex-chat-empty lays the Mac picture over the page: press 1 to flip it on and off, 2 for the difference.
if (query.get("ref")) {
  const picture = document.createElement("img");
  picture.src = "dev-frame-ref/" + query.get("ref") + ".png";
  picture.style.cssText = "position:fixed;left:0;top:0;width:1220px;height:820px;z-index:99999;pointer-events:none;display:none";
  document.body.append(picture);
  globalThis.refPicture = (how) => {
    picture.style.display = how ? "block" : "none";
    picture.style.mixBlendMode = how === "difference" ? "difference" : "normal";
    picture.style.opacity = how === "half" ? 0.5 : 1;
  };
  addEventListener("keydown", event => {
    if (event.target.matches("input, textarea")) return;
    if (event.key === "1") refPicture(picture.style.display === "none" ? "over" : null);
    if (event.key === "2") refPicture(picture.style.display === "none" ? "difference" : null);
  });
  if (query.get("show")) refPicture(query.get("show"));
}

// For poking at from the console.
Object.assign(globalThis, { fakeSession: session, fakeAuth: auth, fakeHub, fakeCore });
