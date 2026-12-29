#!/bin/bash
# A copy for the public must have no company's settings in it. Stops unless the src/site.json in each
# built copy is the generic one, with nothing filled in:
#   tools/check-generic.sh <a web folder, a Windows .zip or a Mac .dmg> ...
set -euo pipefail
[[ $# -gt 0 ]] || { echo "Usage: tools/check-generic.sh <web folder, .zip or .dmg> ..."; exit 1; }
work="$(mktemp -d)"
trap 'hdiutil detach "$work/dmg" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
for f in "$@"; do
  case "$f" in
    *.dmg)
      mkdir -p "$work/dmg"
      hdiutil attach "$f" -readonly -nobrowse -mountpoint "$work/dmg" >/dev/null
      cp "$work/dmg/PlanMark.app/Contents/Resources/web/src/site.json" "$work/site.json"
      hdiutil detach "$work/dmg" >/dev/null ;;
    *.zip) unzip -p "$f" '*/web/src/site.json' > "$work/site.json" ;;
    *) cp "$f/src/site.json" "$work/site.json" ;;
  esac
  # (never prints what it found)
  python3 -I -c '
import json, sys
s = json.load(open(sys.argv[1], encoding="utf-8"))
same = s == json.load(open("src/site.json", encoding="utf-8"))
sys.exit(0 if same and s and not any(v for k, v in s.items() if k != "about") else 1)
' "$work/site.json" || { echo "::error::$(basename "$f") has settings of a company in it, or its site.json can't be read."; exit 1; }
  rm "$work/site.json"
  echo "$(basename "$f"): generic, no company settings."
done
