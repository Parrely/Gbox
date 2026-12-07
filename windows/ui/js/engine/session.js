// Engine.swift: EngineSession, a conversation with a box's engine.
//
// The Claude half is here: Claude Code's stream-json and control-request protocol, read line for line as the
// Mac app reads it. The Codex half (CodexEngine.swift's extension) is in codex.js and joins this class at the
// bottom of the file.
//
// Where this differs from the Swift, and why:
//   The Mac app finds folders, copies attachments and saves pictures itself, on the spot. Here each of those is
//   a question to the core, so a few things that were instant now land a moment later. The rule kept
//   throughout: whatever the Swift did in one breath still happens in the same order, nothing is shown that the
//   Swift would not have shown, and anything that can still happen at once (a plain message to a running
//   engine, every line the engine sends back) does.
import { call } from "../bridge.js";
import { Observable } from "../lib.js";
import { words } from "../platform.js";
import { clock, quiet, uuid } from "./clock.js";
import { CodexModes, CodexState, installCodexSession } from "./codex.js";
import { absent, array, bool, dict, dicts, int, num, same, str, strings } from "./json.js";
import { EngineProcess, EngineRuntime, EngineState } from "./runtime.js";
import { Attachment, Suite, ToolText, UsageLimit, capitalized, lines, prefix, trim } from "./text.js";
import { ResultPictures, Transcripts, toolCall } from "./transcripts.js";

/** @typedef {import("../types.js").Box} Box */
/** @typedef {import("../types.js").EngineMode} Mode */
/** @typedef {import("../types.js").EngineItem} EngineItem */
/** @typedef {import("../types.js").PermissionAsk} PermissionAsk */
/** @typedef {import("../types.js").MCPServer} MCPServer */
/** @typedef {import("../types.js").ModelChoice} ModelChoice */
/** @typedef {import("../types.js").SessionSummary} SessionSummary */
/** @typedef {import("../types.js").TaskStep} TaskStep */
/** @typedef {import("../types.js").SlashCommand} SlashCommand */
/** @typedef {import("../types.js").UsageLimit} UsageLimitRow */
/** @typedef {import("../types.js").PreviewTarget} PreviewTarget */
/** @typedef {import("../types.js").Attachment} AttachmentShape */

const summarised = "Earlier messages were summarised to make room.";

export class EngineSession extends Observable {
  /** @type {Box} */ box;
  /** @type {Mode} */ mode;

  /** @type {EngineItem[]} */ items = [];
  busy = false;
  /** @type {PermissionAsk[]} */ asks = [];
  /** @type {MCPServer[]} */ servers = [];
  /** @type {ModelChoice[]} */ models = [];
  /** @type {string|null} */ model = null;
  /** @type {string|null} */ sessionID = null;
  /** @type {string|null} */ failure = null;
  /** What is open in the panel beside the conversation. @type {PreviewTarget|null} */
  preview = null;
  /** @type {SessionSummary[]} */ recents = [];
  live = false;
  /** @type {TaskStep[]} */ steps = [];
  /** When the turn in progress began, in milliseconds. @type {number|null} */
  turnStarted = null;
  /** @type {number|null} */ lastTurnSeconds = null;
  /** How full Claude's memory of this conversation is, 0 to 1. Null until the engine reports it. @type {number|null} */
  contextUsed = null;
  /** @type {SlashCommand[]} */ commands = [];
  /** @type {Map<string,(paths: string[]) => void>} */ fileWaiters = new Map();
  /** The signed-in account's plan limits, and the plan's name. @type {UsageLimitRow[]} */
  limits = [];
  /** @type {string|null} */ plan = null;
  permissionMode = "default";
  /** @type {string|null} */ chosenModel = null;
  /** @type {string|null} */ effort = null;
  /** @type {string|null} */ chosenEffort = null;
  /** The folder the engine works in, as a path. @type {string|null} */
  folder = null;

  /** Called when the engine reports it has no sign-in. @type {(() => void)|null} */
  onSignedOut = null;

  /** @type {EngineProcess|null} */ process = null;
  generation = 0;
  hasTurns = false;
  /** @type {string|null} */ resumeID = null;
  /** What a Codex box keeps track of while its engine runs (see codex.js). */
  codex = new CodexState();
  /** What this conversation is about when it was reopened: the title it is listed under. @type {string|null} */
  resumedTitle = null;

  #streamMessageID = "";
  #unsettled = new Map();     // kind -> streamed item ids still awaiting their final text
  #partialInput = new Map();  // tool id -> JSON so far
  #blockItem = new Map();     // stream block index -> item id
  #counter = 0;
  #seenTaskCalls = new Set();

  // What only this port needs.
  /** Resolves once the folder this conversation starts in is known (a question to the core). @type {Promise<void>} */
  ready;
  #ready = false;
  #later = [];                // what was asked for before the folder was known, in order
  #epoch = 0;                 // goes up whenever the engine is stopped: a message still on its way is dropped
  #outbox = Promise.resolve();
  #queued = 0;                // messages waiting on the core before they can go to the engine
  #unconfirmed = [];          // rows shown for messages to an engine the core has not confirmed yet
  #pictureTickets = new Map();
  #recentsTicket = 0;
  #foldersTicket = 0;
  #resumeTicket = 0;
  #recentFolders = [];

  static modes = ["default", "acceptEdits", "plan", "auto"];

  static chatPrompt = "You are running inside the Chat tab of GBox, a general-purpose chat, not a code project. "
    + "Talk with the user as a helpful assistant about anything. Use your tools, including any connected "
    + "MCP servers, whenever they help. The working folder is a private scratch folder for this chat: "
    + "don't assume it holds a codebase and don't explore it unless asked.";

  static #hiddenCommands = new Set(["heapdump", "color", "focus", "fast", "workflow-launch-exec", "auto-mode-setup", "config", "clear"]);

  /**
   * @param {Box} box
   * @param {Mode} mode
   */
  constructor(box, mode) {
    super();
    this.box = box;
    this.mode = mode;
    if (box.kind === "codex") this.permissionMode = CodexModes.standard;
    this.ready = this.#restore();
  }

  /** Chat works in the box's own chat folder; Code in the folder it was last given, if that is still there. */
  async #restore() {
    try {
      if (this.mode === "chat") {
        this.folder = await EngineRuntime.chatHome(this.box);
      } else {
        const saved = (await EngineState.load(this.box)).codeFolder;
        if (saved !== null && await EngineRuntime.exists(this.box, saved) && this.folder === null) this.folder = saved;
      }
    } catch (error) {
      if (this.mode === "chat") this.failure = String(error?.message ?? error);
    }
    this.#settle();
    if (this.mode === "code") this.#refreshFolders();
  }

  #settle() {
    if (this.#ready) return;
    this.#ready = true;
    const waiting = this.#later;
    this.#later = [];
    for (const action of waiting) action();
    this.emit();
  }

  /** How much the engine may do without asking: the choices this box's suite offers. */
  get modeChoices() {
    return this.box.kind === "codex" ? CodexModes.all : [
      { value: "default", name: "Ask before acting" }, { value: "acceptEdits", name: "Accept edits" },
      { value: "plan", name: "Plan only" }, { value: "auto", name: "Auto" }];
  }

  get isEmpty() { return this.items.length === 0; }

  /**
   * What this conversation is about: its first message.
   * A reopened conversation keeps the title it is listed under.
   */
  get title() {
    if (this.resumedTitle !== null) return this.resumedTitle;
    for (const item of this.items) if (item.kind === "user") return ToolText.oneLine(item.text, 70);
    return null;
  }

  // MARK: Rows

  /** `items.lastIndex(where: { $0.id == id })`, or -1. */
  indexOfItem(id) {
    for (let at = this.items.length - 1; at >= 0; at -= 1) if (this.items[at].id === id) return at;
    return -1;
  }
  // Rows are replaced, never changed in place, and so is the list, so a view can tell what changed.
  appendItem(item) { this.items = [...this.items, item]; }
  setItem(at, item) { this.items = this.items.map((old, index) => index === at ? item : old); }
  removeItems(match) { this.items = this.items.filter(item => !match(item)); }
  /** A row for something just sent. If the engine turns out not to have started, it comes off again. */
  appendSent(item) {
    this.appendItem(item);
    if (this.process && !this.process.confirmed) this.#unconfirmed.push(item.id);
  }

  // MARK: Lifecycle

  /** Starts the engine so its model and MCP servers show before the first message. */
  warmUp() {
    if (!this.#ready) { this.#later.push(() => this.warmUp()); return; }
    if (!this.process && this.folder !== null) this.start();
    this.loadRecents();
  }

  start() {
    if (this.box.kind === "codex") { this.codexStart(); return; }
    if (!this.folder) {
      this.failure = `Claude Code isn't installed on ${words.thisComputer} yet.`;
      this.emit();
      return;
    }
    const args = ["-p", "--output-format", "stream-json", "--input-format", "stream-json", "--verbose",
                  "--include-partial-messages", "--permission-prompt-tool", "stdio"];
    if (this.resumeID !== null) args.push("--resume", this.resumeID);
    if (this.chosenModel !== null) args.push("--model", this.chosenModel);
    if (this.chosenEffort !== null) args.push("--effort", this.chosenEffort);
    if (this.permissionMode !== "default") args.push("--permission-mode", this.permissionMode);
    if (this.mode === "chat") args.push("--append-system-prompt", EngineSession.chatPrompt);

    this.generation += 1;
    const mine = this.generation;
    const engine = new EngineProcess();
    engine.onMessage = message => {
      if (this.generation !== mine) return;
      this.handle(message);
    };
    engine.onExit = (status, tail) => {
      if (this.generation !== mine) return;
      this.exited(status, tail);
    };
    // The Mac app finds out at once whether the engine is there and could be started. Here the core says so
    // a moment later, and what the Mac app would have reported then is reported then.
    engine.onFailed = reason => {
      if (this.generation !== mine) return;
      this.startFailed(reason === EngineProcess.noEngine
        ? `Claude Code isn't installed on ${words.thisComputer} yet.` : `Couldn't start Claude Code: ${reason}`);
    };
    engine.onStarted = () => { if (this.generation === mine) this.startConfirmed(); };
    quiet(engine.start({ box: this.box, arguments: args, directory: this.folder }));
    this.process = engine;
    this.live = true;
    this.failure = null;
    engine.send({ type: "control_request", request_id: "gbox-init", request: { subtype: "initialize", hooks: null } });
    this.#pollServers(mine, 0);
    this.#askState();
    this.emit();
  }

  /** The core has the engine running: what was sent to it meanwhile is on its way. */
  startConfirmed() { this.#unconfirmed = []; }

  /**
   * The engine could not be started. The Swift `start()` gives up before anything else changes, so whatever
   * was put on screen in the moment before the core answered is taken back.
   */
  startFailed(message) {
    this.process = null;
    this.live = false;
    this.busy = false;
    this.turnStarted = null;
    this.asks = [];
    const gone = new Set(this.#unconfirmed);
    this.#unconfirmed = [];
    if (gone.size > 0) this.removeItems(item => gone.has(item.id));
    this.dropFileWaiters();
    this.codex = new CodexState();
    this.failure = message;
    this.emit();
  }

  /** Asks the engine which model and effort are in force and how full its context is. */
  #askState() {
    this.process?.send({ type: "control_request", request_id: this.nextID("settings"), request: { subtype: "get_settings" } });
    this.process?.send({ type: "control_request", request_id: this.nextID("context"), request: { subtype: "get_context_usage" } });
    this.askUsage();
  }

  /** Asks for the account's plan limits (5-hour, weekly) without scanning any transcripts. */
  askUsage() {
    if (this.box.kind === "codex") { this.codexAskUsage(); return; }
    this.process?.send({ type: "control_request", request_id: this.nextID("usage"),
                         request: { subtype: "get_usage", skip_behaviors: true } });
  }

  /** MCP servers connect a moment after the engine starts; keep asking until they have settled. */
  #pollServers(mine, attempt) {
    if (this.generation !== mine || !this.process) return;
    this.process.send({ type: "control_request", request_id: this.nextID("mcp"), request: { subtype: "mcp_status" } });
    if (attempt >= 12) return;
    const delay = attempt < 4 ? 700 : 2500;
    clock.after(delay, () => {
      if (this.generation !== mine) return;
      if (attempt >= 1 && !this.servers.some(server => server.status === "pending")) return;
      this.#pollServers(mine, attempt + 1);
    });
  }

  exited(status, tail) {
    this.process = null;
    this.live = false;
    const wasBusy = this.busy;
    this.busy = false;
    this.asks = [];
    this.turnStarted = null;
    this.finishRunningTools();
    if (wasBusy || status !== 0) {
      const all = lines(tail);
      const line = all.length > 0 ? all[all.length - 1] : "";
      if (this.resumeID !== null && !this.hasTurns) {
        // The conversation couldn't be picked up again; the next message starts a fresh one.
        this.resumeID = null;
      }
      this.failure = line === "" ? `${Suite.engineName(this.box.kind)} stopped unexpectedly. Send again to restart it.` : line;
    }
    this.resumeID = this.hasTurns ? this.sessionID : this.resumeID;
    this.dropFileWaiters();
    this.codex = new CodexState();
    this.#unconfirmed = [];
    this.emit();
  }

  stop() {
    this.generation += 1;
    this.#epoch += 1;
    this.#later = [];
    this.process?.stop();
    this.process = null;
    this.live = false;
    this.busy = false;
    this.turnStarted = null;
    this.asks = [];
    this.dropFileWaiters();
    this.codex = new CodexState();
    this.#unconfirmed = [];
    this.emit();
  }

  /**
   * File searches the engine will never answer now are answered with nothing. (The Mac app leaves them
   * unanswered; a promise nobody settles would leave whoever awaits it hanging.)
   */
  dropFileWaiters() {
    const waiting = [...this.fileWaiters.values(), ...this.codex.fileWaiters.values()];
    this.fileWaiters = new Map();
    this.codex.fileWaiters = new Map();
    for (const waiter of waiting) waiter([]);
  }

  /** Stops the engine and forgets the conversation on screen. */
  reset() {
    this.stop();
    this.items = [];
    this.preview = null;
    this.steps = [];
    this.turnStarted = null;
    this.lastTurnSeconds = null;
    this.contextUsed = null;
    this.sessionID = null;
    this.resumeID = null;
    this.resumedTitle = null;
    this.hasTurns = false;
    this.failure = null;
    this.#unsettled = new Map();
    this.#partialInput = new Map();
    this.#blockItem = new Map();
    this.#seenTaskCalls = new Set();
    this.#pictureTickets = new Map();
    this.#resumeTicket += 1;
    this.emit();
  }

  newConversation() {
    if (!this.#ready) { this.#later.push(() => this.newConversation()); return; }
    this.reset();
    this.warmUp();
  }

  /** Restarts the engine (after an MCP change, say) and keeps the conversation. */
  restart() {
    if (!this.#ready) { this.#later.push(() => this.restart()); return; }
    const keep = this.hasTurns ? this.sessionID : this.resumeID;
    this.stop();
    this.resumeID = keep;
    if (this.folder !== null) this.start();
  }

  /** @param {string} path */
  setFolder(path) {
    if (this.mode !== "code") return;
    this.folder = path;
    // The folder is known now, whatever was still being looked up; a new conversation starts in it.
    this.#later = [];
    this.#ready = true;
    this.#rememberFolder(path);
    this.newConversation();
  }

  #rememberFolder(path) {
    quiet(EngineState.update(this.box, state => EngineState.remember(state, path)).then(() => this.#refreshFolders()));
  }

  /**
   * Folders this box has worked in before, newest first, without the current one.
   * Kept up to date from the box's settings (whenever recents are loaded or the folder changes).
   * @returns {string[]}
   */
  get otherFolders() { return this.#recentFolders.filter(path => path !== this.folder); }

  async #refreshFolders() {
    this.#foldersTicket += 1;
    const ticket = this.#foldersTicket;
    try {
      const recent = (await EngineState.load(this.box)).recentFolders ?? [];
      const known = await EngineRuntime.folders(this.box, recent);
      if (ticket !== this.#foldersTicket) return;
      const there = recent.filter(path => known.get(path)?.exists === true);
      if (!same(there, this.#recentFolders)) {
        this.#recentFolders = there;
        this.emit();
      }
    } catch { /* the list stays as it was */ }
  }

  // MARK: Talking

  /**
   * @param {string} text
   * @param {AttachmentShape[]} attachments
   * @returns {Promise<void>} settled once the message has been handed to the engine, or dropped
   */
  send(text, attachments = []) {
    if (!this.#ready) {
      return new Promise(resolve => { this.#later.push(() => resolve(this.send(text, attachments))); });
    }
    const clean = trim(text ?? "");
    if ((clean === "" && attachments.length === 0) || this.folder === null) return Promise.resolve();
    if (attachments.length === 0 && ["/new", "/clear"].includes(clean.toLowerCase())) {
      // Starting over is GBox's job: the engine alone would leave the old conversation on screen.
      this.newConversation();
      return Promise.resolve();
    }
    if (this.box.kind === "codex") return this.codexSend(clean, attachments);
    if (!this.process) this.start();
    if (!this.process) return Promise.resolve();
    this.failure = null;

    // Pictures go to Claude as pictures; other files as paths it can open.
    const files = attachments.filter(attachment => !Attachment.isImage(attachment));
    const finish = paths => {
      let body = clean;
      if (paths.length > 0) {
        body += (body === "" ? "" : "\n\n") + "Attached files:\n" + paths.map(path => `- ${path}`).join("\n");
      }
      const blocks = [];
      for (const attachment of attachments) {
        if (typeof attachment.imageData !== "string" || typeof attachment.mediaType !== "string") continue;
        blocks.push({ type: "image", source: { type: "base64", media_type: attachment.mediaType, data: attachment.imageData } });
      }
      if (body !== "") blocks.push({ type: "text", text: body });
      if (attachments.length > 0) {
        this.appendSent({ id: this.nextID("a"), kind: "media",
                          media: attachments.map(attachment => ({ id: uuid(), name: attachment.name, thumbnail: attachment.thumbnail ?? null })) });
      }
      if (clean !== "") this.appendSent({ id: this.nextID("u"), kind: "user", text: clean });
      this.busy = true;
      if (this.turnStarted === null) this.turnStarted = clock.now();
      this.lastTurnSeconds = null;
      this.process.send({ type: "user", session_id: this.sessionID ?? "", parent_tool_use_id: null,
                          message: { role: "user", content: blocks } });
      this.emit();
    };
    const direct = () => files.map(file => file.path).filter(path => typeof path === "string");
    // In Chat an attached file is first copied into the box by the core, and that is waited for.
    const prepare = this.mode === "chat" && files.some(file => file.path)
      ? async () => (await Promise.all(files.map(file => this.placed(file)))).filter(path => typeof path === "string")
      : null;
    this.emit();
    return this.inOrder(prepare, paths => finish(paths ?? direct()));
  }

  /**
   * Runs the rest of a send. With nothing to wait for and nothing ahead of it, at once, exactly as the Swift
   * does. Otherwise after `prepare` (the core placing files) and after every message sent before it, so
   * messages reach the engine in the order they were sent. A message whose conversation was stopped or
   * cleared while it waited is dropped.
   * @param {(() => Promise<*>)|null} prepare
   * @param {(prepared: *) => void} finish
   * @returns {Promise<void>}
   */
  inOrder(prepare, finish) {
    if (prepare === null && this.#queued === 0) {
      finish(null);
      return Promise.resolve();
    }
    const epoch = this.#epoch;
    this.#queued += 1;
    const mine = this.#outbox.then(async () => {
      let prepared = null;
      try {
        prepared = prepare === null ? null : await prepare();
      } finally {
        this.#queued -= 1;
      }
      if (epoch !== this.#epoch) return;
      // The engine may have gone in the meantime: it is started again, as a send always does.
      if (!this.process) this.start();
      if (!this.process) return;
      this.failure = null;
      finish(prepared);
    });
    this.#outbox = mine.then(undefined, () => {});
    return this.#outbox;
  }

  /**
   * Where Claude should read an attached file from. In Chat it is copied into the box's own
   * chat folder, so Claude can open it without reaching outside the box.
   * @param {AttachmentShape} attachment
   * @returns {Promise<string|null>}
   */
  async placed(attachment) {
    if (typeof attachment.path !== "string" || attachment.path === "") return null;
    if (this.mode !== "chat") return attachment.path;
    try {
      // The core copies it (a folder, or a file over 100 MB, or a copy that fails, keeps its own path).
      const path = await call("engine.placed", { box: this.box.id, path: attachment.path });
      return typeof path === "string" && path !== "" ? path : attachment.path;
    } catch {
      return attachment.path;
    }
  }

  // MARK: Slash commands and file mentions

  /**
   * The commands to offer while a message starts with "/", best match first.
   * @returns {SlashCommand[]}
   */
  commandMatches(draft) {
    if (!draft.startsWith("/") || draft.includes(" ") || draft.includes("\n")) return [];
    const query = draft.slice(1).toLowerCase();
    const all = [{ name: "new", detail: this.mode === "chat" ? "Start a new chat" : "Start a new session", hint: "" },
                 ...this.commands];
    if (query === "") return all;
    return [...all.filter(command => command.name.toLowerCase().startsWith(query)),
            ...all.filter(command => !command.name.toLowerCase().startsWith(query) && command.name.toLowerCase().includes(query))];
  }

  /**
   * Asks the engine for files in the working folder that match what was typed after "@".
   * @returns {Promise<string[]>}
   */
  suggestFiles(query) {
    if (this.box.kind === "codex") return this.codexSuggestFiles(query);
    if (!this.process) return Promise.resolve([]);
    return new Promise(resolve => {
      const id = this.nextID("files");
      this.fileWaiters.set(id, resolve);
      this.process.send({ type: "control_request", request_id: id, request: { subtype: "file_suggestions", query } });
    });
  }

  interrupt() {
    if (!this.busy) return;
    if (this.box.kind === "codex") { this.codexInterrupt(); return; }
    this.process?.send({ type: "control_request", request_id: this.nextID("int"), request: { subtype: "interrupt" } });
  }

  /** @param {string|null} value */
  chooseModel(value) {
    this.chosenModel = value ?? null;
    this.emit();
    if (value === null || value === undefined) return;
    if (this.box.kind === "codex") { this.codexChoseModel(value); return; }
    this.process?.send({ type: "control_request", request_id: this.nextID("model"), request: { subtype: "set_model", model: value } });
    this.#askState();
  }

  /** @param {string} value */
  chooseEffort(value) {
    this.chosenEffort = value;
    this.effort = value;
    this.emit();
    // Codex takes the effort with the next message.
    if (this.box.kind === "codex") return;
    this.process?.send({ type: "control_request", request_id: this.nextID("effort"),
                         request: { subtype: "apply_flag_settings", settings: { effortLevel: value } } });
  }

  /**
   * The models to offer, one per real model, named the way people say them.
   * @returns {ModelChoice[]}
   */
  get modelMenu() {
    const seen = new Set();
    const out = [];
    for (const choice of this.models) {
      if (choice.value === "default") continue;
      const key = choice.resolved ?? choice.value;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = { ...choice };
      if (choice.resolved !== null && choice.resolved !== undefined) entry.name = ToolText.modelName(choice.resolved);
      out.push(entry);
    }
    return out.length === 0 ? this.models : out;
  }

  /** @param {ModelChoice} choice */
  isCurrent(choice) {
    if (this.model !== null && choice.resolved !== null && choice.resolved !== undefined) return choice.resolved === this.model;
    return choice.value === (this.chosenModel ?? this.model);
  }

  get currentModelName() {
    if (this.box.kind === "codex") {
      const current = this.chosenModel ?? this.model;
      return this.models.find(choice => choice.value === current)?.name ?? current ?? "Model";
    }
    if (this.model !== null) return ToolText.modelName(this.model);
    if (this.chosenModel !== null) {
      const match = this.models.find(choice => choice.value === this.chosenModel);
      if (match) return match.resolved !== null && match.resolved !== undefined ? ToolText.modelName(match.resolved) : match.name;
    }
    const first = this.models[0]?.resolved;
    return first !== null && first !== undefined ? ToolText.modelName(first) : "Model";
  }

  /** @returns {string[]} */
  get effortLevels() {
    return (this.models.find(choice => this.isCurrent(choice)) ?? this.models[0])?.efforts ?? [];
  }

  /** @param {string} value */
  choosePermissionMode(value) {
    this.permissionMode = value;
    this.emit();
    // Codex takes the new limits with the next message.
    if (this.box.kind === "codex") return;
    this.process?.send({ type: "control_request", request_id: this.nextID("mode"), request: { subtype: "set_permission_mode", mode: value } });
  }

  /**
   * @param {PermissionAsk} ask
   * @param {{always?: boolean, answers?: Object<string,string>|null}} how  `answers` maps each question's text to what was picked
   */
  allow(ask, { always = false, answers = null } = {}) {
    if (this.box.kind === "codex") { this.codexAnswer(ask, true, always, answers); return; }
    const input = { ...ask.input };
    if (answers !== null && answers !== undefined) input.answers = answers;
    const payload = { behavior: "allow", updatedInput: input };
    if (always && ask.suggestions.length > 0) payload.updatedPermissions = ask.suggestions;
    this.#answer(ask, payload);
  }

  /** @param {PermissionAsk} ask */
  deny(ask) {
    if (this.box.kind === "codex") { this.codexAnswer(ask, false, false, null); return; }
    this.#answer(ask, { behavior: "deny", message: "The user declined this." });
  }

  #answer(ask, payload) {
    this.process?.send({ type: "control_response", response: { subtype: "success", request_id: ask.id, response: payload } });
    this.asks = this.asks.filter(other => other.id !== ask.id);
    this.emit();
  }

  nextID(prefixText) {
    this.#counter += 1;
    return `gbox-${prefixText}-${this.#counter}`;
  }

  // MARK: Messages from the engine

  handle(message) {
    switch (str(message.type)) {
      case "control_response":
        this.#controlResponse(dict(message.response) ?? {});
        break;
      case "control_request":
        this.#controlRequest(message);
        break;
      case "control_cancel_request": {
        const id = str(message.request_id);
        if (id !== null) this.asks = this.asks.filter(ask => ask.id !== id);
        break;
      }
      case "system":
        this.#system(message);
        break;
      case "stream_event":
        if (!absent(message.parent_tool_use_id)) return;
        this.#stream(dict(message.event) ?? {});
        break;
      case "assistant":
        if (!absent(message.parent_tool_use_id)) return;
        this.#assistant(message);
        break;
      case "user":
        if (!absent(message.parent_tool_use_id)) return;
        this.#toolResults(dict(message.message) ?? {});
        break;
      case "result":
        this.#result(message);
        break;
      default:
        break;
    }
    this.emit();
  }

  #controlResponse(response) {
    const payload = dict(response.response) ?? {};
    const id = str(response.request_id);
    if (id !== null && this.fileWaiters.has(id)) {
      const waiter = this.fileWaiters.get(id);
      this.fileWaiters.delete(id);
      waiter((dicts(payload.suggestions) ?? []).map(entry => str(entry.path)).filter(path => path !== null));
    }
    const commands = dicts(payload.commands);
    if (commands !== null) {
      const parsed = [];
      for (const entry of commands) {
        const name = str(entry.name);
        if (name === null || name.startsWith("_") || EngineSession.#hiddenCommands.has(name)) continue;
        let detail = str(entry.description) ?? "";
        const ending = str(entry.descriptionEnding);
        if (ending !== null && detail.endsWith(ending)) detail = detail.slice(0, detail.length - ending.length);
        parsed.push({ name, detail, hint: str(entry.argumentHint) ?? "" });
      }
      this.commands = parsed;
    }
    const models = dicts(payload.models);
    if (models !== null) {
      const parsed = [];
      for (const entry of models) {
        const value = str(entry.value);
        if (value === null) continue;
        parsed.push({ value, name: str(entry.displayName) ?? value, resolved: str(entry.resolvedModel),
                      detail: str(entry.description) ?? "", efforts: strings(entry.supportedEffortLevels) ?? [],
                      standardEffort: null });
      }
      if (parsed.length > 0) this.models = parsed;
    }
    const servers = dicts(payload.mcpServers !== undefined ? payload.mcpServers : payload.mcp_servers);
    if (servers !== null) this.#setServers(servers);
    const model = str(payload.model);
    if (model !== null) this.model = model;
    const mode = str(payload.mode);
    if (mode !== null && EngineSession.modes.includes(mode)) this.permissionMode = mode;
    const applied = dict(payload.applied);
    if (applied !== null) {
      const appliedModel = str(applied.model);
      if (appliedModel !== null) this.model = appliedModel;
      // An effort picked here was already sent to the engine; an older answer must not undo it.
      const appliedEffort = str(applied.effort);
      if (appliedEffort !== null) this.effort = this.chosenEffort ?? appliedEffort;
    }
    if (payload.rate_limits_available !== undefined) {
      const type = str(payload.subscription_type);
      this.plan = type === null ? null : capitalized(type);
      const parsed = UsageLimit.parse(dict(payload.rate_limits) ?? {});
      if (!same(parsed, this.limits)) this.limits = parsed;
    }
    const total = num(payload.totalTokens), most = num(payload.maxTokens);
    if (total !== null && most !== null && most > 0) this.contextUsed = Math.min(1, total / most);
  }

  #setServers(list) {
    const parsed = [];
    for (const entry of list) {
      const name = str(entry.name);
      if (name === null) continue;
      parsed.push({ name, status: str(entry.status) ?? "saved" });
    }
    if (!same(parsed, this.servers)) this.servers = parsed;
  }

  #controlRequest(message) {
    const id = str(message.request_id), request = dict(message.request);
    if (id === null || request === null) return;
    if (str(request.subtype) !== "can_use_tool") {
      this.process?.send({ type: "control_response", response: { subtype: "error", request_id: id, error: "Not supported by GBox" } });
      return;
    }
    const name = str(request.tool_name) ?? "a tool";
    const input = dict(request.input) ?? {};
    let questions = [];
    const list = dicts(input.questions);
    if (name === "AskUserQuestion" && list !== null) {
      questions = list.map((entry, index) => ({
        id: index, text: str(entry.question) ?? "", header: str(entry.header) ?? "",
        options: (dicts(entry.options) ?? []).map(option => ({ label: str(option.label) ?? "", detail: str(option.description) ?? "" })),
        multi: bool(entry.multiSelect) ?? false, key: null,
      }));
    }
    const title = str(request.display_name) ?? ToolText.title(name).text;
    const described = str(request.description) ?? "";
    const named = ["command", "file_path", "url", "pattern"].map(key => str(input[key])).find(value => value !== null);
    const detail = named ?? (described === "" ? ToolText.pretty(input) : described);
    this.asks = [...this.asks, { id, toolName: name, title: ToolText.title(title).text, detail, input,
                                 suggestions: array(request.permission_suggestions) ?? [], questions, headline: null }];
  }

  #system(message) {
    switch (str(message.subtype)) {
      case "init": {
        this.sessionID = str(message.session_id) ?? this.sessionID;
        this.model = str(message.model) ?? this.model;
        const mode = str(message.permissionMode);
        if (mode !== null && EngineSession.modes.includes(mode)) this.permissionMode = mode;
        const servers = dicts(message.mcp_servers);
        if (servers !== null) this.#setServers(servers);
        break;
      }
      case "status": {
        const mode = str(message.permissionMode);
        if (mode !== null && EngineSession.modes.includes(mode) && mode !== this.permissionMode) this.permissionMode = mode;
        break;
      }
      case "compact_boundary":
        this.appendItem({ id: this.nextID("n"), kind: "notice", text: summarised, isError: false });
        break;
      default:
        break;
    }
  }

  #stream(event) {
    switch (str(event.type)) {
      case "message_start":
        this.#streamMessageID = str(dict(event.message)?.id) ?? this.nextID("m");
        this.#blockItem = new Map();
        this.#unsettled = new Map();
        break;
      case "content_block_start": {
        const index = int(event.index), block = dict(event.content_block);
        if (index === null || block === null) return;
        switch (str(block.type)) {
          case "text":
            this.#blockItem.set(index, this.#appendStreamed("text", { kind: "assistant", text: str(block.text) ?? "" }));
            break;
          case "thinking":
            this.#blockItem.set(index, this.#appendStreamed("thinking", { kind: "thinking", text: str(block.thinking) ?? "" }));
            break;
          case "tool_use": {
            const id = str(block.id), name = str(block.name);
            if (id === null || name === null) return;
            this.#blockItem.set(index, id);
            this.#partialInput.set(id, "");
            this.#upsertTool(id, name, null);
            break;
          }
          default:
            break;
        }
        break;
      }
      case "content_block_delta": {
        const index = int(event.index);
        const id = index === null ? undefined : this.#blockItem.get(index);
        const delta = dict(event.delta);
        if (id === undefined || delta === null) return;
        const at = this.indexOfItem(id);
        if (at < 0) return;
        const item = this.items[at], type = str(delta.type);
        if (type === "text_delta" && item.kind === "assistant") {
          this.setItem(at, { ...item, text: item.text + (str(delta.text) ?? "") });
        } else if (type === "thinking_delta" && item.kind === "thinking") {
          this.setItem(at, { ...item, text: item.text + (str(delta.thinking) ?? "") });
        } else if (type === "input_json_delta" && item.kind === "tool") {
          const json = (this.#partialInput.get(id) ?? "") + (str(delta.partial_json) ?? "");
          this.#partialInput.set(id, json);
          this.setItem(at, { ...item, tool: { ...item.tool, summary: ToolText.oneLine(json, 120) } });
        }
        break;
      }
      default:
        break;
    }
  }

  #appendStreamed(kind, value) {
    const id = this.nextID("s");
    if (!this.#unsettled.has(kind)) this.#unsettled.set(kind, []);
    this.#unsettled.get(kind).push(id);
    this.appendItem({ id, ...value });
    return id;
  }

  /** A finished piece of Claude's reply. It replaces what was streamed for it, or is added if nothing was. */
  #assistant(message) {
    const body = dict(message.message) ?? {};
    const failed = str(message.error);
    for (const block of dicts(body.content) ?? []) {
      switch (str(block.type)) {
        case "text": {
          const text = str(block.text) ?? "";
          if (failed !== null) {
            if (failed === "authentication_failed") this.onSignedOut?.();
            this.appendItem({ id: this.nextID("n"), kind: "notice", text, isError: true });
          } else {
            this.#settleStreamed("text", { kind: "assistant", text });
          }
          break;
        }
        case "thinking":
          this.#settleStreamed("thinking", { kind: "thinking", text: str(block.thinking) ?? "" });
          break;
        case "tool_use": {
          const id = str(block.id), name = str(block.name);
          if (id === null || name === null) continue;
          this.#upsertTool(id, name, dict(block.input) ?? {});
          break;
        }
        default:
          break;
      }
    }
  }

  /** Finished pieces arrive in the order they were streamed, so the oldest unsettled one is theirs. */
  #settleStreamed(kind, value) {
    const id = this.#unsettled.get(kind)?.[0];
    const at = id === undefined ? -1 : this.indexOfItem(id);
    if (at >= 0) {
      this.#unsettled.get(kind).shift();
      this.setItem(at, { id, ...value });
    } else {
      this.appendItem({ id: this.nextID("f"), ...value });
    }
  }

  #upsertTool(id, name, input) {
    if (ToolText.taskTools.has(name)) {
      // Claude's own task list is shown as a checklist, not as tool calls.
      if (input !== null && !this.#seenTaskCalls.has(id)) {
        this.#seenTaskCalls.add(id);
        this.steps = ToolText.steps(this.steps, name, input);
      }
      return;
    }
    const title = ToolText.title(name);
    const at = this.indexOfItem(id);
    if (at >= 0 && this.items[at].kind === "tool") {
      const tool = { ...this.items[at].tool };
      if (input !== null) {
        tool.summary = ToolText.summary(name, input);
        tool.input = ToolText.pretty(input);
        Object.assign(tool, ToolText.edit(name, input));
      }
      this.setItem(at, { ...this.items[at], tool });
    } else {
      const tool = toolCall({ name, title: title.text, summary: input !== null ? ToolText.summary(name, input) : "",
                              input: input !== null ? ToolText.pretty(input) : "", isMCP: title.isMCP });
      if (input !== null) Object.assign(tool, ToolText.edit(name, input));
      this.appendItem({ id, kind: "tool", tool });
    }
  }

  #toolResults(body) {
    for (const block of dicts(body.content) ?? []) {
      if (str(block.type) !== "tool_result") continue;
      const id = str(block.tool_use_id);
      const at = id === null ? -1 : this.indexOfItem(id);
      if (at < 0 || this.items[at].kind !== "tool") continue;
      const tool = { ...this.items[at].tool };
      tool.result = prefix(ToolText.resultText(block.content), 6000);
      // Pictures in the result are kept in the box's temp space by the core, and show once it has them.
      tool.pictures = [];
      tool.isError = bool(block.is_error) ?? false;
      tool.running = false;
      this.setItem(at, { ...this.items[at], tool });
      this.forgetPictures(id);
      const files = ResultPictures.files(block.content, id);
      if (files.length > 0) {
        this.keepPictures(id, files, false, (row, answers) =>
          row.kind === "tool" ? { ...row, tool: { ...row.tool, pictures: ResultPictures.paths(answers) } } : null);
      }
    }
  }

  /**
   * Has the core keep a row's pictures, then gives the row the result. If the row has been replaced or the
   * conversation cleared by then, the answer is let go.
   */
  keepPictures(rowID, files, known, apply) {
    const ticket = {};
    this.#pictureTickets.set(rowID, ticket);
    quiet(ResultPictures.keep(this.box, files, { known }).then(answers => {
      if (this.#pictureTickets.get(rowID) !== ticket) return;
      this.#pictureTickets.delete(rowID);
      const at = this.indexOfItem(rowID);
      if (at < 0) return;
      const next = apply(this.items[at], answers);
      if (next) {
        this.setItem(at, next);
        this.emit();
      }
    }));
  }

  /** @param {import("./codex.js").PictureJobs} pictures */
  keepAll(pictures) {
    for (const job of pictures.jobs) this.keepPictures(job.row, job.files, job.known, job.apply);
  }

  forgetPictures(rowID) { this.#pictureTickets.delete(rowID); }

  #result(message) {
    this.busy = false;
    if (this.turnStarted !== null) this.lastTurnSeconds = Math.max(1, Math.round((clock.now() - this.turnStarted) / 1000));
    this.turnStarted = null;
    this.finishRunningTools();
    this.#unsettled = new Map();
    this.#askState();
    this.sessionID = str(message.session_id) ?? this.sessionID;
    if (str(message.api_error) === "no_credential") {
      this.onSignedOut?.();
      return;
    }
    this.hasTurns = true;
    const text = str(message.result);
    if (bool(message.is_error) === true && text !== null && text !== ""
        && !this.items.some(item => item.kind === "notice" && item.text === text && item.isError === true)) {
      this.appendItem({ id: this.nextID("n"), kind: "notice", text, isError: true });
    }
    this.loadRecents();
  }

  finishRunningTools() {
    if (!this.items.some(item => item.kind === "tool" && item.tool.running)) return;
    this.items = this.items.map(item =>
      item.kind === "tool" && item.tool.running ? { ...item, tool: { ...item.tool, running: false } } : item);
    this.emit();
  }

  // MARK: Earlier conversations

  /** Chat lists this box's chats. Code lists every session in this box, whichever folder it works in. */
  loadRecents() {
    if (!this.#ready) { this.#later.push(() => this.loadRecents()); return; }
    if (this.mode === "code") this.#refreshFolders();
    if (this.box.kind === "codex") { this.codexLoadRecents(); return; }
    const ticket = this.recentsTicket();
    const found = this.mode === "chat"
      ? Transcripts.recent(this.box, this.folder)
      : Transcripts.recent(this.box, null, 80);
    quiet(found.then(list => this.setRecents(list, ticket)));
  }

  /** Marks a fresh look at the past conversations; an older look that answers later is ignored. */
  recentsTicket() {
    this.#recentsTicket += 1;
    return this.#recentsTicket;
  }

  setRecents(found, ticket) {
    if (ticket !== this.#recentsTicket || same(this.recents, found)) return;
    this.recents = found;
    this.emit();
  }

  /**
   * Something was imported into this box: list it, and start in its folder if none was picked yet.
   * @returns {Promise<void>}
   */
  async importsChanged() {
    if (this.mode !== "code") return;
    await this.ready;
    if (this.folder === null) {
      const saved = (await EngineState.load(this.box)).codeFolder;
      if (saved !== null && await EngineRuntime.exists(this.box, saved) && this.folder === null) {
        this.folder = saved;
        this.emit();
      }
    }
    this.loadRecents();
  }

  /**
   * Reopens one past session of this box, in its own folder. Falls back to just opening the folder.
   * @returns {Promise<void>}
   */
  async reopen(id, path) {
    if (this.mode !== "code") return;
    await this.ready;
    let summary = null;
    try {
      summary = (await Transcripts.recent(this.box, path, 200)).find(entry => entry.id === id) ?? null;
    } catch { summary = null; }
    if (summary !== null) {
      this.resume(summary);
      this.loadRecents();
    } else {
      this.setFolder(path);
    }
  }

  /** @param {SessionSummary} summary */
  resume(summary) {
    if (!this.#ready) { this.#later.push(() => this.resume(summary)); return; }
    this.reset();
    // A session reopens in the folder it works in.
    if (this.mode === "code" && summary.folder !== null && summary.folder !== undefined && summary.folder !== this.folder) {
      this.folder = summary.folder;
      this.#rememberFolder(summary.folder);
    }
    // Codex hands a conversation's history back when it is reopened.
    if (this.box.kind !== "codex") {
      // The Mac app reads the saved conversation before it goes on. Here the core reads it, so it arrives a
      // moment later and is put in front of anything that has appeared since.
      const ticket = this.#resumeTicket;
      quiet(Transcripts.items(this.box, summary.file, 24_000_000, true).then(history => {
        if (ticket !== this.#resumeTicket) return;
        this.items = [...history, ...this.items];
        this.emit();
      }));
    }
    this.resumedTitle = summary.title;
    this.sessionID = summary.id;
    this.resumeID = summary.id;
    this.hasTurns = true;
    this.start();
    this.emit();
  }
}

installCodexSession(EngineSession);
