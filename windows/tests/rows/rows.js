// The deciding parts of the conversation's rows (rows-logic.js): segments, diffs, the timer's words, answers.
import { Segment, elapsedText, diffRows, toolSymbol, taskTitle, taskDone, pickOption, typeAnswer, askAnswers, askUnanswered, tileShape }
  from "../../ui/js/engineview/rows-logic.js";
import { check, group, same } from "./check.js";

const item = (id, kind, more = {}) => ({ id, kind, ...more });
const call = (name, more = {}) => ({ name, title: name, isMCP: false, running: false, isError: false, pictures: [], ...more });

export function rowChecks() {
  group("The transcript, folded into segments");
  const items = [item("u1", "user", { text: "build it" }), item("k1", "thinking", { text: "hm" }), item("t1", "tool", { tool: call("Bash") }),
    item("t2", "tool", { tool: call("Edit") }), item("a1", "assistant", { text: "Done." }), item("p1", "picture", { picture: {} }),
    item("p2", "picture", { picture: {} }), item("t3", "tool", { tool: call("Read") }), item("n1", "notice", { text: "note", isError: false }),
    item("u2", "user", { text: "more" }), item("m1", "media", { media: [] }), item("a2", "assistant", { text: "ok" })];
  const asked = [];
  const things = (turn, how) => { asked.push([turn.map(one => one.id).join(","), how.last, how.asked]); return turn.some(one => one.id === "a1") ? [{ type: "page", url: "http://localhost:1" }] : []; };
  const segments = Segment.make(items, false, { id: "b" }, null, things);
  check("a run of tool calls and thoughts is one line, pictures in a row are one gallery, and a turn's things follow it",
        same(segments.map(one => one.type + ":" + one.id),
             ["item:u1", "activity:activity-k1", "item:a1", "gallery:gallery-p1", "activity:activity-t3", "item:n1", "built:built-k1", "item:u2", "item:m1", "item:a2"]),
        JSON.stringify(segments.map(one => one.type + ":" + one.id)));
  check("each turn is worked out with what you asked, and only the last counts as last",
        same(asked, [["k1,t1,t2,a1,p1,p2,t3,n1", false, "build it"], ["a2", true, "more"]]), JSON.stringify(asked));
  asked.length = 0;
  const busy = Segment.make(items, true, { id: "b" }, null, things);
  check("while the engine is busy the turn in hand shows nothing built yet", asked.length === 1 && !busy.some(one => one.id === "built-a2") && Segment.isActivity(busy[1]));
  check("no items, no segments", Segment.make([], false, { id: "b" }, null, things).length === 0);

  group("Rows");
  check("the timer reads seconds, then minutes with two-figure seconds",
        elapsedText(0) === "0s" && elapsedText(59) === "59s" && elapsedText(60) === "1m 00s" && elapsedText(185) === "3m 05s");
  check("a diff lists what goes out in red and what comes in in green",
        same(diffRows("a\nb", "c"), [{ sign: "−", text: "a", color: "danger" }, { sign: "−", text: "b", color: "danger" }, { sign: "+", text: "c", color: "ok" }]));
  const long = Array.from({ length: 20 }, (_, n) => "l" + n).join("\n");
  const cut = diffRows(null, long, 14);
  check("a long diff is cut at its limit and says how much more there is",
        cut.length === 15 && same(cut[14], { sign: " ", text: "… 6 more lines", color: "faint" }) && diffRows("", null).length === 0);
  check("each tool has its symbol",
        toolSymbol(call("Bash")) === "terminal.fill" && toolSymbol(call("MultiEdit")) === "pencil" && toolSymbol(call("Glob")) === "magnifyingglass"
        && toolSymbol(call("Bash", { isMCP: true })) === "puzzlepiece.extension.fill" && toolSymbol(call("Other")) === "wrench.and.screwdriver.fill"
        && toolSymbol(call("WebSearch")) === "globe" && toolSymbol(call("Agent")) === "person.2.fill" && toolSymbol(call("Read")) === "doc.text");
  const steps = [{ id: "1", text: "Read", doing: "Reading", status: "completed" }, { id: "2", text: "Add", doing: "Adding a name", status: "in_progress" },
    { id: "3", text: "Run", doing: "Running", status: "pending" }];
  check("the task card's line says what is being done when folded, and when all is done",
        taskDone(steps) === 1 && taskTitle(steps, false) === "Tasks" && taskTitle(steps, true) === "Adding a name"
        && taskTitle(steps.map(step => ({ ...step, status: "completed" })), true) === "All 3 steps done");
  check("a picture's tile keeps between a tall sliver and a wide strip", tileShape(10) === 3.2 && tileShape(0.1) === 0.55 && tileShape(null) === 1.6 && tileShape(2) === 2);

  group("Answering a question");
  const one = { id: 0, text: "Which flavour should I use?", options: [{ label: "Vanilla", detail: "" }, { label: "Mint", detail: "" }], multi: false };
  const several = { id: 1, text: "Which toppings?", options: [], multi: true };
  const typedQuestion = { id: 2, text: "Name?", options: [], multi: false };
  const ask = { questions: [one, several, typedQuestion] };
  let picks = {};
  check("nothing can be sent until every question has an answer", askUnanswered(ask, picks));
  picks = pickOption(picks, one, "Vanilla");
  picks = pickOption(picks, one, "Mint");
  picks = pickOption(picks, several, "nuts");
  picks = pickOption(picks, several, "Cream");
  picks = pickOption(picks, several, "apple");
  picks = pickOption(picks, several, "nuts");
  picks = typeAnswer(picks, typedQuestion, "   ");
  check("a blank typed answer is no answer", askUnanswered(ask, picks));
  picks = typeAnswer(picks, typedQuestion, " Sam ");
  check("one choice replaces the last, several add up, and answers go back by question, sorted and joined",
        !askUnanswered(ask, picks)
        && same(askAnswers(ask, picks), { "Which flavour should I use?": "Mint", "Which toppings?": "Cream, apple", "Name?": " Sam " }), JSON.stringify(askAnswers(ask, picks)));
}
