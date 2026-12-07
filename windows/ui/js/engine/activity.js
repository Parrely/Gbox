// Engine.swift: Activity.
import { baseName } from "../lib.js";
import { capitalized } from "./text.js";

/** @typedef {import("../types.js").ToolCall} ToolCall */
/** @typedef {import("../types.js").EngineItem} EngineItem */

function file(call) {
  if (call.path === null || call.path === undefined) return "a file";
  return baseName(call.path) || call.path;
}

function category(call) {
  if (call.isMCP) return "mcp:" + call.title.split(" · ")[0];
  switch (call.name) {
    case "Read": return "read";
    case "Edit": case "MultiEdit": case "NotebookEdit": return "edited";
    case "Write": return "created";
    case "Bash": case "BashOutput": case "KillShell": return "ran";
    case "Grep": case "Glob": case "LS": return "searched";
    case "WebFetch": case "WebSearch": return "web";
    case "Task": case "Agent": return "agent";
    default: return "other:" + call.title;
  }
}

function lineCount(text) {
  if (text === null || text === undefined || text === "") return 0;
  return text.split("\n").length;
}

/** Turns a run of tool calls into one plain line, such as "Read 2 files, edited Greeter.swift, ran a command". */
export const Activity = {
  /**
   * What is happening right now, for a tool that is still running.
   * @param {ToolCall} call
   */
  doing(call) {
    switch (category(call)) {
      case "read": return `Reading ${file(call)}`;
      case "edited": return `Editing ${file(call)}`;
      case "created": return `Creating ${file(call)}`;
      case "ran": return "Running a command";
      case "searched": return "Searching the code";
      case "web": return "Searching the web";
      case "agent": return "Running an agent";
      default: return `Using ${call.title}`;
    }
  },

  /**
   * @param {EngineItem[]} items
   * @param {boolean} active
   * @returns {{text:string, added:number, removed:number, failed:boolean}}
   */
  summary(items, active) {
    const order = [];
    const calls = new Map();
    const out = { text: "", added: 0, removed: 0, failed: false };
    let steps = 0;
    for (const item of items) {
      if (item.kind === "thinking") {
        if (!calls.has("thought")) { order.push("thought"); calls.set("thought", []); }
      } else if (item.kind === "tool") {
        const call = item.tool;
        steps += 1;
        const key = category(call);
        if (!calls.has(key)) { order.push(key); calls.set(key, []); }
        calls.get(key).push(call);
        if (key === "edited" || key === "created") {
          out.added += lineCount(call.added);
          out.removed += lineCount(call.removed);
        }
        if (call.isError) out.failed = true;
      }
    }

    if (active) {
      const last = items.length ? items[items.length - 1] : null;
      if (last && last.kind === "tool" && last.tool.running) {
        out.text = Activity.doing(last.tool) + "…";
      } else if (last && last.kind === "thinking") {
        out.text = "Thinking…";
      } else {
        out.text = "Working…";
      }
      if (steps > 1) out.text += `  ·  step ${steps}`;
      return out;
    }

    const counted = (list, one, many) => list.length === 1 ? one : `${list.length} ${many}`;
    const files = list => {
      // Calls without a path each count as a file of their own.
      const paths = new Set(list.map((call, index) => call.path ?? `\u0000${index}`));
      return paths.size === 1 ? file(list[0]) : `${paths.size} files`;
    };
    const parts = order.map(key => {
      const list = calls.get(key) ?? [];
      switch (key) {
        case "thought": return "thought";
        case "read": return "read " + files(list);
        case "edited": return "edited " + files(list);
        case "created": return "created " + files(list);
        case "ran": return "ran " + counted(list, "a command", "commands");
        case "searched": return "searched the code";
        case "web": return "searched the web";
        case "agent": return "ran " + counted(list, "an agent", "agents");
        default:
          if (key.startsWith("mcp:")) {
            return list.length === 1 ? `used ${list[0].title}` : `used ${key.slice(4)} ${list.length} times`;
          }
          return `used ${key.slice(6)}`;
      }
    });
    out.text = capitalized(parts.join(", "));
    return out;
  },
};
