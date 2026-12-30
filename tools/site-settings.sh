#!/bin/bash
# Writes one company's settings into a built copy of PlanMark: tools/site-settings.sh <web folder>.
# They come from the PLANMARK_SITE secret (on GitHub: Settings › Secrets and variables › Actions ›
# Secrets), or else from site.local.json in the repository's top folder (never committed: .gitignore).
# Without either, the build keeps the generic src/site.json. See src/site.json for the fields, and
# docs/release-setup.md. A field that's misspelled or of the wrong kind stops the build.
#   tools/site-settings.sh --check    only checks them, and that none a company needs is left out (a release).
# Nothing is printed: the values stay out of public build logs.
set -euo pipefail
web="$1"
src="${PLANMARK_SITE:-}"
# (on GitHub only the secret counts: a site.local.json there was committed by mistake, or slipped in)
if [[ -n "${GITHUB_ACTIONS:-}" && -e site.local.json ]]; then echo "::error::site.local.json must never be committed."; exit 1; fi
if [[ -z "$src" && -f site.local.json ]]; then src="$(cat site.local.json)"; fi
if [[ -z "$src" ]]; then
  [[ "$web" != --check ]] || { echo "::error::No PLANMARK_SITE. See docs/release-setup.md."; exit 1; }
  echo "Generic build: no company settings (PLANMARK_SITE or site.local.json)."; exit 0
fi
printf '%s' "$src" | python3 -I -c '
import json, re, sys
def stop(why):
    sys.exit("::error::PLANMARK_SITE (or site.local.json): " + why + ". See docs/release-setup.md.")
def once(pairs):
    if len({k for k, _ in pairs}) != len(pairs):
        stop("a field is there twice")
    return dict(pairs)
try:
    s = json.loads(sys.stdin.buffer.read().decode("utf-8"), object_pairs_hook=once)
except ValueError:
    stop("it can\u0027t be read as JSON")
if not isinstance(s, dict):
    stop("it must be one JSON object")
lists, texts, whole = ("updateFoldersMac", "updateFoldersWindows"), ("msClientId", "msTenant", "updateHelpWindows"), sys.argv[1] == "--check"
unknown = sum(k not in lists + texts + ("about",) for k in s)
if unknown:
    stop(f"{unknown} of its fields have a name PlanMark doesn\u0027t know")
guid = "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
for k in texts:
    v = s.get(k, "")
    if not isinstance(v, str):
        stop(k + " must be text")
    if re.fullmatch(r"\s*<.*>\s*", v, re.S) or (v and not v.strip()):
        stop(k + " isn\u0027t filled in")
if s.get("msClientId") and not re.fullmatch(guid, s["msClientId"]):
    stop("msClientId must be an ID, such as 00000000-0000-0000-0000-000000000000")
if s.get("msTenant") and not re.fullmatch(guid + r"|[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+", s["msTenant"]):
    stop("msTenant must be an ID, such as 00000000-0000-0000-0000-000000000000, or a domain")
for k in lists:
    v = s.get(k, [])
    if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
        stop(k + " must be a list of folders, in [ ]")
    for x in v:
        parts = re.split(r"[/\\]", x)
        if not all(p.strip() for p in parts) or ".." in parts or re.search(r"[<>:\x00-\x1f]", x) or (k == "updateFoldersMac" and "\\" in x):
            stop(k + " has a folder that isn\u0027t written like Folder/PlanMark/mac")
missing = [k for k in lists + texts[:2] if not s.get(k)]
if whole and missing:
    stop("nothing filled in for " + ", ".join(missing))
if not whole:
    with open(sys.argv[1], "w", encoding="utf-8") as out:
        json.dump(s, out, indent=2, ensure_ascii=False)
' "$([[ "$web" == --check ]] && echo --check || echo "$web/src/site.json")" || exit 1
if [[ "$web" == --check ]]; then echo "The company's settings are complete."; else echo "Company settings written into this build."; fi
