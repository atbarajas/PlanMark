#!/bin/bash
# Are the packages dotnet downloaded for the Windows app the ones in win/packages.sha256? That includes .NET's
# own parts that go inside PlanMark, which win/packages.lock.json doesn't list. win/build.sh asks this on
# GitHub, after the download and before anything is built:
#   tools/check-nuget.sh <folder of downloaded packages>
# When it stops after a change of yours, compare each line it shows with nuget.org's own copy, then add it.
set -euo pipefail
list="$(cd "$(dirname "$0")/.." && pwd)/win/packages.sha256"
cd "$1"
n=0 bad=0
while IFS= read -r f; do
  n=$((n + 1))
  line="$(shasum -a 256 "$f" | cut -d' ' -f1)  $(basename "$f")"
  grep -qxF -- "$line" "$list" || { echo "Not in win/packages.sha256: $line"; bad=1; }
done < <(find . -name '*.nupkg' | LC_ALL=C sort)
[[ $n -gt 0 ]] || { echo "::error::No downloaded packages found to check."; exit 1; }
[[ $bad == 0 ]] || { echo "::error::A package for the Windows app isn't the one that was checked."; exit 1; }
echo "Packages for the Windows app are as reviewed: $n."
