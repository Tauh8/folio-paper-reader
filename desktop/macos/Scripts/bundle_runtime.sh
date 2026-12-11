#!/usr/bin/env bash
# Builds a self-contained, relocatable, aggressively size-trimmed Folio runtime
# inside Folio.app/Contents/Resources/runtime for a target macOS architecture.
#
# Key size optimizations:
#   - Zero wrangler / miniflare / workerd / node_modules (-152 MB vs wrangler dev)
#   - Single Node.js 22 binary (`bin/node`) + standalone-server.mjs
#   - Portable python-build-standalone (`install_only_stripped`) with unused stdlib,
#     headers, static libs, pip, and __pycache__ stripped
#   - Only runtime-needed app files (dist/, service/, scripts/, config/, skills/, NotoSansSC)
#
# Usage:
#   bundle_runtime.sh <target-runtime-dir> [arch: arm64|x86_64] [dist-dir]

set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <target-runtime-dir> [arm64|x86_64] [dist-dir]" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
CACHE_DIR="${REPO_ROOT}/desktop/build/.cache"

RUNTIME_DIR="$1"
TARGET_ARCH="${2:-$(uname -m)}"
DIST_DIR="${3:-${REPO_ROOT}/dist}"

NODE_VERSION="${FOLIO_NODE_VERSION:-v22.24.0}"
PYTHON_BUILD_TAG="${FOLIO_PYTHON_TAG:-20261208}"
PYTHON_VERSION="${FOLIO_PYTHON_VERSION:-3.12.16}"

case "${TARGET_ARCH}" in
  arm64|aarch64)
    TARGET_ARCH="arm64"
    NODE_ARCH="arm64"
    PY_TRIPLE="aarch64-apple-darwin"
    ;;
  x86_64|amd64)
    TARGET_ARCH="x86_64"
    NODE_ARCH="x64"
    PY_TRIPLE="x86_64-apple-darwin"
    ;;
  *)
    echo "FAIL: unsupported macOS architecture: ${TARGET_ARCH}" >&2
    exit 1
    ;;
esac

HOST_ARCH="$(uname -m)"
if [[ "${HOST_ARCH}" != "${TARGET_ARCH}" ]]; then
  echo "FAIL: cross-arch pip runtime bundling (${HOST_ARCH} -> ${TARGET_ARCH}) must run on a native ${TARGET_ARCH} host." >&2
  exit 1
fi

if [[ ! -f "${DIST_DIR}/server/index.js" ]]; then
  echo "FAIL: built frontend not found at ${DIST_DIR}/server/index.js (run 'npm run build' first or pass dist-dir)" >&2
  exit 1
fi

mkdir -p "${CACHE_DIR}"

download_cached() {
  local url="$1"
  local dest="$2"
  if [[ -f "${dest}" ]]; then
    echo "    Reusing cached $(basename "${dest}")"
    return 0
  fi
  echo "    Downloading $(basename "${dest}")..."
  local tmp="${dest}.part.$$"
  curl -fL --retry 3 --retry-delay 2 -o "${tmp}" "${url}"
  mv "${tmp}" "${dest}"
}

echo "==> Packaging standalone runtime (${TARGET_ARCH}) into ${RUNTIME_DIR}"
rm -rf "${RUNTIME_DIR}"
mkdir -p \
  "${RUNTIME_DIR}/bin" \
  "${RUNTIME_DIR}/config" \
  "${RUNTIME_DIR}/scripts" \
  "${RUNTIME_DIR}/service" \
  "${RUNTIME_DIR}/skills/folio-paper-manager" \
  "${RUNTIME_DIR}/vendor/fonts"

# 1. Portable Node.js 22 single binary (skip npm/npx/corepack/headers/docs)
NODE_TAR="node-${NODE_VERSION}-darwin-${NODE_ARCH}.tar.xz"
NODE_URL="https://nodejs.org/dist/${NODE_VERSION}/${NODE_TAR}"
download_cached "${NODE_URL}" "${CACHE_DIR}/${NODE_TAR}"
echo "    Extracting portable Node.js ${NODE_VERSION} (${NODE_ARCH})..."
tar -xJf "${CACHE_DIR}/${NODE_TAR}" \
  --strip-components=2 \
  -C "${RUNTIME_DIR}/bin" \
  "node-${NODE_VERSION}-darwin-${NODE_ARCH}/bin/node"
chmod +x "${RUNTIME_DIR}/bin/node"

# 2. Portable Python 3.12 (install_only_stripped) + hashed service dependencies
PY_TAR="cpython-${PYTHON_VERSION}+${PYTHON_BUILD_TAG}-${PY_TRIPLE}-install_only_stripped.tar.gz"
PY_TAR_ENCODED="cpython-${PYTHON_VERSION}%2B${PYTHON_BUILD_TAG}-${PY_TRIPLE}-install_only_stripped.tar.gz"
PY_URL="https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_BUILD_TAG}/${PY_TAR_ENCODED}"
download_cached "${PY_URL}" "${CACHE_DIR}/${PY_TAR}"
echo "    Extracting portable Python ${PYTHON_VERSION} (${PY_TRIPLE})..."
tar -xzf "${CACHE_DIR}/${PY_TAR}" -C "${RUNTIME_DIR}"

BUNDLED_PY="${RUNTIME_DIR}/python/bin/python3"
if [[ ! -x "${BUNDLED_PY}" ]]; then
  echo "FAIL: bundled python3 not found at ${BUNDLED_PY}" >&2
  exit 1
fi

echo "    Installing locked Python dependencies (service/requirements.txt)..."
PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1 "${BUNDLED_PY}" -m pip install \
  --disable-pip-version-check \
  --no-cache-dir \
  --no-compile \
  --require-hashes \
  -r "${REPO_ROOT}/service/requirements.txt" \
  >/dev/null

# 3. Copy runtime-only app artifacts
echo "    Copying built web bundle and service files..."
cp -R "${DIST_DIR}" "${RUNTIME_DIR}/dist"
rm -rf "${RUNTIME_DIR}/dist/.openai" 2>/dev/null || true
find "${RUNTIME_DIR}/dist" -name "*.map" -delete 2>/dev/null || true

# Copy service Python files (excluding tests and caches)
for f in "${REPO_ROOT}"/service/*.py; do
  base="$(basename "$f")"
  if [[ "${base}" == test_* ]]; then
    continue
  fi
  cp "$f" "${RUNTIME_DIR}/service/${base}"
done

cp "${REPO_ROOT}/scripts/folio.py" "${RUNTIME_DIR}/scripts/"
cp "${REPO_ROOT}/scripts/standalone-server.mjs" "${RUNTIME_DIR}/scripts/"
cp "${REPO_ROOT}/scripts/cf-workers-loader.mjs" "${RUNTIME_DIR}/scripts/"
cp "${REPO_ROOT}/config/reader.env.example" "${RUNTIME_DIR}/config/"
cp "${REPO_ROOT}/skills/folio-paper-manager/SKILL.md" "${RUNTIME_DIR}/skills/folio-paper-manager/"
cp "${REPO_ROOT}/vendor/fonts/NotoSansSC-Regular.ttf" "${RUNTIME_DIR}/vendor/fonts/"

# 4. Aggressive safe pruning of bundled Python to minimize app & DMG footprint
echo "    Pruning build-only files, caches, and unused stdlib modules..."
PY_ROOT="${RUNTIME_DIR}/python"
PY_STDLIB="${PY_ROOT}/lib/python3.12"
PY_SITE="${PY_STDLIB}/site-packages"

rm -rf \
  "${PY_ROOT}/include" \
  "${PY_ROOT}/share" \
  "${PY_ROOT}/lib/pkgconfig" \
  "${PY_ROOT}/lib"/libpython*.a \
  "${PY_ROOT}/bin"/idle* \
  "${PY_ROOT}/bin"/pydoc* \
  "${PY_ROOT}/bin"/2to3* \
  "${PY_ROOT}/bin"/pip* \
  "${PY_ROOT}/bin"/*-config \
  "${PY_ROOT}/bin"/wish* \
  "${PY_ROOT}/bin"/tclsh* \
  "${PY_ROOT}/lib"/tcl* \
  "${PY_ROOT}/lib"/tk* \
  "${PY_ROOT}/lib"/itcl* \
  "${PY_ROOT}/lib"/thread* \
  "${PY_ROOT}/lib"/tdbc* \
  "${PY_ROOT}/lib"/libtcl* \
  "${PY_ROOT}/lib"/libtk* \
  "${PY_STDLIB}/test" \
  "${PY_STDLIB}/idlelib" \
  "${PY_STDLIB}/tkinter" \
  "${PY_STDLIB}/turtledemo" \
  "${PY_STDLIB}/turtle.py" \
  "${PY_STDLIB}/ensurepip" \
  "${PY_STDLIB}/pydoc_data" \
  "${PY_STDLIB}/lib2to3" \
  "${PY_STDLIB}/venv" \
  "${PY_STDLIB}/curses" \
  "${PY_STDLIB}/dbm" \
  "${PY_STDLIB}/config-3.12-darwin" \
  "${PY_SITE}"/pip \
  "${PY_SITE}"/pip-*.dist-info \
  "${PY_SITE}"/setuptools \
  "${PY_SITE}"/setuptools-*.dist-info \
  "${PY_SITE}"/wheel \
  "${PY_SITE}"/wheel-*.dist-info \
  "${PY_SITE}"/pypdfium2_cli \
  "${PY_SITE}"/reportlab/demos \
  "${PY_SITE}"/reportlab/docs \
  "${PY_SITE}"/PIL/Tests

# Strip __pycache__, bytecode, and type stubs first
find "${RUNTIME_DIR}" -type d -name "__pycache__" -prune -exec rm -rf {} +
find "${RUNTIME_DIR}" -type f \( -name "*.pyc" -o -name "*.pyo" -o -name "*.pyi" \) -delete

# Pack pure-Python stdlib into lib/python312.zip (compiled .pyc) to eliminate ~1,400 loose files.
# This speeds up both Python startup and macOS CodeResources verification on first launch.
echo "    Packing Python 3.12 stdlib into python312.zip and pre-compiling core bytecode..."
PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1 "${BUNDLED_PY}" - "${PY_ROOT}" "${RUNTIME_DIR}" <<'PY'
import compileall
import os
import py_compile
import shutil
import sys
import zipfile
from pathlib import Path

py_root = Path(sys.argv[1])
runtime_dir = Path(sys.argv[2])
stdlib = py_root / "lib/python3.12"
zip_path = py_root / "lib/python312.zip"

keep_dirs = {"lib-dynload", "site-packages"}
keep_files = {"os.py"}  # Keep os.py on disk so Python's site/prefix detection stays happy

with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for entry in sorted(stdlib.iterdir()):
        if entry.name in keep_dirs or entry.name in keep_files:
            continue
        if entry.is_file() and entry.suffix == ".py":
            pyc = entry.with_suffix(".pyc")
            try:
                py_compile.compile(str(entry), cfile=str(pyc), dfile=entry.name, optimize=0, doraise=True)
                zf.write(pyc, arcname=entry.stem + ".pyc")
                pyc.unlink(missing_ok=True)
                entry.unlink()
            except Exception:
                pyc.unlink(missing_ok=True)
        elif entry.is_dir():
            packed_any = False
            for py_file in sorted(entry.rglob("*.py")):
                rel = py_file.relative_to(stdlib)
                pyc = py_file.with_suffix(".pyc")
                try:
                    py_compile.compile(str(py_file), cfile=str(pyc), dfile=str(rel), optimize=0, doraise=True)
                    zf.write(pyc, arcname=str(rel.with_suffix(".pyc")))
                    pyc.unlink(missing_ok=True)
                    packed_any = True
                except Exception:
                    pyc.unlink(missing_ok=True)
            if packed_any:
                shutil.rmtree(entry)

# Pre-compile hot startup packages & service/*.py to .pyc so cold launch skips re-parsing
hot_dirs = [
    runtime_dir / "service",
    stdlib / "site-packages/fastapi",
    stdlib / "site-packages/starlette",
    stdlib / "site-packages/uvicorn",
    stdlib / "site-packages/pydantic",
    stdlib / "site-packages/anyio",
    stdlib / "site-packages/h11",
    stdlib / "site-packages/click",
    stdlib / "site-packages/filelock",
]
for d in hot_dirs:
    if d.is_dir():
        compileall.compile_dir(str(d), quiet=1, optimize=0)
PY

# Quick sanity check that bundled Python + Node execute cleanly with zero external deps
SANITY_TMP="$(mktemp -d)"
trap 'rm -rf "${SANITY_TMP}"' EXIT
READER_LIBRARY="${SANITY_TMP}/lib" READER_STATE="${SANITY_TMP}/state" READER_SERVICE_TOKEN="sanity-check-token" \
  PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1 "${BUNDLED_PY}" -c \
  "import sys; sys.path.insert(0, '${RUNTIME_DIR}/service'); import fastapi, uvicorn, pypdf, pypdfium2, reportlab, PIL, httpx, deepseek_harness, app; print('    Verified bundled Python service imports OK')"
rm -rf "${SANITY_TMP}"
"${RUNTIME_DIR}/bin/node" -v | sed 's/^/    Verified bundled Node /'

RUNTIME_SIZE="$(du -sh "${RUNTIME_DIR}" | awk '{print $1}')"
echo "✓ Bundled standalone runtime (${TARGET_ARCH}): ${RUNTIME_SIZE} uncompressed"
