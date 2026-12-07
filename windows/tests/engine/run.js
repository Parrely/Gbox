// The engine model's checks: SelfCheck.engineChecks, CodexCheck.codexChecks and the engine parts of
// PreviewCheck and SelfCheck.importChecks, driven against the stand-in engines (ui/js/dev/mock-engine.js).
//
//   /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc -m windows/tests/engine/run.js
import { tally } from "./harness.js";
import { readingChecks, runningChecks } from "./claude.js";
import { codexReadingChecks } from "./codex.js";
import { transcriptChecks } from "./transcripts.js";
import { portChecks, wordingChecks } from "./port.js";

const suites = [wordingChecks, readingChecks, runningChecks, codexReadingChecks, transcriptChecks, portChecks];
for (const suite of suites) {
  try { suite(); } catch (error) {
    tally.failed.push(`${suite.name} stopped: ${error}`);
    print(`  FAIL  ${suite.name} stopped: ${error}\n${error?.stack ?? ""}`);
  }
}
print(`\n${tally.passed} passed, ${tally.failed.length} failed`);
for (const name of tally.failed) print("  failed: " + name);
quit(tally.failed.length === 0 ? 0 : 1);
