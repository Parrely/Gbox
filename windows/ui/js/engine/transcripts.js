// Engine.swift: Transcripts, and ResultPictures (Previews.swift) which the engine model calls for every tool result.
//
// The files are the engine's own, inside the box, and only the core can open them. It hands over the bytes
// (as text) and the folder facts; what those lines mean is worked out here, exactly as the Mac app reads them.
import { call } from "../bridge.js";
import { baseName } from "../lib.js";
import { bool, dict, dicts, str } from "./json.js";
import { EngineRuntime } from "./runtime.js";
import { ToolText, prefix, trim } from "./text.js";

/** @typedef {import("../types.js").Box} Box */
/** @typedef {import("../types.js").EngineItem} EngineItem */
/** @typedef {import("../types.js").SessionSummary} SessionSummary */

/** A row of a conversation that shows a tool call. `running` is how the Swift ToolCall starts out: true. */
export function toolCall({ name, title, summary, input, result = null, isError = false, running = true, isMCP = false }) {
  return { name, title, summary, input, result, isError, running, isMCP, path: null, removed: null, added: null, pictures: [] };
}

/** `data.split(separator: 0x0A).compactMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }` */
function objects(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const value = dict(JSON.parse(line));
      if (value !== null) out.push(value);
    } catch { /* not a whole line of JSON: skipped */ }
  }
  return out;
}

// MARK: Pictures inside a tool's result

/**
 * Pictures that came back in a tool's result (a screenshot, say) are kept as files in the box's temp space,
 * so the conversation can show them. The core writes them; which blocks are pictures, and what each file is
 * called, is decided here.
 */
export const ResultPictures = {
  /**
   * The picture blocks of a result as files to keep: `[{name, data}]`, data base64 or null.
   * @returns {{name:string, data:string|null}[]}
   */
  files(content, id) {
    const blocks = dicts(content);
    if (blocks === null) return [];
    const stem = Array.from(id).filter(character => /[\p{L}\p{N}_-]/u.test(character)).join("");
    const out = [];
    blocks.forEach((block, index) => {
      if (str(block.type) !== "image") return;
      const source = dict(block.source);
      const declared = source !== null && source.media_type !== undefined ? source.media_type
        : block.mimeType !== undefined ? block.mimeType : block.mime_type;
      const type = str(declared) ?? "image/png";
      const ext = type.includes("jpeg") || type.includes("jpg") ? "jpg" : type.includes("gif") ? "gif"
        : type.includes("webp") ? "webp" : "png";
      const encoded = source !== null && source.data !== undefined ? source.data : block.data;
      out.push({ name: `${stem === "" ? "result" : stem}-${index}.${ext}`, data: str(encoded) });
    });
    return out;
  },

  /**
   * Keeps a result's pictures and answers with the files' paths, in the order of the result.
   * A picture that is already there is not written again; `known` says most of them probably are (a reopened
   * conversation), so the core is first asked which are missing and only those are sent.
   * @param {Box} box
   * @returns {Promise<string[]>}
   */
  async save(box, content, id, { known = false } = {}) {
    const files = ResultPictures.files(content, id);
    if (files.length === 0) return [];
    return ResultPictures.paths(await ResultPictures.keep(box, files, { known }));
  },

  /** The files that are there now, out of the core's answer. One that could not be kept is left out. */
  paths(answers) {
    return answers.filter(answer => ResultPictures.there(answer) && answer.path !== null).map(answer => answer.path);
  },

  there(answer) { return answer.state === "kept" || answer.state === "saved"; },

  /**
   * Asks the core to keep pictures in the box's own temp space (`<temp>/pictures`). Never fails: a picture
   * that could not be kept says so in its state.
   * @param {Box} box
   * @param {{name:string, data:string|null}[]} files
   * @returns {Promise<{path:string|null, state:string}[]>} one per file: "kept" (already there), "saved",
   *   "missing" (no data was sent and it is not there), "undecodable", "empty" or "failed".
   */
  async keep(box, files, { known = false } = {}) {
    const ask = async list => {
      let answer = null;
      try { answer = await call("engine.savePictures", { box: box.id, files: list }); } catch { answer = null; }
      return list.map((file, index) => {
        const entry = dict(Array.isArray(answer) ? answer[index] : null) ?? {};
        return { path: str(entry.path), state: str(entry.state) ?? "failed" };
      });
    };
    if (!known) return ask(files);
    const answers = await ask(files.map(file => ({ name: file.name, data: null })));
    const missing = files.map((file, index) => index).filter(index => !ResultPictures.there(answers[index]) && files[index].data !== null);
    if (missing.length > 0) {
      const second = await ask(missing.map(index => files[index]));
      missing.forEach((index, at) => { answers[index] = second[at]; });
    }
    return answers;
  },
};

// MARK: Saved conversations (the engine's own transcript files, inside the box)

// The start of a conversation file never changes once its folder and first message are written, so what was
// read from it is kept while the file's date is the same. Recents are read after every turn; without this,
// every one of up to 80 files would cross from the core each time.
const heads = new Map();   // box id + file -> {date, cwd, title}

export const Transcripts = {
  /**
   * Past conversations, newest first. With a folder, only the ones in it;
   * without, every Code session in the box (so not its chats).
   * @param {Box} box
   * @param {string|null} folder
   * @returns {Promise<SessionSummary[]>}
   */
  async recent(box, folder, limit = 30) {
    let listing = null;
    try { listing = dict(await call("transcripts.files", { box: box.id })); } catch { listing = null; }
    if (listing === null) return [];
    const files = (dicts(listing.files) ?? [])
      .filter(entry => typeof entry.file === "string")
      .map(entry => ({ file: entry.file, date: typeof entry.date === "number" ? entry.date : -Infinity }))
      .sort((a, b) => b.date - a.date);
    // Imported sessions keep the title they had in the Claude app.
    const imported = new Map();
    for (const record of dicts(listing.imported) ?? []) {
      const session = str(record.session);
      if (session !== null && !imported.has(session)) imported.set(session, record);
    }

    const chatHome = await EngineRuntime.chatHome(box);
    const known = await EngineRuntime.folders(box, folder === null ? [chatHome] : [chatHome, folder]);
    const wanted = folder === null ? null : known.get(folder).resolved;
    const chats = known.get(chatHome).resolved;
    const fits = place => wanted !== null ? place.resolved === wanted : place.resolved !== chats && place.exists;

    const out = [];
    // The Mac app reads one file at a time and stops at the limit. So does this, a handful at a time.
    for (let from = 0; from < files.length && out.length < limit; from += 24) {
      const batch = files.slice(from, from + 24).map(entry => {
        const name = baseName(entry.file);
        const id = name.endsWith(".jsonl") ? name.slice(0, -6) : name;
        return { ...entry, id, record: imported.get(id) ?? null, head: null };
      });
      await Promise.all(batch.filter(entry => entry.record === null).map(async entry => {
        entry.head = await Transcripts.head(box, entry.file, entry.date);
      }));
      const places = batch.map(entry => entry.record !== null ? str(entry.record.folder) : entry.head.cwd)
        .filter(path => path !== null && !known.has(path));
      for (const [path, place] of await EngineRuntime.folders(box, places)) known.set(path, place);

      for (const entry of batch) {
        if (out.length >= limit) break;
        if (entry.record !== null) {
          const place = str(entry.record.folder);
          if (place !== null && fits(known.get(place))) {
            out.push({ id: entry.id, title: str(entry.record.title) ?? "", date: entry.date, file: entry.file,
                       folder: place, imported: true });
          }
          continue;
        }
        const { cwd, title } = entry.head;
        if (title === null) continue;
        if (cwd !== null) {
          if (!fits(known.get(cwd))) continue;
        } else if (wanted === null) {
          continue;
        }
        out.push({ id: entry.id, title, date: entry.date, file: entry.file, folder: cwd ?? folder, imported: false });
      }
    }
    return out;
  },

  /** The parsed lines of the first `maxBytes` of a conversation file. */
  async lines(box, file, maxBytes) {
    try {
      const text = await call("transcripts.lines", { box: box.id, file, maxBytes });
      return typeof text === "string" ? objects(text) : [];
    } catch {
      return [];
    }
  },

  /** The most recent lines of a conversation, and whether older ones were left out. */
  async lastLines(box, file, maxBytes) {
    let answer = null;
    try { answer = dict(await call("transcripts.lastLines", { box: box.id, file, maxBytes })); } catch { answer = null; }
    if (answer === null) return { lines: [], cut: false };
    const cut = answer.cut === true;
    let text = str(answer.text) ?? "";
    // Starting mid-file lands inside a line; drop that partial one.
    if (cut) {
      const end = text.indexOf("\n");
      text = end < 0 ? "" : text.slice(end + 1);
    }
    return { lines: objects(text), cut };
  },

  /** The folder a conversation works in and its first message, from the start of its file. */
  async head(box, file, date = null) {
    const key = box.id + "\n" + file;
    const kept = heads.get(key);
    if (kept && date !== null && kept.date === date) return { cwd: kept.cwd, title: kept.title };
    let cwd = null, title = null;
    for (const line of await Transcripts.lines(box, file, 200_000)) {
      if (cwd === null) cwd = str(line.cwd);
      if (title === null) {
        const text = Transcripts.userText(line);
        if (text !== null) title = ToolText.oneLine(text, 70);
      }
      if (cwd !== null && title !== null) break;
    }
    // Only a start that has both is settled; one still being written is read again next time.
    if (date !== null && cwd !== null && title !== null) {
      if (heads.size > 4000) heads.clear();
      heads.set(key, { date, cwd, title });
    }
    return { cwd, title };
  },

  /** What the person typed in one line of a conversation file, or null if the line is anything else. */
  userText(line) {
    if (str(line.type) !== "user" || bool(line.isSidechain) === true || bool(line.isMeta) === true) return null;
    const message = dict(line.message);
    if (message === null) return null;
    let text = null;
    if (typeof message.content === "string") {
      text = message.content;
    } else {
      const blocks = dicts(message.content);
      if (blocks !== null) {
        const parts = blocks.filter(block => str(block.type) === "text").map(block => str(block.text)).filter(part => part !== null);
        text = parts.length === 0 ? null : parts.join("\n");
      }
    }
    if (text === null) return null;
    const clean = trim(text);
    if (clean === "" || clean.startsWith("<")) return null;
    return clean;
  },

  /**
   * Rebuilds what a saved conversation looked like.
   * @param {Box} box
   * @param {string} file
   * @param {number} maxBytes
   * @param {boolean} pictures  keep pictures found in tool results in the box's temp space, and show them
   * @returns {Promise<EngineItem[]>}
   */
  async items(box, file, maxBytes = 24_000_000, pictures = false) {
    const items = [];
    let count = 0;
    const recent = await Transcripts.lastLines(box, file, maxBytes);
    if (recent.cut) {
      items.push({ id: "h-earlier", kind: "notice",
                   text: "This is a long conversation. Only its most recent part is shown here.", isError: false });
    }
    const lastIndex = id => {
      for (let at = items.length - 1; at >= 0; at -= 1) if (items[at].id === id) return at;
      return -1;
    };
    for (const line of recent.lines) {
      if (bool(line.isSidechain) === true) continue;
      count += 1;
      const message = dict(line.message) ?? {};
      switch (str(line.type)) {
        case "user": {
          const text = Transcripts.userText(line);
          if (text !== null) items.push({ id: `h${count}`, kind: "user", text });
          for (const block of dicts(message.content) ?? []) {
            if (str(block.type) !== "tool_result") continue;
            const id = str(block.tool_use_id);
            if (id === null) continue;
            const at = lastIndex(id);
            if (at < 0 || items[at].kind !== "tool") continue;
            const call = { ...items[at].tool };
            call.result = prefix(ToolText.resultText(block.content), 6000);
            call.pictures = pictures ? await ResultPictures.save(box, block.content, id, { known: true }) : [];
            call.isError = bool(block.is_error) ?? false;
            items[at] = { ...items[at], tool: call };
          }
          break;
        }
        case "assistant":
          (dicts(message.content) ?? []).forEach((block, index) => {
            switch (str(block.type)) {
              case "text": {
                const text = str(block.text);
                if (text !== null && text !== "") items.push({ id: `h${count}-${index}`, kind: "assistant", text });
                break;
              }
              case "tool_use": {
                const id = str(block.id), name = str(block.name);
                if (id === null || name === null || ToolText.taskTools.has(name)) return;
                const input = dict(block.input) ?? {};
                const title = ToolText.title(name);
                const call = toolCall({ name, title: title.text, summary: ToolText.summary(name, input),
                                        input: ToolText.pretty(input), running: false, isMCP: title.isMCP });
                Object.assign(call, ToolText.edit(name, input));
                items.push({ id, kind: "tool", tool: call });
                break;
              }
              default:
                break;
            }
          });
          break;
        default:
          break;
      }
    }
    return items;
  },
};
