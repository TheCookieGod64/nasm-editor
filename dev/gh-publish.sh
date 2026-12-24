#!/usr/bin/env bash
# Publish this website: push main, remove all releases/tags (not needed for a
# static website; upstream source lives at the upstream projects), enable Pages.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO="TheCookieGod64/nasm-editor"

gh auth status
git push origin main

# Delete every release together with its tag.
for tag in $(gh release list --repo "$REPO" --limit 100 --json tagName --jq '.[].tagName'); do
  echo "Deleting release and tag: $tag"
  gh release delete "$tag" --repo "$REPO" --yes --cleanup-tag
done

# Remove any leftover tags without a release.
for tag in $(gh api "repos/$REPO/tags" --jq '.[].name'); do
  echo "Deleting leftover tag: $tag"
  gh api -X DELETE "repos/$REPO/git/refs/tags/$tag"
done

# Serve index.html from main via GitHub Pages (idempotent).
if ! gh api "repos/$REPO/pages" >/dev/null 2>&1; then
  gh api -X POST "repos/$REPO/pages" -f source.branch=main -f source.path=/
fi

gh repo edit "$REPO" \
  --description "Single-file offline NASM x86-64 assembler & ELF linker playground" \
  --homepage "https://thecookiegod64.github.io/nasm-editor/"

echo "Done: releases/tags removed, Pages enabled."
