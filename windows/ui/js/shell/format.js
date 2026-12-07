// What Foundation formats for the Mac app: file sizes, relative and short dates. Also Slug and PIN from Models.swift.

/**
 * ByteCountFormatter.string(fromByteCount:countStyle: .file): decimal units, as the Mac's file manager shows sizes.
 * "Zero KB", "512 bytes", "45 KB", "1.2 MB", "3.45 GB".
 */
export function fileSize(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value === 0) return "Zero KB";
  if (value < 1000) return value === 1 ? "1 byte" : `${value} bytes`;
  const units = [["KB", 0], ["MB", 1], ["GB", 2], ["TB", 2], ["PB", 2]];
  let amount = value / 1000, index = 0;
  // Step up a unit when the rounded figure would read as 1,000 of the smaller one.
  while (index < units.length - 1 && Number(amount.toFixed(units[index][1])) >= 1000) { amount /= 1000; index += 1; }
  const [unit, places] = units[index];
  return `${trimZeros(amount.toFixed(places))} ${unit}`;
}
function trimZeros(text) { return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text; }

/**
 * Date.formatted(.relative(presentation: .named)): "now", "5 minutes ago", "yesterday", "last week", "in 2 hours".
 * `date` and `now` are milliseconds since 1970.
 */
export function relativeNamed(date, now = Date.now()) {
  const seconds = Math.round((date - now) / 1000), size = Math.abs(seconds);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const steps = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
  for (const [unit, length] of steps) {
    if (size >= length) return format.format(Math.trunc(seconds / length), unit);
  }
  return format.format(Math.trunc(seconds), "second");
}

/** Date.formatted(.dateTime.month(.abbreviated).day().year()): "Dec 6, 2026". */
export function shortDate(date) {
  return new Date(date).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Slug.make(from:taken:) */
export const Slug = {
  make(name, taken) {
    let out = "";
    for (const ch of String(name).toLowerCase()) {
      if (/^[a-z0-9]$/.test(ch)) out += ch;
      else if (out && !out.endsWith("-")) out += "-";
    }
    while (out.endsWith("-")) out = out.slice(0, -1);
    if (!out) out = "box";
    const has = value => (taken instanceof Set ? taken.has(value) : taken.includes(value));
    let candidate = out, n = 2;
    while (has(candidate)) { candidate = `${out}-${n}`; n += 1; }
    return candidate;
  },
};

/** PIN.isValid */
export const PIN = {
  isValid(pin) { return /^[0-9]{4,12}$/.test(String(pin)); },
};

/** BoxProfile.cleanLetters: up to two characters (an emoji counts as one). */
export function cleanLetters(text) {
  return firstCharacters(String(text || "").trim(), 2);
}

/** The first `count` characters as a person counts them, so an emoji or a flag is never cut in half. */
export function firstCharacters(text, count) {
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    const out = [];
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
      if (out.length >= count) break;
      out.push(segment);
    }
    return out.join("");
  }
  return [...text].slice(0, count).join("");
}

/** A cubic-bezier timing curve as a function of time 0…1 (for the few animations driven from script). */
export function bezier(x1, y1, x2, y2) {
  const curve = (a, b, t) => 3 * a * (1 - t) * (1 - t) * t + 3 * b * (1 - t) * t * t + t * t * t;
  return progress => {
    let low = 0, high = 1, t = progress;
    for (let i = 0; i < 20; i++) {
      const x = curve(x1, x2, t);
      if (Math.abs(x - progress) < 0.0005) break;
      if (x < progress) low = t; else high = t;
      t = (low + high) / 2;
    }
    return curve(y1, y2, t);
  };
}
