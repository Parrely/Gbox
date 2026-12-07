// What js/dev/ hands the shell when the interface is opened in a plain browser, where there is no core and
// (until they are ported) no engine. Never present in the app: there `standIn()` is null and nothing here is used.
//   hub        a stand-in EngineHub, used only while js/engine/index.js still exports `hub = null`
//   webPage    (controller) => an address the <iframe> standing in for the box's web view can show
//   skipIntro  true when a render scene is being drawn, so the picture is not of the launch animation
export function standIn() { return globalThis.__gboxStandIn || null; }
