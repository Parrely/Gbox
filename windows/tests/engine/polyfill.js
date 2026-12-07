// JavaScriptCore's shell has no queueMicrotask and no console. lib.js and bridge.js use both, so they are
// given here, before anything else is loaded.
if (typeof globalThis.queueMicrotask !== "function") globalThis.queueMicrotask = fn => { Promise.resolve().then(fn); };
if (typeof globalThis.console === "undefined") {
  const say = (...parts) => print(parts.map(part => part instanceof Error ? `${part}\n${part.stack}` : String(part)).join(" "));
  globalThis.console = { log: say, info: () => {}, warn: say, error: say, debug: () => {} };
}
