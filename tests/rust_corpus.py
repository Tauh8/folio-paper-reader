"""Exercise native multi-page PDF annotations in a disposable, offline library."""

import json
import shutil
import sys
from pathlib import Path
from urllib.request import Request, urlopen
from uuid import uuid4

from pypdf import PdfReader
from rust_backend import running


def audit(source):
    paths = [p for p in source.glob("*.pdf") if p.stem.isdigit() and not p.is_symlink()]
    results = {
        "papers": len(paths),
        "passed": 0,
        "pages": 0,
        "boundaries": 0,
        "errors": [],
    }
    with running() as (origin, home):
        for path in sorted(paths):
            pid = f"test-{path.stem}"
            dest = home / "library/uploads" / f"{pid}.pdf"
            backup = home / "state/originals" / f"{pid}.pdf"
            base = f"{origin}/api/library/papers/{pid}/marks"
            try:
                shutil.copyfile(path, dest)
                pages = len(PdfReader(dest).pages)
                with urlopen(base, timeout=45) as r:
                    old = json.load(r)["marks"]
                for begin in range(1, pages + 1, 127):
                    end = min(begin + 127, pages)
                    mid = str(uuid4())
                    parts = [
                        {"page": n, "rects": [[0.12, 0.32, 0.33, 0.34]]}
                        for n in range(begin, end + 1)
                    ]
                    payload = {
                        "id": mid,
                        "kind": "highlight",
                        "text": "跨页回归测试",
                        "segments": parts,
                    }
                    headers = {
                        "X-Reader-Action": "1",
                        "Content-Type": "application/json",
                    }
                    req = Request(
                        base + "/" + mid,
                        data=json.dumps(payload).encode(),
                        method="PUT",
                        headers=headers,
                    )
                    with urlopen(req, timeout=60) as r:
                        assert json.load(r)["revision"] == 1
                    reader = PdfReader(dest)
                    found = [
                        i
                        for i, pg in enumerate(reader.pages, 1)
                        if any(
                            mid in str(a.get_object().get("/NM", ""))
                            for a in pg.annotations or ()
                        )
                    ]
                    assert found == list(range(begin, end + 1)), found
                    assert backup.read_bytes() == path.read_bytes()
                    req = Request(
                        base + "/" + mid + "?revision=1",
                        method="DELETE",
                        headers=headers,
                    )
                    with urlopen(req, timeout=60) as r:
                        assert json.load(r)["deleted"] == mid
                    if end == pages:
                        break
                with urlopen(base, timeout=45) as r:
                    assert json.load(r)["marks"] == old
                results["passed"] += 1
                results["pages"] += pages
                results["boundaries"] += pages - 1
            except Exception as e:
                results["errors"].append((pid, str(e)[:120]))
                print(results["errors"][-1], flush=True)
            finally:
                dest.unlink(missing_ok=True)
                backup.unlink(missing_ok=True)
    print(json.dumps(results), flush=True)
    return int(bool(results["errors"]) or not paths)


if __name__ == "__main__":
    sys.exit(audit(Path(sys.argv[1])))
