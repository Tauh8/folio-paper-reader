#!/usr/bin/env bash
# Keep the updater and release tools on exactly the same verified SDK.
set -euo pipefail
version=2.10.1
dest="$(cd "$(dirname "$0")/../.." && pwd)/build/sparkle-$version"
mkdir -p "$dest"
archive="$dest/sdk.tar.xz"
if [[ ! -f "$archive" ]]; then
  curl -fsSL --retry 4 --proto '=https' \
    "https://github.com/sparkle-project/Sparkle/releases/download/$version/Sparkle-$version.tar.xz" \
    -o "$archive.part"
  mv "$archive.part" "$archive"
fi
echo "1a856d2a9edb8e628de88121d7be04cf0e2167f8641650b78fca00b14244cf27  $archive" | shasum -a 256 -c - >&2
tar -xf "$archive" -C "$dest" Sparkle.framework LICENSE bin
codesign --verify --deep --strict "$dest/Sparkle.framework"
echo "$dest"
