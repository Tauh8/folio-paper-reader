"""Freeze distinct real selections and coordinates before running the viewer.

    python selection-cases.py work/selection-rows.jsonl.gz work/cases.json [prior.json ...]

The private manifest is solely for the local test server. Export only case IDs,
row coordinates, evidence categories and results when sharing a test report.
"""

import collections
import gzip
import json
import os
import re
import sys


def candidates(pid, page, width, height, rows):
    left, right = {1: [], 2: [], 0: []}, []
    for row in rows:
        x, y, r, h, text = row
        if len(text) < 8 or not 7.7 <= h <= 13.5 or "\ufffd" in text:
            continue
        if not 0.078 * height < y < 0.912 * height:
            continue
        if re.search(
            r"(?:https?://|www\.|(?:LICENSE|Permissionto|PVLDB|ACMReference)|@)",
            text,
            re.I,
        ):
            continue
        if not re.match(r"^[A-Za-z]{2}", text) or not re.search("[A-Za-z]{5}", text):
            continue
        if len(re.findall("[A-Za-z]", text)) < len(text) * 0.71:
            continue
        if re.match(r"^(?:fig(?:ure)?\.?|table)[0-9]+[:：]", text, re.I):
            continue
        col = 1 if r < width * 0.499 else 2 if x > width * 0.50 else 0
        if col == 1 and x > 0.26 * width:
            continue
        if col == 2 and x > 0.66 * width:
            continue
        left[col].append(row)
        right.append(row)
    if page == 1 and any("designedwithGPU" in line[4] for line in rows):
        # Reported abstract. Boundaries belong to PDFium and are independent
        # of how the viewer labels or filters the lines.
        selection = [row for row in rows if row[0] < width / 2 and 245 < row[1] < 488]
        if len(selection) == 23 and "designedwithGPU" in selection[7][4]:
            yield "reported", 100, selection, (0.24, 0.3)
            return
    for col, lines in left.items():
        for i, last in enumerate(lines):
            x, y, r, h, text = last
            block = [last]
            for prev in reversed(lines[max(0, i - 13) : i]):
                u, v, b, f, t = prev
                dy = (block[0][1] - v) / f
                if not (
                    0.96 < dy < 1.57 and abs(x - u) < 2.25 * h and abs(f - h) < 0.46
                ):
                    break
                if b - u < (0.42 if col == 0 else 0.26) * width:
                    break
                if len(t) < 30:
                    break
                block.insert(0, prev)
            if len(block) < 4:
                continue

            # Discard partial rows whose prose continues on the same
            # baseline beyond a gap (e.g. equations and figure panels).
            def other_on_line(line):
                a, y, b, f, _ = line
                return any(
                    abs(yy - y) < 0.48 * f
                    and (0 < aa - b < 1.3 * f or 0 < a - bb < 1.3 * f)
                    for aa, yy, bb, _, _ in rows
                )

            if other_on_line(last) or other_on_line(block[0]):
                continue
            x0, y0, _, _, _ = block[0]
            span = max(row[2] for row in block[:-1])
            gap = span - r
            # Only count an overshoot where no printing is present nearby.
            if (
                gap > 4.2 * h
                and re.search(r'[.!?][)”"]?$', text)
                and len(text) > 10
                and not any(
                    abs(yy - y) < h * 0.55 and r < aa < span + 0.5 * h
                    for aa, yy, _, _, _ in rows
                )
            ):
                yield "short-tail", len(block) + min(gap / h, 10), block, (0.22, 1.85)
            if gap > 1.2 * h:
                continue
            for k, row in enumerate(block[1:-1], 1):
                if re.match(
                    r"^(?:Fig(?:ure)?\.?|Table)[0-9IVX]+\.", row[4]
                ) and not re.search(r"[.!?:]$", block[k - 1][4]):
                    yield "inline-reference", len(block), block, (0.22, 0.32)
            indent = x0 - min(row[0] for row in block[1:])
            if indent > 0.79 * h and indent < 2 * h:
                yield "indent", len(block) + indent / h, block, (1.64, 0.3)
            if col:
                opposite = [
                    t
                    for a, v, b, f, t in rows
                    if y0 <= v <= y
                    and (
                        (a > width * 0.51 and col == 1)
                        or (b < width * 0.49 and col == 2)
                    )
                ]
                if any(
                    re.match(r"^(?:Fig(?:ure)?\.?|Table)[0-9]", t) for t in opposite
                ):
                    yield "beside-figure", len(block), block, (0.3, 0.35)
                if page == 1 and len(block) >= 8:
                    yield "two-column-first-page", len(block), block, (0.28, 0.4)
            math = sum(bool(re.search("[Α-ω∈∉⊂≤≥±≈∪∩∑∏∞]", t)) for *_, t in block)
            if math:
                yield "inline-math", len(block) + 3 * math, block, (0.28, 0.4)
            hyphens = sum(t.endswith("-") for *_, t in block[:-1])
            if hyphens >= 3:
                yield "hyphenation", len(block) + 3 * hyphens, block, (0.28, 0.4)
            if (y - y0) / (h * (len(block) - 1)) < 1.135 and len(block) >= 6:
                yield "tight-leading", len(block), block, (0.28, 0.4)


def continuations(pid, page, width, height, rows):
    # A stricter second pass for line omissions in the middle of prose.
    # No overshoot. Require a normal line directly on each side of the
    # reference, with a common left edge, font size and leading.
    for mid in rows:
        x, y, r, h, text = mid
        if not (0.08 * height < y < 0.91 * height and 7.7 <= h <= 13.5):
            continue
        if not re.match(r"^(?:Fig(?:ure)?\.?|Table)[0-9IVX]+\.", text):
            continue
        if not re.search("[A-Za-z]{4}", text) or r - x < 0.23 * width:
            continue
        neighbors = [
            row
            for row in rows
            if abs(row[1] - y) < 1.66 * h
            and abs(row[0] - x) < 2.1 * h
            and abs(row[3] - h) < 0.45
        ]
        if len(neighbors) != 3 or neighbors[1] != mid:
            continue
        before, _, after = neighbors
        dy = y - before[1]
        if not (0.98 * h < dy < 1.62 * h and abs(after[1] - y - dy) < 0.18 * h):
            continue
        if not (
            before[2] - before[0] > 0.24 * width and after[2] - after[0] > 0.19 * width
        ):
            continue
        if abs(before[2] - r) > h * 1.65 or after[2] > r + h * 1.65:
            continue
        if not re.search(r"[a-z,)（(]$", before[4]) or re.search(
            r"[.!?:][)”’]?$", before[4]
        ):
            continue
        if not all(
            re.match(r"[A-Za-z]{2}", row[4]) and re.search("[a-z]{4}", row[4])
            for row in (before, after)
        ):
            continue
        if any(
            abs(v - yy) < h * 0.45 and (0 < a - bb < 1.55 * h or 0 < aa - b < 1.55 * h)
            for a, v, b, _, _ in neighbors
            for aa, yy, bb, _, _ in rows
        ):
            continue
        yield (
            "interior-reference",
            sum(len(line[4]) for line in neighbors),
            neighbors,
            (0.15, 0.18),
        )


def select(source, target, *existing):
    pools = collections.defaultdict(dict)
    stats = collections.Counter()
    used_pages = set()
    for prior in existing:
        with open(prior) as f:
            used_pages.update((r["id"], r["page"]) for r in json.load(f)["cases"])
    discover = continuations if existing else candidates
    for line in gzip.open(source):
        pid, venue, n, pages, *errors = json.loads(line)
        stats["documents"] += 1
        stats["pagesScanned"] += len(pages)
        stats["failures"] += bool(errors)
        for page, w, h, rows in pages:
            stats["rows"] += len(rows)
            if (pid, page) in used_pages:
                continue
            for kind, score, block, margin in discover(pid, page, w, h, rows):
                stats["candidates"] += 1
                old = pools[kind].get(pid)
                if old and old[0] >= score:
                    continue
                pools[kind][pid] = (
                    score,
                    dict(
                        id=pid,
                        venue=venue,
                        page=page,
                        width=w,
                        height=h,
                        kind=kind,
                        lines=block,
                        margin=margin,
                    ),
                )
    print(stats)
    cases, used = [], set()
    quotas = dict(
        reported=1,
        **{
            "inline-reference": 80,
            "short-tail": 335,
            "indent": 70,
            "beside-figure": 55,
            "inline-math": 65,
            "hyphenation": 60,
            "tight-leading": 55,
            "two-column-first-page": 60,
        },
    )
    if existing:
        quotas = {"interior-reference": len(pools["interior-reference"])}
    for kind, count in quotas.items():
        pool = pools[kind]
        group = [item for pid, (_, item) in pool.items() if pid not in used][:count]
        print(kind, len(pool), len(group))
        cases.extend(group)
        used.update(item["id"] for item in group)
    print("Total", len(cases))
    os.umask(0o077)
    with open(target, "w") as out:
        json.dump(
            dict(stats=stats, cases=cases),
            out,
            ensure_ascii=False,
            separators=(",", ":"),
        )


if __name__ == "__main__":
    select(*sys.argv[1:])
