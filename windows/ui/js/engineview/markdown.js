// Markdown.swift: renders the engine's replies: paragraphs, headings, lists, tables, quotes and code blocks.
// The parser itself (Markdown.blocks, Markdown.inline) is rows-markdown.js, kept free of the screen so it runs in tests.
import { html, useMemo } from "../lib.js";
import { Hairline, TextLink } from "../components.js";
import { Markdown } from "./rows-markdown.js";
import { Files, copyText } from "./preview-core.js";
import { useScope } from "./previews.js";
import { equatable, useFlash } from "./rows-parts.js";

export { Markdown };

/**
 * Text(Markdown.inline(text)): the runs of one piece of text.
 * A link is opened by the core in the browser and only if it is an http or https address: the app's own page
 * never goes anywhere.
 */
export function Inline({ text }) {
  const scope = useScope();
  const runs = useMemo(() => Markdown.inline(text), [text]);
  return runs.map(run => {
    // U+FFFC stands for a picture with no description; there is nothing to draw for it.
    const shown = run.text.replace(/￼/g, "");
    let look = (run.bold ? " b" : "") + (run.italic ? " i" : "") + (run.code ? " c" : "") + (run.strike ? " s" : "");
    if (run.link) {
      const go = event => { event.preventDefault(); Files.openLink(scope, run.link); };
      return html`<a class=${"er-link" + look} role="link" tabindex="0" title=${run.link} onClick=${go}
        onKeyDown=${event => { if (event.key === "Enter") go(event); }}>${shown}</a>`;
    }
    return look ? html`<span class=${look.trim()}>${shown}</span>` : shown;
  });
}

function Body({ text }) { return html`<div class="er-md-body selectable"><${Inline} text=${text} /></div>`; }

function block(one) {
  switch (one.type) {
    case "paragraph":
      return html`<${Body} text=${one.text} />`;
    case "heading":
      return html`<div class=${"er-md-heading selectable l" + Math.min(one.level, 3)} role="heading" aria-level=${one.level}><${Inline} text=${one.text} /></div>`;
    case "code":
      return html`<${CodeBlock} language=${one.language} code=${one.code} />`;
    case "list":
      return html`<div class="er-md-list">
        ${one.rows.map(row => html`<div class="er-md-item" style=${row.indent ? { paddingLeft: row.indent * 18 + "px" } : null}>
          <span class="er-md-marker">${row.marker}</span>
          <${Body} text=${row.text} />
        </div>`)}
      </div>`;
    case "quote":
      return html`<div class="er-md-quote"><span class="er-md-quote-bar" /><${Body} text=${one.text} /></div>`;
    case "table": {
      const across = Math.max(1, ...one.rows.map(cells => cells.length));
      return html`<div class="er-md-table no-scrollbar">
        <div class="er-md-grid" style=${{ gridTemplateColumns: `repeat(${across}, max-content)` }}>
          ${one.rows.map((cells, index) => [
            Array.from({ length: across }, (_, column) => html`<div class=${"er-md-cell selectable" + (index === 0 ? " head" : "")}>
              ${column < cells.length ? html`<${Inline} text=${cells[column]} />` : null}
            </div>`),
            index === 0 ? html`<div class="er-md-grid-line"><${Hairline} /></div>` : null,
          ])}
        </div>
      </div>`;
    }
    case "rule":
      return html`<div class="er-md-rule"><${Hairline} /></div>`;
    default:
      return null;
  }
}

/** Renders the engine's replies. Drawn again only when its text changes. */
export const MarkdownView = equatable(function MarkdownView({ text }) {
  const blocks = useMemo(() => Markdown.blocks(text), [text]);
  return html`<div class="er-md">${blocks.map(block)}</div>`;
});

export function CodeBlock({ language, code }) {
  const [copied, flash] = useFlash(1400);
  return html`<div class="er-codeblock">
    <div class="er-codeblock-head">
      <span class="er-codeblock-language">${language === "" ? "code" : language}</span>
      <${TextLink} onClick=${() => { copyText(code); flash(); }}>${copied ? "Copied" : "Copy"}<//>
    </div>
    <${Hairline} />
    <div class="er-codeblock-scroll no-scrollbar"><pre class="er-codeblock-text selectable">${code}</pre></div>
  </div>`;
}
