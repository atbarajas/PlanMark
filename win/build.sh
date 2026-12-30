#!/bin/bash
# Builds PlanMark for Windows into dist/windows/PlanMark-<version>-<arch>/ (PlanMark.exe + web/),
# and a .zip of each, from the web app + win/*.cs. Runs on a Mac (or Linux) with the .NET 8 SDK.
# Usage: win/build.sh [x64|arm64|all]   (default: all)
# Each .zip is signed for the updater (needs the key), unless PLANMARK_UNSIGNED=1: GitHub's release signs it later, apart.
set -euo pipefail
cd "$(dirname "$0")/.."
DOTNET="${DOTNET:-$HOME/.dotnet/dotnet}"
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
VERSION=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" mac/Info.plist 2>/dev/null || echo 0.0.0)
ARCHES=("${1:-all}")
[[ "${ARCHES[0]}" == all ]] && ARCHES=(x64 arm64)
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The icon: the same Angular Split P as the Mac app (mac/icon.swift + mac/appicon.swift, from
# src/appicon-shape.json) in the default accent, packed as a Windows .ico. Each size is drawn, not shrunk,
# and the small ones get the wider gap. Made on a Mac; elsewhere the .ico in the repository is used.
if command -v xcrun >/dev/null; then
  echo "Making icon…"
  cp mac/icon.swift "$WORK/main.swift"
  xcrun swiftc -O "$WORK/main.swift" mac/appicon.swift -o "$WORK/icon"
  for s in 16 20 24 32 40 48 64 256; do "$WORK/icon" "$WORK/i$s.png" win $s; done
  python3 -I - "$WORK" win/PlanMark.ico <<'PY'
import struct, sys, os
work, out = sys.argv[1], sys.argv[2]
sizes = [16, 20, 24, 32, 40, 48, 64, 256]
data = [open(os.path.join(work, f"i{s}.png"), "rb").read() for s in sizes]
head = struct.pack("<HHH", 0, 1, len(sizes))
off = 6 + 16 * len(sizes)
dirs = b""
for s, d in zip(sizes, data):
    dirs += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(d), off)
    off += len(d)
open(out, "wb").write(head + dirs + b"".join(data))
PY
fi

# On GitHub, only the exact packages in win/packages.lock.json (their versions and SHA-512) go in. After changing
# a package, make that list again with the .NET SDK version in .github/workflows/release.yml:
#   dotnet restore win/PlanMark.csproj -p:RuntimeIdentifier=win-x64 --force-evaluate -p:RestorePackagesWithLockFile=true
# .NET's own parts that go inside PlanMark aren't in that list. So everything downloaded is also compared with
# win/packages.sha256 (tools/check-nuget.sh), before anything is built.
LOCKED=()
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
  LOCKED=(-p:RestorePackagesWithLockFile=true -p:RestoreLockedMode=true)
  export NUGET_PACKAGES="$WORK/nuget" # (a new folder: only what this build downloads)
fi
mkdir -p dist/windows
for arch in "${ARCHES[@]}"; do
  echo "Compiling for Windows ${arch}…"
  OUT="dist/windows/PlanMark-$VERSION-$arch"
  rm -rf "$OUT"
  if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
    "$DOTNET" restore win/PlanMark.csproj "-p:RuntimeIdentifier=win-$arch" -p:Configuration=Release -v quiet -nologo "${LOCKED[@]}"
    tools/check-nuget.sh "$NUGET_PACKAGES"
  fi
  "$DOTNET" publish win/PlanMark.csproj -c Release -r "win-$arch" -o "$OUT" -p:Version="$VERSION" -p:DebugType=none -v quiet -nologo ${LOCKED[@]+--no-restore "${LOCKED[@]}"}
  mkdir -p "$OUT/web"
  cp -R index.html styles.css src vendor logo.png "$OUT/web/"
  cp win/LICENSE-pdfium.txt "$OUT/web/vendor/"
  cp LICENSE THIRD-PARTY-NOTICES.md "$OUT/web/" # (the GPL goes with every copy)
  cp LICENSE "$OUT/LICENSE.txt" # (and beside PlanMark.exe, where someone opening the zip sees it)
  tools/site-settings.sh "$OUT/web" # one company's IDs and update folders, kept out of the code
  rm -f "$OUT"/*.pdb "$OUT"/*.xml
  (cd dist/windows && rm -f "PlanMark-$VERSION-$arch.zip" && zip -qr "PlanMark-$VERSION-$arch.zip" "PlanMark-$VERSION-$arch")
  if [[ -n "${PLANMARK_UNSIGNED:-}" ]]; then echo "Built $OUT (and .zip, not signed)"; continue; fi
  tools/sign-update.sh "dist/windows/PlanMark-$VERSION-$arch.zip" # PlanMark only installs updates with a good signature
  echo "Built $OUT (and .zip, signed)"
done
