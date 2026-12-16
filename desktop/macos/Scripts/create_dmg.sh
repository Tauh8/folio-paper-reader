#!/usr/bin/env bash
# Creates a styled, Retina-ready macOS .dmg installer for Folio.app with:
#   - Custom CoreGraphics 1x + 2x Retina TIFF background (660x420 logical pt)
#   - Custom DMG Volume Icon (.VolumeIcon.icns)
#   - Pre-positioned Folio.app and /Applications symlink with Finder .DS_Store layout
#   - Compressed ULMO distributable disk image
#
# Usage:
#   create_dmg.sh <app-bundle-path> <output-dmg-path> [version]

set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <app-bundle-path> <output-dmg-path> [version]" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_BUNDLE="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
DMG_PATH="$2"
VERSION="${3:-0.10.0}"

APP_FILE="$(basename "${APP_BUNDLE}")"
APP_NAME="${APP_FILE%.app}"
VOL_NAME="${APP_NAME} ${VERSION}"

mkdir -p "$(dirname "${DMG_PATH}")"
DMG_DIR="$(cd "$(dirname "${DMG_PATH}")" && pwd)"
DMG_PATH="${DMG_DIR}/$(basename "${DMG_PATH}")"
WORK_DIR="${DMG_DIR}/.dmg-work-$$"
STAGE_DIR="${WORK_DIR}/stage"
RW_DMG="${WORK_DIR}/${APP_NAME}-rw.dmg"
BG_TIFF="${WORK_DIR}/background.tiff"
MOUNT_DIR=""
ATTACHED_DEV=""

cleanup() {
  if [[ -n "${ATTACHED_DEV}" ]]; then
    hdiutil detach "${ATTACHED_DEV}" -quiet 2>/dev/null || hdiutil detach "${ATTACHED_DEV}" -force -quiet 2>/dev/null || true
  elif [[ -n "${MOUNT_DIR}" && -d "${MOUNT_DIR}" ]]; then
    hdiutil detach "${MOUNT_DIR}" -quiet 2>/dev/null || hdiutil detach "${MOUNT_DIR}" -force -quiet 2>/dev/null || true
  fi
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

if [[ ! -d "${APP_BUNDLE}" ]]; then
  echo "FAIL: app bundle not found: ${APP_BUNDLE}" >&2
  exit 1
fi

mkdir -p "${STAGE_DIR}/.background"

echo "==> Rendering Retina DMG installer background (${VERSION})..."
swift "${SCRIPT_DIR}/make_dmg_background.swift" "${BG_TIFF}" "${VERSION}"
cp "${BG_TIFF}" "${STAGE_DIR}/.background/background.tiff"

echo "==> Staging ${APP_FILE} and /Applications link..."
cp -R "${APP_BUNDLE}" "${STAGE_DIR}/${APP_FILE}"
ln -s /Applications "${STAGE_DIR}/Applications"

if [[ -f "${APP_BUNDLE}/Contents/Resources/AppIcon.icns" ]]; then
  cp "${APP_BUNDLE}/Contents/Resources/AppIcon.icns" "${STAGE_DIR}/.VolumeIcon.icns"
fi

# Estimate stage size in MB + generous headroom for HFS+ metadata, .DS_Store, and Retina TIFF
STAGE_KB="$(du -sk "${STAGE_DIR}" | awk '{print $1}')"
DMG_SIZE_MB="$(( (STAGE_KB / 1024) + 96 ))"

echo "==> Creating temporary read-write disk image (${DMG_SIZE_MB} MB)..."
hdiutil create \
  -volname "${VOL_NAME}" \
  -srcfolder "${STAGE_DIR}" \
  -fs HFS+ \
  -fsargs "-c c=64,a=16,e=16" \
  -format UDRW \
  -size "${DMG_SIZE_MB}m" \
  "${RW_DMG}" >/dev/null

echo "==> Mounting read-write disk image for Finder layout..."
# Keep Finder from opening the staging volume and holding it busy on CI.
ATTACH_OUT="$(hdiutil attach -readwrite -noverify -nobrowse -noautoopen "${RW_DMG}")"
ATTACHED_DEV="$(echo "${ATTACH_OUT}" | awk '/\/Volumes\// {print $1; exit}')"
MOUNT_DIR="$(echo "${ATTACH_OUT}" | sed -n 's/^.*\t\(\/Volumes\/.*\)$/\1/p' | head -n 1)"

if [[ -z "${MOUNT_DIR}" || ! -d "${MOUNT_DIR}" ]]; then
  echo "FAIL: could not determine mount path from hdiutil attach output:" >&2
  echo "${ATTACH_OUT}" >&2
  exit 1
fi

# Mark custom volume icon & hide hidden helper folders/files cleanly
if command -v SetFile >/dev/null 2>&1; then
  if [[ -f "${MOUNT_DIR}/.VolumeIcon.icns" ]]; then
    SetFile -a C "${MOUNT_DIR}"
    SetFile -a V "${MOUNT_DIR}/.VolumeIcon.icns"
  fi
  SetFile -a V "${MOUNT_DIR}/.background"
fi

# Write deterministic, CI-safe Finder .DS_Store matching make_dmg_background.swift
# Canvas: 660x420 logical pt (+28pt macOS Finder titlebar = 448pt window height)
# Folio.app center: (186, 210), Applications center: (474, 210)
echo "==> Writing Finder installer layout (.DS_Store)..."
python3 "${SCRIPT_DIR}/write_dmg_dsstore.py" "${MOUNT_DIR}" "${VOL_NAME}" "${APP_FILE}"
if command -v SetFile >/dev/null 2>&1; then
  SetFile -a V "${MOUNT_DIR}/.DS_Store"
fi

sync
sleep 0.5

# Clean permissions and detach cleanly
chmod -Rf go-w "${MOUNT_DIR}" 2>/dev/null || true
rm -rf "${MOUNT_DIR}/.Trashes" "${MOUNT_DIR}/.fseventsd" 2>/dev/null || true
sync

DETACHED=false
for delay in 1 1 2 3 5 8; do
  if hdiutil detach "${ATTACHED_DEV}" -quiet 2>/dev/null; then
    DETACHED=true
    break
  fi
  echo "==> Staging volume busy, retrying detach in ${delay}s..."
  sleep "${delay}"
done
if [[ "${DETACHED}" != "true" ]]; then
  hdiutil detach "${ATTACHED_DEV}" -force
fi
ATTACHED_DEV=""
MOUNT_DIR=""

echo "==> Compressing final distributable DMG (ULMO LZMA, macOS 10.15+)..."
rm -f "${DMG_PATH}"
hdiutil convert "${RW_DMG}" \
  -format ULMO \
  -o "${DMG_PATH}" >/dev/null

# Verify the resulting disk image integrity
hdiutil verify "${DMG_PATH}" >/dev/null

DMG_SIZE="$(du -sh "${DMG_PATH}" | awk '{print $1}')"
echo "✓ Created styled DMG: ${DMG_PATH} (${DMG_SIZE})"
