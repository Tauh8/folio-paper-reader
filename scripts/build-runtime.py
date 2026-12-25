"""Stage a portable Rust desktop service without installing a Python runtime."""

import argparse
import json
import os
import platform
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
MACOS_TARGETS = {
    "arm64": ("aarch64-apple-darwin", "macosx_13_0_arm64"),
    "x86_64": ("x86_64-apple-darwin", "macosx_13_0_x86_64"),
}


def resolve_target(arch):
    if not arch or sys.platform != "darwin":
        return None, None
    if arch not in MACOS_TARGETS:
        raise SystemExit(f"Unsupported macOS target architecture: {arch}")
    if arch == platform.machine():
        return None, None
    return MACOS_TARGETS[arch]


def pdfium(out, work, pip_platform=None):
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
        cmd = [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--target",
            str(site),
            "--no-deps",
            "--only-binary=:all:",
        ]
        if pip_platform:
            cmd.extend(
                [
                    "--platform",
                    pip_platform,
                    "--python-version",
                    "3.12",
                    "--implementation",
                    "py",
                    "--abi",
                    "none",
                ]
            )
        cmd.extend(["--require-hashes", "-r", str(req)])
        subprocess.run(cmd, check=True)
        lib = site / "pypdfium2_raw" / LIBRARY
    notices = site / f"pypdfium2-{version}.dist-info/licenses"
    if not notices.is_dir():
        raise SystemExit(f"Missing PDFium license files under {notices}")
    (out / "lib").mkdir()
    shutil.copy2(lib, out / "lib" / LIBRARY)
    shutil.copytree(notices, out / "licenses/pdfium")


def rust_notices(out, target_triple=None):
    platform_triple = target_triple or next(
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
                platform_triple,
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
    target_dir = Path(metadata["target_directory"])
    if target_triple:
        return target_dir / target_triple / "release" / EXE
    return target_dir / "release" / EXE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client", type=Path, default=BUILD / "client")
    parser.add_argument("--arch", default=None)
    args = parser.parse_args()
    client = args.client.resolve()
    if not (client / "index.html").is_file() or (client / "local-library").exists():
        raise SystemExit("Run npm run desktop:client with no private library assets.")
    target_triple, pip_platform = resolve_target(args.arch)
    cargo_cmd = ["cargo", "build", "--release", "--locked"]
    cargo_env = os.environ.copy()
    if sys.platform == "darwin":
        cargo_env.setdefault("MACOSX_DEPLOYMENT_TARGET", "13.0")
    if target_triple:
        cargo_cmd.extend(["--target", target_triple])
    subprocess.run(cargo_cmd, cwd=BACKEND, env=cargo_env, check=True)
    BUILD.mkdir(parents=True, exist_ok=True)
    for stale in BUILD.glob("tmp*"):
        if stale.is_dir():
            shutil.rmtree(stale, ignore_errors=True)
    with tempfile.TemporaryDirectory(dir=BUILD) as folder:
        work = Path(folder)
        out = work / "runtime"
        (out / "bin").mkdir(parents=True)
        pdfium(out, work, pip_platform=pip_platform)
        shutil.copy2(rust_notices(out, target_triple=target_triple), out / "bin" / EXE)
        shutil.copytree(client, out / "client")
        target = BUILD / "runtime"
        if target.exists():
            target.rename(work / "previous")
        out.rename(target)
    print(f"Folio desktop service built in {target}")


if __name__ == "__main__":
    main()
