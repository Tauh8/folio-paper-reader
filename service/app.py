import filecmp
import os
import platform
import subprocess
import tempfile
from pathlib import Path
from secrets import compare_digest
from uuid import UUID

from anyio import open_file
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from filelock import FileLock
from pypdf import PdfReader
from pypdf.errors import PdfReadError
from starlette.concurrency import run_in_threadpool

from library import (
    LIB,
    STATE,
    Mark,
    Problem,
    list_marks,
    paper_path,
    write_mark,
    write_marks,
)
from mark_models import Change
from page_ocr import recognize_page
from roadmap_agents import router as roadmap_router
from skill_api import router as skill_router

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
TOKEN = os.environ["READER_SERVICE_TOKEN"].strip()
if not TOKEN:
    raise RuntimeError("READER_SERVICE_TOKEN 不能为空")
DESKTOP = os.getenv("READER_DESKTOP", "0") == "1"


@app.middleware("http")
async def auth(req: Request, next):
    if not compare_digest(req.headers.get("x-reader-token", ""), TOKEN):
        return JSONResponse({"error": "请通过文献库访问"}, status_code=403)
    return await next(req)


@app.exception_handler(Problem)
async def problem(req, e):
    return JSONResponse({"error": e.message}, status_code=e.status)


def source_path(pid):
    if (
        not DESKTOP
        or not os.getenv("READER_IMPORT_SOURCE")
        or not pid.startswith("xlj-")
    ):
        return None
    d = Path(os.environ["READER_IMPORT_SOURCE"]).resolve()
    current = paper_path(pid)
    p = d / current.name
    if p.is_symlink() or not p.is_file() or p.samefile(current):
        return None
    return p


@app.get("/catalog")
def catalog():
    catalog_file = LIB / "catalog.json"
    if not catalog_file.exists():
        return {"folders": [], "papers": []}
    return FileResponse(
        catalog_file,
        media_type="application/json",
        headers={"Cache-Control": "no-store"},
    )


@app.get("/papers/{pid}/location")
def location(pid: str):
    paper_path(pid)
    return {
        "desktop": platform.system() if DESKTOP else None,
        "source": bool(source_path(pid)),
    }


@app.get("/papers/{pid}/marks")
def marks(pid: str):
    p = paper_path(pid)
    return {
        **location(pid),
        "marks": list_marks(pid),
        "version": str(p.stat().st_mtime_ns),
    }


@app.post("/papers/{pid}/marks")
def batch(pid: str, changes: list[Change]):
    return write_marks(pid, changes)


@app.put("/papers/{pid}/marks/{mid}")
def save(pid: str, mid: UUID, mark: Mark):
    if mark.id != mid:
        raise Problem(400, "批注标识不一致")
    return write_mark(pid, mark, str(mid), mark.revision)


@app.delete("/papers/{pid}/marks/{mid}")
def remove(pid: str, mid: UUID, revision: int):
    return write_mark(pid, None, str(mid), revision)


@app.api_route("/papers/{pid}/file", methods=["GET", "HEAD"])
def file(pid: str, download: bool = False):
    p = paper_path(pid)
    return FileResponse(
        p,
        media_type="application/pdf",
        filename=p.name,
        content_disposition_type="attachment" if download else "inline",
        headers={"Cache-Control": "private, no-store"},
    )


@app.post("/papers/{pid}/ocr/{number}")
def ocr(pid: str, number: int):
    return recognize_page(paper_path(pid), number)


@app.post("/papers/{pid}/import")
async def upload(pid: str, req: Request):
    p = paper_path(pid, False)
    if p.parent != LIB / "uploads":
        raise Problem(409, "已有文献使用库内文件")
    with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as f:
        temp = Path(f.name)
    try:
        size = 0
        async with await open_file(temp, "wb") as out:
            async for block in req.stream():
                size += len(block)
                if size > 256 * 1024**2:
                    raise Problem(413, "PDF 超过 256 MB")
                await out.write(block)

        def install():
            try:
                with temp.open("rb") as stream:
                    d = PdfReader(stream)
                    if d.is_encrypted or not len(d.pages):
                        raise Problem(422, "请上传可读取且已解锁的 PDF")
            except (PdfReadError, ValueError, OSError) as exc:
                raise Problem(422, "PDF 为空、损坏或格式无效") from exc
            with FileLock(str(STATE / (pid + ".lock"))):
                if not p.exists():
                    os.replace(temp, p)
                else:
                    original = STATE / "originals" / (pid + ".pdf")
                    if not any(
                        candidate.is_file()
                        and filecmp.cmp(temp, candidate, shallow=False)
                        for candidate in (p, original)
                    ):
                        raise Problem(409, "此文献标识已有不同的 PDF")

        await run_in_threadpool(install)
    finally:
        temp.unlink(missing_ok=True)
    return {"ok": True}


@app.post("/papers/{pid}/desktop/{action}")
def desktop(pid: str, action: str):
    if not DESKTOP:
        raise Problem(404, "当前部署使用浏览器打开文件")
    p = source_path(pid) if action == "source" else paper_path(pid)
    if not p or action not in ("open", "source", "reveal"):
        raise Problem(404, "文件入口不可用")
    system = platform.system()
    if system == "Darwin":
        subprocess.run(
            ["open", *(["-R"] if action == "reveal" else []), str(p)], check=True
        )
    elif system == "Windows":
        if action == "reveal":
            subprocess.Popen(["explorer.exe", "/select," + str(p)])
        else:
            os.startfile(p)
    else:
        subprocess.Popen(["xdg-open", str(p.parent if action == "reveal" else p)])
    return {"ok": True}


app.include_router(roadmap_router)
app.include_router(skill_router)
