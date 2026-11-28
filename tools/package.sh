#!/bin/sh
# Builds the Chrome Web Store upload, dist/tradeeyeshot-<version>.zip, from the project's files (tracked and new,
# not ignored), without the tests, docs, store material, tools and README. Run from anywhere: sh tools/package.sh
set -eu
cd "$(dirname "$0")/.."
version=$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")
mkdir -p dist
out="dist/tradeeyeshot-$version.zip"
rm -f "$out"
git ls-files --cached --others --exclude-standard \
  | grep -vE '^(tests|docs|tools|store|dist)/|^README\.md$|^\.gitignore$|(^|/)\.DS_Store$' \
  | while read -r f; do [ -f "$f" ] && echo "$f"; done \
  | zip -q -X "$out" -@
unzip -l "$out" | tail -1
echo "$out"
