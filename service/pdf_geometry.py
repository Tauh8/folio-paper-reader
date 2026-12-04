"""Convert between PDF default user space and the reader's rotated, normalized crop box."""

from dataclasses import dataclass


@dataclass(frozen=True)
class PageSpace:
    left: float
    bottom: float
    right: float
    top: float
    rotation: int

    def point(self, x, y):
        u, v = {0: (x, 1 - y), 90: (y, x), 180: (1 - x, y), 270: (1 - y, 1 - x)}[
            self.rotation
        ]
        return self.left + u * (self.right - self.left), self.bottom + v * (
            self.top - self.bottom
        )

    def normalized(self, x, y):
        u = (x - self.left) / (self.right - self.left)
        v = (y - self.bottom) / (self.top - self.bottom)
        return {0: (u, 1 - v), 90: (v, u), 180: (1 - u, v), 270: (1 - v, 1 - u)}[
            self.rotation
        ]

    @classmethod
    def for_page(cls, page):
        crop, media = page.cropbox, page.mediabox
        return cls(
            max(crop.left, media.left),
            max(crop.bottom, media.bottom),
            min(crop.right, media.right),
            min(crop.top, media.top),
            page.rotation % 360,
        )
