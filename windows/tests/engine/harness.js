// The test kit: a clock moved by hand, a `wait` like SelfCheck's, and `check`.
//
// Nothing here sleeps. Time is a number; `wait` runs whatever is due (promise callbacks first, then the next
// timer), moves the number forward, and stops as soon as its condition holds or its seconds are used up. So a
// conversation that takes the stand-in engines several seconds is over in an instant, and a check that says
// "this must not happen within two seconds" really covers two seconds of the model's time.
import "./polyfill.js";
import { setClock } from "../../ui/js/engine/clock.js";

let now = 1_796_400_000_000;   // a fixed moment, so the stand-ins' dates are the same on every run
let order = 0;
let timers = [];

setClock({
  now: () => now,
  after(milliseconds, fn) {
    const timer = { at: now + Math.max(0, milliseconds), order: order += 1, fn, live: true };
    timers.push(timer);
    return () => { timer.live = false; };
  },
});

const drain = typeof drainMicrotasks === "function" ? drainMicrotasks : () => {};

export function time() { return now; }

/**
 * SelfCheck.wait(_:until:). Runs the model until `done()` holds or `seconds` of its time have passed.
 * @returns {boolean} whether it held
 */
export function wait(done, seconds = 8) {
  const deadline = now + seconds * 1000;
  for (;;) {
    drain();
    if (done()) return true;
    timers = timers.filter(timer => timer.live);
    let next = null;
    for (const timer of timers) {
      if (timer.at <= deadline && (next === null || timer.at < next.at || (timer.at === next.at && timer.order < next.order))) next = timer;
    }
    if (next === null) {
      now = deadline;
      drain();
      return done();
    }
    now = Math.max(now, next.at);
    next.live = false;
    next.fn();
  }
}

/** Lets everything that is ready now happen, without time passing. */
export function settle() { wait(() => false, 0); }

/** The value a promise settles with, waited for the way `wait` waits. Throws if it never settles. */
export function value(promise, seconds = 8) {
  let got = null;
  promise.then(result => { got = { result }; }, error => { got = { error }; });
  if (!wait(() => got !== null, seconds)) throw new Error("a promise did not settle in time");
  if ("error" in got) throw got.error;
  return got.result;
}

export const tally = { passed: 0, failed: [] };

export function group(title) { print(title); }

export function check(name, ok) {
  if (ok === true) { tally.passed += 1; print("  ok    " + name); return; }
  tally.failed.push(name);
  print("  FAIL  " + name);
}

/** A check whose condition may throw: a throw is a failure, not the end of the run. */
export function checks(name, test) {
  let ok = false;
  try { ok = test(); } catch (error) { print(`        ${error}\n${error?.stack ?? ""}`); ok = false; }
  check(name, ok);
}

export function texts(session) { return session.items.filter(item => item.kind === "assistant").map(item => item.text); }
export function tools(session) { return session.items.filter(item => item.kind === "tool").map(item => item.tool); }
export function pictures(session) { return session.items.filter(item => item.kind === "picture").map(item => item.picture); }
export function last(list) { return list.length > 0 ? list[list.length - 1] : undefined; }
export function equal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
