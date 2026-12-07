// The engine model: Engine.swift and CodexEngine.swift. No views here.
//
//   text.js         EngineMode, Suite, ToolText, UsageLimit, Attachment and the string helpers
//   runtime.js      EngineRuntime, EngineProcess, EngineState: the interface's side of a running engine
//   session.js      EngineSession: a conversation, and Claude Code's stream-json protocol
//   codex.js        CodexRuntime, CodexModes, CodexItems, and the Codex half of EngineSession and EngineAuth
//   transcripts.js  Transcripts (saved conversations) and ResultPictures
//   activity.js     Activity summaries
//   auth.js         EngineAuth: sign-in for a box's engine
//   hub.js          EngineHub (`hub`) and KnownMCP
//   clock.js        time and timers, so tests can stand in for them
// What it asks of the core is written in windows/bridge/engine.md.
export { hub, EngineHub, KnownMCP } from "./hub.js";
export { EngineSession } from "./session.js";
export { EngineAuth } from "./auth.js";
export { EngineRuntime, EngineProcess, EngineState } from "./runtime.js";
export { EngineMode, Suite, ToolText, UsageLimit, resetText, Attachment } from "./text.js";
export { Activity } from "./activity.js";
export { Transcripts, ResultPictures, toolCall } from "./transcripts.js";
export { CodexRuntime, CodexModes, CodexState, CodexItems } from "./codex.js";
export { clock, setClock } from "./clock.js";
