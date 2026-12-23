#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DEST="$1"
ARCH="$2"
CLIENT="$3"
cd "$ROOT"
python3 scripts/build-runtime.py --client "$CLIENT" --arch "$ARCH"
ditto desktop/build/runtime "$DEST"
lipo "$DEST/bin/folio" -verify_arch "$ARCH"
lipo "$DEST/lib/libpdfium.dylib" -verify_arch "$ARCH"
