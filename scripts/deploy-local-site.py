"""Update an installed macOS reader from a successful build without watching writable PDFs."""

import json
import os
import shutil
import subprocess
import time
from pathlib import Path
from urllib.request import urlopen


def main():
    site = Path.home() / "Library/Application Support/QingjingReader/site"
    build = Path(__file__).resolve().parents[1] / "dist"
    library = site / "client/local-library"
    server = site / "server"
    assets = site / "web-assets"
    if not ((library / "catalog.json").is_file() and (server / ".dev.vars").is_file()):
        raise SystemExit("未找到本机已安装的文献库")
    config = json.loads((build / "server/wrangler.json").read_text())
    config["assets"].update(directory="../web-assets", binding="LOCAL_ASSETS")
    shutil.copytree(
        build / "client",
        assets,
        dirs_exist_ok=True,
        ignore=shutil.ignore_patterns("local-library"),
    )
    static_index = assets / "local-library"
    static_index.mkdir(exist_ok=True)
    shutil.copy2(library / "catalog.json", static_index / "catalog.json")
    if (library / "layout-v1").is_dir():
        shutil.copytree(
            library / "layout-v1", static_index / "layout-v1", dirs_exist_ok=True
        )
    headers = assets / "_headers"
    headers.write_text(
        headers.read_text()
        + "\n/local-library/*\n  Cross-Origin-Resource-Policy: same-origin\n  Cache-Control: private, no-cache\n  ! Access-Control-Allow-Origin\n"
    )
    shutil.copytree(
        build / "server",
        server,
        dirs_exist_ok=True,
        ignore=shutil.ignore_patterns("wrangler.json", ".dev.vars*"),
    )
    temp = server / "wrangler.json.new"
    temp.write_text(json.dumps(config))
    temp.replace(server / "wrangler.json")
    subprocess.run(
        [
            "launchctl",
            "kickstart",
            "-k",
            f"gui/{os.getuid()}/local.qingjing.paper-reader",
        ],
        check=True,
    )
    for _ in range(60):
        try:
            with urlopen(
                "http://127.0.0.1:17321/api/reader/source", timeout=2
            ) as response:
                if response.status == 200:
                    return
        except OSError:
            pass
        time.sleep(0.3)
    raise SystemExit("站点未就绪")


if __name__ == "__main__":
    main()
