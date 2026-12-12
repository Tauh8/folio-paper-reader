"""Install and run single-user Folio releases on macOS and Linux (Python 3.12)."""

import argparse
import fcntl
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
HOME_DIR = Path(os.getenv("FOLIO_HOME", "~/.local/share/folio")).expanduser().resolve()


def initialize(home):
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = home / "reader.env"
    if not path.exists():
        template = (ROOT / "config/reader.env.example").read_text()
        with tempfile.NamedTemporaryFile(mode="w", dir=home, delete=False) as tmp:
            tmp.write(
                template.replace(
                    "READER_SERVICE_TOKEN=\n",
                    "READER_SERVICE_TOKEN=" + secrets.token_urlsafe(32) + "\n",
                )
            )
        try:
            os.link(tmp.name, path)
        except FileExistsError:
            pass
        finally:
            Path(tmp.name).unlink()
    for name in ("library", "state", "releases"):
        (home / name).mkdir(mode=0o700, exist_ok=True)
    return path


def settings(path):
    result = {}
    for line in path.read_text().splitlines():
        if line.strip() and not line.lstrip().startswith("#"):
            name, value = line.split("=", 1)
            result[name.strip()] = value.strip().strip('"').strip("'")
    if not result.get("READER_SERVICE_TOKEN", "").strip():
        raise ValueError("reader.env 缺少 READER_SERVICE_TOKEN")
    internal = urlsplit(result["READER_SERVICE_URL"])
    if (
        internal.scheme != "http"
        or internal.hostname != "127.0.0.1"
        or not internal.port
        or internal.path
        or internal.username
        or internal.query
        or internal.fragment
    ):
        raise ValueError("READER_SERVICE_URL 应为 http://127.0.0.1 加端口")
    web = int(result["FOLIO_PORT"])
    if not 1 <= web <= 65535 or web == internal.port:
        raise ValueError("两个服务需要不同且有效的端口")
    return result


def state(home):
    path = home / "releases.json"
    return json.loads(path.read_text()) if path.exists() else {}


def activate(home, current, previous):
    with tempfile.NamedTemporaryFile(dir=home, mode="w", delete=False) as temp:
        json.dump({"current": current, "previous": previous}, temp)
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, home / "releases.json")


def smoke_test(root):
    """Verify the Rust service on a fresh, isolated library before activation."""
    with tempfile.TemporaryDirectory(prefix="folio-check-") as directory:
        with socket.socket() as front:
            front.bind(("127.0.0.1", 0))
            port = front.getsockname()[1]
        env = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith(("FOLIO_", "READER_", "OPENAI_", "DEEPSEEK_"))
        }
        with tempfile.TemporaryFile() as log:
            runner = subprocess.Popen(
                [root / "desktop/build/runtime/bin/folio"],
                cwd=root,
                env={**env, "FOLIO_HOME": directory, "FOLIO_PORT": str(port)},
                stdout=log,
                stderr=log,
            )
            try:
                deadline = time.monotonic() + 30
                while runner.poll() is None and time.monotonic() < deadline:
                    try:
                        base = f"http://127.0.0.1:{port}"
                        with urlopen(
                            base + "/api/library/catalog", timeout=2
                        ) as response:
                            catalog = json.load(response)
                        with urlopen(base + "/api/health", timeout=2) as response:
                            if (
                                catalog == {"papers": [], "folders": []}
                                and json.load(response)["backend"] == "folio-rust"
                            ):
                                return
                    except (OSError, ValueError):
                        time.sleep(0.2)
                log.seek(0)
                raise RuntimeError(
                    "新版本启动检查失败。" + log.read().decode(errors="replace")[-1600:]
                )
            finally:
                if runner.poll() is None:
                    runner.terminate()
                runner.wait(timeout=15)


def install(home, revision):
    sha = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
        cwd=ROOT,
        text=True,
    ).strip()
    old = state(home)
    if old.get("current") == sha:
        print("当前已经是", sha[:12])
        return
    release = home / "releases" / sha
    if not (release / ".ready").exists():
        pending = release / ".installing"
        if pending.is_file():
            shutil.rmtree(release)
        release.mkdir()
        pending.touch()
        try:
            with tempfile.TemporaryFile() as archive:
                subprocess.run(
                    ["git", "archive", sha], cwd=ROOT, stdout=archive, check=True
                )
                archive.seek(0)
                with tarfile.open(fileobj=archive) as bundle:
                    bundle.extractall(release, filter="data")

            def run(*cmd):
                subprocess.run(cmd, cwd=release, check=True)

            if not (release / "backend/Cargo.lock").is_file():
                raise FileNotFoundError("所选版本没有 Rust 构建清单")
            run("npm", "ci")
            run("npm", "run", "check")
            run("cargo", "test", "--locked", "--manifest-path", "backend/Cargo.toml")
            run("npm", "run", "desktop:build")
            smoke_test(release)
            pending.rename(release / ".ready")
        except BaseException:
            shutil.rmtree(release)
            raise
    activate(home, sha, old.get("current"))
    print("已准备版本", sha[:12], "，重启 Folio 后生效。")


def rollback(home):
    old = state(home)
    previous = old.get("previous")
    if not previous or not (home / "releases" / previous / ".ready").is_file():
        raise SystemExit("没有可回退的已验证版本")
    activate(home, previous, old["current"])
    print("已选择上一版本，重启 Folio 后生效。")


def start(home, checkout=False):
    sha = state(home).get("current")
    root = home / "releases" / sha if sha and not checkout else ROOT
    binary = root / "desktop/build/runtime/bin/folio"
    if not binary.is_file():
        raise SystemExit(
            "未找到 Rust 后端，请先在工作区执行 npm run desktop:build，或安装支持 Rust 的版本"
        )
    os.execve(binary, [str(binary)], {**os.environ, "FOLIO_HOME": str(home)})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("init", "status", "rollback"):
        commands.add_parser(name)
    commands.add_parser("install").add_argument("revision")
    commands.add_parser("start").add_argument(
        "--checkout", action="store_true", help="Run this working tree"
    )
    args = parser.parse_args()
    config = initialize(HOME_DIR)
    if args.command == "init":
        print(config)
    elif args.command == "start":
        return start(HOME_DIR, args.checkout)
    elif args.command == "status":
        print(json.dumps(state(HOME_DIR), indent=2))
    else:
        with (HOME_DIR / "release.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if args.command == "rollback":
                rollback(HOME_DIR)
            else:
                install(HOME_DIR, args.revision)
    return 0


if __name__ == "__main__":
    sys.exit(main())
