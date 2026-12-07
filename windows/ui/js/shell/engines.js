// The glue between the shell and the engines: BoxStore.signInEngine and cancelEngineSignIn (BoxStore.swift,
// "Built-in Chat and Code"), which open the engine's sign-in page in the box's own web tab.
import { Observable } from "../lib.js";
import { hub } from "../engine/index.js";
import { store } from "../store.js";
import { chat } from "./chatview.js";
import { standIn } from "./standin.js";

/** The EngineHub (`store.engines` in Swift). */
export function engines() { return hub || standIn()?.hub || null; }

/** What a view shows for a box whose engine is not there to ask yet: still checking. */
class NoAuth extends Observable {
  state = { kind: "checking" };
  isSignedIn = false;
  signInURL = null;
  signInProblem = null;
  refresh() {}
  signIn() { return Promise.resolve(false); }
  cancelSignIn() {}
  signOut() { return Promise.resolve(); }
}
const noAuth = new NoAuth();

/** `store.engines.auth(for: box)` */
export function authFor(box) { return engines()?.auth(box) || noAuth; }
/** `store.engines.session(for: box, mode:)` */
export function sessionFor(box, mode) { return engines()?.session(box, mode) || null; }

/**
 * BoxStore.signInEngine(_:returnTo:). Signs the box's engine in. The sign-in page opens in the box's own web
 * view, so it can only ever use this box's account.
 */
export function signInEngine(box, returnTo) {
  const auth = authFor(box);
  return Promise.resolve(auth.signIn({
    show: url => {
      chat.controller(box).open(url);
      store.setTab(box.id, "web");
    },
  })).then(ok => {
    chat.live(box.id)?.goHome();
    const now = store.box(box.id);
    if (now && store.tab(now) === "web") store.setTab(box.id, returnTo);
    if (ok) engines()?.restart(box.id);
    return !!ok;
  });
}

/** BoxStore.cancelEngineSignIn(_:) */
export function cancelEngineSignIn(box) {
  authFor(box).cancelSignIn();
  chat.live(box.id)?.goHome();
  const now = store.box(box.id);
  if (now && store.tab(now) === "web") store.setTab(box.id, "chat");
}
