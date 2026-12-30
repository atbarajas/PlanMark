#!/bin/bash
# Merges a pull request into main in a repository of its own, only as data for tools/pr-guard.py to look at:
#   tools/pr-merge.sh <repository address> <main's commit> <pull request number> <its newest commit> <new folder>
# There's no working folder, so none of its files are ever written out, opened or run.
set -euo pipefail
from="$1" main="$2" number="$3" head="$4" to="$5"
[[ "$number" =~ ^[0-9]+$ && "$main" =~ ^[0-9a-f]{40}$ && "$head" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::Not a pull request."; exit 1; }
git init -q --bare "$to"
cd "$to"
git fetch -q --no-tags "$from" "$main" "+refs/pull/$number/head:refs/heads/change"
[[ "$(git rev-parse refs/heads/change)" == "$head" ]] || { echo "::error::The pull request changed while it was being checked. Its newest commit is checked by itself."; exit 1; }
tree="$(git merge-tree --write-tree "$main" "$head")" || { echo "::error::This can't be merged into main as it is: update it with main first."; exit 1; }
export GIT_AUTHOR_NAME=check GIT_AUTHOR_EMAIL=check@localhost GIT_COMMITTER_NAME=check GIT_COMMITTER_EMAIL=check@localhost
git update-ref --no-deref HEAD "$(git commit-tree "$tree" -p "$main" -p "$head" -m check)"
