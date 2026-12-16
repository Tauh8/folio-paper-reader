<h1 align="center"><img src="public/favicon.svg" width="34" alt=""> Folio</h1>

<p align="center"><strong>Ask a question. Check the page.</strong></p>

<p align="center">A local-first, open-source paper reader for macOS and the browser.<br>Read PDFs side by side, translate across page breaks, and keep notes next to the text.</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><strong>Download for macOS</strong></a> ·
  <a href="README.md">中文</a> ·
  <a href="docs/guide.md">User guide (中文)</a> ·
  <a href="CHANGELOG.md">Changelog (中文)</a>
</p>

![Folio shows Figure 1 of the BERT paper alongside an answer with a diagram and links to page 3](docs/media/folio-reader.png)

> **When you fine-tune BERT, do you train only the new output layer?**
>
> Compare the abstract on page 1 of the [BERT paper](public/papers/bert.pdf) with the caption of Figure 1 on page 3. The authors add just one output layer, but fine-tune all parameters. Click a page reference in an answer to check the source yourself.

The interface is currently in Chinese. These screenshots show Folio 0.10.0 with sample notes and a scripted response. [Paper credit and license](THIRD_PARTY_NOTICES.md)

## Get started

Download the [latest release](https://github.com/Tauh8/folio-paper-reader/releases/latest) for macOS 13 or later. Choose `arm64` for Apple Silicon or `x86_64` for Intel. Download the DMG and matching `.dmg.sha256` file to the same folder. Run `shasum -a 256 -c Folio-v0.10.0-macos-arm64.dmg.sha256` there, substituting the actual filename. The app is locally signed and has not been notarized by Apple. [Installation help](SUPPORT.md#首次打开应用)

Drag Folio to Applications, open it, and import a PDF. Reading, text search and annotations work offline. To translate or ask questions, press `⌘,` and open **模型与翻译**. Add credentials for DeepSeek, OpenAI, Claude, Gemini, Qwen, Kimi, GLM or a compatible Chat Completions endpoint. Single-paper Q&A requires tool calling.

## Read and compare

Right-click a paper and choose **在新窗口中打开** (Open in New Window). On Mac, choose **窗口 → 左右并排** to tile the two windows. Each has its own tabs, zoom and scroll position. Press ⌘N for another window.

![Two reading views side by side, with the annotated abstract on the left and the training diagram on the right](docs/media/folio-windows.png)

- **Translate a passage.** Drag from the right column of one page into the next page. Translate the selection once or turn on automatic translation.
- **Annotate in context.** Match each [margin note](docs/media/folio-notes.png) to its numbered highlight. In a narrow window, flip through notes at the bottom. Erase ink, undo edits or export text notes to Markdown.
- **Ask a folder.** Choose **问这个文件夹** and ask which papers used the same dataset. Inspect the retrieved papers and page numbers below the answer. Follow a citation to the PDF.
- **Organize a library.** Move papers together or ask for a proposed folder structure. Review destinations before applying changes. F2 renames a library title and leaves the PDF filename intact.

## What stays on your computer

PDFs, reading history and the full-text index default to `~/.local/share/folio/`. Library search uses embedded PDF text. Selecting text on scanned pages requires a local Tesseract installation.

AI features send relevant content to the provider you configure. Depending on the task, this may include your question, history, excerpts or bibliographic metadata. Folder Q&A retrieves up to 20 passages totaling at most 30,000 characters per turn. API keys are stored in plain text locally. [Data and backups](docs/guide.md#数据与隐私) · [Security](SECURITY.md)

## Run from source

On macOS or Linux, install Rust 1.91+, Node.js 22.13+, npm and Python 3 with pip. Run these commands from the repository root, then open [the local reader](http://127.0.0.1:17321). It uses your local library by default. For development, [use a separate test library](CONTRIBUTING.md#在独立文献库里试用).

~~~sh
npm ci
npm run desktop:build
npm run desktop:start
~~~

[Desktop app](desktop/README.md) · [Rust service](backend/README.md) · [Windows development](desktop/windows/README.md) · [Contribute](CONTRIBUTING.md) · [Report an issue](https://github.com/Tauh8/folio-paper-reader/issues/new/choose)

Folio is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependencies and sample papers.
