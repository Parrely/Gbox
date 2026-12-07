# The conversation's rows, Markdown and previews: what they ask of the core

Views: `ui/js/engineview/conversation.js`, `markdown.js`, `previews.js` and the `rows-*.js` / `preview-*.js` files
beside them. Every call below is made in one place, `ui/js/engineview/preview-core.js`, and has a stand-in in
`ui/js/dev/scenes.js`.

On the Mac these views read the disk and the network themselves. Here the core does, and the core decides what a
box may touch.

## The rule every call follows

Every call names a box by `box` (its `id`). Calls about a file also carry `folder`: the working folder of the
session the row belongs to (`EngineSession.folder`), or `null`. **`folder` is a claim, not a permission.** The core
must check it against what it knows itself: it is this box's chat home, or a folder this box's Code tab has been
given (`EngineState.codeFolder` / `recentFolders`). A `folder` that is neither is treated as `null`.

A path is **allowed** when, after the core has made it absolute and resolved `..`, links and junctions, it lies

1. inside the box's own folders (everything under the box's folder in `Paths.root`, which includes its temp space
   and `pictures` folder), or
2. inside the checked `folder`.

For any path that is not allowed the core answers as if the file were not there (`null`, `isFile: false`) and does
nothing. It must also refuse: a box that is locked or unknown; a path inside another box; a relative path; a path
with a NUL in it; device paths (`\\.\`, `\\?\` other than a plain long path, `CON`, `NUL` …); alternate data
streams (`file.png:stream`).

This is stricter than the Mac app, which will show any existing file that is not inside another box (see
"Differences" at the end).

## Files

| call | arguments | answer | Swift |
| --- | --- | --- | --- |
| `rows.stat` | `{box, folder, paths: string[]}` (at most 64 paths) | `[{path, isFile, size, modified}]`, one per path, in order. `path` is echoed exactly as given. `isFile` is true only for an existing file that is not a folder. `size` in bytes, `modified` in ms since 1970 (`0` / `null` when not a file) | `FileManager.fileExists(atPath:isDirectory:)` in `Built.things`; attributes for the preview card |
| `rows.pictureShape` | `{box, folder, path}` | width over height as a number, or `null` | `PictureLoader.shape`: read from the file's header alone (pixel width and height; swapped when the EXIF orientation is 5 to 8) |
| `rows.picture` | `{box, folder, path, max}` | `{url, width, height}` or `null`. `url` is a `data:image/png` or `data:image/jpeg` URL of the picture scaled down so its longer side is at most `max` pixels (never scaled up), with its EXIF orientation applied; `width` and `height` are the pixels of what is returned | `PictureLoader.load` (`max` 1100) and `PictureLoader.full` (`max` 3200): `CGImageSourceCreateThumbnailAtIndex` with `…FromImageAlways`, `…WithTransform` |
| `rows.thumbnail` | `{box, folder, path, side}` | a `data:` URL of a picture at most `side` pixels square, as the file manager would show the file (its thumbnail, else its icon), or `null` | `FileThumb`: `QLThumbnailGenerator`, falling back to `NSWorkspace.icon(forFile:)`. On Windows: `IShellItemImageFactory::GetImage` |
| `rows.readText` | `{box, folder, path, limit}` | `{text, truncated, size}` or `null`. `text` is at most `limit` bytes of the file, read as UTF-8 (a character cut in half at the end is dropped; bytes that are not UTF-8 become U+FFFD); `size` is the whole file's size in bytes | none: stands in for Quick Look showing a text file (`QuickLookPreview`) |
| `rows.open` | `{box, folder, path}` | | `NSWorkspace.shared.open(fileURL)` |
| `rows.reveal` | `{box, folder, path}` | | `NSWorkspace.shared.activateFileViewerSelecting([url])` |
| `rows.copyPicture` | `{box, folder, path}` | `true` when it is on the clipboard | `PictureTile.copy`: the file itself (so it pastes as a file) and its picture (so it pastes as a picture) |
| `rows.startDrag` | `{box, folder, path}` | | `.onDrag { NSItemProvider(contentsOf: url) }`: begins a drag of the file out of the window (Tauri's drag-out); called from `dragstart`, which the page cancels |
| `rows.openLink` | `{box, url}` | | `NSWorkspace.shared.open(url)` for a link in a reply, a card for a page, "Open link" on a web picture |

What each must refuse, beyond the rule above:

- `rows.picture`, `rows.pictureShape`: a file larger than 64 MiB, or whose picture is more than 16384 pixels on a
  side or 120 megapixels (answer `null`, do not decode). `max` is clamped to 16 … 3200. Only the first frame of
  an animation. Never run anything in the file: an SVG is not a picture here (`Built.pictures` has no `svg`).
- `rows.thumbnail`: `side` is clamped to 16 … 256. Must not start the file or a handler that runs it.
- `rows.readText`: `limit` is clamped to 4 MiB (the views ask for 512 KiB, and 4 MiB only for the browser stand-in
  of a page). A file that is not a regular file (a pipe, a device) is refused.
- `rows.open`: only a file whose extension is one `Built.showable` knows (pictures: png jpg jpeg gif webp heic tiff
  tif bmp; pages: html htm svg; documents: pdf md csv rtf mp4 mov m4v mp3 wav m4a docx xlsx pptx key pages numbers
  usdz obj stl). Anything else, and above all anything Windows would run (exe com bat cmd ps1 vbs js msi lnk scr
  hta url …), is refused: the Mac app can only ever reach `open` for those kinds, so nothing is lost. Open with
  the shell's "open" verb for the file, never by building a command line.
- `rows.reveal`: selects the file in the file manager; refused when the file is not there.
- `rows.copyPicture`: only a file with one of the picture extensions above.
- `rows.openLink`: only `http:` and `https:`, at most 2000 characters, parsed by the core's own URL parser (not
  handed to a shell as text); no user name or password in it; handed to the default browser only. Every other
  scheme (`file:`, `claude:`, `codex:`, `ms-…:`, `mailto:` …) is refused. The interface filters the same way before
  calling, so a refusal here means something is wrong.

## Pictures on the web (Previews.swift: `WebPictures`)

A reply may link to a picture on the web. `Built.work` finds the links and marks each `known` (the address was in
what the user typed or in a tool's result) or not; that logic is in `preview-logic.js` as the Swift wrote it. A
`known` picture, or any picture in a box set to always show them (`Box.webPictures`), is fetched at once; any other
waits for the user's click ("Show"), since fetching it tells that site somebody looked. The interface calls:

| call | arguments | answer | Swift |
| --- | --- | --- | --- |
| `rows.webPictureKept` | `{box, url}` | the path of the picture if this box already fetched it, else `null`. Never touches the network | `WebPictures.kept(_:box:)` |
| `rows.webPictureLoad` | `{box, url}` | `{path}` or `{problem}` with `problem` one of `"notAllowed"`, `"notAPicture"`, `"tooBig"`, `"unreachable"` | `WebPictures.load(_:box:)` |

The core must enforce all of this itself (the interface checks the address too, in `WebPictures.allowed`, but the
core must not rely on that):

**The address** (`WebPictures.allowed`) → otherwise `notAllowed`, without asking the network:

- scheme exactly `https`; no user name, no password; at most 2000 characters
- the host, lower-cased, contains a `.` and no `:` (so no IPv6 literal), and is not made of digits and dots only
  (so no IPv4 literal)
- the host does not end in `.local`, `.localhost`, `.internal`, `.lan`, `.home`, `.home.arpa`, `.test`, `.invalid`
- parse with a real URL parser and judge the host *it* reports, so a spelling a network stack reads as another
  machine (`0x7f.1`, `2130706433`, a trailing dot, percent-escapes in the host) is refused

**The fetch** (`WebPictures.plan`, `WebPictures.fetch`, `Guard`):

- one GET, with headers `Accept: image/*` and `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) GBox` (the Mac
  sends `Mozilla/5.0 (Macintosh) GBox`), and nothing else of the user's: **no cookies sent or kept, no saved
  sign-ins, no client certificates, no cache**; never answer an authentication challenge (cancel it); no proxy
  credentials
- timeouts: 15 s for the request, 40 s in all
- a redirect is followed only to an address that passes the same address rules (so never to http, an IP address or
  a local name). The Mac leaves the number of redirects to the system; a small limit such as 5 is plenty
- status must be 200, else `unreachable`; any network failure is `unreachable`
- size: refuse with `tooBig` as soon as `Content-Length` says more than 12 MiB (12 × 1024 × 1024), and stop with
  `tooBig` when more than that has arrived, whatever the header said
- declared type: must start with `image/`, or be `application/octet-stream`, `binary/octet-stream`, `text/xml` or
  `application/xml` (or be missing); anything else, such as `text/html`, is `notAPicture`

**What is kept** (`WebPictures.store`):

- the bytes must decode as a picture, else `notAPicture` and nothing is kept
- PNG, JPEG, GIF and WebP are kept as they came; every other decodable kind is written again as PNG
- an SVG is drawn once to a PNG (longer side scaled into 800 … 1600 pixels, never more than 4096) and only the PNG
  is kept, so nothing inside it can ever run; while drawing it, scripts are off and nothing it refers to is fetched
- kept in the box's own temp space: `<box temp>/pictures/web-<FNV-1a 64-bit hash of the address, hex>.<ext>`; the
  folder is private to the user (the Mac's 0700 / 0600). `rows.webPictureKept` looks for exactly that file
- two asks for the same box and address share one fetch; another box fetches its own copy into its own space

**Suggested, beyond the Swift:** the Mac app judges the host by its name only. The core would do well to also
refuse when the name resolves to a loopback, private, link-local or unique-local address (and to connect to the
address it checked), so a public name pointing inwards cannot be used to reach the local network.

`Box.webPictures` is changed with the existing `store.setWebPictures {id, always}`.

## The preview's web view (Previews.swift: `WebPreview`, and a PDF in `QuickLookPreview`)

Shown through `js/webview.js`: `WebViewHost` with `id: "preview-<box id>"`, `kind: "preview"` and `url`, which is

- for a file (`html`, `htm`, `svg`, `pdf`): **the file's absolute native path**, exactly as it came from the
  engine (not a `file:` address);
- for a page: its address.

Reload is `webview.reload {id}` (sent when the reload button is pressed, and when a turn ends while the same file
or page is showing); closing the panel calls `closeWebView(id)`.

What the core must hold to (`WebPreview.Coordinator`), whatever the interface sends:

- a path is opened only if it is an absolute path to an existing file that is **allowed** by the rule at the top
  for that box, and its extension is `html`, `htm`, `svg` or `pdf`. The view may read other files only inside
  that file's own folder (`loadFileURL(_:allowingReadAccessTo: folder)`)
- an address is opened only if it is `http` or `https` on this computer: host `localhost`, `127.0.0.1` or `::1`
  (`Built.isThisMac`), with no user name in it. Cache is bypassed (`reloadIgnoringLocalCacheData`), timeout 15 s
- inside the view: `file:`, `about:`, `blob:` and `data:` navigations are allowed; `http`/`https` is allowed when
  it is on this computer or is not the main frame; any other main-frame `http`/`https` navigation is cancelled,
  and if it came from a click on a link it is handed to the default browser instead; every other scheme
  (`claude:`, `codex:`, …) is cancelled and never handed on
- a response the view cannot show (a download) is cancelled, never saved
- nothing is kept: no cookies, storage or cache outlive the view (`WKWebsiteDataStore.nonPersistent()`), and
  nothing of the box's sign-ins (the `kind: "web"` store) is reachable from it
- no back/forward gestures; new windows are not opened

## What does not go through the core

- Copying text (a reply, a code block, a link, a picture's caption) uses the page's clipboard
  (`navigator.clipboard.writeText`).
- `ResultPictures` (pictures inside a tool's result) is the engine model's (`ui/js/engine/transcripts.js`) and its
  calls are in the engine's note; `previews.js` re-exports it. The files it writes are in the box's temp
  `pictures` folder, which `rows.picture` can read.
- `Markdown` parses in the page; a picture in Markdown (`![alt](address)`) is shown as its description and never
  fetched.

## Requests (changes to files that are not this area's)

1. **`store.state.root`** must be `Paths.root` (the folder that holds `Boxes`), or the `Boxes` folder itself:
   `Paths.places` in `preview-logic.js` takes either. It is what tells "a file in another box" apart.
2. **`engineview/index.js`** passes `PreviewPanel` a `box` (it does) and may also pass `session`, so the panel
   knows the session's folder directly; without it the panel uses the folder the conversation last showed for
   that box, which is right in practice.
3. **Help tags**: rows use `help()` from `engineview/frame-parts.js` (`data-help`), which the shell draws.
4. `engineview/conversation.js` imports `Composer` from `engineview/composer.js` and `Clip`, `help` from
   `engineview/frame-parts.js`: those names need to stay.

## Differences from the Mac app, on purpose

- **Which files may be shown.** The Mac shows any existing, showable file a reply names unless it is inside
  another box. Here the interface keeps that same filter, and the core adds its own: only the box's own folders
  and the session's folder. A reply that names, say, a picture on the Desktop from a session working elsewhere
  gets no tile on Windows.
- **Quick Look.** Windows has nothing to borrow, so `QuickLookPreview` is three things: a PDF in the preview web
  view; text-like files (md, csv, txt, json, source code …) as text through `rows.readText`; everything else a
  card with the file's thumbnail, name, kind and size and "Open" / "Show in Explorer" buttons.
- **Links in a reply** open only when they are http or https. On the Mac a `mailto:` or app link would be handed
  to the system too.
