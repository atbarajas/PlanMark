#!/bin/bash
# Builds dist/PlanMark.app from the web app + mac/main.swift. Needs only the Xcode Command Line Tools.
# Usage: mac/build.sh [--install | --dmg | --test-dmg]
#   --install    copies the app into /Applications
#   --dmg        the release disk image, dist/PlanMark-x.y.z.dmg, signed for the updater (needs the key;
#                with PLANMARK_UNSIGNED=1 it isn't signed here: GitHub's release signs it later, apart)
#   --test-dmg   a test build's disk image, dist/PlanMark-test-build-<commit>.dmg, not signed: the updater
#                never offers it (its name has no version, and it has no .sig). GitHub makes these
#                (.github/workflows/mac-test-build.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
APP="dist/PlanMark.app"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "Compiling…"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web"
# Universal binary: runs natively on Apple Silicon and Intel Macs.
for arch in arm64 x86_64; do
  xcrun swiftc -O -swift-version 5 -target "$arch-apple-macos13.0" \
    -framework Cocoa -framework WebKit -framework Vision -framework Network mac/main.swift mac/mcp.swift mac/update.swift mac/pdfium.swift mac/printers.swift mac/msauth.swift mac/appicon.swift -o "$WORK/PlanMark-$arch"
done
lipo -create "$WORK/PlanMark-arm64" "$WORK/PlanMark-x86_64" -output "$APP/Contents/MacOS/PlanMark"

echo "Bundling web app…"
cp mac/Info.plist "$APP/Contents/"
# Which build this is (the drawing report shows it, so a report says whether a fix is in).
# ("+": what's bundled differs from that commit: changed or new files, the vendor folder included)
DIRTY=$(git status --porcelain --untracked-files=all -- index.html styles.css src vendor mac 2>/dev/null || echo unknown)
BUILD="$(git rev-parse --short HEAD 2>/dev/null || echo '?')${DIRTY:++}"
/usr/libexec/PlistBuddy -c "Add :PlanMarkBuild string $BUILD $(date '+%Y-%m-%d %H:%M')" "$APP/Contents/Info.plist"
# PDFium, the page-drawing engine (pdfium.swift), and its licence.
mkdir -p "$APP/Contents/Frameworks"
cp mac/vendor/libpdfium.dylib "$APP/Contents/Frameworks/"
cp mac/vendor/LICENSE-pdfium.txt "$APP/Contents/Resources/"
cp -R index.html styles.css src vendor "$APP/Contents/Resources/web/"
cp LICENSE THIRD-PARTY-NOTICES.md "$APP/Contents/Resources/web/" # (the GPL goes with every copy)
tools/site-settings.sh "$APP/Contents/Resources/web" # one company's IDs and update folders, kept out of the code

echo "Making icon…"
# The Angular Split P in the default accent (mac/icon.swift + mac/appicon.swift, src/appicon-shape.json),
# drawn at each size rather than shrunk, so the small ones stay crisp.
cp mac/icon.swift "$WORK/main.swift"
xcrun swiftc -O "$WORK/main.swift" mac/appicon.swift -o "$WORK/icon"
mkdir "$WORK/AppIcon.iconset"
for s in 16 32 128 256 512; do
  "$WORK/icon" "$WORK/AppIcon.iconset/icon_${s}x${s}.png" mac $s
  "$WORK/icon" "$WORK/AppIcon.iconset/icon_${s}x${s}@2x.png" mac $((s * 2))
done
iconutil -c icns "$WORK/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
"$WORK/icon" "$APP/Contents/Resources/web/logo.png" mac 256 # the app's own logo until the page draws it in the accent
cp "$APP/Contents/Resources/web/logo.png" logo.png

codesign --force --deep --sign - "$APP"
echo "Built $APP"

# A disk image: the app and a link to Applications, to drag it onto.
make_dmg() {
  local out="$1" stage="$WORK/dmg"
  mkdir -p "$stage"
  cp -R "$APP" "$stage/"
  ln -s /Applications "$stage/Applications"
  rm -f "$out"
  hdiutil create -volname "PlanMark" -srcfolder "$stage" -ov -format UDZO "$out" >/dev/null
  echo "Made $out"
}
if [[ "${1:-}" == "--dmg" ]]; then
  VERSION=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" mac/Info.plist)
  make_dmg "dist/PlanMark-$VERSION.dmg"
  if [[ -n "${PLANMARK_UNSIGNED:-}" ]]; then echo "Not signed (PLANMARK_UNSIGNED)"
  else tools/sign-update.sh "dist/PlanMark-$VERSION.dmg"; fi # PlanMark only installs updates with a good signature
fi
if [[ "${1:-}" == "--test-dmg" ]]; then
  make_dmg "dist/PlanMark-test-build-${BUILD//+/-changed}.dmg"
fi

if [[ "${1:-}" == "--install" ]]; then
  rm -rf /Applications/PlanMark.app
  cp -R "$APP" /Applications/
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f /Applications/PlanMark.app
  echo "Installed /Applications/PlanMark.app"
fi
