// Wording the shell needs that names the Mac and is not in platform.js yet.
// (Asked for under "Requests" in windows/bridge/shell.md: these belong in platform.js `words`.)
// With ?platform=macos every string here is the Mac app's own, word for word.
import { words, isMac } from "../platform.js";

export const shellWords = isMac ? {
  /** "macOS may hand that link to the wrong one." */
  system: "macOS",
  /** "It vanishes from GBox, the menu bar and Terminal…" */
  menuBar: "the menu bar",
  /** The second line under "Unlock with Touch ID". */
  biometricDetail: "Your fingerprint opens this box as well as its PIN. So does any other fingerprint set up on this Mac.",
  /** The tooltip of "Add to my shell". */
  addToPathHelp: command => `Adds ~/.gbox/bin to PATH in ~/.zshrc so you can type ${command} in any terminal`,
  /** The colour picker's tooltip is the same on both; the comment in Swift says "from the Mac's colour picker". */
  textEditor: "TextEdit",
} : {
  system: "Windows",
  menuBar: "the system tray",
  biometricDetail: "Windows Hello opens this box as well as its PIN. So does any other face or fingerprint set up on this PC.",
  addToPathHelp: command => `Adds GBox's commands folder to your PATH so you can type ${command} in any terminal`,
  textEditor: "Notepad",
};

export { words };
