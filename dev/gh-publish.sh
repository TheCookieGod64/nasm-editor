#!/usr/bin/env bash
# Publish this website: push main, remove all releases/tags (not needed for a
# static website; upstream source lives at the upstream projects), enable Pages.
#
# Fine-grained PAT permissions needed:
#   Contents:      Read and write  (push, releases, tags)
#   Administration: Read and write (repo description/homepage, first-time Pages)
#   Pages:         Read and write  (only when creating the Pages site for the first time)
#   Metadata:      Read-only       (automatic)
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

# Serve index.html from main via GitHub Pages (idempotent), with the custom domain.
if ! gh api "repos/$REPO/pages" >/dev/null 2>&1; then
  gh api -X POST "repos/$REPO/pages" -f source.branch=main -f source.path=/
fi
# Custom domain comes from the CNAME file at the repo root; enforce HTTPS via
# the Pages API (needs Pages: Read and write + Administration: Read and write).
# Keep -f cname in the PUT: omitting it can unbind the custom domain.
grep -qxF 'nasm.thecookiegod64.is-a.dev' CNAME || echo 'nasm.thecookiegod64.is-a.dev' > CNAME
if ! gh api -X PUT "repos/$REPO/pages" \
  -f cname="nasm.thecookiegod64.is-a.dev" \
  -F https_enforced=true >/dev/null; then
  echo "Note: could not set Pages custom domain / HTTPS enforcement (token needs Pages: Read and write); CNAME file still applies."
fi

if ! gh repo edit "$REPO" \
  --description "Single-file offline NASM x86-64 assembler, linker & Unicorn WASM debugger" \
  --homepage "https://nasm.thecookiegod64.is-a.dev/"; then
  echo "Note: could not update repo description/homepage (token needs Administration: Read and write); existing settings kept."
fi

echo "Done: releases/tags removed, Pages enabled."
