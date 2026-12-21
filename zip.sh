#!/bin/bash
# Builds the Chrome Web Store upload. The zip contains config.js (your Worker URL + secret),
# so it is gitignored — never commit it.
# manifest.json's "key" (keeps the unpacked dev copy on the store's extension ID) is stripped
# from the upload, because the Web Store rejects packages that include it.
set -e
cd "$(dirname "$0")"
if [ ! -f chrome-extension/config.js ]; then
  echo "chrome-extension/config.js is missing — copy config.example.js and fill it in first." >&2
  exit 1
fi
VERSION=$(python3 -c "import json;print(json.load(open('chrome-extension/manifest.json'))['version'])")
OUT="$PWD/thinking-probe-$VERSION.zip"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
rsync -a --exclude '.DS_Store' --exclude 'config.example.js' chrome-extension/ "$TMP/chrome-extension/"
python3 - "$TMP/chrome-extension/manifest.json" <<'PY'
import json, sys
p = sys.argv[1]; m = json.load(open(p)); m.pop('key', None)
open(p, 'w').write(json.dumps(m, indent=2, ensure_ascii=False) + '\n')
PY
rm -f "$OUT"
(cd "$TMP" && zip -qr "$OUT" chrome-extension)
echo "Done — $(basename "$OUT") is ready to upload."
