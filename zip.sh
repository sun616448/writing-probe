#!/bin/bash
# Builds the Chrome Web Store upload. The zip contains config.js (your Worker URL + secret),
# so it is gitignored — never commit it.
set -e
cd "$(dirname "$0")"
if [ ! -f chrome-extension/config.js ]; then
  echo "chrome-extension/config.js is missing — copy config.example.js and fill it in first." >&2
  exit 1
fi
VERSION=$(python3 -c "import json;print(json.load(open('chrome-extension/manifest.json'))['version'])")
OUT="thinking-probe-$VERSION.zip"
rm -f "$OUT"
zip -r "$OUT" chrome-extension/ -x "*.DS_Store" -x "chrome-extension/config.example.js"
echo "Done — $OUT is ready to upload."
