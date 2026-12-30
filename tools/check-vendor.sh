#!/bin/bash
# Is the outside code in vendor/ and mac/vendor/ exactly what was reviewed? Compares every file with
# tools/vendor-checksums.txt. A changed, missing or added file stops it.
# After updating outside code on purpose: check it against the original project's own release, then
#   tools/check-vendor.sh --write
# and commit the list with it. Where each part comes from: THIRD-PARTY-NOTICES.md and the LICENSE files beside it.
set -euo pipefail
cd "$(dirname "$0")/.."
LIST=tools/vendor-checksums.txt
now() { # (links count too, so one can't stand in for a file)
  find vendor mac/vendor ! -type d ! -name .DS_Store -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' f; do
    if [[ -L "$f" ]]; then echo "link  $f"; else shasum -a 256 "$f"; fi
  done
}
if [[ "${1:-}" == "--write" ]]; then now > "$LIST"; echo "Written: $LIST"; exit 0; fi
if ! changed="$(diff "$LIST" <(now))"; then
  echo "::error::Outside code (vendor/, mac/vendor/) isn't what tools/vendor-checksums.txt says."
  echo "$changed"
  exit 1
fi
echo "Outside code is as reviewed: $(wc -l < "$LIST" | tr -d ' ') files."
