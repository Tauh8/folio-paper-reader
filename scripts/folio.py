"""Install and run single-user Folio releases on macOS and Linux (Python 3.12)."""

import argparse
import fcntl
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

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


def smoke_test(root, python):
    """Launch the built pair against a fresh library before making it current."""
    with tempfile.TemporaryDirectory(prefix="folio-check-") as directory:
        home = Path(directory)
        config = initialize(home)
        with socket.socket() as front, socket.socket() as back:
            front.bind(("127.0.0.1", 0))
            back.bind(("127.0.0.1", 0))
            web, api = front.getsockname()[1], back.getsockname()[1]
        config.write_text(
            config.read_text()
            .replace(":17322", f":{api}")
            .replace("FOLIO_PORT=17321", f"FOLIO_PORT={web}")
        )
        token = settings(config)["READER_SERVICE_TOKEN"]
        with tempfile.TemporaryFile() as log:
            runner = subprocess.Popen(
                [python, "scripts/folio.py", "start", "--checkout"],
                cwd=root,
                env={**os.environ, "FOLIO_HOME": directory},
                stdout=log,
                stderr=log,
            )
            try:
                deadline = time.monotonic() + 45
                while runner.poll() is None and time.monotonic() < deadline:
                    try:
                        request = Request(
                            f"http://127.0.0.1:{api}/catalog",
                            headers={"X-Reader-Token": token},
                        )
                        with urlopen(request, timeout=2) as response:
                            catalog = json.load(response)
                        with urlopen(
                            f"http://127.0.0.1:{web}/api/reader/source", timeout=2
                        ) as response:
                            if (
                                catalog == {"papers": [], "folders": []}
                                and json.load(response)["kind"] == "deepseek"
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

            run(sys.executable, "-m", "venv", ".venv-reader")
            python = str(release / ".venv-reader/bin/python")
            run(
                python,
                "-m",
                "pip",
                "install",
                "--require-hashes",
                "-r",
                "service/requirements.txt",
            )
            run("npm", "ci")
            run("npm", "run", "check")
            run(python, "-m", "unittest", "discover", "-s", "service", "-q")
            run("npm", "run", "build")
            smoke_test(release, python)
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
    config = settings(home / "reader.env")
    has_server_bundle = (root / "dist/server/index.js").is_file() or (
        root / "dist/server/wrangler.json"
    ).is_file()
    if not has_server_bundle:
        raise SystemExit("请先安装版本，或在开发目录执行 npm run build")
    bundled_python = root / "python/bin/python3"
    venv_python = root / ".venv-reader/bin/python"
    if bundled_python.exists():
        python = bundled_python
    elif venv_python.exists():
        python = venv_python
    else:
        python = Path(sys.executable)
    bundled_node = root / "bin/node"
    node_bin = str(bundled_node) if bundled_node.exists() else "node"
    env = {
        **os.environ,
        **config,
        "READER_LIBRARY": str(home / "library"),
        "READER_STATE": str(home / "state"),
        "READER_PORT": str(urlsplit(config["READER_SERVICE_URL"]).port),
        "READER_INTERNAL_URL": config["READER_SERVICE_URL"],
    }
    if bundled_python.exists():
        env.setdefault("PYTHONDONTWRITEBYTECODE", "1")
        env.setdefault("PYTHONNOUSERSITE", "1")
    wrangler_bin = root / "node_modules/wrangler/bin/wrangler.js"
    standalone_server = root / "scripts/standalone-server.mjs"
    if (
        wrangler_bin.is_file()
        and (root / "dist/server/wrangler.json").is_file()
        and os.getenv("FOLIO_STANDALONE_SERVER") != "1"
    ):
        web_cmd = [
            node_bin,
            "--import",
            "./scripts/sites-env.mjs",
            "node_modules/wrangler/bin/wrangler.js",
            "dev",
            "--config",
            "dist/server/wrangler.json",
            "--local",
            "--persist-to",
            str(home / "worker-state"),
            "--ip",
            "127.0.0.1",
            "--inspector-port",
            "0",
            "--port",
            config["FOLIO_PORT"],
            "--env-file",
            str(home / "reader.env"),
        ]
    elif standalone_server.is_file():
        web_cmd = [
            node_bin,
            "scripts/standalone-server.mjs",
            "--host",
            "127.0.0.1",
            "--port",
            str(config["FOLIO_PORT"]),
            "--env-file",
            str(home / "reader.env"),
            "--dist",
            str(root / "dist"),
        ]
    else:
        raise SystemExit("缺少前端运行入口（wrangler 或 scripts/standalone-server.mjs）")
    children = []

    def stop(_sig, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    try:
        children.append(
            subprocess.Popen(
                [str(python), "service/serve.py"],
                cwd=root,
                env=env,
            )
        )
        children.append(
            subprocess.Popen(
                web_cmd,
                cwd=root,
                env=env,
                start_new_session=True,
            )
        )
        while all(p.poll() is None for p in children):
            time.sleep(0.25)
        return next(p.returncode for p in children if p.returncode is not None) or 1
    except KeyboardInterrupt:
        return 0
    finally:
        for i, p in enumerate(children):
            if p.poll() is None:
                if i:
                    os.killpg(p.pid, signal.SIGTERM)
                else:
                    p.terminate()
        for p in children:
            try:
                p.wait(timeout=8)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()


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
