"""Original synthetic documents for the service tests."""

from io import BytesIO

from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen.canvas import Canvas


def sample_pdf(text, rotation=0, password=False):
    buffer = BytesIO()
    canvas = Canvas(buffer, pagesize=(400, 600), invariant=True)
    canvas.drawString(30, 560, text)
    canvas.save()
    writer = PdfWriter(clone_from=PdfReader(buffer))
    writer.pages[0].rotate(rotation)
    if password:
        writer.encrypt("locked", owner_password="owner")
    result = BytesIO()
    writer.write(result)
    return result.getvalue()
