// Previews.swift: what a conversation can show beside itself. The deciding half is preview-logic.js, the half
// that asks the core is preview-core.js; this file is the views, and the one place other areas import from.
//
//   PreviewPanel   the panel beside the conversation
//   FileThumb      a small picture of any file
//   TileGrid       as many equal columns as fit
//   ShowPreview    `@Environment(\.showPreview)`: a context whose value is (target) => void
//   Built, WebPictures, ResultPictures, PictureLoader, PreviewTarget and its helpers
import { html, cls, createContext, useContext, useEffect, useLayoutEffect, useRef, useState, baseName, dirName, extension, hexCSS } from "../lib.js";
import { Icon, Hairline, Spinner, PrimaryButton, OutlineButton } from "../components.js";
import { words } from "../platform.js";
import { inApp } from "../bridge.js";
import { store } from "../store.js";
import { WebViewHost, closeWebView } from "../webview.js";
import { call } from "../bridge.js";
import { Clip, help } from "./frame-parts.js";
import { PreviewTarget, Paths, tileColumns, parseAddress } from "./preview-logic.js";
import { Built, WebPictures, PictureLoader, Files, BuiltChanges, scopeOf, setPlaces, copyText } from "./preview-core.js";

// ResultPictures (Previews.swift) is called by the engine model for every tool result, so it lives with it.
export { ResultPictures } from "../engine/index.js";
export { PreviewTarget, Paths, parseAddress, tileColumns, Built, WebPictures, PictureLoader, Files, BuiltChanges, scopeOf, copyText };

// The PreviewTarget helpers by their own names, for code that would rather not go through the object.
export const targetId = PreviewTarget.id, targetURL = PreviewTarget.url, targetName = PreviewTarget.name, targetKind = PreviewTarget.kind,
  targetSymbol = PreviewTarget.symbol, isPicture = PreviewTarget.isPicture, isWeb = PreviewTarget.isWeb, isPage = PreviewTarget.isPage,
  isRemote = PreviewTarget.isRemote, sameTarget = PreviewTarget.same;

// Where boxes are kept, for telling this box's files from another's (Paths.root in the Mac app).
setPlaces(box => Paths.places(box, store.state.root, store.state.home));

// MARK: Whose files

/** { box: id, folder }: the box a row belongs to and the folder its session works in. Conversation provides it. */
export const Scope = createContext(null);
const lastFolder = new Map();
/** Remembers the folder a box's conversation works in, for the panel beside it (which is given only the box). */
export function noteScope(scope) { if (scope?.box) lastFolder.set(scope.box, scope.folder || null); }
export function useScope() {
  const given = useContext(Scope);
  if (given) return given;
  const box = store.selectedBox;
  return scopeOf(box, box ? lastFolder.get(box.id) : null);
}

/** A tint as CSS: "4C8DFF", "#4C8DFF" or any CSS colour. */
export function tintCSS(tint) { return /^[0-9A-Fa-f]{6}$/.test(String(tint || "")) ? hexCSS(tint) : (tint || "var(--box)"); }

// MARK: Opening a preview from anywhere in a conversation

/** The default, as on the Mac: with no panel to show it in, the file or page opens in its own program. */
function openOutside(target) {
  const box = store.selectedBox;
  const scope = scopeOf(box, box ? lastFolder.get(box.id) : null);
  if (target.type === "file") Files.open(scope, target.path); else Files.openLink(scope, target.url);
}
/** Shows a file or page beside the conversation: `const showPreview = useContext(ShowPreview)`. */
export const ShowPreview = createContext(openOutside);

// MARK: Thumbnails

const thumbs = new Map();

/** A small picture of any file, as the file manager would show it. `url` is the file's path. */
export function FileThumb({ url, side = 34 }) {
  const scope = useScope();
  const [image, setImage] = useState(thumbs.get(Paths.key(url)) || null);
  useEffect(() => {
    let live = true;
    const hit = thumbs.get(Paths.key(url));
    setImage(hit || null);
    if (!hit) {
      Files.thumbnail(scope, url, side * 2).then(made => {
        if (!made) return;
        if (thumbs.size > 300) thumbs.clear();
        thumbs.set(Paths.key(url), made);
        if (live) setImage(made);
      });
    }
    return () => { live = false; };
  }, [url, side, scope.box, scope.folder]);
  return html`<span class="er-thumb" style=${{ width: side + "px", height: side + "px" }}>
    ${image ? html`<img src=${image} alt="" draggable=${false} />`
            : html`<span class="er-thumb-plain"><${Icon} name=${PreviewTarget.symbol(PreviewTarget.file(url))} size=${side * 0.56} /></span>`}
  </span>`;
}

// MARK: TileGrid

/**
 * As many equal columns as fit, each row as tall as its tallest tile.
 * <${TileGrid} least=${190} most=${330} gap=${10}>…tiles…<//>
 */
export function TileGrid({ least, most, gap, children }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  const tiles = (Array.isArray(children) ? children.flat(Infinity) : [children]).filter(child => child != null && child !== false);
  const [across, each] = tileColumns(width || Infinity, tiles.length, { least, most, gap });
  return html`<div ref=${ref} class="er-grid" style=${{ gap: gap + "px", gridTemplateColumns: width ? `repeat(${across}, ${each}px)` : `repeat(${across}, minmax(0, ${most}px))` }}>
    ${tiles}
  </div>`;
}

// MARK: The panel beside the conversation

/**
 * @param {{target: import("../types.js").PreviewTarget, tint: string, version: number, close: () => void,
 *          box?: object, session?: object}} props
 *   `version` goes up when the engine finishes a turn, so the panel shows the newest version.
 *   `box` (and `session`, for its folder) say whose files these are; left out, the box in front is meant.
 */
export function PreviewPanel({ target, tint, version, close, box, session }) {
  const [reloads, setReloads] = useState(0);
  const around = useScope();
  const id = box?.id ?? session?.box?.id ?? around.box;
  const scope = scopeOf(id, session?.folder ?? (id === around.box ? around.folder : null) ?? lastFolder.get(id));
  const home = store.state.home;
  const file = target.type === "file";
  const page = PreviewTarget.isPage(target);
  const open = () => file ? Files.open(scope, target.path) : Files.openLink(scope, target.url);

  const button = (symbol, label, action) => html`<button type="button" class="er-panel-button" aria-label=${label} ...${help(label)} onClick=${action}>
    <${Icon} name=${symbol} size=${11.5} />
  </button>`;

  let body;
  if (PreviewTarget.isWeb(target)) body = html`<${WebPreview} target=${target} token=${version + reloads * 1000} scope=${scope} />`;
  else if (PreviewTarget.isPicture(target)) body = html`<${PicturePreview} url=${target.path} token=${version} scope=${scope} />`;
  else if (file) body = html`<${QuickLookPreview} url=${target.path} token=${version} scope=${scope} tint=${tint} />`;
  else body = null;   // A picture on the web is never opened here: it is fetched, checked and shown as a file.

  return html`<${Scope.Provider} value=${scope}>
    <div class="er-panel" style=${{ "--tint": tintCSS(tint) }} role="group" aria-label=${`Preview of ${PreviewTarget.name(target)}`}>
      <div class="er-panel-head">
        <span class="er-panel-symbol"><${Icon} name=${PreviewTarget.symbol(target)} size=${12.5} /></span>
        <div class="er-panel-names">
          <${Clip} text=${PreviewTarget.name(target)} mode="middle" class="er-panel-name" />
          <${Clip} text=${page ? target.url : Paths.tilde(dirName(PreviewTarget.url(target)), home)} mode="head" class="er-panel-place" />
        </div>
        <span class="er-space eight" />
        ${PreviewTarget.isWeb(target) ? button("arrow.clockwise", "Reload", () => setReloads(count => count + 1)) : null}
        ${button("arrow.up.right", page ? "Open in your browser" : "Open in its own app", open)}
        ${!page && file ? button("folder", words.showInFileManager, () => Files.reveal(scope, target.path)) : null}
        ${button("xmark", "Close the preview", close)}
      </div>
      <${Hairline} />
      <div class="er-panel-body">${body}</div>
    </div>
  <//>`;
}

/** A picture, drawn large on a quiet backdrop with its size underneath. */
function PicturePreview({ url, token, scope }) {
  const [image, setImage] = useState(null);
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    let live = true;
    PictureLoader.full(url, scope).then(made => { if (live) { setImage(made); setLooked(true); } });
    return () => { live = false; };
  }, [url, token, scope.box, scope.folder]);
  return html`<div class="er-look">
    <div class="er-look-stage">
      ${image ? html`<img src=${image.url} alt="" style=${{ width: image.width + "px", height: image.height + "px" }}
                    draggable=${true} onDragStart=${event => dragFile(event, scope, url)} />`
        : looked ? html`<span class="er-look-gone">This picture's file is no longer there.</span>`
        : html`<${Spinner} />`}
    </div>
    ${image ? html`<div class="er-look-size">${Math.trunc(image.width)} × ${Math.trunc(image.height)}</div>` : null}
  </div>`;
}

/** Dragging a file out of the window: the core hands the file itself to wherever it is dropped. */
export function dragFile(event, scope, path) {
  if (inApp) { event.preventDefault(); Files.startDrag(scope, path); return; }
  event.dataTransfer?.setData("text/plain", path);
}

/**
 * A page, shown live in a web view of its own (kind "preview"): nothing from the box's sign-ins is available
 * to it, and nothing it saves outlives the preview. What it may open is the core's to decide (bridge/rows.md).
 */
function WebPreview({ target, token, scope }) {
  const id = "preview-" + scope.box;
  const file = target.type === "file";
  // In a plain browser there is no core to show a file: its text is read and shown from memory instead.
  const [standIn, setStandIn] = useState(null);
  useEffect(() => {
    if (inApp || !file) return undefined;
    let live = true, made = null;
    Files.readText(scope, target.path, 4 * 1024 * 1024).then(read => {
      if (!live || !read) return;
      const type = extension(target.path) === "svg" ? "image/svg+xml" : "text/html";
      made = URL.createObjectURL(new Blob([read.text], { type }));
      setStandIn(made);
    });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [file ? target.path : "", token]);

  // The same page again, newer: the view is told to load it afresh.
  const shown = useRef(null);
  useEffect(() => {
    const wanted = PreviewTarget.id(target);
    if (inApp && shown.current && shown.current.id === wanted && shown.current.token !== token) call("webview.reload", { id }).catch(() => {});
    shown.current = { id: wanted, token };
  }, [PreviewTarget.id(target), token]);
  useEffect(() => () => { closeWebView(id); }, [id]);

  const url = file ? (inApp ? target.path : standIn) : target.url;
  return html`<${WebViewHost} key=${inApp ? id : id + "|" + token} id=${id} box=${scope.box} kind="preview" url=${url} class="er-web" />`;
}

// What Quick Look shows on the Mac is shown here in three ways (Windows has nothing like it to borrow):
// a PDF in the preview web view, anything that is text as text, and the rest as a card that opens it.
const textKinds = new Set(["md", "markdown", "csv", "tsv", "txt", "text", "log", "json", "jsonl", "xml", "yaml", "yml", "toml", "ini", "obj",
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "scss", "py", "rb", "rs", "go", "swift", "kt", "java", "c", "h", "cpp", "hpp", "cs", "sh",
  "ps1", "bat", "sql", "lua", "luau", "php", "r"]);
const textLimit = 512 * 1024;

/** "12 KB", "1.4 MB": a file's size as the Mac writes it. */
export function sizeText(bytes) {
  if (!(bytes >= 0)) return "";
  if (bytes < 1000) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes, unit = -1;
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit += 1; }
  const shown = unit === 0 ? String(Math.round(value)) : (Math.round(value * 10) / 10).toString();
  return `${shown} ${units[unit]}`;
}

function QuickLookPreview({ url, token, scope, tint }) {
  const ext = extension(url);
  if (ext === "pdf") return html`<${WebPreview} target=${PreviewTarget.file(url)} token=${token} scope=${scope} />`;
  if (textKinds.has(ext)) return html`<${TextPreview} url=${url} token=${token} scope=${scope} tint=${tint} />`;
  return html`<${FilePreview} url=${url} token=${token} scope=${scope} tint=${tint} />`;
}

function TextPreview({ url, token, scope, tint }) {
  const [read, setRead] = useState(undefined);
  useEffect(() => {
    let live = true;
    Files.readText(scope, url, textLimit).then(answer => { if (live) setRead(answer); });
    return () => { live = false; };
  }, [url, token, scope.box, scope.folder]);
  if (read === undefined) return html`<div class="er-look"><div class="er-look-stage"><${Spinner} /></div></div>`;
  if (read === null) return html`<${FilePreview} url=${url} token=${token} scope=${scope} tint=${tint} />`;
  return html`<div class="er-text">
    <pre class="er-text-body selectable">${read.text}</pre>
    ${read.truncated ? html`<div class="er-text-more">The first ${sizeText(textLimit)} of ${sizeText(read.size)}. Open the file to see the rest.</div>` : null}
  </div>`;
}

function FilePreview({ url, token, scope, tint }) {
  const [facts, setFacts] = useState(undefined);
  useEffect(() => {
    let live = true;
    Files.stat(scope, [url]).then(answers => { if (live) setFacts((answers || [])[0] || null); });
    return () => { live = false; };
  }, [url, token, scope.box, scope.folder]);
  const target = PreviewTarget.file(url);
  const gone = facts === null || (facts && !facts.isFile);
  return html`<div class="er-file">
    <${FileThumb} url=${url} side=${72} />
    <div class="er-file-name selectable">${baseName(url)}</div>
    <div class="er-file-kind">${gone ? "This file is no longer there." : [PreviewTarget.kind(target), facts ? sizeText(facts.size) : ""].filter(Boolean).join("  ·  ")}</div>
    ${gone ? null : html`<div class="er-file-buttons">
      <${OutlineButton} compact onClick=${() => Files.reveal(scope, url)}>${words.showInFileManager}<//>
      <${PrimaryButton} compact hex=${/^#?[0-9A-Fa-f]{6}$/.test(String(tint || "")) ? String(tint).replace("#", "") : undefined} onClick=${() => Files.open(scope, url)}>Open<//>
    </div>`}
  </div>`;
}
