// The deciding half of Previews.swift: what counts as a picture, a page or a document, which files a turn made,
// which pictures on the web a reply links to and whether they may be fetched. Nothing in here touches the screen,
// the disk or the network, so all of it runs in tests. The half that asks the core is previews.js.
import { baseName, extension } from "../lib.js";
import { words } from "../platform.js";

// MARK: Paths, of either kind

/** True for "C:\x", "C:/x" and "\\server\share": a path written the Windows way. */
function isWindowsPath(path) { return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || (path.includes("\\") && !path.startsWith("/")); }
function separator(path) { return isWindowsPath(path) ? "\\" : "/"; }

export const Paths = {
  isWindowsPath,
  isAbsolute(path) { return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\"); },

  /** URL.standardizedFileURL.path: "." and ".." worked out, doubled and trailing slashes gone. */
  standardize(path) {
    const sep = separator(path);
    let root = "", rest = path;
    const drive = /^[A-Za-z]:[\\/]/.exec(path), share = /^\\\\[^\\/]+[\\/][^\\/]+/.exec(path);
    if (drive) { root = drive[0].slice(0, 2) + sep; rest = path.slice(3); }
    else if (share) { root = share[0].replace(/\//g, "\\") + sep; rest = path.slice(share[0].length); }
    else if (path.startsWith("/")) { root = "/"; rest = path.slice(1); }
    const parts = [];
    for (const part of rest.split(sep === "\\" ? /[\\/]+/ : /\/+/)) {
      if (part === "" || part === ".") continue;
      if (part === "..") { if (parts.length && parts[parts.length - 1] !== "..") parts.pop(); else if (!root) parts.push(part); continue; }
      parts.push(part);
    }
    return root + parts.join(sep);
  },

  /** URL.appendingPathComponent */
  join(folder, piece) {
    const sep = separator(folder);
    return folder.replace(/[\\/]+$/, "") + sep + piece;
  },

  /** A path as it is compared: Windows does not tell capitals apart. */
  key(path) { return isWindowsPath(path) ? path.toLowerCase() : path; },

  /** `folder` must end with its separator, as the Swift's do ("…/Boxes/"). */
  isInside(path, folder) { return Paths.key(path).startsWith(Paths.key(folder)); },

  /** URL(string: "file://…").path */
  fromFileURL(address) {
    let path = address.slice(7);
    if (!path.startsWith("/")) path = path.slice(Math.max(0, path.indexOf("/")));   // file://host/…
    path = path.replace(/[?#].*$/, "");
    try { path = decodeURIComponent(path); } catch { /* left as written */ }
    if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1).replace(/\//g, "\\");  // file:///C:/Users/…
    return path;
  },

  /** A file's path as a file:// address, for a web view. */
  toFileURL(path) {
    const forward = path.replace(/\\/g, "/");
    return "file://" + (forward.startsWith("/") ? "" : "/") + forward.split("/").map(encodeURIComponent).join("/").replace(/^([A-Za-z])%3A/, "$1:");
  },

  /** Paths.tilde: the home folder shortened to "~". */
  tilde(path, home) { return path && home && Paths.key(path).startsWith(Paths.key(home)) ? "~" + path.slice(home.length) : path || ""; },

  /**
   * Where GBox keeps boxes, for telling this box's files from another's. `root` is StoreState.root (Paths.root),
   * `home` StoreState.home. The answers end with a separator, as the Swift's prefixes do.
   */
  places(box, root, home) {
    const sep = separator(root || home || "/");
    const kept = (root || "").replace(/[\\/]+$/, "");
    const boxes = (baseName(kept) === "Boxes" ? kept : kept + sep + "Boxes") + sep;
    return { home: (home || "").replace(/[\\/]+$/, ""), boxes, own: boxes + box.id + sep };
  },
};

// MARK: Addresses

/**
 * An address, read strictly: scheme://[user[:password]@]host[:port][/path][?query][#fragment].
 * Stands for Swift's URL(string:) in the places that decide where GBox may go, so anything unusual (spaces,
 * backslashes, control characters, a port that is not a number) is no address at all. Where a browser is to
 * hand, its own reading of the host must agree, so a spelling a browser would take for another machine
 * ("0x7f.1" for 127.0.0.1) is refused too.
 * @returns {{scheme:string, user:string|null, password:string|null, host:string, port:number|null, path:string,
 *            query:string|null, fragment:string|null, absoluteString:string}|null}
 */
export function parseAddress(text) {
  const raw = String(text);
  if (/[\s\\\x00-\x1f\x7f]/.test(raw)) return null;
  const found = /^([A-Za-z][A-Za-z0-9+.\-]*):\/\/([^\/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(raw);
  if (!found) return null;
  let authority = found[2], user = null, password = null;
  const at = authority.lastIndexOf("@");
  if (at >= 0) {
    const info = authority.slice(0, at);
    authority = authority.slice(at + 1);
    const colon = info.indexOf(":");
    user = colon < 0 ? info : info.slice(0, colon);
    password = colon < 0 ? null : info.slice(colon + 1);
  }
  let host = authority, port = null;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close < 0) return null;
    host = authority.slice(1, close);
    const rest = authority.slice(close + 1);
    if (rest !== "") {
      if (!/^:\d*$/.test(rest)) return null;
      if (rest.length > 1) port = Number(rest.slice(1));
    }
    if (!/^[0-9A-Fa-f:.%]+$/.test(host)) return null;
  } else {
    const colon = authority.lastIndexOf(":");
    if (colon >= 0) {
      const digits = authority.slice(colon + 1);
      if (!/^\d*$/.test(digits)) return null;
      if (digits !== "") port = Number(digits);
      host = authority.slice(0, colon);
    }
    if (host.includes(":") || /[\[\]<>"^`{|}%]/.test(host)) return null;
  }
  if (port !== null && port > 65535) return null;
  const scheme = found[1].toLowerCase();
  if (typeof URL === "function" && (scheme === "http" || scheme === "https") && /^[\x21-\x7e]*$/.test(host)) {
    try {
      const seen = new URL(raw).hostname.replace(/^\[|\]$/g, "");
      if (seen.toLowerCase() !== host.toLowerCase()) return null;
    } catch { return null; }
  }
  return { scheme, user, password, host, port, path: found[3], query: found[4] ?? null, fragment: found[5] ?? null,
           absoluteString: raw };
}

/** URL.pathExtension of an address, lower case. */
function addressExtension(url) {
  let path = url.path;
  try { path = decodeURIComponent(path); } catch { /* left as written */ }
  return extension(path.replace(/\/+$/, ""));
}

/** trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?*_")) */
function trimPunctuation(text) { return text.replace(/^[.,;:!?*_]+|[.,;:!?*_]+$/g, ""); }

// MARK: PreviewTarget

/**
 * PreviewTarget (types.js): {type:"file", path} · {type:"page", url} · {type:"remote", url, known}.
 * These are its computed properties, as functions.
 */
export const PreviewTarget = {
  file(path) { return { type: "file", path }; },
  page(url) { return { type: "page", url }; },
  remote(url, known) { return { type: "remote", url, known: !!known }; },

  /** `id`: what tells one target from another. */
  id(target) { return target.type === "file" ? Paths.toFileURL(target.path) : target.url; },
  /** `url`: the file's path, or the address. */
  url(target) { return target.type === "file" ? target.path : target.url; },
  isRemote(target) { return target.type === "remote"; },
  isPage(target) { return target.type === "page"; },
  name(target) {
    if (target.type === "file") return baseName(target.path);
    const url = parseAddress(target.url);
    if (target.type === "page") {
      return (url?.host || "localhost") + (url?.port != null ? ":" + url.port : "") + (!url || url.path === "/" ? "" : url.path);
    }
    return url?.host || target.url;
  },
  ext(target) {
    if (target.type === "file") return extension(target.path);
    const url = parseAddress(target.url);
    return url ? addressExtension(url) : "";
  },
  isPicture(target) { return target.type === "file" && Built.pictures.has(PreviewTarget.ext(target)); },
  /** Shown live in a web view rather than as a still preview. */
  isWeb(target) { return target.type === "page" || (target.type === "file" && Built.web.has(PreviewTarget.ext(target))); },
  kind(target) {
    if (target.type === "page") return "Page on " + words.thisComputer;
    if (target.type === "remote") return "Picture on the web";
    const ext = PreviewTarget.ext(target);
    if (KINDS[ext]) return KINDS[ext];
    return ext === "" ? "File" : ext.toUpperCase() + " file";
  },
  symbol(target) {
    if (target.type === "page") return "globe";
    if (PreviewTarget.isPicture(target) || target.type === "remote") return "photo";
    const ext = PreviewTarget.ext(target);
    if (Built.web.has(ext)) return ext === "svg" ? "photo" : "safari";
    return "doc";
  },
  same(a, b) {
    if (!a || !b) return a === b;
    return a.type === b.type && PreviewTarget.url(a) === PreviewTarget.url(b) && !!a.known === !!b.known;
  },
};

// What the Mac calls each kind of file a preview can show (UTType.localizedDescription, first letter raised).
// Windows has no such list in these words, so the Mac's own are kept: the card under a reply reads the same.
const KINDS = {
  png: "PNG image", jpg: "JPEG image", jpeg: "JPEG image", gif: "GIF image", webp: "WebP Image", heic: "HEIF Image",
  tiff: "TIFF image", tif: "TIFF image", bmp: "Windows BMP image", html: "HTML text", htm: "HTML text", svg: "SVG image",
  pdf: "PDF document", md: "Markdown text file", csv: "Comma-separated values", rtf: "Rich text (RTF)",
  mp4: "MPEG-4 movie", mov: "QuickTime movie", m4v: "Apple MPEG-4 movie", mp3: "MP3 audio", wav: "Waveform audio",
  m4a: "Apple MPEG-4 audio", docx: "Office Open XML word processing document", xlsx: "Office Open XML spreadsheet",
  pptx: "Office Open XML presentation", key: "Keynote Presentation", pages: "Pages Document",
  numbers: "Numbers Spreadsheet", usdz: "Universal Scene Description Package", obj: "Geometry Definition File Format",
  stl: "Standard Tesselated Geometry File Format",
};

// MARK: Built

const linked = /\]\(([^)\n]+)\)/gu;
const quoted = /`([^`\n]{3,300})`/gu;
// Plain absolute paths. The first is the Mac's; the second is the same idea for "C:\Users\me\page.html".
// (A drive letter in front means the second one has it: "C:/Users/…" is not also "/Users/…".)
const bare = /(?<![\p{L}\p{N}_(\[`/])(?<!(?<![A-Za-z])[A-Za-z]:)((?:\/(?:Users|tmp|private|var|Volumes|opt|home)|~)\/[^\s`"'<>)\]]+\.[A-Za-z0-9]{2,7})/gu;
const bareWindows = /(?<![\p{L}\p{N}_(\[`/\\:])((?:[A-Za-z]:|~)[\\/][^\s`"'<>)\]]+\.[A-Za-z0-9]{2,7})/gu;
const address = /https?:\/\/[^\s`"'<>)\]]+/gu;

/** Where each match starts, and what it caught. */
function captures(regex, text, group) {
  const out = [];
  for (const found of text.matchAll(regex)) {
    if (found[group] === undefined) continue;
    const at = group === 0 ? found.index : found.index + found[0].indexOf(found[group]);
    out.push({ at, text: found[group] });
  }
  return out;
}

/** Works out what a turn made that is worth showing. */
export const Built = {
  pictures: new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "tif", "bmp"]),
  web: new Set(["html", "htm", "svg"]),
  documents: new Set(["pdf", "md", "csv", "rtf", "mp4", "mov", "m4v", "mp3", "wav", "m4a", "docx", "xlsx",
                      "pptx", "key", "pages", "numbers", "usdz", "obj", "stl"]),
  writers: new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]),
  most: 8,

  showable(path) {
    const ext = extension(path);
    return Built.pictures.has(ext) || Built.web.has(ext) || Built.documents.has(ext);
  },

  /**
   * The things one turn made, given which files are there. `exists(path)` is true for a file that is on disk
   * and is not a folder. `places` comes from Paths.places. Built.things (previews.js) asks the core and calls this.
   * @returns {import("../types.js").PreviewTarget[]}
   */
  work(turn, { box, folder, asked = "", places, exists, most = Built.most }) {
    const out = [];
    const seen = new Set();
    let shots = [];
    // Already in the conversation as pictures of their own.
    for (const item of turn) {
      if (item.kind === "picture" && item.picture?.path) seen.add(Paths.key(Paths.standardize(item.picture.path)));
    }
    // Another box's files are never shown here, whatever a reply says.
    const { boxes, own, home } = places;

    const add = raw => {
      let path = raw.replace(/^[\t\p{Zs}]+|[\t\p{Zs}]+$/gu, "");
      if (path.startsWith("<") && path.endsWith(">")) path = path.slice(1, -1);
      if (path.startsWith("file://")) {
        path = Paths.fromFileURL(path);
      } else if (path.includes("%")) {
        try { path = decodeURIComponent(path); } catch { /* not percent-encoded after all */ }
      }
      if (path.startsWith("~/") || path.startsWith("~\\")) path = home + path.slice(1);
      // "file.html:12" and "file.md#L3" point into a file.
      const mark = /(:\d+(:\d+)?|#L?\d+.*)$/.exec(path);
      if (mark) path = path.slice(0, mark.index);
      if (path === "" || out.length >= most) return;
      let whole;
      if (Paths.isAbsolute(path)) whole = path;
      else if (folder) whole = Paths.join(folder, path);
      else return;
      const file = Paths.standardize(whole);
      if (!Built.showable(file) || seen.has(Paths.key(file))) return;
      if (Paths.isInside(file, boxes) && !Paths.isInside(file, own)) return;
      if (!exists(file)) return;
      seen.add(Paths.key(file));
      out.push(PreviewTarget.file(file));
    };

    const pages = [];
    const pictures = [];
    // What you typed and what tools brought back: an address found there was not made up by the engine.
    let given = asked;
    for (const item of turn) {
      if (item.kind === "tool") {
        const call = item.tool;
        if (!call.running && !call.isError && Built.writers.has(call.name) && call.path) add(call.path);
        if (call.isMCP) shots = shots.concat(call.pictures || []);
        if (call.result != null) given += "\n" + call.result;
      } else if (item.kind === "assistant") {
        const text = item.text || "";
        for (const path of Built.mentions(text)) add(path);
        for (const page of Built.localPages(text)) if (!pages.includes(page)) pages.push(page);
        for (const picture of WebPictures.links(text)) if (!pictures.includes(picture)) pictures.push(picture);
      }
    }
    // What tools captured (a screenshot, say): the latest few.
    for (const shot of shots.slice(-4)) {
      if (out.length < most && !seen.has(Paths.key(shot)) && exists(shot)) {
        seen.add(Paths.key(shot));
        out.push(PreviewTarget.file(shot));
      }
    }
    for (const page of pages.slice(0, 2)) if (out.length < most) out.push(PreviewTarget.page(page));
    for (const picture of pictures.slice(0, 4)) {
      if (out.length < most) out.push(PreviewTarget.remote(picture, given.includes(picture)));
    }
    return out;
  },

  /** Every file `work` would want to know about, so the core can be asked about all of them at once. */
  candidates(turn, { box, folder, asked = "", places }) {
    const wanted = [];
    Built.work(turn, { box, folder, asked, places, most: Infinity, exists: path => { wanted.push(path); return true; } });
    return wanted;
  },

  /** File paths a reply points at: links, `code`, and plain absolute paths, in the order it names them. */
  mentions(text) {
    if (!text.includes(".")) return [];
    let found = captures(linked, text, 1).filter(hit => {
      const lower = hit.text.toLowerCase();
      return !(lower.startsWith("http") || lower.startsWith("mailto:") || lower.startsWith("#"));
    });
    found = found.concat(captures(quoted, text, 1).filter(hit => !hit.text.includes("://")));
    found = found.concat(captures(bare, text, 1));
    found = found.concat(captures(bareWindows, text, 1).filter(hit => !hit.text.startsWith("~/")));
    return found.sort((a, b) => a.at - b.at).map(hit => hit.text);
  },

  /** True for an address on this computer. (The Swift's name, kept so the two read side by side.) */
  isThisMac(url) {
    const read = typeof url === "string" ? parseAddress(url) : url;
    if (!read || (read.scheme !== "http" && read.scheme !== "https") || !read.host) return false;
    const host = read.host.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  },

  /**
   * Addresses on this computer a reply points at, such as a dev server it started. The address is read the
   * way a browser reads it, so a look-alike such as localhost.example.com is not one.
   */
  localPages(text) {
    if (!text.includes("://")) return [];
    const out = [];
    for (const found of captures(address, text, 0)) {
      const url = parseAddress(trimPunctuation(found.text));
      if (url && Built.isThisMac(url) && url.user === null) out.push(url.absoluteString);
    }
    return out;
  },
};

// MARK: WebPictures

const embedded = /!\[[^\]\n]*\]\(\s*<?(https:\/\/[^)\s>]+)/gu;
const linkedPicture = /(?<!!)\[([^\]\n]*)\]\(\s*<?(https:\/\/[^)\s>]+)/gu;
const barePicture = /(?<![(<\p{L}\p{N}_])https:\/\/[^\s`"'<>)\]]+/gu;
const hint = /(?<![\p{L}\p{N}_])(svg|png|jpe?g|gif|webp|image|images|picture|pictures|photo|photos|logo|icon|screenshot|illustration)(?![\p{L}\p{N}_])/iu;

/**
 * Pictures on the web that a reply links to. This half finds them and says whether one may be asked for at
 * all; the fetching, checking and keeping is the core's (previews.js: WebPictures.kept and WebPictures.load).
 */
export const WebPictures = {
  kinds: new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "heic", "bmp", "tiff", "tif"]),
  limit: 12 * 1024 * 1024,

  /** Only a public https address, read the way a browser reads it. */
  allowed(url) {
    const read = typeof url === "string" ? parseAddress(url) : url;
    if (!read || read.scheme !== "https" || read.user !== null || read.password !== null) return false;
    const host = read.host.toLowerCase();
    if (!host.includes(".") || host.includes(":")) return false;
    if (/^[\p{N}.]+$/u.test(host)) return false;
    for (const ending of [".local", ".localhost", ".internal", ".lan", ".home", ".home.arpa", ".test", ".invalid"]) {
      if (host.endsWith(ending)) return false;
    }
    return read.absoluteString.length <= 2000;
  },

  address(raw) {
    const url = parseAddress(trimPunctuation(raw));
    return url && WebPictures.allowed(url) ? url : null;
  },

  /**
   * The pictures a reply links to, in the order it names them: embedded pictures, links that end in a
   * picture's file type or call themselves one, and plain addresses of picture files.
   * @returns {string[]} addresses
   */
  links(text) {
    if (!text.includes("https://")) return [];
    const found = [];
    for (const hit of text.matchAll(embedded)) {
      const url = WebPictures.address(hit[1]);
      if (url) found.push({ at: hit.index, url: url.absoluteString });
    }
    for (const hit of text.matchAll(linkedPicture)) {
      const url = WebPictures.address(hit[2]);
      if (!url) continue;
      if (WebPictures.kinds.has(addressExtension(url)) || hint.test(hit[1])) found.push({ at: hit.index, url: url.absoluteString });
    }
    for (const hit of text.matchAll(barePicture)) {
      const url = WebPictures.address(hit[0]);
      if (url && WebPictures.kinds.has(addressExtension(url))) found.push({ at: hit.index, url: url.absoluteString });
    }
    const out = [];
    for (const hit of found.sort((a, b) => a.at - b.at)) if (!out.includes(hit.url)) out.push(hit.url);
    return out;
  },

  /** WebPictures.Problem: the case names, and what each says. */
  Problem: {
    notAllowed: "That address can't be loaded from here.",
    notAPicture: "That link isn't a picture.",
    tooBig: "That picture is too big to show here.",
    unreachable: "Couldn't load the picture.",
  },

  /** The site a picture is on, for "Picture on …". */
  site(url) { return parseAddress(url)?.host || "the web"; },
};

// MARK: ResultPictures

/**
 * Pictures that come back inside a tool's result (a screenshot from an MCP server, say). This works out which
 * blocks are pictures and what each file is called; previews.js hands them to the core to be written.
 * @returns {{index:number, name:string, mediaType:string, data:string|null}[]}
 */
export function resultPictures(content, id) {
  if (!Array.isArray(content)) return [];
  const stem = [...String(id)].filter(ch => /[\p{L}\p{N}_-]/u.test(ch)).join("");
  const out = [];
  content.forEach((block, index) => {
    if (!block || typeof block !== "object" || block.type !== "image") return;
    const source = block.source && typeof block.source === "object" ? block.source : null;
    const declared = source?.media_type ?? block.mimeType ?? block.mime_type;
    const type = typeof declared === "string" ? declared : "image/png";
    const ext = type.includes("jpeg") || type.includes("jpg") ? "jpg" : type.includes("gif") ? "gif" : type.includes("webp") ? "webp" : "png";
    const encoded = source?.data ?? block.data;
    out.push({ index, name: `${stem === "" ? "result" : stem}-${index}.${ext}`, mediaType: type,
               data: typeof encoded === "string" && /[A-Za-z0-9+/]/.test(encoded) ? encoded : null });
  });
  return out;
}

// MARK: TileGrid

/**
 * TileGrid.columns: as many equal columns as fit, none narrower than `least` (unless only one fits) or wider
 * than `most`. @returns {[number, number]} how many, and how wide each is
 */
export function tileColumns(width, count, { least, most, gap }) {
  if (!Number.isFinite(width) || width <= 0) return [Math.max(1, count), most];
  const fit = Math.max(1, Math.floor((width + gap) / (least + gap)));
  const each = Math.min(most, (width - (fit - 1) * gap) / fit);
  return [fit, Math.max(1, each)];
}
