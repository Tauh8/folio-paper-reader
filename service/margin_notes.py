"""Place short notes in clear space at the outside edge of their first page."""

from math import dist

from pypdfium2 import PdfiumError

from pdf_annotations import note_lines
from pdf_geometry import PageSpace
from pdf_text import open_document


def short_note(text, explicit=False):
    return (
        bool(text.strip())
        and len(text.strip()) <= (112 if explicit else 40)
        and len(text.strip().splitlines()) == 1
    )


def page_geometry(doc, index):
    page = doc[index]
    try:
        space = PageSpace(*page.get_bbox(), page.get_rotation())
        width = dist(space.point(0, 0), space.point(1, 0))
        height = dist(space.point(0, 0), space.point(0, 1))
        occupied = []
        for obj in page.get_objects(max_depth=1):
            left, b, r, t = obj.get_bounds()
            x, y = space.normalized(left, b)
            u, v = space.normalized(r, t)
            occupied.append((min(x, u), min(y, v), max(x, u), max(y, v)))
        return width, height, occupied
    finally:
        page.close()


def locate(text, anchor, geometry, explicit=False):
    width, height, occupied = geometry
    font = 7.5
    left_side = (anchor[0] + anchor[2]) / 2 <= 0.5
    pad = 3 / width
    for delta in (0, 10, -10, 22, -22, 36, -36):
        for pts in (56, 44, 33, 23):
            w = min(pts / width, 0.13)
            if w * width < font + 2:
                continue
            lines = note_lines(text.strip(), w * width - 2, font)
            if not lines or len(lines) > (16 if explicit else 6):
                continue
            h = len(lines) * font * 1.32 / height
            if h + 6 / height > 1:
                continue
            x = pad if left_side else 1 - pad - w
            y = max(3 / height, min(1 - h - 3 / height, anchor[1] + delta / height))
            if any(
                x < r + pad
                and x + w > left - pad
                and y < b + 2 / height
                and y + h > t - 2 / height
                for left, t, r, b in occupied
            ):
                continue
            rect = [x, y, x + w, y + h]
            return {"rect": rect, "lines": lines, "font": font / width}
    return None


def place_missing(path, marks):
    """New notes and pre-margin Folio files share the same layout rules."""
    pending = [
        m
        for m in marks
        if m["kind"] in ("highlight", "strike", "underline")
        and m.get("placement") != "pin"
        and "margin" not in m
        and short_note(m["text"], m.get("placement") == "margin")
    ]
    if not pending:
        return
    with open_document(path) as doc:
        geometries = {}
        for mark in pending:
            seg = mark["segments"][0]
            page = seg["page"]
            if not 1 <= page <= len(doc):
                continue
            if page not in geometries:
                try:
                    geometry = page_geometry(doc, page - 1)
                except PdfiumError:
                    # Some PDFs have objects without a bounding box. Keep the pin.
                    mark["margin"] = None
                    continue
                occupied = geometry[2]
                for other in marks:
                    if other.get("margin") and other["margin"]["page"] == page:
                        occupied.append(other["margin"]["rect"])
                    for part in other["segments"]:
                        if part["page"] == page:
                            occupied.extend(part["rects"])
                            points = part.get("points", [])
                            if points:
                                xs, ys = zip(*points)
                                occupied.append((min(xs), min(ys), max(xs), max(ys)))
                geometries[page] = geometry
            geometry = geometries[page]
            mark["margin"] = locate(
                mark["text"],
                seg["rects"][0],
                geometry,
                mark.get("placement") == "margin",
            )
            if mark["margin"]:
                mark["margin"]["page"] = page
                geometry[2].append(mark["margin"]["rect"])
