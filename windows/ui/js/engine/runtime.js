// Engine.swift: EngineRuntime, EngineProcess and EngineState, as the interface sees them.
//
// On the Mac these find the engine, build its environment and run it. Here the core does all of that
// (windows/bridge/README.md and engine.md): it alone knows where a box's folders are and what a box's engine
// may inherit, and the interface never passes an environment or a binary. What is left on this side is the
// shape of the conversation with a running engine: start it, send it JSON lines, hear its lines and its end.
import { call, on } from "../bridge.js";
import { quiet } from "./clock.js";
import { bool, dict, str, strings } from "./json.js";

/** @typedef {import("../types.js").Box} Box */
/** @typedef {import("../types.js").EngineState} EngineStateShape */

/**
 * Hands the core's events to whoever owns the process (or sign-in) they are about.
 * An event can overtake the answer that names its process, so one that nobody owns yet is kept for a moment.
 */
export class Router {
  #owners = new Map();
  #early = new Map();

  claim(key, handler) {
    this.#owners.set(key, handler);
    const waiting = this.#early.get(key);
    if (waiting) {
      this.#early.delete(key);
      for (const event of waiting) handler(event);
    }
  }

  release(key) {
    this.#owners.delete(key);
    this.#early.delete(key);
  }

  deliver(key, event) {
    const handler = this.#owners.get(key);
    if (handler) { handler(event); return; }
    if (!this.#early.has(key)) {
      // Only ever a handful: events for something already stopped are simply forgotten.
      if (this.#early.size >= 32) this.#early.delete(this.#early.keys().next().value);
      this.#early.set(key, []);
    }
    const waiting = this.#early.get(key);
    if (waiting.length < 256) waiting.push(event);
  }
}

const processes = new Router();
on("engine.message", data => { if (data) processes.deliver(data.process, { message: data.message }); });
on("engine.exit", data => { if (data) processes.deliver(data.process, { exit: data }); });

// MARK: Where the engine lives and how it is started

const chatHomes = new Map();   // box id -> Promise<path>

export const EngineRuntime = {
  /**
   * The engine behind a box's Chat and Code: Claude Code, or Codex. A path, or null when none is installed.
   * @param {Box} box
   * @returns {Promise<string|null>}
   */
  async binary(box) {
    try { return str(await call("engine.binary", { box: box.id })); } catch { return null; }
  },

  /**
   * Runs a short engine command (auth status, mcp add…) and returns its output.
   * For a Codex box the core puts CodexRuntime.storeFlags in front, as the Mac app does.
   * @param {Box} box
   * @param {string[]} args
   * @returns {Promise<{status:number, output:string}>}
   */
  async run(box, args) {
    try {
      const result = dict(await call("engine.run", { box: box.id, arguments: args })) ?? {};
      return { status: typeof result.status === "number" ? result.status : 126, output: str(result.output) ?? "" };
    } catch (error) {
      // The Mac app answers 126 with the reason when the command could not be run at all.
      return { status: 126, output: String(error?.message ?? error) };
    }
  },

  /** @param {Box} box */
  async prepareFolders(box) {
    try { await call("engine.prepareFolders", { box: box.id }); } catch { /* the next call says why */ }
  },

  /**
   * Paths.chatHome(box): the private scratch folder the built-in Chat runs in. It never changes for a box.
   * @param {Box} box
   * @returns {Promise<string>}
   */
  chatHome(box) {
    if (!chatHomes.has(box.id)) {
      const asked = call("engine.chatHome", { box: box.id }).then(path => {
        if (typeof path !== "string" || path === "") throw new Error("This box's chat folder isn't available.");
        return path;
      });
      asked.then(undefined, () => chatHomes.delete(box.id));
      chatHomes.set(box.id, asked);
    }
    return chatHomes.get(box.id);
  },

  /**
   * For each path: where it really is once links are followed (URL.resolvingSymlinksInPath) and whether
   * anything is there (FileManager.fileExists). A path the core will not look at reads as not there.
   * @param {Box} box
   * @param {string[]} paths
   * @returns {Promise<Map<string, {resolved:string, exists:boolean}>>}
   */
  async folders(box, paths) {
    const out = new Map();
    const wanted = [...new Set(paths.filter(path => typeof path === "string"))];
    if (wanted.length === 0) return out;
    let answer = [];
    try { answer = await call("engine.folders", { box: box.id, paths: wanted }); } catch { answer = []; }
    for (const entry of Array.isArray(answer) ? answer : []) {
      if (dict(entry) && typeof entry.path === "string") {
        out.set(entry.path, { resolved: str(entry.resolved) ?? entry.path, exists: entry.exists === true });
      }
    }
    for (const path of wanted) if (!out.has(path)) out.set(path, { resolved: path, exists: false });
    return out;
  },

  /** FileManager.fileExists(atPath:) for one folder. */
  async exists(box, path) {
    return (await EngineRuntime.folders(box, [path])).get(path)?.exists === true;
  },
};

// MARK: One running engine

/**
 * An engine process (Claude Code, or Codex's app server) speaking JSON lines over pipes.
 * The process itself is the core's; this is the interface's handle on it.
 *
 * The Mac app starts a process in one step. Here that is a question to the core with the answer a moment
 * away, so a process counts as running from the moment it is asked for: what is sent in the meantime is kept
 * and goes out, in order, as soon as the core has it. If the core cannot start it, `onFailed` says why.
 */
export class EngineProcess {
  /** The reason given to `onFailed` when no engine is installed (EngineRuntime.binary found none). */
  static noEngine = "no-engine";

  /** @type {((message: Object) => void)|null} */ onMessage = null;
  /** @type {((status: number, tail: string) => void)|null} */ onExit = null;
  /** @type {((reason: string) => void)|null} */ onFailed = null;
  /** @type {(() => void)|null} */ onStarted = null;

  #id = null;
  #phase = "new";        // new, starting, running, ended
  #waiting = [];         // lines to send once the core has the process
  #sent = Promise.resolve();

  get isRunning() { return this.#phase === "starting" || this.#phase === "running"; }
  /** True once the core has really started it. */
  get confirmed() { return this.#phase === "running"; }

  /**
   * @param {{box: Box, arguments: string[], directory: string}} how
   * @returns {Promise<boolean>} whether it started
   */
  start({ box, arguments: args, directory }) {
    if (this.#phase !== "new") return Promise.resolve(this.#phase === "running");
    this.#phase = "starting";
    return this.#begin(box, args, directory);
  }

  async #begin(box, args, directory) {
    let id = null, reason = null;
    try {
      const binary = await call("engine.binary", { box: box.id });
      if (!binary) {
        reason = EngineProcess.noEngine;
      } else {
        await call("engine.prepareFolders", { box: box.id });
        const answer = await call("engine.start", { box: box.id, arguments: args, directory });
        id = str(dict(answer)?.process);
        if (id === null) reason = "The engine didn't start.";
      }
    } catch (error) {
      reason = String(error?.message ?? error);
    }
    if (reason !== null) {
      const stopped = this.#phase === "ended";
      this.#phase = "ended";
      this.#waiting = [];
      if (!stopped) this.onFailed?.(reason);
      return false;
    }
    if (this.#phase === "ended") {
      // Stopped while it was starting: it must not be left running with nobody listening.
      quiet(call("engine.stop", { process: id }));
      return false;
    }
    this.#id = id;
    this.#phase = "running";
    processes.claim(id, event => {
      if (event.exit) this.#exited(event.exit);
      else this.onMessage?.(event.message);
    });
    if (this.#phase !== "running") return false;   // it had already ended, and said so on being claimed
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const object of waiting) this.#write(object);
    this.onStarted?.();
    return true;
  }

  #exited(exit) {
    if (this.#phase === "ended") return;
    this.#phase = "ended";
    processes.release(this.#id);
    this.onExit?.(typeof exit.status === "number" ? exit.status : 1, str(exit.tail) ?? "");
  }

  // One line at a time, each after the one before has been written: the core may take calls side by side,
  // and an engine must never see two messages in the wrong order.
  #write(object) {
    const id = this.#id;
    this.#sent = this.#sent.then(() => call("engine.send", { process: id, object })).then(undefined, () => {});
  }

  /** Sends one JSON line. Nothing happens if the engine is not running. */
  send(object) {
    if (this.#phase === "starting") this.#waiting.push(object);
    else if (this.#phase === "running") this.#write(object);
  }

  stop() {
    this.onMessage = null;
    this.onExit = null;
    this.onFailed = null;
    this.onStarted = null;
    this.#waiting = [];
    if (this.#phase === "running") {
      processes.release(this.#id);
      const id = this.#id;
      // After whatever is still on its way to it, so nothing is written to a process that is gone.
      this.#sent = this.#sent.then(() => call("engine.stop", { process: id })).then(undefined, () => {});
    }
    this.#phase = "ended";
  }
}

// MARK: Small per-box settings

const writers = new Map();   // box id -> the last change still being written

/**
 * Small per-box settings for the built-in engine, kept inside the box (engine.json).
 * `{codeFolder, recentFolders, signedIn, account}`, each null when not set.
 */
export const EngineState = {
  /** @returns {EngineStateShape} */
  empty() { return { codeFolder: null, recentFolders: null, signedIn: null, account: null }; },

  /**
   * @param {Box} box
   * @returns {Promise<EngineStateShape>}
   */
  async load(box) {
    let raw = null;
    try { raw = dict(await call("engine.loadState", { box: box.id })); } catch { raw = null; }
    if (raw === null) return EngineState.empty();
    return { codeFolder: str(raw.codeFolder), recentFolders: strings(raw.recentFolders), signedIn: bool(raw.signedIn),
             account: str(raw.account) };
  },

  /**
   * @param {Box} box
   * @param {EngineStateShape} state
   */
  async save(box, state) {
    try { await call("engine.saveState", { box: box.id, state }); } catch { /* as the Mac app: a failed save is dropped */ }
  },

  /**
   * Loads, changes and saves in one step. The Mac app does this in a single breath on its main thread; here
   * each step is a call to the core, so changes to one box's settings wait for each other. Without that, a
   * folder being remembered and a sign-in being remembered at the same moment could undo one another.
   * @param {Box} box
   * @param {(state: EngineStateShape) => void} change
   * @returns {Promise<EngineStateShape>}
   */
  update(box, change) {
    const before = writers.get(box.id) ?? Promise.resolve();
    const mine = before.then(async () => {
      const state = await EngineState.load(box);
      change(state);
      await EngineState.save(box, state);
      return state;
    });
    const settled = mine.then(undefined, () => {});
    writers.set(box.id, settled);
    settled.then(() => { if (writers.get(box.id) === settled) writers.delete(box.id); });
    return mine;
  },

  /** The folder goes to the front of the box's recent folders, which keep the twelve newest. */
  remember(state, path) {
    state.codeFolder = path;
    state.recentFolders = [path, ...(state.recentFolders ?? []).filter(other => other !== path)].slice(0, 12);
  },
};
