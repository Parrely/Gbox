# The bridge: the engine model (Engine.swift, CodexEngine.swift)

What `ui/js/engine/` asks of the core. The conversation itself (Claude Code's stream-json and control requests,
Codex's app-server JSON-RPC, what each line means) is all in JavaScript; the core owns processes, files and the
environment. Every call has a working stand-in in `ui/js/dev/mock-engine.js`, and `tests/engine/` runs the model
against those stand-ins.

Rules that hold for every call here:

- `box` is the box's `id`. A call about a box that is locked, hidden-and-locked or unknown is refused with
  `That box isn't open.` and has no other effect.
- The interface never passes an environment, a binary, or a path to read at will. Where a path is an argument,
  the rule for which paths are accepted is written with the call, and the core must enforce it.
- Paths in answers are native (backslashes on Windows) and absolute. The interface never builds a path inside a
  box by hand: it only uses paths the core gave it, or that the engine printed.
- Answers are plain JSON. "nothing" below means `null`.
- "Swift" names the function the call stands for. Its behaviour, including the branches not spelled out here,
  is the reference.

## 1. Calls that already exist, and exactly how they are used

| call | arguments | answer |
| --- | --- | --- |
| `engine.binary` | `{box}` | path or `null` |
| `engine.prepareFolders` | `{box}` | |
| `engine.start` | `{box, arguments: string[], directory}` | `{process}` |
| `engine.send` | `{process, object}` | |
| `engine.stop` | `{process}` | |
| `engine.run` | `{box, arguments: string[]}` | `{status, output}` |
| `engine.loadState` | `{box}` | `{codeFolder, recentFolders, signedIn, account}` |
| `engine.saveState` | `{box, state}` | |

Events: `engine.message {process, message}`, `engine.exit {process, status, tail}`.

What the model relies on:

- **`engine.start`** `arguments` are the whole argument list after the program name.
  - Claude box: `-p --output-format stream-json --input-format stream-json --verbose --include-partial-messages
    --permission-prompt-tool stdio`, then optionally `--resume <id>`, `--model <m>`, `--effort <e>`,
    `--permission-mode <mode>`, and in Chat `--append-system-prompt <text>`.
  - Codex box: `app-server -c cli_auth_credentials_store="file" -c mcp_oauth_credentials_store="file"`
    (`CodexRuntime.storeFlags`; the core adds the two flags if they are missing, as it already does).
    The core should refuse anything else for a Codex box.
  - `directory` is the process's working folder: the box's chat folder (from `engine.chatHome`) in Chat, the
    folder the person picked in Code. The core should check it exists and is a folder.
  - The model calls `engine.binary` then `engine.prepareFolders` before each `engine.start`.
    `null` from `engine.binary` is shown as "Claude Code isn't installed on this PC yet." / "Codex isn't
    installed on this PC yet."; a rejected `engine.start` as "Couldn't start Claude Code: <message>".
  - An event for a process may arrive before the answer that names it; the model keeps it until the answer comes.
- **`engine.send`** one JSON object, written as one line. The model sends them one at a time per process and
  expects them written in the order sent. A send to a process that has ended is ignored, not an error.
- **`engine.stop`** ends the process. No `engine.exit` is needed afterwards (the model has stopped listening);
  one that comes anyway is ignored.
- **`engine.exit`** `status` is the exit code; `tail` the last of what the process wrote to stderr (the Mac app
  keeps the last 1,200 characters). The model shows the last non-empty line of `tail` when an engine dies.
- **`engine.run`** (`EngineRuntime.run`) runs the box's engine to its end with stdin closed, in the box's chat
  folder, and answers its exit code and stdout+stderr together as text. `status` 127 when no engine is
  installed, 126 with the reason as `output` when it could not be started. For a Codex box the core puts the
  two store flags in front of `arguments`. Only these argument lists are ever sent, and the core may refuse any other:
  - `["auth", "status", "--json"]`, `["auth", "logout"]` (Claude)
  - `["mcp", "add", "--scope", "user", <name>, "--", <command>, <args>…]`, `["mcp", "remove", "--scope", "user", <name>]` (Claude)
  - `["mcp", "add", <name>, "--", <command>, <args>…]`, `["mcp", "remove", <name>]` (Codex)

  `<name>` and the command are what the person typed; they must be passed to the process as separate arguments,
  never through a shell.
- **`engine.loadState` / `engine.saveState`** (`EngineState.load` / `save`, the box's `engine.json`). Fields not
  set are `null`. The model reads, changes and writes the whole state; it serialises its own writes per box.
  `saveState` should make the store publish again (`engineStates`, `signedIn`).

## 2. New calls: folders

### `engine.chatHome {box}` → path
Swift: `Paths.chatHome(box)`. The private scratch folder the box's Chat runs in (`<box>/chat-home`). The core
creates it if it is missing. The path never changes for a box; the model asks once per box and keeps the answer.

### `engine.folders {box, paths: string[]}` → `[{path, resolved, exists}]`
Swift: `URL(fileURLWithPath:).resolvingSymlinksInPath().path` and `FileManager.fileExists(atPath:)`, used by
`EngineSession.init` (is the saved Code folder still there), `EngineSession.otherFolders`, `Transcripts.recent`
and `CodexItems.summaries` (is a session's folder still there; is it the chat folder).

One entry per path, in order, `path` echoed exactly as given.
- `resolved`: the path with links followed and `.`/`..` removed. Two spellings of the same folder must give the
  same string (on Windows: same drive-letter case and separators; the model compares these with `===`). If the
  path does not exist, the cleaned-up path as far as it can be resolved.
- `exists`: whether a file or folder is there.

Security: this tells the interface only whether something exists, never what is in it. The paths come from the
box's own `engine.json`, its transcripts, its Codex thread list and the box's chat folder. No more than 256
paths a call; the core may answer `exists: false` for anything it will not look at.

## 3. New calls: attachments and pictures

### `engine.placed {box, path}` → path
Swift: `EngineSession.placed(_:)`, the Chat half. Copies a file the person attached into
`<chat-home>/attachments/` so the engine can open it without reaching outside the box.
- If `path` is a folder, is not there, or is larger than 100,000,000 bytes: answer `path` unchanged, copy nothing.
- Otherwise create `attachments` (private to the user), and copy to `attachments/<file name>`. If that name is
  taken: `<stem> 2.<ext>`, `<stem> 3.<ext>`, … (no extension: `<stem> 2`), the first that is free.
- If the copy fails, answer `path` unchanged. Otherwise answer the copy's path.

Security: `path` is a file the person chose in a file dialog, dropped or pasted. The core reads that one file and
writes only inside this box's `chat-home/attachments`. The file name is taken from `path`'s last component and
must not be able to leave that folder.

### `engine.codexPicture {box, data, mediaType}` → path or `null`
Swift: `EngineSession.codexPicture(_:)`. Codex takes pictures as files. `data` is base64. Writes it atomically to
`<temp>/pictures/<new UUID>.jpg` when `mediaType` is `image/jpeg`, else `.png`, creating the folder private to the
user. `<temp>` is `Paths.temp(box)`. `null` if it could not be written. Limit: 16 MB of base64.

### `engine.savePictures {box, files: [{name, data}]}` → `[{path, state}]`
Swift: `ResultPictures.save(_:id:into:)` and the unsaved-picture branch of `CodexItems.rows` (`imageGeneration`).
Keeps pictures that arrived inside a tool's result in `<temp>/pictures/`. One answer per file, in order.

For each file:
1. `name` must match `^[\p{L}\p{N}_-]+\.(png|jpg|gif|webp)$` (letters, digits, `-`, `_`, then one of those
   extensions; no separators, no dots elsewhere). Otherwise `{path: null, state: "failed"}`.
2. `path` is `<temp>/pictures/<name>`.
3. If that file exists: `state: "kept"`, nothing is written (a picture is never written twice).
4. Else if `data` is `null`: `state: "missing"` (the model asks this way first for a reopened conversation, then
   sends only the ones that are missing).
5. Else decode `data` as base64 ignoring characters that are not base64 (`.ignoreUnknownCharacters`). Not
   base64: `"undecodable"`. Zero bytes: `"empty"`.
6. Else create the folder (private to the user) and write the bytes atomically: `"saved"`, or `"failed"`.

`path` is given in every case but the first. Limits: 64 files and 32 MB of base64 a call. The core does not
need to check that the bytes are a picture (the Mac app does not); the files are only ever shown by `<img>`.

### `attachment.picture {path, data}` → `{imageData, mediaType, thumbnail}` or `null`
Swift: `Attachment.picture(_:name:)` and the picture branch of `Attachment.file(_:)`. Exactly one of `path` (a
picture file the person attached) and `data` (base64 of a pasted picture) is set.
- Decode the picture; `null` if it is not one.
- `imageData`: scaled so its longest side is at most 1568 px (never enlarged, high-quality resampling, sRGB),
  encoded as PNG, base64. If that PNG is over 1,500,000 bytes, JPEG at quality 0.85 instead.
- `mediaType`: `"image/png"` or `"image/jpeg"` to match.
- `thumbnail`: the same picture with longest side 220 px, JPEG quality 0.8, as a `data:image/jpeg;base64,…` URL.

The model asks this for files whose extension is one of `png jpg jpeg gif webp heic tiff tif bmp`. Limit: refuse
inputs over 64 MB.

(The composer's own `frame.*` calls are another area's; if `frame.pictureData` already does this scaling, this
call may simply share its code.)

## 4. New calls: saved conversations (Claude)

Swift: `Transcripts`. All three read only inside `<box>/claude-config/projects`.

### `transcripts.files {box}` → `{files: [{file, date}], imported: [{session, title, folder}]}`
Swift: the directory walk at the top of `Transcripts.recent`, and `Importer.records(box)`.
- `files`: every `*.jsonl` directly inside each folder directly inside `<claude-config>/projects` (exactly two
  levels, as the Swift does), with `file` its full path and `date` its modification time in milliseconds since
  1970 (a file whose date can't be read: leave `date` out). Any order.
- `imported`: the box's import records (`imports.json`), at least `session`, `title`, `folder` of each.
  An empty list if there is none.

### `transcripts.lines {box, file, maxBytes}` → text
Swift: `Transcripts.lines(of:maxBytes:)`. The first `maxBytes` bytes of the file, decoded as UTF-8 with invalid
sequences replaced (a character cut in half at the end is fine; the model drops a last line that does not parse).
The model always passes 200,000. The core should cap `maxBytes` at 1,000,000.

### `transcripts.lastLines {box, file, maxBytes}` → `{text, cut}`
Swift: `Transcripts.lastLines(of:maxBytes:)`. `cut` is whether the file is larger than `maxBytes`; `text` is the
whole file when it is not, else its last `maxBytes` bytes, decoded as above. The model drops the partial first
line itself when `cut` is true. The model passes 24,000,000 (the default) and the core should cap at that.

Security, for both: `file` must, after resolving links, lie inside this box's `<claude-config>/projects` and end in
`.jsonl`; anything else is refused. `file` always comes from `transcripts.files`.

## 5. New calls: Codex

### `codex.ask {box, method, params, timeout}` → the answer's `result` object, or `null`
Swift: `CodexRuntime.ask(_:_:_:timeout:)`. Starts this box's Codex as `app-server` with the two store flags, in
the box's chat folder, with the box's environment and stderr discarded; after `engine.prepareFolders`. Then:
1. write `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"gbox","title":"GBox","version":"1.0"},"capabilities":null}}`
2. wait for the line with `id` 1 and no `method`; if it has no `result`, answer `null`
3. write `{"method":"initialized"}`
4. write `{"id":2,"method":<method>,"params":<params>}` (`params` left out when `null`)
5. answer the `result` of the line with `id` 2 and no `method`, if it is an object; else `null`

Lines that are not JSON objects, and other ids, are skipped. `timeout` is seconds for the whole exchange (the
model passes 20); when it runs out, or the process ends, or no Codex is installed, the answer is `null`. The
process is always ended afterwards (stdin closed, then killed if still running).

Only these are ever asked, and the core should refuse any other `method`:
`account/read` (`{refreshToken: false}`), `account/logout` (no params), `thread/list` (`{limit: 80, sortKey:
"updated_at", cwd?}`).

### `codex.holdsSignIn {box}` → boolean
Swift: the fallback in `CodexRuntime.status`: whether `<codex-home>/auth.json` exists.

### `codex.hasSessions {box}` → boolean
Swift: the guard in `EngineSession.codexLoadRecents`: whether `<codex-home>/sessions` exists.

### `codex.readConfig {box}` → text or `null`
Swift: `String(contentsOf: Paths.codexConfig(box))`, as read by `CodexRuntime.storesPinned` and
`CodexRuntime.savedMCP`. The box's own `<codex-home>/config.toml` as text, `null` if there is none. Cap 1 MB.
The parsing (`storesPinnedIn`, `savedMCPIn`) is in JavaScript.

### `codex.pinStores {box}`
Swift: `CodexRuntime.pinStores(box)`. `engine.prepareFolders` already does this for a Codex box; the call exists
so the interface can put it right on its own. The change the core makes must be the one `CodexRuntime.pinnedText`
(`ui/js/engine/codex.js`) makes: if the file does not already pin both keys, then for each of
`cli_auth_credentials_store` and `mcp_oauth_credentials_store`, in the lines before the first `[table]` header,
replace the first line that starts with the key (after leading spaces/tabs) by `<key> = "file"`, or put that line
at the very top if there is none; every other line is left exactly as it was; write atomically, private to the user.

## 6. New calls: signing in (Claude)

Codex signs in over its app server, through `engine.start`, and needs nothing new.

### `engine.signIn {box}` → `{login}`
Swift: `EngineAuth.signIn(show:done:)`, the Claude half. Runs `<claude> auth login --claudeai` for the box:
- environment: the box's (`EngineRuntime.environment(for:)`), plus what is said under "The browser hand-off" below
- working folder: the box's chat folder
- stdin: a pipe that is **kept open** until the process ends or is cancelled (the engine waits on it)
- stdout and stderr: read and thrown away (but see the fallback below)

`login` names this sign-in in the events and in `engine.cancelSignIn`. Rejects if the command could not be started
(the model then reports the sign-in as failed). Only one sign-in per box at a time; a second is refused.

Events:
- `engine.signInURL {login, url}`: the address the engine wanted opened. The core does **not** open it and does
  not need to judge it: the model shows it only if `EngineAuth.isSignInPage` accepts it (https, on claude.ai,
  claude.com or anthropic.com), and only in the box's own web view. Send it as soon as it is known. The model
  uses the first acceptable one and ignores the rest.
- `engine.signInExit {login, status}`: once, when the process ends by itself. `status` 0 means signed in.
  The core closes the stdin pipe and removes the hand-off file and shim.

### `engine.cancelSignIn {login}`
Swift: `EngineAuth.cancelSignIn()`. Kills the process, closes the pipe, cleans up. No `engine.signInExit` is
needed afterwards (one that comes is ignored). An unknown `login` is not an error. The core must also do this
itself when the box is locked or deleted.

### The browser hand-off on Windows
On the Mac the app writes a two-line `#!/bin/sh` script (`<temp>/gbox-open`) that writes its first argument to the
file named by `GBOX_URL_FILE`, sets `BROWSER` to that script, and polls the file every 0.25 s. Windows has no
`#!`; the core should do one of these, in this order of preference:

1. **The app's own executable as the shim.** Set `BROWSER` to the path of `gbox.exe` (or a tiny helper exe
   shipped beside it) and `GBOX_URL_FILE` to `<temp>\gbox-signin-url`. When that program is started with
   `GBOX_URL_FILE` set, it writes its first argument plus a newline to that file and exits at once, opening no
   window. The core watches the file (or polls every 250 ms), sends `engine.signInURL`, and deletes the file.
   This needs no quoting tricks and no script interpreter.
2. **A `.cmd` shim** (`<temp>\gbox-open.cmd`), only if a script is really preferred. `cmd.exe` re-reads its
   arguments: `&`, `%`, `^`, `!` and `"` in them are acted on, and an OAuth address is full of `&` and `%`. A shim
   that does `echo %1 > file`, or that passes `%*` on to another program, will cut or corrupt the address. I know
   of no `.cmd` form that is safe for every address, so a script should only be used after it has been tested with
   an address containing each of those characters. Option 1 avoids the question.
3. **Fallback: read what the engine prints.** If `BROWSER` is not honoured by the Windows build (to be checked
   against the real `claude.exe`: it may open the default browser itself), the core must make sure the default
   browser is *not* opened. `claude auth login` prints the address when it cannot open a browser; the core can
   scan stdout/stderr for the first `https://` token and send that as `engine.signInURL`. Note that the printed
   address is the paste-a-code flow, whose last step asks for a code on stdin, which the interface has no screen
   for. So this fallback alone does not complete a sign-in; treat it as a way to notice the problem, not a design.

Whatever is used: the address must never reach the computer's default browser (that is the whole point: the
account that signs in must be the box's), and the hand-off file and shim live in the box's own temp folder.

## 7. New calls: small things

### `engine.openLink {box, url}`
Swift: `NSWorkspace.shared.open(link)` in `EngineSession.codexAnswer`, for an MCP server's sign-in link that the
person has just approved. Opens `url` in the computer's default browser. The core must accept only `https://`
addresses (the model checks too) and refuse anything else.

### `engine.robloxStudioMCP {}` → path or `null`
Swift: `KnownMCP.available`, which looks for `/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP`.
On Windows: the path of Roblox Studio's own MCP server if it is installed and runnable, else `null`.
Not verified on a Windows machine: Roblox Studio installs under `%LOCALAPPDATA%\Roblox\Versions\<version-…>\`
(or `%ProgramFiles(x86)%\Roblox\Versions\…`) beside `RobloxStudioBeta.exe`; look there for `StudioMCP.exe`,
newest version folder first. The version folder changes with every Studio update, so a server added by this path
stops working after an update; if a stable launcher exists it should be preferred. The model offers what the call
returns as the one-click "Roblox Studio" server, command `[path]`.

### `store.engineSignedIn {id, name}` (exists; noted for completeness)
Swift: `BoxStore.engineSignedIn`, wired to `EngineHub.onAccount`. The hub calls it whenever a box's `EngineAuth`
becomes signed in as someone (or as someone else); `name` may be `null`.

## 8. What the core must do by itself

- Stop a box's engine processes, short-lived `codex.ask` processes and sign-ins when the box is locked or deleted.
  The hub listens to the `store` event and drops its sessions for any box that is no longer listed or is listed
  as `locked` (`EngineHub.close`), without asking the core for anything.
- Build every environment itself (`EngineRuntime.environment(for:)`): the box's `CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
  `TMPDIR`/`TEMP`/`TMP` and `CLAUDE_CODE_TMPDIR` pointing at the box's temp folder, and nothing inherited that
  carries an account (`ANTHROPIC_*`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_*`, `CODEX_*` other than `CODEX_HOME`).
  SelfCheck's "the engine never inherits keys or settings from outside the box" is the core's to pass.
- Find the engines: `claude.exe`, or `claude.cmd` from an npm install (which must be started through `cmd /c`
  with arguments quoted for cmd, or better by resolving the script it wraps), and `codex.exe`.
- Engines print paths with backslashes on Windows. The model treats them as opaque strings and uses `baseName`
  and friends from `lib.js`; nothing splits on `/`.

## 9. Requests (things outside the engine's files)

- **Shell / store:** nothing needs to call `hub.close(id)` on lock or delete any more: the hub does it from the
  `store` event. `hub.closeAll()` should still be called when the app quits (BoxStore's `quit` path).
- **Shell (`shell/engines.js`):** `hub` is now real, so the `standIn()?.hub` fallback is never used.
  `EngineAuth.signIn({show})` returns a promise that, as on the Mac, does not settle when a sign-in is already
  under way, when no engine is installed, or when the sign-in is cancelled; `signInEngine` should not rely on it
  settling in those cases.
- **Store:** after `engine.saveState`, publish `engineStates[id]` again, so `store.isSignedIn(box)` follows.
- **Dev scenes (`dev/scenes.js`):** `import { standIn } from "./mock-engine.js"`. `standIn.addBox({id, kind})`
  is optional (boxes are looked up through `store.get`); `standIn.setSignedIn(id, true)` signs a box in before a
  scene; `standIn.project` is a small project folder for Code; `standIn.files` is the in-memory file tree
  (`write`, `read`, `exists`, `mkdir`, …); `standIn.visit(url)` completes a pretend sign-in; `standIn.autoVisit`
  (true in a browser) makes the pretend sign-in page approve itself after 2.5 s. The stand-in engines answer
  the same prompts as `scripts/fake-claude.py` and `scripts/fake-codex.py`.
- **Web view stand-in:** the pretend sign-in address is `http://localhost:<port>/callback?…` (Claude) or
  `…/auth/callback?…` (Codex); a stand-in web view that is shown it can call `standIn.visit(url)` to finish.
