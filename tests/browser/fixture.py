"""An original two-column paper. All its text and artwork may be redistributed under MIT."""

import json
import sys
from pathlib import Path

from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen.canvas import Canvas

home = Path(sys.argv[1])
root = home / "library"
(root / "papers").mkdir(parents=True, exist_ok=True)
pdf = Canvas(str(root / "papers/1.pdf"), pagesize=(600, 495), invariant=1)
pdf.setTitle("Reading across columns")
pdf.setFillColorRGB(0.1, 0.22, 0.21)
pdf.setFont("Helvetica-Bold", 9)
pdf.drawString(34, 464, "FOLIO   /   READING NOTES")
pdf.setStrokeColorRGB(0.12, 0.4, 0.34)
pdf.line(34, 453, 566, 453)
pdf.setFont("Times-Bold", 28)
pdf.drawString(34, 410, "Reading across columns")
pdf.setFont("Times-Italic", 12)
pdf.drawString(
    35, 386, "A short guide to following evidence through a two-column paper"
)
pdf.setFillColorRGB(0.12, 0.13, 0.13)


def section(x, y, heading, paragraphs):
    pdf.setFont("Times-Bold", 15)
    pdf.drawString(x, y, heading)
    y -= 24
    pdf.setFont("Times-Roman", 11)
    for paragraph in paragraphs:
        for line in simpleSplit(paragraph, "Times-Roman", 11, 246):
            pdf.drawString(x, y, line)
            y -= 14
        y -= 10
    return y


section(
    34,
    342,
    "1    Reading order",
    [
        "A research paper often places two stories side by side. The reader follows each column from top to bottom before moving to the next.",
        "A figure caption can sit between two bodies of text. Selecting a rectangular area may capture unrelated labels or leave a paragraph unfinished.",
        "Keep the last sentence of the first column together with the first sentence of the next. Their connection gives the passage its meaning.",
    ],
)
section(
    316,
    342,
    "2    Evidence and notes",
    [
        "The next column continues the argument. Translate the whole passage so that the evidence stays in context.",
        "A note can point back to the same words after the document is closed. Saving its position in the PDF makes the note travel with the paper.",
        "A diagram can trace the path from a question to its evidence. Each step points back to a passage that the reader can inspect.",
    ],
)
# A justified paragraph whose citation changes font twice inside a single line.
for y, runs, target in [
    (
        112,
        [
            ("Measured advances ", "Times-Roman"),
            ("[7, 53]", "Times-Italic"),
            (" end here.", "Times-Roman"),
        ],
        245,
    ),
    (98, [("Aligned text ends at the column boundary.", "Times-Roman")], 246),
    (84, [("Partial last line.", "Times-Roman")], 74),
]:
    line = pdf.beginText(34, y)
    width = sum(stringWidth(text, face, 11) for text, face in runs)
    line.setHorizScale(100 * target / width)
    for text, face in runs:
        line.setFont(face, 11)
        line.textOut(text)
    pdf.drawText(line)
pdf.setFont("Helvetica", 8)
pdf.drawString(34, 59, "Figure 1. A caption outside the selected body text.")
pdf.line(34, 39, 566, 39)
pdf.setFillColorRGB(0.30, 0.33, 0.32)
pdf.drawString(34, 25, "Folio contributors   /   Original demonstration paper")
pdf.drawRightString(566, 25, "1")
pdf.save()
paper = dict(
    id="xlj-1",
    title="Reading across columns",
    authors="Folio contributors",
    venue="Reading Notes",
    year=2026,
    pages=1,
    sourceUrl="",
    pdfUrl="/local-library/papers/1.pdf",
    folder="Reading Notes",
    outline=[],
)
long_reference = {
    **paper,
    "id": "reference-long-title",
    "availability": "reference",
    "pdfUrl": "",
    "title": "Reading long bilingual titles in digital libraries: "
    + "MultilingualRetrieval" * 5,
    "translatedTitle": "多语言数字文献库中的信息检索与论文阅读体验："
    + "跨语言检索中的长标题排版与可读性研究" * 3,
    "folder": "Reading Notes / " + "ConferenceProceedings" * 7,
}
abstract_paper = {
    **paper,
    "id": "xlj-2",
    "title": "Index maintenance in streams",
    "pdfUrl": "/local-library/papers/2.pdf",
    "pages": 2,
}
pdf = Canvas(str(root / "papers/2.pdf"), pagesize=(600, 495), invariant=1)
pdf.drawString(34, 430, abstract_paper["title"])
pdf.drawString(34, 365, "Abstract")
pdf.drawString(34, 340, "Streams here are updates to a search index.")
pdf.drawString(34, 318, "We update the posting lists incrementally.")
pdf.drawString(34, 280, "1 Introduction")
pdf.drawString(316, 365, "Neighbouring column body.")
pdf.drawString(316, 340, "A comparison of implementation details.")
pdf.showPage()
# Two long runs bias a coarse gutter scan to x=312. The right-hand heading
# number starts at x=308.5, in its own PDF text object beside the left prose.
for i in range(16):
    y = 448 - 19 * i
    left = {
        4: "Start here with 2 controls.",
        5: "Check the observations.",
        6: "Finish with the results.",
        15: "Last line on the left.",
    }.get(i, "A measured line of text in the first column.")
    left_end = 312 if i < 2 else 293
    for x, end, words in [
        (64, left_end, left),
        (308.5, 538, "The right column continues here."),
    ]:
        if x > 300 and i < 2:
            continue
        if x > 300 and i == 5:
            pdf.setFont("Times-Bold", 11)
            pdf.drawString(x, y, "2")
            pdf.setFont("Helvetica-Bold", 11)
            pdf.drawString(x + 18, y, "Related Work")
            continue
        pdf.saveState()
        line = pdf.beginText(x, y)
        line.setFont("Times-Roman", 10)
        if x > 300 or i not in (4, 5, 6, 15):
            line.setHorizScale(100 * (end - x) / stringWidth(words, "Times-Roman", 10))
        line.textOut(words)
        pdf.drawText(line)
        pdf.restoreState()
pdf.save()
doi_reference = {
    **paper,
    "id": "reference-with-doi",
    "title": "Postings in context",
    "doi": "10.5555/folio-fixture",
    "pdfUrl": "",
    "availability": "reference",
}
(root / "catalog.json").write_text(
    json.dumps(
        {
            "folders": [paper["folder"], long_reference["folder"]],
            "papers": [paper, long_reference, abstract_paper, doi_reference],
        }
    ),
    encoding="utf-8",
)
