// A real, separate web view laid over a rectangle of the interface.
//
// The box's web tab (claude.ai or chatgpt.com) and the preview panel are not part of this page: in the app the
// core creates a native web view for each and keeps it over the element this component draws.
//   kind "web"      the box's own web store: its own data folder, shared with nothing. One per box, kept alive.
//   kind "preview"  nothing kept at all: a private view that forgets everything when it closes.
// The interface never sees inside either. It only says where the view goes and hears how it is doing.
//
// A native view floats above everything drawn here. Anything that must appear over it (a sheet, a menu, a
// popover) calls useCoverWebViews(true) while it is open, which hides the native views until it closes.
//
// In a plain browser an <iframe> stands in.
import { html, useEffect, useLayoutEffect, useRef, useState } from "./lib.js";
import { call, on, inApp } from "./bridge.js";

let covers = 0;
const coverListeners = new Set();
function setCovers(delta) { covers += delta; for (const fn of [...coverListeners]) fn(covers > 0); }

/** Hides every native web view while `active` is true. */
export function useCoverWebViews(active) {
  useEffect(() => {
    if (!active) return undefined;
    setCovers(1);
    return () => setCovers(-1);
  }, [active]);
}

/**
 * WebViewState, sent by the core as event "webview.state":
 *   { id, url, title, loading, canGoBack, canGoForward, failure }   failure is a message or null
 * Calls: webview.show {id, box, kind, url, rect}, webview.bounds {id, rect}, webview.hide {id},
 *        webview.close {id}, webview.navigate {id, url}, webview.back {id}, webview.forward {id},
 *        webview.reload {id}.  rect is {x, y, width, height} in CSS pixels from the window's top left.
 */
export function WebViewHost({ id, box, kind = "web", url, onState, class: extra, style }) {
  const ref = useRef(null);
  const [covered, setCovered] = useState(covers > 0);
  useEffect(() => { coverListeners.add(setCovered); return () => coverListeners.delete(setCovered); }, []);
  useEffect(() => onState ? on("webview.state", state => { if (state.id === id) onState(state); }) : undefined, [id, onState]);

  useLayoutEffect(() => {
    if (!inApp) return undefined;
    const element = ref.current;
    const rect = () => { const r = element.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
    if (covered) { call("webview.hide", { id }); return undefined; }
    call("webview.show", { id, box, kind, url, rect: rect() });
    const move = () => call("webview.bounds", { id, rect: rect() });
    const watch = new ResizeObserver(move);
    watch.observe(element);
    window.addEventListener("resize", move);
    // A neighbour changing size moves this element without resizing it.
    const timer = setInterval(() => {
      const r = rect(), key = [r.x, r.y, r.width, r.height].join();
      if (key !== element.dataset.rect) { element.dataset.rect = key; move(); }
    }, 120);
    return () => { watch.disconnect(); window.removeEventListener("resize", move); clearInterval(timer); call("webview.hide", { id }); };
  }, [id, box, kind, covered]);

  // A new address for a view that is already up.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (inApp && url) call("webview.navigate", { id, url });
  }, [url]);

  return html`<div ref=${ref} class=${extra} style=${{ position: "relative", ...(style || {}) }} data-webview=${id}>
    ${!inApp && url ? html`<iframe src=${url} title="web view" sandbox="allow-scripts allow-same-origin allow-forms"
        style=${{ position: "absolute", inset: 0, width: "100%", height: "100%", border: 0, background: "#fff", visibility: covered ? "hidden" : "visible" }} />` : null}
  </div>`;
}

/** Forgets a web view for good (a box deleted or locked, a preview closed). */
export function closeWebView(id) { return inApp ? call("webview.close", { id }) : Promise.resolve(); }
