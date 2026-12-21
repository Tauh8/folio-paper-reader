"""Synthesizes a multi-resolution Windows Folio.ico from Folio's official emblem."""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw


def cubic(p0, p1, p2, p3, steps=28):
    pts = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def trace_polygon(ops):
    pts = []
    cur = (0.0, 0.0)
    for op in ops:
        kind = op[0]
        if kind == "M":
            cur = op[1]
            pts.append(cur)
        elif kind == "L":
            cur = op[1]
            pts.append(cur)
        elif kind == "C":
            pts.extend(cubic(cur, op[1], op[2], op[3]))
            cur = op[3]
    return pts


def map_points(pts, size):
    # Map viewBox="3 1 59 61" onto a centered rounded tile inside `size x size`.
    pad = size * 0.165
    inner = size - 2 * pad
    scale = inner / 61.0
    ox = pad + (inner - 59.0 * scale) / 2.0 - 3.0 * scale
    oy = pad - 1.0 * scale
    return [(ox + x * scale, oy + y * scale) for x, y in pts]


def render_master(size=1024):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded icon surface matching macOS Folio icon palette.
    margin = int(size * 0.06)
    radius = int(size * 0.21)
    draw.rounded_rectangle(
        [margin, margin, size - margin, size - margin],
        radius=radius,
        fill=(248, 250, 249, 255),
        outline=(215, 226, 221, 255),
        width=max(2, size // 128),
    )

    primary = trace_polygon(
        [
            ("M", (7.5, 17.9)),
            ("C", (9.4, 11.1), (21.4, 11.6), (30.0, 10.6)),
            ("C", (41.0, 9.4), (50.6, 7.7), (57.7, 4.8)),
            ("L", (50.3, 21.4)),
            ("C", (48.6, 25.2), (46.8, 26.7), (40.0, 27.2)),
            ("C", (31.9, 27.8), (22.0, 28.1), (17.0, 30.4)),
            ("L", (17.0, 35.7)),
            ("C", (19.6, 32.2), (22.9, 32.0), (28.1, 31.9)),
            ("C", (34.2, 31.8), (40.0, 32.3), (44.9, 31.2)),
            ("L", (41.2, 38.1)),
            ("C", (39.5, 41.0), (38.4, 41.7), (35.8, 41.9)),
            ("C", (30.1, 42.2), (25.5, 42.9), (22.4, 43.9)),
            ("L", (22.4, 58.6)),
            ("L", (12.0, 58.6)),
            ("C", (9.6, 58.6), (7.5, 57.2), (7.5, 55.4)),
        ]
    )
    accent_top = trace_polygon(
        [
            ("M", (17.0, 30.4)),
            ("C", (23.5, 23.2), (47.2, 22.6), (54.8, 11.3)),
            ("L", (50.3, 21.4)),
            ("C", (48.6, 25.2), (46.8, 26.7), (40.0, 27.2)),
            ("C", (31.9, 27.8), (22.0, 28.1), (17.0, 30.4)),
        ]
    )
    accent_bottom = trace_polygon(
        [
            ("M", (17.0, 46.6)),
            ("C", (17.4, 42.6), (20.4, 40.8), (25.1, 41.0)),
            ("C", (28.1, 41.1), (32.2, 41.3), (35.8, 41.9)),
            ("C", (28.1, 42.4), (21.9, 43.2), (17.0, 46.6)),
        ]
    )

    draw.polygon(map_points(primary, size), fill=(18, 85, 72, 255))
    draw.polygon(map_points(accent_top, size), fill=(80, 149, 118, 255))
    draw.polygon(map_points(accent_bottom, size), fill=(80, 149, 118, 255))
    return img


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    master = render_master(1024)
    sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)]
    master.save(args.output, format="ICO", sizes=sizes)
    print(f"Synthesized {args.output}")


if __name__ == "__main__":
    main()
