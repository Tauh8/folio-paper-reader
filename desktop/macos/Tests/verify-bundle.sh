#!/usr/bin/env bash
# Verifies Folio.app bundle structure, Info.plist, codesign, icon, and cross-platform bridge protocol parity.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
REPO_ROOT="$(cd "${DESKTOP_DIR}/.." && pwd)"
APP_BUNDLE="${1:-${DESKTOP_DIR}/build/Folio.app}"

echo "==> Verifying ${APP_BUNDLE}"

test -d "${APP_BUNDLE}" || { echo "FAIL: missing ${APP_BUNDLE}" >&2; exit 1; }
test -x "${APP_BUNDLE}/Contents/MacOS/Folio" || { echo "FAIL: missing executable Contents/MacOS/Folio" >&2; exit 1; }
test -f "${APP_BUNDLE}/Contents/Resources/AppIcon.icns" || { echo "FAIL: missing AppIcon.icns" >&2; exit 1; }
test -f "${APP_BUNDLE}/Contents/Resources/web/index.html" || { echo "FAIL: missing offline splash web/index.html" >&2; exit 1; }
test -f "${APP_BUNDLE}/Contents/Resources/RuntimeManifest.json" || { echo "FAIL: missing RuntimeManifest.json" >&2; exit 1; }

RUNTIME="${APP_BUNDLE}/Contents/Resources/runtime"
if [[ -d "$RUNTIME" ]]; then
  test -x "$RUNTIME/bin/folio"
  test -f "$RUNTIME/lib/libpdfium.dylib"
  test -f "$RUNTIME/client/index.html"
  test -f "$RUNTIME/licenses/rust.txt"
  test -d "$RUNTIME/licenses/pdfium"
  test ! -d "$RUNTIME/client/local-library"
  test ! -f "$RUNTIME/bin/node"
  test ! -d "$RUNTIME/python"
  if find "$RUNTIME" \( -name '*.py' -o -iname '*harness*' -o -name 'reader.env' \) -print -quit | grep -q .; then
    echo 'FAIL: unexpected legacy runtime or private configuration' >&2
    exit 1
  fi
fi

test -f "$APP_BUNDLE/Contents/Frameworks/Sparkle.framework/Sparkle"
test -f "$APP_BUNDLE/Contents/Resources/Sparkle-LICENSE.txt"
for key in SURequireSignedFeed SUVerifyUpdateBeforeExtraction; do
  test "$(plutil -extract "$key" raw "$APP_BUNDLE/Contents/Info.plist")" = true
done
plutil -extract SUFeedURL raw "$APP_BUNDLE/Contents/Info.plist" | grep -Eq '/folio-updates/folio-(arm64|x86_64)\.xml$'
plutil -lint "${APP_BUNDLE}/Contents/Info.plist" >/dev/null
codesign --verify --deep --strict "${APP_BUNDLE}"

BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "${APP_BUNDLE}/Contents/Info.plist")"
PDF_UTI="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleDocumentTypes:0:LSItemContentTypes:0' "${APP_BUNDLE}/Contents/Info.plist")"

test "${BUNDLE_ID}" = "app.folio.reader" || { echo "FAIL: unexpected bundle id ${BUNDLE_ID}" >&2; exit 1; }
test "${PDF_UTI}" = "com.adobe.pdf" || { echo "FAIL: missing com.adobe.pdf document association" >&2; exit 1; }

# Verify bridge protocol contract parity across JSON spec, macOS Swift, Windows C++, and Web TypeScript.
node - "${REPO_ROOT}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const root = process.argv[2];
const protocol = JSON.parse(
  fs.readFileSync(path.join(root, "desktop/shared/bridge-protocol.json"), "utf8"),
);
const swiftBridge = fs.readFileSync(
  path.join(root, "desktop/macos/Sources/NativeBridge.swift"),
  "utf8",
);
const winHeader = fs.readFileSync(
  path.join(root, "desktop/windows/src/BridgeProtocol.h"),
  "utf8",
);
const webBridge = fs.readFileSync(
  path.join(root, "lib/desktop-bridge.ts"),
  "utf8",
);

for (const action of Object.keys(protocol.webToNativeActions)) {
  if (!swiftBridge.includes(`"${action}"`)) {
    throw new Error(`NativeBridge.swift missing action: ${action}`);
  }
  if (!winHeader.includes(`"${action}"`)) {
    throw new Error(`Windows BridgeProtocol.h missing action: ${action}`);
  }
}

for (const event of Object.keys(protocol.nativeToWebEvents)) {
  if (!winHeader.includes(`"${event}"`)) {
    throw new Error(`Windows BridgeProtocol.h missing event: ${event}`);
  }
}

for (const required of ["window.webkit?.messageHandlers?.folio", "window.chrome?.webview", "__FOLIO_DESKTOP_RECEIVE__"]) {
  if (!webBridge.includes(required)) {
    throw new Error(`lib/desktop-bridge.ts missing cross-platform hook: ${required}`);
  }
}

console.log(
  `PASS: protocol parity verified (${Object.keys(protocol.webToNativeActions).length} actions, ${Object.keys(protocol.nativeToWebEvents).length} events)`,
);
NODE

echo "PASS: ${APP_BUNDLE} passed all bundle, signature, UTI, and protocol checks."
