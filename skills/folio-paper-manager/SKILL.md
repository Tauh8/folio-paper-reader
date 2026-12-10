---
name: folio-paper-manager
description: Download, import, search, and organize academic papers inside the user's local Folio Paper Reader library via its local HTTP API (http://127.0.0.1:17321). Use when the user asks to download papers from arXiv or URLs into Folio, import local PDFs into Folio, organize or move papers across Folio folders, fill in translated titles or metadata, or inspect what papers are already in Folio.
---

# Folio Paper Manager Skill

Operate the user's local **Folio Paper Reader** library directly over its loopback HTTP API (`http://127.0.0.1:17321`).

All write requests (`POST` / `PATCH`) MUST include the header:
```
X-Reader-Action: 1
```
All read requests (`GET`) need no special header.

## 1. Check Folio Connection & Library Overview

```bash
curl -s http://127.0.0.1:17321/api/library/skill/info
```

Returns JSON with `ok`, `paperCount`, `folderCount`, `libraryPath`, and `baseUrl`. If connection fails, ask the user to launch `Folio.app` first.

## 2. Inspect Existing Folders & Papers (Always Check First!)

Before creating folders or importing papers, inspect the user's existing taxonomy so you match their naming conventions and avoid duplicates:

```bash
# List all folders and paper counts
curl -s http://127.0.0.1:17321/api/library/skill/folders

# Search papers by folder prefix and/or keyword
curl -s "http://127.0.0.1:17321/api/library/skill/papers?folder=01-向量索引与检索系统&q=HNSW&limit=30"
```

## 3. Download & Import Papers from arXiv or PDF URL

Pass an **arXiv ID** (`2401.12345`), **arXiv abstract/PDF URL** (`https://arxiv.org/abs/2401.12345`), or **direct HTTPS PDF URL**:

```bash
curl -s -X POST http://127.0.0.1:17321/api/library/skill/papers/import-url \
  -H "Content-Type: application/json" \
  -H "X-Reader-Action: 1" \
  -d '{
    "url": "https://arxiv.org/abs/2308.15136",
    "folder": "01-向量索引与检索系统 / 1.4-向量数据库系统与硬件加速",
    "translatedTitle": "CAGRA：面向 GPU 的高度并行图构建与近邻搜索",
    "venue": "ICDE",
    "year": 2024
  }'
```

What Folio does automatically:
- Converts arXiv IDs / `/abs/` links to PDF download URLs and fetches official arXiv Atom metadata (`title`, `authors`, `abstract`, `year`, `doi`).
- Validates the PDF (non-encrypted, readable pages), counts pages, and deduplicates by URL or SHA-256 content hash.
- Saves the PDF into Folio's local library and registers it in `catalog.json` (creates the target folder if it does not exist yet).
- Returns `{"ok": true, "duplicate": false, "paper": {...}}`.

## 4. Import an Already-Downloaded Local PDF

```bash
curl -s -X POST http://127.0.0.1:17321/api/library/skill/papers/import-local \
  -H "Content-Type: application/json" \
  -H "X-Reader-Action: 1" \
  -d '{
    "path": "/Users/you/Downloads/paper.pdf",
    "folder": "04-RAG与智能体检索",
    "title": "Optional Override Title",
    "translatedTitle": "可选中文译题",
    "venue": "NeurIPS",
    "year": 2025
  }'
```

## 5. Create Folders

Folders use `" / "` as the hierarchy separator (e.g. `"04-RAG与智能体检索 / 4.1-Agentic RAG"`):

```bash
curl -s -X POST http://127.0.0.1:17321/api/library/skill/folders \
  -H "Content-Type: application/json" \
  -H "X-Reader-Action: 1" \
  -d '{"folders": ["04-RAG与智能体检索 / 4.1-Agentic RAG"]}'
```

## 6. Organize Papers & Update Metadata (Single or Batch)

Update a single paper's folder, Chinese title, venue, year, authors, or abstract:

```bash
curl -s -X PATCH http://127.0.0.1:17321/api/library/skill/papers/<paper_id> \
  -H "Content-Type: application/json" \
  -H "X-Reader-Action: 1" \
  -d '{
    "folder": "01-向量索引与检索系统 / 1.1-图索引与近邻搜索算法",
    "translatedTitle": "中文标题",
    "venue": "SIGMOD",
    "year": 2026
  }'
```

Or batch-organize multiple papers in one atomic request:

```bash
curl -s -X POST http://127.0.0.1:17321/api/library/skill/papers/batch-organize \
  -H "Content-Type: application/json" \
  -H "X-Reader-Action: 1" \
  -d '{
    "updates": [
      {"id": "paper-id-1", "folder": "01-向量索引与检索系统 / 1.2-向量量化与压缩编码"},
      {"id": "paper-id-2", "translatedTitle": "高维向量量化综述", "venue": "VLDB", "year": 2025}
    ]
  }'
```

## Best Practices

1. **Preserve existing folder structure**: Never reorganize or rename the user's existing folders unless they explicitly ask you to move papers.
2. **Match folder naming style**: Check `/api/library/skill/folders` first and follow the user's numbering and language style (e.g. `01-方向名 / 1.1-子方向名`).
3. **Batch downloads politely**: When downloading multiple papers from arXiv, space requests slightly (`0.5–1s`) and report a concise table of imported vs. duplicate papers at the end.
4. **Live sync**: Once imported or updated via this API, `Folio.app` refreshes automatically when focused (or click「刷新文献库」in Folio Settings).
