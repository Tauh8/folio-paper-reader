"""Optional offline text layer for scanned or outlined PDF pages."""

import os
import shutil
import subprocess
from io import BytesIO
from threading import BoundedSemaphore

from pdf_text import open_document

_slots = BoundedSemaphore(2)


def text_lines(tsv, width, height):
    """Return line boxes in display coordinates, splitting large column gaps."""
    lines = []
    for row in tsv.splitlines():
        fields = row.split("\t", 11)
        if len(fields) != 12 or fields[0] != "5" or not fields[11].strip():
            continue
        x, y, w, h = map(int, fields[6:10])
        if w <= 0 or h <= 0 or x < 0 or y < 0 or x + w > width or y + h > height:
            continue
        key, text = fields[2:5], fields[11].strip()
        if (
            lines
            and lines[-1][0] == key
            and x - lines[-1][4] < max(2 * h, width * 0.012)
        ):
            prev = lines[-1]
            prev[1] += " " + text
            prev[2] = min(prev[2], x)
            prev[3] = min(prev[3], y)
            prev[4] = max(prev[4], x + w)
            prev[5] = max(prev[5], y + h)
        else:
            lines.append([key, text, x, y, x + w, y + h])
    return [
        [text, left / width, top / height, right / width, bottom / height]
        for _, text, left, top, right, bottom in lines
    ]


def recognize_page(path, number):
    engine = shutil.which("tesseract")
    if not engine or number < 1:
        return []
    with _slots:
        # Release PDFium's shared lock before running recognition.
        with open_document(path) as doc:
            if number > len(doc):
                return []
            page = doc[number - 1]
            try:
                scale = min(3, 2600 / max(page.get_size()))
                bitmap = page.render(scale=scale, draw_annots=False)
                try:
                    buf = BytesIO()
                    image = bitmap.to_pil()
                    image.save(buf, format="PNG")
                    width, height = image.size
                finally:
                    bitmap.close()
            finally:
                page.close()
        try:
            result = subprocess.run(
                [engine, "stdin", "stdout", "tsv"],
                input=buf.getvalue(),
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=25,
                env={**os.environ, "OMP_THREAD_LIMIT": "1"},
                check=True,
            )
        except (OSError, subprocess.SubprocessError):
            return []
        return text_lines(result.stdout.decode("utf-8", "replace"), width, height)
