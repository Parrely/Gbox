#!/bin/zsh
# Gets the website ready to drag onto Netlify, with the Mac download and the Windows preview inside it.
#
#   ./scripts/netlify.sh                            first upload, before the site has an address
#   ./scripts/netlify.sh https://gbox.netlify.app   once it has one (remembered for next time)
#
# Makes netlify/GBox-site (the folder to drag) and netlify/GBox-site.zip (the same thing, zipped).
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="$(sed -n 's/^VERSION="\(.*\)"/\1/p' scripts/build.sh)"
OUT="netlify"
SAVED="$OUT/address.txt"
mkdir -p "$OUT"

ADDRESS="${1:-}"
ADDRESS="${ADDRESS%/}"
if [[ -z "$ADDRESS" && -f "$SAVED" ]]; then ADDRESS="$(<"$SAVED")"; fi
if [[ -n "$ADDRESS" && ! "$ADDRESS" =~ '^https://[A-Za-z0-9.-]+$' ]]; then
  echo "The address should look like https://gbox.netlify.app (https, no path). Got: $ADDRESS"; exit 1
fi

# 1. The downloads: always the ones in release/, checked against their checksums.
for f in "GBox-$VERSION.dmg" "GBox-$VERSION.zip" SHA256.txt; do
  [[ -f "release/$f" ]] || { echo "release/$f is missing. Run ./scripts/package.sh first."; exit 1; }
done
(cd release && shasum -a 256 -c SHA256.txt >/dev/null) || { echo "The files in release/ do not match SHA256.txt. Run ./scripts/package.sh again."; exit 1; }
rm -rf site/downloads && mkdir -p site/downloads
cp -p "release/GBox-$VERSION.dmg" "release/GBox-$VERSION.zip" release/SHA256.txt site/downloads/
# The Windows preview, if it has been built (./windows/tools/package.sh).
WIN="GBox-$VERSION-windows-x64-preview.zip"
[[ -f "release/windows-preview/$WIN" ]] || { echo "release/windows-preview/$WIN is missing. Run ./windows/tools/package.sh first."; exit 1; }
(cd release/windows-preview && shasum -a 256 -c SHA256.txt >/dev/null) || { echo "The Windows preview does not match its SHA256.txt. Run ./windows/tools/package.sh again."; exit 1; }
cp -p "release/windows-preview/$WIN" site/downloads/
cat release/windows-preview/SHA256.txt >> site/downloads/SHA256.txt

# 2. Search tags, plus canonical links and a sitemap once the address is known.
if [[ -n "$ADDRESS" ]]; then python3 scripts/site-seo.py "$ADDRESS" >/dev/null; echo "$ADDRESS" > "$SAVED"
else python3 scripts/site-seo.py >/dev/null; rm -f site/sitemap.xml; fi

# 3. Netlify's own settings. Header lines are indented by exactly two spaces.
cat > site/_headers <<TEXT
/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/assets/*
  Cache-Control: public, max-age=86400
/downloads/GBox-$VERSION.dmg
  Content-Type: application/x-apple-diskimage
  Content-Disposition: attachment; filename="GBox-$VERSION.dmg"
/downloads/GBox-$VERSION.zip
  Content-Type: application/zip
  Content-Disposition: attachment; filename="GBox-$VERSION.zip"
/downloads/$WIN
  Content-Type: application/zip
  Content-Disposition: attachment; filename="$WIN"
TEXT
cat > site/_redirects <<TEXT
/download        /downloads/GBox-$VERSION.dmg  302
/download/mac    /downloads/GBox-$VERSION.dmg  302
/download/zip    /downloads/GBox-$VERSION.zip  302
/download/windows /downloads/$WIN  302
TEXT

# 4. Every link and picture on every page has to lead somewhere inside the folder.
python3 - "$VERSION" <<'PY'
import pathlib, re, sys
site, version, broken = pathlib.Path("site").resolve(), sys.argv[1], []
short = {line.split()[0] for line in (site / "_redirects").read_text().splitlines() if line.strip()}
for page in sorted(site.rglob("*.html")):
    text = page.read_text()
    for link in set(re.findall(r'(?:href|src|content)="([^"]+)"', text)):
        if re.match(r"[a-z]+:|#|//", link) or not re.search(r"[/.]", link) or " " in link or "=" in link:
            continue
        path = link.split("#")[0].split("?")[0]
        if not path or path in short:
            continue
        target = (site / path.lstrip("/")) if path.startswith("/") else (page.parent / path)
        target = target.resolve()
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file() or site not in target.parents:
            broken.append(f"{page.relative_to(site)}: {link}")
    for old in re.findall(r"GBox-(\d+\.\d+\.\d+)\.(?:dmg|zip)", text):
        if old != version:
            broken.append(f"{page.relative_to(site)}: links to version {old}, the download is {version}")
if broken:
    print("Not ready. These links lead nowhere:\n  " + "\n  ".join(sorted(set(broken)))); sys.exit(1)
PY

# 5. A clean copy to upload, and the same thing zipped.
rm -rf "$OUT/GBox-site" "$OUT/GBox-site.zip"
rsync -a --exclude '.DS_Store' site/ "$OUT/GBox-site/"
xattr -cr "$OUT/GBox-site"
(cd "$OUT/GBox-site" && zip -qr -X ../GBox-site.zip .)

BIG="$(find "$OUT/GBox-site" -type f -size +10M | head -1)"
[[ -z "$BIG" ]] || echo "Warning: $BIG is over 10 MB, which Netlify's drag and drop can stall on."

echo "Ready: $OUT/GBox-site ($(find "$OUT/GBox-site" -type f | wc -l | tr -d ' ') files, $(du -sh "$OUT/GBox-site" | cut -f1 | tr -d ' ')), GBox $VERSION download included."
if [[ -n "$ADDRESS" ]]; then
  echo "Address: $ADDRESS (canonical links and sitemap.xml are in)."
  echo "Drag the GBox-site folder onto the Deploys page of your Netlify project to update it."
else
  echo "No address yet. Drag the GBox-site folder onto https://app.netlify.com/drop,"
  echo "then run this again with the address Netlify gives you and drag the folder once more."
fi
[[ -n "${GBOX_NO_OPEN:-}" ]] || open "$OUT"
