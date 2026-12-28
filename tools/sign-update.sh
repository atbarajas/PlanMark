#!/bin/bash
# Signs PlanMark update files (the .dmg and .zip files handed out in the shared folder): writes
# <file>.sig next to each, a short signed note:
#   PlanMark update 1
#   file PlanMark-0.7.6-x64.zip
#   sha256 <the file's SHA-256, hex>
#   signature <base64 ECDSA P-256 signature (DER) over the three lines above, each ending in a newline>
# The note names the file (so its version and, on Windows, its architecture), so an old release or
# another architecture's can't be renamed into a newer one, and PlanMark can tell a real update from a
# file anyone drops in the shared folder before it counts it (mac/update.swift, win/Install.cs).
# The private key stays on the release Mac, outside the project:
#   ~/.planmark/update-signing-key.pem   (keep a backup somewhere safe: without it, no update can be signed)
set -euo pipefail
KEY="${PLANMARK_SIGNING_KEY:-$HOME/.planmark/update-signing-key.pem}"
if [[ ! -f "$KEY" ]]; then echo "No update signing key at $KEY: the update can't be signed." >&2; exit 1; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
openssl ec -in "$KEY" -pubout -out "$tmp/pub.pem" 2>/dev/null
for f in "$@"; do
  name=$(basename "$f")
  sha=$(shasum -a 256 "$f" | cut -d' ' -f1)
  printf 'PlanMark update 1\nfile %s\nsha256 %s\n' "$name" "$sha" > "$tmp/note"
  openssl dgst -sha256 -sign "$KEY" -out "$tmp/sig" "$tmp/note"
  openssl dgst -sha256 -verify "$tmp/pub.pem" -signature "$tmp/sig" "$tmp/note" >/dev/null
  { cat "$tmp/note"; printf 'signature %s\n' "$(base64 < "$tmp/sig" | tr -d '\n')"; } > "$f.sig"
  echo "Signed $f"
done
