// Engine.swift, the parts that are only words: EngineMode, Suite's names, ToolText, UsageLimit, Attachment.
import { call } from "../bridge.js";
import { baseName, extension } from "../lib.js";
import { clock, uuid } from "./clock.js";
import { dict, dicts, num, str, numberString } from "./json.js";

/** @typedef {import("../types.js").Box} Box */
/** @typedef {import("../types.js").TaskStep} TaskStep */
/** @typedef {import("../types.js").UsageLimit} UsageLimitRow */
/** @typedef {import("../types.js").Attachment} AttachmentShape */

/**
 * The two built-in ways to talk to Claude. Both run on the box's own Claude Code
 * engine, so the box's MCP servers, settings and sign-in apply to each.
 */
export const EngineMode = Object.freeze({ chat: "chat", code: "code", allCases: Object.freeze(["chat", "code"]) });

/** Suite (Models.swift): what the engine model says about each suite. */
export const Suite = Object.freeze({
  claude: "claude",
  codex: "codex",
  /** The assistant you talk to. */
  name: kind => kind === "codex" ? "Codex" : "Claude",
  /** The engine behind the built-in Chat and Code tabs. */
  engineName: kind => kind === "codex" ? "Codex" : "Claude Code",
});

// MARK: Strings, counted the way Swift counts them

// A Swift String is counted in Characters (what a person sees as one), a JavaScript string in UTF-16 units.
// Plain printable ASCII is the same either way and skips the slow path. "\r\n" is ONE Character in Swift,
// which is why a carriage return is left out of the quick test.
const plain = /^[\x20-\x7e\n\t]*$/;
const segmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function characters(text) {
  if (segmenter) return Array.from(segmenter.segment(text), part => part.segment);
  return Array.from(text);
}

/** `text.count` */
export function count(text) { return plain.test(text) ? text.length : characters(text).length; }

/** `String(text.prefix(limit))` */
export function prefix(text, limit) {
  if (text.length <= limit) return text;        // every Character is at least one unit long
  if (plain.test(text)) return text.slice(0, limit);
  return characters(text).slice(0, limit).join("");
}

/** `String(text.suffix(limit))` */
export function suffix(text, limit) {
  if (text.length <= limit) return text;
  if (plain.test(text)) return text.slice(text.length - limit);
  const all = characters(text);
  return all.slice(Math.max(0, all.length - limit)).join("");
}

/** `text.dropFirst(amount)` */
export function dropFirst(text, amount = 1) {
  if (plain.test(text)) return text.slice(amount);
  return characters(text).slice(amount).join("");
}

/** `text.prefix(1).uppercased() + text.dropFirst()` */
export function capitalized(text) { return prefix(text, 1).toUpperCase() + dropFirst(text); }

// CharacterSet.whitespacesAndNewlines and .whitespaces. JavaScript's trim() is close but not the same set:
// it also strips U+FEFF and leaves U+0085.
const edges = "\\t\\n\\u000B\\f\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000";
const spaces = "\\t \\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000";
const trimEdges = new RegExp(`^[${edges}]+|[${edges}]+$`, "g");
const trimBlank = new RegExp(`^[${spaces}]+|[${spaces}]+$`, "g");

/** `trimmingCharacters(in: .whitespacesAndNewlines)` */
export function trim(text) { return String(text).replace(trimEdges, ""); }
/** `trimmingCharacters(in: .whitespaces)` */
export function trimSpaces(text) { return String(text).replace(trimBlank, ""); }

const newline = /\r\n|[\n\r\u000B\u000C\u0085\u2028\u2029]/;
/** `text.split(whereSeparator: \.isNewline)`: the lines of a text, empty ones left out. */
export function lines(text) { return String(text).split(newline).filter(line => line !== ""); }

// MARK: Dates

/**
 * ISO8601DateFormatter, as `UsageLimit.parse` uses it: first without a fraction of a second, then with one.
 * Returns milliseconds since 1970, or null. Like Foundation it takes "Z", "+01:00", "+0100" and "-05" for the
 * zone, lets space surround the text and lets a day past the month's end roll over, and takes nothing else.
 */
export function isoDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(trim(text));
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  if (+month < 1 || +month > 12 || +day < 1 || +day > 31 || +hour > 24 || +minute > 59 || +second > 59) return null;
  let offset = 0;
  if (zone !== "Z") {
    const digits = zone.slice(1).replace(":", "");
    offset = (+digits.slice(0, 2) * 60 + +(digits.slice(2, 4) || 0)) * (zone[0] === "-" ? -1 : 1);
  }
  const whole = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second) - offset * 60_000;
  return whole + (fraction ? Math.floor(Number("0." + fraction) * 1000) : 0);
}

// MARK: Wording for tools

const collator = typeof Intl !== "undefined" && typeof Intl.Collator === "function"
  ? new Intl.Collator("en", { numeric: true }) : null;

/** A number as JSONSerialization writes it: whole numbers plainly, the rest as C's "%.17g". */
function jsonNumber(value) {
  if (Object.is(value, -0)) return "-0";
  if (Number.isInteger(value) && Math.abs(value) < 2 ** 63) {
    if (Math.abs(value) <= Number.MAX_SAFE_INTEGER || typeof BigInt !== "function") return String(value);
    return BigInt(value).toString();
  }
  if (!Number.isFinite(value)) return String(value);
  const [mantissa, power] = value.toExponential(16).split("e");
  const exponent = Number(power);
  if (exponent < -4 || exponent >= 17) {
    const digits = mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa;
    return digits + "e" + (exponent < 0 ? "-" : "+") + String(Math.abs(exponent)).padStart(2, "0");
  }
  const fixed = value.toFixed(Math.max(0, 16 - exponent));
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}

/**
 * JSONSerialization's output with `.sortedKeys`, and `.prettyPrinted` unless compact, slashes left unescaped.
 * Its layout is its own (two spaces, `"key" : value`, an empty line inside empty brackets) and so is its key
 * order (numbers in keys by value, case folded, punctuation first), so both are reproduced here rather than
 * left to JSON.stringify: this text is what a tool card shows.
 */
function serialized(value, compact, depth) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return jsonNumber(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  const inner = "  ".repeat(depth + 1), outer = "  ".repeat(depth);
  if (Array.isArray(value)) {
    if (compact) return "[" + value.map(item => serialized(item, true, 0)).join(",") + "]";
    if (value.length === 0) return "[\n\n" + outer + "]";
    return "[\n" + value.map(item => inner + serialized(item, false, depth + 1)).join(",\n") + "\n" + outer + "]";
  }
  const keys = Object.keys(value).filter(key => value[key] !== undefined);
  if (collator) keys.sort(collator.compare); else keys.sort();
  if (compact) return "{" + keys.map(key => JSON.stringify(key) + ":" + serialized(value[key], true, 0)).join(",") + "}";
  if (keys.length === 0) return "{\n\n" + outer + "}";
  return "{\n" + keys.map(key => inner + JSON.stringify(key) + " : " + serialized(value[key], false, depth + 1)).join(",\n")
    + "\n" + outer + "}";
}

export const ToolText = {
  /** @returns {{text:string, isMCP:boolean}} */
  title(name) {
    if (!name.startsWith("mcp__")) return { text: name, isMCP: false };
    const parts = name.slice(5).split("__");
    const server = (parts[0] ?? "").replaceAll("_", " ");
    const tool = parts.slice(1).join(" ");
    return { text: tool === "" ? server : `${server} · ${tool}`, isMCP: true };
  },

  summary(name, input) {
    for (const key of ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt", "skill"]) {
      const value = str(input[key]);
      if (value !== null && value !== "") return ToolText.oneLine(value);
    }
    if (Object.keys(input).length === 0) return "";
    return ToolText.oneLine(ToolText.pretty(input, true));
  },

  taskTools: new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]),

  /**
   * Applies one of Claude's task-list tool calls to the checklist.
   * @param {TaskStep[]} current
   * @returns {TaskStep[]}
   */
  steps(current, tool, input) {
    let steps = current.map(step => ({ ...step }));
    switch (tool) {
      case "TodoWrite": {
        const list = dicts(input.todos);
        if (list === null) return steps;
        steps = list.map((entry, index) => {
          const text = str(entry.content) ?? "";
          return { id: String(index + 1), text, doing: str(entry.activeForm) ?? text, status: str(entry.status) ?? "pending" };
        });
        break;
      }
      case "TaskCreate": {
        const text = str(input.subject) ?? str(input.description) ?? "";
        if (text === "") return steps;
        // Int(String): digits with an optional sign, nothing else.
        const numbers = steps.filter(step => /^[+-]?\d+$/.test(step.id)).map(step => parseInt(step.id, 10));
        const next = (numbers.length ? Math.max(...numbers) : 0) + 1;
        steps.push({ id: String(next), text, doing: str(input.activeForm) ?? text, status: "pending" });
        break;
      }
      case "TaskUpdate": {
        const id = str(input.taskId) ?? numberString(input.taskId) ?? "";
        const at = steps.findIndex(step => step.id === id);
        if (at < 0) return steps;
        const status = str(input.status);
        if (status !== null) {
          if (status === "deleted") { steps.splice(at, 1); return steps; }
          steps[at].status = status;
        }
        const text = str(input.subject);
        if (text !== null && text !== "") steps[at].text = text;
        const doing = str(input.activeForm);
        if (doing !== null && doing !== "") steps[at].doing = doing;
        break;
      }
      default:
        break;
    }
    return steps;
  },

  /**
   * For a file edit: the file, what is taken out and what goes in.
   * @returns {{path:string|null, removed:string|null, added:string|null}}
   */
  edit(name, input) {
    const path = str(input.file_path) ?? str(input.notebook_path);
    switch (name) {
      case "Edit":
        return { path, removed: str(input.old_string), added: str(input.new_string) };
      case "MultiEdit": {
        const edits = dicts(input.edits) ?? [];
        return {
          path,
          removed: edits.map(edit => str(edit.old_string)).filter(text => text !== null).join("\n⋯\n"),
          added: edits.map(edit => str(edit.new_string)).filter(text => text !== null).join("\n⋯\n"),
        };
      }
      case "Write":
        return { path, removed: null, added: str(input.content) };
      case "NotebookEdit":
        return { path, removed: null, added: str(input.new_source) };
      default:
        return { path, removed: null, added: null };
    }
  },

  /** A model id as people say it: "claude-opus-5-5-20261001" becomes "Opus 5.5". */
  modelName(id) {
    const words = [], numbers = [];
    for (const part of id.replaceAll("claude-", "").split("-")) {
      if (part === "") continue;
      if (/^\p{N}+$/u.test(part)) {
        if (count(part) < 6) numbers.push(part);   // a longer run is a release date
      } else {
        words.push(capitalized(part));
      }
    }
    return [...words, ...(numbers.length ? [numbers.join(".")] : [])].join(" ");
  },

  oneLine(text, limit = 160) {
    const flat = lines(text).join(" ");
    if (flat.length <= limit) return flat;
    return count(flat) > limit ? prefix(flat, limit) + "…" : flat;
  },

  pretty(object, compact = false) {
    // JSONSerialization only takes an array or an object at the top; anything else is written as Swift prints it.
    if (object === null || typeof object !== "object") return String(object);
    return serialized(object, compact, 0);
  },

  /** A tool result's content, which arrives as text or as a list of blocks. */
  resultText(content) {
    if (typeof content === "string") return content;
    const blocks = dicts(content);
    if (blocks !== null) {
      return blocks.map(block => {
        const text = str(block.text);
        if (text !== null) return text;
        const type = str(block.type);
        if (type !== null) return `[${type}]`;
        return "";
      }).join("\n");
    }
    return "";
  },
};

// MARK: Plan limits

/** One of the account's plan limits, as the engine reports it: `{label, percent, resets}` (types.js). */
export const UsageLimit = {
  /**
   * "Resets at 3:20 PM" for today, "Resets Fri 3:20 PM" for another day, "" when the engine gave no time.
   * @param {UsageLimitRow} limit
   */
  resetText(limit) {
    if (limit.resets === null || limit.resets === undefined) return "";
    const when = new Date(limit.resets), today = new Date(clock.now());
    const sameDay = when.getFullYear() === today.getFullYear() && when.getMonth() === today.getMonth()
      && when.getDate() === today.getDate();
    // DateFormatter's "h:mm a" and "EEE", in the user's own language.
    let period = when.getHours() < 12 ? "AM" : "PM", weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][when.getDay()];
    try {
      const parts = new Intl.DateTimeFormat(undefined, { hour: "numeric", hour12: true }).formatToParts(when);
      period = parts.find(part => part.type === "dayPeriod")?.value ?? period;
      weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(when);
    } catch { /* no Intl: English */ }
    const time = `${when.getHours() % 12 || 12}:${String(when.getMinutes()).padStart(2, "0")} ${period}`;
    return sameDay ? `Resets at ${time}` : `Resets ${weekday} ${time}`;
  },

  /**
   * Reads the engine's `rate_limits` answer into rows, most pressing window first.
   * @returns {UsageLimitRow[]}
   */
  parse(limits) {
    const row = (label, value) => {
      const entry = dict(value);
      if (entry === null) return null;
      // utilization_precise when it is there at all (even as null), and utilization if that isn't a number.
      const first = entry.utilization_precise !== undefined ? entry.utilization_precise : entry.utilization;
      const used = num(first) ?? num(entry.utilization);
      if (used === null) return null;
      const stamp = str(entry.resets_at);
      return { label, percent: Math.min(100, Math.max(0, used)), resets: stamp === null ? null : isoDate(stamp) };
    };
    let out = [row("5-hour limit", limits.five_hour), row("Weekly · all models", limits.seven_day)];
    const scoped = dicts(limits.model_scoped);
    if (scoped !== null) {
      out = out.concat(scoped.map(entry => row(`Weekly · ${str(entry.display_name) ?? "model"}`, entry)));
    } else {
      out = out.concat([row("Weekly · Opus", limits.seven_day_opus), row("Weekly · Sonnet", limits.seven_day_sonnet)]);
    }
    return out.filter(entry => entry !== null);
  },
};
export const resetText = UsageLimit.resetText;

// MARK: Attachments

/**
 * An image or file waiting in the message box: `{id, name, path, imageData, mediaType, thumbnail}` (types.js).
 * Reading and scaling a picture is the core's work (the Mac app does it with AppKit), see windows/bridge/engine.md.
 */
export const Attachment = {
  imageTypes: new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "tif", "bmp"]),

  /** @param {AttachmentShape} attachment */
  isImage(attachment) { return attachment.imageData !== null && attachment.imageData !== undefined; },

  /**
   * A file from disk: pictures are sent as pictures, anything else as a file Claude can open.
   * @returns {Promise<AttachmentShape>}
   */
  async file(path) {
    if (Attachment.imageTypes.has(extension(path))) {
      const made = await Attachment.picture({ path }, baseName(path));
      if (made) return made;
    }
    return { id: uuid(), name: baseName(path), path, imageData: null, mediaType: null, thumbnail: null };
  },

  /**
   * A picture, scaled down if it is larger than Claude can use. `image` is `{path}` for a picture file or
   * `{data}` for the bytes of one (base64, as pasted). Null when it can't be read as a picture.
   * @returns {Promise<AttachmentShape|null>}
   */
  async picture(image, name) {
    let made = null;
    try {
      made = await call("attachment.picture", { path: image.path ?? null, data: image.data ?? null });
    } catch { made = null; }
    if (!made || typeof made.imageData !== "string" || made.imageData === "") return null;
    return { id: uuid(), name, path: null, imageData: made.imageData, mediaType: made.mediaType ?? "image/png",
             thumbnail: made.thumbnail ?? null };
  },
};
