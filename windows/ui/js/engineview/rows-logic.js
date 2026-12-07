// The deciding parts of the conversation (EngineView.swift), kept apart from its views so they run in tests:
// how a transcript folds into segments, what a diff's rows are, how an answer to a question is put together.

/**
 * Segment: the transcript, with each run of tool calls folded into one line.
 *   {type:"item", id, item}            one row
 *   {type:"activity", id, items}       a run of tool calls and thoughts
 *   {type:"gallery", id, items}        pictures made one after another, laid out side by side
 *   {type:"built", id, things}         what a turn made that is worth a look: files, pages, tool screenshots
 */
export const Segment = {
  isActivity(segment) { return !!segment && segment.type === "activity"; },

  /**
   * @param {import("../types.js").EngineItem[]} items
   * @param {boolean} busy
   * @param {(turn: object[], how: {box: object, folder: string|null, last: boolean, asked: string}) => object[]} things
   *        Built.things, handed in so this file needs nothing from the screen or the core
   */
  make(items, busy, box, folder, things) {
    const out = [];
    let run = [];
    let shots = [];
    let turn = [];
    let asked = "";
    const flush = () => {
      if (run.length) out.push({ type: "activity", id: "activity-" + run[0].id, items: run });
      run = [];
      if (shots.length) out.push({ type: "gallery", id: "gallery-" + shots[0].id, items: shots });
      shots = [];
    };
    // A turn ends where the next message from you begins, or at the end once the engine is idle.
    const closeTurn = last => {
      flush();
      const ended = turn;
      turn = [];
      if (!ended.length || (last && busy)) return;
      const made = things(ended, { box, folder, last, asked });
      if (made.length) out.push({ type: "built", id: "built-" + ended[0].id, things: made });
    };
    for (const item of items) {
      switch (item.kind) {
        case "tool": case "thinking":
          if (shots.length) flush();
          run.push(item);
          turn.push(item);
          break;
        case "picture":
          if (run.length) flush();
          shots.push(item);
          turn.push(item);
          break;
        case "user": case "media":
          closeTurn(false);
          if (item.kind === "user") asked = item.text || "";
          out.push({ type: "item", id: item.id, item });
          break;
        default:
          flush();
          out.push({ type: "item", id: item.id, item });
          turn.push(item);
      }
    }
    closeTurn(true);
    return out;
  },
};

/** Elapsed.text: "12s" or "3m 05s". */
export function elapsedText(seconds) {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/**
 * DiffView.rows: what a file edit takes out and puts in, at most `limit` lines of each.
 * @returns {{sign:string, text:string, color:"danger"|"ok"|"faint"}[]}
 */
export function diffRows(removed, added, limit = 60) {
  const out = [];
  const add = (text, sign, color) => {
    if (text == null || text === "") return;
    const lines = text.split("\n");
    for (const line of lines.slice(0, limit)) out.push({ sign, text: line, color });
    if (lines.length > limit) out.push({ sign: " ", text: `… ${lines.length - limit} more lines`, color: "faint" });
  };
  add(removed, "−", "danger");
  add(added, "+", "ok");
  return out;
}

/** ToolRow.symbol */
export function toolSymbol(call) {
  if (call.isMCP) return "puzzlepiece.extension.fill";
  switch (call.name) {
    case "Bash": return "terminal.fill";
    case "Read": return "doc.text";
    case "Edit": case "Write": case "NotebookEdit": case "MultiEdit": return "pencil";
    case "Grep": case "Glob": return "magnifyingglass";
    case "WebFetch": case "WebSearch": return "globe";
    case "Task": case "Agent": return "person.2.fill";
    default: return "wrench.and.screwdriver.fill";
  }
}

/** TaskCard: how many steps are done, and what its top line says. */
export function taskDone(steps) { return steps.filter(step => step.status === "completed").length; }
export function taskTitle(steps, isFolded) {
  const done = taskDone(steps);
  if (done === steps.length) return `All ${steps.length} steps done`;
  if (!isFolded) return "Tasks";
  return steps.find(step => step.status === "in_progress")?.doing ?? "Tasks";
}

/**
 * AskCard: picking an option. `picks` maps a question's id to the labels chosen so far.
 * One choice replaces the last unless the question takes several.
 */
export function pickOption(picks, question, label) {
  const chosen = picks[question.id] || [];
  let next;
  if (question.multi) next = chosen.includes(label) ? chosen.filter(other => other !== label) : [...chosen, label];
  else next = [label];
  return { ...picks, [question.id]: next };
}

/** AskCard: a typed answer stands as the one pick, or as none while it is blank. */
export function typeAnswer(picks, question, text) {
  return { ...picks, [question.id]: text.replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, "") === "" ? [] : [text] };
}

/** AskCard: the answers sent back, by question text, with several picks sorted and joined by commas. */
export function askAnswers(ask, picks) {
  const answers = {};
  for (const question of ask.questions) answers[question.text] = sortedLikeSwift(picks[question.id] || []).join(", ");
  return answers;
}
export function askUnanswered(ask, picks) { return ask.questions.some(question => (picks[question.id] || []).length === 0); }

/** Swift's sorted() on strings: by Unicode scalar values, not by locale. */
function sortedLikeSwift(labels) {
  return [...labels].sort((a, b) => {
    const left = [...a], right = [...b];
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const difference = left[i].codePointAt(0) - right[i].codePointAt(0);
      if (difference) return difference;
    }
    return left.length - right.length;
  });
}

/** PictureTile.shape: width over height, kept between a tall sliver and a wide strip. */
export function tileShape(ratio) { return Math.min(Math.max(ratio || 1.6, 0.55), 3.2); }
