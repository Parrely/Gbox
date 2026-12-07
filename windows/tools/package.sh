#!/bin/zsh
# Builds GBox for Windows (64-bit Intel/AMD) on a Mac and zips it: release/windows/GBox-<version>-windows-x64.zip
# Needs Rust with the x86_64-pc-windows-gnullvm target, and llvm-mingw unpacked at ~/Library/Caches/gbox-build/tools/llvm-mingw.
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"

MINGW="$HOME/Library/Caches/gbox-build/tools/llvm-mingw/bin"
export PATH="$HOME/.cargo/bin:$MINGW:$PATH"
export CARGO_TARGET_DIR="$HOME/Library/Caches/gbox-build/target"
export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=x86_64-w64-mingw32-clang
export CC_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-clang AR_x86_64_pc_windows_gnullvm=llvm-ar

cargo test --quiet
# Keep this computer's folder names out of the program: build paths are rewritten to neutral ones.
SEP=$'\x1f'   # separates flags, so folder names with spaces survive
REMAP="--remap-path-prefix=$HOME/.cargo=cargo${SEP}--remap-path-prefix=$HOME/.rustup=rustup${SEP}--remap-path-prefix=$(cd ../.. && pwd)=gbox${SEP}--remap-path-prefix=$HOME=home"
CARGO_ENCODED_RUSTFLAGS="$REMAP" CFLAGS_x86_64_pc_windows_gnullvm="-ffile-prefix-map=$HOME=home" \
  cargo build --release --target x86_64-pc-windows-gnullvm --features custom-protocol
if LC_ALL=C grep -a -q "$HOME" "$CARGO_TARGET_DIR/x86_64-pc-windows-gnullvm/release/GBox.exe"; then
  echo "GBox.exe still contains this computer's home folder path. Not packaging."; exit 1
fi

VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
BUILT="$CARGO_TARGET_DIR/x86_64-pc-windows-gnullvm/release"
OUT="../../release/windows"
NAME="GBox-$VERSION-windows-x64"
STAGE="$(mktemp -d)"
mkdir -p "$STAGE/GBox" "$OUT"
cp "$BUILT/GBox.exe" "$BUILT/WebView2Loader.dll" "$STAGE/GBox/"
cat > "$STAGE/GBox/Read me first.txt" <<TEXT
GBox $VERSION for Windows

To run: keep GBox.exe and WebView2Loader.dll together in one folder and
open GBox.exe. There is no installer and nothing to uninstall: your
boxes live in %LOCALAPPDATA%\\GBox.

Windows may say it does not recognise the app, because this build is not
signed. Choose "More info", then "Run anyway".

Needs Windows 10 or 11 (64-bit) with Microsoft Edge WebView2, which
Windows 11 includes and most Windows 10 PCs already have.

Claude boxes use Claude Code or the Claude app; Codex boxes use Codex or
the ChatGPT app. GBox is not affiliated with Anthropic or OpenAI.

Found a problem? Report it at https://github.com/Parrely/Gbox/issues
TEXT
rm -f "$OUT/$NAME.zip"
(cd "$STAGE" && zip -q -r -X "$NAME.zip" GBox)
mv "$STAGE/$NAME.zip" "$OUT/"
(cd "$OUT" && shasum -a 256 "$NAME.zip" > SHA256.txt)
rm -rf "$STAGE"
echo "Made release/windows/$NAME.zip"
