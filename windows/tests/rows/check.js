// The smallest test kit that runs in JavaScriptCore's shell: no window, no document, no console.
const out = typeof print === "function" ? print : (...parts) => console.log(...parts);

export const tally = { passed: 0, failed: [] };

export function group(title) { out("\n" + title); }

/** One check, worded the way the Mac app's SelfCheck words them. */
export function check(name, ok, detail = "") {
  if (ok) { tally.passed += 1; out("  ok    " + name); return; }
  tally.failed.push(name);
  out("  FAIL  " + name + (detail ? "\n        " + String(detail).split("\n").join("\n        ") : ""));
}

/** Deep equality on plain data, by its JSON. Keys are sorted so their order never matters. */
export function same(a, b) { return canonical(a) === canonical(b); }
export function canonical(value) {
  return JSON.stringify(value, (key, inner) => {
    if (inner && typeof inner === "object" && !Array.isArray(inner)) {
      const sorted = {};
      for (const name of Object.keys(inner).sort()) sorted[name] = inner[name];
      return sorted;
    }
    return inner;
  });
}

export function report() {
  out(`\n${tally.passed} passed, ${tally.failed.length} failed`);
  if (tally.failed.length) {
    for (const name of tally.failed) out("  failed: " + name);
    throw new Error(`${tally.failed.length} checks failed`);
  }
}
