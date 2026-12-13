# Folio

> 面向双栏学术论文的自托管桌面 & Web 论文工作台 —— 跨栏划词翻译、原生 PDF 批注、多 Agent 研究路线图、macOS 原生桌面端，以及开放给外部 AI 工具的 Agent Skill。

![License: MIT](https://img.shields.io/badge/License-MIT-0f6b54.svg)
![Version](https://img.shields.io/badge/Version-0.8.1-111827.svg)
![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows%20(preview)-475569.svg)

## 快速了解 Folio

> 聚焦相比 Zotero 等传统文献阅读器的四大差异化能力：**双栏 PDF 精准跨栏划词 & 学科翻译**、**多 Agent 无损研究路线图**、**Mermaid 流程图问答 & 原生 PDF 批注**、**外部 AI Agent Skill 自动理库**。

![Folio 核心特色演示：双栏划词翻译、多 Agent 研究路线图、流程图与原生 PDF 批注、外部 AI Skill](docs/media/folio-demo.gif)

---

## 桌面版 0.8.1

- 从文献库的「全文检索」建立本机索引，随时暂停或继续。⌘/Ctrl + F 查找当前文献，⇧⌘/Ctrl + F 检索全库。索引只使用 PDF 自带的文字层。点击结果回到原文，临时高亮不会写入 PDF。
- 文献库默认显示精简列表。「继续阅读」从上次的页码打开 PDF，右侧可切换详细表格和书架视图。点击阅读器顶部的标题可切换或关闭已打开的论文。
- 阅读器左侧切换缩略图和章节大纲，右侧可在问答、翻译、笔记和文献信息之间切换。选中文字后点击「引用原文」带入问题。底部工具栏提供翻页、缩放和批注功能。
- 按 F 进入专注阅读，Esc 退出。底部「阅读选项」可切换专注阅读、批注编辑和 AI 精读。顶部月亮按钮切换界面深浅，PDF 保留原色。路线图进度按各篇最远到达的页码估计。
- 在首页打开「研究工作台」，输入消息后按 Enter 发送，Shift + Enter 换行。回答在原处逐步显示，可停止、追问、复制或整理为笔记。右上角可新建对话、打开对话历史、管理笔记、导出引用或查看用量。历史记录和草稿保存在本机。
- 未添加文献时，对话不读取 PDF。点击「添加文献」可附上最多 6 篇本地 PDF，选中两篇及以上时还可切换「观点对比」。发送时会将问题、相同模型和文献范围内最近 6 轮完整问答（每条至多 4,000 字）以及已附文献的原文片段发给当前模型。每篇最多 4 段，共 5,000 字，长文从前 96 页与末 12 页中提取。发送前可点附件右侧的 × 移除。切换模型或文献范围会重新开始计算上下文。
- 回答下方可展开已核对的引文，点击跳回原页。关闭工作台后生成会继续，退出应用会中断未完成的回答。用量面板按本机日期限制调用次数，费用估算仅供参考。笔记和书目支持导出 Markdown 和 BibTeX。导出前请核对自动提取的作者、标题、DOI 和年份。
- 升级时保留原 PDF、目录和本机配置。桌面端首次打开时把当前工作区复制到 `state/workspace.sqlite3`，保留旧的浏览器记录。回收站可恢复文献，合并会补全主记录的缺失字段并将副本移入回收站，批注仍在各自的文件里。
- 「回收与备份」可创建、校验和恢复本机快照。自动备份在打开工作区时检查，距离上次至少 24 小时生成一份，保留最近 3 份。快照包含目录、PDF、原件、阅读卡片和工作区。密钥、模型连接配置、检索缓存和用量记录独立保留。恢复时同名文件及工作区会被覆盖，新增文件保留在磁盘。请定期把整个数据目录复制到其他磁盘。

## 核心特性

### 1. 跨栏、跨页划词与流式翻译

从上一页右栏拖到下一页左栏，也可以反向拖选。阅读器根据论文版面连接正文，处理跨行断词、图注和页脚。原文旁的页码会显示整段范围，例如「第 1–2 页」。点击页码即可回到选段开头。遇到文字层加载较慢的页面，可以等待识别完成，或按 Esc 取消本次选取。

选中文字后，可在横向工具栏复制、标注、翻译或「问 AI」。开启「自动译」后，翻译面板会自动翻译选段。关闭后，按需点「翻译」即可。右侧「翻译选项」也可更改这项偏好，调整字号、锁定选段或开启连续划词。选中译文中的一句，点击「定位原文并批注」可对照论文。只需复制原文时，可以先收起阅读助手。拖动侧栏边缘可调整宽度，双击可恢复默认值。

没有文字层或只能提取页码时，文献服务会尝试用本机的 Tesseract 识别当前页。需要服务进程能在 `PATH` 中找到 `tesseract`，并安装英文语言包。识别结果仅用于阅读，原 PDF 保持不变。页脚显示「本地 OCR」时，请对照页面核对公式和专有名词。要选取被过滤的图表文字，可关闭「双栏优化」。仅有图表文字的页面也可直接点击页脚的「按原始顺序划词」。

![在左栏末段按下鼠标，拖到右栏，查看同一段的流式译文](docs/media/column-translation.gif)

### 2. 在 PDF 上标注和写页边笔记

- 选段后可以高亮、加下划线、删除线或批注。单击现有标记即可改颜色、样式和文字。支持译文批注和可拖动标签。
- 手写笔可调颜色和粗细，按住 Shift 画直线。橡皮默认局部擦除手写笔迹，也可以整笔擦除或切到「整条擦」删除触碰到的完整标记（包括跨页标记）。同一次拖擦可以一并撤销。按 Esc 结束绘制。
- 在本次打开文献期间，用工具栏或 ⌘/Ctrl + Z 撤销，⌘/Ctrl + Shift + Z 重做，最多保留 100 步。「文档批注」支持搜索、筛选、跳转和导出 Markdown。导出内容包含文字和原文摘录，手写图形保留在 PDF 内。
- 开启「允许批注」，可要求助手把段落大意写在页边。合适的短笔记使用 PDF 留白，长笔记或留白不足时，Folio 在纸面旁展开可滚动的笔记区。其他阅读器可能会把这类笔记显示为可点开的批注。
- 标记增量写入库内 PDF。首次修改前，Folio 把原件备份到 `state/originals`。

![将跨栏译文保存到 PDF，重新打开后点击页内批注](docs/media/pdf-annotation.gif)

### 3. 多 Agent 研究路线图（NotebookLM 曲线 × Apple 极简阶梯卡片）
对任意文件夹的全部论文派遣独立 Reader 子 Agent 实读 PDF（支持本地磁盘精读卡片持久化缓存），自动规划「研究全景 → 一级子方向 → 二级细分专题 → 精读论文」平面化扇出导图：
- **以画布为主体**：单行极简顶栏 + 全视口平滑贝塞尔曲线导图 + 右侧无框高密度论文抽屉，点击任意节点即刻打开论文阅读。
- **严格无损绑定**：认可路线图仅建立映射关系，**绝不改动你原有的文件夹结构**。

### 4. 在回答里直接看图（带页码引用的论文阅读助手）
阅读助手可按问题检索当前论文、引用精确页码，并在授权后直接写入页内批注。支持 Markdown、KaTeX 数学公式与 Mermaid 流程图页内渲染及放大查看。

![提问后，回答中的三个流程节点和连线逐步出现，并可打开大图](docs/media/assistant-diagram.gif)

### 5. 开放外部 AI Agent Skill（`folio-paper-manager`）
内置标准 Agent Skill（[skills/folio-paper-manager/SKILL.md](skills/folio-paper-manager/SKILL.md)）与本机回环 HTTP API（`/api/library/skill/*`），让 **Claude Code、Codex、Cursor、Gemini CLI、Antigravity** 等外部 AI 工具直接替你从 arXiv / URL 下载论文、解析元数据、去重入库并按目录整理，切回 Folio 自动实时同步。在 **系统设置（`⌘,`）→ 外部 AI Skill** 中可一键安装、复制或下载。

### 6. 原生 macOS 桌面应用 & Windows 打包架构
macOS 客户端使用 Swift、AppKit 和 WKWebView。一个 Rust 进程提供静态阅读器、文献库、PDF 批注和 [Folio Harness](backend/README.md)，启动时无须安装 Python 或 Node.js。阅读器界面使用 TypeScript 和 React。Windows 仍是 C++ / WebView2 工程骨架，详见[桌面客户端指南](desktop/README.md)。

---

## 快速开始

### macOS 客户端（推荐）

支持 macOS 13.0 及以上系统。应用版本可在「系统设置 → 通用」中查看。当前需从 GitHub 手动下载更新，退出 Folio 后替换应用即可。文献和设置默认保存在独立的 `~/.local/share/folio` 目录。

1. 前往 [GitHub Releases](https://github.com/Tauh8/folio-paper-reader/releases) 下载对应架构的 `.dmg` 安装包（Apple Silicon 选 `arm64`，Intel 选 `x86_64`）。
2. 打开镜像，将 **Folio.app** 拖入 **Applications** 文件夹。
3. 应用暂未进行 Apple 开发者签名，首次打开若提示「已损坏」或「无法验证开发者」，请在终端运行以下命令后重新打开：

   ```sh
   xattr -cr /Applications/Folio.app
   ```

阅读与批注支持离线使用；按 `⌘,`（或点击右上角设置图标）可在**系统设置 → 模型与翻译**中配置 DeepSeek 或任意 OpenAI 兼容接口（OpenAI / Kimi / 通义千问等）。

### 从源码运行本机版（macOS / Linux）

构建需要 Rust 1.91+、Node.js 22.13+、npm、Python 3 和 pip。安装包内仅含原生服务、PDFium、前端及许可证。问答功能要求所选模型支持 Chat Completions 工具调用。

```sh
npm ci
npm run desktop:build
npm run desktop:start
```

打开 [http://127.0.0.1:17321](http://127.0.0.1:17321) 即可使用。

### 从源码构建 macOS 客户端

```sh
# 构建并安装本地桌面端
npm run desktop:macos:install

# 构建分发安装包 Folio.dmg
npm run desktop:macos:release
```

---

## 数据存储与隐私边界

| 数据 | 保存位置 |
| --- | --- |
| PDF、目录清单（`catalog.json`）与原生批注 | 本机文献库目录（首次修改前的 PDF 原件单独备份在 `state/originals`） |
| 精读路线图缓存、星标、阅读进度与历史对话 | 本机持久化状态与同源浏览器存储 |
| 外部 AI Skill API | 仅监听 `127.0.0.1`，写操作受同源与 `X-Reader-Action: 1` 保护 |
| 发送给模型的内容 | 翻译发送选段，题名翻译可包含摘要。问答发送当前页、选段、最近历史及工具检索的片段。路线图发送论文元数据、节选和阅读卡片。 |

部署迁移、版本回退与备份说明见 [部署与更新](service/README.md)，完整变更记录见 [CHANGELOG.md](CHANGELOG.md)。

---

## 开发与许可

- 代码结构、质量检查与浏览器回归测试见 [贡献指南](CONTRIBUTING.md)
- 安全策略与漏洞反馈见 [SECURITY.md](SECURITY.md)
- 桌面端原生打包架构见 [desktop/README.md](desktop/README.md)
- Folio 原创代码采用 [MIT License](LICENSE)，第三方依赖与演示资源遵循 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
