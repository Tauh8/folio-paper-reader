"""Validated, version-independent annotation payloads."""

import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator


class Segment(BaseModel):
    page: int = Field(ge=1)
    rects: list[tuple[float, float, float, float]] = Field(
        default_factory=list, max_length=2500
    )
    points: list[tuple[float, float]] = Field(default_factory=list, max_length=12000)

    @model_validator(mode="after")
    def validate_coords(self):
        for rect in self.rects:
            if (
                not all(0 <= v <= 1 for v in rect)
                or rect[2] <= rect[0]
                or rect[3] <= rect[1]
            ):
                raise ValueError("无效选区")
        if not all(0 <= v <= 1 for point in self.points for v in point):
            raise ValueError("无效笔迹")
        return self


class MarginNote(BaseModel):
    page: int = Field(ge=1)
    rect: tuple[Annotated[float, Field(ge=0, le=1)], ...] = Field(
        min_length=4, max_length=4
    )
    lines: list[Annotated[str, Field(max_length=40)]] = Field(
        min_length=1, max_length=16
    )
    font: float = Field(gt=0, le=1)


class Mark(BaseModel):
    id: uuid.UUID
    kind: Literal["label", "highlight", "underline", "strike", "ink"]
    text: str = Field(max_length=24000)
    quote: str = Field(default="", max_length=18000)
    color: str = Field(default="#f4d46a", pattern=r"^#[0-9a-fA-F]{6}$")
    width: float = Field(default=1.7, ge=0.5, le=12)
    placement: Literal["pin", "margin"] | None = None
    segments: list[Segment] = Field(min_length=1, max_length=128)
    revision: int = Field(default=0, ge=0)

    @model_validator(mode="after")
    def geometry(self):
        if self.kind == "label" and (
            len(self.segments) != 1
            or len(self.segments[0].rects) != 1
            or not self.text.strip()
            or len(self.text) > 100
        ):
            raise ValueError("标签需要名称与位置")
        if self.kind in ("highlight", "underline", "strike") and any(
            not s.rects for s in self.segments
        ):
            raise ValueError("缺少高亮选区")
        if self.kind == "ink" and any(len(s.points) < 2 for s in self.segments):
            raise ValueError("笔迹点不足")
        return self


class Change(BaseModel):
    id: uuid.UUID
    revision: int = Field(ge=0)
    mark: Mark | None
