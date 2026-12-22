<h1 align="center"><img src="public/favicon.svg" width="34" alt=""> Folio</h1>

<p align="center"><strong>Read papers without friction.</strong></p>

<p align="center">
  A native, open-source paper reader for macOS and Windows built with Swift / Win32, Rust, and PDFium.<br>
  Precision two-column PDF reading and full-text Markdown translation paired with AI library management, literature relation graphs, multi-agent research roadmaps, and Q&amp;A backed by verifiable page-level citations.
</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><img src="https://img.shields.io/github/v/release/Tauh8/folio-paper-reader?label=macOS%20%26%20Windows&color=0f6b54" alt="Latest release"></a>
  <a href="https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml"><img src="https://img.shields.io/github/actions/workflow/status/Tauh8/folio-paper-reader/check.yml?branch=main&label=checks" alt="Folio checks"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Native-Swift%20%C2%B7%20Win32%20%C2%B7%20Rust%20%C2%B7%20PDFium-1e293b.svg" alt="Swift · Win32 · Rust · PDFium">
</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><strong>Download (macOS / Windows)</strong></a> ·
  <a href="#get-started">Get Started</a> ·
  <a href="README.md">中文</a> ·
  <a href="docs/guide.md">User Guide (中文)</a> ·
  <a href="CHANGELOG.md">Changelog (中文)</a>
</p>

> The desktop interface is currently in Chinese.

---

## Engineered for Effortless Reading

Most paper tools force a trade-off between speed, layout fidelity, and AI capabilities. Folio focuses obsessively on the micro-interactions of deep reading so nothing breaks your flow:

- **Native cross-platform foundation**: Swift + AppKit + WKWebView on macOS, pure Rust + Win32 + Edge WebView2 with an integrated custom titlebar on Windows. Both platforms share the embedded Rust local service, PDFium engine, and signed in-app auto-updates.
- **Full-text translation & natural Markdown reading**: Reflow any PDF into a clean Markdown document with figures and native KaTeX formulas in **Split** or **Interleaved Bilingual** view, with `.zip` Markdown+images export. Continuous proportional scroll stays synchronized across both panes, and selecting a sentence in the PDF—or clicking a translated sentence—highlights and centers the counterpart directly inline.
- **Precision two-column & cross-page selection**: Automatically infers academic two-column reading order, isolates figure labels, reconciles hyphenated line breaks, and renders clean line-aligned highlights, with streaming selection translation and reverse source lookup.
- **Calm, adaptive reading workspace**: Full-library and in-document search (`⇧⌘F` / `Ctrl+Shift+F`), focus mode (`F`), light and dark themes that preserve original PDF colors, hideable margin note strip, incremental native PDF annotations with 100-step undo/redo, and independent side-by-side windows.

![Folio reading interface showing smooth two-column PDF reading, highlights, adaptive notes bar, and multi-view layout](docs/media/folio-windows.png)

## Source-Grounded AI Q&A & Research Workspace

Folio brings single-paper deep reading and multi-paper synthesis into one local-first workspace. Every paper-grounded AI answer includes **clickable page-level citations** that navigate directly to the corresponding passage for verification.

- **Single-paper assistant, web search & interactive flowcharts**: Uses tool calling to search and read the active paper, rendering Markdown, KaTeX math, and auto-laid-out flowcharts (hover to trace upstream/downstream nodes, click to lock paths, pan and zoom), plus optional DeepSeek official web search for general knowledge questions. When explicitly enabled, the assistant can write verified annotations directly onto the PDF.
- **Folder-scale Research Workspace**: Runs a scoped research agent over a local SQLite FTS5 index across selected papers or entire folders (up to 10,000 papers selectable). Context budgets adapt automatically to each model's context window with **multi-layer compaction** (structural micro-compaction + semantic rolling summaries). When **Roadmap reading cards** are cached, the agent is encouraged to consult them first for fast synthesis and candidate triage, then search and read exact PDF pages on demand whenever fine-grained details, figures, or user-requested pages are needed. Each answer transparently reports card reuse, inspected PDF pages, context window, and compaction passes, with clickable citations back to the PDF.

## Multi-Agent Research Roadmaps

Turn an unfamiliar folder of papers into a structured knowledge map:

- Launches a concurrent multi-agent reading pipeline over local PDFs, caches per-paper reading cards locally, plans a two-level topic hierarchy, and renders an interactive, zoomable roadmap canvas.
- Click any node to open the underlying paper directly. Adopting a roadmap creates a non-destructive mapping without altering your existing folder structure.

## Library Views, Relation Graph & AI Management

- **Multi-view library & EasyScholar integration**: Switch between a customizable table view, bookshelf view, and an interactive **Literature Relation Graph**; integrate with **EasyScholar** to display journal/conference partition badges and metrics.
- **Review-before-apply AI filing & metadata enrichment**: Organize selected papers, search results, or an entire folder using natural-language rules. Beyond proposing folders and rationales, Folio can extract PDF front matter locally (alongside cached Roadmap cards) to fill in missing **authors, venue, year, translated title, DOI, and abstract**. Review, edit inline, or deselect any folder move or metadata field before applying changes atomically, with one-click undo.
- **External AI Agent Skill (`folio-paper-manager`) & deep links**: Ships a standard [SKILL.md](skills/folio-paper-manager/SKILL.md) and loopback HTTP API so external agents can import PDFs, enrich metadata, deduplicate via SHA-256, and organize folders—automatically syncing back to Folio. Both macOS and Windows support `folio://read/<id>` deep links.
- **Dependable local library hygiene**: Multi-select drag-and-drop, `F2` library-title renaming without altering PDF filenames on disk, duplicate merging, trash recovery, scheduled automatic snapshots with integrity checks, and export to Markdown notes and BibTeX references.

## Get Started

Both macOS and Windows installers are published together on the same [GitHub Releases](https://github.com/Tauh8/folio-paper-reader/releases/latest) page:

| Platform | Packages | In-app updates |
| :--- | :--- | :--- |
| **macOS 13+** | Apple Silicon (`arm64` DMG) / Intel (`x86_64` DMG) | Signed Sparkle Ed25519 auto-updates |
| **Windows 10 / 11** | `x64` Installer (`setup.exe`, recommended, no admin needed) / Portable (`portable.zip`) | Signed Ed25519 + SHA-256 verified auto-updates |

### Install & Connect a Model

1. **Install**: Download the matching installer and `.sha256` file from the [latest release](https://github.com/Tauh8/folio-paper-reader/releases/latest) and verify the checksum ([verification guide](SUPPORT.md#核对安装包)).
   - **macOS**: Choose `arm64` (Apple Silicon) or `x86_64` (Intel) `.dmg`, then drag `Folio.app` into Applications. The app is locally signed and not yet notarized by Apple.
   - **Windows**: Run `win-x64-setup.exe` (per-user install, no admin required) or extract `win-x64-portable.zip`. The installer is not yet Authenticode-signed; verify the SHA-256 checksum before proceeding past SmartScreen.
2. **Start offline**: Import any PDF (or try the bundled [BERT paper](public/papers/bert.pdf)) to read, search, and annotate completely offline. Selecting text on scanned pages uses an optional local Tesseract installation.
3. **Connect a model when needed**: Press `⌘,` (`Ctrl+,` on Windows) and open **模型与翻译** to configure **DeepSeek, OpenAI, Claude, Gemini, Qwen, Kimi, Zhipu GLM**, or any **OpenAI-compatible endpoint** (including local loopback servers). Single-paper Q&A requires tool calling, and daily usage limits can be set in the workspace.

## What Stays on Your Computer

| Category | Storage & Transmission Scope |
| :--- | :--- |
| **Papers & annotations** | Stored locally under `~/.local/share/folio/` on macOS and `%LOCALAPPDATA%\Folio\` on Windows (customizable via `FOLIO_HOME`). Annotations are written incrementally to standard PDFs, with originals backed up to `state/originals/` before the first edit. |
| **Workspace & index** | Reading state, full-text translation caches, and full-text search index live in local SQLite databases (`state/workspace.sqlite3`, `state/search.sqlite3`), backed by trash recovery and automatic snapshots. |
| **AI transmission** | Only the data required for the active request (question, recent turns, excerpts, blocks to translate, bibliographic metadata, cached Roadmap cards, or on-demand PDF pages) is sent to your configured provider. Research conversations adapt and compact context to the model's window; AI filing with metadata enrichment sends only local front-matter excerpts while PDFs remain on disk. |
| **API keys & security** | API keys are stored in plain text locally (`state/model.json`). Review [data & backups](docs/guide.md#数据与隐私) and [security guidance](SECURITY.md) before sharing logs or backups. |

## Architecture & Build from Source

Folio pairs native desktop shells (**Swift / AppKit / WKWebView** on macOS and **pure Rust / Win32 / Edge WebView2** on Windows) with a shared **Rust + PDFium + SQLite FTS5** local backend and a **Vite + React + PDF.js** reader UI. With Rust 1.91+, Node.js 22.13+, npm, and Python 3.12 installed:

```sh
# macOS (with Xcode Command Line Tools)
npm ci
npm run desktop:macos
```

```powershell
# Windows 10 / 11 (PowerShell; Inno Setup 6 required for -Installer)
npm ci
python -m pip install --require-hashes -r tests/requirements.txt
pwsh -File desktop/windows/scripts/build.ps1 -BuildWeb -BundleRuntime -Portable -Installer -Arch x64
```

For development, [use an isolated test library](CONTRIBUTING.md#在独立文献库里试用) so your main library stays untouched.

[Desktop App](desktop/README.md) · [Windows Shell](desktop/windows/README.md) · [Rust Backend & Harness](backend/README.md) · [Selection Regression Testing](docs/selection-testing.md)

## Community & License

[User Guide (中文)](docs/guide.md) · [Support (中文)](SUPPORT.md) · [Report an Issue](https://github.com/Tauh8/folio-paper-reader/issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

Folio is released under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party dependencies and bundled sample papers.
