<h1 align="center"><img src="public/favicon.svg" width="34" alt=""> Folio</h1>

<p align="center"><strong>读论文，问 AI，点页码回到原文。</strong></p>

<p align="center">本地优先的开源论文阅读器，支持 macOS 和本机 Web。<br>并排读两篇 PDF，翻译跨页长句，把笔记写在段落旁。</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><strong>下载 macOS 版</strong></a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="README.en.md">English</a>
</p>

![Folio 在左侧展示 BERT 论文第 3 页的图 1，右侧用流程图回答微调问题，并给出可点击的页码](docs/media/folio-reader.png)

> **BERT 微调时，只训练新加的输出层吗？**
>
> 打开 [BERT 示例论文](public/papers/bert.pdf)，对照第 1 页摘要和第 3 页图 1。摘要说只需新增一个输出层，图注还告诉我们，微调时所有参数都会更新。[跟着试一遍 →](docs/guide.md#跟着-bert-试一遍)

截图取自 Folio 0.10.0 示例库，问答使用预设回复。[示例论文来源与许可](THIRD_PARTY_NOTICES.md)

## 开始使用

在 Mac 上，从 [GitHub Releases](https://github.com/Tauh8/folio-paper-reader/releases/latest) 下载 DMG。需要 macOS 13 或更高版本。Apple Silicon 选 `arm64`，Intel 选 `x86_64`。安装包使用本地签名，尚未经 Apple 公证。请先[核对安装包](SUPPORT.md#核对安装包)，再将 Folio 拖入「应用程序」。

导入一篇 PDF 后就能离线阅读、搜索和批注。需要翻译或问答时，按 `⌘,` 打开「模型与翻译」，[连接模型](docs/guide.md#连接模型)。支持 DeepSeek、OpenAI、Claude、Gemini、通义千问、Kimi、智谱和自定义兼容接口。

## 阅读一篇论文

### 把摘要和图表放在一起看

在文献库右键另一篇论文，选「在新窗口中打开」。在 Mac 上点「窗口 → 左右并排」，两边可以独立翻页、缩放。按 ⌘N 还能再开一个窗口。[查看多窗口用法](docs/guide.md#多窗口对照阅读)

同一篇也可以开两次。下图将两个阅读视图并排展示，左边保留摘要和笔记，右边打开图 1。

![两个 Folio 阅读视图并排展示，左侧是摘要和第二条旁注，右侧停在图 1](docs/media/folio-windows.png)

### 读到哪，记到哪

- **[跨栏、跨页翻译](docs/guide.md#跨栏与跨页划词)**　从上一页右栏拖到下一页左栏，整段一起翻译。可以开启自动翻译，也可以选好后再点「翻译」。
- **[页边笔记](docs/guide.md#在-pdf-上写批注和页边笔记)**　原文和旁注用颜色、编号对应。窄窗口里，笔记移到底部逐条翻阅。高亮和手写可擦除、撤销，文字笔记可导出 Markdown。

## 全文检索和文件夹问答

在文献库搜一个术语，可以直接跳到出现它的那一页。想比较一组论文，选「问这个文件夹」，试着问「哪些论文用了相同的数据集？它们的评测指标有什么不同？」

[研究工作台](docs/guide.md#全文检索和文件夹问答)会在本机检索相关段落。展开回答下方的检索记录，能看到这一轮实际用到的论文和页码。点击引文，回到对应 PDF 核对。

[整理文献](docs/guide.md#整理文献)时，可以拖动多篇论文到文件夹，也可以请 AI 按研究主题提出分类方案，逐篇确认后再移动。选中一篇按 F2 可改库内标题，磁盘上的 PDF 文件名保持不变。

## 数据与隐私

- PDF、阅读记录和全文索引默认保存在 `~/.local/share/folio/`。全文检索依赖 PDF 文字层。扫描页的划词识别需要本机 Tesseract。
- 使用 AI 时，所选服务会收到任务所需的内容，例如问题、对话历史、论文节选或书目信息。文件夹问答每轮最多选取 20 段、共 30,000 个字符。请核对[各功能的发送范围](docs/guide.md#数据与隐私)。
- 模型密钥以明文保存在本机。分享日志或迁移数据前，请查看[备份说明](docs/guide.md#回收备份和迁移)和[安全指南](SECURITY.md)。

## 源码运行

macOS 或 Linux 需要 Rust 1.91+、Node.js 22.13+、npm 和带 pip 的 Python 3。在仓库根目录运行以下命令，随后打开 [本机阅读器](http://127.0.0.1:17321)。默认使用本机文献库，开发时建议[隔离测试数据](CONTRIBUTING.md#在独立文献库里试用)。

~~~sh
npm ci
npm run desktop:build
npm run desktop:start
~~~

[桌面客户端](desktop/README.md) · [Rust 后端与 Harness](backend/README.md) · [划词测试](docs/selection-testing.md) · [Windows 开发进度](desktop/windows/README.md)

## 参与项目

[使用帮助](SUPPORT.md) · [反馈问题或建议](https://github.com/Tauh8/folio-paper-reader/issues/new/choose) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)

Folio 原创代码采用 [MIT 许可证](LICENSE)。依赖和示例论文的许可见[第三方说明](THIRD_PARTY_NOTICES.md)。

[![最新版本](https://img.shields.io/github/v/release/Tauh8/folio-paper-reader?label=macOS&color=0f6b54)](https://github.com/Tauh8/folio-paper-reader/releases/latest)
[![Folio checks](https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml)
[![MIT](https://img.shields.io/badge/License-MIT-475569.svg)](LICENSE)
