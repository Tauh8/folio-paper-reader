"""PDF-backed annotations. All writes are confined to the website library."""

from __future__ import annotations

import os
import re
import shutil
import tempfile
from pathlib import Path

from filelock import FileLock
from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError
from pypdf.generic import ArrayObject, NameObject

from margin_notes import place_missing
from mark_models import Change, Mark, Segment
from pdf_annotations import add_segment, existing_marks
from pdf_text import open_document, quote_rects

LIB = Path(os.environ["READER_LIBRARY"]).resolve()
STATE = Path(os.environ["READER_STATE"]).resolve()
STATE.mkdir(parents=True, exist_ok=True)
UPLOADS = LIB / "uploads"
UPLOADS.mkdir(parents=True, exist_ok=True)


class Problem(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def paper_path(pid: str, existing=True):
    imported = re.fullmatch(r"xlj-(\d+)", pid)
    if imported:
        path = LIB / "papers" / (imported[1] + ".pdf")
    elif re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,80}", pid):
        path = UPLOADS / (pid + ".pdf")
    else:
        raise Problem(404, "找不到这篇文献")
    if path.is_symlink() or not path.resolve().is_relative_to(LIB):
        raise Problem(403, "文件位置无效")
    if existing and not path.is_file():
        raise Problem(404, "文献尚未存入网站库")
    return path


def list_marks(pid):
    path = paper_path(pid)
    with path.open("rb") as stream:
        marks = [
            {k: v for k, v in m.items() if k not in ("refs", "segment")}
            for m in existing_marks(PdfReader(stream)).values()
        ]
        place_missing(path, marks)
        return marks


def write_mark(
    pid: str, mark: Mark | None, mid: str, expected: int, *, create_once=False
):
    return write_marks(
        pid,
        [Change(id=mid, revision=expected, mark=mark)],
        single=True,
        create_once=create_once,
    )[0]


def write_marks(pid: str, changes: list[Change], *, single=False, create_once=False):
    ids = {str(c.id) for c in changes}
    if not 1 <= len(changes) <= 512 or len(ids) != len(changes):
        raise Problem(422, "无效批注组")
    path = paper_path(pid)
    with FileLock(str(STATE / (pid + ".lock")), timeout=30):
        with tempfile.NamedTemporaryFile(
            dir=path.parent, suffix=".pdf", delete=False
        ) as tmp:
            target = Path(tmp.name)
        try:
            with path.open("rb") as source:
                reader = PdfReader(source)
                if reader.is_encrypted:
                    raise Problem(422, "请先解锁 PDF")
                writer = PdfWriter(reader, incremental=True)
                records = existing_marks(writer)
                results = []
                updated = []
                for change in changes:
                    mid, mark, expected = str(change.id), change.mark, change.revision
                    if mark and (
                        mark.id != change.id
                        or (not single and mark.revision != expected)
                    ):
                        raise Problem(422, "批注标识或版本不一致")
                    old = records.get(mid)
                    if single and not mark and not old:
                        return [{"deleted": mid}]
                    if old and create_once:
                        return [
                            {
                                k: v
                                for k, v in old.items()
                                if k not in ("refs", "segment")
                            }
                        ]
                    if single and old and mark and old["revision"] == expected + 1:
                        candidate = mark.model_dump(mode="json", exclude={"revision"})
                        if all(old.get(k) == v for k, v in candidate.items()):
                            return [
                                {
                                    **candidate,
                                    "revision": expected + 1,
                                    "margin": old.get("margin"),
                                }
                            ]
                    if (
                        old
                        and old["revision"] != expected
                        or not old
                        and (expected != 0 or not mark)
                    ):
                        raise Problem(409, "批注已在其他窗口更新，请重新选择")
                    if old:
                        for n, ref in old["refs"]:
                            pg = writer.pages[n]
                            pg[NameObject("/Annots")] = ArrayObject(
                                a for a in pg.annotations if a != ref
                            )
                    if not mark:
                        results.append({"deleted": mid})
                        continue
                    if any(seg.page > len(writer.pages) for seg in mark.segments):
                        raise Problem(422, "页码超出文献范围")
                    candidate = mark.model_dump(mode="json")
                    candidate["revision"] = expected + 1
                    results.append(candidate)
                    updated.append(candidate)
                place_missing(
                    path, [v for k, v in records.items() if k not in ids] + updated
                )
                for change, saved in zip(changes, results, strict=True):
                    if change.mark:
                        saved.setdefault("margin", None)
                        for index, segment in enumerate(change.mark.segments):
                            add_segment(
                                writer,
                                change.mark,
                                segment,
                                index,
                                saved["revision"],
                                saved["margin"],
                            )
                writer.write(target)
            backup = STATE / "originals" / (pid + ".pdf")
            if not backup.exists():
                backup.parent.mkdir(exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=backup.parent, delete=False) as f:
                    backup_tmp = Path(f.name)
                try:
                    shutil.copyfile(path, backup_tmp)
                    os.replace(backup_tmp, backup)
                finally:
                    backup_tmp.unlink(missing_ok=True)
            os.chmod(target, path.stat().st_mode & 0o777)
            with target.open("rb") as f:
                os.fsync(f.fileno())
            os.replace(target, path)
        except PdfReadError as exc:
            raise Problem(422, "此 PDF 无法安全写入批注") from exc
        finally:
            target.unlink(missing_ok=True)
    return results


def find_quote(pid, page_number, quote):
    with open_document(paper_path(pid)) as doc:
        if not 1 <= page_number <= len(doc):
            raise Problem(422, "页码无效")
        rects = quote_rects(doc, page_number - 1, quote)
        if not rects:
            raise Problem(422, "引文无法唯一定位，请缩短到可辨认的原句")
        return Segment(page=page_number, rects=rects)
