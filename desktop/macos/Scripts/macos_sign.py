#!/usr/bin/env python3
"""Sign, notarize, staple, and validate Folio.app and its DMG inside out.

Aligned with the macos-release GitHub Environment secret conventions:
  - Signing (CI):  MACOS_CERTIFICATE_P12, MACOS_CERTIFICATE_PASSWORD, APPLE_TEAM_ID
  - Signing (Mac): --local uses the existing Developer ID identity in login keychain
  - Notarizing:    APPLE_ID, APPLE_APP_PASSWORD, APPLE_TEAM_ID

Never pass PKCS#12 and notarization secrets in the same CI step.
"""

import argparse
import base64
import json
import os
import re
import secrets
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DEFAULT_APP = ROOT / "desktop/build/Folio.app"
DMG_IDENTIFIER = "app.folio.reader.dmg"


def run(*args, capture=False, check=True):
    # Never propagate signing secrets or print full command lines on failure.
    result = subprocess.run(
        [str(a) for a in args],
        check=False,
        text=True,
        stdout=subprocess.PIPE if capture else None,
    )
    if check and result.returncode:
        head = Path(str(args[0])).name
        sub = str(args[1]) if len(args) > 1 else ""
        raise SystemExit(f"{head} {sub} failed ({result.returncode})".strip())
    return result


def required(name: str) -> str:
    value = os.environ.pop(name, "").strip()
    if not value:
        raise SystemExit(f"Missing {name} in environment")
    return value


def validate_team_id(team: str | None) -> str | None:
    if team is None:
        return None
    team = team.strip()
    if not re.fullmatch(r"[A-Z0-9]{10}", team):
        raise SystemExit(
            "Invalid Apple Team ID (expected 10 uppercase alphanumeric chars)"
        )
    return team


def identity_from(output: str, team: str | None = None) -> tuple[str, str]:
    pattern = re.compile(
        r'^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"(Developer ID Application: [^"]+)"',
        re.M,
    )
    matches = pattern.findall(output)
    if team:
        matches = [(sha, name) for sha, name in matches if f"({team})" in name]
    if len(matches) != 1:
        hint = f" for Team ID {team}" if team else ""
        raise SystemExit(
            f"Expected exactly one valid Developer ID Application identity{hint}; found {len(matches)}"
        )
    sha, name = matches[0]
    m = re.search(r"\(([A-Z0-9]{10})\)\s*$", name)
    resolved_team = team or (m.group(1) if m else "")
    return sha, resolved_team


@contextmanager
def ephemeral_keychain(bundle: bytes, password: str, team: str | None):
    with tempfile.TemporaryDirectory(prefix="folio-sign-") as temp:
        keychain = Path(temp) / "release.keychain-db"
        pkcs = Path(temp) / "certificate.p12"
        pkcs.write_bytes(bundle)
        unlock = secrets.token_hex(32)
        original = run("security", "list-keychains", "-d", "user", capture=True).stdout
        previous = [s.strip().strip('"') for s in original.splitlines() if s.strip()]
        run("security", "create-keychain", "-p", unlock, keychain)
        try:
            run("security", "set-keychain-settings", "-lut", "1200", keychain)
            run("security", "unlock-keychain", "-p", unlock, keychain)
            run(
                "security",
                "import",
                pkcs,
                "-k",
                keychain,
                "-P",
                password,
                "-T",
                "/usr/bin/codesign",
            )
            pkcs.unlink(missing_ok=True)
            run(
                "security",
                "set-key-partition-list",
                "-S",
                "apple-tool:,apple:,codesign:",
                "-s",
                "-k",
                unlock,
                keychain,
                capture=True,
            )
            run("security", "list-keychains", "-d", "user", "-s", keychain, *previous)
            valid = run(
                "security",
                "find-identity",
                "-v",
                "-p",
                "codesigning",
                keychain,
                capture=True,
            )
            sha, resolved_team = identity_from(valid.stdout, team)
            yield sha, keychain, resolved_team
        finally:
            pkcs.unlink(missing_ok=True)
            try:
                run("security", "list-keychains", "-d", "user", "-s", *previous)
            finally:
                run("security", "delete-keychain", keychain, check=False)


@contextmanager
def local_identity(team: str | None):
    valid = run("security", "find-identity", "-v", "-p", "codesigning", capture=True)
    sha, resolved_team = identity_from(valid.stdout, team)
    yield sha, None, resolved_team


def is_macho(path: Path) -> bool:
    if not path.is_file() or path.is_symlink():
        return False
    out = run("file", "-b", path, capture=True).stdout
    return "Mach-O" in out


def app_components(app: Path) -> list[tuple[Path, list[str]]]:
    """Return all signing targets in strict inside-out order."""
    sparkle = app / "Contents/Frameworks/Sparkle.framework"
    version = sparkle / "Versions/B"
    items: list[tuple[Path, list[str]]] = [
        (version / "XPCServices/Installer.xpc", ["--options", "runtime"]),
        (
            version / "XPCServices/Downloader.xpc",
            ["--options", "runtime", "--preserve-metadata=entitlements"],
        ),
        (version / "Autoupdate", ["--options", "runtime"]),
        (version / "Updater.app", ["--options", "runtime"]),
        (sparkle, ["--options", "runtime"]),
    ]

    runtime_dir = app / "Contents/Resources/runtime"
    if runtime_dir.is_dir():
        libs: list[Path] = []
        bins: list[Path] = []
        for entry in sorted(runtime_dir.rglob("*")):
            if not is_macho(entry):
                continue
            if entry.suffix in (".dylib", ".so"):
                libs.append(entry)
            else:
                bins.append(entry)
        for lib in libs:
            items.append((lib, []))
        for exe in bins:
            items.append((exe, ["--options", "runtime"]))

    items.append((app, ["--options", "runtime"]))
    return items


def developer_id_requirement(team: str | None) -> str:
    # Apple-issued Developer ID Application leaf and Developer ID intermediate.
    req = (
        "anchor apple generic"
        " and certificate 1[field.1.2.840.113635.100.6.2.6] exists"
        " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    )
    if team:
        req += f' and certificate leaf[subject.OU] = "{team}"'
    return "=" + req


def assert_hardened_runtime(path: Path) -> None:
    res = subprocess.run(
        ["codesign", "-dv", str(path)],
        check=False,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    if res.returncode != 0:
        raise SystemExit(f"codesign -dv failed for {path.name}")
    if not re.search(r"flags=0x[0-9a-f]+\([^)]*\bruntime\b[^)]*\)", res.stdout):
        raise SystemExit(f"Hardened Runtime flag missing on {path}")
    if "Signature=adhoc" in res.stdout:
        raise SystemExit(f"Unexpected ad-hoc signature on {path}")


def verify_signature(path: Path, team: str | None = None) -> None:
    team = validate_team_id(team)
    req = developer_id_requirement(team)
    run("codesign", "--verify", "--strict", "-R", req, path)
    if path.suffix == ".app":
        run("codesign", "--verify", "--deep", "--strict", path)
        assert_hardened_runtime(path)
        runtime_bin = path / "Contents/Resources/runtime/bin/folio"
        if runtime_bin.exists():
            assert_hardened_runtime(runtime_bin)
        sparkle = path / "Contents/Frameworks/Sparkle.framework"
        if sparkle.exists():
            run("codesign", "--verify", "--strict", "-R", req, sparkle)


def sign_target(path: Path, sha: str, keychain: Path | None, team: str | None) -> None:
    base = ["codesign", "--force", "--timestamp", "--sign", sha]
    if keychain is not None:
        base.extend(["--keychain", str(keychain)])

    if path.suffix == ".app":
        for component, options in app_components(path):
            if not component.exists() or component.is_symlink():
                raise SystemExit(f"Missing or symlinked signing target: {component}")
            run(*base, *options, component)
            run("codesign", "--verify", "--strict", component)
        verify_signature(path, team)
        print(f"Signed and verified {path.name} (Team {team or 'auto'})", flush=True)
    else:
        run(*base, "--identifier", DMG_IDENTIFIER, path)
        verify_signature(path, team)
        print(f"Signed and verified {path.name} (Team {team or 'auto'})", flush=True)


def accepted(payload: dict) -> bool:
    return payload.get("status") == "Accepted" and bool(payload.get("id"))


def notarize_target(path: Path, team: str) -> None:
    apple_id = required("APPLE_ID")
    password = required("APPLE_APP_PASSWORD")
    verify_signature(path, team)
    auth = ("--apple-id", apple_id, "--team-id", team, "--password", password)
    with tempfile.TemporaryDirectory(prefix="folio-notary-") as temp:
        upload = path
        if path.suffix == ".app":
            upload = Path(temp) / f"{path.stem}.zip"
            run("ditto", "-c", "-k", "--keepParent", path, upload)
        result = run(
            "xcrun",
            "notarytool",
            "submit",
            upload,
            *auth,
            "--output-format",
            "json",
            "--no-progress",
            capture=True,
        )
        job = json.loads(result.stdout)["id"]
        print(f"Apple notarization {path.name} · {job}", flush=True)
        wait_res = run(
            "xcrun",
            "notarytool",
            "wait",
            job,
            *auth,
            "--timeout",
            "45m",
            "--output-format",
            "json",
            capture=True,
            check=False,
        )
        info_out = run(
            "xcrun",
            "notarytool",
            "info",
            job,
            *auth,
            "--output-format",
            "json",
            capture=True,
        ).stdout
        data = json.loads(info_out)
        if wait_res.returncode or not accepted(data) or data.get("id") != job:
            run("xcrun", "notarytool", "log", job, *auth, check=False)
            raise SystemExit("Apple did not accept this submission; stopped")
    run("xcrun", "stapler", "staple", path)
    validate_notarized(path, team)


def validate_notarized(path: Path, team: str | None = None) -> None:
    verify_signature(path, team)
    run("xcrun", "stapler", "validate", path)
    if path.suffix == ".app":
        run("spctl", "--assess", "--type", "execute", "--verbose=2", path)
    else:
        run(
            "spctl",
            "--assess",
            "--type",
            "open",
            "--context",
            "context:primary-signature",
            "--verbose=2",
            path,
        )
    print(f"Validated notarized {path.name}", flush=True)


def main() -> None:
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["sign", "notarize", "validate", "verify"])
    parser.add_argument("kind", choices=["app", "dmg"])
    parser.add_argument(
        "--path", type=Path, default=None, help="Target .app or .dmg path"
    )
    parser.add_argument(
        "--team-id", default=None, help="Expected 10-char Apple Team ID"
    )
    parser.add_argument(
        "--local",
        action="store_true",
        help="Use the Developer ID identity already installed in the local login keychain",
    )
    args = parser.parse_args()

    target = args.path
    if target is None:
        if args.kind == "app":
            target = DEFAULT_APP
        else:
            raise SystemExit("--path is required when kind is dmg")
    target = target.resolve()
    if not target.exists():
        raise SystemExit(f"Target not found: {target}")

    if args.action == "verify":
        team = validate_team_id(args.team_id or os.environ.get("APPLE_TEAM_ID") or None)
        verify_signature(target, team)
        print(f"Verified Developer ID signature on {target.name}")
        return

    if args.action == "validate":
        team = validate_team_id(args.team_id or os.environ.get("APPLE_TEAM_ID") or None)
        validate_notarized(target, team)
        return

    if args.action == "notarize":
        team = validate_team_id(args.team_id or required("APPLE_TEAM_ID"))
        assert team is not None
        notarize_target(target, team)
        return

    # action == "sign"
    if args.local:
        team = validate_team_id(args.team_id or os.environ.get("APPLE_TEAM_ID") or None)
        with local_identity(team) as (sha, keychain, resolved_team):
            sign_target(target, sha, keychain, resolved_team)
        return

    team = validate_team_id(args.team_id or required("APPLE_TEAM_ID"))
    bundle = base64.b64decode(required("MACOS_CERTIFICATE_P12"), validate=True)
    password = required("MACOS_CERTIFICATE_PASSWORD")
    with ephemeral_keychain(bundle, password, team) as (sha, keychain, resolved_team):
        sign_target(target, sha, keychain, resolved_team)


if __name__ == "__main__":
    main()
