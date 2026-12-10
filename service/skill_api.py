"""External AI Agent Skill & local library management API for Folio.

Allows external AI tools (Claude Code, Codex, Cursor, Gemini CLI, Antigravity, etc.)
to inspect, download/import (arXiv/URL/local PDF), and organize papers in Folio's
local library safely and atomically.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Query
from fastapi.responses import PlainTextResponse
from filelock import FileLock
from pydantic import BaseModel, Field
from pypdf import PdfReader
from pypdf.errors import PdfReadError
from starlette.concurrency import run_in_threadpool

from library import LIB, STATE, UPLOADS, Problem

router = APIRouter(prefix="/skill")

CATALOG_PATH = LIB / "catalog.json"
CATALOG_LOCK = STATE / "catalog.lock"
MAX_PDF_BYTES = 256 * 1024 * 1024
SKILL_NAME = "folio-paper-manager"

ARXIV_ID_RE = re.compile(
    r"(?:arxiv\.org/(?:abs|pdf)/|arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?$",
    re.IGNORECASE,
)

# Strict allowlist of well-known local AI agent skill directories under user's HOME.
INSTALL_TARGETS: dict[str, dict[str, Any]] = {
    "claude": {
        "id": "claude",
        "label": "Claude Code",
        "relPath": ".claude/skills/folio-paper-manager/SKILL.md",
    },
    "codex": {
        "id": "codex",
        "label": "Codex",
        "relPath": ".codex/skills/folio-paper-manager/SKILL.md",
    },
    "gemini": {
        "id": "gemini",
        "label": "Gemini / Antigravity",
        "relPath": ".gemini/config/skills/folio-paper-manager/SKILL.md",
    },
    "cursor": {
        "id": "cursor",
        "label": "Cursor",
        "relPath": ".cursor/skills/folio-paper-manager/SKILL.md",
    },
    "agents": {
        "id": "agents",
        "label": "通用 Agent Skills (~/.agents)",
        "relPath": ".agents/skills/folio-paper-manager/SKILL.md",
    },
}

_FALLBACK_SKILL_MD = """---
name: folio-paper-manager
description: Download, import, search, and organize academic papers inside the user's local Folio Paper Reader library via its local HTTP API (http://127.0.0.1:17321).
---

# Folio Paper Manager Skill

Operate the user's local **Folio Paper Reader** library directly over `http://127.0.0.1:17321`.
Include header `X-Reader-Action: 1` on all `POST` / `PATCH` requests.

## Endpoints

- `GET /api/library/skill/info` — Check connection and library stats.
- `GET /api/library/skill/folders` — List folders and paper counts.
- `GET /api/library/skill/papers?folder=...&q=...&limit=50` — Search papers.
- `POST /api/library/skill/folders` — Create folders (`{"folders": ["A / B"]}`).
- `POST /api/library/skill/papers/import-url` — Download & import from arXiv ID/URL or direct PDF URL (`{"url": "https://arxiv.org/abs/...", "folder": "...", "translatedTitle": "...", "venue": "...", "year": 2025}`).
- `POST /api/library/skill/papers/import-local` — Import a local PDF file (`{"path": "/abs/path.pdf", "folder": "..."}`).
- `PATCH /api/library/skill/papers/{id}` — Move or update paper metadata.
- `POST /api/library/skill/papers/batch-organize` — Batch move/update papers (`{"updates": [{"id": "...", "folder": "..."}]}`).
"""


def _read_skill_markdown() -> str:
    candidates = [
        Path(__file__).resolve().parent.parent / "skills" / SKILL_NAME / "SKILL.md",
        Path(__file__).resolve().parent / "skills" / SKILL_NAME / "SKILL.md",
    ]
    for path in candidates:
        if path.is_file():
            try:
                return path.read_text(encoding="utf-8")
            except OSError:
                pass
    return _FALLBACK_SKILL_MD


def _load_catalog_unlocked() -> dict[str, Any]:
    if not CATALOG_PATH.is_file():
        return {"folders": [], "papers": []}
    try:
        data = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {"folders": [], "papers": []}
        folders = data.get("folders")
        papers = data.get("papers")
        return {
            "folders": list(folders) if isinstance(folders, list) else [],
            "papers": list(papers) if isinstance(papers, list) else [],
        }
    except (OSError, json.JSONDecodeError):
        return {"folders": [], "papers": []}


def _save_catalog_unlocked(data: dict[str, Any]) -> None:
    CATALOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        dir=CATALOG_PATH.parent,
        prefix=".catalog-",
        suffix=".tmp",
        delete=False,
    ) as tmp:
        json.dump(data, tmp, ensure_ascii=False, indent=2)
        tmp.flush()
        os.fsync(tmp.fileno())
        tmp_path = Path(tmp.name)
    try:
        os.replace(tmp_path, CATALOG_PATH)
    finally:
        tmp_path.unlink(missing_ok=True)


def _normalize_folder(raw: str | None) -> str:
    if not raw:
        return ""
    parts = [
        re.sub(r"\s+", " ", seg).strip()
        for seg in re.split(r"\s*/\s*", raw.strip())
        if seg.strip()
    ]
    return " / ".join(parts)


def _ensure_folder_hierarchy(folders: list[str], folder: str) -> None:
    norm = _normalize_folder(folder)
    if not norm:
        return
    parts = norm.split(" / ")
    acc: list[str] = []
    for part in parts:
        acc.append(part)
        prefix = " / ".join(acc)
        if prefix not in folders:
            folders.append(prefix)


def _extract_arxiv_id(url_or_id: str) -> str | None:
    cleaned = url_or_id.strip()
    m = ARXIV_ID_RE.search(cleaned)
    return m.group(1) if m else None


def _fetch_arxiv_metadata(arxiv_id: str) -> dict[str, Any]:
    api_url = f"https://export.arxiv.org/api/query?id_list={arxiv_id}"
    try:
        with httpx.Client(timeout=15.0, follow_redirects=True) as client:
            resp = client.get(api_url, headers={"User-Agent": "FolioPaperReader/0.2"})
            resp.raise_for_status()
        root = ET.fromstring(resp.text)
        ns = {
            "atom": "http://www.w3.org/2005/Atom",
            "arxiv": "http://arxiv.org/schemas/atom",
        }
        entry = root.find("atom:entry", ns)
        if entry is None:
            return {}
        title = re.sub(
            r"\s+", " ", (entry.findtext("atom:title", "", ns) or "")
        ).strip()
        summary = re.sub(
            r"\s+", " ", (entry.findtext("atom:summary", "", ns) or "")
        ).strip()
        authors = ", ".join(
            re.sub(r"\s+", " ", (a.findtext("atom:name", "", ns) or "")).strip()
            for a in entry.findall("atom:author", ns)
            if (a.findtext("atom:name", "", ns) or "").strip()
        )
        published = (entry.findtext("atom:published", "", ns) or "").strip()
        year = (
            int(published[:4]) if len(published) >= 4 and published[:4].isdigit() else 0
        )
        doi = (entry.findtext("arxiv:doi", "", ns) or "").strip()
        return {
            "title": title,
            "authors": authors,
            "abstract": summary,
            "year": year,
            "doi": doi,
            "venue": "arXiv",
            "sourceUrl": f"https://arxiv.org/abs/{arxiv_id}",
        }
    except Exception:
        return {"sourceUrl": f"https://arxiv.org/abs/{arxiv_id}", "venue": "arXiv"}


def _inspect_pdf(path: Path) -> tuple[int, str, str, str]:
    """Validate PDF and return (page_count, meta_title, meta_author, sha256)."""
    sha = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            sha.update(chunk)
    digest = sha.hexdigest()
    try:
        with path.open("rb") as stream:
            reader = PdfReader(stream)
            if reader.is_encrypted or not len(reader.pages):
                raise Problem(422, "PDF 已加密或没有可读页面")
            pages = len(reader.pages)
            meta = reader.metadata or {}
            title = str(meta.get("/Title") or "").strip()
            author = str(meta.get("/Author") or "").strip()
            return pages, title, author, digest
    except Problem:
        raise
    except (PdfReadError, ValueError, OSError) as exc:
        raise Problem(422, f"PDF 文件损坏或格式无效: {exc}") from exc


def _register_pdf_into_catalog(
    temp_pdf: Path,
    *,
    folder: str,
    title: str,
    translated_title: str,
    authors: str,
    venue: str,
    year: int,
    abstract: str,
    source_url: str,
    doi: str,
    fallback_stem: str,
) -> dict[str, Any]:
    pages, pdf_title, pdf_author, digest = _inspect_pdf(temp_pdf)
    norm_folder = _normalize_folder(folder) or "未分类"
    final_title = (
        title.strip()
        or pdf_title.strip()
        or re.sub(r"[_-]+", " ", fallback_stem).strip()
        or "未命名文献"
    )
    final_authors = authors.strip() or pdf_author.strip() or ""

    with FileLock(str(CATALOG_LOCK), timeout=30):
        catalog = _load_catalog_unlocked()
        for existing in catalog["papers"]:
            if not isinstance(existing, dict):
                continue
            same_hash = existing.get("sha256") and existing.get("sha256") == digest
            same_url = (
                source_url
                and existing.get("sourceUrl")
                and existing.get("sourceUrl") == source_url
            )
            if same_hash or same_url:
                # Optionally move/update if caller explicitly passed a folder or metadata
                changed = False
                if norm_folder and existing.get("folder") != norm_folder:
                    _ensure_folder_hierarchy(catalog["folders"], norm_folder)
                    existing["folder"] = norm_folder
                    changed = True
                if translated_title.strip() and not existing.get("translatedTitle"):
                    existing["translatedTitle"] = translated_title.strip()
                    changed = True
                if changed:
                    _save_catalog_unlocked(catalog)
                return {"ok": True, "duplicate": True, "paper": existing}

        pid = "ag-" + uuid.uuid4().hex[:12]
        dest = UPLOADS / f"{pid}.pdf"
        UPLOADS.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(temp_pdf, dest)

        _ensure_folder_hierarchy(catalog["folders"], norm_folder)
        paper_entry: dict[str, Any] = {
            "id": pid,
            "title": final_title,
            "authors": final_authors,
            "venue": venue.strip(),
            "year": int(year) if year else 0,
            "pages": pages,
            "sourceUrl": source_url.strip(),
            "pdfUrl": f"/api/library/papers/{pid}/file",
            "availability": "local",
            "folder": norm_folder,
            "outline": [],
            "sha256": digest,
        }
        if translated_title.strip():
            paper_entry["translatedTitle"] = translated_title.strip()
        if abstract.strip():
            paper_entry["abstract"] = abstract.strip()
        if doi.strip():
            paper_entry["doi"] = doi.strip()

        catalog["papers"].insert(0, paper_entry)
        _save_catalog_unlocked(catalog)
        return {"ok": True, "duplicate": False, "paper": paper_entry}


def _install_target_status() -> list[dict[str, Any]]:
    home = Path.home()
    out: list[dict[str, Any]] = []
    for meta in INSTALL_TARGETS.values():
        full_path = home / meta["relPath"]
        out.append(
            {
                "id": meta["id"],
                "label": meta["label"],
                "path": str(full_path),
                "displayPath": "~/" + meta["relPath"],
                "installed": full_path.is_file(),
            }
        )
    return out


class CreateFoldersBody(BaseModel):
    folders: list[str] = Field(default_factory=list)


class ImportUrlBody(BaseModel):
    url: str
    folder: str = ""
    title: str = ""
    translatedTitle: str = ""
    authors: str = ""
    venue: str = ""
    year: int = 0
    abstract: str = ""
    doi: str = ""


class ImportLocalBody(BaseModel):
    path: str
    folder: str = ""
    title: str = ""
    translatedTitle: str = ""
    authors: str = ""
    venue: str = ""
    year: int = 0
    abstract: str = ""
    doi: str = ""


class UpdatePaperBody(BaseModel):
    folder: str | None = None
    title: str | None = None
    translatedTitle: str | None = None
    authors: str | None = None
    venue: str | None = None
    year: int | None = None
    abstract: str | None = None


class BatchUpdateItem(UpdatePaperBody):
    id: str


class BatchOrganizeBody(BaseModel):
    updates: list[BatchUpdateItem] = Field(default_factory=list)


class InstallSkillBody(BaseModel):
    target: str


@router.get("/info")
def skill_info():
    with FileLock(str(CATALOG_LOCK), timeout=15):
        catalog = _load_catalog_unlocked()
    return {
        "ok": True,
        "skillName": SKILL_NAME,
        "baseUrl": "http://127.0.0.1:17321",
        "libraryPath": str(LIB),
        "paperCount": len(catalog["papers"]),
        "folderCount": len(catalog["folders"]),
        "targets": _install_target_status(),
        "skillMarkdown": _read_skill_markdown(),
    }


@router.get("/package")
def download_skill_markdown():
    return PlainTextResponse(
        _read_skill_markdown(),
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="SKILL.md"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/install")
def install_skill(body: InstallSkillBody):
    meta = INSTALL_TARGETS.get(body.target)
    if not meta:
        raise Problem(400, f"不支持的安装目标: {body.target}")
    home = Path.home().resolve()
    dest = (home / meta["relPath"]).resolve()
    if not dest.is_relative_to(home):
        raise Problem(403, "目标路径无效")
    dest.parent.mkdir(parents=True, exist_ok=True)
    content = _read_skill_markdown()
    dest.write_text(content, encoding="utf-8")
    return {
        "ok": True,
        "target": body.target,
        "path": str(dest),
        "targets": _install_target_status(),
    }


@router.get("/folders")
def list_folders():
    with FileLock(str(CATALOG_LOCK), timeout=15):
        catalog = _load_catalog_unlocked()
    counts: dict[str, int] = {}
    for p in catalog["papers"]:
        if not isinstance(p, dict):
            continue
        f = str(p.get("folder") or "")
        counts[f] = counts.get(f, 0) + 1
    items = []
    for f in catalog["folders"]:
        direct = counts.get(f, 0)
        total = sum(c for k, c in counts.items() if k == f or k.startswith(f + " / "))
        items.append({"folder": f, "directCount": direct, "totalCount": total})
    return {"ok": True, "folders": items}


@router.post("/folders")
def create_folders(body: CreateFoldersBody):
    created: list[str] = []
    with FileLock(str(CATALOG_LOCK), timeout=30):
        catalog = _load_catalog_unlocked()
        before = set(catalog["folders"])
        for raw in body.folders:
            _ensure_folder_hierarchy(catalog["folders"], raw)
        for f in catalog["folders"]:
            if f not in before:
                created.append(f)
        if created:
            _save_catalog_unlocked(catalog)
    return {"ok": True, "created": created, "folders": catalog["folders"]}


@router.get("/papers")
def list_papers(
    folder: str = Query(default=""),
    q: str = Query(default=""),
    limit: int = Query(default=100, ge=1, le=500),
):
    with FileLock(str(CATALOG_LOCK), timeout=15):
        catalog = _load_catalog_unlocked()
    norm_folder = _normalize_folder(folder)
    needle = q.strip().lower()
    matched = []
    for p in catalog["papers"]:
        if not isinstance(p, dict):
            continue
        pf = str(p.get("folder") or "")
        if norm_folder and not (
            pf == norm_folder or pf.startswith(norm_folder + " / ")
        ):
            continue
        if needle:
            hay = " ".join(
                str(p.get(k) or "")
                for k in (
                    "title",
                    "translatedTitle",
                    "authors",
                    "venue",
                    "year",
                    "folder",
                    "abstract",
                )
            ).lower()
            if needle not in hay:
                continue
        matched.append(p)
    return {
        "ok": True,
        "total": len(matched),
        "papers": matched[:limit],
    }


@router.post("/papers/import-url")
async def import_paper_from_url(body: ImportUrlBody):
    raw_url = body.url.strip()
    if not raw_url:
        raise Problem(400, "请提供论文 URL 或 arXiv ID")

    arxiv_id = _extract_arxiv_id(raw_url)
    meta: dict[str, Any] = {}
    if arxiv_id:
        download_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
        meta = await run_in_threadpool(_fetch_arxiv_metadata, arxiv_id)
    else:
        parsed = urlparse(raw_url)
        if parsed.scheme not in ("http", "https"):
            raise Problem(400, "仅支持 http(s) 链接或 arXiv ID")
        download_url = raw_url

    with tempfile.NamedTemporaryFile(
        dir=UPLOADS, prefix=".dl-", suffix=".pdf", delete=False
    ) as tmp:
        temp_path = Path(tmp.name)

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(60.0, connect=15.0), follow_redirects=True
        ) as client:
            async with client.stream(
                "GET",
                download_url,
                headers={"User-Agent": "FolioPaperReader/0.2"},
            ) as resp:
                if resp.status_code >= 400:
                    raise Problem(422, f"下载 PDF 失败（HTTP {resp.status_code}）")
                size = 0
                with temp_path.open("wb") as out:
                    async for chunk in resp.aiter_bytes():
                        size += len(chunk)
                        if size > MAX_PDF_BYTES:
                            raise Problem(413, "PDF 超过 256 MB 限制")
                        out.write(chunk)

        fallback_stem = arxiv_id or Path(urlparse(download_url).path).stem
        result = await run_in_threadpool(
            _register_pdf_into_catalog,
            temp_path,
            folder=body.folder,
            title=body.title or str(meta.get("title") or ""),
            translated_title=body.translatedTitle,
            authors=body.authors or str(meta.get("authors") or ""),
            venue=body.venue or str(meta.get("venue") or ""),
            year=body.year or int(meta.get("year") or 0),
            abstract=body.abstract or str(meta.get("abstract") or ""),
            source_url=str(meta.get("sourceUrl") or raw_url),
            doi=body.doi or str(meta.get("doi") or ""),
            fallback_stem=fallback_stem,
        )
        return result
    except httpx.HTTPError as exc:
        raise Problem(502, f"网络下载失败: {exc}") from exc
    finally:
        temp_path.unlink(missing_ok=True)


@router.post("/papers/import-local")
async def import_paper_from_local(body: ImportLocalBody):
    src = Path(body.path).expanduser().resolve()
    if not src.is_file():
        raise Problem(404, f"找不到本地 PDF 文件: {src}")
    if src.stat().st_size > MAX_PDF_BYTES:
        raise Problem(413, "PDF 超过 256 MB 限制")

    return await run_in_threadpool(
        _register_pdf_into_catalog,
        src,
        folder=body.folder,
        title=body.title,
        translated_title=body.translatedTitle,
        authors=body.authors,
        venue=body.venue,
        year=body.year,
        abstract=body.abstract,
        source_url="",
        doi=body.doi,
        fallback_stem=src.stem,
    )


def _apply_paper_patch(
    catalog: dict[str, Any], paper: dict[str, Any], patch: UpdatePaperBody
) -> bool:
    changed = False
    if patch.folder is not None:
        norm = _normalize_folder(patch.folder)
        if norm and paper.get("folder") != norm:
            _ensure_folder_hierarchy(catalog["folders"], norm)
            paper["folder"] = norm
            changed = True
    for attr, key in (
        ("title", "title"),
        ("translatedTitle", "translatedTitle"),
        ("authors", "authors"),
        ("venue", "venue"),
        ("abstract", "abstract"),
    ):
        val = getattr(patch, attr)
        if val is not None and paper.get(key) != val.strip():
            paper[key] = val.strip()
            changed = True
    if patch.year is not None and paper.get("year") != int(patch.year):
        paper["year"] = int(patch.year)
        changed = True
    return changed


@router.patch("/papers/{pid}")
def update_paper(pid: str, body: UpdatePaperBody):
    with FileLock(str(CATALOG_LOCK), timeout=30):
        catalog = _load_catalog_unlocked()
        target = next(
            (
                p
                for p in catalog["papers"]
                if isinstance(p, dict) and p.get("id") == pid
            ),
            None,
        )
        if target is None:
            raise Problem(404, f"文献不存在: {pid}")
        if _apply_paper_patch(catalog, target, body):
            _save_catalog_unlocked(catalog)
        return {"ok": True, "paper": target}


@router.post("/papers/batch-organize")
def batch_organize_papers(body: BatchOrganizeBody):
    updated_ids: list[str] = []
    missing_ids: list[str] = []
    with FileLock(str(CATALOG_LOCK), timeout=30):
        catalog = _load_catalog_unlocked()
        by_id = {
            p["id"]: p
            for p in catalog["papers"]
            if isinstance(p, dict) and isinstance(p.get("id"), str)
        }
        any_changed = False
        for item in body.updates:
            target = by_id.get(item.id)
            if target is None:
                missing_ids.append(item.id)
                continue
            if _apply_paper_patch(catalog, target, item):
                any_changed = True
            updated_ids.append(item.id)
        if any_changed:
            _save_catalog_unlocked(catalog)
    return {
        "ok": True,
        "updatedCount": len(updated_ids),
        "updatedIds": updated_ids,
        "missingIds": missing_ids,
    }
