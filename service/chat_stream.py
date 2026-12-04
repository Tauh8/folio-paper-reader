"""Reconnectable, bounded live answers. Clients attach to a run without restarting it."""

import asyncio
import time
from dataclasses import dataclass, field


@dataclass
class Answer:
    text: str = ""
    receipts: dict = field(default_factory=dict)
    status: str = "running"
    error: str = ""
    changed: asyncio.Event = field(default_factory=asyncio.Event)
    finished_at: float = 0

    def wake(self):
        event, self.changed = self.changed, asyncio.Event()
        event.set()

    def append(self, delta, *, new_message=False):
        if self.status == "running":
            if new_message and self.text:
                # A fresh inference after a tool call starts a new Markdown block.
                trailing = len(self.text) - len(self.text.rstrip("\n"))
                leading = len(delta) - len(delta.lstrip("\n"))
                self.text += "\n" * max(0, 2 - trailing - leading)
            self.text += delta
            self.wake()

    def saved(self, receipt):
        if receipt["id"] not in self.receipts:
            self.receipts[receipt["id"]] = receipt
            self.wake()

    def finish(self, status, *, text=None, error=""):
        if self.status != "running":
            return
        if text is not None:
            self.text = text
        self.status, self.error = status, error
        self.finished_at = time.monotonic()
        self.wake()

    async def events(self):
        # Offsets stay server-side so UTF-16 and Unicode code point counts can differ.
        offset = None
        receipt_count = -1
        while True:
            changed = self.changed
            terminal = self.status != "running"
            if (
                offset is None
                or terminal
                or offset != len(self.text)
                or receipt_count != len(self.receipts)
            ):
                replace = offset is None or terminal
                event = {
                    "type": self.status,
                    "replace": replace,
                    "text": self.text if replace else self.text[offset:],
                }
                if receipt_count != len(self.receipts) or terminal:
                    event["receipts"] = list(self.receipts.values())
                    receipt_count = len(self.receipts)
                if self.error:
                    event["error"] = self.error
                offset = len(self.text)
                yield event
            if terminal:
                return
            try:
                await asyncio.wait_for(changed.wait(), 8)
            except TimeoutError:
                yield {"type": "heartbeat"}

    async def legacy_events(self):
        """Serve already-open tabs that consume append-only text and page receipts."""
        sent = ""
        pages = set()
        async for event in self.events():
            if event["type"] == "heartbeat":
                yield event
                continue
            text = event["text"]
            delta = (
                text.removeprefix(sent)
                if event["replace"] and text.startswith(sent)
                else ("" if event["replace"] and sent else text)
            )
            if delta:
                sent += delta
                yield {"type": "delta", "text": delta}
            for receipt in event.get("receipts", ()):
                page = receipt["page"]
                if page not in pages:
                    pages.add(page)
                    yield {"type": "saved", "page": page}
            if event["type"] != "running":
                yield (
                    {"type": "error", "text": event.get("error", "回答已停止")}
                    if event["type"] != "done"
                    else {"type": "done"}
                )
