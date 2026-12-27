#!/usr/bin/env bash
# Four-step zero-Xcode build pipeline for Folio.app (macOS Native Swift + WKWebView):
#   1. Optional frontend verification/build (--build-web)
#   2. CoreGraphics 10-size Retina AppIcon.icns synthesis (cached by mtime)
#   3. Optimized native Mach-O compilation with Apple swiftc -O
#   4. Standard macOS .app bundle assembly + ad-hoc codesign (+ optional --install / --dmg)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MACOS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
DESKTOP_DIR="$(cd "${MACOS_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${DESKTOP_DIR}/.." && pwd)"

BUILD_DIR="${DESKTOP_DIR}/build"
APP_NAME="Folio"
APP_BUNDLE="${BUILD_DIR}/${APP_NAME}.app"
ICON_CACHE="${BUILD_DIR}/AppIcon.icns"
DMG_PATH="${BUILD_DIR}/${APP_NAME}.dmg"

BUILD_WEB=false
INSTALL_APPS=false
CREATE_DMG=false
RELEASE_MODE=false
BUNDLE_RUNTIME=false
TARGET_ARCH=""
DIST_DIR=""
SIGN_IDENTITY="-"
CUSTOM_DMG_PATH=""
ARCH_FLAGS=()

usage() {
  cat <<'EOF'
Usage: build.sh [options]

Options:
  --build-web          Run `npm run typecheck && npm run desktop:client` before packaging
  --install            Sync built Folio.app into /Applications/Folio.app
  --dmg                Create styled distributable Folio.dmg next to Folio.app
  --dmg-out <path>     Custom output path for the generated .dmg (implies --dmg)
  --bundle-runtime     Bundle Rust, PDFium and the static reader inside Folio.app
  --dist-dir <path>    Path to pre-built desktop client directory when using --bundle-runtime
  --arch <arch>        Target architecture (arm64 or x86_64; defaults to host arch)
  --release            Omit local checkoutRoot from RuntimeManifest.json (for public releases)
  --universal          Build fat arm64 + x86_64 Swift binary (shell-only mode)
  --sign <identity>    codesign identity (default: "-" ad-hoc local signing)
  -h, --help           Show this help message
EOF
}

UNIVERSAL=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-web) BUILD_WEB=true; shift ;;
    --install) INSTALL_APPS=true; shift ;;
    --dmg) CREATE_DMG=true; shift ;;
    --dmg-out) CREATE_DMG=true; CUSTOM_DMG_PATH="${2:?missing dmg output path}"; shift 2 ;;
    --bundle-runtime) BUNDLE_RUNTIME=true; shift ;;
    --dist-dir) DIST_DIR="${2:?missing dist dir}"; shift 2 ;;
    --arch) TARGET_ARCH="${2:?missing architecture}"; shift 2 ;;
    --release) RELEASE_MODE=true; shift ;;
    --universal) UNIVERSAL=true; shift ;;
    --sign) SIGN_IDENTITY="${2:?missing signing identity}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "${TARGET_ARCH}" ]]; then
  TARGET_ARCH="$(uname -m)"
fi

if [[ -n "${CUSTOM_DMG_PATH}" ]]; then
  DMG_PATH="${CUSTOM_DMG_PATH}"
fi

START_TS="$(date +%s)"
mkdir -p "${BUILD_DIR}"

# Remove orphaned staging temp directories from interrupted builds.
find "${BUILD_DIR}" -maxdepth 1 -type d -name 'tmp*' -exec rm -rf {} + 2>/dev/null || true

VERSION="$(node -e "console.log(JSON.parse(require('fs').readFileSync('${REPO_ROOT}/package.json','utf8')).version)")"
BUILD_NUMBER="$(git -C "${REPO_ROOT}" rev-list --count HEAD 2>/dev/null || echo 1)"

echo "==> Building ${APP_NAME}.app v${VERSION} (build ${BUILD_NUMBER})"

# Step 1: Optional web bundle build
if [[ "${BUILD_WEB}" == "true" ]]; then
  echo "[1/4] Building web workspace (npm run typecheck && npm run desktop:client)..."
  (cd "${REPO_ROOT}" && npm run typecheck && npm run desktop:client)
else
  echo "[1/4] Skipping web build (pass --build-web to rebuild the desktop client)"
fi

# Step 2: Synthesize AppIcon.icns via CoreGraphics + iconutil when make_icon.swift changes
ICON_SCRIPT="${SCRIPT_DIR}/make_icon.swift"
if [[ ! -f "${ICON_CACHE}" || "${ICON_SCRIPT}" -nt "${ICON_CACHE}" ]]; then
  echo "[2/4] Synthesizing 10-size Retina AppIcon.icns via CoreGraphics..."
  swift "${ICON_SCRIPT}" "${ICON_CACHE}"
else
  echo "[2/4] Reusing cached AppIcon.icns (up to date)"
fi

# Step 3: Compile Swift native shell directly with swiftc -O (no Xcode project needed)
echo "[3/4] Compiling Swift native shell (swiftc -O)..."
SOURCES=("${MACOS_DIR}"/Sources/*.swift)
BINARY_OUT="${BUILD_DIR}/${APP_NAME}"
SDK_PATH="$(xcrun --show-sdk-path)"
MIN_MACOS="13.0"
SPARKLE_DIR="$(bash "$SCRIPT_DIR/sparkle.sh")"
# Prune outdated Sparkle SDK versions left behind by previous builds.
find "${BUILD_DIR}" -maxdepth 1 -type d -name 'sparkle-*' ! -path "${SPARKLE_DIR}" -exec rm -rf {} + 2>/dev/null || true

compile_arch() {
  local arch="$1"
  local out="$2"
  swiftc -O \
    -target "${arch}-apple-macos${MIN_MACOS}" \
    -sdk "${SDK_PATH}" \
    -F "$SPARKLE_DIR" -framework Sparkle \
    -Xlinker -rpath -Xlinker '@executable_path/../Frameworks' \
    -framework Cocoa \
    -framework Security \
    -framework WebKit \
    -framework UniformTypeIdentifiers \
    "${SOURCES[@]}" \
    -o "${out}"
}

if [[ "${UNIVERSAL}" == "true" && "${BUNDLE_RUNTIME}" != "true" ]]; then
  compile_arch "arm64" "${BUILD_DIR}/${APP_NAME}-arm64"
  compile_arch "x86_64" "${BUILD_DIR}/${APP_NAME}-x86_64"
  lipo -create -output "${BINARY_OUT}" "${BUILD_DIR}/${APP_NAME}-arm64" "${BUILD_DIR}/${APP_NAME}-x86_64"
  rm -f "${BUILD_DIR}/${APP_NAME}-arm64" "${BUILD_DIR}/${APP_NAME}-x86_64"
else
  compile_arch "${TARGET_ARCH}" "${BINARY_OUT}"
fi

# Step 4: Assemble standard macOS .app bundle + codesign
echo "[4/4] Assembling ${APP_NAME}.app bundle and signing..."
rm -rf "${APP_BUNDLE}"
mkdir -p \
  "${APP_BUNDLE}/Contents/MacOS" \
  "${APP_BUNDLE}/Contents/Resources/web"

cp "${BINARY_OUT}" "${APP_BUNDLE}/Contents/MacOS/${APP_NAME}"
chmod +x "${APP_BUNDLE}/Contents/MacOS/${APP_NAME}"
rm -f "${BINARY_OUT}"

mkdir -p "$APP_BUNDLE/Contents/Frameworks"
ditto "$SPARKLE_DIR/Sparkle.framework" "$APP_BUNDLE/Contents/Frameworks/Sparkle.framework"
cp "$SPARKLE_DIR/LICENSE" "$APP_BUNDLE/Contents/Resources/Sparkle-LICENSE.txt"
cp "${ICON_CACHE}" "${APP_BUNDLE}/Contents/Resources/AppIcon.icns"
cp -R "${DESKTOP_DIR}/shared/splash/." "${APP_BUNDLE}/Contents/Resources/web/"

sed \
  -e "s/__ARCH__/$TARGET_ARCH/g" \
  -e "s/__VERSION__/${VERSION}/g" \
  -e "s/__BUILD_NUMBER__/${BUILD_NUMBER}/g" \
  "${MACOS_DIR}/Resources/Info.plist" > "${APP_BUNDLE}/Contents/Info.plist"

BUILT_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
if [[ "${RELEASE_MODE}" == "true" ]]; then
  CHECKOUT_JSON="null"
else
  CHECKOUT_JSON="\"${REPO_ROOT}\""
fi
cat > "${APP_BUNDLE}/Contents/Resources/RuntimeManifest.json" <<EOF
{
  "version": "${VERSION}",
  "checkoutRoot": ${CHECKOUT_JSON},
  "builtAt": "${BUILT_AT}"
}
EOF

printf 'APPL????' > "${APP_BUNDLE}/Contents/PkgInfo"

if [[ "${BUNDLE_RUNTIME}" == "true" ]]; then
  RESOLVED_DIST="${DIST_DIR:-${BUILD_DIR}/client}"
  if [[ ! -f "$RESOLVED_DIST/index.html" && -z "$DIST_DIR" ]]; then
    (cd "$REPO_ROOT" && npm run desktop:client)
  fi
  bash "${SCRIPT_DIR}/bundle_runtime.sh" "${APP_BUNDLE}/Contents/Resources/runtime" "${TARGET_ARCH}" "${RESOLVED_DIST}"
fi

plutil -lint "${APP_BUNDLE}/Contents/Info.plist" >/dev/null
if [[ "${SIGN_IDENTITY}" == "-" ]]; then
  if [[ "${BUNDLE_RUNTIME}" == "true" ]]; then
    # Sign nested Mach-O binaries inside Contents/Resources/runtime before signing the outer .app bundle
    echo "==> Ad-hoc signing nested runtime binaries and app bundle..."
    find "${APP_BUNDLE}/Contents/Resources/runtime" -type f \( -name "*.dylib" -o -name "*.so" -o -perm -111 \) -print0 | while IFS= read -r -d '' bin; do
      if file -b "${bin}" | grep -q "Mach-O"; then
        codesign --force --sign "-" "${bin}"
      fi
    done
  fi
  codesign --force --sign "-" "${APP_BUNDLE}"
  codesign --verify --deep --strict "${APP_BUNDLE}"
else
  echo "==> Developer ID signing Sparkle, nested runtime binaries, and app bundle (Hardened Runtime)..."
  SPARKLE_FW="${APP_BUNDLE}/Contents/Frameworks/Sparkle.framework"
  SPARKLE_VER="${SPARKLE_FW}/Versions/B"
  codesign --force --timestamp --options runtime --sign "${SIGN_IDENTITY}" "${SPARKLE_VER}/XPCServices/Installer.xpc"
  codesign --force --timestamp --options runtime --preserve-metadata=entitlements --sign "${SIGN_IDENTITY}" "${SPARKLE_VER}/XPCServices/Downloader.xpc"
  codesign --force --timestamp --options runtime --sign "${SIGN_IDENTITY}" "${SPARKLE_VER}/Autoupdate"
  codesign --force --timestamp --options runtime --sign "${SIGN_IDENTITY}" "${SPARKLE_VER}/Updater.app"
  codesign --force --timestamp --options runtime --sign "${SIGN_IDENTITY}" "${SPARKLE_FW}"
  if [[ "${BUNDLE_RUNTIME}" == "true" ]]; then
    find "${APP_BUNDLE}/Contents/Resources/runtime" -type f \( -name "*.dylib" -o -name "*.so" -o -perm -111 \) -print0 | while IFS= read -r -d '' bin; do
      if file -b "${bin}" | grep -q "Mach-O"; then
        case "${bin}" in
          *.dylib|*.so)
            codesign --force --timestamp --sign "${SIGN_IDENTITY}" "${bin}"
            ;;
          *)
            codesign --force --timestamp --options runtime --sign "${SIGN_IDENTITY}" "${bin}"
            ;;
        esac
      fi
    done
  fi
  codesign --force --timestamp --options runtime --sign "${SIGN_IDENTITY}" "${APP_BUNDLE}"
  codesign --verify --deep --strict "${APP_BUNDLE}"
fi

if [[ "${INSTALL_APPS}" == "true" ]]; then
  echo "==> Installing to /Applications/${APP_NAME}.app"
  rm -rf "/Applications/${APP_NAME}.app"
  cp -R "${APP_BUNDLE}" "/Applications/${APP_NAME}.app"
fi

if [[ "${CREATE_DMG}" == "true" ]]; then
  echo "==> Creating styled distributable DMG at ${DMG_PATH}"
  # Remove previous-version DMG artifacts in BUILD_DIR so old releases do not accumulate.
  mkdir -p "$(dirname "${DMG_PATH}")"
  DMG_REAL_DIR="$(cd "$(dirname "${DMG_PATH}")" && pwd)"
  DMG_REAL_PATH="${DMG_REAL_DIR}/$(basename "${DMG_PATH}")"
  for old_dmg in "${BUILD_DIR}"/Folio*.dmg "${BUILD_DIR}"/Folio*.dmg.sha256; do
    [[ -e "${old_dmg}" ]] || continue
    if [[ "${old_dmg}" != "${DMG_REAL_PATH}" && "${old_dmg}" != "${DMG_REAL_PATH}.sha256" ]]; then
      rm -f "${old_dmg}"
    fi
  done
  bash "${SCRIPT_DIR}/create_dmg.sh" "${APP_BUNDLE}" "${DMG_PATH}" "${VERSION}"
  if [[ "${SIGN_IDENTITY}" != "-" ]]; then
    echo "==> Signing DMG with Developer ID..."
    codesign --force --timestamp --identifier "app.folio.reader.dmg" --sign "${SIGN_IDENTITY}" "${DMG_PATH}"
    codesign --verify --strict "${DMG_PATH}"
  fi
fi

ELAPSED="$(( $(date +%s) - START_TS ))"
TOTAL_SIZE="$(du -sh "${APP_BUNDLE}" | awk '{print $1}')"
BIN_SIZE="$(du -sh "${APP_BUNDLE}/Contents/MacOS/${APP_NAME}" | awk '{print $1}')"
ICON_SIZE="$(du -sh "${APP_BUNDLE}/Contents/Resources/AppIcon.icns" | awk '{print $1}')"
WEB_SIZE="$(du -sh "${APP_BUNDLE}/Contents/Resources/web" | awk '{print $1}')"

# Local --install builds (without --dmg) already synced into /Applications; clean up
# duplicate staging bundles, stale DMGs, and debug Rust caches to avoid disk clutter.
if [[ "${INSTALL_APPS}" == "true" && "${CREATE_DMG}" != "true" ]]; then
  echo "==> Cleaning up staging artifacts in ${BUILD_DIR}..."
  rm -rf "${APP_BUNDLE}" "${BUILD_DIR}/runtime" "${BUILD_DIR}/client" "${REPO_ROOT}/backend/target/debug" "${REPO_ROOT}/dist" "${REPO_ROOT}/.next"
  rm -f "${BUILD_DIR}"/Folio*.dmg "${BUILD_DIR}"/Folio*.dmg.sha256
fi

echo ""
echo "✓ Built ${APP_NAME}.app v${VERSION} in ${ELAPSED}s (total ${TOTAL_SIZE})"
echo "  - Contents/MacOS/${APP_NAME}: ${BIN_SIZE}"
echo "  - Contents/Resources/AppIcon.icns: ${ICON_SIZE}"
echo "  - Contents/Resources/web: ${WEB_SIZE}"
