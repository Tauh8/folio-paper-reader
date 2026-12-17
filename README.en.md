<h1 align="center"><img src="public/favicon.svg" width="34" alt=""> Folio</h1>

<p align="center"><strong>Read papers without friction.</strong></p>

<p align="center">
  A native, open-source paper reader built with Swift, Rust, and PDFium.<br>
  Precision two-column PDF reading paired with AI library management, multi-agent research roadmaps, and Q&amp;A backed by verifiable page-level citations.
</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><img src="https://img.shields.io/github/v/release/Tauh8/folio-paper-reader?label=macOS&color=0f6b54" alt="Latest release"></a>
  <a href="https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml"><img src="https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml/badge.svg?branch=main" alt="Folio checks"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Native-Swift%20%C2%B7%20Rust%20%C2%B7%20PDFium-1e293b.svg" alt="Swift · Rust · PDFium">
</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><strong>Download for macOS</strong></a> ·
  <a href="#get-started">Get Started</a> ·
  <a href="README.md">中文</a> ·
  <a href="docs/guide.md">User Guide (中文)</a> ·
  <a href="CHANGELOG.md">Changelog (中文)</a>
</p>

> The desktop interface is currently in Chinese.

---

## Engineered for Effortless Reading

Most paper tools force a trade-off between speed, layout fidelity, and AI capabilities. Folio focuses obsessively on the micro-interactions of deep reading so nothing breaks your flow:

- **Native, lightweight foundation**: Built with a Swift + AppKit + WKWebView macOS shell and an embedded Rust service powered by PDFium—ready to read right out of the box.
- **Precision two-column & cross-page selection**: Automatically infers academic two-column reading order, isolates figure labels, reconciles hyphenated line breaks, and renders clean line-aligned highlights.
- **Fluid translation & source lookup**: Translate passages on the fly (automatic or on-demand) and jump from translated sentences straight back to the source passage.
- **Calm, adaptive reading workspace**: Full-library and in-document search (`⇧⌘F` / `⌘F`), focus mode (`F`), light and dark themes that preserve original PDF colors, incremental native PDF annotations with 100-step undo/redo, margin notes, and independent reading windows.

![Folio reading interface showing smooth two-column PDF reading, highlights, adaptive notes bar, and multi-view layout](docs/media/folio-windows.png)

## Source-Grounded AI Q&A & Research Workspace

Folio brings single-paper deep reading and multi-paper synthesis into one local-first workspace. Every AI answer includes **clickable page-level citations** that navigate directly to the corresponding passage for verification.

- **Single-paper assistant & interactive flowcharts**: Uses tool calling to search and read the active paper, rendering Markdown, KaTeX math, and auto-laid-out flowcharts (hover to trace upstream/downstream nodes, click to lock paths, pan and zoom). When explicitly enabled, the assistant can write verified annotations directly onto the PDF.
- **Folder-scale Research Workspace**: Runs a scoped research agent over a local SQLite FTS5 index across selected papers or entire folders (up to 10,000 papers selectable). Context budgets adapt automatically to each model's context window with **multi-layer compaction** (structural micro-compaction + semantic rolling summaries). When **Roadmap reading cards** are cached, the agent is encouraged to consult them first for fast synthesis and candidate triage, then search and read exact PDF pages on demand whenever fine-grained details, figures, or user-requested pages are needed. Each answer transparently reports card reuse, inspected PDF pages, context window, and compaction passes, with clickable citations back to the PDF.

## Multi-Agent Research Roadmaps

Turn an unfamiliar folder of papers into a structured knowledge map:

- Launches a concurrent multi-agent reading pipeline over local PDFs, caches per-paper reading cards locally, plans a two-level topic hierarchy, and renders an interactive, zoomable roadmap canvas.
- Click any node to open the underlying paper directly. Adopting a roadmap creates a non-destructive mapping without altering your existing folder structure.

## AI Library Management & External Agent Skill

- **Review-before-apply AI filing & metadata enrichment**: Organize selected papers, search results, or an entire folder using natural-language rules. Beyond proposing folders and rationales, Folio can extract PDF front matter locally (alongside cached Roadmap cards) to fill in missing **authors, venue, year, translated title, DOI, and abstract**. Review, edit inline, or deselect any folder move or metadata field before applying changes atomically, with one-click undo. Also supports multi-select drag-and-drop and `F2` library-title renaming without altering PDF filenames on disk.
- **External AI Agent Skill (`folio-paper-manager`)**: Ships a standard [SKILL.md](skills/folio-paper-manager/SKILL.md) and loopback HTTP API so external coding or research agents can import PDFs from URLs or local paths, fetch bibliographic metadata, deduplicate via SHA-256, and organize folders—automatically syncing back to Folio.
- **Dependable local library hygiene**: Duplicate merging, trash recovery, scheduled automatic snapshots with integrity checks, and export to Markdown notes and BibTeX references.

## Get Started

| Platform | Status | How to run |
| :--- | :--- | :--- |
| **macOS 13+** (Apple Silicon / Intel) | Stable release | Download the DMG from [GitHub Releases](https://github.com/Tauh8/folio-paper-reader/releases/latest); includes Sparkle signed updates |
| **Windows native app** | Skeleton in progress | See [Win32 & WebView2 progress](desktop/windows/README.md); contributions welcome |

### Install & Connect a Model

1. **Install on macOS**: Download the matching `.dmg` (`arm64` for Apple Silicon, `x86_64` for Intel) and its `.dmg.sha256` file from the [latest release](https://github.com/Tauh8/folio-paper-reader/releases/latest), then verify with `shasum -a 256 -c <filename>.dmg.sha256`. The app is locally signed and not yet notarized by Apple; see [installation help](SUPPORT.md#首次打开应用) before dragging `Folio.app` to Applications.
2. **Start offline**: Import any PDF (or try the bundled [BERT paper](public/papers/bert.pdf)) to read, search, and annotate completely offline. Selecting text on scanned pages uses an optional local Tesseract installation.
3. **Connect a model when needed**: Press `⌘,` and open **模型与翻译** to configure **DeepSeek, OpenAI, Claude, Gemini, Qwen, Kimi, Zhipu GLM**, or any **OpenAI-compatible endpoint** (including local loopback servers). Single-paper Q&A requires tool calling, and daily usage limits can be set in the workspace.

## What Stays on Your Computer

| Category | Storage & Transmission Scope |
| :--- | :--- |
| **Papers & annotations** | Stored locally under `~/.local/share/folio/`. Annotations are written incrementally to standard PDFs, with originals backed up to `state/originals/` before the first edit. |
| **Workspace & index** | Reading state and full-text search index live in local SQLite databases (`state/workspace.sqlite3`, `state/search.sqlite3`), backed by trash recovery and automatic snapshots. |
| **AI transmission** | Only the data required for the active request (question, recent turns, excerpts, bibliographic metadata, cached Roadmap cards, or on-demand PDF pages) is sent to your configured provider. Research conversations adapt and compact context to the model's window; AI filing with metadata enrichment sends only local front-matter excerpts while PDFs remain on disk. |
| **API keys & security** | API keys are stored in plain text locally (`state/model.json`). Review [data & backups](docs/guide.md#数据与隐私) and [security guidance](SECURITY.md) before sharing logs or backups. |

## Architecture & Build from Source

Folio pairs a **Swift / AppKit / WKWebView** native desktop shell with a **Rust + PDFium + SQLite FTS5** local backend and a **Vite + React + PDF.js** reader UI. On macOS, install Swift, Rust 1.91+, Node.js 22.13+, npm, and Python 3 with pip, then build the desktop app from the repository root:

```sh
npm ci
npm run desktop:macos
```

For development, [use an isolated test library](CONTRIBUTING.md#在独立文献库里试用) so your main library stays untouched.

[Desktop App](desktop/README.md) · [Rust Backend & Harness](backend/README.md) · [Selection Regression Testing](docs/selection-testing.md) · [Windows Progress](desktop/windows/README.md)

## Community & License

[User Guide (中文)](docs/guide.md) · [Support (中文)](SUPPORT.md) · [Report an Issue](https://github.com/Tauh8/folio-paper-reader/issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

Folio is released under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party dependencies and bundled sample papers.
