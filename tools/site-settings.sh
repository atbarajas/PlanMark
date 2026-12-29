#!/bin/bash
# Writes one company's settings into a built copy of PlanMark: tools/site-settings.sh <web folder>.
# They come from the PLANMARK_SITE secret (on GitHub: Settings › Secrets and variables › Actions ›
# Secrets), or else from site.local.json in the repository's top folder (never committed: .gitignore).
# Without either, the build keeps the generic src/site.json. See src/site.json for the fields, and
# docs/release-setup.md. Nothing is printed: the values stay out of public build logs.
set -euo pipefail
web="$1"
src="${PLANMARK_SITE:-}"
# (on GitHub only the secret counts: a site.local.json there was committed by mistake, or slipped in)
if [[ -n "${GITHUB_ACTIONS:-}" && -e site.local.json ]]; then echo "::error::site.local.json must never be committed."; exit 1; fi
if [[ -z "$src" && -f site.local.json ]]; then src="$(cat site.local.json)"; fi
[[ -n "$src" ]] || { echo "Generic build: no company settings (PLANMARK_SITE or site.local.json)."; exit 0; }
printf '%s' "$src" | python3 -I -c '
import json, sys
s = json.load(sys.stdin)
assert isinstance(s, dict), "PLANMARK_SITE must be one JSON object"
for k in ("updateFoldersMac", "updateFoldersWindows"):
    assert all(isinstance(x, str) for x in s.get(k, [])), k + " must be a list of folder paths"
for k in ("msClientId", "msTenant", "updateHelpWindows"):
    assert isinstance(s.get(k, ""), str), k + " must be text"
json.dump(s, open(sys.argv[1], "w"), indent=2, ensure_ascii=False)
' "$web/src/site.json" || { echo "PLANMARK_SITE (or site.local.json) isn't valid: see src/site.json for its fields."; exit 1; }
echo "Company settings written into this build."
