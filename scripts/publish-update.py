"""Sign official macOS and Windows downloads locally, then publish one atomic update feed commit."""

import argparse
import hashlib
import json
import os
import plistlib
import re
import subprocess
import tempfile
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import format_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "Tauh8/folio-paper-reader"
BRANCH = "folio-updates"
NS = "http://www.andymatuschak.org/xml-namespaces/sparkle"
ET.register_namespace("sparkle", NS)


def run(*args, cwd=ROOT):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def require(ok, why):
    if not ok:
        raise SystemExit(why)


def fetch(url, dest):
    run(
        "curl",
        "-fsSL",
        "--retry",
        "3",
        "--max-time",
        "180",
        "--proto",
        "=https",
        url,
        "-o",
        dest,
    )


def download(directory, release, name):
    arch = name.rsplit("-macos-", 1)[1][:-4]
    for filename in (name, name + ".sha256"):
        url = f"https://github.com/{REPO}/releases/download/{release['tag_name']}/{filename}"
        asset = next(a for a in release["assets"] if a["name"] == filename)
        require(asset["browser_download_url"] == url, "Unexpected asset URL")
        dest = directory / filename
        fetch(url, dest)
        digest = hashlib.sha256(dest.read_bytes()).hexdigest()
        require(asset["digest"] == "sha256:" + digest, "Asset digest mismatch")
    dmg = directory / name
    require(
        hashlib.sha256(dmg.read_bytes()).hexdigest() == dest.read_text().split()[0],
        "Checksum mismatch",
    )
    run("hdiutil", "verify", dmg)
    with tempfile.TemporaryDirectory() as mount:
        run(
            "hdiutil",
            "attach",
            "-readonly",
            "-nobrowse",
            "-noautoopen",
            "-mountpoint",
            mount,
            dmg,
        )
        try:
            app = Path(mount) / "Folio.app"
            run("bash", "desktop/macos/Tests/verify-bundle.sh", app)
            meta = plistlib.loads((app / "Contents/Info.plist").read_bytes())
            run("lipo", app / "Contents/MacOS/Folio", "-verify_arch", arch)
            require(
                "v" + meta["CFBundleShortVersionString"] == release["tag_name"],
                "Version mismatch",
            )
            require(
                meta["SUFeedURL"]
                == f"https://raw.githubusercontent.com/{REPO}/{BRANCH}/folio-{arch}.xml",
                "Unexpected feed",
            )
            require(
                meta["CFBundleVersion"] == run("git", "rev-list", "--count", "HEAD"),
                "Wrong build number",
            )
            return dmg, meta
        finally:
            run("hdiutil", "detach", mount)


def verify_ed25519(pub_key_b64, signature_b64, file_path):
    run(
        "swift",
        "-e",
        """import Foundation
import CryptoKit
let a=CommandLine.arguments
let key = try Curve25519.Signing.PublicKey(rawRepresentation: Data(base64Encoded:a[1])!)
let data = try Data(contentsOf: URL(fileURLWithPath:a[3]))
guard key.isValidSignature(Data(base64Encoded:a[2])!,for:data) else {exit(1)}""",
        pub_key_b64,
        signature_b64,
        file_path,
    )


def download_windows(directory, release, name):
    dest = None
    for filename in (name, name + ".sha256"):
        url = f"https://github.com/{REPO}/releases/download/{release['tag_name']}/{filename}"
        asset = next(a for a in release["assets"] if a["name"] == filename)
        require(asset["browser_download_url"] == url, "Unexpected Windows asset URL")
        dest = directory / filename
        fetch(url, dest)
        digest = hashlib.sha256(dest.read_bytes()).hexdigest()
        if asset.get("digest"):
            require(
                asset["digest"] == "sha256:" + digest,
                "Windows asset digest mismatch",
            )
    exe = directory / name
    exe_digest = hashlib.sha256(exe.read_bytes()).hexdigest()
    require(
        exe_digest == dest.read_text().split()[0].lower(),
        "Windows installer checksum mismatch",
    )
    return exe, exe_digest, exe.stat().st_size


def parse_semver_key(version):
    beta = 1
    beta_num = 0
    core = version
    if "-beta." in version:
        core, beta_s = version.split("-beta.", 1)
        beta = 0
        beta_num = int(beta_s)
    major, minor, patch = (int(p) for p in core.split("."))
    return (major, minor, patch, beta, beta_num)


def write_windows_feed(
    feed, exe, sha256_hex, size, version, arch, notes, published, pub_key_b64, sign
):
    beta = "-beta." in version
    item = {
        "version": version,
        "channel": "beta" if beta else "stable",
        "pubDate": published,
        "url": f"https://github.com/{REPO}/releases/download/v{version}/{exe.name}",
        "bytes": size,
        "sha256": sha256_hex,
        "summary": notes,
    }
    items = [item]
    if feed.exists():
        prev_env = json.loads(feed.read_text(encoding="utf-8"))
        require(prev_env.get("schema") == 1, "Unexpected Windows feed schema")
        with tempfile.NamedTemporaryFile(delete=False) as tf:
            tf.write(prev_env["payload"].encode("utf-8"))
            prev_payload_path = Path(tf.name)
        try:
            verify_ed25519(pub_key_b64, prev_env["edSignature"], prev_payload_path)
        finally:
            prev_payload_path.unlink(missing_ok=True)
        prev_payload = json.loads(prev_env["payload"])
        for previous in prev_payload.get("items", []):
            require(
                parse_semver_key(previous["version"]) < parse_semver_key(version),
                "Windows feed is already at this version or newer",
            )
            if beta and previous.get("channel") == "stable":
                items.append(previous)

    payload_str = json.dumps(
        {"arch": arch, "items": items}, ensure_ascii=False, separators=(",", ":")
    )
    with tempfile.NamedTemporaryFile(delete=False) as tf:
        tf.write(payload_str.encode("utf-8"))
        payload_path = Path(tf.name)
    try:
        signature = sign("-p", payload_path)
        sign("--verify", payload_path, signature)
        verify_ed25519(pub_key_b64, signature, payload_path)
    finally:
        payload_path.unlink(missing_ok=True)

    envelope = {
        "schema": 1,
        "edSignature": signature,
        "payload": payload_str,
    }
    feed.write_text(
        json.dumps(envelope, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def write_feed(feed, dmg, meta, notes, published, sign):
    version = meta["CFBundleShortVersionString"]
    build = meta["CFBundleVersion"]
    signature = sign("-p", dmg)
    sign("--verify", dmg, signature)
    verify_ed25519(meta["SUPublicEDKey"], signature, dmg)
    rss = ET.Element("rss", version="2.0")
    channel = ET.SubElement(rss, "channel")
    ET.SubElement(channel, "title").text = "Folio"
    item = ET.SubElement(channel, "item")
    ET.SubElement(item, "title").text = "Folio " + version
    ET.SubElement(item, "pubDate").text = format_datetime(
        datetime.fromisoformat(published.replace("Z", "+00:00"))
    )
    for key, value in [
        ("version", build),
        ("shortVersionString", version),
        ("minimumSystemVersion", meta["LSMinimumSystemVersion"]),
    ]:
        ET.SubElement(item, f"{{{NS}}}{key}").text = value
    beta = "-beta." in version
    if beta:
        ET.SubElement(item, f"{{{NS}}}channel").text = "beta"
    ET.SubElement(item, "description", {f"{{{NS}}}format": "plain-text"}).text = notes
    ET.SubElement(
        item,
        "enclosure",
        {
            "url": f"https://github.com/{REPO}/releases/download/v{version}/{dmg.name}",
            "length": str(dmg.stat().st_size),
            "type": "application/octet-stream",
            f"{{{NS}}}edSignature": signature,
        },
    )
    if feed.exists():
        sign("--verify", feed)
        for previous in ET.parse(feed).findall("channel/item"):
            require(
                int(previous.findtext(f"{{{NS}}}version")) < int(build),
                "Feed is already at this build or newer",
            )
            if beta and previous.find(f"{{{NS}}}channel") is None:
                channel.append(previous)
    ET.indent(rss)
    ET.ElementTree(rss).write(feed, encoding="utf-8", xml_declaration=True)
    sign(feed)
    sign("--verify", feed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--publish",
        action="store_true",
        help="Push verified feeds to the dedicated public branch",
    )
    parser.add_argument(
        "--release",
        action="store_true",
        help="Tag clean origin/main, wait for the release workflow, then sign and publish",
    )
    args = parser.parse_args()
    version = json.loads((ROOT / "package.json").read_text())["version"]
    require(re.fullmatch(r"\d+\.\d+\.\d+(-beta\.\d+)?", version), "Invalid version")
    tag = "v" + version
    remote = run("git", "remote", "get-url", "origin")
    require(
        remote
        in (
            f"ssh://git@ssh.github.com:443/{REPO}.git",
            f"git@github.com:{REPO}.git",
            f"https://github.com/{REPO}.git",
        ),
        "Unexpected remote",
    )
    key = Path(
        os.getenv(
            "FOLIO_SIGNING_KEY",
            Path.home() / ".local/share/folio-release-signing/ed25519",
        )
    )
    require(
        key.is_file() and not key.stat().st_mode & 0o077,
        "Missing or insufficiently protected release key",
    )
    sdk = Path(run("bash", "desktop/macos/Scripts/sparkle.sh"))

    def sign(*args):
        return run(sdk / "bin/sign_update", "--ed-key-file", key, *args)

    head = run("git", "rev-parse", "HEAD")
    if args.release:
        require(
            not run("git", "status", "--porcelain"),
            "Commit or set aside working changes before release",
        )
        require(
            run("git", "ls-remote", remote, "refs/heads/main").split()[0] == head,
            "Only publish origin/main",
        )
        require(
            not run("git", "ls-remote", remote, f"refs/tags/{tag}"),
            "Tag already exists. Use --publish after its workflow succeeds",
        )
        run("git", "tag", "-a", tag, "-m", f"Folio {version}")
        run("git", "push", remote, f"refs/tags/{tag}")
        print(f"Waiting for the {tag} release workflow...", flush=True)
        for _ in range(60):
            time.sleep(40)
            checks = (
                f"https://github.com/{REPO}/releases/download/{tag}/Folio-{tag}-macos-x86_64.dmg.sha256",
                f"https://github.com/{REPO}/releases/download/{tag}/Folio-{tag}-win-x64-setup.exe.sha256",
            )
            if all(
                subprocess.run(
                    ["curl", "-fsIL", "--max-time", "15", "--proto", "=https", check],
                    stdout=subprocess.DEVNULL,
                ).returncode
                == 0
                for check in checks
            ):
                break
        else:
            raise SystemExit(
                "Check the GitHub Actions run. Resume with --publish when complete."
            )
    require(
        run("git", "rev-parse", f"refs/tags/{tag}^{{commit}}")
        == head
        == run("git", "rev-parse", "HEAD"),
        "Check out the release tag first",
    )
    with tempfile.TemporaryDirectory() as temp:
        directory = Path(temp)
        fetch(
            f"https://api.github.com/repos/{REPO}/releases/tags/{tag}",
            directory / "release.json",
        )
        release = json.loads((directory / "release.json").read_text())
        require(
            release["tag_name"] == tag
            and not release["draft"]
            and release["prerelease"] == ("-beta." in version),
            "Unexpected release channel",
        )
        notes = next(
            line[2:] for line in release["body"].splitlines() if line.startswith("- ")
        )[:180]
        feeds = directory / "feeds"
        if run("git", "ls-remote", "--heads", remote, BRANCH):
            run("git", "clone", "-q", "--single-branch", "-b", BRANCH, remote, feeds)
        else:
            run("git", "init", "-q", "-b", BRANCH, feeds)
            run("git", "remote", "add", "origin", remote, cwd=feeds)
        pub_key = ""
        for arch in ("arm64", "x86_64"):
            path = feeds / f"folio-{arch}.xml"
            require(not path.is_symlink(), "Unexpected symlink in update feed")
            dmg, meta = download(directory, release, f"Folio-{tag}-macos-{arch}.dmg")
            pub_key = meta["SUPublicEDKey"]
            write_feed(path, dmg, meta, notes, release["published_at"], sign)
            run("git", "add", path.name, cwd=feeds)
            print(f"Verified {path.name} and {dmg.name}")
        for win_arch in ("x64",):
            win_feed = feeds / f"folio-win-{win_arch}.json"
            require(
                not win_feed.is_symlink(), "Unexpected symlink in Windows update feed"
            )
            exe, exe_sha, exe_size = download_windows(
                directory, release, f"Folio-{tag}-win-{win_arch}-setup.exe"
            )
            write_windows_feed(
                win_feed,
                exe,
                exe_sha,
                exe_size,
                version,
                win_arch,
                notes,
                release["published_at"],
                pub_key,
                sign,
            )
            run("git", "add", win_feed.name, cwd=feeds)
            print(f"Verified {win_feed.name} and {exe.name}")
        if args.publish or args.release:
            run("git", "commit", "-qm", f"Folio {tag} signed updates", cwd=feeds)
            run("git", "push", "origin", f"HEAD:refs/heads/{BRANCH}", cwd=feeds)
            print(f"Published {tag} · {run('git', 'rev-parse', 'HEAD', cwd=feeds)}")
        else:
            print("Dry run complete. Pass --publish to publish all signed feeds.")


if __name__ == "__main__":
    main()
