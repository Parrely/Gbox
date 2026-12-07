// dev-frame.html loads this in place of js/shell/signin.js (through an import map): BoxStore.signInEngine and
// cancelEngineSignIn without the shell. The pretend sign-in approves itself after a few seconds.
import { fakeHub } from "./fake-frame.js";

export function signInEngine(box, returnTo) {
  console.info("signInEngine", box.name, "then back to", returnTo);
  return fakeHub.auth(box).signIn({ show: url => console.info("the sign-in page would open in the box's web tab:", url) });
}
export function cancelEngineSignIn(box) { fakeHub.auth(box).cancelSignIn(); }
