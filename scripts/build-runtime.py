"""Stage a portable Rust desktop service without installing a Python runtime."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
BUILD = ROOT / "desktop/build"
LIBRARY = {"darwin": "libpdfium.dylib", "win32": "pdfium.dll"}.get(
    sys.platform, "libpdfium.so"
)
EXE = "folio.exe" if os.name == "nt" else "folio"


def pdfium(out, work):
    # Use the existing wheel lock strictly as a source of the native library
    # and redistributable notices. No Python modules enter the bundle.
    lock = (ROOT / "tests/requirements.txt").read_text(encoding="utf-8")
    block = re.search(r"^pypdfium2==.*(?:\n    --hash=.*)+", lock, re.M)[0]
    version = block.split()[0].split("==")[1]
    explicit = os.getenv("FOLIO_PDFIUM")
    if explicit:
        lib = Path(explicit).resolve()
        site = lib.parent.parent
    else:
        req = work / "pdfium.txt"
        req.write_text(block + "\n", encoding="utf-8")
        site = work / "wheel"
        subprocess.run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "--target",
                str(site),
                "--no-deps",
                "--only-binary=:all:",
                "--require-hashes",
                "-r",
                str(req),
            ],
            check=True,
        )
        lib = site / "pypdfium2_raw" / LIBRARY
    notices = site / f"pypdfium2-{version}.dist-info/licenses"
    if not notices.is_dir():
        raise SystemExit(f"Missing PDFium license files under {notices}")
    (out / "lib").mkdir()
    shutil.copy2(lib, out / "lib" / LIBRARY)
    shutil.copytree(notices, out / "licenses/pdfium")


def rust_notices(out):
    host = next(
        line[6:]
        for line in subprocess.check_output(["rustc", "-vV"], text=True).splitlines()
        if line.startswith("host: ")
    )
    metadata = json.loads(
        subprocess.check_output(
            [
                "cargo",
                "metadata",
                "--format-version=1",
                "--locked",
                "--offline",
                "--filter-platform",
                host,
            ],
            cwd=BACKEND,
        )
    )
    seen = set()
    with (out / "licenses/rust.txt").open("w", encoding="utf-8") as notes:
        for package in metadata["packages"]:
            if not package["source"]:
                continue
            print(package["name"], package["version"], package["license"], file=notes)
            root = Path(package["manifest_path"]).parent
            for f in sorted(root.iterdir()):
                if not f.is_file() or not f.name.upper().startswith(
                    ("LICENSE", "COPYING", "NOTICE")
                ):
                    continue
                data = f.read_text(encoding="utf-8", errors="replace")
                if data not in seen:
                    print(data, file=notes)
                    seen.add(data)
    shutil.copy2(ROOT / "vendor/fonts/OFL-NotoSansSC.txt", out / "licenses")
    shutil.copy2(ROOT / "THIRD_PARTY_NOTICES.md", out / "licenses")
    shutil.copy2(ROOT / "LICENSE", out / "licenses")
    return Path(metadata["target_directory"]) / "release" / EXE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client", type=Path, default=BUILD / "client")
    args = parser.parse_args()
    client = args.client.resolve()
    if not (client / "index.html").is_file() or (client / "local-library").exists():
        raise SystemExit("Run npm run desktop:client with no private library assets.")
    subprocess.run(["cargo", "build", "--release", "--locked"], cwd=BACKEND, check=True)
    BUILD.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BUILD) as folder:
        work = Path(folder)
        out = work / "runtime"
        (out / "bin").mkdir(parents=True)
        pdfium(out, work)
        shutil.copy2(rust_notices(out), out / "bin" / EXE)
        shutil.copytree(client, out / "client")
        target = BUILD / "runtime"
        if target.exists():
            target.rename(work / "previous")
        out.rename(target)
    print(f"Folio desktop service built in {target}")


if __name__ == "__main__":
    main()
