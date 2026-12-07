// Attachment (Engine.swift): an image or file waiting in the message box, and how one is made from a file
// that was picked, dropped or pasted. Also where dropped files come in from.
//
// A picture is read and scaled here, in the page, exactly as Attachment.picture does on the Mac: the longest
// side at most 1568 for what is sent and 220 for the thumbnail, PNG unless that is over 1.5 MB, then JPEG.
// Anything else is sent as its path, which the engine opens itself.
import { baseName, extension, useEffect, useRef, useState } from "../lib.js";
import { call, on, inApp } from "../bridge.js";

/** @typedef {import("../types.js").Attachment} AttachmentShape */
/** A file as the core names one: { path, isDirectory }. In a plain browser `file` carries the File itself. */

function newID() { return crypto.randomUUID().toUpperCase(); }

function plain(name, path, isDirectory) {
  // isDirectory stands for Swift's url.hasDirectoryPath, which the chip's icon asks about.
  return { id: newID(), name, path, imageData: null, mediaType: null, thumbnail: null, isDirectory: !!isDirectory };
}

function bytesOf(base64, type) {
  const text = atob(base64), bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at++) bytes[at] = text.charCodeAt(at);
  return new Blob([bytes], { type });
}

function dataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Attachment.render: the picture drawn with its longest side at most `longest`. */
function renderPicture(image, longest, backdrop) {
  const scale = Math.min(1, longest / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.trunc(image.width * scale));
  canvas.height = Math.max(1, Math.trunc(image.height * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  if (backdrop) { context.fillStyle = backdrop; context.fillRect(0, 0, canvas.width, canvas.height); }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}
const encode = (canvas, type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));

export const Attachment = {
  imageTypes: new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff", "tif", "bmp"]),

  isImage(attachment) { return attachment.imageData != null; },

  /**
   * Attachment.file(url): a file from disk. Pictures are sent as pictures, anything else as a file the engine
   * can open. A picture this page cannot read (HEIC, TIFF) goes as a file, as it does on the Mac when
   * NSImage cannot open it.
   * @returns {Promise<AttachmentShape>}
   */
  async file(entry) {
    const { path, isDirectory = false, file = null } = typeof entry === "string" ? { path: entry } : entry;
    if (!isDirectory && Attachment.imageTypes.has(extension(path))) {
      try {
        let blob = file;
        if (!blob) {
          const got = await call("frame.pictureData", { path });
          blob = got ? bytesOf(got.data, got.mediaType) : null;
        }
        const made = blob ? await Attachment.picture(blob, baseName(path)) : null;
        if (made) return made;
      } catch (error) {
        console.warn("could not read picture", path, error);
      }
    }
    return plain(baseName(path), path, isDirectory);
  },

  /**
   * Attachment.picture(image, name): a picture, scaled down if it is larger than the engine can use.
   * `source` is the picture's bytes (a Blob or File).
   * @returns {Promise<AttachmentShape|null>}
   */
  async picture(source, name) {
    let image;
    try { image = await createImageBitmap(source); } catch { return null; }
    try {
      if (!image.width || !image.height) return null;
      const sent = renderPicture(image, 1568, null);
      if (!sent) return null;
      let data = await encode(sent, "image/png");
      let type = "image/png";
      if ((data?.size || 0) > 1_500_000) {
        // JPEG has no see-through: AppKit lays the picture on white.
        const flat = renderPicture(image, 1568, "#FFFFFF");
        data = flat ? await encode(flat, "image/jpeg", 0.85) : null;
        type = "image/jpeg";
      }
      if (!data) return null;
      const small = renderPicture(image, 220, "#FFFFFF");
      const thumbnail = small ? await encode(small, "image/jpeg", 0.8) : null;
      const whole = await dataURL(data);
      return { id: newID(), name, path: null, imageData: whole.slice(whole.indexOf(",") + 1), mediaType: type,
               thumbnail: thumbnail ? await dataURL(thumbnail) : null, isDirectory: false };
    } finally {
      image.close?.();
    }
  },
};

// MARK: Files dragged in

// In the app the core hears the drag (the page is never given a dropped file's path) and tells the page with
// "frame.drop" events: { phase: "over" | "leave" | "drop", items: [{ path, isDirectory }], x, y }, x and y in
// CSS pixels from the page's top left. Each drop target asks whether the pointer is over it.
// In a plain browser the page's own drag events stand in, and a file is known only by its name.
const targets = new Set();
let over = null;

function targetAt(x, y, items) {
  const under = document.elementFromPoint(x, y);
  let best = null;
  for (const target of targets) {
    const element = target.ref.current;
    if (!element || !under || !element.contains(under) || !target.accepts(items)) continue;
    if (!best || best.ref.current.contains(element)) best = target;   // the innermost one wins
  }
  return best;
}
function aim(next) {
  if (next === over) return;
  over?.setTargeted(false);
  over = next;
  over?.setTargeted(true);
}
on("frame.drop", ({ phase, items = [], x = 0, y = 0 }) => {
  if (phase === "leave") { aim(null); return; }
  const target = targetAt(x, y, items);
  if (phase === "drop") { aim(null); target?.onDrop(items); return; }
  aim(target);
});

function browserItems(transfer) {
  const out = [];
  const list = Array.from(transfer.items || []);
  Array.from(transfer.files || []).forEach((file, index) => {
    const entry = list[index]?.webkitGetAsEntry?.();
    out.push({ path: file.name, isDirectory: !!entry?.isDirectory, file });
  });
  return out;
}

/**
 * `.dropDestination(for: URL.self) { urls, _ in … } isTargeted: { … }`.
 *   accepts(items)  whether these files may be dropped here (while over the page, a browser can't say which
 *                   they are, so it is asked with an empty list)
 *   onDrop(items)   [{ path, isDirectory }]
 * Returns true while files are held over the element.
 */
export function useDropTarget(ref, { accepts = () => true, onDrop }) {
  const [targeted, setTargeted] = useState(false);
  const live = useRef({});
  live.current = { accepts, onDrop };
  useEffect(() => {
    const target = { ref, setTargeted, accepts: items => live.current.accepts(items), onDrop: items => live.current.onDrop(items) };
    targets.add(target);
    const element = ref.current;
    if (inApp || !element) return () => { targets.delete(target); if (over === target) over = null; };
    // The browser's own drag events.
    let depth = 0;
    const files = event => Array.from(event.dataTransfer?.types || []).includes("Files");
    const enter = event => { if (!files(event)) return; event.preventDefault(); depth += 1; setTargeted(true); };
    const move = event => { if (!files(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; };
    const leave = event => { if (!files(event)) return; depth = Math.max(0, depth - 1); if (!depth) setTargeted(false); };
    const drop = event => {
      if (!files(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth = 0;
      setTargeted(false);
      const items = browserItems(event.dataTransfer);
      if (live.current.accepts(items)) live.current.onDrop(items);
    };
    element.addEventListener("dragenter", enter);
    element.addEventListener("dragover", move);
    element.addEventListener("dragleave", leave);
    element.addEventListener("drop", drop);
    return () => {
      targets.delete(target);
      element.removeEventListener("dragenter", enter);
      element.removeEventListener("dragover", move);
      element.removeEventListener("dragleave", leave);
      element.removeEventListener("drop", drop);
    };
  }, []);
  return targeted;
}
