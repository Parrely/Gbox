// Time, timers and identifiers for the engine model, in one place so they can be stood in for.
//
// The model never calls Date.now or setTimeout itself. In the app and the browser this file hands those through;
// the tests (windows/tests/engine) swap in a clock they move by hand, which is how a conversation that takes
// seconds on the stand-in engines is checked in an instant. JavaScriptCore's shell has setTimeout but no
// clearTimeout, so a timer is cancelled by the function `after` returns, never by an id.

let source = {
  now: () => Date.now(),
  after(milliseconds, fn) {
    let live = true;
    setTimeout(() => { if (live) fn(); }, milliseconds);
    return () => { live = false; };
  },
};

export const clock = {
  /** Milliseconds since 1970 (a Swift `Date()`). */
  now: () => source.now(),
  /** Runs `fn` once after a delay (DispatchQueue.main.asyncAfter). Returns a function that calls it off. */
  after: (milliseconds, fn) => source.after(milliseconds, fn),
  /** A promise that resolves after a delay. */
  sleep: milliseconds => new Promise(resolve => { source.after(milliseconds, resolve); }),
};

/** Replaces where time comes from: `{ now(), after(ms, fn) -> cancel }`. Returns the one it replaced. */
export function setClock(next) {
  const before = source;
  source = next;
  return before;
}

/** A UUID as Swift prints one: upper-case. */
export function uuid() {
  const made = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : null;
  if (made) return made.toUpperCase();
  let out = "";
  for (let index = 0; index < 36; index += 1) {
    if (index === 8 || index === 13 || index === 18 || index === 23) out += "-";
    else if (index === 14) out += "4";
    else if (index === 19) out += "89AB"[Math.floor(Math.random() * 4)];
    else out += "0123456789ABCDEF"[Math.floor(Math.random() * 16)];
  }
  return out;
}

/** Runs a promise for its effect: a failure is not an error anyone is waiting to hear about. */
export function quiet(promise) {
  if (promise && typeof promise.then === "function") promise.then(undefined, () => {});
}
