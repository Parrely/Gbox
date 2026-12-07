// Plays the Mac app's render scenes (RenderCheck.swift) through the real engine model and its stand-in engines,
// so index.html?scene=05-codex-chat-turn ends up showing what the Mac picture of that name shows.
// Dev only: loaded by dev/index.js, never in the app.
import { store } from "../store.js";
import { hub } from "../engine/index.js";
import { standIn } from "./mock-engine.js";
import { mock } from "../bridge.js";

// The files the stand-in engines write live in their own pretend disk: the rows' file calls read from it here,
// so what a turn builds (a page, a chart, a picture) shows as it does in the app.
const files = standIn.files;
const kind = path => /\.jpe?g$/i.test(path) ? "image/jpeg" : /\.gif$/i.test(path) ? "image/gif" : /\.webp$/i.test(path) ? "image/webp" : "image/png";
const isPicture = path => /\.(png|jpe?g|gif|webp|bmp)$/i.test(path);
const dataURL = path => files.isFile(path) && isPicture(path) ? `data:${kind(path)};base64,${files.base64(path)}` : null;
const measure = url => new Promise(resolve => {
  const image = new Image();
  image.onload = () => resolve({ url, width: image.naturalWidth, height: image.naturalHeight });
  image.onerror = () => resolve(null);
  image.src = url;
});
mock("rows.stat", ({ paths }) => (paths || []).map(path => ({ path, isFile: files.isFile(path), size: files.size(path), modified: files.isFile(path) ? Date.now() - 60000 : null })));
mock("rows.picture", async ({ path }) => { const url = dataURL(path); return url ? measure(url) : null; });
mock("rows.pictureShape", async ({ path }) => { const url = dataURL(path); const made = url ? await measure(url) : null; return made && made.height ? made.width / made.height : null; });
mock("rows.thumbnail", ({ path }) => dataURL(path));
mock("rows.readText", ({ path, limit }) => {
  const text = files.read(path);
  return typeof text === "string" ? { text: text.slice(0, limit), truncated: text.length > limit, size: text.length } : null;
});

const until = (test, seconds = 20) => new Promise(resolve => {
  const started = Date.now();
  const look = () => (test() || Date.now() - started > seconds * 1000) ? resolve() : setTimeout(look, 50);
  look();
});
const turn = async (session, text) => { session.send(text); await until(() => session.busy, 3); await until(() => !session.busy); };
const asked = async (session, text) => { session.send(text); await until(() => session.asks.length > 0); };

const steps = ["05-codex-chat-turn", "06-codex-command-approval", "07a-codex-pictures", "07-codex-question"];

export async function play(scene) {
  await until(() => store.state.boxes.length > 0, 5);
  const named = name => store.state.boxes.find(box => box.name === name);
  const ready = async session => { session.warmUp(); await until(() => session.model != null, 8); };

  if (steps.includes(scene)) {
    const chat = hub.session(named("Client"), "chat");
    await ready(chat);
    await turn(chat, "build me a tiny script");
    if (scene === "05-codex-chat-turn") return;
    await asked(chat, "run the cleanup");
    if (scene === "06-codex-command-approval") return;
    chat.allow(chat.asks[0]); await until(() => !chat.busy);
    await turn(chat, "make two picture buttons");
    if (scene === "07a-codex-pictures") return;
    await asked(chat, "ask me something");
    return;
  }
  if (scene === "08-codex-code-file-approval" || scene === "09-codex-code-done") {
    const code = hub.session(named("Client"), "code");
    await code.ready;
    code.setFolder(standIn.project);
    await ready(code);
    await asked(code, "edit the greeting");
    if (scene === "09-codex-code-done") { code.allow(code.asks[0]); await until(() => !code.busy); }
    return;
  }
  if (scene === "12-claude-tool-screenshot") {
    const claude = hub.session(named("Work"), "chat");
    await ready(claude);
    await turn(claude, "take a screenshot");
    return;
  }
  if (scene === "13-claude-built" || scene === "14-claude-preview-panel") {
    const build = hub.session(named("Work"), "code");
    await build.ready;
    build.setFolder(standIn.project);
    await ready(build);
    await turn(build, "make a page");
    if (scene === "14-claude-preview-panel") {
      const sep = standIn.project.includes("\\") ? "\\" : "/";
      build.preview = { type: "file", path: standIn.project + sep + "preview.html" };
      build.emit();
    }
  }
}
