"""Discover real paragraph selections from PDFium independently of the viewer.

Usage: python selection-reference.py LIBRARY work/selection-rows.jsonl.gz [--all-pages]
The private intermediate contains text. Keep it out of version control.
"""

import ctypes
import gzip
import hashlib
import json
import math
import os
import re
import sys
import unicodedata
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from statistics import median

import pypdfium2 as pdfium
import pypdfium2.raw as pdf
from pypdf import PdfReader


def ligature_names(path, number):
    # Subset fonts can put "fi" in e.g. code 27 or 34. Read only explicit
    # glyph names from this page's Encoding, never guess from the word.
    fonts = PdfReader(path).pages[number - 1]["/Resources"].get("/Font", {})
    names = defaultdict(set)
    for ref in (fonts.get_object() if fonts else {}).values():
        font = ref.get_object()
        name = str(font.get("/BaseFont", "")).lstrip("/").split("+")[-1]
        enc = font.get("/Encoding")
        if not enc or not isinstance(enc.get_object(), dict):
            continue
        code = 0
        for glyph in enc.get_object().get("/Differences", []):
            if isinstance(glyph, int):
                code = glyph
                continue
            if re.fullmatch(r"/f(?:_f)?_[fil]", glyph):
                widths = font["/Widths"] if "/Widths" in font else []
                index = code - font.get("/FirstChar", 0)
                width = widths[index] if 0 <= index < len(widths) else None
                names[code, name].add((glyph[1:].replace("_", ""), width))
            code += 1
    return {
        key: next(iter(values)) for key, values in names.items() if len(values) == 1
    }


def glyphs(page, t, names=None):
    # Use glyph origins, not PDF.js span order, selection bands or layout boxes.
    left, _, _, top = page.get_bbox()
    width, height = page.get_size()
    if page.get_rotation() or width < 50 or height < 50:
        return []
    if t.count_chars() > 35000:
        return []
    x, y = ctypes.c_double(), ctypes.c_double()
    px, py = ctypes.byref(x), ctypes.byref(y)
    codes = {code for code, name in names or {}}
    font = ctypes.create_string_buffer(256)
    flags = ctypes.c_int()
    for i in range(t.count_chars()):
        code = pdf.FPDFText_GetUnicode(t, i)
        c = "-" if code == 2 else chr(code)
        if code in codes and pdf.FPDFText_GetFontInfo(
            t, i, font, len(font), ctypes.byref(flags)
        ):
            name = font.value.decode(errors="replace").split("+")[-1]
            if (code, name) in names:
                value, advance = names[code, name]
                # Two different subset fonts can expose the same name. If
                # Unicode looks valid, check the actual font's advance too.
                obj = pdf.FPDFText_GetTextObject(t, i)
                measured = ctypes.c_float()
                if pdf.FPDFText_HasUnicodeMapError(t, i) or (
                    obj
                    and advance
                    and pdf.FPDFFont_GetGlyphWidth(
                        pdf.FPDFTextObj_GetFont(obj), code, 1000, ctypes.byref(measured)
                    )
                    and abs(measured.value - advance) < 1
                ):
                    c = value
        if c.isspace() or ord(c[0]) < 32:
            continue
        if not pdf.FPDFText_GetCharOrigin(t, i, px, py):
            continue
        h = pdf.FPDFText_GetFontSize(t, i)
        if not (2 < h < 40):
            continue
        u, v = x.value - left, top - y.value
        if not (0 <= u <= width and 0.045 * height < v < 0.95 * height):
            continue
        yield u, v, h, i, c


def characters(g):
    # PDFium emits UTF-16 code units and may retain ligature glyphs.
    chars = "".join(a[4] for a in g)
    chars = chars.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return unicodedata.normalize("NFKC", chars)


def read_rows(page):
    left = page.get_bbox()[0]
    width = page.get_width()
    t = page.get_textpage()
    baselines = defaultdict(list)
    for entry in glyphs(page, t):
        baselines[round(entry[1] * 2) / 2].append(entry)
    rows = []
    for entries in baselines.values():
        if len(entries) < 6:
            continue
        entries.sort()
        size = median(a[2] for a in entries)
        if not 6 <= size <= 17:
            continue
        groups = []
        for item in entries:
            if not groups or item[0] - groups[-1][-1][0] > 1.55 * size:
                groups.append([])
            groups[-1].append(item)
        for g in groups:
            if len(g) < 6:
                continue
            chars = characters(g)
            if not re.search("[A-Za-z]{3}", chars):
                continue
            x0, y0 = g[0][:2]
            x1 = t.get_charbox(g[-1][3])[2] - left
            if not x0 < x1 <= width or not math.isfinite(x1):
                continue
            if len(chars) < 8 or x1 - x0 < width * 0.055:
                continue
            rows.append([round(n, 3) for n in (x0, y0, x1, size)] + [chars])
    return sorted(rows, key=lambda r: (r[1], r[0]))


def pdf_path(library, pid):
    if not re.fullmatch(r"[\w-]+", pid):
        raise ValueError("Invalid PDF identifier")
    if re.fullmatch(r"xlj-\d+", pid):
        return library / "papers" / (pid[4:] + ".pdf")
    return library / "uploads" / (pid + ".pdf")


def script_order(glyphs, y, h):
    # Treat a multi-character superscript as one run (two overlapping
    # scripts sorted one character at a time interleave their words).
    runs = []
    by_level = {}
    stream = sorted(g[3] for g in glyphs)
    previous = dict(zip(stream[1:], stream, strict=False))
    for g in glyphs:
        key = round((g[1] - y) * 4)
        run = by_level.get(key)
        if (
            abs(g[1] - y) < 0.35
            or not run
            or g[0] - run[-1][0] > h * 0.8
            or previous.get(g[3]) != run[-1][3]
        ):
            run = by_level[key] = []
            runs.append(run)
        run.append(g)
    # Overlapping numerator and denominator are separate runs in the
    # content stream; preserve that order instead of interleaving by x.
    for i in range(1, len(runs)):
        a, b = runs[i - 1 : i + 1]
        if (
            a[-1][0] - b[0][0] > 1.2 * h
            and b[-1][0] - b[0][0] > 1.2 * h
            and a[0][1] > y > b[0][1]
            and b[0][3] < a[0][3]
        ):
            runs[i - 1 : i + 1] = [b, a]
    return [g for run in runs for g in run]


def add_scripts(job):
    library, case = job
    path = pdf_path(library, case["id"])
    if not path.is_file() or path.is_symlink():
        raise ValueError("Invalid PDF")
    with path.open("rb") as stream:
        case["sha256"] = hashlib.file_digest(stream, "sha256").hexdigest()
    with pdfium.PdfDocument(path) as doc:
        page = doc[case["page"] - 1]
        t = page.get_textpage()
        names = ligature_names(path, case["page"])
        chars = sorted(glyphs(page, t, names), key=lambda v: (v[0], v[3]))
        lines = case["lines"]
        left = min(row[0] for row in lines)
        right = max(row[2] for row in lines)
        for i, row in enumerate(lines):
            x, y, r, h, text = row
            # A large inline formula splits a discovery baseline in two.
            # Keep gesture endpoints frozen, recover both sides of the gap.
            lo = x - 0.04 * h if i == 0 else left - 0.32 * h
            hi = r + case["margin"][1] * h if i == len(lines) - 1 else right + 0.32 * h
            top = (
                max(y - 0.79 * h, (lines[i - 1][1] + y) / 2 - 0.15 * h)
                if i
                else y - 0.6 * h
            )
            bottom = (
                min(y + 0.47 * h, (lines[i + 1][1] + y) / 2 - 0.15 * h)
                if i + 1 < len(lines)
                else y + 0.47 * h
            )
            within = [g for g in chars if lo <= g[0] <= hi and top <= g[1] < bottom]
            if i == len(lines) - 1:
                # A trailing script can begin before the release point but
                # still be on the far side of the caret. Use the midpoint
                # of its PDFium glyph, including both UTF-16 code units.
                def selected(g):
                    if g[0] < r - h:
                        return True
                    start, _, end, _ = t.get_charbox(g[3], loose=True)
                    return (start + end) / 2 - page.get_bbox()[0] <= hi

                within = [g for g in within if selected(g)]
            row[4] = characters(script_order(within, y, h))
            row.extend(
                [
                    min(x, within[0][0]),
                    max(r, t.get_charbox(within[-1][3])[2] - page.get_bbox()[0]),
                ]
            )
    return case


def enrich(library, source, target):
    # The discovery pass grouped only body baselines. Recover raised / lowered
    # glyphs within the fixed lines without changing any gesture coordinates.
    data = json.loads(source.read_bytes())
    os.umask(0o077)
    with ProcessPoolExecutor(max_workers=3) as pool:
        data["cases"] = list(
            pool.map(add_scripts, [(library, c) for c in data["cases"]], chunksize=4)
        )
    hashes = {c["sha256"] for c in data["cases"]}
    print("Unique PDF hashes", len(hashes))
    target.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))


def inspect(job):
    path, pid, venue, all_pages = job
    try:
        with pdfium.PdfDocument(path) as doc:
            n = len(doc)
            pages = (
                range(1, n + 1)
                if all_pages or pid.startswith("xlj-")
                else sorted({1, min(2, n), max(1, n // 2)})
            )
            picked = []
            for i in pages:
                page = doc[i - 1]
                rows = read_rows(page)
                picked.append([i, *page.get_size(), rows])
                page.close()
            return [pid, venue, n, picked]
    except Exception as e:
        return [pid, venue, 0, [], str(e)[:100]]


def run(library, target, all_pages=False):
    docs = json.loads((library / "catalog.json").read_bytes())["papers"]
    jobs = []
    for info in docs:
        pid = info["id"]
        if not re.fullmatch(r"[\w-]+", pid):
            continue
        path = pdf_path(library, pid)
        if path.is_file() and not path.is_symlink():
            jobs.append((path, pid, info.get("venue", ""), all_pages))
    jobs.sort(key=lambda j: hashlib.sha256(j[1].encode()).digest())
    print("PDFs", len(jobs), flush=True)
    os.umask(0o077)
    with (
        gzip.open(target, "xt", compresslevel=2) as out,
        ProcessPoolExecutor(max_workers=3) as pool,
    ):
        for i, doc in enumerate(pool.map(inspect, jobs, chunksize=3), 1):
            out.write(json.dumps(doc, separators=(",", ":")) + "\n")
            if i % 100 == 0:
                out.flush()
                print("Scanned", i, flush=True)
        print("Done", len(jobs))


def word_target(job):
    library, case, line = job
    path = pdf_path(library, case["id"])
    if not path.is_file() or path.is_symlink():
        raise ValueError("Invalid PDF")
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != case["sha256"]:
            raise ValueError("Source PDF changed")
    with pdfium.PdfDocument(path) as doc:
        page = doc[case["page"] - 1]
        text = page.get_textpage()
        # Keep PDFium indices intact even if other rows contain surrogate pairs.
        s = "".join(
            chr(pdf.FPDFText_GetUnicode(text, i)) for i in range(text.count_chars())
        )
        left, _, _, top = page.get_bbox()
        a, y, b, h = case["lines"][line - 1][:4]
        candidates = []
        for match in re.finditer(r"(?<![\w\-’'])\b[a-zA-Z]{4,}\b(?![\w\-’'])", s):
            x0, t, _, _ = text.get_charbox(match.start(), loose=True)
            if not (
                top - y - h * 0.6 < t < top - y + h * 0.25 and a - 1 < x0 - left < b
            ):
                continue
            _, t2, x3, _ = text.get_charbox(match.end() - 1, loose=True)
            if not (
                abs(t2 - t) < 0.4
                and x0 + h < x3
                and x3 - left <= b + 1.5
                and x3 - x0 < h * len(match.group())
            ):
                continue
            candidates.append((match.group(), match.start(), x0 - left, x3 - left))
        if not candidates:
            return None
        # Prefer a longer body word over the label introducing a figure.
        candidates.sort(
            key=lambda w: (
                w[0].lower() in {"figure", "table", "figures", "tables"},
                -len(w[0]),
            )
        )
        if case["kind"] == "reported":
            candidates.sort(key=lambda w: w[0] != "designed")
        word, pos, start, end = candidates[0]
        case["wordProbe"] = dict(
            line=line,
            word=word,
            y=y - 0.34 * h,
            start=start,
            end=end,
            innerStart=text.get_charbox(pos + 1, loose=True)[0] - left,
            innerEnd=text.get_charbox(pos + len(word) - 2, loose=True)[2] - left,
        )
        return case


def words(library, target, first, second, *manifests):
    def row_key(r):
        return (r["id"], r["page"], r["kind"], r["sha256"])

    def missing(report):
        selected = {}
        for r in json.loads(report.read_bytes())["records"]:
            before = r["before"]
            gaps = before["missing"]
            if "duplicateOf" in r:
                continue
            if r["kind"] == "reported":
                selected[row_key(r)] = 8
            elif (
                len(gaps) == 1
                and gaps == before["missingAnchors"] == before["wrong"]
                and 1 < gaps[0] < len(r["boxes"])
            ):
                selected[row_key(r)] = gaps[0]
        return selected

    # Reuse the same fixed positions for both releases and all subsequent runs.
    wanted = dict(missing(first).items() & missing(second).items())
    jobs = []
    for manifest in manifests:
        for case in json.loads(manifest.read_bytes())["cases"]:
            if (line := wanted.pop(row_key(case), None)) is not None:
                jobs.append((library, case, line))
    if wanted or not jobs:
        raise ValueError("No matched cases or incomplete set of manifests")
    os.umask(0o077)
    with ProcessPoolExecutor(max_workers=3) as pool:
        cases = [r for r in pool.map(word_target, jobs, chunksize=4) if r is not None]
    with target.open("x") as out:
        json.dump({"cases": cases}, out, separators=(",", ":"))
    print("Word checks", len(cases), "of", len(jobs))


if __name__ == "__main__":
    if len(sys.argv) >= 7 and sys.argv[2] == "--words":
        words(Path(sys.argv[1]), *map(Path, sys.argv[3:]))
    elif len(sys.argv) == 4 and sys.argv[3] == "--all-pages":
        run(Path(sys.argv[1]), Path(sys.argv[2]), True)
    elif len(sys.argv) == 4:
        enrich(*map(Path, sys.argv[1:]))
    else:
        run(Path(sys.argv[1]), Path(sys.argv[2]))
