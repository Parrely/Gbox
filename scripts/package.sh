#!/bin/zsh
# Makes the downloads: release/GBox-<version>.dmg and .zip, for Apple silicon and Intel Macs.
# Needs only the Xcode Command Line Tools.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(sed -n 's/^VERSION="\(.*\)"/\1/p' scripts/build.sh)"
OUT="release"
STAGE="$(mktemp -d)"
APP="$STAGE/GBox.app"

GBOX_UNIVERSAL=1 GBOX_APP_OUT="$APP" ./scripts/build.sh

# Nothing but the app itself goes in: one program, one icon, one Info.plist, one signature.
EXTRA="$(cd "$APP" && find . -type f | grep -v -E '^./Contents/(MacOS/GBox|Resources/GBox.icns|Info.plist|_CodeSignature/CodeResources)$' || true)"
if [[ -n "$EXTRA" ]]; then echo "Unexpected files in the app:\n$EXTRA"; exit 1; fi
xattr -cr "$APP"
codesign --force --sign - "$APP"
codesign --verify --deep --strict "$APP"
lipo -archs "$APP/Contents/MacOS/GBox"

mkdir -p "$OUT"
rm -f "$OUT/GBox-$VERSION.dmg" "$OUT/GBox-$VERSION.zip" "$OUT/SHA256.txt"

cat > "$STAGE/Read me first.txt" <<TEXT
GBox $VERSION

To install: drag GBox into Applications.

The first time you open it, macOS may say it cannot check the app, because GBox
is free and not yet registered with Apple. To open it anyway:

  1. Open GBox once and close the message.
  2. Go to System Settings > Privacy & Security, scroll down, and choose "Open Anyway".

You only do this once.

GBox needs macOS 14 or later. Claude boxes use the Claude app or Claude Code;
Codex boxes use the ChatGPT app. GBox is not affiliated with Anthropic or OpenAI.
TEXT
ln -s /Applications "$STAGE/Applications"

hdiutil create -volname "GBox" -srcfolder "$STAGE" -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$OUT/GBox-$VERSION.dmg" >/dev/null
ditto -c -k --keepParent "$APP" "$OUT/GBox-$VERSION.zip"
(cd "$OUT" && shasum -a 256 "GBox-$VERSION.dmg" "GBox-$VERSION.zip" > SHA256.txt)
rm -rf "$STAGE"
ls -lh "$OUT"
