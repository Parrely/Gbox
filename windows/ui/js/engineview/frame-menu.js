// The Mac's pop-up menu (SwiftUI `Menu`, an NSMenu) and popover (`.popover`, an NSPopover), drawn in the page.
//
// On the Mac these are the system's own. Windows has nothing that looks the same, so they are rebuilt here:
// a dark frosted panel with rounded corners, rows that light up under the pointer, check marks, separators,
// section labels, submenus, the arrow keys, type-to-select, and a click anywhere else to close.
//
// Both are drawn in a layer of their own at the end of <body>, so nothing they sit in can clip them, and both
// hide the native web views while open (useCoverWebViews), since those float above everything drawn here.
import { html, render, cls, useEffect, useLayoutEffect, useRef, useState } from "../lib.js";
import { Icon } from "../components.js";
import { useCoverWebViews } from "../webview.js";
import { usePresence } from "./frame-parts.js";

/** Draws its children at the end of <body> instead of where it is written. */
export function Portal({ children }) {
  const host = useRef(null);
  if (!host.current) {
    host.current = document.createElement("div");
    host.current.className = "ef-layer";
  }
  useLayoutEffect(() => {
    const node = host.current;
    document.body.appendChild(node);
    return () => { render(null, node); node.remove(); };
  }, []);
  useLayoutEffect(() => { render(children, host.current); });
  return null;
}

// MARK: Menu

/**
 * @typedef {Object} MenuItem
 * @property {string} [title]
 * @property {() => void} [action]
 * @property {boolean} [checked]      when any row of a menu says, every row leaves room for the mark
 * @property {boolean} [disabled]
 * @property {MenuItem[]} [submenu]
 * @property {boolean} [divider]      a separator line
 * @property {string} [section]       a label that names the rows under it
 */

const usable = item => item && !item.divider && item.section === undefined && !item.disabled;

function step(items, from, by) {
  for (let at = from + by; at >= 0 && at < items.length; at += by) if (usable(items[at])) return at;
  return from >= 0 && usable(items[from]) ? from : -1;
}
const firstOf = items => step(items, -1, 1);
const lastOf = items => step(items, items.length, -1);

/**
 * A control that opens a menu under itself (SwiftUI `Menu { … } label: { … }` with .menuStyle(.button),
 * .buttonStyle(.plain), .menuIndicator(.hidden)). `children` is the label.
 * The menu opens on press, as an NSMenu does, and a press held and let go over a row picks that row.
 */
export function MenuButton({ items, class: extra, style, title, disabled = false, label, menuStyle, children, ...rest }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(null);   // null, or how it was opened: {pressedAt} or {keyboard: true}
  return html`<button ref=${ref} type="button" class=${cls("ef-menu-button", extra, { open: !!open })} style=${style}
      title=${open ? null : title} aria-label=${label} aria-haspopup="menu" aria-expanded=${open ? "true" : "false"} disabled=${disabled}
      onMouseDown=${event => {
        if (event.button !== 0) return;
        event.preventDefault();   // the message box keeps the keyboard, as it does on the Mac
        if (!open) setOpen({ pressedAt: performance.now() });
      }}
      onKeyDown=${event => {
        if (open || !(event.key === "Enter" || event.key === " " || event.key === "ArrowDown")) return;
        event.preventDefault();
        setOpen({ keyboard: true });
      }} ...${rest}>
    ${children}
    ${open ? html`<${Portal}>
      <${MenuTree} items=${items} anchor=${ref} how=${open} style=${menuStyle} onClose=${() => setOpen(null)} />
    </${Portal}>` : null}
  </button>`;
}

function MenuTree({ items, anchor, how, style, onClose }) {
  // `path` holds the rows whose submenus are open, outermost first; `highlight` is the lit row of the last menu.
  const [state, setState] = useState(() => ({ path: [], highlight: how.keyboard ? firstOf(items) : -1 }));
  const [flash, setFlash] = useState(false);
  const [closing, setClosing] = useState(false);
  const panels = useRef([]);
  const live = useRef({});
  const timers = useRef({ hover: 0, typed: "", typedAt: 0, done: false, pressedAt: how.pressedAt || 0 });
  useCoverWebViews(true);

  const level = depth => { let list = items; for (let at = 0; at < depth; at++) list = list[state.path[at]]?.submenu || []; return list; };
  const depth = state.path.length;

  const close = action => {
    if (timers.current.done) return;
    timers.current.done = true;
    clearTimeout(timers.current.hover);
    setClosing(true);
    setTimeout(() => { onClose(); action?.(); }, 110);
  };
  const choose = (at, index) => {
    if (timers.current.done || timers.current.picked) return;
    const item = level(at)[index];
    if (!usable(item)) return;
    if (item.submenu) { setState({ path: [...state.path.slice(0, at), index], highlight: firstOf(item.submenu) }); return; }
    // The picked row blinks once before the menu goes, as it does on the Mac.
    timers.current.picked = true;
    clearTimeout(timers.current.hover);
    setState({ path: state.path.slice(0, at), highlight: index });
    setFlash(true);
    setTimeout(() => setFlash(false), 60);
    setTimeout(() => close(item.action), 130);
  };
  const hover = (at, index) => {
    if (timers.current.done || timers.current.picked) return;
    if (at < depth && state.path[at] === index) {
      // Back on the row whose submenu is open: that submenu stays, with nothing lit in it.
      if (at < depth - 1 || state.highlight !== -1) setState({ path: state.path.slice(0, at + 1), highlight: -1 });
      return;
    }
    if (at === depth && state.highlight === index) return;
    clearTimeout(timers.current.hover);
    const item = level(at)[index];
    setState({ path: state.path.slice(0, at), highlight: usable(item) ? index : -1 });
    if (usable(item) && item.submenu) {
      timers.current.hover = setTimeout(() => {
        const now = live.current.state;
        if (now.path.length === at && now.highlight === index) setState({ path: [...now.path, index], highlight: -1 });
      }, 140);
    }
  };
  live.current = { state, level, close, choose, depth, items };

  useLayoutEffect(() => {
    const inside = target => panels.current.some(panel => panel && panel.contains(target));
    const rowOf = target => target instanceof Element ? target.closest("[data-menu-row]") : null;
    const key = event => {
      // While a menu is open every key is the menu's, as with an NSMenu.
      event.preventDefault();
      event.stopPropagation();
      const { state: now, level: at, close: shut, choose: pick, depth: deep } = live.current;
      if (timers.current.done) return;
      const list = at(deep);
      switch (event.key) {
        case "ArrowDown": setState({ ...now, highlight: now.highlight < 0 ? firstOf(list) : step(list, now.highlight, 1) }); break;
        case "ArrowUp": setState({ ...now, highlight: now.highlight < 0 ? lastOf(list) : step(list, now.highlight, -1) }); break;
        case "Home": case "PageUp": setState({ ...now, highlight: firstOf(list) }); break;
        case "End": case "PageDown": setState({ ...now, highlight: lastOf(list) }); break;
        case "ArrowRight": if (list[now.highlight]?.submenu) pick(deep, now.highlight); break;
        case "ArrowLeft": if (deep > 0) setState({ path: now.path.slice(0, -1), highlight: now.path[deep - 1] }); break;
        case "Enter": case " ": if (now.highlight >= 0) pick(deep, now.highlight); else shut(); break;
        case "Escape": case "Tab": shut(); break;
        default:
          if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            // Type the start of a row's name to jump to it.
            const time = performance.now();
            timers.current.typed = (time - timers.current.typedAt > 900 ? "" : timers.current.typed) + event.key.toLowerCase();
            timers.current.typedAt = time;
            const hit = list.findIndex(item => usable(item) && item.title.toLowerCase().startsWith(timers.current.typed));
            if (hit >= 0) setState({ ...now, highlight: hit });
          }
      }
    };
    const down = event => {
      if (inside(event.target)) { event.preventDefault(); return; }
      // A press anywhere else closes the menu and does nothing more.
      event.preventDefault();
      event.stopPropagation();
      const swallow = click => { click.preventDefault(); click.stopPropagation(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 400);
      live.current.close();
    };
    const up = event => {
      // Press, drag to a row, let go: that row is picked. A quick click just leaves the menu open.
      const pressedAt = timers.current.pressedAt;
      timers.current.pressedAt = 0;
      if (!pressedAt || performance.now() - pressedAt < 280) return;
      const row = rowOf(event.target);
      if (row && inside(row)) live.current.choose(Number(row.dataset.level), Number(row.dataset.index));
      else if (!inside(event.target) && !anchor.current?.contains(event.target)) live.current.close();
    };
    const gone = () => live.current.close();
    const wheel = event => { if (!inside(event.target)) event.preventDefault(); };
    window.addEventListener("keydown", key, true);
    window.addEventListener("mousedown", down, true);
    window.addEventListener("mouseup", up, true);
    window.addEventListener("wheel", wheel, { capture: true, passive: false });
    window.addEventListener("blur", gone);
    window.addEventListener("resize", gone);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("mouseup", up, true);
      window.removeEventListener("wheel", wheel, { capture: true });
      window.removeEventListener("blur", gone);
      window.removeEventListener("resize", gone);
      clearTimeout(timers.current.hover);
    };
  }, []);

  const out = [];
  for (let at = 0; at <= depth; at++) {
    const lit = at < depth ? state.path[at] : state.highlight;
    out.push(html`<${MenuPanel} key=${at} depth=${at} items=${level(at)} lit=${lit} dim=${flash && at === depth}
      style=${style} closing=${closing} panels=${panels} anchor=${anchor} parentRow=${at > 0 ? state.path[at - 1] : -1}
      onHover=${index => hover(at, index)} onChoose=${index => choose(at, index)}
      onLeave=${() => { if (at === depth && !timers.current.done) { clearTimeout(timers.current.hover); setState({ ...state, highlight: -1 }); } }} />`);
  }
  return out;
}

function MenuPanel({ depth, items, lit, dim, style, closing, panels, anchor, parentRow, onHover, onChoose, onLeave }) {
  const ref = useRef(null);
  const [spot, setSpot] = useState(null);
  const marks = items.some(item => item.checked !== undefined);

  useLayoutEffect(() => {
    const panel = ref.current;
    panels.current[depth] = panel;
    const edge = 6, width = panel.offsetWidth, height = panel.offsetHeight;
    let left, top;
    if (depth === 0) {
      const from = anchor.current.getBoundingClientRect();
      left = from.left;
      top = from.bottom + 4;
      if (top + height > innerHeight - edge && from.top - 4 - height >= edge) top = from.top - 4 - height;
    } else {
      const parent = panels.current[depth - 1];
      const box = parent.getBoundingClientRect();
      const row = parent.querySelector(`[data-index="${parentRow}"]`)?.getBoundingClientRect() || box;
      left = box.right - 3;
      if (left + width > innerWidth - edge && box.left + 3 - width >= edge) left = box.left + 3 - width;
      top = row.top - 5;
    }
    left = Math.max(edge, Math.min(left, innerWidth - width - edge));
    top = Math.max(edge, Math.min(top, innerHeight - height - edge));
    setSpot({ left, top });
    return () => { if (panels.current[depth] === panel) panels.current[depth] = null; };
  }, [depth, parentRow, items.length]);

  // Keep the lit row in sight when the menu is taller than the window.
  useLayoutEffect(() => { ref.current?.querySelector(".lit")?.scrollIntoView({ block: "nearest" }); }, [lit]);

  return html`<div ref=${ref} role="menu" class=${cls("ef-menu frosted", { closing, marks })} onMouseLeave=${onLeave}
      style=${{ ...(style || {}), left: (spot?.left ?? 0) + "px", top: (spot?.top ?? 0) + "px", visibility: spot ? "visible" : "hidden" }}>
    ${items.map((item, index) => {
      if (item.divider) return html`<div class="ef-menu-line" role="separator" onMouseMove=${() => onHover(-1)} />`;
      if (item.section !== undefined) return html`<div class="ef-menu-section" onMouseMove=${() => onHover(-1)}>${item.section}</div>`;
      const on = index === lit && !dim;
      return html`<div role=${item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked=${item.checked === undefined ? null : String(!!item.checked)}
          aria-disabled=${item.disabled ? "true" : null} data-menu-row data-level=${depth} data-index=${index}
          class=${cls("ef-menu-row", { lit: on, off: item.disabled })}
          onMouseMove=${() => onHover(index)} onClick=${() => onChoose(index)}>
        ${marks ? html`<span class="ef-menu-mark">${item.checked ? html`<${Icon} name="checkmark" size=${11} />` : null}</span>` : null}
        <span class="ef-menu-title">${item.title}</span>
        ${item.submenu ? html`<span class="ef-menu-more"><${Icon} name="chevron.right" size=${10} /></span>` : null}
      </div>`;
    })}
  </div>`;
}

// MARK: Popover

/**
 * A panel with an arrow, hanging off `anchor` (SwiftUI `.popover(isPresented:arrowEdge:)`).
 * It sits above the anchor (arrowEdge .top) unless there is no room, closes on a press anywhere else or
 * Escape, and gives the keyboard to its first field, as an NSPopover does.
 *   open      whether it is shown
 *   anchor    a ref to the control it points at
 *   onClose   called when it should close
 */
export function Popover({ open, anchor, onClose, arrowEdge = "top", class: extra, style, children }) {
  const { mounted, shown } = usePresence(open, 140);
  if (!mounted) return null;
  return html`<${Portal}>
    <${PopoverPanel} anchor=${anchor} onClose=${onClose} arrowEdge=${arrowEdge} shown=${shown} live=${open} class=${extra} style=${style}>${children}</${PopoverPanel}>
  </${Portal}>`;
}

function PopoverPanel({ anchor, onClose, arrowEdge, shown, live, class: extra, style, children }) {
  const ref = useRef(null);
  const [spot, setSpot] = useState(null);
  const closer = useRef(onClose);
  closer.current = onClose;
  useCoverWebViews(live);

  useLayoutEffect(() => {
    const panel = ref.current;
    const place = () => {
      const from = anchor.current?.getBoundingClientRect();
      if (!from) return;
      const edge = 8, gap = 3, arrow = 9, width = panel.offsetWidth, height = panel.offsetHeight;
      let above = arrowEdge === "top";
      const roomAbove = from.top - gap - arrow - height >= edge, roomBelow = from.bottom + gap + arrow + height <= innerHeight - edge;
      if (above && !roomAbove && roomBelow) above = false;
      if (!above && !roomBelow && roomAbove) above = true;
      const middle = from.left + from.width / 2;
      const left = Math.max(edge, Math.min(middle - width / 2, innerWidth - width - edge));
      const top = above ? from.top - gap - arrow - height : from.bottom + gap + arrow;
      const point = Math.max(20, Math.min(middle - left, width - 20));
      setSpot(old => (old && old.left === left && old.top === top && old.point === point && old.above === above ? old : { left, top, point, above }));
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(panel);
    window.addEventListener("resize", place);
    return () => { watch.disconnect(); window.removeEventListener("resize", place); };
  }, [arrowEdge]);

  useEffect(() => {
    const before = document.activeElement;
    ref.current?.querySelector("input, textarea")?.focus({ preventScroll: true });
    const down = event => {
      if (ref.current?.contains(event.target) || anchor.current?.contains(event.target)) return;
      closer.current?.();
    };
    const key = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closer.current?.();
    };
    window.addEventListener("mousedown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", down, true);
      window.removeEventListener("keydown", key, true);
      // The keyboard goes back to where it was (the message box), unless it was put somewhere else meanwhile.
      if (before instanceof HTMLElement && before.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true });
    };
  }, []);

  return html`<div ref=${ref} role="dialog" class=${cls("ef-popover", extra, { shown: shown && spot, below: spot && !spot.above })}
      style=${{ ...(style || {}), left: (spot?.left ?? 0) + "px", top: (spot?.top ?? 0) + "px", visibility: spot ? "visible" : "hidden",
                "--point": (spot?.point ?? 0) + "px" }}>
    <div class="ef-popover-body">${children}</div>
    <span class="ef-popover-arrow" aria-hidden="true">
      <svg width="24" height="10" viewBox="0 0 24 10">
        <path d="M0 0H24V1L14.6 8.6Q12 10.7 9.4 8.6L0 1Z" fill="var(--ef-popover)" />
        <path d="M0 1L9.4 8.6Q12 10.7 14.6 8.6L24 1" fill="none" stroke="rgba(255, 255, 255, 0.1)" />
      </svg>
    </span>
  </div>`;
}
