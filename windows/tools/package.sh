#!/bin/zsh
# Builds GBox for Windows (64-bit Intel/AMD) on a Mac and zips it: release/windows-preview/GBox-<version>-windows-x64-preview.zip
# Needs Rust with the x86_64-pc-windows-gnullvm target, and llvm-mingw unpacked at ~/Library/Caches/gbox-build/tools/llvm-mingw.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"

MINGW="$HOME/Library/Caches/gbox-build/tools/llvm-mingw/bin"
export PATH="$HOME/.cargo/bin:$MINGW:$PATH"
export CARGO_TARGET_DIR="$HOME/Library/Caches/gbox-build/target"
export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=x86_64-w64-mingw32-clang
export CC_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-clang AR_x86_64_pc_windows_gnullvm=llvm-ar

cargo test --quiet
cargo build --release --target x86_64-pc-windows-gnullvm --features custom-protocol

VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
BUILT="$CARGO_TARGET_DIR/x86_64-pc-windows-gnullvm/release"
OUT="../../release/windows-preview"
NAME="GBox-$VERSION-windows-x64-preview"
STAGE="$(mktemp -d)"
mkdir -p "$STAGE/GBox" "$OUT"
cp "$BUILT/GBox.exe" "$BUILT/WebView2Loader.dll" "$STAGE/GBox/"
cat > "$STAGE/GBox/Read me first.txt" <<TEXT
GBox $VERSION for Windows: preview build

This build was made on a Mac and has NOT yet been run on a Windows PC.
Its core passes its checks and it compiles for Windows cleanly, but the
window, the web tab, Windows Hello, the tray icon, shortcuts and opening
the desktop apps are untested. Expect rough edges, and try it with a
spare account before a real one.

To run: keep GBox.exe and WebView2Loader.dll together in one folder and
open GBox.exe. There is no installer and nothing to uninstall: your
boxes live in %LOCALAPPDATA%\\GBox.

Windows may say it does not recognise the app, because this build is not
signed. Choose "More info", then "Run anyway".

Needs Windows 10 or 11 (64-bit) with Microsoft Edge WebView2, which
Windows 11 includes and most Windows 10 PCs already have.

Claude boxes use Claude Code or the Claude app; Codex boxes use Codex or
the ChatGPT app. GBox is not affiliated with Anthropic or OpenAI.
TEXT
rm -f "$OUT/$NAME.zip"
(cd "$STAGE" && zip -q -r -X "$NAME.zip" GBox)
mv "$STAGE/$NAME.zip" "$OUT/"
(cd "$OUT" && shasum -a 256 "$NAME.zip" > SHA256.txt)
rm -rf "$STAGE"
echo "Made release/windows-preview/$NAME.zip"
