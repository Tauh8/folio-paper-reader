"""End-to-end checks for a built Folio runtime. Only loopback HTTP is used."""

import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen
from uuid import uuid4

from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Text

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = Path(os.environ.get("FOLIO_TEST_RUNTIME", ROOT / "desktop/build/runtime"))
BASE = "/api/library/papers/xlj-2"
SEGMENTS = [
    {"page": 1, "rects": [[0.05, 0.1, 0.44, 0.18]]},
    {"page": 2, "rects": [[0.52, 0.35, 0.85, 0.38]]},
]
TOKEN = "mock-token-for-loopback-only"


def encode(v):
    return json.dumps(v, ensure_ascii=False).encode()


class Model(BaseHTTPRequestHandler):
    requests = []
    search_requests = []
    fetch_requests = []
    scholar_requests = []
    started = threading.Event()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/open/getPublicationRank":
            qs = parse_qs(parsed.query)
            key = (qs.get("secretKey") or [""])[0]
            pub = (qs.get("publicationName") or [""])[0]
            self.scholar_requests.append((key, pub))
            if key != "mock-es-secret":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(encode({"code": 401, "msg": "Invalid secretKey"}))
                return
            ranks = {}
            lower = pub.lower()
            if "nature" in lower or "neural" in lower or "neurips" in lower:
                ranks = {
                    "ccf": "A",
                    "sciUp": "计算机科学1区",
                    "sciUpTop": "是",
                    "jcr": "Q1",
                    "sciif": "18.6",
                }
            elif "vision" in lower or "cvpr" in lower or "linguistics" in lower:
                ranks = {
                    "ccf": "A",
                    "jcr": "Q1",
                    "sciif": "11.2",
                }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                encode(
                    {
                        "code": 200,
                        "msg": "SUCCESS",
                        "data": {"officialRank": {"all": ranks}},
                    }
                )
            )
            return
        if (
            self.path != "/v1/models"
            or self.headers.get("Authorization") != "Bearer " + TOKEN
        ):
            return self.send_error(401)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(
            encode({"data": [{"id": s} for s in ["z", "a", "a", TOKEN, ""]]})
        )

    def log_message(self, *args):
        pass

    def stream_reply(self, events, reason, query):
        if query != "truncated":
            events.append({})
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        try:
            for i, event in enumerate(events):
                if i == 1 and query == "slow-chat":
                    time.sleep(4)
                final = i == len(events) - 1 and query != "truncated"
                payload = (
                    b"data: "
                    + encode(
                        {
                            "choices": [
                                {
                                    "delta": event,
                                    "finish_reason": reason if final else None,
                                }
                            ]
                        }
                    )
                    + b"\r\n\r\n"
                )
                for offset in range(0, len(payload), 7):
                    self.wfile.write(payload[offset : offset + 7])
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.headers.get("Authorization") != "Bearer " + TOKEN:
            return self.send_error(401)
        if self.path == "/v1/tools/search":
            self.search_requests.append(body)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                encode(
                    {
                        "results": [
                            {
                                "rerank_score": 2.9,
                                "title": "Product Quantization Guide",
                                "url": "https://example.org/pq",
                                "snippet": "PQ splits vectors into subspaces for fast ANN search.",
                                "summary": "Overview of Product Quantization and SIMD LUT.",
                            }
                        ]
                    }
                )
            )
            return
        if self.path == "/v1/tools/fetch":
            self.fetch_requests.append(body)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                encode(
                    {
                        "title": "Product Quantization Guide",
                        "content": "# Product Quantization\nSubspace quantization compresses vectors with SIMD LUT.",
                    }
                )
            )
            return
        if self.path != "/v1/chat/completions":
            return self.send_error(401)
        self.requests.append(body)
        messages = body["messages"]
        system = messages[0]["content"]
        if "文献归档" in system:
            data = json.loads(messages[-1]["content"])
            items = []
            for p in data["papers"]:
                item = {
                    "index": p["index"],
                    "folder": ""
                    if data["instruction"] == "meta-only"
                    else "学习 / 检索",
                    "reason": "检索评测并补全元信息"
                    if data.get("enrichMetadata")
                    else "检索评测",
                }
                if data.get("enrichMetadata"):
                    item["metadata"] = {
                        "authors": "Alice Smith, Bob Jones",
                        "venue": "SIGIR",
                        "year": 2024,
                        "translatedTitle": "测试论文中文译名",
                        "doi": "https://doi.org/10.1234/test.42",
                    }
                items.append(item)
            if data["instruction"] == "duplicate":
                items.append(items[0])
            return self.stream_reply(
                [{"content": json.dumps({"items": items})}], "stop", "filing"
            )
        if "上下文压缩器" in system:
            return self.stream_reply(
                [{"content": "压缩摘要：已阅读 [1] 第 1 页，保留关键方法与页码。"}],
                "stop",
                "compact",
            )
        if "提取关键词" in system:
            return self.stream_reply(
                [{"content": '{"terms":["Related Work","network"]}'}], "stop", "plan"
            )
        if "Folio AI 助手" in system:
            if "tools" in body:
                tool_msgs = [m for m in messages if m["role"] == "tool"]
                user_q = next(
                    m["content"] for m in reversed(messages) if m["role"] == "user"
                )
                if user_q == "web-standalone" and not tool_msgs:
                    raw = json.dumps(
                        {"query": "Product Quantization SIMD", "count": 3},
                        ensure_ascii=False,
                    )
                    return self.stream_reply(
                        [
                            {
                                "tool_calls": [
                                    {
                                        "index": 0,
                                        "id": "ws0",
                                        "type": "function",
                                        "function": {
                                            "name": "web_search",
                                            "arguments": raw,
                                        },
                                    }
                                ]
                            }
                        ],
                        "tool_calls",
                        user_q,
                    )
                if user_q == "web-standalone":
                    return self.stream_reply(
                        [
                            {"content": "乘积量化（PQ）通过子空间切分压缩向量，详见 "},
                            {
                                "content": "[Product Quantization Guide](https://example.org/pq)。"
                            },
                        ],
                        "stop",
                        user_q,
                    )
            query = messages[-1]["content"]
            if query == "reject":
                return self.send_error(401)
            parts = (
                ["你好！", "今天想聊些什么？"]
                if len(messages) == 2
                else ["你上一条消息是", messages[-3]["content"]]
            )
            return self.stream_reply([{"content": s} for s in parts], "stop", query)
        if "tools" in body and "联合研究助手" in system:
            user_msg = next(
                m["content"]
                for m in messages
                if m["role"] == "user" and m["content"].startswith("{")
            )
            payload = json.loads(user_msg)
            question = payload["question"]
            if question == "fallback-no-tools":
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(encode({"error": {"message": "tools unsupported"}}))
                return
            tool_msgs = [m for m in messages if m["role"] == "tool"]
            if question == "overflow-compact" and not any(
                "[前序阅读与对话压缩摘要]" in m.get("content", "")
                or '"compacted":true' in m.get("content", "")
                for m in messages
            ):
                if len(tool_msgs) < 3:
                    calls = [("read_paper_pages", {"doc": 1, "pages": [1]})]
                    raw = json.dumps(calls[0][1], ensure_ascii=False)
                    return self.stream_reply(
                        [
                            {
                                "tool_calls": [
                                    {
                                        "index": 0,
                                        "id": f"ov{len(tool_msgs)}",
                                        "type": "function",
                                        "function": {
                                            "name": calls[0][0],
                                            "arguments": raw,
                                        },
                                    }
                                ]
                            }
                        ],
                        "tool_calls",
                        question,
                    )
                self.send_response(413)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(
                    encode({"error": {"message": "maximum context length"}})
                )
                return
            if question == "overflow-compact":
                return self.stream_reply(
                    [
                        {
                            "content": json.dumps(
                                {
                                    "answer": "已完成上下文压缩并继续作答 [1]。",
                                    "evidence": [],
                                },
                                ensure_ascii=False,
                            )
                        }
                    ],
                    "stop",
                    question,
                )
            if (
                question == "roadmap-overview"
                and payload.get("roadmapCardsAvailable", 0) > 0
            ):
                content = {
                    "answer": "基于路线图精读缓存概述 [1]：核心方向为检索与索引。",
                    "evidence": [],
                }
                return self.stream_reply(
                    [{"content": json.dumps(content, ensure_ascii=False)}],
                    "stop",
                    "roadmap-overview",
                )
            if question == "research-web":
                if not tool_msgs:
                    raw = json.dumps(
                        {"query": "Product Quantization background", "count": 4},
                        ensure_ascii=False,
                    )
                    return self.stream_reply(
                        [
                            {
                                "tool_calls": [
                                    {
                                        "index": 0,
                                        "id": "rw0",
                                        "type": "function",
                                        "function": {
                                            "name": "web_search",
                                            "arguments": raw,
                                        },
                                    }
                                ]
                            }
                        ],
                        "tool_calls",
                        question,
                    )
                content = {
                    "answer": "结合背景知识，PQ 参考 [Product Quantization Guide](https://example.org/pq)。",
                    "evidence": [],
                }
                return self.stream_reply(
                    [{"content": json.dumps(content, ensure_ascii=False)}],
                    "stop",
                    question,
                )
            if not tool_msgs:
                if "第 9 篇" in question:
                    calls = [("read_paper_pages", {"doc": 9, "pages": [2]})]
                else:
                    docs = [p["doc"] for p in payload.get("papers", [])]
                    calls = [
                        ("read_paper_pages", {"doc": d, "pages": [1]}) for d in docs[:2]
                    ]
                events = []
                for i, (name, args) in enumerate(calls):
                    raw = json.dumps(args, ensure_ascii=False)
                    events.append(
                        {
                            "tool_calls": [
                                {
                                    "index": i,
                                    "id": f"rc{i}",
                                    "type": "function",
                                    "function": {"name": name, "arguments": raw},
                                }
                            ]
                        }
                    )
                return self.stream_reply(events, "tool_calls", question)
            evidence = []
            for tm in tool_msgs:
                res = json.loads(tm["content"])
                doc_num = res.get("doc")
                for pg in res.get("pages", []):
                    text = pg.get("text", "")
                    if len(text) > 80:
                        evidence.append(
                            {
                                "doc": doc_num,
                                "page": pg["page"],
                                "point": "本地证据",
                                "quote": text[:72],
                            }
                        )
                        break
            evidence.append(
                {
                    "doc": 1,
                    "page": 1,
                    "quote": "fabricated passage",
                    "point": "不存在的原文",
                }
            )
            content = {"answer": "本地联合分析 [1] [2]", "evidence": evidence}
            return self.stream_reply(
                [{"content": json.dumps(content, ensure_ascii=False)}],
                "stop",
                question,
            )
        if "tools" in body:
            query = json.loads(
                next(m["content"] for m in reversed(messages) if m["role"] == "user")
            )["本轮请求"]
            if query == "reject":
                return self.send_error(401)
            if (
                query == "retry"
                and len([r for r in self.requests if "retry" in str(r)]) == 1
            ):
                return self.send_error(429)
            if query == "slow":
                self.started.set()
                time.sleep(4)
            parts = []
            calls = []
            count = sum(m["role"] == "tool" for m in messages)
            if query == "web-knowledge" and count == 0:
                calls = [
                    ("web_search", {"query": "SIMD Product Quantization", "count": 3})
                ]
            elif query == "web-knowledge" and count == 1:
                calls = [("read_web_page", {"url": "https://example.org/pq"})]
            elif query == "web-knowledge" and count >= 2:
                parts = [
                    "乘积量化（PQ）通过子空间切分压缩向量，参考 ",
                    "[Product Quantization Guide](https://example.org/pq)。",
                ]
            elif query == "web-denied" and count == 0:
                calls = [("web_search", {"query": "blocked query"})]
            elif query == "sequence" and count == 0:
                calls = [("search_paper", {"query": "Related Work"})]
            elif query == "sequence" and count == 1:
                calls = [
                    (
                        "read_page",
                        {"page": json.loads(messages[-1]["content"])[0]["page"]},
                    )
                ]
            elif messages[-1]["role"] == "tool":
                parts = ["检索完成。", "见 [第 2 页](#page-2)。"]
            elif query == "multi":
                calls = [
                    ("read_page", {"page": 2}),
                    ("search_paper", {"query": "posting lists"}),
                    ("annotate_selection", {"note": "中文选段笔记"}),
                ]
            elif query in ("quote", "ambiguous", "slow"):
                calls = [
                    (
                        "annotate_quote",
                        {
                            "page": 2,
                            "quote": "Related Work"
                            if query != "ambiguous"
                            else "column",
                            "note": "已定位",
                        },
                    )
                ]
            elif query == "attack":
                calls = [
                    ("annotate_selection", {"note": "不允许"}),
                    ("read_page", {"page": 1, "file": "other.pdf"}),
                    ("unknown", {}),
                ]
            else:
                parts = ["已读取论文。", "见 [第 1 页](#page-1)。"]
            events = []
            for i, (name, args) in enumerate(calls):
                raw = json.dumps(args, ensure_ascii=False)
                events.extend(
                    [
                        {
                            "tool_calls": [
                                {
                                    "index": i,
                                    "id": f"c{i}",
                                    "type": "function",
                                    "function": {
                                        "name": name[:4],
                                        "arguments": raw[:4],
                                    },
                                }
                            ]
                        },
                        {
                            "tool_calls": [
                                {
                                    "index": i,
                                    "function": {
                                        "name": name[4:],
                                        "arguments": raw[4:],
                                    },
                                }
                            ]
                        },
                    ]
                )
            events.extend({"content": part} for part in parts)
            reason = "tool_calls" if calls else "stop"
            return self.stream_reply(events, reason, query)
        if "slow-card" in messages[-1]["content"]:
            time.sleep(2)
        if "联合研究助手" in system:
            payload = json.loads(messages[-1]["content"])
            if payload["question"] == "你好":
                return self.stream_reply(
                    [{"content": "你好！"}, {"content": "今天想聊些什么？"}],
                    "stop",
                    "greeting",
                )
            docs = payload["documents"]
            evidence = []
            for doc in docs:
                for page in doc["pages"]:
                    text = page["text"]
                    if len(text) > 80:
                        evidence.append(
                            {
                                "doc": doc["doc"],
                                "page": page["page"],
                                "point": "本地证据",
                                "quote": text[:72],
                            }
                        )
                        break
            evidence.append(
                {
                    "doc": 1,
                    "page": 1,
                    "quote": "fabricated passage",
                    "point": "不存在的原文",
                }
            )
            content = {"answer": "本地联合分析 [1] [2]", "evidence": evidence}
        elif "阅读卡片" in system and "节选" in system:
            content = {"headline": "读懂索引", "methodFamily": "检索"}
        elif "两级" in system:
            content = {
                "title": "示例路线",
                "stages": [{"id": "s1", "title": "入门"}],
                "clusters": [],
            }
        elif "归类" in system:
            cards = json.loads(messages[-1]["content"])["cards"]
            content = {
                "nodes": [{"paperId": i["paperId"], "stageId": "s1"} for i in cards],
                "edges": [],
            }
        elif "Mermaid" in system:
            content = {"diagram": "graph TD\nA-->B"}
        elif "highlight" in system:
            content = {"quotes": ["Related Work", "hallucination"]}
        elif "公式 LaTeX 还原" in system:
            content = {
                "latex": r"\mathcal{N}^+(a \mid 0, \Sigma) = 2\mathcal{N}(a \mid 0, \Sigma) \tag{4}",
                "confidence": "high",
                "notes": "verified",
            }
        elif "全文译者" in system:
            lines = []
            slow_demo = os.environ.get("FOLIO_DEMO_SLOW_FULLTEXT") == "1"
            for seg in messages[-1]["content"].split("[[B:"):
                if "]]" not in seg:
                    continue
                bid, body = seg.split("]]", 1)
                clean = body.strip()
                if slow_demo and len(clean) > 25:
                    lines.append(
                        f"[[B:{bid}]]\n译文（含变量 $x_i$ 与 $\\theta_{{ik}}$）：{clean}"
                    )
                else:
                    lines.append(f"[[B:{bid}]]\n译文：{clean}")
            if slow_demo:
                events = [{"content": chunk + "\n\n"} for chunk in lines]
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                try:
                    for i, event in enumerate(events):
                        time.sleep(0.18)
                        final = i == len(events) - 1
                        payload = (
                            b"data: "
                            + encode(
                                {
                                    "choices": [
                                        {
                                            "delta": event,
                                            "finish_reason": "stop" if final else None,
                                        }
                                    ]
                                }
                            )
                            + b"\r\n\r\n"
                        )
                        self.wfile.write(payload)
                        self.wfile.flush()
                    self.wfile.write(b"data: [DONE]\r\n\r\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return
            return self.stream_reply(
                [{"content": "\n\n".join(lines)}], "stop", "fulltext-blocks"
            )
        else:
            content = "模拟译文"
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(
            encode(
                {
                    "choices": [
                        {
                            "message": {
                                "content": content
                                if isinstance(content, str)
                                else json.dumps(content, ensure_ascii=False)
                            },
                            "finish_reason": "stop",
                        }
                    ]
                }
            )
        )


@contextmanager
def running(port=0, *, desktop=None):
    with (
        tempfile.TemporaryDirectory() as directory,
        ThreadingHTTPServer(("127.0.0.1", 0), Model) as model,
    ):
        home = Path(directory)
        subprocess.run(
            [sys.executable, ROOT / "tests/browser/fixture.py", home], check=True
        )
        threading.Thread(target=model.serve_forever, daemon=True).start()
        if not port:
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                port = s.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        env = {
            "PATH": os.environ["PATH"],
            "HOME": directory,
            "FOLIO_HOME": directory,
            "FOLIO_PORT": str(port),
            "FOLIO_MODEL_BASE": f"http://127.0.0.1:{model.server_port}/v1",
            "FOLIO_MODEL_KEY": TOKEN,
            "FOLIO_MODEL": "test-model",
            "FOLIO_EASYSCHOLAR_BASE": f"http://127.0.0.1:{model.server_port}",
        }
        if os.name == "nt":
            for key in (
                "SYSTEMROOT",
                "WINDIR",
                "SYSTEMDRIVE",
                "COMSPEC",
                "PATHEXT",
                "OS",
                "PROCESSOR_ARCHITECTURE",
                "NUMBER_OF_PROCESSORS",
            ):
                if key in os.environ:
                    env[key] = os.environ[key]
            env["USERPROFILE"] = directory
            env["LOCALAPPDATA"] = directory
            env["TEMP"] = directory
            env["TMP"] = directory
        if desktop:
            env["READER_IMPORT_SOURCE"] = str(home / "source")
        elif desktop is False:
            env["READER_DESKTOP"] = "0"
        exe = "folio.exe" if os.name == "nt" else "folio"
        proc = subprocess.Popen([RUNTIME / "bin" / exe], env=env, cwd=directory)
        try:
            for _ in range(150):
                if proc.poll() is not None:
                    raise RuntimeError("Rust process exited")
                try:
                    with urlopen(url + "/api/health", timeout=1) as r:
                        if json.load(r)["backend"] == "folio-rust":
                            break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("Startup timed out")
            yield url, home
        finally:
            proc.terminate()
            proc.wait(timeout=5)
            model.shutdown()


def turn(question, **opts):
    return {
        "run_id": str(uuid4()),
        "operation_id": str(uuid4()),
        "page": 1,
        "question": question,
        "stream_version": 2,
        **opts,
    }


class RustService(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.url, cls.home = cls.enterClassContext(running())

    def request(
        self, path, data=None, method=None, headers=None, status=200, action=True
    ):
        h = {"X-Reader-Action": "1"} if action else {}
        if data is not None:
            if isinstance(data, bytes):
                h["Content-Type"] = "application/pdf"
            else:
                h["Content-Type"] = "application/json"
                data = encode(data)
        req = Request(
            self.url + path, data=data, method=method, headers={**h, **(headers or {})}
        )
        try:
            r = urlopen(req, timeout=12)
        except HTTPError as error:
            r = error
        with r:
            raw = r.read()
            self.assertEqual(r.status, status, raw[:500])
            mime = r.headers.get_content_type()
            if mime == "application/x-ndjson":
                return [json.loads(line) for line in raw.splitlines()]
            if mime == "application/json":
                return json.loads(raw)
            return raw

    def test_workspace_integrity(self):
        api = "/api/library/workspace"
        snapshots = "/api/library/backups"
        seed = {"library": {"stars": ["xlj-2"]}, "chat.xlj-2": [{"text": "保留"}]}
        state = self.request(api, {"op": "open", "seed": seed})
        self.assertEqual(state["values"], seed)
        self.assertEqual(self.request(api, {"op": "open", "seed": {}}), state)
        write = {
            "op": "save",
            "key": "draft.xlj-2",
            "value": "初稿",
            "rev": 0,
            "epoch": state["epoch"],
        }
        self.assertEqual(self.request(api, write)["rev"], 1)
        self.request(api, {**write, "value": "冲突"}, status=409)
        read = {"op": "read", "epoch": state["epoch"], "key": write["key"], "rev": 0}
        self.assertEqual(self.request(api, read), {"rev": 1, "value": "初稿"})
        self.assertEqual(self.request(api, {**read, "rev": 1}), {"rev": 1})
        history = self.request(snapshots, {"op": "create"})
        item = next(x for x in history["items"] if x["kind"] == "manual")
        recover = {"op": "restore", "id": item["id"], "confirm": True}
        self.request(api, {**write, "rev": 1, "value": "编辑"})
        path = self.home / "library/papers/2.pdf"
        before = path.read_bytes()
        path.write_bytes(b"changed")
        self.request(snapshots, {**recover, "confirm": False}, status=422)
        self.request(snapshots, recover)
        self.assertEqual(path.read_bytes(), before)
        recovered = self.request(api, {"op": "open", "seed": {}})
        self.assertEqual(recovered["values"], {**seed, "draft.xlj-2": "初稿"})
        self.assertNotEqual(state["epoch"], recovered["epoch"])
        self.request(api, read, status=409)
        self.request(api, write, status=409)
        (self.home / "state/snapshots" / item["id"] / "records.json").write_bytes(
            b"corrupt"
        )
        self.request(snapshots, recover, status=422)
        self.assertEqual(recovered, self.request(api, {"op": "open", "seed": {}}))
        pref = {
            "epoch": recovered["epoch"],
            "key": "ai.policy",
            "op": "save",
            "value": {"enabled": False},
            "rev": 0,
        }
        self.request(api, pref)
        data = {
            "job": str(uuid4()),
            "ids": ["xlj-2"],
            "question": "方法",
            "share": True,
        }
        self.request("/api/library/research", data, status=403)
        # Exercise the quota independently of any usage in earlier tests.
        self.request(api, {**pref, "rev": 1, "value": {"enabled": True}})
        self.request("/api/library/research", {**data, "job": str(uuid4())})
        self.request(api, {**pref, "rev": 2, "value": {"enabled": True, "limit": 1}})
        self.request("/api/library/research", data, status=429)
        self.request(api, {**pref, "rev": 3, "value": {"enabled": True}})

    def test_file_suggestions(self):
        endpoint = "/api/library/organize"
        catalog = self.request("/api/library/catalog")
        source = self.request("/api/reader/source")
        user = {
            "title": "Example",
            "abstract": "private" * 100,
            "pdfUrl": "/private/paper",
            "folder": "A",
            "id": "xlj-1",
        }
        req = {
            "instruction": "按主题",
            "papers": [user],
            "folders": ["学习"],
            "target": [source["base"], source["model"]],
        }
        self.request(endpoint, req, status=403)
        req["share"] = True
        self.request(endpoint, {**req, "target": ["changed", "test"]}, status=409)
        self.request(endpoint, {**req, "papers": [user] * 25}, status=422)
        self.request(endpoint, {**req, "instruction": "duplicate"}, status=422)
        result = self.request(endpoint, req)
        self.assertEqual(result["items"][0]["folder"], "学习 / 检索")
        sent = Model.requests[-1]
        self.assertNotIn("tools", sent)
        meta = json.loads(sent["messages"][-1]["content"])["papers"][0]
        self.assertEqual(
            set(meta), {"title", "current", "index", "authors", "venue", "year"}
        )
        self.assertNotIn("private", str(meta))
        self.request(endpoint, {**req, "includeAbstract": True})
        meta = json.loads(Model.requests[-1]["messages"][-1]["content"])["papers"][0]
        self.assertEqual(len(meta["abstract"]), 450)
        enriched = self.request(
            endpoint,
            {
                **req,
                "instruction": "meta-only",
                "enrichMetadata": True,
                "papers": [{**user, "id": "xlj-2"}],
            },
        )
        item = enriched["items"][0]
        self.assertEqual(item["folder"], "")
        self.assertEqual(item["metadata"]["authors"], "Alice Smith, Bob Jones")
        self.assertEqual(item["metadata"]["venue"], "SIGIR")
        self.assertEqual(item["metadata"]["year"], 2024)
        self.assertEqual(item["metadata"]["doi"], "10.1234/test.42")
        sent_enriched = json.loads(Model.requests[-1]["messages"][-1]["content"])[
            "papers"
        ][0]
        self.assertIn("pdfFrontMatter", sent_enriched)
        self.assertTrue(sent_enriched["pdfFrontMatter"]["excerpt"])
        self.assertEqual(catalog, self.request("/api/library/catalog"))

    def test_conversation(self):
        path = "/api/library/research"
        data = {
            "job": str(uuid4()),
            "ids": [],
            "question": "你好",
            "stream": True,
        }
        events = self.request(path, data)
        self.assertEqual([e["type"] for e in events], ["running", "running", "done"])
        result = events[-1]["result"]
        self.assertEqual(result["answer"], "你好！今天想聊些什么？")
        self.assertEqual(result["evidence"], [])
        request = Model.requests[-1]
        self.assertNotIn("tools", request)
        self.assertEqual(len(request["messages"]), 2)
        self.assertEqual(request["messages"][-1], {"role": "user", "content": "你好"})
        # A stale mode on an old draft cannot constrain a new conversation.
        legacy = self.request(path, {**data, "kind": "compare"})
        self.assertEqual(legacy[-1]["result"], result)
        history = (
            [{"role": "system", "content": "x" * 4300}] * 13
            + request["messages"][1:]
            + [{"role": "assistant", "content": result["answer"]}]
        )
        answer = self.request(
            path, {**data, "history": history, "question": "我刚才说了什么？"}
        )
        self.assertEqual(answer[-1]["result"]["answer"], "你上一条消息是你好")
        turns = Model.requests[-1]["messages"]
        self.assertEqual(len(turns), 14)
        self.assertEqual(len(turns[1]["content"]), 4000)
        self.assertNotIn("system", [m["role"] for m in turns[1:]])
        before = len(Model.requests)
        error = self.request(path, {**data, "target": ["changed", "test-model"]})
        self.assertEqual(error[-1]["type"], "error")
        self.assertEqual(before, len(Model.requests))
        self.assertEqual(
            self.request(path, {**data, "question": "reject"})[-1]["type"], "error"
        )

    def test_stop_conversation(self):
        path = "/api/library/research"
        data = {"job": str(uuid4()), "ids": [], "question": "slow-chat", "stream": True}
        req = Request(
            self.url + path,
            encode(data),
            headers={"X-Reader-Action": "1", "Content-Type": "application/json"},
        )
        with urlopen(req, timeout=6) as stream:
            self.assertEqual(json.loads(stream.readline())["type"], "running")
            self.request(path + "/" + data["job"] + "/stop", {})
            self.assertEqual(json.loads(stream.readline())["type"], "stopped")
        self.assertEqual(
            self.request(path, {**data, "question": "你好"})[-1]["type"], "done"
        )

    def test_model_connections(self):
        path = "/api/reader/connections"
        source = "/api/reader/source"
        original = self.request(source)
        result = self.request(path, {**original, "action": "models", "model": ""})
        self.assertEqual(result, {"models": ["a", "z"]})
        self.assertEqual(self.request(source), original)
        before = len(Model.requests)
        result = self.request(path, {**original, "action": "test", "model": "probe"})
        self.assertTrue(result["ok"])
        self.assertEqual(len(Model.requests), before + 1)
        self.assertEqual(
            Model.requests[-1]["messages"],
            [{"role": "user", "content": "Reply with OK only."}],
        )
        self.assertEqual(self.request(source), original)
        a = {"kind": "custom", "base": "https://a.example/v1", "model": "a"}
        b = {"kind": "custom", "base": "https://b.example/v1", "model": "b"}
        try:
            self.request(source, {**a, "key": "mock-key-a"})
            self.request(source, b, status=422)
            self.request(source, {**b, "key": "mock-key-b"})
            self.request(source, {**a, "model": "updated", "key": ""})
            items = self.request(path)["items"]
            self.assertEqual(items[0]["model"], "updated")
            self.assertEqual(len(items), 3)
            self.assertNotIn("mock-key", str(items))
            self.assertNotIn(TOKEN, str(items))
            self.request(path, {**a, "action": "forget"}, status=422)
            self.request(path, {**b, "action": "forget"})
            self.request(source, b, status=422)
            self.assertEqual(len(Model.requests), before + 1)
        finally:
            self.request(source, original)
            self.request(path, {**a, "action": "forget"})
        self.assertEqual(self.request(source), original)

    def test_large_scope(self):
        root = self.home / "library"
        paths = [root / "uploads" / f"test-folder-{i}.pdf" for i in range(9)]
        paths[0].parent.mkdir(exist_ok=True)
        try:
            for path in paths:
                path.write_bytes((root / "papers" / "2.pdf").read_bytes())
            question = "第 9 篇的第 2 页有什么相关工作？"
            ids = [p.stem for p in paths]
            events = self.request(
                "/api/library/research",
                {
                    "job": str(uuid4()),
                    "ids": ids,
                    "question": question,
                    "kind": "ask",
                    "share": True,
                    "stream": True,
                    "progress": True,
                },
            )
            self.assertTrue(
                any("精读 [9]" in event.get("stage", "") for event in events)
            )
            context = events[-1]["result"]["context"]
            self.assertEqual(context["scanned"], 9)
            self.assertEqual(
                context["sources"], [{"doc": 9, "pages": [2], "id": ids[8]}]
            )
            self.assertEqual(context["unavailable"], 0)
            self.assertGreaterEqual(context["pages"], 1)
            self.assertEqual(context["mode"], "agent")
            self.assertGreaterEqual(context["contextWindow"], 16000)
            self.assertEqual(context["toolCalls"], 1)
            self.assertIn(
                2, next(s["pages"] for s in context["sources"] if s["doc"] == 9)
            )
            # Verify fallback to model-budget-aware local retrieval when an
            # upstream endpoint rejects tool calling.
            fallback = self.request(
                "/api/library/research",
                {
                    "job": str(uuid4()),
                    "ids": ids[:2],
                    "question": "fallback-no-tools",
                    "share": True,
                },
            )
            self.assertEqual(fallback["context"]["mode"], "retrieval")
            self.assertGreaterEqual(fallback["context"]["pages"], 2)
        finally:
            for path in paths:
                path.unlink(missing_ok=True)

    def test_multi_research(self):
        data = {
            "job": str(uuid4()),
            "ids": ["xlj-1", "xlj-2"],
            "question": "比较两篇论文的方法",
        }
        self.request("/api/library/research", data, status=403)
        result = self.request("/api/library/research", {**data, "share": True})
        events = self.request(
            "/api/library/research", {**data, "share": True, "stream": True}
        )
        self.assertEqual(events[-1]["result"], result)
        self.assertEqual("".join(e["text"] for e in events[:-1]), result["answer"])
        self.assertNotIn("fabricated passage", str(events))
        greeting = self.request(
            "/api/library/research",
            {
                **data,
                "share": True,
                "stream": True,
                "ids": ["xlj-2"],
                "kind": "ask",
                "question": "你好",
            },
        )
        self.assertEqual(greeting[-1]["result"]["answer"], "你好！今天想聊些什么？")
        self.assertEqual(greeting[-1]["result"]["evidence"], [])
        self.assertIsNone(greeting[-1]["result"]["context"])
        self.assertEqual(Model.requests[-1]["messages"][-1]["content"], "你好")
        self.assertEqual(result["unverified"], 1)
        self.assertEqual({e["id"] for e in result["evidence"]}, set(data["ids"]))
        self.assertTrue(all(e["rects"] for e in result["evidence"]))
        meter = self.request("/api/library/usage", {})
        self.assertGreater(meter["models"][0]["input"], 0)
        self.request(
            "/api/library/research",
            {**data, "share": True, "ids": ["xlj-1", "xlj-1"]},
            status=422,
        )
        # Seed a Roadmap reading card cache for xlj-2 and verify the research
        # agent can answer high-level questions from the cached card without
        # forcing unnecessary PDF reads.
        card_file = self.home / "state" / "cards" / "seed-card-xlj-2.json"
        card_file.write_text(
            json.dumps(
                {
                    "paperId": "xlj-2",
                    "title": "Sample Paper 2",
                    "headline": "索引结构与检索优化",
                    "methodFamily": "信息检索",
                    "takeaway": "通过倒排列表压缩提升高并发检索吞吐。",
                    "keyConcepts": ["inverted index", "posting lists"],
                    "role": "core",
                    "readPdf": True,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        try:
            overview = self.request(
                "/api/library/research",
                {
                    "job": str(uuid4()),
                    "ids": ["xlj-2"],
                    "question": "roadmap-overview",
                    "share": True,
                },
            )
            self.assertIn("路线图精读缓存", overview["answer"])
            self.assertEqual(overview["context"]["cardsUsed"], 1)
            self.assertEqual(overview["context"]["pdfReadDocs"], 0)
            self.assertEqual(overview["context"]["toolCalls"], 0)
            # Verify reactive context compaction recovers from a 413 context-length overflow.
            compacted = self.request(
                "/api/library/research",
                {
                    "job": str(uuid4()),
                    "ids": ["xlj-2"],
                    "question": "overflow-compact",
                    "share": True,
                },
            )
            self.assertIn("上下文压缩", compacted["answer"])
            self.assertGreaterEqual(compacted["context"]["compactions"], 1)
            self.assertLess(compacted["context"]["contextWindow"], 64000)
        finally:
            card_file.unlink(missing_ok=True)

    def test_initial_text_index(self):
        path = "/api/library/search"
        payload = {"op": "find", "ids": ["xlj-2"], "query": "related work"}
        self.assertIn("xlj-2", self.request(path, payload)["todo"])
        for _ in range(8):
            if self.request(path, {"op": "index", "id": "xlj-2"})["done"]:
                break
        result = self.request(path, payload)
        self.assertEqual(result["todo"], [])
        self.assertIn(2, [x["page"] for x in result["hits"]])
        other = self.request(path, {**payload, "ids": ["xlj-1", "xlj-2"]})
        self.assertEqual(other["hits"], result["hits"])
        hit = self.request(
            path,
            {
                "op": "locate",
                "id": "xlj-2",
                "page": 2,
                "query": "Related Work",
                "unique": True,
            },
        )
        self.assertGreater(len(hit["rects"]), 0)
        self.request(
            path,
            {"op": "locate", "id": "xlj-2", "page": 2, "query": "invented text"},
            status=422,
        )
        self.assertEqual(self.request(path, {**payload, "ids": ["xlj-1"]})["hits"], [])
        os.utime(self.home / "library/papers/2.pdf")
        self.assertEqual(self.request(path, payload)["indexed"], 0)

    def test_boundaries(self):
        self.assertIn(b'<div id="root">', self.request("/"))
        self.request(BASE + "/import", b"", action=False, status=403)
        self.request(
            BASE + "/import",
            b"",
            headers={"Origin": "https://other.invalid"},
            status=403,
        )
        self.request(
            "/api/library/catalog", headers={"Host": "invalid.example"}, status=403
        )
        self.request("/api/library/papers/%2e%2e/file", status=404)
        self.request(
            "/api/reader/source",
            {"kind": "custom", "base": "https://other.example", "model": "other"},
            status=422,
        )
        self.request(
            "/api/reader/source",
            {
                "kind": "custom",
                "base": "http://127.0.0.1:5000",
                "key": "key",
                "model": "test",
            },
            status=422,
        )
        current = self.request("/api/reader/source")
        self.assertNotIn("key", current)
        self.assertEqual(self.request("/api/reader/source", current), current)
        if os.name != "nt":
            self.assertEqual(
                (self.home / "state/model.json").stat().st_mode & 0o777, 0o600
            )
        self.assertEqual(
            self.request(BASE + "/file", headers={"Range": "bytes=0-3"}, status=206),
            b"%PDF",
        )
        self.assertEqual(self.request(BASE + "/file", method="HEAD"), b"")
        self.assertEqual(
            self.request("/local-library/papers/2.pdf"), self.request(BASE + "/file")
        )
        self.assertIsInstance(self.request(BASE + "/ocr/1", {}), list)

    def test_file_location(self):
        with running(desktop=False) as (web, _):
            with urlopen(web + BASE + "/location", timeout=5) as response:
                self.assertEqual(
                    json.load(response), {"desktop": None, "source": False}
                )
        self.request("/api/library/papers/absent/location", status=404)
        with running(desktop=True) as (url, home):

            def location():
                with urlopen(url + BASE + "/location", timeout=5) as response:
                    return json.load(response)

            current = home / "library/papers/2.pdf"
            source = home / "source/2.pdf"
            # The location menu should work independently of PDF parsing.
            current.write_bytes(b"invalid PDF")
            source.parent.mkdir()
            self.assertFalse(location()["source"])
            source.write_bytes(b"source")
            info = location()
            self.assertIn(info["desktop"], ["Darwin", "Windows", "Linux"])
            self.assertEqual(set(info), {"desktop", "source"})
            self.assertTrue(info["source"])
            source.unlink()
            if os.name != "nt":
                source.parent.rmdir()
                source.parent.symlink_to(current.parent)
                self.assertFalse(location()["source"])

    def test_document_integrity(self):
        path = "/api/library/papers/upload"
        original = (self.home / "library/papers/1.pdf").read_bytes()
        self.request(path + "/import", b"not a PDF", status=422)
        writer = PdfWriter(clone_from=PdfReader(BytesIO(original)))
        writer.add_annotation(0, Text(rect=(10, 10, 30, 30), text="第三方批注"))
        out = BytesIO()
        writer.write(out)
        original = out.getvalue()
        writer.encrypt("locked")
        locked = BytesIO()
        writer.write(locked)
        self.request(path + "/import", locked.getvalue(), status=422)
        self.request(path + "/import", original)
        self.request(path + "/import", self.request(BASE + "/file"), status=409)
        for kind in ("label", "ink", "highlight"):
            mid = str(uuid4())
            url = path + "/marks/" + mid
            part = (
                {"page": 1, "points": [[0.2, 0.2], [0.5, 0.5]]}
                if kind == "ink"
                else SEGMENTS[0]
            )
            payload = {"id": mid, "kind": kind, "text": "文中标签", "segments": [part]}
            saved = self.request(url, payload, "PUT")
            self.assertEqual(self.request(url, payload, "PUT"), saved)
            self.request(url, {**payload, "text": "过期编辑"}, "PUT", status=409)
            self.assertEqual(
                self.request(url, {**saved, "text": "编辑后"}, "PUT")["revision"], 2
            )
            self.request(url + "?revision=1", method="DELETE", status=409)
            raw = self.request(path + "/file")
            self.assertTrue(raw.startswith(original))
            annots = [
                a.get_object() for a in PdfReader(BytesIO(raw)).pages[0].annotations
            ]
            self.assertTrue(any(a.get("/Contents") == "第三方批注" for a in annots))
            self.assertTrue(
                any(a.get("/Qingjing") and a["/AP"]["/N"].get_data() for a in annots)
            )
            self.request(url + "?revision=2", method="DELETE")
            self.request(path + "/import", original)
        self.assertEqual(
            (self.home / "state/originals/upload.pdf").read_bytes(), original
        )
        self.assertEqual(self.request(path + "/marks")["marks"], [])

    def test_gesture_and_native_text_styles(self):
        root = "/api/library/papers/gesture"
        self.request(root + "/import", self.request(BASE + "/file"))
        url = root + "/marks"
        existing = self.request(url)["marks"]
        changes = []
        for kind in ["underline", "strike", "ink"]:
            uid = str(uuid4())
            mark = {
                "id": uid,
                "kind": kind,
                "text": "",
                "width": 3,
                "segments": SEGMENTS
                if kind != "ink"
                else [{"page": 1, "points": [[0.2, 0.2], [0.4, 0.4]]}],
            }
            changes.append({"id": uid, "revision": 0, "mark": mark})
        saved = self.request(url, changes)
        self.assertEqual(len(saved), 3)
        original = self.request(root + "/file")
        doc = PdfReader(BytesIO(original))
        for i in range(2):
            annotations = [
                r.get_object()
                for r in doc.pages[i].annotations
                if "/Qingjing" in r.get_object()
            ]
            kinds = {a["/Subtype"]: a for a in annotations}
            for subtype in ["/Underline", "/StrikeOut"]:
                self.assertEqual(len(kinds[subtype]["/QuadPoints"]), 8)
                self.assertTrue(kinds[subtype]["/AP"]["/N"].get_data())
            if i == 0:
                self.assertEqual(kinds["/Ink"]["/BS"]["/W"], 3)
        remove = [{"id": v["id"], "revision": 1, "mark": None} for v in saved]
        self.request(url, [remove[0], {**remove[1], "revision": 0}], status=409)
        self.request(url, [remove[0], remove[0]], status=422)
        self.assertEqual(self.request(root + "/file"), original)
        self.request(url, remove)
        self.assertEqual(self.request(url)["marks"], existing)
        self.assertEqual(self.request(url, changes), saved)

    def test_legacy(self):
        path = "/api/library/papers/old"
        self.request(
            path + "/import", (ROOT / "tests/fixtures/legacy-mark.pdf").read_bytes()
        )
        (old,) = self.request(path + "/marks")["marks"]
        self.assertEqual(old["text"], "旧版批注")
        url = path + "/marks/" + old["id"]
        self.assertEqual(
            self.request(url, {**old, "text": "新版本"}, "PUT")["revision"], 2
        )
        self.request(url + "?revision=2", method="DELETE")
        self.assertEqual(self.request(path + "/marks")["marks"], [])

    def test_agent_and_replay(self):
        url = BASE + "/chat"
        data = turn("multi", writable=True, segments=SEGMENTS, quote="My selection")
        result = self.request(url, data)[-1]
        self.assertEqual(result["type"], "done", result)
        self.assertIn("检索完成", result["text"])
        self.assertEqual(len(result["receipts"]), 1)
        conversation = Model.requests[-1]["messages"]
        self.assertEqual(
            [m["tool_call_id"] for m in conversation[-3:]], ["c0", "c1", "c2"]
        )
        self.assertIn("Related Work", json.loads(conversation[-3]["content"])["text"])
        self.assertEqual(json.loads(conversation[-2]["content"])[0]["page"], 1)
        self.assertEqual(self.request(url + "/" + data["run_id"])[-1], result)
        self.assertEqual(self.request(url, data)[-1], result)
        self.request(url, {**data, "question": "other"}, status=409)
        again = self.request(url, {**data, "run_id": str(uuid4())})[-1]
        self.assertEqual(result["receipts"], again["receipts"])
        saved = [
            m
            for m in self.request(BASE + "/marks")["marks"]
            if m["id"] == result["receipts"][0]["id"]
        ]
        self.assertEqual(len(saved), 1)
        self.assertEqual([s["page"] for s in saved[0]["segments"]], [1, 2])
        self.assertEqual(saved[0]["placement"], "margin")

    def test_denied(self):
        result = self.request(
            BASE + "/chat", turn("attack", segments=SEGMENTS, writable=False)
        )[-1]
        self.assertEqual(result["receipts"], [])
        self.assertEqual(
            [t["function"]["name"] for t in Model.requests[-1]["tools"]],
            ["read_page", "search_paper"],
        )
        for m in Model.requests[-1]["messages"][-3:]:
            self.assertIn("error", json.loads(m["content"]))

    def test_web_search(self):
        search_before = len(Model.search_requests)
        fetch_before = len(Model.fetch_requests)
        # 1. Single-paper assistant with web_search=True calls DeepSeek search & fetch.
        feed = self.request(BASE + "/chat", turn("web-knowledge", web_search=True))
        self.assertEqual(feed[-1]["type"], "done", feed)
        self.assertIn("Product Quantization Guide", feed[-1]["text"])
        self.assertIn("https://example.org/pq", feed[-1]["text"])
        tool_names = [t["function"]["name"] for t in Model.requests[-1]["tools"]]
        self.assertIn("web_search", tool_names)
        self.assertIn("read_web_page", tool_names)
        self.assertEqual(len(Model.search_requests), search_before + 1)
        self.assertEqual(
            Model.search_requests[-1]["query"], "SIMD Product Quantization"
        )
        self.assertEqual(len(Model.fetch_requests), fetch_before + 1)
        self.assertEqual(Model.fetch_requests[-1]["url"], "https://example.org/pq")

        # 2. Single-paper assistant with web_search=False blocks web tools.
        denied_before = len(Model.search_requests)
        denied = self.request(BASE + "/chat", turn("web-denied", web_search=False))[-1]
        self.assertEqual(denied["type"], "done", denied)
        denied_tools = [t["function"]["name"] for t in Model.requests[-1]["tools"]]
        self.assertNotIn("web_search", denied_tools)
        self.assertEqual(len(Model.search_requests), denied_before)
        self.assertIn(
            "error", json.loads(Model.requests[-1]["messages"][-1]["content"])
        )

        # 3. Research Workspace standalone web search (no papers attached).
        standalone = self.request(
            "/api/library/research",
            {
                "job": str(uuid4()),
                "ids": [],
                "question": "web-standalone",
                "web_search": True,
                "stream": True,
                "progress": True,
            },
        )
        self.assertEqual(standalone[-1]["type"], "done", standalone)
        self.assertTrue(any("联网搜索" in e.get("stage", "") for e in standalone))
        standalone_res = standalone[-1]["result"]
        self.assertIn("Product Quantization Guide", standalone_res["answer"])
        self.assertEqual(standalone_res["context"]["scanned"], 0)
        self.assertEqual(standalone_res["context"]["webSearches"], 1)

        # 4. Research Workspace with attached paper + web search for knowledge Q&A.
        attached = self.request(
            "/api/library/research",
            {
                "job": str(uuid4()),
                "ids": ["xlj-2"],
                "question": "research-web",
                "share": True,
                "web_search": True,
                "stream": True,
                "progress": True,
            },
        )
        self.assertEqual(attached[-1]["type"], "done", attached)
        self.assertTrue(any("联网搜索" in e.get("stage", "") for e in attached))
        attached_res = attached[-1]["result"]
        self.assertIn("Product Quantization Guide", attached_res["answer"])
        self.assertEqual(attached_res["evidence"], [])
        self.assertEqual(attached_res["context"]["scanned"], 1)
        self.assertEqual(attached_res["context"]["webSearches"], 1)

    def test_cancellation(self):
        data = turn("slow", writable=True)
        req = Request(
            self.url + BASE + "/chat",
            data=encode(data),
            headers={"Content-Type": "application/json", "X-Reader-Action": "1"},
        )
        with urlopen(req, timeout=5) as r:
            self.assertEqual(json.loads(r.readline())["type"], "running")
        self.assertTrue(Model.started.wait(3))
        path = BASE + "/chat/" + data["run_id"]
        self.request(path + "/stop", {})
        stopped = self.request(path)[-1]
        self.assertEqual(stopped["type"], "stopped")
        self.assertFalse(stopped["receipts"])

    def test_quote_and_ambiguity(self):
        for query, count in [("quote", 1), ("ambiguous", 0)]:
            result = self.request(BASE + "/chat", turn(query, writable=True))[-1]
            self.assertEqual(len(result["receipts"]), count, result)

    def test_failures_and_retry(self):
        for q, expected in [
            ("truncated", "error"),
            ("reject", "error"),
            ("retry", "done"),
        ]:
            result = self.request(BASE + "/chat", turn(q))[-1]
            self.assertEqual(result["type"], expected)
            self.assertNotIn(TOKEN, str(result))
        self.assertEqual(
            self.request(BASE + "/chat", turn("legacy", stream_version=1))[-1]["type"],
            "done",
        )

    def test_reader_and_roadmap(self):
        self.assertIn(
            "模拟译文",
            self.request("/api/reader/translate", {"text": "example"}).decode(),
        )
        self.assertIn(
            "模拟译文",
            self.request(
                "/api/reader/ask", {"text": "例子", "context": "evidence"}
            ).decode(),
        )
        self.assertEqual(
            self.request(
                "/api/reader/locate",
                {
                    "text": "Related Work",
                    "highlight": "工作",
                    "translation": "相关工作",
                },
            )["quotes"],
            ["Related Work"],
        )
        self.assertIn(
            "graph TD",
            self.request("/api/reader/repair-diagram", {"source": "graph"})["diagram"],
        )
        data = {
            "papers": [{"id": "xlj-1", "title": "A"}, {"id": "xlj-2", "title": "B"}],
            "folder": "Reading",
        }
        for expected in (0, 2):
            feed = self.request("/api/library/roadmap", data)
            self.assertEqual(feed[-1]["type"], "done", feed)
            self.assertEqual(len(feed[-1]["roadmap"]["nodes"]), 2)
            self.assertEqual(
                sum(item.get("fromCache", False) for item in feed), expected
            )

    def test_sequential_tools_preserve_evidence(self):
        feed = self.request(BASE + "/chat", turn("sequence"))
        self.assertEqual(feed[-1]["type"], "done")
        history = Model.requests[-1]["messages"]
        self.assertEqual(
            [m["role"] for m in history[-4:]],
            ["assistant", "tool", "assistant", "tool"],
        )
        self.assertEqual(json.loads(history[-1]["content"])["page"], 2)
        self.assertEqual(json.loads(history[-3]["content"])[0]["page"], 2)

    def test_concurrent_annotation_retries(self):
        data = turn("multi", writable=True, segments=SEGMENTS)

        def submit(_):
            result = self.request(BASE + "/chat", {**data, "run_id": str(uuid4())})[-1]
            self.assertEqual(result["type"], "done", result)
            return result["receipts"][0]["id"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            ids = list(pool.map(submit, range(2)))
        self.assertEqual(ids[0], ids[1])
        rows = self.request(BASE + "/marks")["marks"]
        self.assertEqual(sum(m["id"] == ids[0] for m in rows), 1)

    def test_stop_roadmap(self):
        path = "/api/library/roadmap"
        data = {"folder": "stop", "papers": [{"id": "slow-card", "title": "B"}]}
        request = Request(
            self.url + path,
            data=encode(data),
            headers={"Content-Type": "application/json", "X-Reader-Action": "1"},
        )
        with urlopen(request, timeout=5) as r:
            job = json.loads(r.readline())["jobId"]
            self.request(path + "/" + job + "/stop", {})
            self.assertEqual(json.loads(r.readline())["type"], "stopped")

    def test_batch_roadmap(self):
        papers = [{"id": f"paper-{i}", "title": "Batch"} for i in range(26)]
        feed = self.request(
            "/api/library/roadmap", {"folder": "Batch", "papers": papers}
        )
        self.assertEqual(sum(e["type"] == "batch_done" for e in feed), 2)
        self.assertEqual(
            [n["paperId"] for n in feed[-1]["roadmap"]["nodes"]],
            [p["id"] for p in papers],
        )

    def test_skill(self):
        path = "/api/library/skill"
        self.assertIn("targets", self.request(path + "/info"))
        self.request(path + "/install", {"target": "../bad"}, status=422)
        self.request(
            path + "/papers/import-url", {"url": "http://127.0.0.1/"}, status=422
        )
        data = {"path": str(self.home / "library/papers/1.pdf"), "folder": "A/B"}
        result = self.request(path + "/papers/import-local", data)
        self.assertEqual(result["paper"]["folder"], "A / B")
        self.assertTrue(self.request(path + "/papers/import-local", data)["duplicate"])
        self.assertEqual(self.request(path + "/papers?folder=A")["total"], 1)
        pid = result["paper"]["id"]
        self.request(path + "/papers/" + pid, {"title": "Paper"}, "PATCH")
        self.assertEqual(
            self.request(
                path + "/papers/batch-organize",
                {"updates": [{"id": pid, "folder": "C"}]},
            )["updatedIds"],
            [pid],
        )

    def test_fulltext_translation_cache_and_export(self):
        base = BASE + "/translation"
        self.assertEqual(self.request(base)["exists"], False)

        # Validate asset upload guards and PNG persistence
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24
        self.request(
            base + "/assets/bad.jpg",
            b"not-a-png",
            "PUT",
            headers={"Content-Type": "image/png"},
            status=422,
        )
        uploaded = self.request(
            base + "/assets/p1-fig-1.png",
            png_bytes,
            "PUT",
            headers={"Content-Type": "image/png"},
        )
        self.assertEqual(uploaded["url"], base + "/assets/p1-fig-1.png")
        self.assertEqual(self.request(base + "/assets/p1-fig-1.png"), png_bytes)

        # Verify block-mode full-text streaming translation endpoint
        stream_out = self.request(
            "/api/reader/translate",
            {
                "mode": "blocks",
                "language": "简体中文",
                "academic": True,
                "text": "[[B:p1-b1]]\nRobots navigate.\n\n[[B:p1-b2]]\nFig. 1. Overview.",
            },
        ).decode()
        self.assertIn("[[B:p1-b1]]", stream_out)
        self.assertIn("译文：Robots navigate.", stream_out)
        self.assertIn("[[B:p1-b2]]", stream_out)

        # Save cached full-text structured document and verify round-trip + ZIP export
        doc = {
            "version": 1,
            "paperId": "xlj-2",
            "title": "Sample Paper 2",
            "pages": 2,
            "parsedPages": 2,
            "language": "简体中文",
            "academic": True,
            "updatedAt": 1700000000,
            "blocks": [
                {
                    "id": "p1-b0",
                    "kind": "title",
                    "level": 1,
                    "page": 1,
                    "y": 0.08,
                    "text": "Sample Paper 2",
                    "translation": "示例论文 2",
                },
                {
                    "id": "p1-b1",
                    "kind": "figure",
                    "page": 1,
                    "y": 0.25,
                    "text": "Fig. 1. Overview",
                    "image": {
                        "asset": "p1-fig-1.png",
                        "url": base + "/assets/p1-fig-1.png",
                        "width": 400,
                        "height": 200,
                        "box": [0.1, 0.25, 0.9, 0.45],
                    },
                    "skipTranslate": True,
                },
                {
                    "id": "p1-b2",
                    "kind": "caption",
                    "page": 1,
                    "y": 0.46,
                    "text": "Fig. 1. Overview.",
                    "translation": "图 1. 概览。",
                    "captionFor": "p1-b1",
                },
                {
                    "id": "p1-b3",
                    "kind": "paragraph",
                    "page": 1,
                    "y": 0.55,
                    "text": "Robots navigate.",
                    "translation": "机器人进行导航。",
                },
                {
                    "id": "p1-b4",
                    "kind": "formula",
                    "page": 1,
                    "y": 0.65,
                    "text": "N+(a|0, Σ) = 2N(a|0, Σ)",
                    "formulaLatex": r"\mathcal{N}^+(a \mid 0, \Sigma) = 2\mathcal{N}(a \mid 0, \Sigma) \tag{4}",
                    "formulaTag": "(4)",
                    "image": {
                        "asset": "p1-eq-1.png",
                        "url": base + "/assets/p1-eq-1.png",
                        "width": 300,
                        "height": 80,
                        "box": [0.2, 0.65, 0.8, 0.72],
                    },
                    "skipTranslate": True,
                },
            ],
        }
        self.request(base, doc, "PUT")
        loaded = self.request(base)
        self.assertTrue(loaded["exists"])
        self.assertEqual(loaded["doc"]["title"], "Sample Paper 2")

        zip_bytes = self.request(base + "/export?mode=bilingual&format=zip")
        with zipfile.ZipFile(BytesIO(zip_bytes)) as zf:
            names = zf.namelist()
            self.assertIn("images/p1-fig-1.png", names)
            self.assertNotIn("images/p1-eq-1.png", names)
            self.assertEqual(zf.read("images/p1-fig-1.png"), png_bytes)
            md_name = next(n for n in names if n.endswith(".md"))
            md_text = zf.read(md_name).decode("utf-8")
            self.assertIn("# Sample Paper 2\n\n# 示例论文 2", md_text)
            self.assertIn("![Fig. 1. Overview](images/p1-fig-1.png)", md_text)
            self.assertIn("Robots navigate.\n\n机器人进行导航。", md_text)
            self.assertIn(
                "$$\n\\mathcal{N}^+(a \\mid 0, \\Sigma) = 2\\mathcal{N}(a \\mid 0, \\Sigma) \\tag{4}\n$$",
                md_text,
            )

        formula_res = self.request(
            "/api/reader/formula",
            {
                "rawText": "N+(a|0, Σ) = 2N(a|0, Σ)",
                "equationTag": "(4)",
                "round": 1,
            },
        )
        self.assertIn(r"\mathcal{N}^+", formula_res["latex"])
        self.assertEqual(formula_res["confidence"], "high")

        self.request(base, method="DELETE")
        self.assertEqual(self.request(base)["exists"], False)

    def test_easyscholar_config_and_cache(self):
        cfg_path = "/api/library/easyscholar/config"
        lookup_path = "/api/library/easyscholar/lookup"

        initial = self.request(cfg_path)
        self.assertEqual(initial["configured"], False)
        self.assertEqual(initial["enabled"], False)
        self.assertNotIn("secretKey", initial)

        # Save key and verify it is never echoed back
        saved = self.request(
            cfg_path,
            {
                "secretKey": "mock-es-secret",
                "enabled": True,
                "metrics": ["ccf", "sciUp", "jcr", "sciif"],
            },
        )
        self.assertTrue(saved["configured"])
        self.assertTrue(saved["enabled"])
        self.assertNotIn("mock-es-secret", json.dumps(saved))

        before = len(Model.scholar_requests)
        first = self.request(lookup_path, {"venues": ["Nature", "Unknown Workshop"]})
        self.assertEqual(len(Model.scholar_requests), before + 2)
        self.assertEqual(first["errors"], [])
        nature = first["items"]["nature"]
        self.assertTrue(nature["found"])
        self.assertEqual(nature["official"]["ccf"], "A")
        self.assertEqual(nature["official"]["sciif"], "18.6")
        self.assertFalse(first["items"]["unknown workshop"]["found"])

        # Second call hits 30-day local disk cache without outbound requests
        second = self.request(lookup_path, {"venues": ["Nature"]})
        self.assertEqual(len(Model.scholar_requests), before + 2)
        self.assertEqual(second["items"]["nature"]["official"]["jcr"], "Q1")

        # Clear key disables live queries cleanly
        cleared = self.request(cfg_path, {"clearKey": True})
        self.assertFalse(cleared["configured"])
        self.assertFalse(cleared["enabled"])
        self.assertNotIn("secretKey", cleared)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--demo":
        with running(int(sys.argv[2])):
            threading.Event().wait()
    else:
        unittest.main(verbosity=2)
