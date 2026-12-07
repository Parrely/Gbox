// EngineView.swift, "Pictures the engine made": PictureGallery, BuiltStrip, WebPictureTile, PillStyle, FileCard, PictureTile.
import { html, cls, baseName, useContext, useEffect, useState, useObservable } from "../lib.js";
import { Icon, Spinner } from "../components.js";
import { words } from "../platform.js";
import { store } from "../store.js";
import { Clip, help } from "./frame-parts.js";
import { ShowPreview, FileThumb, TileGrid, PreviewTarget, PictureLoader, WebPictures, Files, Paths, useScope, dragFile, copyText } from "./previews.js";
import { tileShape } from "./rows-logic.js";
import { equatable, sameItems, useFlash } from "./rows-parts.js";
import { useContextMenu } from "./rows-menu.js";

/** PictureRef(path:caption:) with the Swift's defaults. */
function pictureRef(path, caption = "") { return { path, caption, running: false, problem: null }; }

export const PictureGallery = equatable(function PictureGallery({ items, tint }) {
  return html`<${TileGrid} least=${190} most=${330} gap=${10}>
    ${items.filter(item => item.kind === "picture").map(item => html`<${PictureTile} key=${item.id} picture=${item.picture} tint=${tint} />`)}
  <//>`;
}, (a, b) => sameItems(a.items, b.items));

/** What a turn made, under its reply: pictures full size, everything else as a card that opens the preview. */
export const BuiltStrip = equatable(function BuiltStrip({ things, tint, box }) {
  const shots = things.filter(thing => PreviewTarget.isPicture(thing) || PreviewTarget.isRemote(thing));
  const rest = things.filter(thing => !PreviewTarget.isPicture(thing) && !PreviewTarget.isRemote(thing));
  return html`<div class="er-built">
    ${shots.length ? html`<${TileGrid} least=${190} most=${330} gap=${10}>
      ${shots.map(shot => shot.type === "remote"
        ? html`<${WebPictureTile} key=${PreviewTarget.id(shot)} url=${shot.url} known=${shot.known} box=${box} tint=${tint} />`
        : html`<${PictureTile} key=${PreviewTarget.id(shot)} picture=${pictureRef(shot.path)} tint=${tint} />`)}
    <//>` : null}
    ${rest.length ? html`<${TileGrid} least=${220} most=${320} gap=${8}>
      ${rest.map(thing => html`<${FileCard} key=${PreviewTarget.id(thing)} target=${thing} tint=${tint} />`)}
    <//>` : null}
  </div>`;
}, (a, b) => sameItems(a.things, b.things) && a.box.id === b.box.id);

/**
 * A picture on the web that the reply links to. It loads by itself when the address was already in
 * what you typed or what a tool brought back, or when this box is set to always show them;
 * otherwise it waits for a click, since loading it tells that site you looked.
 */
export function WebPictureTile({ url, known, box, tint }) {
  useObservable(store);
  const scope = useScope();
  const [path, setPath] = useState(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState(null);
  const always = store.box(box.id)?.webPictures === true;
  const site = WebPictures.site(url);
  const setAlways = value => store.do("setWebPictures", { id: box.id, always: value });

  const load = async () => {
    if (loading) return;
    setLoading(true);
    setProblem(null);
    const answer = await WebPictures.load(url, box);
    if (answer.path) setPath(answer.path); else setProblem(WebPictures.Problem[answer.problem]);
    setLoading(false);
  };

  useEffect(() => {
    let live = true;
    (async () => {
      let kept = path;
      if (kept === null) {
        kept = await WebPictures.kept(url, box);
        if (!live) return;
        if (kept) setPath(kept);
      }
      if (kept === null && (known || always)) load();
    })();
    return () => { live = false; };
  }, [url, always]);

  const [menu, openMenu] = useContextMenu(() => [
    { title: always ? "Ask Before Showing Web Pictures in This Box" : "Always Show Web Pictures in This Box", action: () => setAlways(!always) },
    { title: "Open Link in Browser", action: () => Files.openLink(scope, url) },
    { title: "Copy Link", action: () => copyText(url) },
  ]);

  if (path !== null) {
    return html`<div class="er-webtile shown" onContextMenu=${openMenu}>
      <${PictureTile} picture=${pictureRef(path, `From ${site}`)} tint=${tint} />${menu}
    </div>`;
  }
  return html`<div class="er-webtile edge" role="group" aria-label=${`Picture on ${site}`} ...${help(url)} onContextMenu=${openMenu}>
    ${loading ? html`
      <${Spinner} />
      <div class="er-webtile-note">Loading from ${site}…</div>
    ` : html`
      <${Icon} name=${problem === null ? "photo" : "photo.badge.exclamationmark"} size=${19} class="er-webtile-symbol" />
      <${Clip} text=${problem ?? `Picture on ${site}`} mode="middle" class="er-webtile-title" />
      ${problem === null ? html`
        <div class="er-webtile-buttons">
          <button type="button" class="er-pill strong" onClick=${load}>Show</button>
          <button type="button" class="er-pill" onClick=${() => setAlways(true)}>Always in this box</button>
        </div>
        <div class="er-webtile-small">Loading it tells that site you looked.</div>
      ` : html`<button type="button" class="er-pill" onClick=${() => Files.openLink(scope, url)}>Open link</button>`}
    `}
    ${menu}
  </div>`;
}

/** A file or page a turn made. Click to look at it beside the conversation. */
export function FileCard({ target, tint }) {
  const showPreview = useContext(ShowPreview);
  const scope = useScope();
  const page = PreviewTarget.isPage(target);
  const address = PreviewTarget.url(target);
  const open = () => page ? Files.openLink(scope, address) : Files.open(scope, address);
  const [menu, openMenu] = useContextMenu(() => [
    { title: "Preview", action: () => showPreview(target) },
    { title: page ? "Open in Browser" : "Open", action: open },
    page ? null : { title: words.showInFileManager, action: () => Files.reveal(scope, address) },
  ]);
  const drag = event => {
    if (page) { event.dataTransfer?.setData("text/uri-list", address); event.dataTransfer?.setData("text/plain", address); return; }
    dragFile(event, scope, address);
  };
  return html`<button type="button" class="er-filecard surface edge" aria-label=${`Preview ${PreviewTarget.name(target)}`}
      ...${help(page ? address : Paths.tilde(address, store.state.home))}
      draggable=${true} onDragStart=${drag} onClick=${() => showPreview(target)} onContextMenu=${openMenu}>
    ${page ? html`<span class="er-filecard-globe"><${Icon} name="globe" size=${17} /></span>` : html`<${FileThumb} url=${address} />`}
    <span class="er-filecard-words">
      <${Clip} text=${PreviewTarget.name(target)} mode="middle" class="er-filecard-name" />
      <span class="er-filecard-kind">${PreviewTarget.kind(target)}</span>
    </span>
    <span class="er-space four" />
    <span class="er-filecard-preview">Preview</span>
    ${menu}
  </button>`;
}

/** One picture: click to open it, drag it out, or use the buttons that appear on hover. */
export function PictureTile({ picture, tint }) {
  const showPreview = useContext(ShowPreview);
  const scope = useScope();
  const path = picture.path;
  const [image, setImage] = useState(path ? PictureLoader.cached(path) : null);
  const [looked, setLooked] = useState(false);
  const [known, setKnown] = useState(path ? PictureLoader.shape(path) : null);
  const [copied, flash] = useFlash(1200);

  useEffect(() => {
    if (!path) return undefined;
    let live = true;
    const hit = PictureLoader.cached(path);
    setImage(hit);
    setLooked(false);
    if (hit) { setLooked(true); return undefined; }
    // The shape comes first, from the file's header alone, so the tile has its final size before the picture is in.
    PictureLoader.askShape(path, scope).then(ratio => { if (live && ratio != null) setKnown(ratio); });
    PictureLoader.load(path, scope).then(made => { if (live) { setImage(made); setLooked(true); } });
    return () => { live = false; };
  }, [path]);

  let ratio = 1.6;
  if (image && image.height > 0) ratio = image.width / image.height;
  else if (path && known != null) ratio = known;
  const shape = tileShape(ratio);
  const note = picture.problem ?? (picture.running ? null : (looked && !image ? "This picture's file is no longer there." : null));

  const copy = () => { if (!path) return; Files.copyPicture(scope, path); flash(); };
  const reveal = () => { if (path) Files.reveal(scope, path); };
  const open = () => { if (path) Files.open(scope, path); };
  const preview = () => { if (image && path) showPreview(PreviewTarget.file(path)); };
  const [menu, openMenu] = useContextMenu(() => image && path ? [
    { title: "Preview", action: preview },
    { title: "Open", action: open },
    { title: words.showInFileManager, action: reveal },
    { title: "Copy Picture", action: copy },
    picture.caption ? { divider: true } : null,
    picture.caption ? { title: "Copy What Was Drawn", action: () => copyText(picture.caption) } : null,
  ] : []);
  const tool = (symbol, label, action) => html`<button type="button" class=${cls("er-tile-tool", { ok: symbol === "checkmark" })} aria-label=${label} ...${help(label)}
      onClick=${event => { event.stopPropagation(); action(); }}>
    <${Icon} name=${symbol} size=${symbol === "checkmark" ? 10.5 : 12} />
  </button>`;

  return html`<div class=${cls("er-tile edge", { ready: !!image, copied })} style=${{ aspectRatio: String(shape) }}
      role="img" aria-label=${picture.caption ? `Picture: ${picture.caption}` : "Picture"}
      ...${help(picture.caption || (path ? baseName(path) : ""))}
      draggable=${!!image} onDragStart=${event => { if (path) dragFile(event, scope, path); }}
      onClick=${preview} onContextMenu=${openMenu}>
    ${image ? html`<img class="er-tile-picture" src=${image.url} alt="" draggable=${false} />`
      : note ? html`<div class="er-tile-note"><${Icon} name="photo" size=${19} /><span>${note}</span></div>`
      : html`<div class="er-tile-wait"><${Spinner} /><span>${picture.running ? "Making a picture…" : "Loading…"}</span></div>`}
    ${image ? html`<div class="er-tile-tools">
      ${tool(copied ? "checkmark" : "doc.on.doc", "Copy the picture", copy)}
      ${tool("folder", words.showInFileManager, reveal)}
      ${tool("arrow.up.right", "Open in its own app", open)}
    </div>` : null}
    ${menu}
  </div>`;
}
