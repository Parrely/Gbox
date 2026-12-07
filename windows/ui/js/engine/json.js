// Reading the engines' JSON the way the Swift reads it.
//
// The Mac app picks values out of `[String: Any]` with conditional casts (`as? String`, `as? [[String: Any]]`),
// and a cast that does not fit gives nil, so a malformed message is skipped rather than half-read. These are
// the same casts, with the same corner cases (checked against Foundation on macOS 26):
//   as? String            only a string
//   as? NSNumber          a number, or true/false (1 and 0)
//   as? Int               a whole number (3.0 counts, 1.5 does not), or true/false
//   as? Bool              true/false, or the numbers 1 and 0
//   as? [String: Any]     an object: not an array, not null
//   as? [[String: Any]]   an array in which EVERY element is an object, otherwise nil
//   as? [String]          an array in which every element is a string, otherwise nil
// JSON null is NSNull in Swift: present (`!= nil`) but it fits none of the casts.

export function isDict(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }

/** `as? [String: Any]` */
export function dict(value) { return isDict(value) ? value : null; }
/** `as? String` */
export function str(value) { return typeof value === "string" ? value : null; }
/** `(x as? NSNumber)?.doubleValue` */
export function num(value) {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return null;
}
/** `as? Int` */
export function int(value) {
  const number = num(value);
  return number !== null && Number.isInteger(number) ? number : null;
}
/** `(x as? NSNumber)?.intValue`: any number, cut to a whole one. */
export function intValue(value) {
  const number = num(value);
  return number === null ? null : Math.trunc(number);
}
/** `as? Bool` */
export function bool(value) {
  if (typeof value === "boolean") return value;
  if (value === 1) return true;
  if (value === 0) return false;
  return null;
}
/** `as? [[String: Any]]` */
export function dicts(value) { return Array.isArray(value) && value.every(isDict) ? value : null; }
/** `as? [String]` */
export function strings(value) { return Array.isArray(value) && value.every(item => typeof item === "string") ? value : null; }
/** `as? [Any]` */
export function array(value) { return Array.isArray(value) ? value : null; }
/** `x is NSNull || x == nil` */
export function absent(value) { return value === null || value === undefined; }

/** `(x as? NSNumber)?.stringValue`: "3" for 3 and 3.0, "1.5", and "1"/"0" for true/false. */
export function numberString(value) {
  const number = num(value);
  return number === null ? null : String(number);
}

/** `"\(value)"` for something out of a JSON message: how Swift writes it into a string. */
export function described(value) {
  if (value === undefined) return "";
  if (value === null) return "<null>";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "number") return String(value);
  return JSON.stringify(value);
}

/** Equatable, for the plain values the model holds. */
export function same(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((item, index) => same(item, b[index]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => same(a[key], b[key]));
}
