# The frame of Chat and Code: what it asks of the core

For `ui/js/engineview/index.js` and the files beside it (`header.js`, `sidebar.js`, `composer.js`, `mcp.js`,
`usage.js`, `frame-*.js`): the port of `EnginePane`, `EngineHeader`, `EngineSidebar`, `Composer`, `UsagePanel`
and `MCPPanel` in `mac/Sources/GBox/EngineView.swift`. Everything here is what AppKit did for those views on the Mac.
Each call has a stand-in in `ui/js/dev/fake-frame.js` (`mock(...)`), so the page works in a plain browser.

Rules that hold for all of them:

- None takes an environment, and none reads a file the person did not hand over. The only file contents that
  ever reach the page are pictures the person picked, dropped or pasted (`frame.pictureData`).
- A path is the PC's own form (`C:\Users\me\site`), returned exactly as the engine should be given it.
- An "entry" below is `{path: string, isDirectory: boolean}`.

## Calls

| call | arguments | answer | Swift |
| --- | --- | --- | --- |
| `frame.pickFolder` | | path, or `null` if cancelled | `FolderPicker.pick` (`NSOpenPanel`) |
| `frame.pickFiles` | `{directories: boolean}` | entry[] (empty if cancelled) | `Composer.chooseFiles` (`NSOpenPanel`) |
| `frame.pictureData` | `{path}` | `{data: base64, mediaType}` or `null` | the reading half of `Attachment.file` (`NSImage(contentsOf:)`) |
| `frame.clipboardFiles` | | entry[] (empty if the clipboard holds no files) | the first half of `Composer.pasteAttachments` (`NSPasteboard` file URLs) |
| `frame.gitBranch` | `{folder}` | branch name, short commit, or `null` | `GitInfo.branch(of:)` |
| `frame.showInFileManager` | `{path}` | | `NSWorkspace.shared.activateFileViewerSelecting` |
| `frame.savedMCP` | `{box}` | `string[]`, sorted | `MCPPanel.reload`: `CodexRuntime.savedMCP(box).keys.sorted()` for a Codex box, `IsolationAudit.mcpServers(Paths.codeConfig(box)).keys.sorted()` for a Claude box |

### `frame.pickFolder`

The system's folder dialog, modal to the window. Folders only, one only; the button reads
**Use this folder** (`panel.prompt`). Answers the chosen folder's path, or `null`. Used by "Choose folder…" on
the empty Code card and by "Change folder…" in the header's folder menu.

### `frame.pickFiles`

The system's open dialog, modal to the window, many at once; the button reads **Attach**. Files always; folders
too when `directories` is true (the Code tab). On Windows one dialog cannot offer both files and folders, so with
`directories: true` the core should show the files dialog with a way to switch to "a folder" (or two entries in
the page's own menu, if the shell prefers; say so and the frame will follow). Each answer says whether it is a folder.

### `frame.pictureData`

Reads one picture file whole, for the composer to scale down in the page (longest side 1568 to send, 220 for
the thumbnail; PNG, or JPEG at 0.85 when the PNG is over 1.5 MB: `Attachment.picture`).

- Only for a path the core itself handed to this window, through `frame.pickFiles`, `frame.clipboardFiles` or a
  `frame.drop`, since the window opened. Any other path: refuse. The page cannot use this to read the disk.
- Only when the extension is one of `png jpg jpeg gif webp heic tiff tif bmp` (`Attachment.imageTypes`); else `null`.
- `mediaType` is the file's real kind (`image/png`, `image/jpeg`, …). The page decodes it itself; if the web view
  cannot decode a kind (HEIC and TIFF, usually), the core should answer with the picture converted to PNG, or
  `null`, and the file is then attached as a plain path, as the Mac does when `NSImage` cannot read one.
- Refuse files over 64 MB rather than send them across.

### `frame.clipboardFiles`

The files on the clipboard (`CF_HDROP`), when someone copied files in the file manager and pastes into the
message. Nothing else about the clipboard: a pasted picture (a screenshot) and pasted text come to the page
through the web view's own paste event and need no call. Paths answered here count as handed over for
`frame.pictureData`.

### `frame.gitBranch`

The branch a folder is on, for the chip in the Code header. Reads one small file and nothing else: looks for
`.git/HEAD` in the folder, then in up to 11 parents, stopping at the first one that can be read as text. The
text is trimmed; `ref: refs/heads/x` answers `x`; anything else answers its first 7 characters (a bare commit);
an empty file or none found answers `null`. Never runs `git`. (As on the Mac, a worktree, whose `.git` is a file,
shows no branch.)

### `frame.showInFileManager`

Opens File Explorer with the folder selected (`explorer /select,`). Only for a folder that is this box's
current working folder or one of its recent folders (`EngineState.folder`, `EngineState.recentFolders`); refuse others.

### `frame.savedMCP`

The names of the MCP servers saved in this box's own engine settings, sorted, so the MCP panel can list servers
that are saved but not running and offer "Remove". Reads only the box's own settings file. Refused for a locked
box like every call that names a box. (Adding and removing go through the engine model, `hub.addMCP` and
`hub.removeMCP`, which use `engine.run`.)

## Event

`frame.drop`: `{phase: "over" | "leave" | "drop", x, y, items: entry[]}`.

Files dragged from the file manager onto the window. A web view never learns a dropped file's path, so the core
keeps the window's native file drop and tells the page: `over` as the drag moves (at most once a frame), `leave`
when it goes away or ends without a drop, `drop` when let go. `x`, `y` are CSS pixels in the page. `items` are
the files being dragged, on every phase (the Code card accepts only a folder, and shows it while hovering).
Paths in a `drop` count as handed over for `frame.pictureData`. The page decides what is under the pointer
(`useDropTarget` in `frame-attachment.js`): the composer (`Composer.onDrop`, files and pictures) or the empty
Code card (`EngineBody.chooseFolder.onDrop`, a folder). A drop anywhere else does nothing; the core must not
navigate the window to the file.

In a plain browser (`!inApp`) the same module listens to HTML drag events instead, so pictures can be dropped
on the harness; there a non-picture file has only its name.

## What needs no call

- Copying a folder's path ("Copy path"): `navigator.clipboard.writeText`.
- A pasted screenshot: the paste event's own `image/*` item, named "Pasted image".
- Sign-in, sign-out, the engine, usage figures, recents: the engine model (`js/engine/`) and the shell
  (`signInEngine`, `cancelEngineSignIn`).
- Whether the sidebar is shown (`@AppStorage("gbox.engineSidebar")`): `localStorage["gbox.engineSidebar"]`.

## Requests (things outside the frame's own files)

- `ui/js/dev/index.js`: please `import "./fake-frame.js";` so the stand-ins above answer in the main dev page too.
- `ui/js/types.js`, `Attachment`: the frame adds `isDirectory: boolean` (a dropped folder shows a folder icon,
  as `Attachment.file` learns from the file system on the Mac). Harmless to the engine model, which reads `path`.
- The frame imports `signInEngine` and `cancelEngineSignIn` from `ui/js/shell/signin.js`, as its brief said. Those
  functions are in `ui/js/shell/engines.js` today and no `signin.js` exists. Either add `signin.js` re-exporting
  them, or change the one import line at the top of `ui/js/engineview/index.js`.
- Icons: `ui/js/icons/frame.json` uses the names `square.and.pencil@regular` and `plus@regular` because the
  shell and base maps give those symbols a bold weight and the frame's are regular. If `tools/icons.py` should
  spell weights another way, rename there and in `header.js` / `sidebar.js`.
- Menus and pop-overs: the frame has its own (`frame-menu.js`: `MenuButton`, `Popover`), written before
  `shell/ui.js` had any. If one look is wanted for both, the frame's can be swapped for the shell's; the items are
  plain data (`{title, checked, action, items, section, divider, disabled}`).
- Tooltips use the shell's `data-help` attribute (`HelpTags` in `shell/ui.js`); the frame shows none where that
  is not mounted.

## Settled by the shell

- `frame.pickFiles` also takes `kind: "files" | "folders"`. With `"folders"` the core shows the folder dialog
  (many at once); otherwise the files dialog. The composer asks for folders on a Shift-click in Code on Windows.
- `frame.pictureData` answers `null` for HEIC and TIFF (the web view can't decode them); they attach as plain files.
- `frame.showInFileManager` checks the path against the working folders of every open box.
- All seven calls and the `frame.drop` event are in `src-tauri/src/frame.rs`, `core.rs` and `main.rs`.
