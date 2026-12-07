// Stand-ins for the core, used only when the interface is opened in a plain browser (never in the app).
// Each area keeps its own file here. ?scene=<name> picks what the stand-ins start with; the scenes are the
// Mac app's own render scenes (RenderCheck.swift), so a page can be compared with the picture of the same name.
export const scene = new URLSearchParams(location.search).get("scene") || "";
await import("./mock-store.js");
await import("./mock-engine.js");
await import("./fake-frame.js");
await import("./scenes.js");
// The conversation scenes are played through the real model once the page is up.
if (scene) setTimeout(() => import("./drive.js").then(drive => drive.play(scene)).catch(error => console.warn("scene", error)), 900);
