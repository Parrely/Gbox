// Engine.swift: EngineHub (every box's engines) and KnownMCP.
import { call, on } from "../bridge.js";
import { quiet } from "./clock.js";
import { EngineAuth } from "./auth.js";
import { str } from "./json.js";
import { EngineRuntime } from "./runtime.js";
import { EngineSession } from "./session.js";
import { ToolText } from "./text.js";

/** @typedef {import("../types.js").Box} Box */
/** @typedef {import("../types.js").EngineMode} Mode */

export class EngineHub {
  /** @type {Map<string, EngineSession>} */ #sessions = new Map();
  /** @type {Map<string, EngineAuth>} */ #auths = new Map();
  /** Called when a box's engine becomes signed in, with the account's name. @type {((id: string, name: string|null) => void)|null} */
  onAccount = null;

  constructor() {
    // BoxStore closes a box's engines when it locks or deletes the box (the core has already stopped the
    // processes). The store's state names every box that is there and open, so a box of ours that is no
    // longer named, or is named as locked, is closed here.
    on("store", state => {
      if (!state || !Array.isArray(state.boxes)) return;
      const open = new Set(state.boxes.filter(box => box && !box.locked).map(box => box.id));
      for (const id of this.#held()) if (!open.has(id)) this.close(id);
    });
  }

  #held() {
    const ids = new Set(this.#auths.keys());
    for (const session of this.#sessions.values()) ids.add(session.box.id);
    return ids;
  }

  /**
   * @param {Box} box
   * @param {Mode} mode
   * @returns {EngineSession}
   */
  session(box, mode) {
    const key = `${box.id}|${mode}`;
    const existing = this.#sessions.get(key);
    if (existing) return existing;
    const session = new EngineSession(box, mode);
    const auth = this.auth(box);
    session.onSignedOut = () => auth.markSignedOut();
    this.#sessions.set(key, session);
    return session;
  }

  /**
   * @param {Box} box
   * @returns {EngineAuth}
   */
  auth(box) {
    const existing = this.#auths.get(box.id);
    if (existing) return existing;
    const auth = new EngineAuth(box);
    const id = box.id;
    auth.onAccount = name => {
      // BoxStore.engineSignedIn: the core notes which account the box now holds.
      quiet(call("store.engineSignedIn", { id, name: name ?? null }));
      this.onAccount?.(id, name ?? null);
    };
    this.#auths.set(box.id, auth);
    return auth;
  }

  #live(id) {
    return [...this.#sessions].filter(([key]) => key.startsWith(id + "|")).map(([, session]) => session);
  }

  /** Stops a box's engines and drops what they had on screen and in memory. */
  close(id) {
    for (const [key, session] of [...this.#sessions]) {
      if (!key.startsWith(id + "|")) continue;
      session.reset();
      this.#sessions.delete(key);
    }
    this.#auths.get(id)?.cancelSignIn();
    this.#auths.delete(id);
  }

  closeAll() {
    for (const session of this.#sessions.values()) session.stop();
    for (const auth of this.#auths.values()) auth.cancelSignIn();
  }

  /** After a sign-in or MCP change: restart the box's engines so they pick it up. */
  restart(id) {
    for (const session of this.#live(id)) session.restart();
  }

  stop(id) {
    for (const session of this.#live(id)) session.reset();
  }

  /**
   * Adds an MCP server to this box's engine (both Chat and Code use it).
   * @param {Box} box
   * @param {string} name
   * @param {string[]} command
   * @returns {Promise<string|null>} what went wrong, or null
   */
  async addMCP(box, name, command) {
    if (!Array.isArray(command) || command.length === 0) return "Enter the command that starts the server.";
    const scope = box.kind === "codex" ? [] : ["--scope", "user"];
    const result = await EngineRuntime.run(box, ["mcp", "add", ...scope, name, "--", ...command]);
    if (result.status === 0) this.restart(box.id);
    return result.status === 0 ? null : ToolText.oneLine(result.output === "" ? "Couldn't add the server." : result.output, 200);
  }

  /**
   * @param {Box} box
   * @param {string} name
   * @returns {Promise<void>}
   */
  async removeMCP(box, name) {
    await EngineRuntime.run(box, ["mcp", "remove", ...(box.kind === "codex" ? [] : ["--scope", "user"]), name]);
    this.restart(box.id);
  }
}

/** MCP servers found on this computer that a box can add in one click. */
export const KnownMCP = {
  /**
   * @returns {Promise<{name:string, label:string, command:string[], id:string}[]>}
   */
  async available() {
    const out = [];
    let roblox = null;
    // The core looks for Roblox Studio's own MCP server (bridge/engine.md, `engine.robloxStudioMCP`).
    try { roblox = str(await call("engine.robloxStudioMCP", {})); } catch { roblox = null; }
    if (roblox !== null && roblox !== "") out.push({ name: "Roblox_Studio", label: "Roblox Studio", command: [roblox], id: "Roblox_Studio" });
    return out;
  },

  /** Splits a typed command line into arguments, honouring quotes. */
  split(line) {
    const out = [];
    let current = "";
    let quote = null;
    let started = false;
    for (const character of line) {
      if (quote !== null) {
        if (character === quote) quote = null; else current += character;
      } else if (character === "\"" || character === "'") {
        quote = character;
        started = true;
      } else if (character === " " || character === "\t") {
        if (started || current !== "") { out.push(current); current = ""; started = false; }
      } else {
        current += character;
      }
    }
    if (started || current !== "") out.push(current);
    return out;
  },
};

export const hub = new EngineHub();
