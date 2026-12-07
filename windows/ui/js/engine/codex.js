// CodexEngine.swift.
//
// Codex boxes. A Codex box runs Chat and Code on Codex's own app server, the same engine the
// ChatGPT desktop app drives, started with CODEX_HOME pointing inside the box. Everything here
// feeds the same EngineSession the Claude boxes use, so both suites share one interface.
import { call } from "../bridge.js";
import { words } from "../platform.js";
import { clock, quiet, uuid } from "./clock.js";
import { absent, bool, described, dict, dicts, intValue, num, same, str, strings } from "./json.js";
import { EngineProcess, EngineRuntime, EngineState } from "./runtime.js";
import { Attachment, ToolText, capitalized, lines, prefix, suffix, trim, trimSpaces } from "./text.js";
import { ResultPictures, toolCall } from "./transcripts.js";

/** @typedef {import("../types.js").Box} Box */
/** @typedef {import("../types.js").EngineItem} EngineItem */
/** @typedef {import("../types.js").SessionSummary} SessionSummary */
/** @typedef {import("../types.js").AuthState} AuthState */

// MARK: Where Codex lives and how it is started

const storeKeys = ["cli_auth_credentials_store", "mcp_oauth_credentials_store"];

export const CodexRuntime = {
  /**
   * Keeps a box's sign-in, and its MCP servers' sign-ins, in files inside the box's own Codex home
   * instead of the computer's shared credential store, which every profile on it would share.
   */
  storeFlags: ["-c", "cli_auth_credentials_store=\"file\"", "-c", "mcp_oauth_credentials_store=\"file\""],

  hello: { clientInfo: { name: "gbox", title: "GBox", version: "1.0" }, capabilities: null },

  /** The Codex engine for a Codex box, or null when none is installed. */
  binary(box) { return EngineRuntime.binary(box); },

  /**
   * Starts this box's engine, asks it one thing and stops it again. The core does it (it owns the process):
   * initialize, initialized, then the one request, answered with its `result` or null.
   * @param {Box} box
   * @returns {Promise<Object|null>}
   */
  async ask(box, method, params = null, timeout = 20) {
    try {
      return dict(await call("codex.ask", { box: box.id, method, params, timeout }));
    } catch {
      return null;
    }
  },

  /**
   * Whether this box's Codex is signed in, and as whom.
   * @param {Box} box
   * @returns {Promise<AuthState>}
   */
  async status(box) {
    const answer = await CodexRuntime.ask(box, "account/read", { refreshToken: false });
    if (answer === null) {
      // The engine didn't answer in time. Go by whether the box holds a sign-in at all.
      let held = false;
      try { held = await call("codex.holdsSignIn", { box: box.id }) === true; } catch { held = false; }
      return held ? { kind: "signedIn", name: (await EngineState.load(box)).account } : { kind: "signedOut" };
    }
    const account = dict(answer.account);
    if (account === null) return { kind: "signedOut" };
    switch (str(account.type)) {
      case "chatgpt": return { kind: "signedIn", name: str(account.email) ?? str(account.workspaceName) };
      case "apiKey": return { kind: "signedIn", name: "API key" };
      default: return { kind: "signedIn", name: null };
    }
  },

  /** The settings that come before the first table of a Codex settings file. */
  topLevel(text) {
    const all = text.split("\n");
    const first = all.findIndex(line => trimSpaces(line).startsWith("["));
    return { lines: all, end: first < 0 ? all.length : first };
  },

  /** True when this text of a box's Codex settings keeps sign-ins in the box's files. */
  storesPinnedIn(text) {
    if (text === null || text === undefined) return false;
    const top = CodexRuntime.topLevel(text);
    const head = top.lines.slice(0, top.end);
    return storeKeys.every(key => head.some(line => line.replaceAll(" ", "") === `${key}="file"`));
  },

  /**
   * A box's Codex settings with that choice written in, every other line left as it was.
   * The core's `pinStores` must make the same change; this is the reference for it, and what the stand-in runs.
   */
  pinnedText(text) {
    const top = CodexRuntime.topLevel(text ?? "");
    for (const key of storeKeys) {
      const wanted = `${key} = "file"`;
      const at = top.lines.slice(0, top.end).findIndex(line => trimSpaces(line).startsWith(key));
      if (at >= 0) {
        top.lines[at] = wanted;
      } else {
        top.lines.unshift(wanted);
        top.end += 1;
      }
    }
    return top.lines.join("\n");
  },

  /** The names of the MCP servers a Codex settings text saves, and the text that defines each. */
  savedMCPIn(text) {
    const out = {};
    if (text === null || text === undefined) return out;
    let current = null;
    for (const line of text.split("\n")) {
      const trimmed = trimSpaces(line);
      if (trimmed.startsWith("[")) {
        current = null;
        const header = trimmed.replace(/^[\[\] ]+|[\[\] ]+$/g, "");
        if (!header.startsWith("mcp_servers.")) continue;
        let rest = header.slice("mcp_servers.".length);
        // "name", or name.env and the like for one server's sub-tables.
        const close = rest.startsWith("\"") ? rest.indexOf("\"", 1) : -1;
        if (close > 0) {
          rest = rest.slice(1, close);
        } else if (rest.includes(".")) {
          rest = rest.slice(0, rest.indexOf("."));
        }
        if (rest === "") continue;
        current = rest;
        if (!(rest in out)) out[rest] = "";
      } else if (current !== null) {
        out[current] += line + "\n";
      }
    }
    return out;
  },

  /** The box's own Codex settings file as text, or null when there is none. */
  async readConfig(box) {
    try { return str(await call("codex.readConfig", { box: box.id })); } catch { return null; }
  },

  /** True when the box's own Codex settings keep sign-ins in the box's files. */
  async storesPinned(box) { return CodexRuntime.storesPinnedIn(await CodexRuntime.readConfig(box)); },

  /**
   * Writes that choice into the box's Codex settings, so every Codex that runs in the box
   * (the engine, the terminal command, the desktop app) follows it, not just the ones GBox starts.
   */
  async pinStores(box) {
    try { await call("codex.pinStores", { box: box.id }); } catch { /* prepareFolders does it again */ }
  },

  /**
   * The names of the MCP servers saved in this box's Codex settings, and the text that defines each.
   * @returns {Promise<Object<string,string>>}
   */
  async savedMCP(box) { return CodexRuntime.savedMCPIn(await CodexRuntime.readConfig(box)); },
};

// MARK: How much Codex may do without asking

/** Codex's own three levels, each a pairing of when it asks and what its sandbox lets it touch. */
export const CodexModes = {
  readOnly: "codex-read",
  standard: "codex-auto",
  full: "codex-full",
  all: [{ value: "codex-read", name: "Read only" }, { value: "codex-auto", name: "Auto" }, { value: "codex-full", name: "Full access" }],

  approval(mode) { return mode === CodexModes.full ? "never" : "on-request"; },

  sandbox(mode) {
    switch (mode) {
      case CodexModes.readOnly: return "read-only";
      case CodexModes.full: return "danger-full-access";
      default: return "workspace-write";
    }
  },

  policy(mode) {
    switch (mode) {
      case CodexModes.readOnly: return { type: "readOnly", networkAccess: false };
      case CodexModes.full: return { type: "dangerFullAccess" };
      default: return { type: "workspaceWrite", writableRoots: [], networkAccess: false,
                        excludeTmpdirEnvVar: false, excludeSlashTmp: false };
    }
  },
};

/** What a Codex conversation keeps track of while its engine runs. */
export class CodexState {
  ready = false;
  /** @type {string|null} */ threadID = null;
  /** @type {string|null} */ turnID = null;
  requests = 0;
  /** Requests the engine hasn't answered yet, by id: what each was for. @type {Map<number,string>} */
  waiting = new Map();
  /** Messages sent before the conversation was ready. @type {Object[][]} */
  queued = [];
  /** @type {Map<number,(paths: string[]) => void>} */
  fileWaiters = new Map();
  /** Open prompts: the engine's own request id and kind for each, to answer it with. @type {Map<string,{id:*, method:string, params:Object}>} */
  asks = new Map();
  wantsRecents = false;
  toldSignedOut = false;
}

// MARK: Codex's items as rows of a conversation

/**
 * Collects the pictures a set of rows still needs kept. The Mac app writes them to disk on the spot; here
 * that is a call to the core, so a row is made at once and its pictures are filled in when the core answers.
 */
export class PictureJobs {
  /** @type {{row:string, files:{name:string, data:string|null}[], known:boolean, apply:(item: EngineItem, answers: {path:string|null, state:string}[]) => EngineItem|null}[]} */
  jobs = [];
  constructor({ known = false } = {}) { this.known = known; }
  add(row, files, apply) { this.jobs.push({ row, files, known: this.known, apply }); }
}

export const CodexItems = {
  text(input) {
    return input.filter(part => str(part.type) === "text").map(part => str(part.text)).filter(text => text !== null).join("\n");
  },

  /**
   * One unified diff as the lines it takes out and the lines it puts in.
   * @returns {{removed:string|null, added:string|null}}
   */
  sides(diff, kind) {
    const all = diff.split("\n");
    const unified = all.some(line => line.startsWith("@@"));
    if (!unified) {
      if (kind === "add") return { removed: null, added: diff };
      if (kind === "delete") return { removed: diff, added: null };
    }
    const removed = [], added = [];
    for (const line of all) {
      if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) continue;
      if (line.startsWith("+")) added.push(line.slice(1));
      if (line.startsWith("-")) removed.push(line.slice(1));
    }
    return { removed: removed.length === 0 ? null : removed.join("\n"), added: added.length === 0 ? null : added.join("\n") };
  },

  /**
   * One item of a Codex turn as the rows it shows. `finished` marks its tools as no longer running.
   * `pictures` collects what has to be kept in the box's temp space; without it nothing is kept, as when the
   * Mac app is given no folder.
   * @param {Object} item
   * @param {boolean} finished
   * @param {PictureJobs|null} pictures
   * @returns {EngineItem[]}
   */
  rows(item, finished, pictures = null) {
    const id = str(item.id), type = str(item.type);
    if (id === null || type === null) return [];
    const status = str(item.status) ?? "";
    const running = !finished && (status === "" || status === "inProgress");
    const failed = status === "failed" || status === "declined";
    switch (type) {
      case "agentMessage": case "plan": case "exitedReviewMode": {
        const text = str(item.text) ?? str(item.review) ?? "";
        return text === "" && finished ? [] : [{ id, kind: "assistant", text }];
      }
      case "reasoning": {
        let parts = (strings(item.summary) ?? []).filter(part => part !== "");
        if (parts.length === 0) parts = (strings(item.content) ?? []).filter(part => part !== "");
        return parts.length === 0 && finished ? [] : [{ id, kind: "thinking", text: parts.join("\n\n") }];
      }
      case "commandExecution": {
        const command = str(item.command) ?? "";
        const code = intValue(item.exitCode);
        const tool = toolCall({ name: "Bash", title: "Shell", summary: ToolText.oneLine(command), input: command, running });
        const output = str(item.aggregatedOutput);
        if (output !== null && output !== "") tool.result = prefix(output, 6000);
        if (status === "declined") tool.result = "Not allowed to run.";
        tool.isError = failed || (code !== null && code !== 0);
        return [{ id, kind: "tool", tool }];
      }
      case "fileChange": {
        const changes = dicts(item.changes) ?? [];
        return changes.map((change, index) => {
          const path = str(change.path) ?? "";
          const kind = str(dict(change.kind)?.type) ?? "update";
          const name = kind === "add" ? "Write" : (kind === "delete" ? "Delete" : "Edit");
          const diff = str(change.diff) ?? "";
          const tool = toolCall({ name, title: name === "Write" ? "Create" : name, summary: path, input: diff,
                                  isError: failed, running });
          tool.path = path;
          Object.assign(tool, CodexItems.sides(diff, kind));
          if (status === "declined") tool.result = "Not allowed.";
          return { id: `${id}#${index}`, kind: "tool", tool };
        });
      }
      case "mcpToolCall": {
        const name = `mcp__${str(item.server) ?? "server"}__${str(item.tool) ?? "tool"}`;
        const title = ToolText.title(name);
        const args = dict(item.arguments) ?? {};
        const tool = toolCall({ name, title: title.text, summary: ToolText.summary(name, args),
                                input: Object.keys(args).length === 0 ? "" : ToolText.pretty(args), running, isMCP: true });
        const problem = str(dict(item.error)?.message);
        const result = dict(item.result);
        if (problem !== null) {
          tool.result = problem;
          tool.isError = true;
        } else if (result !== null) {
          tool.result = prefix(ToolText.resultText(result.content), 6000);
          const files = pictures ? ResultPictures.files(result.content, id) : [];
          if (files.length > 0) {
            pictures.add(id, files, (row, answers) =>
              row.kind === "tool" ? { ...row, tool: { ...row.tool, pictures: ResultPictures.paths(answers) } } : null);
          }
        }
        if (failed) tool.isError = true;
        return [{ id, kind: "tool", tool }];
      }
      case "dynamicToolCall": {
        const name = str(item.tool) ?? "tool";
        const args = dict(item.arguments) ?? {};
        const tool = toolCall({ name, title: name, summary: ToolText.summary(name, args),
                                input: Object.keys(args).length === 0 ? "" : ToolText.pretty(args), running });
        tool.isError = failed || bool(item.success) === false;
        return [{ id, kind: "tool", tool }];
      }
      case "webSearch": {
        const action = dict(item.action) ?? {};
        const query = str(item.query) ?? str(action.query) ?? str(action.url) ?? "";
        return [{ id, kind: "tool", tool: toolCall({ name: "WebSearch", title: "Web search", summary: ToolText.oneLine(query),
                                                     input: query, running }) }];
      }
      case "imageGeneration": {
        const picture = { path: null, caption: trim(str(item.revisedPrompt) ?? ""), running: false, problem: null };
        picture.running = !finished && status !== "completed" && status !== "failed";
        const saved = str(item.savedPath), encoded = str(item.result);
        let pending = false;
        if (saved !== null && saved !== "") {
          picture.path = saved;
        } else if (encoded !== null && encoded !== "" && pictures) {
          // Sent inside the message and saved nowhere: keep it in the box's own temp space.
          const name = Array.from(id).filter(character => /[\p{L}\p{N}_-]/u.test(character)).join("");
          const settled = picture.running;
          pending = true;
          pictures.add(id, [{ name: (name === "" ? uuid() : name) + ".png", data: encoded }], (row, answers) => {
            if (row.kind !== "picture") return null;
            const kept = { ...row.picture, running: settled };
            const answer = answers[0];
            // The file's place is shown whether or not the write worked, as on the Mac;
            // only a result that is not a picture at all has none.
            if (answer.path !== null && answer.state !== "undecodable") kept.path = answer.path;
            else if (kept.problem === null && finished) kept.problem = CodexItems.unsaved();
            return { ...row, picture: kept };
          });
        }
        const failure = dict(item.failure);
        if (failure !== null) {
          picture.problem = str(failure.type) === "usageLimitExceeded"
            ? "This account has reached its image limit for now." : "The image couldn't be made.";
        } else if (failed) {
          picture.problem = "The image couldn't be made.";
        } else if (finished && picture.path === null && !pending) {
          picture.problem = CodexItems.unsaved();
        }
        // Until the core has kept the file there is nothing to show yet: the row reads as still being made.
        if (pending) picture.running = true;
        return [{ id, kind: "picture", picture }];
      }
      case "imageView": {
        const tool = toolCall({ name: "Read", title: "View image", summary: str(item.path) ?? "", input: "", running });
        tool.path = str(item.path);
        return [{ id, kind: "tool", tool }];
      }
      case "collabAgentToolCall": {
        const prompt = str(item.prompt) ?? "";
        return [{ id, kind: "tool", tool: toolCall({ name: "Agent", title: "Agent", summary: ToolText.oneLine(prompt),
                                                     input: prompt, running }) }];
      }
      case "contextCompaction":
        return finished ? [{ id, kind: "notice", text: "Earlier messages were summarised to make room.", isError: false }] : [];
      default:
        return [];
    }
  },

  unsaved() { return `The image was made, but Codex didn't save a copy on ${words.thisComputer}.`; },

  /**
   * A reopened conversation, rebuilt from what the engine hands back.
   * @param {Object} thread
   * @param {PictureJobs|null} pictures
   * @returns {EngineItem[]}
   */
  history(thread, pictures = null) {
    let out = [];
    for (const turn of dicts(thread.turns) ?? []) {
      for (const item of dicts(turn.items) ?? []) {
        if (str(item.type) === "userMessage") {
          const text = trim(CodexItems.text(dicts(item.content) ?? []));
          if (text !== "") out.push({ id: str(item.id) ?? uuid(), kind: "user", text });
        } else {
          out = out.concat(CodexItems.rows(item, true, pictures));
        }
      }
      const problem = str(dict(turn.error)?.message);
      if (str(turn.status) === "failed" && problem !== null && problem !== "") {
        out.push({ id: `e-${str(turn.id) ?? uuid()}`, kind: "notice", text: problem, isError: true });
      }
    }
    return out;
  },

  /**
   * The engine's list of past conversations, as the Recents list shows them.
   * `chats` is the box's chat folder with links followed, and `folders` says the same and whether it is
   * there for each conversation's folder (EngineRuntime.folders): the two things only the core can look up.
   * @param {Object|null} answer
   * @param {{chats:string, folders:Map<string,{resolved:string, exists:boolean}>}} known
   * @param {"chat"|"code"} mode
   * @returns {SessionSummary[]}
   */
  summaries(answer, known, mode) {
    const out = [];
    for (const thread of dicts(answer?.data) ?? []) {
      const id = str(thread.id);
      if (id === null || bool(thread.ephemeral) === true || !absent(thread.parentThreadId)) continue;
      const folder = str(thread.cwd) ?? "";
      const place = known.folders.get(folder) ?? { resolved: folder, exists: false };
      const inChats = place.resolved === known.chats;
      // Chat lists the box's chats; Code lists its sessions, whichever folder each works in.
      if (!(mode === "chat" ? inChats : (!inChats && place.exists))) continue;
      const named = trim(str(thread.name) ?? "");
      const preview = trim(str(thread.preview) ?? "");
      const title = named === "" ? preview : named;
      if (title === "") continue;
      const stamp = num(thread.updatedAt !== undefined ? thread.updatedAt : thread.createdAt) ?? 0;
      out.push({ id, title: ToolText.oneLine(title, 70), date: stamp * 1000, file: str(thread.path) ?? folder,
                 folder, imported: false });
    }
    return out.sort((a, b) => b.date - a.date);
  },

  /**
   * `summaries`, with the folder facts fetched from the core first.
   * @param {Object|null} answer
   * @param {Box} box
   * @param {"chat"|"code"} mode
   * @returns {Promise<SessionSummary[]>}
   */
  async summariesFor(answer, box, mode) {
    const threads = dicts(answer?.data) ?? [];
    if (threads.length === 0) return [];
    const chatHome = await EngineRuntime.chatHome(box);
    const folders = await EngineRuntime.folders(box, [chatHome, ...threads.map(thread => str(thread.cwd) ?? "")]);
    return CodexItems.summaries(answer, { chats: folders.get(chatHome).resolved, folders }, mode);
  },

  /** The account's plan limits, most pressing window first. */
  limits(snapshot) {
    const out = [];
    for (const key of ["primary", "secondary"]) {
      const window = dict(snapshot[key]);
      const used = window === null ? null : num(window.usedPercent);
      if (used === null) continue;
      const minutes = intValue(window.windowDurationMins) ?? 0;
      let label;
      if (minutes === 300) label = "5-hour limit";
      else if (minutes === 10_080) label = "Weekly limit";
      else if (minutes >= 1 && minutes < 1_440) label = minutes % 60 === 0 ? `${minutes / 60}-hour limit` : `${minutes}-minute limit`;
      else if (minutes >= 1_440) label = `${Math.trunc(minutes / 1_440)}-day limit`;
      else label = key === "primary" ? "Current limit" : "Longer limit";
      const resets = num(window.resetsAt);
      out.push({ label, percent: Math.min(100, Math.max(0, used)), resets: resets === null ? null : resets * 1000 });
    }
    return out;
  },

  planName(raw) {
    if (raw === null || raw === undefined || raw === "" || raw === "unknown") return null;
    return raw.split("_").filter(part => part !== "").map(capitalized).join(" ");
  },

  serverStatus(raw) {
    switch (raw) {
      case "connected": case "ready": return "connected";
      case "starting": case "notStarted": return "pending";
      case "authenticationRequired": return "needs-auth";
      case "failed": case "cancelled": return "failed";
      case "disabled": return "disabled";
      default: return "saved";
    }
  },

  /** True when the engine is saying the account's sign-in is missing or no longer accepted. */
  saysSignedOut(error) {
    if (str(error.codexErrorInfo) === "unauthorized") return true;
    for (const detail of Object.values(dict(error.codexErrorInfo) ?? {})) {
      if (dict(detail) !== null && intValue(detail.httpStatusCode) === 401) return true;
    }
    return false;
  },
};

// MARK: A Codex conversation

const summarised = "Earlier messages were summarised to make room.";

/** The `extension EngineSession` of CodexEngine.swift: these become methods of every EngineSession. */
const codexSession = {
  codexStart() {
    if (!this.folder) {
      this.failure = `Codex isn't installed on ${words.thisComputer} yet.`;
      this.emit();
      return;
    }
    this.generation += 1;
    const mine = this.generation;
    const engine = new EngineProcess();
    engine.onMessage = message => {
      if (this.generation !== mine) return;
      this.codexHandle(message);
      this.emit();
    };
    engine.onExit = (status, tail) => {
      if (this.generation !== mine) return;
      this.exited(status, tail);
    };
    engine.onFailed = reason => {
      if (this.generation !== mine) return;
      this.startFailed(reason === EngineProcess.noEngine
        ? `Codex isn't installed on ${words.thisComputer} yet.` : `Couldn't start Codex: ${reason}`);
    };
    engine.onStarted = () => { if (this.generation === mine) this.startConfirmed(); };
    quiet(engine.start({ box: this.box, arguments: ["app-server", ...CodexRuntime.storeFlags], directory: this.folder }));
    const queued = this.codex.queued;
    this.process = engine;
    this.live = true;
    this.failure = null;
    this.dropFileWaiters();
    this.codex = new CodexState();
    this.codex.queued = queued;
    this.commands = [{ name: "compact", detail: "Summarise the conversation so far to free up room", hint: "" }];
    this.codexRequest("initialize", CodexRuntime.hello, "initialize");
    this.emit();
  },

  /** Asks the engine something and remembers what the answer is for. Returns the request's id. */
  codexRequest(method, params, kind) {
    this.codex.requests += 1;
    const id = this.codex.requests;
    this.codex.waiting.set(id, kind);
    const message = { id, method };
    if (params !== null && params !== undefined) message.params = params;
    this.process?.send(message);
    return id;
  },

  /** Opens the conversation: the one being reopened, or a new one. */
  codexOpenThread(fresh = false) {
    if (!this.folder) return;
    const params = { cwd: this.folder, approvalPolicy: CodexModes.approval(this.permissionMode),
                     sandbox: CodexModes.sandbox(this.permissionMode) };
    if (this.chosenModel !== null) params.model = this.chosenModel;
    if (this.mode === "chat") params.developerInstructions = this.constructor.chatPrompt;
    if (!fresh && this.resumeID !== null) {
      params.threadId = this.resumeID;
      this.codexRequest("thread/resume", params, "resume");
    } else {
      this.codexRequest("thread/start", params, "thread");
    }
  },

  codexAskUsage() {
    if (!this.process || !this.codex.ready) return;
    this.codexRequest("account/rateLimits/read", null, "limits");
  },

  // MARK: Talking

  /** @returns {Promise<void>} settled once the message has been handed to the engine, or dropped */
  codexSend(clean, attachments) {
    if (!this.process) this.start();
    if (!this.process) return Promise.resolve();
    this.failure = null;
    if (attachments.length === 0 && clean.toLowerCase() === "/compact") {
      if (this.codex.threadID !== null) this.codexRequest("thread/compact/start", { threadId: this.codex.threadID }, "compact");
      this.emit();
      return Promise.resolve();
    }
    const files = attachments.filter(attachment => !Attachment.isImage(attachment));
    const images = attachments.filter(attachment => Attachment.isImage(attachment));
    const finish = placed => {
      let body = clean;
      const paths = files.map(file => placed.paths.get(file)).filter(path => typeof path === "string");
      if (paths.length > 0) {
        body += (body === "" ? "" : "\n\n") + "Attached files:\n" + paths.map(path => `- ${path}`).join("\n");
      }
      const input = [];
      if (body !== "") input.push({ type: "text", text: body, text_elements: [] });
      for (const attachment of attachments) {
        const path = placed.pictures.get(attachment);
        if (typeof path === "string") input.push({ type: "localImage", path });
      }
      if (input.length === 0) return;
      if (attachments.length > 0) {
        this.appendSent({ id: this.nextID("a"), kind: "media",
                          media: attachments.map(attachment => ({ id: uuid(), name: attachment.name, thumbnail: attachment.thumbnail ?? null })) });
      }
      if (clean !== "") this.appendSent({ id: this.nextID("u"), kind: "user", text: clean });
      this.busy = true;
      if (this.turnStarted === null) this.turnStarted = clock.now();
      this.lastTurnSeconds = null;
      this.codex.queued.push(input);
      this.codexFlush();
      this.emit();
    };
    // Files are copied into the box and pictures written to its temp space by the core, so those are
    // waited for. A message with nothing to place goes out on the spot, as on the Mac.
    const waits = this.mode === "chat" ? files.some(file => file.path) || images.length > 0 : images.length > 0;
    const prepare = !waits ? null : async () => {
      const paths = new Map(), pictures = new Map();
      for (const file of files) paths.set(file, await this.placed(file));
      for (const image of images) pictures.set(image, await this.codexPicture(image));
      return { paths, pictures };
    };
    const direct = () => ({ paths: new Map(files.map(file => [file, file.path ?? null])), pictures: new Map() });
    this.emit();
    return this.inOrder(prepare, placed => finish(placed ?? direct()));
  },

  /** Sends what is waiting, once the conversation is open. */
  codexFlush() {
    const thread = this.codex.threadID;
    if (thread === null || this.codex.queued.length === 0) return;
    for (const input of this.codex.queued) {
      if (this.codex.turnID !== null) {
        // Codex is mid-answer: the message joins the turn that is running.
        this.codexRequest("turn/steer", { threadId: thread, input, expectedTurnId: this.codex.turnID }, "steer");
        continue;
      }
      const params = { threadId: thread, input, approvalPolicy: CodexModes.approval(this.permissionMode),
                       sandboxPolicy: CodexModes.policy(this.permissionMode) };
      if (this.chosenModel !== null) params.model = this.chosenModel;
      if (this.chosenEffort !== null) params.effort = this.chosenEffort;
      this.codexRequest("turn/start", params, "turn");
    }
    this.codex.queued = [];
  },

  /**
   * Pictures are handed to Codex as files in the box's own temp folder.
   * @returns {Promise<string|null>}
   */
  async codexPicture(attachment) {
    if (!Attachment.isImage(attachment)) return null;
    try {
      return str(await call("engine.codexPicture", { box: this.box.id, data: attachment.imageData,
                                                     mediaType: attachment.mediaType ?? null }));
    } catch {
      return null;
    }
  },

  codexInterrupt() {
    if (this.codex.threadID === null || this.codex.turnID === null) return;
    this.codexRequest("turn/interrupt", { threadId: this.codex.threadID, turnId: this.codex.turnID }, "interrupt");
  },

  codexChoseModel(value) {
    this.model = value;
    // Keep the effort only if the new model offers it.
    const offered = this.models.find(choice => choice.value === value)?.efforts ?? [];
    if (this.effort !== null && offered.length > 0 && !offered.includes(this.effort)) {
      this.chosenEffort = null;
      this.effort = null;
    }
    this.codexSettleEffort();
  },

  /** With no effort picked, Codex uses the model's own: show that one. */
  codexSettleEffort() {
    if (this.effort !== null) return;
    const current = this.models.find(choice => this.isCurrent(choice));
    if (!current) return;
    this.effort = current.standardEffort;
  },

  /** @returns {Promise<string[]>} */
  codexSuggestFiles(query) {
    if (!this.process || !this.codex.ready || !this.folder || query === "") return Promise.resolve([]);
    return new Promise(resolve => {
      const id = this.codexRequest("fuzzyFileSearch", { query, roots: [this.folder], cancellationToken: "gbox-files" }, "files");
      this.codex.fileWaiters.set(id, resolve);
    });
  },

  codexLoadRecents() {
    const params = { limit: 80, sortKey: "updated_at" };
    if (this.mode === "chat") params.cwd = this.folder;
    if (this.process) {
      // The running engine answers; before it is ready the question waits for it.
      if (this.codex.ready) this.codexRequest("thread/list", params, "recents"); else this.codex.wantsRecents = true;
      return;
    }
    const ticket = this.recentsTicket();
    quiet((async () => {
      if (await CodexRuntime.binary(this.box) === null) return;
      if (await call("codex.hasSessions", { box: this.box.id }) !== true) return;
      const found = await CodexItems.summariesFor(await CodexRuntime.ask(this.box, "thread/list", params), this.box, this.mode);
      this.setRecents(found, ticket);
    })());
  },

  // MARK: Prompts

  codexAnswer(ask, allow, always, answers) {
    this.asks = this.asks.filter(other => other.id !== ask.id);
    const open = this.codex.asks.get(ask.id);
    this.codex.asks.delete(ask.id);
    this.emit();
    if (!open) return;
    let result;
    switch (open.method) {
      case "item/tool/requestUserInput": {
        const out = {};
        if (allow && answers) {
          for (const question of ask.questions) {
            const picked = answers[question.text];
            if (question.key === null || question.key === undefined || typeof picked !== "string" || picked === "") continue;
            out[question.key] = { answers: [picked] };
          }
        }
        result = { answers: out };
        break;
      }
      case "item/permissions/requestApproval": {
        const granted = {};
        const wanted = dict(open.params.permissions);
        if (allow && wanted !== null) {
          for (const [key, value] of Object.entries(wanted)) if (value !== null) granted[key] = value;
        }
        result = { permissions: granted, scope: always ? "session" : "turn" };
        break;
      }
      case "mcpServer/elicitation/request": {
        const link = str(open.params.url);
        // The page opens in the person's own browser, and only ever an https one.
        if (allow && link !== null && /^https:/.test(link)) quiet(call("engine.openLink", { box: this.box.id, url: link }));
        result = { action: allow ? "accept" : "decline", content: null, _meta: null };
        break;
      }
      default:
        result = { decision: allow ? (always ? "acceptForSession" : "accept") : "decline" };
    }
    this.process?.send({ id: open.id, result });
  },

  /** The engine asking something that needs an answer before it can go on. */
  codexAsked(id, method, params) {
    const refuse = () => {
      this.process?.send({ id, error: { code: -32601, message: "Not supported by GBox" } });
    };
    const thread = str(params.threadId);
    if (thread !== null && this.codex.threadID !== null && thread !== this.codex.threadID && method !== "mcpServer/elicitation/request") {
      refuse();
      return;
    }
    const key = this.nextID("ask");
    const reason = trim(str(params.reason) ?? "");
    let ask = null;
    const make = fields => ({ id: key, input: {}, suggestions: [], questions: [], headline: null, ...fields });
    switch (method) {
      case "item/commandExecution/requestApproval": {
        const command = str(params.command) ?? "";
        const network = str(dict(params.networkApprovalContext)?.host);
        const detail = [command, network !== null ? `Network access to ${network}` : "", reason].filter(part => part !== "").join("\n\n");
        ask = make({ toolName: "Bash", title: "Shell", detail, suggestions: ["session"],
                     headline: command === "" ? "Codex asks to go ahead" : "Codex wants to run a command" });
        break;
      }
      case "item/fileChange/requestApproval": {
        const item = str(params.itemId) ?? "";
        const edits = this.items.filter(row => row.id.startsWith(item + "#") && row.kind === "tool").map(row => row.tool);
        let input = {};
        if (edits.length === 1) {
          const only = edits[0];
          input = { file_path: only.path ?? "", old_string: only.removed ?? "", new_string: only.added ?? "" };
        }
        const detail = [...edits.map(edit => edit.path).filter(path => path !== null), reason].filter(part => part !== "").join("\n");
        ask = make({ toolName: "Edit", title: "Edit", detail, input, suggestions: ["session"],
                     headline: edits.length > 1 ? `Codex wants to change ${edits.length} files` : "Codex wants to change a file" });
        break;
      }
      case "item/permissions/requestApproval": {
        const wanted = Object.fromEntries(Object.entries(dict(params.permissions) ?? {}).filter(([, value]) => value !== null));
        const detail = [reason, Object.keys(wanted).length === 0 ? "" : ToolText.pretty(wanted)].filter(part => part !== "").join("\n\n");
        ask = make({ toolName: "Permissions", title: "more access", detail, suggestions: ["session"],
                     headline: "Codex asks for more access" });
        break;
      }
      case "item/tool/requestUserInput": {
        const questions = (dicts(params.questions) ?? []).map((entry, index) => ({
          id: index, text: str(entry.question) ?? "", header: str(entry.header) ?? "",
          options: (dicts(entry.options) ?? []).map(option => ({ label: str(option.label) ?? "", detail: str(option.description) ?? "" })),
          multi: false, key: str(entry.id),
        }));
        if (questions.length === 0) { refuse(); return; }
        ask = make({ toolName: "AskUserQuestion", title: "a question", detail: "", questions });
        break;
      }
      case "mcpServer/elicitation/request": {
        const server = (str(params.serverName) ?? "An MCP server").replaceAll("_", " ");
        const link = str(params.url);
        if (str(params.mode) !== "url" || link === null) {
          // A form from an MCP server: GBox can't show those yet, so it is turned down rather than left hanging.
          this.process?.send({ id, result: { action: "decline", content: null, _meta: null } });
          this.appendItem({ id: this.nextID("n"), kind: "notice",
                            text: `${server} asked for details GBox can't collect yet, so the request was declined.`, isError: false });
          return;
        }
        const detail = [str(params.message) ?? "", link].filter(part => part !== "").join("\n\n");
        ask = make({ toolName: "Link", title: "a page", detail, headline: `${server} wants to open a page in your browser` });
        break;
      }
      default:
        refuse();
        return;
    }
    this.codex.asks.set(key, { id, method, params });
    this.asks = [...this.asks, ask];
  },

  // MARK: Messages from the engine

  codexHandle(message) {
    const method = str(message.method);
    if (method !== null) {
      const params = dict(message.params) ?? {};
      if (!absent(message.id)) {
        this.codexAsked(message.id, method, params);
      } else {
        this.codexNotified(method, params);
      }
      return;
    }
    const id = intValue(message.id);
    if (id === null || !this.codex.waiting.has(id)) return;
    const kind = this.codex.waiting.get(id);
    this.codex.waiting.delete(id);
    const result = dict(message.result);
    if (result !== null) {
      this.codexAnswered(kind, id, result);
    } else {
      this.codexRefused(kind, id, str(dict(message.error)?.message) ?? "");
    }
  },

  codexAnswered(kind, id, result) {
    switch (kind) {
      case "initialize":
        this.process?.send({ method: "initialized" });
        this.codex.ready = true;
        this.codexRequest("model/list", {}, "models");
        this.codexRequest("account/read", { refreshToken: false }, "account");
        this.codexOpenThread();
        this.codexAskUsage();
        if (this.codex.wantsRecents) {
          this.codex.wantsRecents = false;
          this.codexLoadRecents();
        }
        break;
      case "thread": case "resume": {
        const thread = dict(result.thread) ?? {};
        this.codex.threadID = str(thread.id);
        this.sessionID = this.codex.threadID;
        this.model = this.chosenModel ?? str(result.model) ?? this.model;
        this.effort = this.chosenEffort ?? str(result.reasoningEffort) ?? this.effort;
        this.codexSettleEffort();
        if (kind === "resume" && this.items.length === 0) {
          const pictures = new PictureJobs({ known: true });
          this.items = CodexItems.history(thread, pictures);
          this.keepAll(pictures);
        }
        this.codexRequest("mcpServerStatus/list", {}, "mcp");
        this.codexFlush();
        break;
      }
      case "models": {
        const list = dicts(result.data) ?? [];
        const parsed = [];
        for (const entry of list) {
          const value = str(entry.model !== undefined ? entry.model : entry.id);
          if (bool(entry.hidden) === true || value === null) continue;
          const efforts = (dicts(entry.supportedReasoningEfforts) ?? []).map(effort => str(effort.reasoningEffort)).filter(effort => effort !== null);
          parsed.push({ value, name: str(entry.displayName) ?? value, resolved: null, detail: str(entry.description) ?? "",
                        efforts, standardEffort: str(entry.defaultReasoningEffort) });
        }
        if (parsed.length > 0) this.models = parsed;
        if (this.model === null) {
          const standard = list.find(entry => bool(entry.isDefault) === true);
          this.model = standard ? str(standard.model !== undefined ? standard.model : standard.id) : null;
        }
        this.codexSettleEffort();
        break;
      }
      case "account": {
        const account = dict(result.account);
        if (account !== null) {
          this.plan = CodexItems.planName(str(account.planType)) ?? this.plan;
        } else if (bool(result.requiresOpenaiAuth) === true) {
          this.onSignedOut?.();
        }
        break;
      }
      case "limits": {
        const snapshot = dict(result.rateLimits) ?? {};
        const parsed = CodexItems.limits(snapshot);
        if (!same(parsed, this.limits)) this.limits = parsed;
        this.plan = CodexItems.planName(str(snapshot.planType)) ?? this.plan;
        break;
      }
      case "mcp": {
        const parsed = [];
        for (const entry of dicts(result.data) ?? []) {
          const name = str(entry.name);
          if (name === null) continue;
          let status = CodexItems.serverStatus(str(entry.runtimeStatus));
          // A status this conversation has already heard about is newer than the list.
          const known = this.servers.find(server => server.name === name);
          if (status === "saved" && known) status = known.status;
          parsed.push({ name, status });
        }
        if (!same(parsed, this.servers)) this.servers = parsed;
        break;
      }
      case "recents": {
        const ticket = this.recentsTicket();
        quiet(CodexItems.summariesFor(result, this.box, this.mode).then(found => this.setRecents(found, ticket)));
        break;
      }
      case "files": {
        const folder = this.folder ?? "";
        const found = [];
        for (const entry of dicts(result.files) ?? []) {
          const path = str(entry.path);
          if (path === null) continue;
          // Under the working folder, by either kind of slash: shown without it.
          const inside = path.startsWith(folder + "/") || path.startsWith(folder + "\\");
          found.push(inside ? path.slice(folder.length + 1) : path);
        }
        const waiter = this.codex.fileWaiters.get(id);
        this.codex.fileWaiters.delete(id);
        waiter?.(found.slice(0, 12));
        break;
      }
      case "turn": {
        const turn = str(dict(result.turn)?.id);
        if (turn !== null) this.codex.turnID = turn;
        break;
      }
      default:
        break;
    }
  },

  codexRefused(kind, id, problem) {
    switch (kind) {
      case "initialize":
        this.failure = problem === "" ? "Codex didn't start properly." : problem;
        break;
      case "resume":
        // The conversation couldn't be picked up again: carry on in a new one.
        this.resumeID = null;
        this.hasTurns = false;
        if (this.items.length > 0 || this.resumedTitle !== null) {
          this.appendItem({ id: this.nextID("n"), kind: "notice",
                            text: "This conversation couldn't be reopened, so what you send next starts a new one.", isError: false });
        }
        this.resumedTitle = null;
        this.codexOpenThread(true);
        break;
      case "thread":
        this.failure = problem === "" ? "Codex couldn't start a conversation." : problem;
        this.busy = false;
        this.turnStarted = null;
        this.codex.queued = [];
        break;
      case "turn": case "steer": case "compact":
        if (this.codex.turnID === null) {
          this.busy = false;
          this.turnStarted = null;
        }
        if (problem !== "") this.appendItem({ id: this.nextID("n"), kind: "notice", text: problem, isError: true });
        break;
      case "files": {
        const waiter = this.codex.fileWaiters.get(id);
        this.codex.fileWaiters.delete(id);
        waiter?.([]);
        break;
      }
      default:
        break;   // limits are refused while signed out, and that is fine
    }
  },

  codexUpsert(rows) {
    for (const row of rows) {
      const at = this.indexOfItem(row.id);
      // What an earlier version of the row was still waiting for no longer applies to it.
      this.forgetPictures(row.id);
      if (at >= 0) this.setItem(at, { ...row });
      else this.appendItem(row);
    }
  },

  codexNotified(method, params) {
    // Agents Codex starts run as conversations of their own; only this one is shown.
    const thread = str(params.threadId);
    if (thread !== null && this.codex.threadID !== null && thread !== this.codex.threadID) return;
    switch (method) {
      case "turn/started":
        this.codex.turnID = str(dict(params.turn)?.id) ?? this.codex.turnID;
        this.busy = true;
        if (this.turnStarted === null) this.turnStarted = clock.now();
        break;
      case "item/started": case "item/completed": {
        const item = dict(params.item);
        const id = item === null ? null : str(item.id);
        if (id === null) return;
        const finished = method === "item/completed";
        const type = str(item.type);
        if (type === "userMessage") return;   // already on screen, from when it was sent
        const pictures = new PictureJobs();
        const rows = CodexItems.rows(item, finished, pictures);
        if (finished && rows.length === 0) {
          this.removeItems(row => row.id === id);   // a thought that came to nothing
          return;
        }
        const at = this.indexOfItem(id);
        if (finished && type === "commandExecution" && at >= 0 && this.items[at].kind === "tool" && rows[0]?.kind === "tool") {
          // Keep the output that streamed in if the finished item carries none.
          const tool = { ...rows[0].tool };
          if (tool.result === null) tool.result = this.items[at].tool.result;
          this.setItem(at, { ...this.items[at], kind: "tool", tool });
          return;
        }
        this.codexUpsert(rows);
        this.keepAll(pictures);
        break;
      }
      case "item/agentMessage/delta": case "item/plan/delta": {
        const id = str(params.itemId), delta = str(params.delta);
        if (id === null || delta === null) return;
        const at = this.indexOfItem(id);
        if (at >= 0 && this.items[at].kind === "assistant") {
          this.setItem(at, { ...this.items[at], text: this.items[at].text + delta });
        } else {
          this.appendItem({ id, kind: "assistant", text: delta });
        }
        break;
      }
      case "item/reasoning/summaryTextDelta": case "item/reasoning/textDelta": {
        const id = str(params.itemId), delta = str(params.delta);
        if (id === null || delta === null) return;
        const at = this.indexOfItem(id);
        if (at >= 0 && this.items[at].kind === "thinking") {
          this.setItem(at, { ...this.items[at], text: this.items[at].text + delta });
        } else {
          this.appendItem({ id, kind: "thinking", text: delta });
        }
        break;
      }
      case "item/reasoning/summaryPartAdded": {
        const id = str(params.itemId);
        const at = id === null ? -1 : this.indexOfItem(id);
        if (at < 0 || this.items[at].kind !== "thinking" || this.items[at].text === "") return;
        this.setItem(at, { ...this.items[at], text: this.items[at].text + "\n\n" });
        break;
      }
      case "item/commandExecution/outputDelta": {
        const id = str(params.itemId), delta = str(params.delta);
        const at = id === null || delta === null ? -1 : this.indexOfItem(id);
        if (at < 0 || this.items[at].kind !== "tool") return;
        const tool = { ...this.items[at].tool };
        tool.result = suffix((tool.result ?? "") + delta, 6000);
        this.setItem(at, { ...this.items[at], tool });
        break;
      }
      case "turn/plan/updated": {
        const plan = dicts(params.plan) ?? [];
        this.steps = plan.map((entry, index) => {
          const text = str(entry.step) ?? "";
          const status = str(entry.status) ?? "pending";
          return { id: String(index + 1), text, doing: text, status: status === "inProgress" ? "in_progress" : status };
        });
        break;
      }
      case "thread/tokenUsage/updated": {
        const usage = dict(params.tokenUsage) ?? {};
        const used = num(dict(usage.last)?.totalTokens), room = num(usage.modelContextWindow);
        if (used !== null && room !== null && room > 0) this.contextUsed = Math.min(1, used / room);
        break;
      }
      case "account/rateLimits/updated": {
        const snapshot = dict(params.rateLimits) ?? {};
        const parsed = CodexItems.limits(snapshot);
        if (parsed.length > 0 && !same(parsed, this.limits)) this.limits = parsed;
        this.plan = CodexItems.planName(str(snapshot.planType)) ?? this.plan;
        break;
      }
      case "mcpServer/startupStatus/updated": {
        const name = str(params.name);
        if (name === null) return;
        const status = CodexItems.serverStatus(str(params.status));
        const at = this.servers.findIndex(server => server.name === name);
        if (at >= 0) {
          if (this.servers[at].status !== status) {
            this.servers = this.servers.map((server, index) => index === at ? { ...server, status } : server);
          }
        } else {
          this.servers = [...this.servers, { name, status }];
        }
        break;
      }
      case "serverRequest/resolved": {
        // The engine no longer needs an answer (the turn was stopped, say).
        const resolved = described(params.requestId);
        for (const [key, open] of [...this.codex.asks]) {
          if (described(open.id) !== resolved) continue;
          this.codex.asks.delete(key);
          this.asks = this.asks.filter(ask => ask.id !== key);
        }
        break;
      }
      case "thread/compacted":
        this.appendItem({ id: this.nextID("n"), kind: "notice", text: summarised, isError: false });
        break;
      case "error": {
        const error = dict(params.error) ?? {};
        if (CodexItems.saysSignedOut(error)) {
          // No use retrying without a sign-in: stop, and show the sign-in screen.
          if (this.codex.toldSignedOut) return;
          this.codex.toldSignedOut = true;
          this.codexInterrupt();
          this.onSignedOut?.();
        }
        break;
      }
      case "turn/completed": {
        const turn = dict(params.turn) ?? {};
        this.codex.turnID = null;
        this.busy = false;
        if (this.turnStarted !== null) this.lastTurnSeconds = Math.max(1, Math.round((clock.now() - this.turnStarted) / 1000));
        this.turnStarted = null;
        this.finishRunningTools();
        this.asks = [];
        this.codex.asks.clear();
        this.hasTurns = true;
        const problem = str(dict(turn.error)?.message);
        if (str(turn.status) === "failed" && !this.codex.toldSignedOut && problem !== null && problem !== ""
            && !this.items.some(item => item.kind === "notice" && item.text === problem && item.isError === true)) {
          this.appendItem({ id: this.nextID("n"), kind: "notice", text: problem, isError: true });
        }
        this.codex.toldSignedOut = false;
        this.codexFlush();
        this.codexAskUsage();
        this.codexRequest("mcpServerStatus/list", {}, "mcp");
        this.loadRecents();
        break;
      }
      default:
        break;
    }
  },
};

/** Gives EngineSession its Codex half, the way the Swift extension does. */
export function installCodexSession(EngineSession) {
  for (const [name, method] of Object.entries(codexSession)) {
    Object.defineProperty(EngineSession.prototype, name, { value: method, writable: true, configurable: true });
  }
}

// MARK: Signing a Codex box in

/** The `extension EngineAuth` of CodexEngine.swift. */
const codexAuth = {
  /**
   * Starts Codex's own ChatGPT sign-in. Its page is handed to `show` (the box's own web view),
   * and the engine waits on this computer for the page to hand the sign-in back.
   * `done` is called once, with whether it worked; not at all if no Codex is installed (as on the Mac).
   */
  async codexSignIn(show, done) {
    if (await CodexRuntime.binary(this.box) === null) { this.signInStarting = false; return; }
    const engine = new EngineProcess();
    const finish = (ok, problem) => {
      if (this.codexLogin !== engine) return;
      this.codexLogin = null;
      this.codexLoginID = null;
      this.signInURL = null;
      engine.stop();
      if (!ok) this.signInProblem = problem !== null && problem !== undefined && problem !== "" ? ToolText.oneLine(problem, 220) : null;
      this.state = { kind: "checking" };
      this.refresh();
      this.emit();
      done(ok);
    };
    engine.onMessage = message => {
      if (this.codexLogin !== engine) return;
      const id = intValue(message.id);
      const method = message.method;
      if (str(method) === "account/login/completed") {
        const params = dict(message.params) ?? {};
        const theirs = str(params.loginId);
        if (theirs !== null && this.codexLoginID !== null && theirs !== this.codexLoginID) return;
        finish(bool(params.success) === true, str(params.error));
      } else if (method === undefined && id === 1) {
        engine.send({ method: "initialized" });
        engine.send({ id: 2, method: "account/login/start", params: { type: "chatgpt" } });
      } else if (method === undefined && id === 2) {
        const result = dict(message.result);
        const text = result === null ? null : str(result.authUrl);
        if (text === null || !this.constructor.isSignInPage(text, "codex")) {
          const problem = str(dict(message.error)?.message);
          finish(false, problem ?? "Codex didn't offer a sign-in page.");
          return;
        }
        this.codexLoginID = str(result.loginId);
        this.signInURL = text;
        this.emit();
        show(text);
      }
    };
    engine.onExit = (status, tail) => {
      const last = lines(tail);
      finish(false, last.length ? last[last.length - 1] : null);
    };
    const chatHome = await EngineRuntime.chatHome(this.box).then(path => path, () => null);
    let problem = chatHome === null ? "this box's folders aren't available." : null;
    engine.onFailed = reason => { problem = reason; };
    const started = chatHome !== null
      && await engine.start({ box: this.box, arguments: ["app-server", ...CodexRuntime.storeFlags], directory: chatHome });
    const cancelled = !this.signInStarting;
    this.signInStarting = false;
    if (!started) {
      this.signInProblem = `Couldn't start Codex: ${problem ?? "it stopped at once."}`;
      this.emit();
      done(false);
      return;
    }
    if (cancelled) {
      // Called off (the box was closed) while the engine was starting.
      engine.stop();
      return;
    }
    this.codexLogin = engine;
    this.state = { kind: "signingIn" };
    engine.send({ id: 1, method: "initialize", params: CodexRuntime.hello });
    this.emit();
  },

  codexCancelSignIn() {
    const engine = this.codexLogin;
    if (!engine) return;
    if (this.codexLoginID !== null) {
      engine.send({ id: 3, method: "account/login/cancel", params: { loginId: this.codexLoginID } });
    }
    this.codexLogin = null;
    this.codexLoginID = null;
    this.signInURL = null;
    // Give the engine a moment to close its sign-in listener before it is stopped.
    clock.after(300, () => engine.stop());
    this.state = { kind: "signedOut" };
    this.emit();
  },
};

export function installCodexAuth(EngineAuth) {
  for (const [name, method] of Object.entries(codexAuth)) {
    Object.defineProperty(EngineAuth.prototype, name, { value: method, writable: true, configurable: true });
  }
}
