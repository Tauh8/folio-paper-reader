"""Precompute layout regions for a local PDF library using PP-DocLayout-S."""
import argparse
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
import pypdfium2 as pdfium
from PIL import Image


def run(library, model):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 3
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    destination = library / "layout-v1"
    destination.mkdir(exist_ok=True)
    papers = sorted((library / "papers").glob("*.pdf"))
    mean = np.array([.485, .456, .406], dtype=np.float32)
    std = np.array([.229, .224, .225], dtype=np.float32)
    for paper in papers:
        target = destination / (paper.stem + ".json")
        if target.exists():
            continue
        result = []
        with pdfium.PdfDocument(paper) as doc:
            for page in doc:
                try:
                    bitmap = page.render(scale=1.25)
                    img = bitmap.to_pil().convert("RGB").resize((480, 480), Image.Resampling.BILINEAR)
                    bitmap.close()
                    pixels = (np.asarray(img, dtype=np.float32) / 255 - mean) / std
                    boxes, count = session.run(None, {"image": pixels.transpose(2, 0, 1)[None],
                                                      "scale_factor": np.ones((1,2), dtype=np.float32)})
                    result.append([[int(label), round(float(score), 3),
                                    *[round(float(v) / 480, 5) for v in coords]]
                                   for label, score, *coords in boxes[:int(count.flat[0])] if score >= .32])
                finally:
                    page.close()
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps(result, separators=(",", ":")))
        tmp.replace(target)
        print(paper.stem, len(result), flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("library", type=Path)
    parser.add_argument("--model", type=Path, default=Path(__file__).resolve().parents[1] / "vendor/layout/pp_doclayout_s.onnx")
    args = parser.parse_args()
    run(args.library, args.model)
