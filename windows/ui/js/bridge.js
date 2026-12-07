// The only way the interface talks to the app's core.
//
//   await call("store.addBox", { name: "Work", colorHex: "4C8DFF" })   ask the core to do something
//   const off = on("store", state => …)                                hear about changes
//
// Three transports sit behind the same two functions:
//   the app      window.__TAURI__ is present: calls go to the Rust core, events come from it.
//   the browser  no core at all: calls are answered by the stand-ins in js/dev/, so every screen can be
//                opened in a plain browser tab (python3 -m http.server in windows/ui) and compared with the Mac app.
// Nothing else in js/ may reach for window.__TAURI__ directly.

const listeners = new Map();   // event -> Set<fn>
const mocks = new Map();       // call name -> handler(args) (browser only)

export const inApp = typeof window !== "undefined" && !!window.__TAURI__;

/** Hands an event to everything listening for it. Transports and stand-ins call this. */
export function deliver(event, data) {
  for (const fn of [...(listeners.get(event) || [])]) {
    try { fn(data); } catch (error) { console.error("listener for", event, error); }
  }
}

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event)?.delete(fn);
}

/** Registers a stand-in answer for a call. Only used by js/dev/*.js. */
export function mock(name, handler) { mocks.set(name, handler); }
export function hasMock(name) { return mocks.has(name); }

// In the app a call is answered at once, or (anything that could take a moment) later by a "call.done" event.
let sequence = 0;
const waiting = new Map();   // call id -> { resolve, reject }

export async function call(name, args = {}) {
  if (inApp) {
    const id = ++sequence;
    const later = new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
    later.catch(() => {});
    let answer;
    try { answer = await window.__TAURI__.core.invoke("call", { id, name, args }); }
    catch (error) { waiting.delete(id); throw new Error(String(error?.message || error)); }
    if (answer && answer.pending) return later;
    waiting.delete(id);
    return answer ? answer.value : null;
  }
  const handler = mocks.get(name);
  if (!handler) throw new Error(`No stand-in for ${name}. Add one in js/dev/ and note the call in windows/bridge/.`);
  // Through JSON both ways, so a stand-in can't pass anything the real bridge couldn't.
  const answer = await handler(JSON.parse(JSON.stringify(args)));
  return answer === undefined ? null : JSON.parse(JSON.stringify(answer));
}

if (inApp) {
  window.__TAURI__.event.listen("gbox", message => {
    const { event, data } = message.payload;
    if (event !== "call.done") return deliver(event, data);
    const waiter = waiting.get(data.id);
    if (!waiter) return;
    waiting.delete(data.id);
    if (data.ok) waiter.resolve(data.value); else waiter.reject(new Error(data.error));
  });
}
