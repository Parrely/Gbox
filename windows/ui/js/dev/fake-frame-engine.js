// What dev-frame.html gives the frame in place of js/engine/index.js: the pretend hub from fake-frame.js.
// Everything else the engine model exports is the real thing (its plain helpers: Activity, Transcripts,
// Attachment and so on), so the real conversation.js and previews.js can be shown around the pretend session.
export * from "../engine/text.js";
export * from "../engine/activity.js";
export * from "../engine/transcripts.js";
export * from "../engine/clock.js";
export { EngineRuntime, EngineProcess, EngineState } from "../engine/runtime.js";
export { CodexRuntime, CodexState, CodexItems } from "../engine/codex.js";
export { fakeHub as hub, FakeHub as EngineHub, FakeSession as EngineSession, FakeAuth as EngineAuth,
         CodexModes, ToolText, KnownMCP, resetText } from "./fake-frame.js";
