# GBox

Every AI account in its own box. GBox is a free, open-source multibox app: it runs several Claude, Claude Code,
Codex and ChatGPT accounts side by side in one window, each with its own sign-in, history, tools, files and API
keys, so work, personal and client accounts never mix.

![GBox](website/assets/social-card.jpg)

## Download

| | File | Needs |
| --- | --- | --- |
| **Mac** | [GBox-1.0.0.dmg](website/downloads/GBox-1.0.0.dmg) (or the [.zip](website/downloads/GBox-1.0.0.zip)) | macOS 14 or later, Apple silicon or Intel |
| **Windows** | [GBox-1.0.0-windows-x64.zip](website/downloads/GBox-1.0.0-windows-x64.zip) | Windows 10 or 11, 64-bit |

Checksums are in [SHA256.txt](website/downloads/SHA256.txt). Neither build is code-signed yet, so macOS and
Windows ask you to confirm the first time you open it.

## Where everything is

| Folder | What is in it |
| --- | --- |
| [`mac/`](mac) | **The Mac app.** Swift and SwiftUI. The code is in `mac/Sources/GBox`. |
| [`windows/`](windows) | **The Windows app.** `windows/src-tauri` is the core (Rust, Tauri 2); `windows/ui` is the interface (plain HTML, CSS and JavaScript). |
| [`website/`](website) | **The website**, with the downloads in `website/downloads`. |
| [`scripts/`](scripts) | Scripts that build and package the Mac app and prepare the website. |

Inside `windows/` there are also `bridge/` (notes on how the interface talks to the core), `tests/` (interface
tests) and `tools/` (packaging and icons).

## What a box keeps to itself

- Its own sign-in for the Claude or ChatGPT desktop app, the web tab, Claude Code and Codex
- Its own conversations, projects, settings, connectors and temp files
- Its own secrets (`secrets.env`), handed only to that box's engines
- An optional PIN (with Touch ID or Windows Hello) that locks or hides the box

A PIN is a lock, not encryption, and boxes are not virtual machines: they run as your user account. Turn on
FileVault or BitLocker to protect files on disk.

## Build the Mac app

Needs the Xcode Command Line Tools.

```bash
./scripts/build.sh      # makes dist/GBox.app
./scripts/package.sh    # makes release/GBox-<version>.dmg, .zip and SHA256.txt
```

## Build the Windows app

Needs Rust. On Windows:

```bash
cd windows/src-tauri
cargo test
cargo build --release --features custom-protocol
```

`windows/tools/package.sh` cross-compiles from a Mac with llvm-mingw (target `x86_64-pc-windows-gnullvm`) and
zips the result into `release/windows`.

The interface tests run under any JavaScript shell that supports modules, for example
`jsc -m windows/tests/engine/run.js` and `jsc -m windows/tests/rows/run.js`.

## Build the website

`./scripts/netlify.sh` copies the packaged downloads into `website/downloads` and makes `netlify/GBox-site`,
ready to upload.

## Good to know

- GBox is independent. It is not affiliated with, endorsed by or supported by Anthropic or OpenAI.
- It does not include AI access: you sign each box in to your own accounts.
- The Windows build is newer than the Mac one and has had far less real-world use. Please report anything odd
  in [Issues](https://github.com/Parrely/Gbox/issues).
- The Windows interface ships Preact, htm, the Inter typeface and a subset of Phosphor icons; their licences are
  in `windows/ui/licenses`.

## Licence

MIT. See [LICENSE](LICENSE).
