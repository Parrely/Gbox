// Checks for the conversation's rows, Markdown and previews. Run from the project's top folder:
//   /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc -m windows/tests/rows/run.js
import { markdownChecks } from "./markdown.js";
import { previewChecks } from "./previews.js";
import { rowChecks } from "./rows.js";
import { report } from "./check.js";

markdownChecks();
previewChecks();
rowChecks();
report();
