// Small pieces the frame of the Chat and Code tabs shares: an icon in a box the size SwiftUI gives the
// SF Symbol, text cut in the middle or at the head, things that slide in and out, and a few helpers.
import { html, cls, rgb, hexCSS, useEffect, useLayoutEffect, useRef, useState } from "../lib.js";
import { Icon } from "../components.js";

/** The custom properties every piece here colours itself with: the box's own colour, not the one in front. */
export function tintStyle(box) {
  return { "--tint": hexCSS(box.colorHex), "--tint-rgb": rgb(box.colorHex).join(", ") };
}

/**
 * An SF Symbol's stand-in, laid out the way SwiftUI lays the symbol out.
 *   w, h   the room the Mac's symbol takes in its row (so what follows sits where it does on the Mac)
 *   size   the drawn icon's side. Phosphor draws inside about three quarters of its square, an SF Symbol
 *          fills its own bounds, so this is larger than the Swift font size.
 */
export function Sym({ name, w, h, size, class: extra, style }) {
  return html`<span class=${cls("ef-sym", extra)} style=${{ width: w + "px", height: (h || w) + "px", ...(style || {}) }}>
    <${Icon} name=${name} size=${size} />
  </span>`;
}

/** The size of an element, kept up to date (GeometryReader). */
export function useSize(ref) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const read = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize(old => (old.width === width && old.height === height ? old : { width, height }));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return size;
}

/**
 * Keeps something on the page while it animates away.
 * `mounted` says whether to draw it at all; `shown` flips one frame after it is drawn (so a CSS transition
 * runs on the way in) and at once on the way out; it is taken off the page `ms` later.
 */
export function usePresence(present, ms = 320) {
  const [mounted, setMounted] = useState(present);
  const [shown, setShown] = useState(present);
  useEffect(() => {
    if (present) {
      setMounted(true);
      let second = 0;
      const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setShown(true)); });
      return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
    }
    setShown(false);
    const timer = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(timer);
  }, [present]);
  return { mounted: mounted || present, shown: shown && present };
}

let ruler = null;
function widthOf(text, font, spacing) {
  if (!ruler) ruler = document.createElement("canvas").getContext("2d");
  ruler.font = font;
  if ("letterSpacing" in ruler) ruler.letterSpacing = spacing;
  return ruler.measureText(text).width;
}

/** `text` cut to `width`: "middle" keeps both ends, "head" keeps the end (SwiftUI's truncationMode). */
export function truncate(text, width, measure, mode = "middle") {
  if (measure(text) <= width) return text;
  const chars = [...text];
  const make = keep => {
    if (mode === "head") return "…" + chars.slice(chars.length - keep).join("");
    const front = Math.ceil(keep / 2);
    return chars.slice(0, front).join("") + "…" + chars.slice(chars.length - (keep - front)).join("");
  };
  let low = 0, high = chars.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (measure(make(middle)) <= width) low = middle; else high = middle - 1;
  }
  return make(low);
}

/**
 * One line of text that is cut in the middle or at the head when it doesn't fit (CSS can only cut the tail).
 * It is as wide as its text when there is room and never wider than what its parent leaves it.
 */
export function Clip({ text, mode = "middle", class: extra, style, title }) {
  const ref = useRef(null);
  const [shown, setShown] = useState(text);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const fit = () => {
      const look = getComputedStyle(element);
      const font = `${look.fontStyle} ${look.fontWeight} ${look.fontSize} ${look.fontFamily}`;
      const spacing = look.letterSpacing === "normal" ? "0px" : look.letterSpacing;
      // Half a pixel of slack: the canvas and the page round a hair differently.
      setShown(truncate(text, element.clientWidth + 0.5, value => widthOf(value, font, spacing), mode));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(element);
    let live = true;
    document.fonts?.ready.then(() => { if (live) fit(); });
    return () => { live = false; watch.disconnect(); };
  }, [text, mode]);
  // The hidden copy gives the element its natural width; the visible one is what fits.
  return html`<span ref=${ref} class=${cls("ef-clip", extra)} style=${style} title=${title}>
    <span class="ef-clip-size" aria-hidden="true">${text}</span><span class="ef-clip-text">${shown}</span>
  </span>`;
}

/**
 * `.help("…")`: spread into an element, `...${help("Stop")}`. The shell draws the tag (HelpTags in
 * shell/ui.js reads data-help), so every help tag in the app looks the same.
 */
export function help(text) { return text ? { "data-help": text } : {}; }

/** Puts text on the clipboard (NSPasteboard.general.setString). */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.style.cssText = "position:fixed;left:-999px;top:0;opacity:0";
    document.body.appendChild(field);
    const before = document.activeElement;
    field.select();
    try { document.execCommand("copy"); } finally { field.remove(); before?.focus?.(); }
  }
}

/**
 * Calls a model method that finishes later, whichever way it says so: by calling the function it is handed
 * (as the Swift does) or by returning a promise. `done` runs once.
 */
export function settle(start, done) {
  let finished = false;
  const finish = value => { if (!finished) { finished = true; done?.(value); } };
  let result;
  try { result = start(finish); } catch (error) { console.error(error); finish(undefined); return; }
  if (result && typeof result.then === "function") result.then(finish, error => { console.error(error); finish(undefined); });
}

/** "5 minutes ago", "yesterday", "last week": Date.formatted(.relative(presentation: .named)). */
export function relativeNamed(date, now = Date.now()) {
  const seconds = Math.round((date - now) / 1000);
  const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]];
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size || unit === "second") return format.format(Math.trunc(seconds / size), unit);
  }
  return "";
}

/** "Extra high" for "xhigh"; a level without a name of its own is capitalised (String.capitalized). */
export function capitalized(text) {
  return String(text || "").replace(/[^\s_-]+/g, word => word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase());
}
