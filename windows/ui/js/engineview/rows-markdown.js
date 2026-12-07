// Markdown.swift's parser, without its views (those are in markdown.js). No DOM in here, so it runs in tests.
//
// Two halves, as on the Mac:
//   Markdown.blocks(text)   the app's own block parser, ported line for line.
//   Markdown.inline(text)   on the Mac this is Apple's AttributedString(markdown:) with
//                           .inlineOnlyPreservingWhitespace. There is no such thing here, so its rules are
//                           written out: CommonMark inlines plus the two GitHub extensions Apple's parser has on
//                           (strikethrough, and plain addresses becoming links), read over the whole text with
//                           every space and line break kept. The answer is a list of runs, the way an
//                           AttributedString has runs: { text, bold, italic, code, strike, link }.
//                           tests/rows/markdown-cases.js holds what the Mac's parser gives for a few hundred
//                           inputs; this is checked against it.
import { ENTITIES } from "./rows-entities.js";

// MARK: Blocks

/** Swift's trimmingCharacters(in: .whitespaces): spaces of every kind and tabs, not line breaks. */
function trimmed(text) { return text.replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, ""); }

/** @returns {{marker:string, text:string, indent:number}|null} */
function listItem(line) {
  let lead = 0;
  for (const ch of line) {
    if (ch === " ") lead += 1; else if (ch === "\t") lead += 2; else break;
  }
  const indent = Math.floor(lead / 2);
  const text = trimmed(line);
  for (const bullet of ["- ", "* ", "+ "]) {
    if (text.startsWith(bullet)) return { marker: "•", text: text.slice(2), indent };
  }
  const digits = (/^\p{N}+/u.exec(text) || [""])[0];
  const count = [...digits].length;
  if (count > 0 && count <= 3 && text.slice(digits.length).startsWith(". ")) {
    return { marker: digits + ".", text: text.slice(digits.length + 2), indent };
  }
  return null;
}

function cells(line) {
  const parts = trimmed(line).split("|");
  if (parts.length && trimmed(parts[0]) === "") parts.shift();
  if (parts.length && trimmed(parts[parts.length - 1]) === "") parts.pop();
  return parts.map(trimmed);
}

/**
 * Markdown.Block, with `type` naming the Swift case:
 *   paragraph text · heading level, text · code language, code · list rows · quote text · table rows · rule
 */
function blocks(text) {
  const out = [];
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) { out.push({ type: "paragraph", text: paragraph.join("\n") }); paragraph = []; }
  };
  const lines = String(text).split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trim = trimmed(line);
    if (trim.startsWith("```")) {
      flush();
      const language = trimmed(trim.slice(3));
      const code = [];
      i += 1;
      while (i < lines.length && !trimmed(lines[i]).startsWith("```")) {
        code.push(lines[i]);
        i += 1;
      }
      out.push({ type: "code", language, code: code.join("\n") });
      i += 1;
      continue;
    }
    const space = trim.indexOf(" ");
    if (trim === "") {
      flush();
    } else if (trim.startsWith("#") && space > 0 && /^#+$/.test(trim.slice(0, space)) && space <= 6) {
      flush();
      out.push({ type: "heading", level: space, text: trim.slice(space + 1) });
    } else if (trim === "---" || trim === "***" || trim === "___") {
      flush();
      out.push({ type: "rule" });
    } else if (listItem(line)) {
      flush();
      const rows = [];
      while (i < lines.length) {
        const row = listItem(lines[i]);
        if (row) {
          rows.push(row);
        } else if (trimmed(lines[i]) !== "" && lines[i].startsWith(" ") && rows.length) {
          // A wrapped continuation line of the item above.
          const last = rows.pop();
          rows.push({ marker: last.marker, text: last.text + " " + trimmed(lines[i]), indent: last.indent });
        } else {
          break;
        }
        i += 1;
      }
      out.push({ type: "list", rows });
      continue;
    } else if (trim.startsWith("|") && trim.slice(1).includes("|")) {
      flush();
      const rows = [];
      while (i < lines.length && trimmed(lines[i]).startsWith("|")) {
        const row = cells(lines[i]);
        const separator = row.length > 0 && row.every(cell => cell !== "" && /^[-: ]+$/.test(cell));
        if (!separator) rows.push(row);
        i += 1;
      }
      out.push({ type: "table", rows });
      continue;
    } else if (trim.startsWith(">")) {
      flush();
      const quoted = [];
      while (i < lines.length && trimmed(lines[i]).startsWith(">")) {
        quoted.push(trimmed(trimmed(lines[i]).slice(1)));
        i += 1;
      }
      out.push({ type: "quote", text: quoted.join("\n") });
      continue;
    } else {
      paragraph.push(line);
    }
    i += 1;
  }
  flush();
  return out;
}

// MARK: Inline

const ESCAPABLE = "[!\"#$%&'()*+,./:;<=>?@[\\\\\\]^_`{|}~-]";
const ENTITY = "&(?:#x[a-f0-9]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});";
const reEscapable = new RegExp("^" + ESCAPABLE);
const reEntityHere = new RegExp("^" + ENTITY, "i");
const reBackslashOrAmp = /[\\&]/;
const reEntityOrEscapedChar = new RegExp("\\\\" + ESCAPABLE + "|" + ENTITY, "gi");
const reTicks = /`+/g;
const reTicksHere = /^`+/;
const reEmailAutolink = /^<([a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/;
const reAutolink = /^<[A-Za-z][A-Za-z0-9.+-]{1,31}:[^<>\x00-\x20]*>/i;
const reLinkTitle = new RegExp(
  "^(?:\"(\\\\" + ESCAPABLE + "|\\\\[^\\\\]|[^\\\\\"\\x00])*\"" +
  "|'(\\\\" + ESCAPABLE + "|\\\\[^\\\\]|[^\\\\'\\x00])*'" +
  "|\\((\\\\" + ESCAPABLE + "|\\\\[^\\\\]|[^\\\\()\\x00])*\\))");
const reLinkDestinationBraces = /^(?:<(?:[^<>\n\\\x00]|\\.)*>)/;
const reLinkLabel = /^\[(?:[^\\\[\]]|\\.){0,1000}\]/s;
const reSpnl = /^ *(?:\n *)?/;
const reSpaceAtEndOfLine = /^ *(?:\n|$)/;
const reWhitespaceChar = /^[ \t\n\x0b\x0c\x0d]/;
const reUnicodeWhitespaceChar = /^[\t\n\f\r\p{Zs}]/u;
const rePunctuation = /^[!-\/:-@\[-`{-~\p{P}]/u;
// Text runs stop at anything that may start something else. "w" and ":" are there for plain addresses.
const reMain = /^[^\n`\[\]\\!<&*_~w:]+/;

const TAGNAME = "[A-Za-z][A-Za-z0-9-]*";
const ATTRIBUTENAME = "[a-zA-Z_:][a-zA-Z0-9:._-]*";
const ATTRIBUTEVALUE = "(?:[^\"'=<>`\\x00-\\x20]+|'[^']*'|\"[^\"]*\")";
const ATTRIBUTE = "(?:\\s+" + ATTRIBUTENAME + "(?:\\s*=\\s*" + ATTRIBUTEVALUE + ")?)";
const reHtmlTag = new RegExp("^(?:<" + TAGNAME + ATTRIBUTE + "*\\s*/?>|</" + TAGNAME + "\\s*[>]" +
  "|<!---->|<!--(?:-?[^>-])(?:-?[^-])*-->|[<][?][\\s\\S]*?[?][>]|<![A-Z]+\\s+[^>]*>|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>)");

function isAlpha(ch) { return /^[A-Za-z]$/.test(ch || ""); }
function isAlnum(ch) { return /^[A-Za-z0-9]$/.test(ch || ""); }
function isAsciiSpace(ch) { return ch === " " || ch === "\t" || ch === "\n" || ch === "\x0b" || ch === "\x0c" || ch === "\r"; }

function decodeEntity(text) {
  if (text[1] === "#") {
    const hex = text[2] === "x" || text[2] === "X";
    const point = parseInt(text.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    if (!point || point > 0x10FFFF || (point >= 0xD800 && point <= 0xDFFF)) return "\uFFFD";
    return String.fromCodePoint(point);
  }
  return ENTITIES.get(text.slice(1, -1)) ?? text;
}

function unescapeString(text) {
  if (!reBackslashOrAmp.test(text)) return text;
  return text.replace(reEntityOrEscapedChar, found => found[0] === "\\" ? found[1] : decodeEntity(found));
}

/** A label as references are matched: no brackets, spaces folded, case ignored. */
function normalizeReference(label) {
  return label.slice(1, -1).trim().replace(/[ \t\r\n]+/g, " ").toLowerCase().toUpperCase();
}

/** An address the way a URL holds it: anything a URL can't carry as written is percent-encoded. */
function cleanAddress(address) {
  return address.replace(/[^A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+/gu, part => {
    try { return encodeURIComponent(part); } catch { return ""; }
  });
}

class Node {
  constructor(type, literal = "") {
    this.type = type;       // text, softbreak, linebreak, code, html, emph, strong, strike, link, image
    this.literal = literal;
    this.parent = null; this.first = null; this.last = null; this.prev = null; this.next = null;
    this.destination = ""; this.title = "";
  }
  append(child) {
    child.unlink();
    child.parent = this;
    if (this.last) { this.last.next = child; child.prev = this.last; this.last = child; }
    else { this.first = child; this.last = child; }
  }
  unlink() {
    if (this.prev) this.prev.next = this.next; else if (this.parent) this.parent.first = this.next;
    if (this.next) this.next.prev = this.prev; else if (this.parent) this.parent.last = this.prev;
    this.parent = null; this.next = null; this.prev = null;
  }
  insertAfter(sibling) {
    sibling.unlink();
    sibling.next = this.next;
    if (sibling.next) sibling.next.prev = sibling;
    sibling.prev = this;
    this.next = sibling;
    sibling.parent = this.parent;
    if (!sibling.next && sibling.parent) sibling.parent.last = sibling;
  }
}

class InlineParser {
  constructor(subject, refmap) {
    this.subject = subject;
    this.pos = 0;
    this.delimiters = null;   // the top of the delimiter stack
    this.brackets = null;     // the top of the bracket stack
    this.refmap = refmap;
  }

  peek() { return this.pos < this.subject.length ? this.subject[this.pos] : null; }
  match(re) {
    const found = re.exec(this.subject.slice(this.pos));
    if (!found) return null;
    this.pos += found.index + found[0].length;
    return found[0];
  }
  spnl() { this.match(reSpnl); return true; }

  // -- code

  parseBackticks(block) {
    const ticks = this.match(reTicksHere);
    if (ticks === null) return false;
    const after = this.pos;
    reTicks.lastIndex = this.pos;
    let found;
    while ((found = reTicks.exec(this.subject)) !== null) {
      if (found[0].length === ticks.length) {
        let contents = this.subject.slice(after, found.index).replace(/\n/g, " ");
        if (contents.length > 0 && /[^ ]/.test(contents) && contents[0] === " " && contents[contents.length - 1] === " ") {
          contents = contents.slice(1, -1);
        }
        this.pos = found.index + ticks.length;
        block.append(new Node("code", contents));
        return true;
      }
    }
    this.pos = after;
    block.append(new Node("text", ticks));
    return true;
  }

  // -- escapes and named characters

  parseBackslash(block) {
    this.pos += 1;
    const next = this.peek();
    if (next === "\n") {
      this.pos += 1;
      block.append(new Node("linebreak", "\n"));
    } else if (next !== null && reEscapable.test(next)) {
      block.append(new Node("text", next));
      this.pos += 1;
    } else {
      block.append(new Node("text", "\\"));
    }
    return true;
  }

  parseEntity(block) {
    const found = this.match(reEntityHere);
    if (found === null) return false;
    block.append(new Node("text", decodeEntity(found)));
    return true;
  }

  // -- <address> and <tags>

  parseAutolink(block) {
    let found = this.match(reEmailAutolink);
    if (found !== null) {
      const address = found.slice(1, -1);
      const node = new Node("link");
      node.destination = "mailto:" + address;
      node.append(new Node("text", address));
      block.append(node);
      return true;
    }
    found = this.match(reAutolink);
    if (found !== null) {
      const address = found.slice(1, -1);
      const node = new Node("link");
      node.destination = address;
      node.append(new Node("text", address));
      block.append(node);
      return true;
    }
    return false;
  }

  parseHtmlTag(block) {
    const found = this.match(reHtmlTag);
    if (found === null) return false;
    block.append(new Node("html", found));
    return true;
  }

  // -- emphasis, strong, strikethrough

  scanDelims(ch) {
    const start = this.pos;
    let count = 0;
    while (this.peek() === ch) { count += 1; this.pos += 1; }
    if (count === 0) return null;
    const before = start === 0 ? "\n" : codePointBefore(this.subject, start);
    const after = this.pos < this.subject.length ? String.fromCodePoint(this.subject.codePointAt(this.pos)) : "\n";
    const afterSpace = reUnicodeWhitespaceChar.test(after), afterPunct = rePunctuation.test(after);
    const beforeSpace = reUnicodeWhitespaceChar.test(before), beforePunct = rePunctuation.test(before);
    const left = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
    const right = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
    let canOpen = left, canClose = right;
    if (ch === "_") {
      canOpen = left && (!right || beforePunct);
      canClose = right && (!left || afterPunct);
    }
    this.pos = start;
    return { count, canOpen, canClose };
  }

  handleDelim(ch, block) {
    const scan = this.scanDelims(ch);
    if (!scan) return false;
    this.pos += scan.count;
    const node = new Node("text", ch.repeat(scan.count));
    block.append(node);
    // Tildes strike through only in ones and twos.
    const counts = ch !== "~" || scan.count === 1 || scan.count === 2;
    if ((scan.canOpen || scan.canClose) && counts) {
      this.delimiters = { ch, count: scan.count, original: scan.count, node, previous: this.delimiters, next: null,
                          canOpen: scan.canOpen, canClose: scan.canClose };
      if (this.delimiters.previous) this.delimiters.previous.next = this.delimiters;
    }
    return true;
  }

  removeDelimiter(delim) {
    if (delim.previous) delim.previous.next = delim.next;
    if (delim.next === null) this.delimiters = delim.previous; else delim.next.previous = delim.previous;
  }

  processEmphasis(bottom) {
    const openersBottom = new Map();
    const key = closer => closer.ch + (closer.canOpen ? "o" : "c") + (closer.original % 3);
    let closer = this.delimiters;
    while (closer !== null && closer.previous !== bottom) closer = closer.previous;
    while (closer !== null) {
      if (!closer.canClose) { closer = closer.next; continue; }
      let opener = closer.previous;
      let found = false;
      const floor = openersBottom.has(key(closer)) ? openersBottom.get(key(closer)) : bottom;
      while (opener !== null && opener !== bottom && opener !== floor) {
        const odd = (closer.canOpen || opener.canClose) && closer.original % 3 !== 0
          && (opener.original + closer.original) % 3 === 0;
        if (opener.ch === closer.ch && opener.canOpen && !odd) { found = true; break; }
        opener = opener.previous;
      }
      const old = closer;
      if (!found) {
        closer = closer.next;
      } else if (closer.ch === "~") {
        const next = closer.next;
        if (opener.count === closer.count) {
          const strike = new Node("strike");
          let child = opener.node.next;
          while (child && child !== closer.node) {
            const following = child.next;
            strike.append(child);
            child = following;
          }
          opener.node.insertAfter(strike);
          opener.node.unlink();
          closer.node.unlink();
        }
        // Matched or not, the pair and everything between them leave the stack.
        let delim = closer;
        while (delim !== null && delim !== opener) {
          const previous = delim.previous;
          this.removeDelimiter(delim);
          delim = previous;
        }
        this.removeDelimiter(opener);
        closer = next;
      } else {
        const use = closer.count >= 2 && opener.count >= 2 ? 2 : 1;
        opener.count -= use;
        closer.count -= use;
        opener.node.literal = opener.node.literal.slice(0, opener.node.literal.length - use);
        closer.node.literal = closer.node.literal.slice(0, closer.node.literal.length - use);
        const emph = new Node(use === 1 ? "emph" : "strong");
        let child = opener.node.next;
        while (child && child !== closer.node) {
          const following = child.next;
          emph.append(child);
          child = following;
        }
        opener.node.insertAfter(emph);
        // Whatever sat between them on the stack is spent.
        while (closer.previous !== null && closer.previous !== opener) this.removeDelimiter(closer.previous);
        if (opener.count === 0) {
          opener.node.unlink();
          this.removeDelimiter(opener);
        }
        if (closer.count === 0) {
          closer.node.unlink();
          const next = closer.next;
          this.removeDelimiter(closer);
          closer = next;
        }
      }
      if (!found) {
        openersBottom.set(key(old), old.previous);
        if (!old.canOpen) this.removeDelimiter(old);
      }
    }
    while (this.delimiters !== null && this.delimiters !== bottom) this.removeDelimiter(this.delimiters);
  }

  // -- links and pictures

  parseLinkTitle() {
    const title = this.match(reLinkTitle);
    return title === null ? null : unescapeString(title.slice(1, -1));
  }

  parseLinkDestination() {
    const braced = this.match(reLinkDestinationBraces);
    if (braced !== null) return unescapeString(braced.slice(1, -1));
    if (this.peek() === "<") return null;
    const start = this.pos;
    let open = 0;
    let ch;
    while ((ch = this.peek()) !== null) {
      if (ch === "\\" && reEscapable.test(this.subject[this.pos + 1] || "")) {
        this.pos += 1;
        if (this.peek() !== null) this.pos += 1;
      } else if (ch === "(") {
        this.pos += 1;
        open += 1;
      } else if (ch === ")") {
        if (open < 1) break;
        this.pos += 1;
        open -= 1;
      } else if (reWhitespaceChar.test(ch)) {
        break;
      } else {
        this.pos += 1;
      }
    }
    if (this.pos === start && ch !== ")") return null;
    if (open !== 0) return null;
    return unescapeString(this.subject.slice(start, this.pos));
  }

  parseLinkLabel() {
    const label = this.match(reLinkLabel);
    return label === null || label.length > 1001 ? 0 : label.length;
  }

  addBracket(node, index, image) {
    if (this.brackets !== null) this.brackets.bracketAfter = true;
    this.brackets = { node, previous: this.brackets, previousDelimiter: this.delimiters, index, image, active: true,
                      bracketAfter: false };
  }
  removeBracket() { this.brackets = this.brackets.previous; }
  /** True while a "[" (or "![") is still open: plain addresses are not turned into links in there. */
  inBracket() {
    for (let open = this.brackets; open !== null; open = open.previous) if (open.active) return true;
    return false;
  }

  parseOpenBracket(block) {
    const start = this.pos;
    this.pos += 1;
    const node = new Node("text", "[");
    block.append(node);
    this.addBracket(node, start, false);
    return true;
  }

  parseBang(block) {
    const start = this.pos;
    this.pos += 1;
    if (this.peek() === "[") {
      this.pos += 1;
      const node = new Node("text", "![");
      block.append(node);
      this.addBracket(node, start + 1, true);
    } else {
      block.append(new Node("text", "!"));
    }
    return true;
  }

  parseCloseBracket(block) {
    this.pos += 1;
    const start = this.pos;
    const opener = this.brackets;
    if (opener === null) { block.append(new Node("text", "]")); return true; }
    if (!opener.active) {
      block.append(new Node("text", "]"));
      this.removeBracket();
      return true;
    }
    let destination = null, title = null, matched = false;
    const save = this.pos;
    if (this.peek() === "(") {
      this.pos += 1;
      this.spnl();
      destination = this.parseLinkDestination();
      if (destination !== null) {
        this.spnl();
        // A title needs a space before it.
        if (reWhitespaceChar.test(this.subject[this.pos - 1] || "")) title = this.parseLinkTitle();
        this.spnl();
        if (this.peek() === ")") { this.pos += 1; matched = true; }
      }
      if (!matched) this.pos = save;
    }
    if (!matched) {
      const beforeLabel = this.pos;
      const length = this.parseLinkLabel();
      let label = null;
      if (length > 2) label = this.subject.slice(beforeLabel, beforeLabel + length);
      else if (!opener.bracketAfter) label = this.subject.slice(opener.index, start);
      if (length === 0) this.pos = save;
      if (label) {
        const known = this.refmap.get(normalizeReference(label));
        if (known) { destination = known.destination; title = known.title; matched = true; }
      }
    }
    if (!matched) {
      this.removeBracket();
      this.pos = start;
      block.append(new Node("text", "]"));
      return true;
    }
    const node = new Node(opener.image ? "image" : "link");
    node.destination = destination;
    node.title = title || "";
    let child = opener.node.next;
    while (child) {
      const following = child.next;
      node.append(child);
      child = following;
    }
    block.append(node);
    this.processEmphasis(opener.previousDelimiter);
    this.removeBracket();
    opener.node.unlink();
    // No links inside links: earlier "[" can no longer open one.
    if (!opener.image) {
      for (let earlier = this.brackets; earlier !== null; earlier = earlier.previous) {
        if (!earlier.image) earlier.active = false;
      }
    }
    return true;
  }

  /** "[label]: address "title"" at the very start of the text. Returns how much of it that was. */
  parseReference() {
    const start = this.pos;
    const length = this.parseLinkLabel();
    if (length === 0) return 0;
    const label = this.subject.slice(start, start + length);
    if (this.peek() !== ":") { this.pos = start; return 0; }
    this.pos += 1;
    this.spnl();
    const destination = this.parseLinkDestination();
    if (destination === null) { this.pos = start; return 0; }
    const beforeTitle = this.pos;
    this.spnl();
    let title = this.pos !== beforeTitle ? this.parseLinkTitle() : null;
    if (title === null) { title = ""; this.pos = beforeTitle; }
    let atLineEnd = true;
    if (this.match(reSpaceAtEndOfLine) === null) {
      if (title === "") {
        atLineEnd = false;
      } else {
        // Not a title after all, but the address alone may still end the line.
        title = "";
        this.pos = beforeTitle;
        atLineEnd = this.match(reSpaceAtEndOfLine) !== null;
      }
    }
    if (!atLineEnd) { this.pos = start; return 0; }
    const name = normalizeReference(label);
    if (name === "") { this.pos = start; return 0; }
    if (!this.refmap.has(name)) this.refmap.set(name, { destination, title });
    return this.pos - start;
  }

  // -- plain addresses (GitHub's "autolink" extension, as Apple's parser has it)

  /** "http://…", "https://…" or "ftp://…" met at its colon. The letters before it were already taken as text. */
  urlMatch(block) {
    const data = this.subject, at = this.pos;
    if (data.length - at < 4 || data[at + 1] !== "/" || data[at + 2] !== "/") return false;
    let rewind = 0;
    while (rewind < at && isAlpha(data[at - rewind - 1])) rewind += 1;
    const from = at - rewind;
    const safe = ["http://", "https://", "ftp://"].some(scheme =>
      data.length - from > scheme.length && data.slice(from, from + scheme.length).toLowerCase() === scheme
      && validHostChar(data, from + scheme.length));
    if (!safe) return false;
    const domain = checkDomain(data, at + 3, true);
    if (domain === 0) return false;
    let end = at + 3 + domain;
    while (end < data.length && !isAsciiSpace(data[end]) && data[end] !== "<") end += 1;
    end = at + autolinkDelim(data, at, end - at);
    if (end === at) return false;
    unput(block, rewind);
    const address = data.slice(from, end);
    this.pos = end;
    const node = new Node("link");
    node.destination = address;
    node.append(new Node("text", address));
    block.append(node);
    return true;
  }

  /** "www.…" met at its first letter. */
  wwwMatch(block) {
    const data = this.subject, at = this.pos;
    if (at > 0 && !"*_~(".includes(data[at - 1]) && !isAsciiSpace(data[at - 1])) return false;
    if (data.length - at < 4 || data.slice(at, at + 4) !== "www.") return false;
    let length = checkDomain(data, at, false);
    if (length === 0) return false;
    while (at + length < data.length && !isAsciiSpace(data[at + length]) && data[at + length] !== "<") length += 1;
    length = autolinkDelim(data, at, length);
    if (length === 0) return false;
    const shown = data.slice(at, at + length);
    this.pos = at + length;
    const node = new Node("link");
    node.destination = "http://" + shown;
    node.append(new Node("text", shown));
    block.append(node);
    return true;
  }

  // -- the loop

  parseInline(block) {
    const ch = this.peek();
    if (ch === null) return false;
    let done = false;
    switch (ch) {
      case "\n": this.pos += 1; block.append(new Node("softbreak", "\n")); done = true; break;
      case "\\": done = this.parseBackslash(block); break;
      case "`": done = this.parseBackticks(block); break;
      case "*": case "_": case "~": done = this.handleDelim(ch, block); break;
      case "[": done = this.parseOpenBracket(block); break;
      case "!": done = this.parseBang(block); break;
      case "]": done = this.parseCloseBracket(block); break;
      case "<": done = this.parseAutolink(block) || this.parseHtmlTag(block); break;
      case "&": done = this.parseEntity(block); break;
      case ":": done = !this.inBracket() && this.urlMatch(block); break;
      case "w": done = !this.inBracket() && this.wwwMatch(block); break;
      default: {
        const run = this.match(reMain);
        if (run !== null) { block.append(new Node("text", run)); done = true; }
      }
    }
    if (!done) {
      this.pos += 1;
      block.append(new Node("text", ch));
    }
    return true;
  }

  parse() {
    const root = new Node("root");
    while (this.parseInline(root)) { /* until the text runs out */ }
    this.processEmphasis(null);
    return root;
  }
}

function codePointBefore(text, index) {
  const low = text.charCodeAt(index - 1);
  if (low >= 0xDC00 && low <= 0xDFFF && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xD800 && high <= 0xDBFF) return text.slice(index - 2, index);
  }
  return text[index - 1];
}

/** Takes the last `count` characters back out of the text just before a plain address. */
function unput(block, count) {
  let node = block.last;
  while (count > 0 && node && node.type === "text") {
    if (node.literal.length < count) {
      count -= node.literal.length;
      node.literal = "";
    } else {
      node.literal = node.literal.slice(0, node.literal.length - count);
      count = 0;
    }
    node = node.prev;
  }
}

function validHostChar(data, index) {
  if (index >= data.length) return false;
  const ch = String.fromCodePoint(data.codePointAt(index));
  return !reUnicodeWhitespaceChar.test(ch) && !rePunctuation.test(ch);
}

/** How far a host name runs from `start`. One with "_" in either of its last two parts is not a host. */
function checkDomain(data, start, allowShort) {
  const size = data.length - start;
  let i, dots = 0, underscoresBefore = 0, underscores = 0;
  for (i = 1; i < size - 1; i++) {
    if (data[start + i] === "\\" && i < size - 2) i += 1;
    if (data[start + i] === "_") {
      underscores += 1;
    } else if (data[start + i] === ".") {
      underscoresBefore = underscores;
      underscores = 0;
      dots += 1;
    } else if (!validHostChar(data, start + i) && data[start + i] !== "-") {
      break;
    }
  }
  if (size < 2) i = Math.max(0, size);
  if ((underscoresBefore > 0 || underscores > 0) && dots <= 10) return 0;
  if (allowShort) return i;
  return dots ? i : 0;
}

/** Where a plain address really ends: closing punctuation and unmatched brackets are left outside it. */
function autolinkDelim(data, start, length) {
  for (let i = 0; i < length; i++) {
    if (data[start + i] === "<") { length = i; break; }
  }
  while (length > 0) {
    const last = data[start + length - 1];
    if ("?!.,:*_~'\"".includes(last)) {
      length -= 1;
    } else if (last === ";") {
      let back = length - 2;
      while (back > 0 && isAlpha(data[start + back])) back -= 1;
      if (back >= 0 && back < length - 2 && data[start + back] === "&") length = back; else length -= 1;
    } else if (last === ")") {
      let opening = 0, closing = 0;
      for (let i = 0; i < length; i++) {
        if (data[start + i] === "(") opening += 1; else if (data[start + i] === ")") closing += 1;
      }
      if (closing <= opening) break;
      length -= 1;
    } else {
      break;
    }
  }
  return length;
}

/** Joins neighbouring pieces of plain text, so an address split across them is seen whole. */
function consolidate(parent) {
  let node = parent.first;
  while (node) {
    if (node.type === "text") {
      while (node.next && node.next.type === "text") {
        node.literal += node.next.literal;
        node.next.unlink();
      }
      if (node.literal === "") {
        const next = node.next;
        node.unlink();
        node = next;
        continue;
      }
    } else if (node.first) {
      consolidate(node);
    }
    node = node.next;
  }
}

/** True when the letters before a ":" spell `protocol`, with nothing wordy before them. */
function protocolBefore(protocol, data, colon) {
  const from = colon + 1 - protocol.length;
  if (from < 0 || data.slice(from, colon + 1) !== protocol) return false;
  return from === 0 || !isAlnum(data[from - 1]);
}

/** Plain email addresses in a piece of text become links to write to them. */
function emailLinks(node) {
  const data = node.literal;
  const pieces = [];   // text or {address, shown}
  let from = 0;        // what has been handed on so far
  let offset = 0;
  while (offset < data.length) {
    let at = data.indexOf("@", offset);
    if (at < 0) break;
    let linked = false;
    for (;;) {
      let rewind = 0, mailto = true, xmpp = false;
      while (rewind < at - offset) {
        const index = at - rewind - 1, ch = data[index];
        if (isAlnum(ch) || ".+-_".includes(ch)) { rewind += 1; continue; }
        if (ch === ":") {
          if (protocolBefore("mailto:", data, index)) { mailto = false; rewind += 1; continue; }
          if (protocolBefore("xmpp:", data, index)) { mailto = false; xmpp = true; rewind += 1; continue; }
        }
        break;
      }
      if (rewind === 0) { offset = at + 1; break; }
      let length = 1, dots = 0, again = -1;
      for (; at + length < data.length; length++) {
        const ch = data[at + length];
        if (isAlnum(ch)) continue;
        if (ch === "@") { again = at + length; break; }
        if (ch === "." && at + length < data.length - 1 && isAlnum(data[at + length + 1])) dots += 1;
        else if (ch === "/" && xmpp) continue;
        else if (ch !== "-" && ch !== "_") break;
      }
      if (again >= 0) {
        // Another "@": start over from it, with what lies between as the name.
        offset = at + 1;
        at = again;
        continue;
      }
      const last = data[at + length - 1];
      if (length < 2 || dots === 0 || (!isAlpha(last) && last !== ".")) { offset = at + length; break; }
      length = autolinkDelim(data, at, length);
      if (length === 0) { offset = at + 1; break; }
      const begin = at - rewind, end = at + length;
      if (begin > from) pieces.push(data.slice(from, begin));
      const shown = data.slice(begin, end);
      pieces.push({ address: (mailto ? "mailto:" : "") + shown, shown });
      from = end;
      offset = end;
      linked = true;
      break;
    }
    if (!linked && offset <= at) offset = at + 1;
  }
  if (!pieces.length) return;
  if (from < data.length) pieces.push(data.slice(from));
  let after = node;
  for (const piece of pieces) {
    let made;
    if (typeof piece === "string") {
      made = new Node("text", piece);
    } else {
      made = new Node("link");
      made.destination = piece.address;
      made.append(new Node("text", piece.shown));
    }
    after.insertAfter(made);
    after = made;
  }
  node.unlink();
}

function postprocess(parent) {
  let node = parent.first;
  while (node) {
    const next = node.next;
    if (node.type === "text") emailLinks(node);
    else if (node.type !== "link" && node.first) postprocess(node);
    node = next;
  }
}

/** Everything inside a link or picture as plain words. */
function plain(node) {
  let out = "";
  for (let child = node.first; child; child = child.next) {
    if (child.type === "image") out += plain(child) || "\uFFFC";
    else if (["link", "emph", "strong", "strike"].includes(child.type)) out += plain(child);
    else out += child.literal;
  }
  return out;
}

/**
 * Markdown.inline: the text as runs. Each run is { text } plus whichever of bold, italic, code, strike (true)
 * and link (the address) apply. Whitespace and line breaks are kept as written.
 */
function inline(text) {
  let subject = String(text);
  const refmap = new Map();
  // Link definitions count only at the very start, where the Mac's parser takes them out too.
  while (subject[0] === "[") {
    const used = new InlineParser(subject, refmap).parseReference();
    if (used === 0) break;
    subject = subject.slice(used);
  }
  const root = new InlineParser(subject, refmap).parse();
  consolidate(root);
  postprocess(root);

  const runs = [];
  const push = (piece, marks) => {
    if (piece === "") return;
    const last = runs[runs.length - 1];
    if (last && !!last.bold === !!marks.bold && !!last.italic === !!marks.italic && !!last.code === !!marks.code
        && !!last.strike === !!marks.strike && (last.link || null) === (marks.link || null)) {
      last.text += piece;
      return;
    }
    const run = { text: piece };
    for (const mark of ["bold", "italic", "code", "strike", "link"]) if (marks[mark]) run[mark] = marks[mark];
    runs.push(run);
  };
  // One set of marks for the whole walk, as on the Mac: leaving an emphasis takes its mark off, even when the
  // emphasis sat inside another of the same kind ("*a _b_ c*" ends its italics after "b").
  const marks = { bold: false, italic: false, strike: false };
  const walk = parent => {
    for (let node = parent.first; node; node = node.next) {
      switch (node.type) {
        case "emph": marks.italic = true; walk(node); marks.italic = false; break;
        case "strong": marks.bold = true; walk(node); marks.bold = false; break;
        case "strike": marks.strike = true; walk(node); marks.strike = false; break;
        case "code": push(node.literal, { ...marks, code: true }); break;
        // What a link holds is shown as plain words: only the styling around the link reaches them.
        case "link": {
          const address = cleanAddress(node.destination || "");
          push(plain(node), address ? { ...marks, link: address } : marks);
          break;
        }
        case "image": push(plain(node) || "\uFFFC", marks); break;
        default: push(node.literal, marks);
      }
    }
  };
  walk(root);
  return runs;
}

export const Markdown = { blocks, inline, listItem, cells };
