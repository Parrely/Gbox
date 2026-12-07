// Everything the conversation's rows and previews ask of the core. The Mac app reads the disk and the network
// itself (FileManager, CGImageSource, URLSession, NSWorkspace, NSPasteboard); here the core does, and decides
// what a box may touch. Each call is written down in windows/bridge/rows.md.
//
// A "scope" says whose files are meant: { box: <the box's id>, folder: <the session's working folder or null> }.
import { Observable } from "../lib.js";
import { call } from "../bridge.js";
import { Built as Logic, Paths, WebPictures as WebLogic } from "./preview-logic.js";

/** { box: id, folder } from a box (or its id) and a session's folder. */
export function scopeOf(box, folder) { return { box: typeof box === "string" ? box : box?.id ?? null, folder: folder || null }; }

/** Asks the core, and answers `otherwise` when it refuses or fails: a row never breaks over a file it may not see. */
async function ask(name, args, otherwise = null) {
  try {
    const answer = await call(name, args);
    return answer ?? otherwise;
  } catch (error) {
    console.warn(name, String(error?.message || error));
    return otherwise;
  }
}

/** A small memory of the last things looked up, like NSCache: the oldest goes when it is full. */
class Remembered {
  constructor(most) { this.most = most; this.map = new Map(); }
  get(key) {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }
  set(key, value) {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.most) this.map.delete(this.map.keys().next().value);
  }
  delete(key) { this.map.delete(key); }
}

// MARK: Files

export const Files = {
  /** NSWorkspace.shared.open(file): a file in the program Windows uses for it. */
  open(scope, path) { return ask("rows.open", { ...scope, path }); },
  /** NSWorkspace.shared.open(address): a web address in the browser. Anything but http and https stays here. */
  openLink(scope, url) {
    if (!/^https?:\/\//i.test(url)) return Promise.resolve(null);
    return ask("rows.openLink", { box: scope.box, url });
  },
  /** NSWorkspace.shared.activateFileViewerSelecting */
  reveal(scope, path) { return ask("rows.reveal", { ...scope, path }); },
  /** The file itself and its picture on the clipboard, as PictureTile.copy puts them. */
  copyPicture(scope, path) { return ask("rows.copyPicture", { ...scope, path }, false); },
  /** Hands the file to whatever it is dragged onto (NSItemProvider(contentsOf:)). */
  startDrag(scope, path) { return ask("rows.startDrag", { ...scope, path }); },
  /** [{path, isFile, size, modified}] for each path, in order. */
  stat(scope, paths) { return ask("rows.stat", { ...scope, paths }, []); },
  /** {text, truncated, size} or null. */
  readText(scope, path, limit) { return ask("rows.readText", { ...scope, path, limit }); },
  /** A small picture of the file as the file manager shows it: a data URL, or null. */
  thumbnail(scope, path, side) { return ask("rows.thumbnail", { ...scope, path, side }); },
};

/** NSPasteboard.general.setString */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard permission (an old web view, or the page is not in front): the long way round.
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(area);
    area.select();
    let done = false;
    try { done = document.execCommand("copy"); } catch { /* nothing more to try */ }
    area.remove();
    return done;
  }
}

// MARK: PictureLoader

const cache = new Remembered(80);
const shapes = new Remembered(600);
const loading = new Map();

/**
 * Loads pictures at display size and remembers them. A picture is { url, width, height }: a data URL and the
 * size it is drawn at, in points (half its pixels for a tile, as on the Mac; all of them when looked at closely).
 */
export const PictureLoader = {
  cached(path) { return cache.get(Paths.key(path)) || null; },

  /** Width over height if it is already known, so a tile has its final size before the picture itself has loaded. */
  shape(path) { return shapes.get(Paths.key(path)) ?? null; },

  /** Asks for the shape, read from the file's header alone. */
  async askShape(path, scope) {
    const known = PictureLoader.shape(path);
    if (known != null) return known;
    const ratio = await ask("rows.pictureShape", { ...scope, path });
    if (typeof ratio === "number" && ratio > 0) shapes.set(Paths.key(path), ratio);
    return typeof ratio === "number" && ratio > 0 ? ratio : null;
  },

  /** The picture at a size fit for looking at closely. */
  async full(path, scope) {
    const made = await ask("rows.picture", { ...scope, path, max: 3200 });
    if (!made?.url) return null;
    return { url: made.url, width: made.width, height: made.height };
  },

  async load(path, scope) {
    const key = Paths.key(path);
    const hit = PictureLoader.cached(path);
    if (hit) return hit;
    if (loading.has(key)) return loading.get(key);
    const work = (async () => {
      const made = await ask("rows.picture", { ...scope, path, max: 1100 });
      if (!made?.url) return null;
      const image = { url: made.url, width: made.width / 2, height: made.height / 2 };
      cache.set(key, image);
      if (image.height > 0) shapes.set(key, image.width / image.height);
      return image;
    })();
    loading.set(key, work);
    try { return await work; } finally { loading.delete(key); }
  },

  /** Forgets a picture, so it is read again (the file changed). */
  forget(path) { cache.delete(Paths.key(path)); shapes.delete(Paths.key(path)); },
};

// MARK: Built, with the core's answers

const settled = new Map();   // finished turns that are no longer the last one: key -> things
const facts = new Map();     // key -> Map(path key -> is a file), or "asking"
/** Tells the transcript that the core has answered and a turn's things can now be worked out. */
export const BuiltChanges = new Observable();
/** Goes up with every answer, for a view that was not listening yet when one came. */
BuiltChanges.version = 0;
let places = () => ({ home: "", boxes: "\u0000", own: "\u0000" });
/** previews.js says where boxes are kept (from the store), so this file needs no store of its own. */
export function setPlaces(lookup) { places = lookup; }

export const Built = {
  ...Logic,

  /**
   * The things one turn made. A finished turn that is no longer the last one is worked out once.
   * The Mac looks on the disk as it goes; here the core is asked which files are there, once per turn, and
   * until it answers the turn shows nothing. BuiltChanges fires when it has.
   */
  things(turn, { box, folder, last, asked = "" }) {
    const first = turn[0], end = turn[turn.length - 1];
    if (!first || !end) return [];
    const key = `${box.id}|${folder || ""}|${first.id}|${end.id}|${turn.length}`;
    if (!last && settled.has(key)) return settled.get(key);
    const where = places(box);
    let known = facts.get(key);
    if (known === undefined) {
      const wanted = Logic.candidates(turn, { box, folder, asked, places: where });
      if (wanted.length === 0) {
        known = new Map();
        facts.set(key, known);
      } else {
        if (facts.size > 600) facts.clear();
        facts.set(key, "asking");
        Files.stat(scopeOf(box, folder), wanted).then(answers => {
          const found = new Map();
          for (const answer of answers || []) found.set(Paths.key(answer.path), !!answer.isFile);
          facts.set(key, found);
          BuiltChanges.version += 1;
          BuiltChanges.emit();
        });
        return [];
      }
    }
    if (known === "asking") return [];
    const found = Logic.work(turn, { box, folder, asked, places: where, exists: path => known.get(Paths.key(path)) === true });
    if (!last) {
      if (settled.size > 600) settled.clear();
      settled.set(key, found);
    }
    return found;
  },

  /** Looks again next time (a turn ended and wrote files a still-open turn had already been asked about). */
  forget() { facts.clear(); settled.clear(); },
};

// MARK: WebPictures, with the core's fetch

const underway = new Map();

export const WebPictures = {
  ...WebLogic,

  /** Where a picture is kept once fetched: in this box's own temp space. A path, or null. */
  kept(url, box) {
    if (!WebLogic.allowed(url)) return Promise.resolve(null);
    return ask("rows.webPictureKept", { box: scopeOf(box).box, url });
  },

  /**
   * Fetches a picture into the box's temp space. Answers { path } or { problem }, where problem is one of
   * WebPictures.Problem's names. The core does the fetching, by the rules in windows/bridge/rows.md.
   */
  async load(url, box) {
    if (!WebLogic.allowed(url)) return { problem: "notAllowed" };
    const id = scopeOf(box).box;
    const path = await WebPictures.kept(url, box);
    if (path) return { path };
    const key = id + "|" + url;
    if (underway.has(key)) return underway.get(key);
    const task = (async () => {
      try {
        const answer = await call("rows.webPictureLoad", { box: id, url });
        if (answer?.path) return { path: answer.path };
        return { problem: answer?.problem in WebLogic.Problem ? answer.problem : "unreachable" };
      } catch {
        return { problem: "unreachable" };
      }
    })();
    underway.set(key, task);
    try { return await task; } finally { underway.delete(key); }
  },
};
