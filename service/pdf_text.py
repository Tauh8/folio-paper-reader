"""Read text and locate unique quotes with PDFium. Its native calls are serialized."""

import unicodedata
from contextlib import contextmanager
from threading import RLock

import pypdfium2 as pdfium
import pypdfium2.raw as raw

from pdf_geometry import PageSpace

_native = RLock()


@contextmanager
def open_document(path):
    with _native, pdfium.PdfDocument(path) as doc:
        yield doc


def page_text(doc, index):
    page = doc[index]
    try:
        text = page.get_textpage()
        try:
            return text.get_text_bounded()
        finally:
            text.close()
    finally:
        page.close()


def normalize(text):
    # PDFium represents a discretionary line-end hyphen as U+0002 in some fonts.
    return "".join(
        c
        for c in unicodedata.normalize("NFKC", text).casefold()
        if not c.isspace() and c not in "-\u00ad\x02"
    )


def quote_rects(doc, index, quote):
    """Use PDFium character indices throughout, including for ligatures and synthetic breaks."""
    page = doc[index]
    try:
        text = page.get_textpage()
        try:
            chars = []
            offsets = []
            for i in range(text.count_chars()):
                value = normalize(chr(raw.FPDFText_GetUnicode(text, i)))
                chars.append(value)
                offsets.extend([i] * len(value))
            haystack, needle = "".join(chars), normalize(quote)
            start = haystack.find(needle)
            if not needle or start < 0 or haystack.find(needle, start + 1) >= 0:
                return []
            first, last = offsets[start], offsets[start + len(needle) - 1]
            space = PageSpace(*page.get_bbox(), page.get_rotation())
            rects = []
            for i in range(text.count_rects(first, last - first + 1)):
                left, b, r, t = text.get_rect(i)
                x, y = space.normalized(left, b)
                u, v = space.normalized(r, t)
                box = [
                    max(0, min(x, u)),
                    max(0, min(y, v)),
                    min(1, max(x, u)),
                    min(1, max(y, v)),
                ]
                if box[0] < box[2] and box[1] < box[3]:
                    rects.append(box)
            return rects
        finally:
            text.close()
    finally:
        page.close()
