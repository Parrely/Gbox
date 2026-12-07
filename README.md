# GBox

Every AI account in its own box. GBox is a free, open-source multibox app: it runs several Claude, Claude Code,
Codex and ChatGPT accounts side by side in one window, each with its own sign-in, history, tools, files and API
keys, so work, personal and client accounts never mix.

![GBox](site/assets/social-card.jpg)

- **Mac:** the finished app. macOS 14 or later, Apple silicon and Intel.
- **Windows:** an early preview for 64-bit Windows 10 and 11. It builds and its tests pass, but it has not been
  tested on Windows PCs yet.

GBox is independent. It is not affiliated with, endorsed by or supported by Anthropic or OpenAI. It does not
include AI access: you sign each box in to your own accounts.

## What a box keeps to itself

- Its own sign-in for the Claude or ChatGPT desktop app, the web tab, Claude Code and Codex
- Its own conversations, projects, settings, connectors and temp files
- Its own secrets (`secrets.env`), handed only to that box's engines
- An optional PIN (with Touch ID or Windows Hello) that locks or hides the box

A PIN is a lock, not encryption, and boxes are not virtual machines: they run as your user account. Turn on
FileVault or BitLocker to protect files on disk.

## Layout

| Path | What it is |
| --- | --- |
| `Sources/GBox`, `Package.swift` | The Mac app (Swift and SwiftUI) |
| `scripts/` | Build and package the Mac app, prepare the website |
| `windows/src-tauri` | The Windows core (Rust, Tauri 2) |
| `windows/ui` | The Windows interface (plain HTML, CSS and ES modules; no Node needed) |
| `windows/bridge` | Notes on the calls between the Windows interface and its core |
| `windows/tests` | Tests for the Windows interface |
| `site/` | The product website |

## Build the Mac app

Needs the Xcode Command Line Tools.

```bash
./scripts/build.sh      # makes dist/GBox.app
./scripts/package.sh    # makes release/GBox-<version>.dmg, .zip and SHA256.txt
```

## Build the Windows preview

Needs Rust. On Windows:

```bash
cd windows/src-tauri
cargo test
cargo build --release --features custom-protocol
```

`windows/tools/package.sh` cross-compiles from a Mac with llvm-mingw (target `x86_64-pc-windows-gnullvm`) and
zips the result into `release/windows-preview`.

The interface tests run under any JavaScript shell that supports modules, for example
`jsc -m windows/tests/engine/run.js` and `jsc -m windows/tests/rows/run.js`.

## Website

`./scripts/netlify.sh` copies the packaged downloads into the site and makes `netlify/GBox-site`, ready to upload.

## Third-party pieces

The Windows interface ships Preact, htm, the Inter typeface and a subset of Phosphor icons. Their licences are in
`windows/ui/licenses`. `windows/tools/icons.py` rebuilds the icon subset from a copy of the Phosphor set placed in
`windows/tools/phosphor`.

## Licence

MIT. See [LICENSE](LICENSE).
