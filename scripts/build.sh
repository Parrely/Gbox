#!/bin/zsh
# Builds dist/GBox.app. Needs only the Xcode Command Line Tools.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="1.0.0"
# GBOX_APP_OUT and GBOX_BUNDLE_ID build a separate copy for testing, leaving dist/GBox.app alone.
APP="${GBOX_APP_OUT:-dist/GBox.app}"
BUNDLE_ID="${GBOX_BUNDLE_ID:-app.gbox.GBox}"
NAME="${GBOX_APP_NAME:-GBox}"

# Keep this computer's folder names out of the program: source paths are rewritten to neutral ones.
MAP=(-Xswiftc -file-prefix-map -Xswiftc "$PWD=gbox" -Xswiftc -file-prefix-map -Xswiftc "$HOME=home")

# GBOX_UNIVERSAL=1 builds for both Apple silicon and Intel Macs.
if [[ -n "${GBOX_UNIVERSAL:-}" ]]; then
  # One build per chip, joined into a single program.
  swift build --package-path mac "${MAP[@]}" -c release --triple arm64-apple-macosx14.0 --scratch-path mac/.build/arm64
  swift build --package-path mac "${MAP[@]}" -c release --triple x86_64-apple-macosx14.0 --scratch-path mac/.build/x86_64
  mkdir -p mac/.build/universal
  lipo -create mac/.build/arm64/release/GBox mac/.build/x86_64/release/GBox -output mac/.build/universal/GBox
  BIN="mac/.build/universal/GBox"
else
  swift build --package-path mac "${MAP[@]}" -c release
  BIN="$(swift build --package-path mac "${MAP[@]}" -c release --show-bin-path)/GBox"
fi

# Icon: draw at 1024, then scale into an .icns.
ICONSET="$(mktemp -d)/GBox.iconset"
mkdir -p "$ICONSET" dist
swift scripts/make_icon.swift dist/icon-1024.png >/dev/null
for s in 16 32 128 256 512; do
  sips -z $s $s dist/icon-1024.png --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z $d $d dist/icon-1024.png --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/GBox"
# Drop the debugging records, which name the folder the app was built in.
strip -S "$APP/Contents/MacOS/GBox" 2>/dev/null
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/GBox.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${NAME}</string>
  <key>CFBundleDisplayName</key><string>${NAME}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleExecutable</key><string>GBox</string>
  <key>CFBundleIconFile</key><string>GBox</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Claude uses the microphone when you dictate or use voice in a chat.</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key>
    <dict>
      <key>localhost</key>
      <dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
    </dict>
  </dict>
  <key>NSHumanReadableCopyright</key><string>GBox is free. Not affiliated with Anthropic or OpenAI.</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
PLIST

codesign --force --sign - "$APP" >/dev/null 2>&1
echo "Built $APP"
