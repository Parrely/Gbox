# The bridge: what the interface may ask the core

`call(name, args)` returns a promise of plain JSON (or rejects with a message). `on(event, fn)` hears events.
A box is always named by `id`. The core refuses any call about a box that is locked, and never mentions a hidden,
locked box. Each area adds the calls it needs to its own note in this folder; these are the ones that already exist.

## Store (BoxStore.swift)

Event `store`: the whole `StoreState` (types.js), sent after every change. Event `store.error`: a message for the alert.
Event `store.present`: `{editor:{mode:"new"}}`, `{showUnlock:true}` or `{signInGuard:id}` when the core wants a sheet shown.

| call | arguments | answer | Swift |
| --- | --- | --- | --- |
| `store.get` | | `StoreState` | |
| `store.addBox` | `{name, colorHex, suite, pin, hidden, touchID, glyph}` (`pin` null for none) | `Box` | `addBox` |
| `store.update` | `{id, name, colorHex, pin, hidden, touchID, glyph}`. `pin`: `{keep:true}`, `{remove:true}` or `{set:"1234"}`. `glyph`: left out keeps the tile, `null` goes back to the first letter | | `update` |
| `store.delete` | `{id}` | | `delete` |
| `store.select` | `{id}` | | `selection = id` |
| `store.setTab` | `{id, tab}` | | `tabs[id] = tab` |
| `store.selectAdjacent` | `{delta}` | | `selectAdjacent` |
| `store.unlock` | `{id, pin}` | `boolean` | `unlock` |
| `store.unlockAny` | `{pin}` | `boolean` | `unlockAny` |
| `store.unlockWithTouchID` | `{id}` | `boolean` | `unlockWithTouchID` (Windows Hello) |
| `store.unlockAnyWithTouchID` | | `"unlocked"`, `"cancelled"` or `"nothing"` | `unlockAnyWithTouchID` |
| `store.lockAll` | | | `lockAll` |
| `store.open` | `{id}` | | `open` (the box's desktop app) |
| `store.launch` | `{id}` | | `launch` |
| `store.closeOthersAndOpen` | `{id}` | | `closeOthersAndOpen` |
| `store.quit` | `{id}` | | `quit` |
| `store.othersRunning` | `{id}` | `string[]` | `othersRunning(besides:)` |
| `store.addToPath` | | | `addToPath` |
| `store.setWebPictures` | `{id, always}` | | `setWebPictures` |
| `store.trustCurrentAccount` | `{id}` | | `trustCurrentAccount` |
| `store.boxesSharingAccount` | `{id}` | `Box[]` | `boxesSharingAccount(with:)` |

## Engine processes (Engine.swift: EngineRuntime, EngineProcess)

The core builds the environment itself (`EngineRuntime.environment(for:)`): the box's own folders, and nothing
inherited that carries an account. The interface never passes one.

| call | arguments | answer | Swift |
| --- | --- | --- | --- |
| `engine.binary` | `{box}` | path or `null` | `EngineRuntime.binary(for:)` |
| `engine.prepareFolders` | `{box}` | | `EngineRuntime.prepareFolders` |
| `engine.start` | `{box, arguments: string[], directory}` | `{process: string}` | `EngineProcess.start` |
| `engine.send` | `{process, object}` | | `EngineProcess.send` (one JSON line) |
| `engine.stop` | `{process}` | | `EngineProcess.stop` |
| `engine.run` | `{box, arguments: string[]}` | `{status, output}` | `EngineRuntime.run` |
| `engine.loadState` | `{box}` | `EngineState` | `EngineState.load` |
| `engine.saveState` | `{box, state}` | | `EngineState.save` |

Events: `engine.message` `{process, message}` for each JSON line the process prints, in order;
`engine.exit` `{process, status, tail}` once, after the last message.

`box` in these calls is the box's `id`.

## Web views (ChatEngine.swift: ChatController; Previews.swift: WebPreview)

Used only through `js/webview.js` (`WebViewHost`, `useCoverWebViews`, `closeWebView`). See that file for the calls
and the `webview.state` event. `kind: "web"` views keep their data in the box's own folder; `kind: "preview"`
views keep nothing. The core decides which addresses a view may open (`ChatController.isOwn`); the interface
cannot widen that.
