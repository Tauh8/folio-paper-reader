import asyncio
import unittest

from chat_stream import Answer


class StreamingTests(unittest.IsolatedAsyncioTestCase):
    def test_new_inference_keeps_fences_and_headings_at_block_boundaries(self):
        answer = Answer()
        answer.append("正在查证。", new_message=True)
        answer.append("```mer", new_message=True)
        answer.append("maid\nflowchart LR\nA-->B\n```\n")
        answer.append("\n## 结论", new_message=True)
        self.assertEqual(
            answer.text, "正在查证。\n\n```mermaid\nflowchart LR\nA-->B\n```\n\n## 结论"
        )

    async def test_detach_and_rejoin_after_write_returns_full_final_answer(self):
        answer = Answer()
        stream = answer.events()
        self.assertEqual((await anext(stream))["text"], "")
        answer.append("已")
        note = {"id": "note-1", "page": 4}
        answer.saved(note)
        self.assertEqual((await anext(stream))["receipts"], [note])
        await stream.aclose()
        answer.saved(note)
        answer.finish("done", text="已将中心意思写入批注。")
        snapshot = [event async for event in answer.events()]
        self.assertEqual(
            snapshot,
            [
                {
                    "type": "done",
                    "text": "已将中心意思写入批注。",
                    "replace": True,
                    "receipts": [note],
                }
            ],
        )

    async def test_subscribers_each_receive_updates_and_do_not_steal_receipts(self):
        answer = Answer()
        a, b = answer.events(), answer.events()
        await asyncio.gather(anext(a), anext(b))
        answer.append("🙂")
        self.assertEqual((await anext(a))["text"], "🙂")
        answer.append("正文")
        self.assertEqual((await anext(a))["text"], "正文")
        self.assertEqual((await anext(b))["text"], "🙂正文")
        answer.finish("stopped")
        for stream in (a, b):
            self.assertEqual((await anext(stream))["type"], "stopped")
            with self.assertRaises(StopAsyncIteration):
                await anext(stream)

    async def test_error_preserves_partial_answer_and_saved_annotation(self):
        a = Answer()
        a.append("部分回答")
        a.saved({"id": "1", "page": 4})
        a.finish("error", error="连接异常")
        a.finish("done", text="错误覆盖")
        result = await anext(a.events())
        self.assertEqual(
            (result["type"], result["text"], result["receipts"][0]["id"]),
            ("error", "部分回答", "1"),
        )

    async def test_open_legacy_tab_gets_complete_answer_and_one_receipt_per_page(self):
        answer = Answer()
        answer.append("已")
        stream = answer.legacy_events()
        self.assertEqual(await anext(stream), {"type": "delta", "text": "已"})
        for key in ("a", "b"):
            answer.saved({"id": key, "page": 4})
        answer.finish("done", text="已写入批注。")
        self.assertEqual(
            [event async for event in stream],
            [
                {"type": "delta", "text": "写入批注。"},
                {"type": "saved", "page": 4},
                {"type": "done"},
            ],
        )
