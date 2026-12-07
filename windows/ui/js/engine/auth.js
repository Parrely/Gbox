// Engine.swift: EngineAuth, sign-in for a box's engine.
//
// The Codex half (CodexEngine.swift's extension) is in codex.js and joins this class at the bottom of the file.
//
// On the Mac the Claude sign-in runs `claude auth login --claudeai` itself, with BROWSER pointing at a small
// script that writes the page's address to a file the app watches. Here the core runs that command and tells
// the address in an event (bridge/engine.md, `engine.signIn`); what is done with the address is unchanged:
// only the suite's own sign-in pages are ever shown, and only in the box's own web view.
import { call, inApp, on } from "../bridge.js";
import { Observable } from "../lib.js";
import { quiet } from "./clock.js";
import { CodexRuntime, installCodexAuth } from "./codex.js";
import { dict, str } from "./json.js";
import { EngineRuntime, EngineState, Router } from "./runtime.js";
import { trim } from "./text.js";

/** @typedef {import("../types.js").Box} Box */
/** @typedef {import("../types.js").AuthState} AuthState */

const logins = new Router();
on("engine.signInURL", data => { if (data) logins.deliver(data.login, { url: data.url }); });
on("engine.signInExit", data => { if (data) logins.deliver(data.login, { exit: data }); });

function sameState(a, b) {
  return a.kind === b.kind && (a.kind !== "signedIn" || (a.name ?? null) === (b.name ?? null));
}

/**
 * The scheme and host of an address, read strictly. Null for anything that is not plainly
 * `scheme://[user@]host[:port]…`: an address two readers could understand differently is not one to open.
 */
function schemeAndHost(text) {
  if (typeof text !== "string") return null;
  // No blanks, no control characters, no backslashes: browsers read "\" as "/", Foundation does not.
  if (/[\x00-\x20\x7f-\xa0\\]/.test(text)) return null;
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(text);
  if (!match) return null;
  let host = match[2];
  const at = host.lastIndexOf("@");
  if (at >= 0) host = host.slice(at + 1);
  if (host.startsWith("[")) return null;                    // a numeric address is nobody's sign-in page
  const port = /^(.*):(\d*)$/.exec(host);
  if (port) host = port[1];
  // A host is letters, digits, dots and hyphens. Anything else (an escape, a second colon) is refused.
  if (host === "" || !/^[A-Za-z0-9.-]+$/.test(host)) return null;
  host = host.toLowerCase();
  if (typeof URL === "function") {
    // Where the browser's own reading is at hand, it has to agree.
    try {
      const parsed = new URL(text);
      if (parsed.hostname.toLowerCase() !== host || parsed.protocol !== match[1].toLowerCase() + ":") return null;
    } catch { return null; }
  }
  return { scheme: match[1], host };
}

export class EngineAuth extends Observable {
  /** @type {Box} */ box;
  /** @type {AuthState} */ #state = { kind: "checking" };
  /** The sign-in page, while one is open: lets you finish in your own browser if the page won't load here. @type {string|null} */
  signInURL = null;
  /** Why the last sign-in didn't go through, if the engine said. @type {string|null} */
  signInProblem = null;
  /** Called with the account's name whenever this box becomes signed in. @type {((name: string|null) => void)|null} */
  onAccount = null;
  /** The Claude sign-in in progress: the core's name for it. @type {string|null} */
  login = null;
  /** A Codex sign-in in progress (see codex.js). */
  codexLogin = null;
  /** @type {string|null} */ codexLoginID = null;
  /** True from the moment a sign-in is asked for until the core has its process (or could not start it). */
  signInStarting = false;
  #loginTicket = 0;
  /** Resolves once what was true last time has been read. @type {Promise<void>} */
  ready;

  /** True only in the stand-in (dev/mock-engine.js): lets the self-test's local sign-in page through. */
  static selfTest = false;

  /** @param {Box} box */
  constructor(box) {
    super();
    this.box = box;
    // Show what was true last time straight away; the check below corrects it if it changed.
    this.ready = EngineState.load(box).then(saved => {
      if (saved.signedIn === true && this.#state.kind === "checking") {
        // As in the Swift initialiser: nobody is told about an account that was already signed in.
        this.#state = { kind: "signedIn", name: saved.account ?? null };
        this.emit();
      }
    }, () => {});
    quiet(this.ready.then(() => this.refresh()));
  }

  /** @returns {AuthState} */
  get state() { return this.#state; }
  set state(next) {
    const old = this.#state;
    this.#state = next;
    if (next.kind === "signedIn" && !sameState(next, old)) this.onAccount?.(next.name ?? null);
    this.emit();
  }

  /** @param {AuthState} next */
  remember(next) {
    if (next.kind !== "signedIn" && next.kind !== "signedOut") return Promise.resolve();
    return EngineState.update(this.box, saved => {
      if (next.kind === "signedIn") { saved.signedIn = true; saved.account = next.name ?? null; }
      else { saved.signedIn = false; saved.account = null; }
    }).then(undefined, () => {});
  }

  get isSignedIn() { return this.#state.kind === "signedIn"; }

  /** @returns {Promise<void>} settled once the check has been made and taken in */
  async refresh() {
    if (this.#state.kind === "signingIn") return;
    const next = await EngineAuth.#status(this.box);
    if (this.#state.kind === "signingIn" || sameState(this.#state, next)) return;
    // Saved first, so whoever hears about the change reads the new state.
    await this.remember(next);
    if (this.#state.kind === "signingIn" || sameState(this.#state, next)) return;
    this.state = next;
  }

  /** @returns {Promise<AuthState>} */
  static async #status(box) {
    if (await EngineRuntime.binary(box) === null) return { kind: "noEngine" };
    await EngineRuntime.prepareFolders(box);
    if (box.kind === "codex") return CodexRuntime.status(box);
    const result = await EngineRuntime.run(box, ["auth", "status", "--json"]);
    const start = result.output.indexOf("{");
    if (start < 0) return { kind: "signedOut" };
    let object = null;
    try { object = dict(JSON.parse(result.output.slice(start))); } catch { object = null; }
    if (object === null || object.loggedIn !== true) return { kind: "signedOut" };
    return { kind: "signedIn", name: str(object.email) ?? str(object.orgName) };
  }

  markSignedOut() {
    if (this.#state.kind !== "signingIn") {
      this.state = { kind: "signedOut" };
      quiet(this.remember({ kind: "signedOut" }));
    }
  }

  /**
   * Starts the engine's sign-in. Its sign-in page is handed to `show` (the box's own web view)
   * instead of the computer's browser, so the account that signs in is this box's and no other.
   *
   * The promise settles with whether it worked. As on the Mac, where `done` is then never called, it does
   * not settle at all when a sign-in is already under way, when no engine is installed, or when the
   * sign-in is cancelled.
   * @param {{show: (url: string) => void}} how
   * @returns {Promise<boolean>}
   */
  signIn({ show }) {
    return new Promise(resolve => {
      if (this.#state.kind === "signingIn" || this.signInStarting) return;
      this.signInStarting = true;
      let settled = false;
      const done = ok => { if (!settled) { settled = true; resolve(ok); } };
      quiet(this.#signIn(show, done));
    });
  }

  async #signIn(show, done) {
    if (await EngineRuntime.binary(this.box) === null) { this.signInStarting = false; return; }
    await EngineRuntime.prepareFolders(this.box);
    if (!this.signInStarting) return;          // called off before it began
    this.signInProblem = null;
    this.emit();
    if (this.box.kind === "codex") { await this.codexSignIn(show, done); return; }

    this.#loginTicket += 1;
    const ticket = this.#loginTicket;
    let id = null;
    try {
      id = str(dict(await call("engine.signIn", { box: this.box.id }))?.login);
    } catch { id = null; }
    const cancelled = !this.signInStarting || ticket !== this.#loginTicket;
    this.signInStarting = false;
    if (id === null) { done(false); return; }
    if (cancelled) {
      // Called off (the box was closed) while the command was starting.
      quiet(call("engine.cancelSignIn", { login: id }));
      return;
    }
    this.login = id;
    this.state = { kind: "signingIn" };

    let shown = false;
    logins.claim(id, event => {
      if (this.login !== id) return;
      if (event.exit) {
        const ok = event.exit.status === 0;
        this.#finishLogin();
        this.state = { kind: "checking" };
        quiet(this.refresh());
        done(ok);
        return;
      }
      if (shown || typeof event.url !== "string") return;
      const url = trim(event.url);
      if (!EngineAuth.isSignInPage(url)) return;
      shown = true;
      show(url);
    });
  }

  /**
   * Only the suite's own sign-in pages are ever opened from the engine.
   * @param {string} url
   * @param {"claude"|"codex"} suite
   */
  static isSignInPage(url, suite = "claude") {
    const parts = schemeAndHost(url);
    if (parts === null) return false;
    if (EngineAuth.selfTest && !inApp && parts.scheme === "http" && parts.host === "localhost") return true;   // self-test only
    if (parts.scheme !== "https") return false;
    const own = suite === "codex" ? ["openai.com", "chatgpt.com"] : ["claude.ai", "claude.com", "anthropic.com"];
    return own.some(domain => parts.host === domain || parts.host.endsWith("." + domain));
  }

  cancelSignIn() {
    // A sign-in whose process the core has not started yet is called off as soon as it has.
    this.signInStarting = false;
    if (this.codexLogin) { this.codexCancelSignIn(); return; }
    const id = this.login;
    if (id === null) return;
    this.#finishLogin();
    quiet(call("engine.cancelSignIn", { login: id }));
    this.state = { kind: "signedOut" };
  }

  #finishLogin() {
    if (this.login !== null) logins.release(this.login);
    this.login = null;
  }

  /**
   * @param {(() => void)=} done  called when it is over, as the Swift does; the promise says the same
   * @returns {Promise<void>}
   */
  async signOut(done) {
    if (this.box.kind === "codex") await CodexRuntime.ask(this.box, "account/logout");
    else await EngineRuntime.run(this.box, ["auth", "logout"]);
    await this.remember({ kind: "signedOut" });
    this.state = { kind: "signedOut" };
    if (typeof done === "function") done();
  }
}

installCodexAuth(EngineAuth);
