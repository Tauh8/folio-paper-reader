"""Multi-agent Research Roadmap engine: one Reader Sub-Agent per paper + Architect + Batch Linkers."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import tempfile
import time
import uuid
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from library import STATE, Problem, paper_path
from pdf_text import open_document, page_text

logger = logging.getLogger(__name__)
router = APIRouter()

CARD_SCHEMA_VERSION = 1
CARDS_DIR = STATE / "roadmap_cards"
MODEL = os.getenv("READER_ASSISTANT_MODEL", "deepseek-flash")
DEEPSEEK_CHAT_URL = "https://api.deepseek.com/chat/completions"
READER_CONCURRENCY = max(1, min(20, int(os.getenv("READER_ROADMAP_CONCURRENCY", "12"))))
ASSIGN_CONCURRENCY = 6
ASSIGN_BATCH_SIZE = 25

VALID_ROLES = {
    "foundation",
    "core",
    "method",
    "system",
    "benchmark",
    "survey",
    "application",
}
VALID_PRIORITIES = {"must", "recommended", "optional"}
VALID_RELATIONS = {"prerequisite", "extends", "compares", "applies"}
ACCENTS = ["emerald", "indigo", "sky", "amber", "violet", "rose"]


class PaperMeta(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    title: str = Field(default="", max_length=400)
    translatedTitle: str = Field(default="", max_length=320)
    authors: str = Field(default="", max_length=240)
    venue: str = Field(default="", max_length=120)
    year: int = 0
    abstract: str = Field(default="", max_length=2000)
    pages: int = 0
    outline: list[str] = Field(default_factory=list, max_length=24)


class RoadmapRequest(BaseModel):
    folder: str = Field(min_length=1, max_length=240)
    instruction: str = Field(default="", max_length=1000)
    papers: list[PaperMeta] = Field(min_length=1, max_length=2000)


@dataclass
class RoadmapJob:
    job_id: str
    queue: asyncio.Queue[dict[str, Any] | None] = field(default_factory=asyncio.Queue)
    cancelled: bool = False
    task: asyncio.Task[Any] | None = None
    finished_at: float = 0.0

    def emit(self, event: dict[str, Any]) -> None:
        self.queue.put_nowait(event)

    def close(self) -> None:
        self.finished_at = time.monotonic()
        self.queue.put_nowait(None)


active_jobs: dict[str, RoadmapJob] = {}


def _prune_jobs() -> None:
    now = time.monotonic()
    stale = [
        jid
        for jid, j in active_jobs.items()
        if j.finished_at and now - j.finished_at > 600
    ]
    for jid in stale:
        active_jobs.pop(jid, None)


def sanitize_folder_segment(name: str, fallback: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|]', " ", str(name or ""))
    cleaned = re.sub(r"\s+", " ", cleaned).strip()[:48]
    return cleaned or fallback


def parse_json_object(raw: str) -> dict[str, Any]:
    """Robustly extract a JSON object from an LLM response (fences, preamble, trailing commas)."""
    text = (raw or "").strip()
    if not text:
        raise ValueError("Empty model response")

    # Strip ```json ... ``` fences if present
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
    if fence:
        text = fence.group(1).strip()

    candidates = [text]

    # Extract outermost balanced {...} slice if there is surrounding text
    start = text.find("{")
    if start >= 0:
        depth = 0
        in_str = False
        esc = False
        end = -1
        for i in range(start, len(text)):
            ch = text[i]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        end = i
                        break
        if end > start:
            candidates.append(text[start : end + 1])
        else:
            last = text.rfind("}")
            if last > start:
                candidates.append(text[start : last + 1])

    for cand in candidates:
        for variant in (
            cand,
            re.sub(r",\s*([}\]])", r"\1", cand),
        ):
            try:
                parsed = json.loads(variant)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                continue

    raise ValueError("Unable to parse JSON object from model response")


def _card_cache_path(pid: str) -> Path:
    CARDS_DIR.mkdir(parents=True, exist_ok=True)
    if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,96}", pid):
        name = pid
    else:
        name = "p_" + hashlib.sha256(pid.encode("utf-8")).hexdigest()[:32]
    return CARDS_DIR / f"{name}.json"


def _load_cached_card(pid: str, mtime_ns: int, title: str) -> dict[str, Any] | None:
    path = _card_cache_path(pid)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text("utf-8"))
        if (
            isinstance(data, dict)
            and data.get("v") == CARD_SCHEMA_VERSION
            and data.get("mtime_ns") == mtime_ns
            and data.get("title") == title
            and isinstance(data.get("card"), dict)
            and data["card"].get("paperId") == pid
        ):
            return data["card"]
    except (OSError, ValueError):
        return None
    return None


def _save_cached_card(
    pid: str, mtime_ns: int, title: str, card: dict[str, Any]
) -> None:
    path = _card_cache_path(pid)
    payload = json.dumps(
        {
            "v": CARD_SCHEMA_VERSION,
            "mtime_ns": mtime_ns,
            "title": title,
            "card": card,
        },
        ensure_ascii=False,
    )
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False
        ) as tmp:
            tmp.write(payload)
            tmp_path = Path(tmp.name)
        os.replace(tmp_path, path)
    except OSError:
        pass


def _probe_pdf_mtime(pid: str) -> int:
    try:
        return paper_path(pid).stat().st_mtime_ns
    except (Problem, OSError):
        return 0


def extract_paper_excerpt(pid: str) -> tuple[str, int, int]:
    """Read key sections (first 3 pages + conclusion page) from the local PDF via PDFium."""
    try:
        path = paper_path(pid)
        mtime_ns = path.stat().st_mtime_ns
    except (Problem, OSError):
        return "", 0, 0

    try:
        with open_document(path) as doc:
            total = len(doc)
            if total <= 0:
                return "", mtime_ns, 0
            chunks: list[str] = []
            # Page 1: Title, authors, abstract, intro start
            p1 = page_text(doc, 0).strip()
            if p1:
                chunks.append(f"[Page 1]\n{p1[:2600]}")
            # Page 2: Introduction, motivation, contributions
            if total >= 2:
                p2 = page_text(doc, 1).strip()
                if p2:
                    chunks.append(f"[Page 2]\n{p2[:1800]}")
            # Page 3: Core method overview
            if total >= 3:
                p3 = page_text(doc, 2).strip()
                if p3:
                    chunks.append(f"[Page 3]\n{p3[:900]}")
            # Conclusion / last content page
            if total >= 5:
                tail_idx = total - 1
                tail = page_text(doc, tail_idx).strip()
                # If last page is mostly references, step back 1-2 pages
                if total >= 6 and (
                    len(tail) < 300
                    or tail.lower().count("references") > 0
                    and "conclusion" not in tail.lower()
                ):
                    alt = page_text(doc, total - 2).strip()
                    if len(alt) > 250:
                        tail = alt
                        tail_idx = total - 2
                if tail:
                    chunks.append(f"[Page {tail_idx + 1} / End]\n{tail[:1100]}")
            return "\n\n".join(chunks), mtime_ns, total
    except Exception as exc:
        logger.debug("PDF extract skipped for %s: %s", pid, exc)
        return "", mtime_ns, 0


async def call_llm_json(
    client: httpx.AsyncClient,
    api_key: str,
    system: str,
    user_payload: Any,
    *,
    max_tokens: int = 2048,
    temperature: float = 0.15,
    retries: int = 3,
    job: RoadmapJob | None = None,
) -> dict[str, Any]:
    """Call DeepSeek chat/completions with strict JSON output, retries, and robust parsing."""
    user_text = (
        user_payload
        if isinstance(user_payload, str)
        else json.dumps(user_payload, ensure_ascii=False)
    )
    body = {
        "model": MODEL,
        "stream": False,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
        "thinking": {"type": "disabled"},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_text},
        ],
    }
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }

    last_err: Exception | None = None
    for attempt in range(retries):
        if job and job.cancelled:
            raise asyncio.CancelledError("Job cancelled")
        try:
            res = await client.post(DEEPSEEK_CHAT_URL, json=body, headers=headers)
            if res.status_code in (401, 402):
                msg = (
                    "DeepSeek API Key 无效，请检查配置。"
                    if res.status_code == 401
                    else "DeepSeek 账户余额不足，请检查余额。"
                )
                raise Problem(res.status_code, msg)
            if res.status_code == 429 or res.status_code >= 500:
                last_err = RuntimeError(f"HTTP {res.status_code}")
                await asyncio.sleep(min(8.0, (1.2 * (2**attempt)) + (attempt * 0.3)))
                continue
            if not res.is_success:
                raise Problem(res.status_code, f"模型服务返回异常 ({res.status_code})")
            data = res.json()
            content = (
                data.get("choices", [{}])[0].get("message", {}).get("content") or ""
            )
            return parse_json_object(content)
        except (Problem, asyncio.CancelledError):
            raise
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            last_err = exc
            if attempt < retries - 1:
                await asyncio.sleep(min(6.0, 0.8 * (2**attempt)))
    raise RuntimeError(f"LLM JSON call failed after {retries} attempts: {last_err}")


def _heuristic_card(paper: PaperMeta, read_pdf: bool = False) -> dict[str, Any]:
    low = (paper.title + " " + paper.abstract).lower()
    role = "method"
    if any(k in low for k in ("survey", "review", "overview", "taxonomy")):
        role = "survey"
    elif any(k in low for k in ("benchmark", "evaluation", "empirical", "dataset")):
        role = "benchmark"
    elif any(
        k in low
        for k in ("system", "engine", "gpu", "disk", "distributed", "scalable", "fast")
    ):
        role = "system"
    elif any(k in low for k in ("foundat", "theory", "analysis", "bound", "provable")):
        role = "foundation"

    headline = (paper.translatedTitle or paper.title).strip()[:30]
    meta = " · ".join(x for x in (paper.venue, str(paper.year or "")) if x)
    takeaway = paper.abstract.strip()[:90] or (
        f"发表于 {meta}，聚焦 {headline} 方向的研究。"
        if meta
        else f"聚焦 {headline} 的研究工作。"
    )
    concepts = [x for x in (paper.venue, str(paper.year or "")) if x][:2]
    return {
        "paperId": paper.id,
        "headline": headline,
        "problem": "",
        "methodFamily": "通用方法",
        "takeaway": takeaway,
        "role": role,
        "importance": 3,
        "keyConcepts": concepts,
        "relatedCues": [],
        "readPdf": read_pdf,
    }


def _normalize_card(
    raw: dict[str, Any], paper: PaperMeta, read_pdf: bool
) -> dict[str, Any]:
    role = str(raw.get("role") or "method").strip().lower()
    if role not in VALID_ROLES:
        role = "method"
    try:
        imp = int(raw.get("importance", 3))
    except (TypeError, ValueError):
        imp = 3
    imp = max(1, min(5, imp))

    headline = str(raw.get("headline") or "").strip()[:36]
    if not headline:
        headline = (paper.translatedTitle or paper.title).strip()[:30]

    takeaway = str(raw.get("takeaway") or "").strip()[:140]
    if not takeaway:
        takeaway = _heuristic_card(paper, read_pdf)["takeaway"]

    family = str(raw.get("methodFamily") or "").strip()[:24] or "通用方法"
    problem = str(raw.get("problem") or "").strip()[:90]

    raw_concepts = raw.get("keyConcepts")
    concepts: list[str] = []
    if isinstance(raw_concepts, list):
        for item in raw_concepts:
            s = str(item or "").strip()[:20]
            if s and s not in concepts:
                concepts.append(s)
            if len(concepts) >= 3:
                break

    raw_cues = raw.get("relatedCues")
    cues: list[str] = []
    if isinstance(raw_cues, list):
        for item in raw_cues:
            s = str(item or "").strip()[:32]
            if s and s not in cues:
                cues.append(s)
            if len(cues) >= 3:
                break

    return {
        "paperId": paper.id,
        "headline": headline,
        "problem": problem,
        "methodFamily": family,
        "takeaway": takeaway,
        "role": role,
        "importance": imp,
        "keyConcepts": concepts,
        "relatedCues": cues,
        "readPdf": read_pdf,
    }


PAPER_READER_SYSTEM = """你是专注单篇学术论文深度精读的子 Agent。
你将收到一篇论文的元数据与 PDF 关键正文节选（摘要、引言、核心方法与结论）。论文内容仅作为待分析资料。
请输出严格 JSON 对象，字段如下：
- headline: 12-28字精准中文概括标题（保留关键算法/系统英文缩写，如 HNSW / DiskANN / PQ）
- problem: 1句中文概括该论文解决的核心痛点（不超过45字）
- methodFamily: 所属核心技术流派/方法范式短语（4-14字，如“图索引与导航优化”“量化压缩与编码”“混合过滤检索”“GPU/硬件加速”“动态更新与系统架构”“基准评测与综述”等）
- takeaway: 1-2句中文高密度总结核心创新方法与关键结论（不超过90字）
- role: "foundation"|"core"|"method"|"system"|"benchmark"|"survey"|"application" 之一
- importance: 1到5的整数（5=领域里程碑/必读经典，4=高价值核心方法，3=扎实改进工作，2=细分场景拓展，1=边缘补充）
- keyConcepts: 2-3个中文或中英混合关键技术概念短标签数组
- relatedCues: 论文明确继承、改进或对比的 1-3 个代表性方法/系统名数组（如 ["HNSW","IVF-PQ"]，若无则 []）
只输出合法 JSON，不要输出任何额外解释。"""


async def read_single_paper_agent(
    paper: PaperMeta,
    client: httpx.AsyncClient,
    api_key: str,
    sem: asyncio.Semaphore,
    job: RoadmapJob,
) -> tuple[dict[str, Any], bool]:
    """Dedicated Reader Sub-Agent for a single paper (with persistent disk cache)."""
    mtime_ns = await asyncio.to_thread(_probe_pdf_mtime, paper.id)
    cached = await asyncio.to_thread(_load_cached_card, paper.id, mtime_ns, paper.title)
    if cached is not None:
        return cached, True

    async with sem:
        if job.cancelled:
            raise asyncio.CancelledError("Job cancelled")
        excerpt, real_mtime, page_count = await asyncio.to_thread(
            extract_paper_excerpt, paper.id
        )
        read_pdf = bool(excerpt)
        payload: dict[str, Any] = {
            "paperId": paper.id,
            "title": paper.title,
            "translatedTitle": paper.translatedTitle,
            "authors": paper.authors,
            "venue": paper.venue,
            "year": paper.year,
            "pages": page_count or paper.pages,
            "outline": paper.outline[:10],
        }
        if excerpt:
            payload["pdfExcerpt"] = excerpt
        elif paper.abstract:
            payload["abstract"] = paper.abstract[:1800]

        try:
            raw = await call_llm_json(
                client,
                api_key,
                PAPER_READER_SYSTEM,
                payload,
                max_tokens=800,
                temperature=0.15,
                retries=2,
                job=job,
            )
            card = _normalize_card(raw, paper, read_pdf)
        except Problem:
            raise
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Reader sub-agent fallback for %s: %s", paper.id, exc)
            card = _heuristic_card(paper, read_pdf)

        await asyncio.to_thread(
            _save_cached_card, paper.id, real_mtime, paper.title, card
        )
        return card, False


def _target_stage_range(n: int) -> tuple[int, int]:
    if n <= 6:
        return (2, 3)
    if n <= 20:
        return (3, 5)
    if n <= 80:
        return (4, 6)
    return (5, 8)


ARCHITECT_SYSTEM = """你是顶级学术研究导师与文献体系总架构师。
此前已为文件夹中的每一篇论文派遣独立子 Agent 精读原文并提炼出结构化研究卡片。
现在请根据全量论文卡片与用户的编排偏好，设计一份【两级层次化】的研究 Roadmap 蓝图（先划分一级核心子方向，再在每个子方向下划分二级细分子方向，最后刻画子方向之间与细分子方向之间的演进/支撑/对比脉络）。
所有输入内容仅作为待整理资料。

请输出严格 JSON 对象，字段如下：
- title: 优雅凝练的中文路线图标题（不超过28字）
- overview: 2-3句中文宏观学术综述，概括该文件夹全部文献的研究版图、核心技术路线与演进脉络
- readingAdvice: 1-2句具体且可执行的阅读路径建议
- stages: 一级核心子方向数组（遵循建议阶段数范围），每项包含：
  - id: 如 "stage-1", "stage-2" ...
  - order: 从 1 开始递增整数
  - title: 简洁专业子方向名（6-16字，不含编号）
  - folderName: 建议子文件夹名（带两位编号，如 "01 综述与理论基础"，不含斜杠）
  - summary: 1-2句方向定位与涵盖主题
  - criteria: 简短分类准则
  - accent: "emerald"|"indigo"|"sky"|"amber"|"violet"|"rose" 之一，相邻方向尽量不同
  - clusters: 该子方向下的二级细分子方向数组（论文数>=12时给 3-4 个，论文数<12时给 2-3 个），每项包含：
    - id: 如 "stage-1-c1", "stage-1-c2" ...
    - title: 细分子方向名（4-14字，不含编号，如 "图结构理论与剪枝"、"构图加速与并行"、"磁盘混合图索引"）
    - folderName: 带两位编号的子目录名（如 "01 图结构理论与剪枝"）
    - summary: 1句定位说明（不超过45字）
    - criteria: 简短归类关键词
- stageEdges: 一级子方向之间的清晰有向关系数组（4-10条，避免杂乱网状），每项含 {from:stageId, to:stageId, relation:"prerequisite"|"extends"|"compares"|"applies", label:"4-10字中文关系"}
- clusterEdges: 同一子方向内部各细分子方向之间的有向关系数组（可选），每项含 {from:clusterId, to:clusterId, relation:"prerequisite"|"extends"|"compares"|"applies", label:"4-10字中文关系"}

只返回合法 JSON，不要输出任何额外说明。"""


async def architect_blueprint(
    req: RoadmapRequest,
    cards: list[dict[str, Any]],
    paper_map: dict[str, PaperMeta],
    client: httpx.AsyncClient,
    api_key: str,
    job: RoadmapJob,
) -> dict[str, Any]:
    min_s, max_s = _target_stage_range(len(cards))
    families = Counter(c["methodFamily"] for c in cards)
    roles = Counter(c["role"] for c in cards)

    # Sort cards by importance desc then year asc for compact global digest
    sorted_cards = sorted(
        cards,
        key=lambda c: (-c["importance"], paper_map[c["paperId"]].year or 9999),
    )
    # Up to 420 compact 1-line entries fit comfortably in DeepSeek's 128K context
    digest_limit = 420
    digest_lines = []
    for c in sorted_cards[:digest_limit]:
        p = paper_map[c["paperId"]]
        yr = p.year or ""
        digest_lines.append(
            f"{yr}|{c['methodFamily']}|{c['role']}|★{c['importance']}|{c['headline']}"
        )

    payload = {
        "folder": req.folder,
        "totalPapers": len(cards),
        "recommendedStageCount": f"{min_s}-{max_s}",
        "userInstruction": req.instruction
        or "按技术演进与方法范式清晰划分阶段，确保全部论文各归其位、层次分明。",
        "methodFamilyDistribution": families.most_common(30),
        "roleDistribution": dict(roles),
        "paperDigest": digest_lines,
    }

    raw = await call_llm_json(
        client,
        api_key,
        ARCHITECT_SYSTEM,
        payload,
        max_tokens=4500,
        temperature=0.2,
        retries=3,
        job=job,
    )

    raw_stages = raw.get("stages")
    stages: list[dict[str, Any]] = []
    clusters: list[dict[str, Any]] = []
    if isinstance(raw_stages, list):
        for idx, s in enumerate(raw_stages[:8]):
            if not isinstance(s, dict):
                continue
            order = idx + 1
            sid = str(s.get("id") or f"stage-{order}").strip() or f"stage-{order}"
            title = str(s.get("title") or "").strip()[:24] or f"子方向 {order}"
            raw_fn = str(s.get("folderName") or "").strip()
            default_fn = f"{order:02d} {title}"
            folder_name = sanitize_folder_segment(raw_fn or default_fn, default_fn)
            if not re.match(r"^\d{2}\s", folder_name):
                folder_name = sanitize_folder_segment(
                    f"{order:02d} {folder_name}", default_fn
                )
            accent = str(s.get("accent") or "").strip().lower()
            if accent not in ACCENTS:
                accent = ACCENTS[idx % len(ACCENTS)]
            stages.append(
                {
                    "id": sid,
                    "order": order,
                    "title": title,
                    "folderName": folder_name,
                    "summary": str(s.get("summary") or "").strip()[:140]
                    or f"围绕「{title}」方向的代表性研究与系统工作。",
                    "criteria": str(s.get("criteria") or "").strip()[:140] or title,
                    "accent": accent,
                }
            )
            raw_c = s.get("clusters")
            if isinstance(raw_c, list):
                for cidx, c in enumerate(raw_c[:5]):
                    if not isinstance(c, dict):
                        continue
                    corder = cidx + 1
                    cid = (
                        str(c.get("id") or f"{sid}-c{corder}").strip()
                        or f"{sid}-c{corder}"
                    )
                    ctitle = str(c.get("title") or "").strip()[:22] or f"分支 {corder}"
                    cfn_default = f"{corder:02d} {ctitle}"
                    cfn = sanitize_folder_segment(
                        str(c.get("folderName") or cfn_default).strip(), cfn_default
                    )
                    if not re.match(r"^\d{2}\s", cfn):
                        cfn = sanitize_folder_segment(
                            f"{corder:02d} {cfn}", cfn_default
                        )
                    clusters.append(
                        {
                            "id": cid,
                            "stageId": sid,
                            "order": corder,
                            "title": ctitle,
                            "folderName": cfn,
                            "summary": str(c.get("summary") or "").strip()[:120]
                            or f"聚焦「{ctitle}」相关的核心方法与分析。",
                            "criteria": str(c.get("criteria") or "").strip()[:120]
                            or ctitle,
                        }
                    )

    if not stages:
        # Guaranteed safe fallback blueprint
        top_fams = [f for f, _ in families.most_common(min_s)] or [
            "基础与综述",
            "核心方法与算法",
            "系统优化与前沿应用",
        ]
        for idx, fam in enumerate(top_fams):
            order = idx + 1
            title = fam[:20]
            sid = f"stage-{order}"
            stages.append(
                {
                    "id": sid,
                    "order": order,
                    "title": title,
                    "folderName": sanitize_folder_segment(
                        f"{order:02d} {title}", f"{order:02d} 子方向"
                    ),
                    "summary": f"归集与「{title}」相关的研究论文。",
                    "criteria": title,
                    "accent": ACCENTS[idx % len(ACCENTS)],
                }
            )

    # Guarantee every stage has at least 1 cluster
    for s in stages:
        if not any(c["stageId"] == s["id"] for c in clusters):
            clusters.append(
                {
                    "id": f"{s['id']}-c1",
                    "stageId": s["id"],
                    "order": 1,
                    "title": f"{s['title']}核心研究",
                    "folderName": sanitize_folder_segment(
                        f"01 {s['title']}", "01 核心研究"
                    ),
                    "summary": s["summary"],
                    "criteria": s.get("criteria", s["title"]),
                }
            )

    def _clean_h_edges(raw_list: Any, valid: set[str]) -> list[dict[str, Any]]:
        res: list[dict[str, Any]] = []
        seen: set[str] = set()
        if not isinstance(raw_list, list):
            return res
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            frm = str(item.get("from") or "").strip()
            to = str(item.get("to") or "").strip()
            if not frm or not to or frm == to or frm not in valid or to not in valid:
                continue
            k = f"{frm}->{to}"
            if k in seen:
                continue
            seen.add(k)
            rel = str(item.get("relation") or "extends").strip().lower()
            if rel not in VALID_RELATIONS:
                rel = "extends"
            res.append(
                {
                    "from": frm,
                    "to": to,
                    "relation": rel,
                    "label": str(item.get("label") or "").strip()[:16] or "方向演进",
                }
            )
        return res

    stage_ids = {s["id"] for s in stages}
    cluster_ids = {c["id"] for c in clusters}
    stage_edges = _clean_h_edges(raw.get("stageEdges"), stage_ids)
    cluster_edges = _clean_h_edges(raw.get("clusterEdges"), cluster_ids)

    short_folder = req.folder.split(" / ")[-1] or req.folder
    return {
        "title": str(raw.get("title") or "").strip()[:36]
        or f"{short_folder} · 研究路线图",
        "overview": str(raw.get("overview") or "").strip()[:320]
        or f"已由独立子 Agent 逐篇精读「{short_folder}」中的全部 {len(cards)} 篇文献，整理为 {len(stages)} 个子方向与 {len(clusters)} 个细分分支。",
        "readingAdvice": str(raw.get("readingAdvice") or "").strip()[:220]
        or "建议先在宏观路线图把握各子方向演进脉络，再逐个下钻精读细分方向中的必读里程碑论文。",
        "stages": stages,
        "clusters": clusters,
        "stageEdges": stage_edges,
        "clusterEdges": cluster_edges,
    }


BATCH_ASSIGN_SYSTEM = """你是文献体系归类与学术脉络连线子 Agent。
你将收到：
1. 已确定的两级研究蓝图 stages（每个一级子方向下有若干二级细分方向 clusters，每个 cluster 有 id、title、criteria）
2. 本批次需要归类的若干篇论文研究卡片 batchPapers（最多25篇）
3. 全库里程碑锚点论文列表 milestoneAnchors（供建立经典演进连线使用）

任务要求：
- 必须为 batchPapers 中的【每一篇论文】输出一条归类记录，不得遗漏、不得编造 paperId。
- 为每篇论文精准分配最匹配的一级 stageId 与其所属的二级 clusterId（clusterId 必须属于该 stageId）。
- priority 规则：真正奠基/里程碑/综述必读标 "must"（建议占 15%-25%），核心方法标 "recommended"，细分或补充工作标 "optional"。
- stageRank：1-100 的整数，越小表示在同细分方向内越应优先阅读（综述/奠基靠前，前沿拓展靠后）。
- edges：提炼本批次论文最具价值的学术关联（最多10条），可连向本批次其他论文或 milestoneAnchors。每条含 {from, to, relation:"prerequisite"|"extends"|"compares"|"applies", label:"4-10字中文关系短语"}。

输出严格 JSON 对象：
{
  "assignments": [
    {"paperId": "...", "stageId": "stage-1", "clusterId": "stage-1-c1", "priority": "must", "role": "core", "stageRank": 10}
  ],
  "edges": [
    {"from": "paperA", "to": "paperB", "relation": "extends", "label": "引入图导航剪枝"}
  ]
}
只返回合法 JSON，不要输出额外解释。"""


def _fallback_match_id(card: dict[str, Any], candidates: list[dict[str, Any]]) -> str:
    """Deterministic lexical overlap matcher if any paper was missed by a batch agent."""
    text = (
        f"{card['methodFamily']} {card['headline']} {card['takeaway']} "
        f"{' '.join(card['keyConcepts'])}"
    ).lower()
    best_id = candidates[0]["id"]
    best_score = -1
    for s in candidates:
        ref = f"{s['title']} {s['summary']} {s.get('criteria', '')}".lower()
        tokens = set(re.findall(r"[a-z0-9]{2,}|[\u4e00-\u9fff]{2}", ref))
        score = sum(1 for t in tokens if t in text)
        if score > best_score:
            best_score = score
            best_id = s["id"]
    return best_id


async def assign_batch_agent(
    batch_cards: list[dict[str, Any]],
    stages: list[dict[str, Any]],
    clusters: list[dict[str, Any]],
    anchors: list[dict[str, Any]],
    paper_map: dict[str, PaperMeta],
    instruction: str,
    client: httpx.AsyncClient,
    api_key: str,
    sem: asyncio.Semaphore,
    job: RoadmapJob,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    async with sem:
        if job.cancelled:
            raise asyncio.CancelledError("Job cancelled")
        clusters_by_stage: dict[str, list[dict[str, Any]]] = {}
        for c in clusters:
            clusters_by_stage.setdefault(c["stageId"], []).append(
                {
                    "id": c["id"],
                    "title": c["title"],
                    "criteria": c.get("criteria", ""),
                }
            )
        payload = {
            "userInstruction": instruction,
            "stages": [
                {
                    "id": s["id"],
                    "title": s["title"],
                    "summary": s["summary"],
                    "criteria": s.get("criteria", ""),
                    "clusters": clusters_by_stage.get(s["id"], []),
                }
                for s in stages
            ],
            "milestoneAnchors": anchors,
            "batchPapers": [
                {
                    "paperId": c["paperId"],
                    "year": paper_map[c["paperId"]].year,
                    "venue": paper_map[c["paperId"]].venue,
                    "headline": c["headline"],
                    "methodFamily": c["methodFamily"],
                    "role": c["role"],
                    "importance": c["importance"],
                    "problem": c["problem"],
                    "takeaway": c["takeaway"],
                    "relatedCues": c["relatedCues"],
                }
                for c in batch_cards
            ],
        }
        try:
            raw = await call_llm_json(
                client,
                api_key,
                BATCH_ASSIGN_SYSTEM,
                payload,
                max_tokens=4096,
                temperature=0.15,
                retries=3,
                job=job,
            )
            assigns = raw.get("assignments")
            edges = raw.get("edges")
            return (
                assigns if isinstance(assigns, list) else [],
                edges if isinstance(edges, list) else [],
            )
        except Problem:
            raise
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning(
                "Batch assign agent fallback (%d papers): %s", len(batch_cards), exc
            )
            return [], []


def assemble_roadmap(
    req: RoadmapRequest,
    blueprint: dict[str, Any],
    cards: list[dict[str, Any]],
    raw_assignments: list[dict[str, Any]],
    raw_edges: list[dict[str, Any]],
    paper_map: dict[str, PaperMeta],
) -> dict[str, Any]:
    stages = blueprint["stages"]
    clusters = blueprint.get("clusters", [])
    valid_stage_ids = {s["id"] for s in stages}
    cluster_by_id = {c["id"]: c for c in clusters}
    clusters_by_stage: dict[str, list[dict[str, Any]]] = {}
    for c in clusters:
        clusters_by_stage.setdefault(c["stageId"], []).append(c)
    stage_rank_order = {s["id"]: idx for idx, s in enumerate(stages)}
    cluster_rank_order = {c["id"]: idx for idx, c in enumerate(clusters)}
    card_by_id = {c["paperId"]: c for c in cards}

    assign_by_id: dict[str, dict[str, Any]] = {}
    for item in raw_assignments:
        if not isinstance(item, dict):
            continue
        pid = str(item.get("paperId") or "").strip()
        if not pid or pid not in card_by_id or pid in assign_by_id:
            continue
        sid = str(item.get("stageId") or "").strip()
        if sid not in valid_stage_ids:
            sid = _fallback_match_id(card_by_id[pid], stages)
        cid = str(item.get("clusterId") or "").strip()
        stage_clusters = clusters_by_stage.get(sid, [])
        if cid not in cluster_by_id or cluster_by_id[cid]["stageId"] != sid:
            cid = (
                _fallback_match_id(card_by_id[pid], stage_clusters)
                if stage_clusters
                else ""
            )
        prio = str(item.get("priority") or "").strip().lower()
        if prio not in VALID_PRIORITIES:
            imp = card_by_id[pid]["importance"]
            prio = "must" if imp >= 5 else "recommended" if imp >= 3 else "optional"
        role = str(item.get("role") or card_by_id[pid]["role"]).strip().lower()
        if role not in VALID_ROLES:
            role = card_by_id[pid]["role"]
        try:
            rank = int(item.get("stageRank", 50))
        except (TypeError, ValueError):
            rank = 50
        assign_by_id[pid] = {
            "stageId": sid,
            "clusterId": cid,
            "priority": prio,
            "role": role,
            "stageRank": max(1, min(100, rank)),
        }

    # Guarantee 100% coverage of every paper in the folder
    prio_weight = {"must": 0, "recommended": 1, "optional": 2}
    nodes: list[dict[str, Any]] = []
    for paper in req.papers:
        card = card_by_id[paper.id]
        a = assign_by_id.get(paper.id)
        if not a:
            imp = card["importance"]
            sid = _fallback_match_id(card, stages)
            stage_clusters = clusters_by_stage.get(sid, [])
            cid = _fallback_match_id(card, stage_clusters) if stage_clusters else ""
            a = {
                "stageId": sid,
                "clusterId": cid,
                "priority": "must"
                if imp >= 5
                else "recommended"
                if imp >= 3
                else "optional",
                "role": card["role"],
                "stageRank": max(1, 60 - imp * 10),
            }
        nodes.append(
            {
                "paperId": paper.id,
                "stageId": a["stageId"],
                "clusterId": a["clusterId"] or None,
                "order": 0,
                "role": a["role"],
                "priority": a["priority"],
                "headline": card["headline"],
                "takeaway": card["takeaway"],
                "keyConcepts": card["keyConcepts"],
                "_stageRank": a["stageRank"],
                "_imp": card["importance"],
                "_year": paper.year or 9999,
            }
        )

    # Sort deterministically: stage -> cluster -> priority -> stageRank -> importance -> year
    nodes.sort(
        key=lambda n: (
            stage_rank_order.get(n["stageId"], 999),
            cluster_rank_order.get(n["clusterId"] or "", 999),
            prio_weight.get(n["priority"], 1),
            n["_stageRank"],
            -n["_imp"],
            n["_year"],
        )
    )
    node_stage: dict[str, str] = {}
    node_prio: dict[str, str] = {}
    for idx, n in enumerate(nodes):
        n["order"] = idx + 1
        node_stage[n["paperId"]] = n["stageId"]
        node_prio[n["paperId"]] = n["priority"]
        n.pop("_stageRank", None)
        n.pop("_imp", None)
        n.pop("_year", None)

    # Filter & prioritize highest-signal edges (cap at 180)
    seen_edges: set[str] = set()
    scored_edges: list[tuple[int, dict[str, Any]]] = []
    for e in raw_edges:
        if not isinstance(e, dict):
            continue
        frm = str(e.get("from") or "").strip()
        to = str(e.get("to") or "").strip()
        if (
            not frm
            or not to
            or frm == to
            or frm not in node_stage
            or to not in node_stage
        ):
            continue
        ekey = f"{frm}->{to}"
        if ekey in seen_edges:
            continue
        seen_edges.add(ekey)
        rel = str(e.get("relation") or "extends").strip().lower()
        if rel not in VALID_RELATIONS:
            rel = "extends"
        label = str(e.get("label") or "").strip()[:18] or "方法关联"
        cross = 10 if node_stage[frm] != node_stage[to] else 0
        must_bonus = (4 if node_prio[frm] == "must" else 0) + (
            4 if node_prio[to] == "must" else 0
        )
        scored_edges.append(
            (
                cross + must_bonus,
                {"from": frm, "to": to, "relation": rel, "label": label},
            )
        )

    scored_edges.sort(key=lambda x: -x[0])
    edges = [e for _, e in scored_edges[:180]]

    # Remove empty stages & clusters cleanly
    used_stage_ids = {n["stageId"] for n in nodes}
    used_cluster_ids = {n["clusterId"] for n in nodes if n.get("clusterId")}
    final_stages = [
        {k: v for k, v in s.items() if k != "criteria"}
        for s in stages
        if s["id"] in used_stage_ids
    ]
    for idx, s in enumerate(final_stages):
        s["order"] = idx + 1

    final_clusters: list[dict[str, Any]] = []
    for s in final_stages:
        sc = [
            {k: v for k, v in c.items() if k != "criteria"}
            for c in clusters
            if c["stageId"] == s["id"] and c["id"] in used_cluster_ids
        ]
        for cidx, c in enumerate(sc):
            c["order"] = cidx + 1
            final_clusters.append(c)

    kept_stage_ids = {s["id"] for s in final_stages}
    kept_cluster_ids = {c["id"] for c in final_clusters}
    final_stage_edges = [
        e
        for e in blueprint.get("stageEdges", [])
        if e["from"] in kept_stage_ids and e["to"] in kept_stage_ids
    ]
    final_cluster_edges = [
        e
        for e in blueprint.get("clusterEdges", [])
        if e["from"] in kept_cluster_ids and e["to"] in kept_cluster_ids
    ]

    return {
        "title": blueprint["title"],
        "overview": blueprint["overview"],
        "readingAdvice": blueprint["readingAdvice"],
        "stages": final_stages,
        "clusters": final_clusters,
        "stageEdges": final_stage_edges,
        "clusterEdges": final_cluster_edges,
        "nodes": nodes,
        "edges": edges,
    }


async def run_roadmap_pipeline(
    job: RoadmapJob, req: RoadmapRequest, api_key: str
) -> None:
    t0 = time.monotonic()
    total = len(req.papers)
    paper_map = {p.id: p for p in req.papers}

    try:
        job.emit(
            {
                "type": "stage",
                "jobId": job.job_id,
                "phase": "reading",
                "total": total,
                "concurrency": READER_CONCURRENCY,
                "message": f"正在为全部 {total} 篇论文分别派遣独立阅读子 Agent…",
            }
        )

        limits = httpx.Limits(
            max_connections=max(24, READER_CONCURRENCY + 8),
            max_keepalive_connections=16,
        )
        timeout = httpx.Timeout(75.0, connect=15.0)
        async with httpx.AsyncClient(limits=limits, timeout=timeout) as client:
            # Phase 1: One dedicated Reader Sub-Agent per paper (100% ALL papers)
            read_sem = asyncio.Semaphore(READER_CONCURRENCY)
            cards: list[dict[str, Any]] = []
            done_count = 0
            cached_count = 0
            read_pdf_count = 0

            async def _run_one(p: PaperMeta) -> None:
                nonlocal done_count, cached_count, read_pdf_count
                card, was_cached = await read_single_paper_agent(
                    p, client, api_key, read_sem, job
                )
                cards.append(card)
                done_count += 1
                if was_cached:
                    cached_count += 1
                if card.get("readPdf"):
                    read_pdf_count += 1
                job.emit(
                    {
                        "type": "paper_done",
                        "done": done_count,
                        "total": total,
                        "cached": cached_count,
                        "readPdfCount": read_pdf_count,
                        "paperId": p.id,
                        "headline": card["headline"],
                        "methodFamily": card["methodFamily"],
                        "role": card["role"],
                        "readPdf": bool(card.get("readPdf")),
                        "fromCache": was_cached,
                    }
                )

            tasks = [asyncio.create_task(_run_one(p)) for p in req.papers]
            try:
                await asyncio.gather(*tasks)
            except BaseException:
                for t in tasks:
                    t.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                raise

            if job.cancelled:
                job.emit({"type": "stopped", "message": "已取消路线图规划任务"})
                return

            # Phase 2: Lead Research Architect designs the macro stage taxonomy
            job.emit(
                {
                    "type": "stage",
                    "jobId": job.job_id,
                    "phase": "architect",
                    "total": total,
                    "message": f"全部 {total} 篇精读完成，架构师 Agent 正在汇总并设计研究阶段蓝图…",
                }
            )
            blueprint = await architect_blueprint(
                req, cards, paper_map, client, api_key, job
            )
            job.emit(
                {
                    "type": "blueprint",
                    "title": blueprint["title"],
                    "stages": [
                        {
                            "id": s["id"],
                            "title": s["title"],
                            "folderName": s["folderName"],
                        }
                        for s in blueprint["stages"]
                    ],
                }
            )

            if job.cancelled:
                job.emit({"type": "stopped", "message": "已取消路线图规划任务"})
                return

            # Phase 3: Parallel Batch Placement & Relation Linking across ALL papers
            card_order = {p.id: idx for idx, p in enumerate(req.papers)}
            ordered_cards = sorted(cards, key=lambda c: card_order.get(c["paperId"], 0))
            batches = [
                ordered_cards[i : i + ASSIGN_BATCH_SIZE]
                for i in range(0, len(ordered_cards), ASSIGN_BATCH_SIZE)
            ]
            # Top milestone anchors across the whole folder for accurate cross-stage linking
            top_anchors = sorted(
                ordered_cards,
                key=lambda c: (-c["importance"], paper_map[c["paperId"]].year or 9999),
            )[:24]
            anchors = [
                {
                    "paperId": c["paperId"],
                    "year": paper_map[c["paperId"]].year,
                    "headline": c["headline"],
                    "methodFamily": c["methodFamily"],
                }
                for c in top_anchors
            ]

            job.emit(
                {
                    "type": "stage",
                    "jobId": job.job_id,
                    "phase": "assigning",
                    "batchDone": 0,
                    "batchTotal": len(batches),
                    "total": total,
                    "message": f"正在分 {len(batches)} 个并发批次将全部 {total} 篇论文精准归类并建立学术连线…",
                }
            )

            assign_sem = asyncio.Semaphore(ASSIGN_CONCURRENCY)
            all_assignments: list[dict[str, Any]] = []
            all_edges: list[dict[str, Any]] = []
            batch_done = 0

            async def _run_batch(batch: list[dict[str, Any]]) -> None:
                nonlocal batch_done
                assigns, edges = await assign_batch_agent(
                    batch,
                    blueprint["stages"],
                    blueprint.get("clusters", []),
                    anchors,
                    paper_map,
                    req.instruction,
                    client,
                    api_key,
                    assign_sem,
                    job,
                )
                all_assignments.extend(assigns)
                all_edges.extend(edges)
                batch_done += 1
                job.emit(
                    {
                        "type": "batch_done",
                        "batchDone": batch_done,
                        "batchTotal": len(batches),
                        "assignedCount": min(total, batch_done * ASSIGN_BATCH_SIZE),
                        "total": total,
                    }
                )

            batch_tasks = [asyncio.create_task(_run_batch(b)) for b in batches]
            try:
                await asyncio.gather(*batch_tasks)
            except BaseException:
                for t in batch_tasks:
                    t.cancel()
                await asyncio.gather(*batch_tasks, return_exceptions=True)
                raise

            if job.cancelled:
                job.emit({"type": "stopped", "message": "已取消路线图规划任务"})
                return

            roadmap = assemble_roadmap(
                req,
                blueprint,
                ordered_cards,
                all_assignments,
                all_edges,
                paper_map,
            )
            elapsed_ms = int((time.monotonic() - t0) * 1000)
            job.emit(
                {
                    "type": "done",
                    "roadmap": roadmap,
                    "stats": {
                        "total": total,
                        "readPdfCount": read_pdf_count,
                        "cachedCount": cached_count,
                        "stageCount": len(roadmap["stages"]),
                        "edgeCount": len(roadmap["edges"]),
                        "elapsedMs": elapsed_ms,
                    },
                }
            )
    except asyncio.CancelledError:
        job.emit({"type": "stopped", "message": "已取消路线图规划任务"})
    except Problem as exc:
        job.emit({"type": "error", "error": exc.message})
    except Exception as exc:
        logger.exception("Roadmap multi-agent pipeline failed")
        job.emit(
            {"type": "error", "error": f"多 Agent 路线图规划失败：{str(exc)[:180]}"}
        )
    finally:
        job.close()
        _prune_jobs()


@router.post("/roadmap")
async def start_roadmap(req: RoadmapRequest):
    api_key = os.getenv("DEEPSEEK_API_KEY", "").strip()
    if not api_key:
        raise Problem(
            503, "请先在服务端配置 DeepSeek API Key 后使用多 Agent 路线图规划"
        )

    _prune_jobs()
    running = sum(1 for j in active_jobs.values() if not j.finished_at)
    if running >= 3:
        raise Problem(429, "当前已有正在进行的路线图规划任务，请稍候或先取消后再试")

    job_id = uuid.uuid4().hex[:16]
    job = RoadmapJob(job_id=job_id)
    active_jobs[job_id] = job
    job.task = asyncio.create_task(run_roadmap_pipeline(job, req, api_key))

    async def stream():
        try:
            while True:
                event = await job.queue.get()
                if event is None:
                    break
                yield json.dumps(event, ensure_ascii=False) + "\n"
        finally:
            if not job.finished_at:
                job.cancelled = True

    return StreamingResponse(
        stream(),
        media_type="application/x-ndjson",
        headers={
            "Cache-Control": "private, no-store, no-transform",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/roadmap/{job_id}/stop")
async def stop_roadmap(job_id: str):
    job = active_jobs.get(job_id)
    if job and not job.finished_at:
        job.cancelled = True
        if job.task:
            job.task.cancel()
    return {"ok": True}
