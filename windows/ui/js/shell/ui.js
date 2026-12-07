// What macOS gives the Mac app for free and this one has to draw itself: sheets, alerts, right-click menus,
// popovers, help tags (tooltips) and the switch. Each looks and behaves like the Mac's dark version.
//
// Everything here is drawn above the rest of the window. A native web view (the box's web tab) floats above
// anything this page draws, so each of these hides the native views while it is open (useCoverWebViews).
import { html, render, cls, useEffect, useLayoutEffect, useRef, useState, Observable, useObservable } from "../lib.js";
import { LogoTile } from "../components.js";
import { useCoverWebViews } from "../webview.js";

// MARK: Portal

/** Draws its children at the top of the document, outside whatever clips or moves the view that owns them. */
export function Portal({ children }) {
  const host = useRef(null);
  if (!host.current) {
    host.current = document.createElement("div");
    host.current.className = "portal";
  }
  useLayoutEffect(() => {
    const node = host.current;
    document.body.appendChild(node);
    return () => { render(null, node); node.remove(); };
  }, []);
  useLayoutEffect(() => { render(children, host.current); });
  return null;
}

/**
 * Keeps something on screen for a moment after it is dismissed, so it can animate away.
 * Returns [what to show (or null), true while it is leaving].
 */
export function usePresence(value, ms = 170) {
  const here = value != null && value !== false;
  const [held, setHeld] = useState(here ? value : null);
  useEffect(() => {
    if (here) { setHeld(value); return undefined; }
    const timer = setTimeout(() => setHeld(null), ms);
    return () => clearTimeout(timer);
  }, [value, here]);
  if (here) return [value, false];
  return [held, held != null];
}

// MARK: Sheets

function focusable(root) {
  return [...root.querySelectorAll("button, input, textarea, select, a[href], [tabindex]")]
    .filter(node => !node.disabled && node.tabIndex >= 0 && node.offsetParent !== null);
}

/**
 * A sheet: a panel over the dimmed window, as `.sheet(…)` presents one.
 *   onCancel       Escape (the Swift `.keyboardShortcut(.cancelAction)` button). Ignored while `dismissDisabled`.
 *   onDefault      Return (the `.keyboardShortcut(.defaultAction)` button).
 *   leaving        true while it animates away (see usePresence).
 */
export function Sheet({ width, leaving = false, onCancel, onDefault, dismissDisabled = false, label, class: extra, children }) {
  useCoverWebViews(true);
  const panel = useRef(null);
  // Focus stays inside the sheet, and goes back where it was when the sheet closes.
  useEffect(() => {
    const before = document.activeElement;
    if (panel.current && !panel.current.contains(document.activeElement)) panel.current.focus({ preventScroll: true });
    return () => { if (before && before.isConnected && before.focus) before.focus({ preventScroll: true }); };
  }, []);
  const keyDown = event => {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation();
      if (!dismissDisabled && onCancel) onCancel();
    } else if (event.key === "Enter" && !event.isComposing && onDefault && event.target.tagName !== "TEXTAREA") {
      event.preventDefault(); event.stopPropagation();
      onDefault();
    } else if (event.key === "Tab") {
      const stops = focusable(panel.current);
      if (!stops.length) { event.preventDefault(); return; }
      const first = stops[0], last = stops[stops.length - 1], at = document.activeElement;
      if (event.shiftKey && (at === first || at === panel.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && at === last) { event.preventDefault(); first.focus(); }
    }
  };
  return html`<${Portal}>
    <div class=${cls("sheet-layer", { leaving })} onContextMenu=${event => { if (!editable(event.target)) event.preventDefault(); }}>
      <div class="sheet-dim" />
      <div ref=${panel} class=${cls("sheet", extra)} style=${width ? { width: width + "px" } : null} role="dialog" aria-modal="true"
          aria-label=${label} tabindex="-1" onKeyDown=${keyDown}>
        ${children}
      </div>
    </div>
  <//>`;
}

/**
 * `.confirmationDialog(title) { buttons } message: { … }` as macOS shows it: the app's mark, the question,
 * what will happen, then the buttons one above the other.
 * buttons: [{ title, role: "destructive"|"cancel"|undefined, action }]
 */
export function ConfirmationDialog({ title, message, buttons, leaving, onDismiss }) {
  const cancel = useRef(null);
  useEffect(() => { cancel.current?.focus({ preventScroll: true }); }, []);
  const press = button => { onDismiss(); if (button.action) button.action(); };
  return html`<${Sheet} class="alert" label=${title} leaving=${leaving} onCancel=${onDismiss}>
    <${LogoTile} size=${56} class="alert-mark" />
    <div class="alert-title">${title}</div>
    ${message ? html`<div class="alert-message">${message}</div>` : null}
    <div class="alert-buttons">
      ${buttons.map(button => html`<button type="button" key=${button.title} ref=${button.role === "cancel" ? cancel : null}
          class=${cls("alert-button", button.role)} onClick=${() => press(button)}>${button.title}</button>`)}
    </div>
  <//>`;
}

/** `.alert(title) { Button("OK", role: .cancel) } message: { … }` */
export function Alert({ title, message, leaving, onDismiss }) {
  const ok = useRef(null);
  useEffect(() => { ok.current?.focus({ preventScroll: true }); }, []);
  return html`<${Sheet} class="alert" label=${title} leaving=${leaving} onCancel=${onDismiss} onDefault=${onDismiss}>
    <${LogoTile} size=${56} class="alert-mark" />
    <div class="alert-title">${title}</div>
    <div class="alert-message selectable">${message}</div>
    <div class="alert-buttons">
      <button type="button" ref=${ok} class="alert-button default" onClick=${onDismiss}>OK</button>
    </div>
  <//>`;
}

// MARK: Right-click menus

class Menus extends Observable {
  /** null, or { x, y, items } where an item is { title, action, disabled } or "divider". */
  open = null;
  show(x, y, items) { this.open = { x, y, items: tidy(items), token: Date.now() }; this.emit(); }
  close() { if (this.open) { this.open = null; this.emit(); } }
}
/** No divider first, last or twice in a row, as AppKit lays a menu out. */
function tidy(items) {
  const out = [];
  for (const item of items) {
    if (!item) continue;
    if (item === "divider" && (!out.length || out[out.length - 1] === "divider")) continue;
    out.push(item);
  }
  while (out[out.length - 1] === "divider") out.pop();
  return out;
}
export const menus = new Menus();

/**
 * `.contextMenu { … }`: onContextMenu=${event => contextMenu(event, [{ title, action, disabled }, "divider", …])}
 */
export function contextMenu(event, items) {
  event.preventDefault();
  event.stopPropagation();
  menus.show(event.clientX, event.clientY, items);
}

/** Draws the open right-click menu. One of these sits at the top of the app. */
export function ContextMenuHost() {
  useObservable(menus);
  const open = menus.open;
  useCoverWebViews(!!open);
  const node = useRef(null);
  const [at, setAtState] = useState(-1);
  const atNow = useRef(-1);
  const setAt = index => { atNow.current = index; setAtState(index); };
  const [place, setPlace] = useState(null);
  useLayoutEffect(() => {
    setAt(-1);
    if (!open || !node.current) { setPlace(null); return; }
    // Opens down and to the right of the pointer; flips where the window ends.
    const box = node.current.getBoundingClientRect(), edge = 6;
    let left = open.x, top = open.y;
    if (left + box.width > window.innerWidth - edge) left = Math.max(edge, open.x - box.width);
    if (top + box.height > window.innerHeight - edge) top = Math.max(edge, window.innerHeight - edge - box.height);
    setPlace({ left, top });
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const usable = open.items.map((item, index) => (item !== "divider" && !item.disabled ? index : -1)).filter(index => index >= 0);
    const down = event => { if (!node.current?.contains(event.target)) menus.close(); };
    const key = event => {
      if (event.key === "Escape") { menus.close(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (usable.length) {
          const where = usable.indexOf(atNow.current), step = event.key === "ArrowDown" ? 1 : -1;
          setAt(usable[where < 0 ? (step > 0 ? 0 : usable.length - 1) : (where + step + usable.length) % usable.length]);
        }
      } else if (event.key === "Enter" || event.key === " ") {
        const item = open.items[atNow.current];
        if (item && item !== "divider" && !item.disabled) { menus.close(); item.action?.(); }
      } else if (event.key !== "Shift" && event.key !== "Control" && event.key !== "Alt" && event.key !== "Meta") { menus.close(); return; }
      event.preventDefault(); event.stopPropagation();
    };
    const away = () => menus.close();
    document.addEventListener("mousedown", down, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    document.addEventListener("wheel", away, true);
    return () => {
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
      document.removeEventListener("wheel", away, true);
    };
  }, [open]);
  if (!open) return null;
  const choose = item => { if (item.disabled) return; menus.close(); item.action?.(); };
  return html`<div ref=${node} class="menu" role="menu" key=${open.token}
      style=${{ left: (place ? place.left : open.x) + "px", top: (place ? place.top : open.y) + "px", visibility: place ? "visible" : "hidden" }}
      onContextMenu=${event => event.preventDefault()} onMouseLeave=${() => setAt(-1)}>
    ${open.items.map((item, index) => item === "divider"
      ? html`<div class="menu-divider" role="separator" />`
      : html`<div class=${cls("menu-item", { disabled: item.disabled, on: at === index })} role="menuitem" aria-disabled=${item.disabled ? "true" : null}
            onMouseEnter=${() => setAt(item.disabled ? -1 : index)} onMouseUp=${() => choose(item)}>${item.title}</div>`)}
  </div>`;
}

// MARK: Popovers

/**
 * `.popover(isPresented:arrowEdge:) { … }`: a panel pointing at the control that opened it.
 *   anchor     a ref to that control
 *   arrowEdge  the control's edge the popover hangs off: "trailing" (to its right), "leading", "top", "bottom".
 *              Like AppKit, it moves to another edge when there is no room.
 */
export function Popover({ anchor, arrowEdge = "trailing", onClose, class: extra, children }) {
  useCoverWebViews(true);
  const node = useRef(null);
  const [place, setPlace] = useState(null);
  const measure = () => {
    const target = anchor.current, panel = node.current;
    if (!target || !panel) return;
    const a = target.getBoundingClientRect(), width = panel.offsetWidth, height = panel.offsetHeight;
    const gap = 11, edge = 8, vw = window.innerWidth, vh = window.innerHeight;
    const fits = {
      trailing: a.right + gap + width <= vw - edge,
      leading: a.left - gap - width >= edge,
      bottom: a.bottom + gap + height <= vh - edge,
      top: a.top - gap - height >= edge,
    };
    const order = { trailing: ["trailing", "leading", "bottom", "top"], leading: ["leading", "trailing", "bottom", "top"],
                    bottom: ["bottom", "top", "trailing", "leading"], top: ["top", "bottom", "trailing", "leading"] }[arrowEdge];
    const side = order.find(name => fits[name]) || arrowEdge;
    const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
    let left, top, arrow;
    if (side === "trailing" || side === "leading") {
      left = side === "trailing" ? a.right + gap : a.left - gap - width;
      top = clamp(a.top + a.height / 2 - height / 2, edge, Math.max(edge, vh - edge - height));
      arrow = clamp(a.top + a.height / 2 - top, 18, height - 18);
    } else {
      top = side === "bottom" ? a.bottom + gap : a.top - gap - height;
      left = clamp(a.left + a.width / 2 - width / 2, edge, Math.max(edge, vw - edge - width));
      arrow = clamp(a.left + a.width / 2 - left, 18, width - 18);
    }
    setPlace(now => (now && now.left === left && now.top === top && now.side === side && now.arrow === arrow) ? now : { left, top, side, arrow });
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const down = event => {
      if (node.current?.contains(event.target)) return;
      // A click on the control that opened it is that control's to handle (it toggles).
      if (anchor.current?.contains(event.target)) return;
      onClose();
    };
    const key = event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); } };
    const watch = new ResizeObserver(measure);
    if (node.current) watch.observe(node.current);
    document.addEventListener("mousedown", down, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", measure);
    document.addEventListener("scroll", measure, true);
    return () => {
      watch.disconnect();
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", measure);
      document.removeEventListener("scroll", measure, true);
    };
  }, []);
  const side = place?.side || arrowEdge;
  return html`<${Portal}>
    <div ref=${node} class=${cls("popover", "from-" + side, extra, { placed: !!place })} role="dialog"
        style=${{ left: (place?.left ?? 0) + "px", top: (place?.top ?? 0) + "px", "--arrow": (place?.arrow ?? 0) + "px" }}
        onContextMenu=${event => { if (!editable(event.target)) event.preventDefault(); }}>
      <div class="popover-arrow" />
      <div class="popover-body">${children}</div>
    </div>
  <//>`;
}

// MARK: Help tags

/**
 * `.help("…")`: put data-help="…" on an element. After the pointer rests on it for a moment the text appears
 * beside the pointer, as a macOS help tag does. One of these sits at the top of the app.
 */
export function HelpTags() {
  const [tag, setTag] = useState(null);
  const node = useRef(null);
  useEffect(() => {
    let timer = null, target = null, point = { x: 0, y: 0 }, shown = false;
    const hide = () => { clearTimeout(timer); timer = null; target = null; if (shown) { shown = false; setTag(null); } };
    const over = event => {
      point = { x: event.clientX, y: event.clientY };
      const found = event.target.closest ? event.target.closest("[data-help]") : null;
      if (found === target) return;
      hide();
      if (!found || !found.dataset.help) return;
      target = found;
      timer = setTimeout(() => {
        if (!target || !target.isConnected) return;
        shown = true;
        setTag({ text: target.dataset.help, x: point.x, y: point.y });
      }, 1000);
    };
    const move = event => { point = { x: event.clientX, y: event.clientY }; };
    document.addEventListener("mouseover", over);
    document.addEventListener("mousemove", move);
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("keydown", hide, true);
    document.addEventListener("wheel", hide, true);
    document.documentElement.addEventListener("mouseleave", hide);
    window.addEventListener("blur", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mouseover", over);
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("keydown", hide, true);
      document.removeEventListener("wheel", hide, true);
      document.documentElement.removeEventListener("mouseleave", hide);
      window.removeEventListener("blur", hide);
    };
  }, []);
  // Below and a little right of the pointer, kept inside the window.
  useLayoutEffect(() => {
    const el = node.current;
    if (!el || !tag) return;
    const box = el.getBoundingClientRect(), edge = 4;
    let left = tag.x + 2, top = tag.y + 20;
    if (left + box.width > window.innerWidth - edge) left = Math.max(edge, window.innerWidth - edge - box.width);
    if (top + box.height > window.innerHeight - edge) top = Math.max(edge, tag.y - box.height - 6);
    el.style.left = left + "px"; el.style.top = top + "px"; el.style.visibility = "visible";
  }, [tag]);
  if (!tag) return null;
  return html`<div ref=${node} class="help-tag" role="tooltip" style=${{ left: tag.x + "px", top: tag.y + "px", visibility: "hidden" }}>${tag.text}</div>`;
}

// MARK: Controls

/**
 * `Toggle(isOn:) { label }.toggleStyle(.switch).controlSize(.small).tint(…)`: the label on the left, the switch on the right.
 */
export function Toggle({ isOn, onChange, tint, label, children }) {
  return html`<div class="toggle">
    <div class="toggle-label">${children}</div>
    <button type="button" role="switch" aria-checked=${isOn ? "true" : "false"} aria-label=${label} class=${cls("switch", { on: isOn })}
        style=${tint ? { "--tint": tint } : null} onClick=${() => onChange(!isOn)}><span class="switch-knob" /></button>
  </div>`;
}

/** True for anything text can be typed into or selected in, where the system's own right-click menu should stay. */
export function editable(target) {
  if (!target || !target.closest) return false;
  return !!target.closest("input, textarea, [contenteditable], .selectable");
}
