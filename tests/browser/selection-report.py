"""Compare two unfiltered runs against their original manifests.

Usage: python selection-report.py REPORT.json MANIFEST BEFORE AFTER [MANIFEST BEFORE AFTER ...]
BEFORE and AFTER contain window.results or [window.results, window.discrepancies].
Never include copied text, debug excerpts or source documents in the report.
"""

import hashlib
import json
import sys
from collections import Counter
from pathlib import Path


def read_run(path, cases):
    data = json.loads(path.read_bytes())
    result = data[0] if isinstance(data, list) else data
    reports = result["reports"]
    keys = {(s["id"], s["page"], s["kind"], len(s["lines"])) for s in cases}
    actual = {(s["id"], s["page"], s["kind"], s["lines"]) for s in reports}
    if (
        not result["done"]
        or result["expected"] != len(cases)
        or len(reports) != len(cases)
        or keys != actual
        or len(actual) != len(cases)
        or len({(r["id"], r["page"]) for r in reports}) != len(cases)
    ):
        raise ValueError(f"{path}: missing, duplicate, or unexpected cases")
    if sum(bool(row["problems"]) for row in reports) != result["failures"]:
        raise ValueError(f"{path}: invalid failure count")
    fields = (
        "problems",
        "missing",
        "missingAnchors",
        "wrong",
        "bands",
        "anchors",
        "characters",
    )
    selected = {(r["id"], r["page"]): {k: r[k] for k in fields} for r in reports}
    probes = {(s["id"], s["page"]) for s in cases if "wordProbe" in s}
    for report in reports:
        key = (report["id"], report["page"])
        if key not in probes:
            continue
        issues = report.get("wordIssues")
        if (
            not isinstance(issues, list)
            or not all(isinstance(issue, str) for issue in issues)
            or bool(issues) != ("word" in report["problems"])
        ):
            raise ValueError(f"{path}: missing or inconsistent word checks for {key}")
        selected[key]["wordIssues"] = issues
    if "physical" in result:
        samples = result["physical"]
        measured = {(s["id"], s["page"], s["kind"], s["lines"]) for s in samples}
        if measured != keys or len(samples) != len(keys):
            raise ValueError(f"{path}: incomplete or duplicate pixel checks")
        for sample in samples:
            gaps = sample["missing"]
            if not isinstance(gaps, list) or any(
                type(row) is not int or not 1 <= row <= sample["lines"] for row in gaps
            ):
                raise ValueError(f"{path}: invalid line in pixel checks")
            row = selected[sample["id"], sample["page"]]
            row["pixelGaps"] = gaps
            if gaps:
                row["problems"].append("missing-pixels")
            if "mouse" in sample:
                mouse = sample["mouse"]
                if (
                    not isinstance(mouse, list)
                    or len(mouse) != 2
                    or not all(isinstance(direction, list) for direction in mouse)
                ):
                    raise ValueError(f"{path}: invalid AppKit results")
                row["mouse"] = mouse
                if any(mouse):
                    row["problems"].append("native-drag")
    return selected


def isolated_middle_loss(row, version):
    result = row[version]
    missing = result["missing"]
    return (
        len(missing) == 1
        and missing == result["missingAnchors"]
        and 1 < missing[0] < len(row["boxes"])
    )


def summary(rows):
    old = [r["before"]["problems"] for r in rows]
    new = [r["after"]["problems"] for r in rows]
    stats = dict(
        selections=len(rows),
        pdfs=len({r["sha256"] for r in rows}),
        lines=sum(len(r["boxes"]) for r in rows),
        failedBefore=sum(map(bool, old)),
        failedAfter=sum(map(bool, new)),
        isolatedMiddleBefore=sum(isolated_middle_loss(r, "before") for r in rows),
        isolatedMiddleAfter=sum(isolated_middle_loss(r, "after") for r in rows),
        resolved=sum(bool(a) and not b for a, b in zip(old, new, strict=True)),
        regressions=sum(not a and bool(b) for a, b in zip(old, new, strict=True)),
        before=Counter(p for problems in old for p in problems),
        after=Counter(p for problems in new for p in problems),
    )
    probes = [r for r in rows if "wordProbe" in r]
    if probes:
        stats["wordChecks"] = dict(
            targets=len(probes),
            failedBefore=sum(bool(r["before"]["wordIssues"]) for r in probes),
            failedAfter=sum(bool(r["after"]["wordIssues"]) for r in probes),
        )
    return stats


def export(path, *paths):
    if not paths or len(paths) % 3:
        raise ValueError(__doc__)
    records = []
    distinct = {}
    scans = []
    for manifest, baseline, candidate in zip(
        paths[::3], paths[1::3], paths[2::3], strict=True
    ):
        raw = manifest.read_bytes()
        doc = json.loads(raw)
        scans.append(
            dict(manifest=hashlib.sha256(raw).hexdigest(), discovery=doc.get("stats"))
        )
        cases = doc["cases"]
        old, new = (read_run(run, cases) for run in (baseline, candidate))
        for case in cases:
            pid = case["id"]
            page = case["page"]
            key = pid, page
            first, last = case["lines"][0], case["lines"][-1]
            margin = case["margin"]
            boxes = [r[:4] for r in case["lines"]]
            field = dict(
                id=pid,
                page=page,
                sha256=case["sha256"],
                kind=case["kind"],
                size=[case["width"], case["height"]],
                start=[first[0] - margin[0] * first[3], first[1] - 0.34 * first[3]],
                end=[last[2] + margin[1] * last[3], last[1] - 0.34 * last[3]],
                boxes=boxes,
                before=old[key],
                after=new[key],
            )
            selection = (field["sha256"], page, tuple(tuple(r) for r in boxes))
            if "wordProbe" in case:
                # Export only coordinates, never the original word.
                probe = case["wordProbe"]
                field["wordProbe"] = {
                    k: probe[k]
                    for k in ("line", "start", "end", "innerStart", "innerEnd", "y")
                }
                selection += tuple(field["wordProbe"].values())
            if selection in distinct:
                field["duplicateOf"] = distinct[selection]["id"]
            else:
                distinct[selection] = field
            records.append(field)
    unique = list(distinct.values())
    kinds = sorted({r["kind"] for r in unique})
    results = dict(
        units="PDF points from top left; boxes = [left, baseline, right, font size]",
        manifests=scans,
        runs=summary(records),
        distinct=summary(unique),
        categories={
            kind: summary([r for r in unique if r["kind"] == kind]) for kind in kinds
        },
        records=records,
    )
    path.write_text(
        json.dumps(results, ensure_ascii=False, separators=(",", ":")) + "\n"
    )
    print(json.dumps(results["distinct"], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    export(*map(Path, sys.argv[1:]))
