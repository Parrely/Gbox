// The one place the view library comes from, plus small helpers every view shares.
export { h, html, render, Component, createContext, useState, useReducer, useEffect, useLayoutEffect, useRef,
         useMemo, useCallback, useContext } from "../vendor/preact-htm.js";
import { useEffect, useReducer } from "../vendor/preact-htm.js";

/** Class names from strings, falsy values and {name: condition} maps. */
export function cls(...parts) {
  const out = [];
  for (const part of parts) {
    if (!part) continue;
    if (typeof part === "string") out.push(part);
    else for (const [name, on] of Object.entries(part)) if (on) out.push(name);
  }
  return out.join(" ");
}

/** "4C8DFF" or "#4c8dff" to [r, g, b]. */
export function rgb(hex) {
  const value = parseInt(String(hex || "").replace("#", ""), 16) || 0;
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}
export function hexCSS(hex) { return "#" + String(hex || "").replace("#", ""); }
export function rgba(hex, alpha) { const [r, g, b] = rgb(hex); return `rgba(${r}, ${g}, ${b}, ${alpha})`; }

/** Theme.shade: a colour pushed toward white (amount above 0) or black (below 0). */
export function shade(hex, amount) {
  const target = amount > 0 ? 255 : 0, mix = Math.min(1, Math.abs(amount));
  const [r, g, b] = rgb(hex).map(own => Math.round(own + (target - own) * mix));
  return `rgb(${r}, ${g}, ${b})`;
}

/** Theme.ink(on:): dark ink on light swatches, white on the rest. */
export function inkOn(hex) {
  const [r, g, b] = rgb(hex).map(v => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? "#101012" : "#FFFFFF";
}

/** Theme.legible: any colour as a hex that still reads on graphite. One that is too dark is lifted. */
export function legible(hex) {
  const [r, g, b] = rgb(hex).map(v => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let hue = 0;
  if (d) hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  hue = (hue * 60 + 360) % 360;
  const saturation = max ? d / max : 0, value = Math.max(max, 0.5);
  const c = value * saturation, x = c * (1 - Math.abs(((hue / 60) % 2) - 1)), m = value - c;
  const [r1, g1, b1] = hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [r1, g1, b1].map(v => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/**
 * A tiny observable: views re-render when `emit()` is called.
 *   class Thing extends Observable { set(x) { this.x = x; this.emit(); } }
 *   const thing = useObservable(theThing);
 */
export class Observable {
  #listeners = new Set();
  #queued = false;
  subscribe(fn) { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  /** Tells views something changed. Calls in the same tick are folded into one. */
  emit() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => { this.#queued = false; for (const fn of [...this.#listeners]) fn(); });
  }
}
export function useObservable(thing) {
  const [, bump] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!thing) return undefined;
    const stop = thing.subscribe(bump);
    // Anything that changed between the first draw and this moment would otherwise be missed.
    bump();
    return stop;
  }, [thing]);
  return thing;
}

/** The last path component, for either kind of slash. */
export function baseName(path) { return String(path || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || ""; }
export function dirName(path) { const parts = String(path || "").replace(/[\\/]+$/, "").split(/[\\/]/); parts.pop(); return parts.join(path.includes("\\") ? "\\" : "/"); }
export function extension(path) { const name = baseName(path); const dot = name.lastIndexOf("."); return dot > 0 ? name.slice(dot + 1).toLowerCase() : ""; }
