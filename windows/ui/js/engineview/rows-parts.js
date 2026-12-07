// Small pieces the conversation's rows share.
import { html, h, cls, Component, useEffect, useLayoutEffect, useRef, useState } from "../lib.js";
import { Icon } from "../components.js";

/**
 * `.equatable()`: a view that is drawn again only when `same(before, after)` says its inputs changed.
 * Without `same`, every prop is compared with ===.
 */
export function equatable(View, same) {
  const plain = (a, b) => {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key]);
  };
  return class Equatable extends Component {
    shouldComponentUpdate(next) { return !(same || plain)(this.props, next); }
    render() { return h(View, this.props); }
  };
}

/** Two lists of items that hold the same things (EngineItem is Equatable in Swift; here items are replaced, not changed, so their JSON says it). */
export function sameItems(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index] && JSON.stringify(a[index]) !== JSON.stringify(b[index])) return false;
  }
  return true;
}

/** Image(systemName:) in a frame: the symbol centred in a box `w` wide (and `h` tall when given). */
export function Sym({ name, size, w, h: tall, class: extra, style }) {
  return html`<span class=${cls("er-sym", extra)} style=${{ width: w ? w + "px" : null, height: tall ? tall + "px" : null, ...(style || {}) }}>
    <${Icon} name=${name} size=${size} />
  </span>`;
}

/** True for `ms` after `flash()` is called: the tick that stands in for a copy button once it has copied. */
export function useFlash(ms) {
  const [on, setOn] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const flash = () => {
    setOn(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOn(false), ms);
  };
  return [on, flash];
}

/**
 * Keeps something on the page while it animates away, and lets it animate in.
 * `mounted` says whether to draw it at all. `shown` is false on the first pass it is drawn and true from the
 * next (the page is made to lay it out in between, so a CSS transition runs); on the way out it is false at
 * once, and the thing is taken off the page `ms` later.
 */
export function usePresence(present, ms) {
  const [mounted, setMounted] = useState(present);
  const [shown, setShown] = useState(present);
  useLayoutEffect(() => {
    if (present) { setMounted(true); return undefined; }
    setShown(false);
    const timer = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(timer);
  }, [present]);
  useLayoutEffect(() => {
    if (!present || !mounted || shown) return;
    void document.body.offsetHeight;
    setShown(true);
  }, [present, mounted, shown]);
  return { mounted: mounted || present, shown: shown && present };
}
