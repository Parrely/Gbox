// `.contextMenu { … }`: the menu that opens where you right-click a row, a tile or a card.
// The Mac draws its own; here it is drawn by the page, at the end of <body> so nothing clips it.
import { html, render, useEffect, useLayoutEffect, useRef, useState } from "../lib.js";
import { useCoverWebViews } from "../webview.js";

/**
 * const [menu, openMenu] = useContextMenu(() => [{title, action} | {divider: true} | null, …]);
 * Put `onContextMenu=${openMenu}` on the element and `${menu}` anywhere in what the component draws.
 * A list with nothing in it opens nothing (and the page's own menu stays shut too).
 */
export function useContextMenu(items) {
  const [at, setAt] = useState(null);
  const open = event => {
    event.preventDefault();
    event.stopPropagation();
    const list = (items() || []).filter(Boolean);
    if (list.length) setAt({ x: event.clientX, y: event.clientY, list });
  };
  const menu = at ? html`<${Menu} at=${at} close=${() => setAt(null)} />` : null;
  return [menu, open];
}

function Menu({ at, close }) {
  const host = useRef(null);
  if (!host.current) {
    host.current = document.createElement("div");
    host.current.className = "er-layer";
  }
  // A native web view floats above the page: it steps aside while a menu is open.
  useCoverWebViews(true);
  useLayoutEffect(() => {
    const node = host.current;
    document.body.appendChild(node);
    return () => { render(null, node); node.remove(); };
  }, []);
  useLayoutEffect(() => {
    render(html`<${MenuBody} at=${at} close=${close} />`, host.current);
  });
  return null;
}

function MenuBody({ at, close }) {
  const ref = useRef(null);
  const [place, setPlace] = useState({ left: at.x, top: at.y, visibility: "hidden" });
  const [lit, setLit] = useState(-1);
  const rows = at.list.map((item, index) => ({ item, index })).filter(row => !row.item.divider);

  useLayoutEffect(() => {
    // Kept inside the window, as a menu is.
    const box = ref.current.getBoundingClientRect();
    const left = Math.max(4, Math.min(at.x, window.innerWidth - box.width - 4));
    const top = Math.max(4, Math.min(at.y, window.innerHeight - box.height - 4));
    setPlace({ left, top, visibility: "visible" });
  }, [at]);

  useEffect(() => {
    const away = event => { if (!ref.current?.contains(event.target)) close(); };
    const keys = event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const order = rows.map(row => row.index);
        const now = order.indexOf(lit);
        const next = event.key === "ArrowDown" ? (now + 1) % order.length : (now <= 0 ? order.length - 1 : now - 1);
        setLit(order[next]);
      }
      if (event.key === "Enter" && lit >= 0) { event.preventDefault(); const item = at.list[lit]; close(); item.action?.(); }
    };
    window.addEventListener("mousedown", away, true);
    window.addEventListener("contextmenu", away, true);
    window.addEventListener("keydown", keys, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", close, { capture: true, passive: true });
    return () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("contextmenu", away, true);
      window.removeEventListener("keydown", keys, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", close, { capture: true });
    };
  }, [lit, at]);

  return html`<div ref=${ref} role="menu" class="er-menu frosted" style=${{ left: place.left + "px", top: place.top + "px", visibility: place.visibility }}
      onContextMenu=${event => event.preventDefault()} onMouseLeave=${() => setLit(-1)}>
    ${at.list.map((item, index) => item.divider
      ? html`<div class="er-menu-line" role="separator" />`
      : html`<button type="button" role="menuitem" class=${"er-menu-row" + (lit === index ? " lit" : "")}
          onMouseMove=${() => setLit(index)} onClick=${() => { close(); item.action?.(); }}>${item.title}</button>`)}
  </div>`;
}
