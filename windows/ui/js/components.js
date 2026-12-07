// Pieces every screen shares, ported from Theme.swift and ContentView.swift (SuiteMark).
import { html, cls, hexCSS, inkOn } from "./lib.js";
import { ICONS } from "./icons.gen.js";

/**
 * An icon, by the name the Mac app uses for it (an SF Symbol name).
 * Sized by `size` (px) or the surrounding font-size; coloured by the surrounding colour.
 * To add one: map its name in js/icons/<your area>.json and run `python3 windows/tools/icons.py`.
 */
export function Icon({ name, size, class: extra, style, title }) {
  const body = ICONS[name];
  if (!body) { console.warn("icon not mapped:", name); }
  return html`<svg class=${cls("icon", extra)} viewBox="0 0 256 256" aria-hidden=${title ? null : "true"} role=${title ? "img" : null}
    style=${{ ...(size ? { fontSize: size + "px" } : {}), ...(style || {}) }}
    dangerouslySetInnerHTML=${{ __html: (title ? `<title>${title}</title>` : "") + (body || "") }} />`;
}
export function hasIcon(name) { return !!ICONS[name]; }

/** GMark: the logo, a G drawn in one line. The same path as the Mac app, in a 46-unit box. */
export const G_PATH = "M33 0H15A15 15 0 0 0 0 15V31A15 15 0 0 0 15 46H31A15 15 0 0 0 46 31V23H25";
let logoCount = 0;
export function GLogo({ draw = 1, class: extra }) {
  const id = "g-ink-" + (logoCount++);
  // 46 units of line plus half the stroke (5.5) on every side.
  return html`<svg class=${extra} viewBox="-5.5 -5.5 57 57" aria-hidden="true">
    <defs><linearGradient id=${id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#B9B9C2"/></linearGradient></defs>
    <path d=${G_PATH} fill="none" stroke=${`url(#${id})`} stroke-width="11" stroke-linecap="round" stroke-linejoin="round"
      pathLength="1" stroke-dasharray="1" stroke-dashoffset=${1 - draw} />
  </svg>`;
}

/** LogoTile(size:) */
export function LogoTile({ size = 28, class: extra, style, title }) {
  return html`<div class=${cls("logo-tile edge", extra)} style=${{ "--size": size + "px", ...(style || {}) }} title=${title}>
    <${GLogo} />
  </div>`;
}

/**
 * BoxAvatar(box:size:quiet:). `box` needs colorHex, name and glyph.
 * The face is the picked symbol ("sf:<name>"), the typed letters, or the name's first letter.
 */
export function boxLetters(box) {
  const initial = String(box.name || "").trim().slice(0, 1).toUpperCase();
  const glyph = box.glyph;
  if (!glyph || glyph.startsWith("sf:")) return initial;
  const clean = [...glyph.trim()].slice(0, 2).join("");
  return clean || initial;
}
export function boxSymbol(box) {
  const glyph = box.glyph;
  if (!glyph || !glyph.startsWith("sf:")) return null;
  const name = glyph.slice(3);
  return name && ICONS[name] ? name : null;
}
export function BoxAvatar({ box, size = 30, quiet = false, class: extra, style }) {
  const symbol = boxSymbol(box), letters = boxLetters(box);
  return html`<div class=${cls("avatar", extra, { quiet })}
      style=${{ "--size": size + "px", "--hex": hexCSS(box.colorHex), "--ink": inkOn(box.colorHex), ...(style || {}) }}>
    <span class=${cls("face", { two: !symbol && [...letters].length > 1 })}>
      ${symbol ? html`<${Icon} name=${symbol} />` : letters}
    </span>
  </div>`;
}

/**
 * SuiteMark(suite:size:dimmed:plate:). GBox carries no artwork of Anthropic's or OpenAI's:
 * a plain symbol stands for each suite (a sparkle for Claude, code brackets for Codex).
 */
export const suiteInfo = {
  claude: { name: "Claude", engineName: "Claude Code", maker: "Anthropic", webName: "claude.ai", appName: "Claude",
            symbol: "sparkle", pitch: "Claude chat, Claude Code and the Claude app" },
  codex: { name: "Codex", engineName: "Codex", maker: "OpenAI", webName: "chatgpt.com", appName: "ChatGPT",
           symbol: "chevron.left.forwardslash.chevron.right", pitch: "Codex chat and code, chatgpt.com and the ChatGPT app" },
};
export function SuiteMark({ suite, size = 16, dimmed = false, plate = true, class: extra, style }) {
  return html`<span class=${cls("suite-mark", extra, { plate, dimmed })} style=${{ "--size": size + "px", ...(style || {}) }} aria-hidden="true">
    <${Icon} name=${suiteInfo[suite]?.symbol || "sparkle"} />
  </span>`;
}

/** PrimaryButtonStyle(hex:compact:). `hex` defaults to the colour of the box in front. */
export function PrimaryButton({ hex, compact = false, class: extra, children, ...rest }) {
  const style = hex ? { "--hex": hexCSS(hex), "--ink": inkOn(hex) } : {};
  return html`<button type="button" class=${cls("btn-primary", extra, { compact })} style=${style} ...${rest}>${children}</button>`;
}
/** OutlineButtonStyle(compact:) */
export function OutlineButton({ compact = false, class: extra, children, ...rest }) {
  return html`<button type="button" class=${cls("btn-outline", extra, { compact })} ...${rest}>${children}</button>`;
}
/** TextLinkStyle(color:) */
export function TextLink({ color, class: extra, children, ...rest }) {
  return html`<button type="button" class=${cls("btn-link", extra)} style=${color ? { color } : null} ...${rest}>${children}</button>`;
}
export function Hairline({ vertical = false }) { return html`<div class=${cls("hairline", { vertical })} />`; }
export function Spinner({ mini = false, color }) { return html`<span class=${cls("spinner", { mini })} style=${color ? { "--spin": color } : null} />`; }

/** Theme.palette */
export const palette = [
  ["Azure", "4C8DFF"], ["Mint", "2FD3A0"], ["Amber", "F5A524"], ["Coral", "FF6B5E"], ["Violet", "9B7BFF"], ["Pink", "F062A6"],
  ["Lime", "A3D94F"], ["Slate", "8A94A6"], ["Sky", "38BDF8"], ["Teal", "1FB8A6"], ["Orange", "FF8A3D"], ["Red", "F0484E"],
  ["Indigo", "6C6CF5"], ["Purple", "B667F1"], ["Magenta", "E052D0"], ["Rose", "FB7185"], ["Gold", "E8C547"], ["Green", "4CC96B"],
  ["Cyan", "22D3EE"], ["Sand", "C9A27A"], ["Copper", "D4845A"], ["Lavender", "B8A9F5"], ["Silver", "C4C4CC"],
].map(([name, hex]) => ({ name, hex }));

/** Theme.glyphs: symbols a box's tile can carry in place of a letter. */
export const glyphs = [
  ["briefcase.fill", "Work"], ["house.fill", "Home"], ["person.fill", "Personal"], ["person.2.fill", "Team"],
  ["building.2.fill", "Company"], ["graduationcap.fill", "Study"], ["gamecontroller.fill", "Games"],
  ["chevron.left.forwardslash.chevron.right", "Code"], ["terminal.fill", "Terminal"], ["paintbrush.fill", "Design"],
  ["camera.fill", "Photo"], ["music.note", "Music"], ["book.fill", "Reading"], ["cart.fill", "Shop"],
  ["creditcard.fill", "Money"], ["heart.fill", "Favourite"], ["star.fill", "Star"], ["bolt.fill", "Fast"],
  ["flame.fill", "Hot"], ["leaf.fill", "Leaf"], ["moon.fill", "Night"], ["globe", "Web"], ["flask.fill", "Lab"],
].map(([symbol, name]) => ({ symbol, name }));
