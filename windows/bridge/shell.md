# The shell: what it asks of the core

For `ui/js/shell/**` (entry `shell/app.js`, which exports `App`): the port of `ContentView`, `BoxPane`,
`DetailView`, `Sheets`, `ImportView`, the views at the bottom of `ChatEngine.swift` (`ChatView`, `ChatSessions`,
`ChatController`'s mirror), `Secrets.swift`'s panel and the menu commands of `GBoxApp.swift`.

Everything in `bridge/README.md` (`store.*`, the `store.changed` event, `js/webview.js`) is used as written
there and is not repeated. This note lists only what the shell needs beyond it. Every call below has a stand-in
in `ui/js/dev/mock-store.js` (`mock(...)`), so the page runs in a plain browser.

Rules that hold for all of them:

- A box is always named by its `id`. The core refuses any call for a box that is locked, or hidden and locked,
  exactly as the Swift guards do (`store.isLocked`, `isConcealed`), and never answers with anything about one.
- No call takes a path, a command line or an environment from the page. The page says which box; the core
  works out the folder, the file and the command itself.
- A failure the person should see is thrown as an error whose message is the Swift wording; the shell shows it
  in the alert (`store.errorMessage`), as `BoxStore.do` does.

## Calls

| call | arguments | answer | Swift |
| --- | --- | --- | --- |
| `window.close` | | | the red light / `performClose`: on Windows hides to the tray |
| `window.minimize` | | | `miniaturize` |
| `window.toggleMaximize` | | | `zoom` (also double-click on the drag strip) |
| `window.quit` | | | `NSApp.terminate` |
| `terminal.open` | `{id}` | | `TerminalCommands.openInTerminal(box)` |
| `box.reveal` | `{id}` | | `NSWorkspace.shared.activateFileViewerSelecting([Paths.boxRoot(box)])` (DetailView "Show in Finder", rail menu) |
| `box.editCodexConfig` | `{id}` | | `DetailView.editCodexConfig()` |
| `box.editDesktopMCP` | `{id}` | | `DetailView.editDesktopMCP()` |
| `shell.openExternal` | `{url}` | | `NSWorkspace.shared.open(url)` |
| `store.previewCommand` | `{name, id}` (`id` null for a new box) | `string`, e.g. `gbox-work` | `BoxEditor.commandPreview`: `"gbox-" + Slug.make(name, taken: others' slugs)` |
| `store.engineSignedIn` | `{id, name}` | | already real in the core; called by the engine hub, mocked here |
| `secrets.list` | `{id}` | `[{name, masked}]`, in saved order | `Secrets.load(box)` then `Secrets.masked(value)` |
| `secrets.add` | `{id, entries: [{name, value}]}` | `{problem: string or null}` | `Secrets.add(_:to:)` |
| `secrets.remove` | `{id, name}` | `{problem: string or null}` | `Secrets.remove(_:from:)` |
| `import.load` | `{id}` | see below | `ImportModel.load()`: `Importer.candidates()`, `currentAccount()`, `records(box)`, folder sizes |
| `import.run` | `{id, session}` | the new record (see below); throws with the Swift message | `Importer.importSession(_:into:progress:)` |
| `import.records` | `{id}` | record[] | `Importer.records(box)` |
| `chat.controller` | `{id}` | a `webview.state` object for view `"web:" + id` | `ChatSessions.controller(for:)` + `ChatController.init` |
| `webview.back` / `webview.forward` / `webview.reload` | `{id}` (the view id) | | `WKWebView.goBack/goForward/reload` (`ChatController.back/forward/reload`) |

### Window

The window has no system title bar; the page draws the three lights and its top 52 px strip carries
`data-tauri-drag-region`. `window.close` must hide to the tray and keep every box's page alive, as closing the
Mac window does (`applicationShouldTerminateAfterLastWindowClosed` is false). `window.quit` is the tray's Quit.

### `terminal.open`, `box.reveal`, `box.editCodexConfig`, `box.editDesktopMCP`

- `terminal.open`: a terminal window running the box's own command (`gbox-<slug>`), for an unlocked box only.
- `box.reveal`: the box's root folder, selected in Explorer.
- `box.editCodexConfig`: opens `Paths.codexHome(box)/config.toml` in a plain text editor (Notepad), creating the
  folder first; Codex boxes only.
- `box.editDesktopMCP`: opens the box's own `claude_desktop_config.json`, written first as
  `{"mcpServers": {}}` if it is not there; Claude boxes only.

None of these takes a path from the page.

### `shell.openExternal`

Opens a web address in the person's own browser. The core must accept `http:` and `https:` only and refuse
everything else (no `file:`, no custom schemes); the mock does the same. Used for help and sign-up links only.

### `secrets.*` (Secrets.swift)

The page never receives a saved value: `secrets.list` answers names and the masked form only
(`Secrets.masked`: first 3 and last 2 characters around dots, all dots when short). `secrets.add` takes what the
person just typed or pasted, checks every entry with `Secrets.nameProblem` / `valueProblem` (letters, digits and
underscore, not starting with a digit; the reserved names; at most 200 keys; a value at most 16 KB and one
line) and saves all or nothing; `problem` is the Swift sentence, or `null` when saved. The file is the box's own
`secrets.json`, readable by the owner only. The page repeats the same checks only to show the problem early; the
core's answer is the one that counts. After a change the core re-publishes `store.changed` (the audit gains or
loses its "secrets" item).

### `import.*` (Importer.swift, ImportView.swift)

Claude boxes only. `import.load` answers

```
{ candidates: [{id, title, account, folder, scratch, folderExists, bytes, lastActive (ms), archived}],
  folderBytes: {sessionID: bytes},        // Importer.folderSize, may be filled lazily and re-sent
  imported: [sessionID],                  // already in this box
  currentAccount: string or null,         // the regular app's signed-in account id
  elsewhere: {sessions: {id: {name}}, folders: {path: {name}}, accounts: {id: {name}}},
  ownAccounts: [accountID] }              // this box's own account ids, lower case
```

Anything tied to a hidden, locked box is left out of `candidates` altogether and never named in `elsewhere`.
`import.run` copies one session (and its folder) into the box, sending the event `import.progress` as it goes,
and answers the record `{session, title, source, folder, importedAt (ms)}`. It refuses, with the Swift wording,
a session already in this or another box, or one that belongs to an account another box uses. It reads only the
regular Claude app's own data folder; the page cannot point it elsewhere.

### `chat.controller` and the web tab

The box's page is a native view `kind: "web"`, id `"web:" + boxID`, placed through `js/webview.js`. The core
holds what `ChatController` held: the box's own data folder, the suite's home (`https://claude.ai/` or
`https://chatgpt.com/`), navigation limited to https pages on the suite's own hosts (anything else opens in the
person's browser), the sign-in detection that feeds `store.chatStates`, the page's failure text and loading
progress. `chat.controller` makes the view if needed (loading starts whether or not it is shown) and answers its
current state. The view is closed by the core when the box is locked or deleted.

## Events

| event | payload | Swift |
| --- | --- | --- |
| `window.active` | `{active: boolean}` | `controlActiveState` / `NSWindow.isKeyWindow`: greys the three lights. Until the first one arrives the page uses its own focus and blur. |
| `webview.state` | as in `js/webview.js`, plus `progress` (0…1) and `failure` (string or null) | `ChatController.isLoading`, `estimatedProgress`, `failure`, `canGoBack`, `canGoForward` |
| `webview.chrome` | `{id, side: [r,g,b], main: [r,g,b], split: number}` (0…255, `split` in px from the left) | `ChromeProbe` → `ChatController.applyChrome(side:main:split:)`: the colours along the top edge of the page, so the top bar matches it |
| `import.progress` | `{id, session, fraction}` | the `progress` closure of `Importer.importSession` |
| `shell.command` | `{command}` | the menu commands of `GBoxApp.swift` |

`shell.command` names: `newBox`, `chat`, `code`, `web`, `overview`, `newConversation`, `reloadWeb`,
`openDesktopApp`, `openInTerminal`, `nextBox`, `previousBox`, `lockBoxes`, `unlockBox`. The page handles the
same shortcuts itself (`shell/commands.js`: Ctrl+N, Ctrl+1…4, Ctrl+Shift+N, Ctrl+R, Ctrl+Enter, Ctrl+T,
Ctrl+Down/Up, Ctrl+L, Ctrl+U); the core must send the event when one is pressed while a native web view has the
keyboard, since the page never hears those keys, and from the tray.

## Core-side, no page code

- **Tray** (the Mac menu-bar extra): one entry per visible box (shows the window and selects it, `store.select`),
  "New Box…" (`shell.command newBox` after showing the window), "Lock Boxes" (`store.lockAll`), "Unlock a Box…"
  (`shell.command unlockBox`), "Quit GBox" (`window.quit`). A hidden, locked box is never listed.
- **HotKeys.swift**: Ctrl+Alt+1…9 shows the window and selects the n-th visible box.
- **Biometrics.swift**: Windows Hello behind `store.unlockWithTouchID` / `store.unlockAnyWithTouchID`;
  `store.state.touchIDAvailable` says whether to offer it. The words come from `platform.js`.
- **Lock on sleep / screen lock**: `BoxStore.lockAll` on the session-lock and suspend notifications.

## Requests to the integrator (shared files I did not edit)

1. `js/lib.js` `useObservable`: it subscribes in an effect, so a change emitted between the first render and the
   effect is missed (seen as a sheet that never appeared). It should compare and re-render once after subscribing.
2. Traffic lights: the Swift puts them at x = 11 + 20i, y = 12 (12 px circles, centre y 20), which I followed;
   the brief said 20 px from the left, centred at 23. They are the variables `--lights-left` and
   `--lights-centre` in `css/shell.css`; change those two if the brief is meant.
3. `css/app.css` `.logo-tile svg`: the glyph should be 57% of the tile (overridden in `shell.css` for now).
4. `platform.js` words: the shell uses `words.computer`, `thisComputer`, `biometric`, `biometricIcon`,
   `showInFileManager`, `trash`, `moveToTrash`, `terminal` and `account`, plus `key()` and `jumpKey()`. Nothing to
   change; listed so a rename there is known to touch the shell.
5. `js/store.js`: `store.engineSignedIn` and `store.previewCommand` are called by name through `call`; declare
   them beside the others if you want them typed there.
6. `dev/mock-engine.js`: `mock-store.js` tells its `standIn` who is signed in for each scene
   (`setSignedIn`, and the account name file). If that stand-in changes shape, the scenes' sign-in state goes with it.

## Not the same as the Mac, and why

- Window glass: the Mac blurs the desktop behind the window; in the browser the glass is a flat tint. In the app
  it depends on the core giving the window Mica/Acrylic.
- Middle truncation of long paths (`truncationMode(.middle)`) is a tail ellipsis; CSS has no middle one.
- The colour well in the box editor is Chromium's `<input type="color">` rather than the Mac colour panel.
- Suite marks on the tabs and cards are plain symbols, not the real apps' artwork (the no-artwork rule).
- The Overview has the Secrets section (Secrets.swift is newer than the Mac pictures), so everything below it
  sits 100 px lower than in `10-codex-overview`.
