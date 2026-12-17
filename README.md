<h1 align="center"><img src="public/favicon.svg" width="34" alt=""> Folio</h1>

<p align="center"><strong>读论文，本该如此丝滑。</strong></p>

<p align="center">
  基于 Swift、Rust 与 PDFium 打造的原生开源论文阅读器。<br>
  专为双栏论文精准划词与流畅精读设计，集成 AI 文献管理、多 Agent 研究路线图与支持页码级溯源的科研问答。
</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><img src="https://img.shields.io/github/v/release/Tauh8/folio-paper-reader?label=macOS&color=0f6b54" alt="最新版本"></a>
  <a href="https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml"><img src="https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml/badge.svg?branch=main" alt="Folio checks"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-475569.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/Native-Swift%20%C2%B7%20Rust%20%C2%B7%20PDFium-1e293b.svg" alt="Swift · Rust · PDFium">
</p>

<p align="center">
  <a href="https://github.com/Tauh8/folio-paper-reader/releases/latest"><strong>下载 macOS 版</strong></a> ·
  <a href="#开始使用">快速上手</a> ·
  <a href="docs/guide.md">使用指南</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="README.en.md">English</a>
</p>

---

## 原生丝滑的阅读手感

大多数论文工具要么轻快却不懂学术排版，要么功能繁杂却卡顿掉帧。Folio 在底层交互上持续打磨，让每一次翻页、划词、缩放与提问都不打断阅读心流：

- **原生轻快架构**：macOS 客户端采用 Swift + AppKit + WKWebView 原生外壳，内置独立 Rust 后端与 PDFium 字符级引擎，安装即读。
- **双栏与跨页精准划词**：自动识别学术双栏阅读顺序，过滤插图标签、处理跨行连字符并按印刷行绘制统一色带。
- **丝滑翻译与反查定位**：选段即时流式翻译（支持自动译与按需译切换），并支持由译文反查原文定位。
- **克制且自适应的阅读空间**：支持全库与文内检索（`⇧⌘F` / `⌘F`）、专注模式（`F`）、深浅界面切换（PDF 保持原色），并内置增量写回标准 PDF 的批注、页边记录、100 步撤销重做与独立多窗口阅读。

![Folio 流畅阅读界面：双栏论文精读、批注高亮、自适应底部笔记条与多视图对照](docs/media/folio-windows.png)

## AI 科研问答与研究工作台

Folio 将单篇精读与跨文献研究统一到本地工作流中，所有 AI 回答均附带**可定位原文的精确页码引证**，点击即可直达对应段落核验。

- **单篇伴读问答与交互式流程图**：阅读助手基于工具调用实时检索当前论文，支持 Markdown、KaTeX 数学公式与交互式流程图（悬停追踪节点上下游、点击锁定路径、独立画布拖拽与缩放）。在明确授权后，助手可直接将摘要与结论写入页内批注。[查看单篇问答与流程图](docs/guide.md#提问和查看流程图)
- **整文件夹研究工作台**：基于本机 SQLite FTS5 全文索引与受限工具调用 Agent，可直接针对多篇论文或整个文件夹（单次最高可选 10,000 篇）进行连续对话与方法、数据集、指标的横向对比。按所选模型的最大上下文窗口自适应规划预算，并在多轮深读接近上限时自动执行**多层上下文压缩**（结构化微压缩 + 语义滚动压缩）；若范围内已有 **Roadmap 精读卡片缓存**，推荐优先复用精读缓存快速把握脉络与筛选候选，需核对细节或按用户要求查看指定页码时再调用检索与读页工具深入访问 PDF 原文。回答下方透明呈现缓存复用、PDF 查阅页码与上下文压缩状态，所有原文引证均可点击回溯核验。[查看研究工作台](docs/guide.md#全文检索和文件夹问答)

## 多 Agent 研究路线图

面对数十上百篇文献的陌生课题，Folio 可直接基于文件夹启动多 Agent 并发精读管线（[研究路线图](docs/guide.md#研究路线图)）：

- 并发读文件夹内的本地 PDF 并沉淀持久化阅读卡片缓存，规划两级专题结构，生成可拖拽、可渐进展开的交互式知识脉络画布。
- 点击任意节点即可定位关联论文并直接打开阅读；认可路线图仅建立无损映射，不改动原有文件夹结构。

## AI 文献管理与外部 Agent 联动

- **可审阅的 AI 智能整理与元信息补全**：选中多篇论文、检索结果或当前目录，输入自然语言规则，Folio 不仅给出分类与新建目录建议，还能在本机提取论文首页内容（并参考已有路线图精读缓存），自动补全缺失的**作者、期刊/会议、年份、中文译名、DOI 与摘要**。所有目录移动与元信息更新均支持逐篇筛选、行内编辑或取消勾选，确认后统一生效并支持一键撤销。[查看整理文献](docs/guide.md#整理文献)
- **外部 AI Agent Skill（`folio-paper-manager`）**：内置标准 [SKILL.md](skills/folio-paper-manager/SKILL.md) 与本机 HTTP 接口，支持外部 AI Agent 导入 PDF、自动拉取元数据、去重并批量整理目录，窗口切回即可实时同步。[了解外部工具接入](docs/guide.md#使用外部-ai-工具整理文献)
- **完备的本地文献治理**：支持多选拖拽、按 `F2` 仅重命名库内标题、重复文献合并、回收站、定时自动快照备份与校验恢复，以及 Markdown 笔记与 BibTeX 书目导出。

## 开始使用

| 平台 | 当前状态 | 入口 |
| :--- | :--- | :--- |
| **macOS 13+**（Apple Silicon / Intel） | 正式发布 | 下载 [GitHub Releases](https://github.com/Tauh8/folio-paper-reader/releases/latest) 独立 DMG，内置 Sparkle 签名自动更新 |
| **Windows 原生版** | 开发骨架 | 参见 [Win32 与 WebView2 工程进度](desktop/windows/README.md)，欢迎参与贡献 |

### 安装与配置模型

1. **安装应用**：在 [Releases](https://github.com/Tauh8/folio-paper-reader/releases/latest) 按芯片选择 `arm64`（Apple Silicon）或 `x86_64`（Intel）安装包。当前安装包采用本地签名，尚未经 Apple 公证；请先[核对 SHA-256 与安装说明](SUPPORT.md#核对安装包)，再将 `Folio.app` 拖入「应用程序」。
2. **离线即用**：导入 PDF 即可离线阅读、全文检索与批注（扫描页划词需本机安装 Tesseract）；也可以用仓库自带的 [BERT 示例论文](public/papers/bert.pdf) 按[入门导引](docs/guide.md#跟着-bert-试一遍)快速体验。
3. **按需连接模型**：需要翻译、问答、AI 整理或路线图时，按 `⌘,` 打开「模型与翻译」，可接入 **DeepSeek、OpenAI、Claude、Gemini、通义千问、Kimi、智谱 GLM** 或任意 **OpenAI 兼容接口**（含本机回环模型服务；单篇问答需模型支持工具调用），并可在用量面板设置每日调用上限。[模型配置说明](docs/guide.md#连接模型)

## 数据与隐私

| 项目 | 本地存储与发送边界 |
| :--- | :--- |
| **文献与批注** | 默认保存在 `~/.local/share/folio/`；批注增量写回标准 PDF，首次修改前自动将原件备份至 `state/originals/`。 |
| **工作区与索引** | 阅读状态与全文索引存储在本地 SQLite（`state/workspace.sqlite3`、`state/search.sqlite3`），支持回收站与自动快照备份。 |
| **AI 发送范围** | 仅向所选模型发送当前任务所需内容（问题、近期对话、选段、书目信息、路线图精读缓存或本机按需读取的 PDF 片段）；研究工作台按模型上下文窗口自动规划并压缩上下文；AI 整理勾选元信息补全时仅发送论文首页节选，原始 PDF 留在本机。详见[各功能发送范围](docs/guide.md#数据与隐私)。 |
| **密钥与安全** | 模型密钥以明文保存在本机私有目录；迁移、备份或分享诊断日志前请查阅[备份说明](docs/guide.md#回收备份和迁移)与[安全指南](SECURITY.md)。 |

## 架构与源码构建

Folio 由 **Swift / AppKit / WKWebView** 原生桌面外壳、**Rust + PDFium + SQLite FTS5** 本机服务，以及 **Vite + React + PDF.js** 阅读界面构成。贡献者可在 macOS 上准备 Swift、Rust 1.91+、Node.js 22.13+、npm 和带 pip 的 Python 3，从仓库根目录构建桌面应用：

```sh
npm ci
npm run desktop:macos
```

开发调试建议[使用独立测试库](CONTRIBUTING.md#在独立文献库里试用)，避免影响日常文献库。

[桌面客户端架构](desktop/README.md) · [Rust 后端与 Harness](backend/README.md) · [PDF 划词回归测试](docs/selection-testing.md) · [Windows 工程进度](desktop/windows/README.md)

## 参与项目与许可

[使用指南](docs/guide.md) · [常见问题与帮助](SUPPORT.md) · [反馈问题或建议](https://github.com/Tauh8/folio-paper-reader/issues/new/choose) · [贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)

Folio 原创代码采用 [MIT 许可证](LICENSE)。第三方依赖及示例论文许可详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
