// Words and keys that differ between the Mac app and this one.
//
// The Mac app says "this Mac", "Touch ID", "Finder", "Trash" and "⌃⌘1". On Windows the same places say
// "this PC", "Windows Hello", "File Explorer", "Recycle Bin" and "Ctrl+Alt+1". Views never hard-code either:
// they ask `words`. Opening a page with ?platform=macos gives the Mac wording back, which is how a screen is
// compared with the Mac app's own pictures.

const forced = typeof location !== "undefined" ? new URLSearchParams(location.search).get("platform") : null;
export const platform = forced || "windows";
export const isMac = platform === "macos";

export const words = isMac ? {
  computer: "Mac",
  thisComputer: "this Mac",
  biometric: "Touch ID",
  biometricIcon: "touchid",
  fileManager: "Finder",
  showInFileManager: "Show in Finder",
  trash: "Trash",
  moveToTrash: "Move to Trash",
  terminal: "Terminal",
  shellProfile: "~/.zshrc",
  keychain: "keychain",
  account: "Mac account",
} : {
  computer: "PC",
  thisComputer: "this PC",
  biometric: "Windows Hello",
  biometricIcon: "touchid",
  fileManager: "File Explorer",
  showInFileManager: "Show in Explorer",
  trash: "Recycle Bin",
  moveToTrash: "Move to Recycle Bin",
  terminal: "Terminal",
  shellProfile: "your PATH",
  keychain: "Credential Manager",
  account: "Windows account",
};

/** A shortcut as it is written on this platform. key("N") is ⌘N on a Mac and Ctrl+N on Windows. */
export function key(letter, { shift = false, alt = false } = {}) {
  if (isMac) return (alt ? "⌥" : "") + (shift ? "⇧" : "") + "⌘" + letter;
  return "Ctrl+" + (alt ? "Alt+" : "") + (shift ? "Shift+" : "") + letter;
}
/** The shortcut that jumps to a box from any app: ⌃⌘1 on a Mac, Ctrl+Alt+1 on Windows. */
export function jumpKey(number) { return isMac ? `⌃⌘${number}` : `Ctrl+Alt+${number}`; }

/** True when the platform's command key is down: ⌘ on a Mac, Ctrl on Windows. */
export function commandDown(event) { return isMac ? event.metaKey : event.ctrlKey; }

/** A path as it is shown: the home folder shortened to ~. */
export function tilde(path, home) {
  if (!path || !home) return path || "";
  return path.startsWith(home) ? "~" + path.slice(home.length) : path;
}
