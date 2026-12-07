// The Markdown parser (rows-markdown.js) against the Mac app's own.
//
// SelfCheck.swift and PreviewCheck.swift carry no checks of Markdown, so the measure here is the Mac itself:
//   block-cases.js     what Markdown.blocks in Markdown.swift returns, made by running that Swift
//   markdown-cases.js  the runs AttributedString(markdown:, .inlineOnlyPreservingWhitespace) returns, which is
//                      what Markdown.inline is on the Mac
import { Markdown } from "../../ui/js/engineview/rows-markdown.js";
import { BLOCK_CASES } from "./block-cases.js";
import { CASES } from "./markdown-cases.js";
import { check, group, same, canonical } from "./check.js";

function tidy(runs) {
  return runs.map(run => {
    const out = { text: run.text };
    for (const mark of ["bold", "italic", "code", "strike"]) if (run[mark]) out[mark] = true;
    if (run.link) out.link = run.link;
    return out;
  });
}

/** Neighbouring runs that carry the same marks read as one: how the text is cut up does not matter. */
function joined(runs) {
  const out = [];
  for (const run of tidy(runs)) {
    const last = out[out.length - 1];
    const { text, ...marks } = run;
    if (last && canonical(last.marks) === canonical(marks)) last.text += text;
    else out.push({ text, marks });
  }
  return out.filter(run => run.text !== "");
}

export function markdownChecks() {
  group("Markdown: blocks, as Markdown.swift cuts a reply up");
  const wrongBlocks = [];
  for (const one of BLOCK_CASES) {
    const got = Markdown.blocks(one.input);
    if (!same(got, one.blocks)) wrongBlocks.push(`${JSON.stringify(one.input)}\n  mac: ${canonical(one.blocks)}\n  got: ${canonical(got)}`);
  }
  check(`all ${BLOCK_CASES.length} replies are cut into the same blocks as on the Mac`, wrongBlocks.length === 0, wrongBlocks.slice(0, 4).join("\n"));

  const blocks = Markdown.blocks("# Plan\n\nFirst **do** this:\n\n- one\n- two\n  and more\n\n```swift\nlet a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> said\n\n---");
  check("a reply is cut into a heading, a paragraph, a list, code, a table, a quote and a rule, in order",
        same(blocks.map(block => block.type), ["heading", "paragraph", "list", "code", "table", "quote", "rule"]));
  check("a heading keeps its level and its words", same(blocks[0], { type: "heading", level: 1, text: "Plan" }));
  check("a wrapped line joins the list item above it",
        same(blocks[2].rows, [{ marker: "•", text: "one", indent: 0 }, { marker: "•", text: "two and more", indent: 0 }]));
  check("a code block keeps its language and its text untouched", same(blocks[3], { type: "code", language: "swift", code: "let a = 1" }));
  check("a table drops its line of dashes", same(blocks[4].rows, [["a", "b"], ["1", "2"]]));
  check("numbered items keep their number, and nesting counts two spaces a level",
        same(Markdown.blocks("1. a\n  12. b\n    - c").at(0).rows,
             [{ marker: "1.", text: "a", indent: 0 }, { marker: "12.", text: "b", indent: 1 }, { marker: "•", text: "c", indent: 2 }]));
  check("seven hashes are no heading, and a fence that never closes takes the rest",
        same(Markdown.blocks("####### x\n```\na\n# b"), [{ type: "paragraph", text: "####### x" }, { type: "code", language: "", code: "a\n# b" }]));

  group("Markdown: inline text, as the Mac's own reading of it");
  const wrong = [];
  for (const one of CASES) {
    const got = joined(Markdown.inline(one.input)), want = joined(one.runs);
    if (!same(got, want)) wrong.push(`${JSON.stringify(one.input)}\n  mac: ${canonical(want)}\n  got: ${canonical(got)}`);
  }
  check(`all ${CASES.length} pieces of text come out with the same bold, italic, code, strike and links as on the Mac`,
        wrong.length === 0, wrong.slice(0, 6).join("\n"));

  const runs = tidy(Markdown.inline("Done. `greet` now takes a name, and **all 12 tests pass**."));
  check("code and bold are marked, and the rest is plain",
        same(runs, [{ text: "Done. " }, { text: "greet", code: true }, { text: " now takes a name, and " }, { text: "all 12 tests pass", bold: true }, { text: "." }]));
  const linked = tidy(Markdown.inline("Built [the page](preview.html) at http://localhost:5173."));
  check("a link keeps its address, and a bare address becomes a link without its full stop",
        same(linked, [{ text: "Built " }, { text: "the page", link: "preview.html" }, { text: " at " },
                      { text: "http://localhost:5173", link: "http://localhost:5173" }, { text: "." }]));
  check("line breaks and runs of spaces are kept as written",
        same(joined(Markdown.inline("a  b\n  c")), [{ text: "a  b\n  c", marks: {} }]));
  check("a picture is its description, never something fetched",
        same(joined(Markdown.inline("![the mark](https://example.com/a.png)")).map(run => run.text), ["the mark"]));
  check("HTML is shown as the text it is", same(joined(Markdown.inline("<b>x</b> <script>y</script>")), [{ text: "<b>x</b> <script>y</script>", marks: {} }]));
  check("text with nothing to mark is one plain run", same(tidy(Markdown.inline("plain words")), [{ text: "plain words" }]));
}
