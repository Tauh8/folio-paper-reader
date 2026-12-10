# Folio

> 面向双栏学术论文的自托管桌面 & Web 论文工作台 —— 跨栏划词翻译、原生 PDF 批注、多 Agent 研究路线图、macOS 原生桌面端，以及开放给外部 AI 工具的 Agent Skill。

![License: MIT](https://img.shields.io/badge/License-MIT-0f6b54.svg)
![Version](https://img.shields.io/badge/Version-0.3.0-111827.svg)
![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows%20(preview)-475569.svg)

---

## 核心特性

### 1. 从一栏读到下一栏（双栏精准划词与流式翻译）
连续滚动与触控板缩放时，选区严格沿论文阅读顺序衔接，智能识别图注、页脚与跨栏断行。原文保留公式和字体信息，支持**通用翻译**与**学术术语翻译**流式返回；在译文中选中任意一句即可反向高亮定位回 PDF 原文。

![在左栏末段按下鼠标，拖到右栏，查看同一段的流式译文](docs/media/column-translation.gif)

### 2. 让批注随 PDF 一起走（增量写入原生 PDF 批注）
支持译文批注、手写笔迹与可拖动标签，40 字以内短批注直接呈现于外侧空白页边。所有批注通过增量写入持久化到库内 PDF（首次修改前自动备份原件于 `state/originals`），在系统预览或其他 PDF 阅读器中同样可读。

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
采用「原生 Swift + AppKit / WKWebView 轻量外壳 + 本地自托管前后端服务」架构，支持一体化无边框标题栏、原生菜单与快捷键、LaunchAgent 后台服务托管与一键 `.app` / `.dmg` 构建；同时预留 C++ / WebView2 Windows 桌面端工程骨架，详见 [桌面客户端指南](desktop/README.md)。

---

## 快速开始

### 环境要求
- macOS（13.0+，同时支持 Apple Silicon 与 Intel）或 Linux（Windows 桌面端打包骨架见 `desktop/windows`）
- Git、Python 3.12、Node.js `>= 22.13` 及 npm

### 方式一：下载 macOS 安装包（`.dmg`，推荐）

1. 前往 [GitHub Releases](https://github.com/Tauh8/folio-paper-reader/releases) 下载最新版本的通用安装包 `Folio-v*-macos-universal.dmg`。
2. 双击打开 `.dmg` 镜像，在安装页面中将 **Folio.app** 拖入右侧 **Applications（应用程序）** 文件夹。
3. **未签名应用首次打开说明（必读）**：
   由于开源分发版本未使用 Apple Developer ID 签名与公证，首次打开时 macOS 可能会提示「**“Folio”已损坏，无法打开**」或「**无法验证开发者**」。请在**终端（Terminal）**中运行以下命令移除系统隔离属性后再打开：

   ```sh
   xattr -cr /Applications/Folio.app
   ```

   > 若提示权限不足，请改用 `sudo xattr -cr /Applications/Folio.app` 并输入开机密码执行。

4. **首次使用请先初始化本机文献服务**（`Folio.app` 为约 2 MB 的轻量原生桌面壳，自动托管并连接本机自托管服务）：

   ```sh
   git clone https://github.com/Tauh8/folio-paper-reader.git
   cd folio-paper-reader
   python3.12 scripts/folio.py init
   python3.12 scripts/folio.py install v0.3.0
   ```

   初始化完成后，直接从「应用程序」或聚焦搜索启动 **Folio** 即可。

### 方式二：本地自托管（浏览器访问）

```sh
python3.12 scripts/folio.py init
python3.12 scripts/folio.py install v0.3.0
python3.12 scripts/folio.py start
```

打开 [http://127.0.0.1:17321](http://127.0.0.1:17321) 即可使用。阅读与批注完全可离线运行；按 `⌘,`（或点击右上角设置图标）可在**系统设置 → 模型与翻译**中配置 DeepSeek 官方或任意 OpenAI 兼容接口（OpenAI / Kimi / 通义千问等）。

### 从源码自行构建 macOS 原生应用与 DMG

```sh
# 构建并直接安装到 /Applications/Folio.app
npm run desktop:macos:install

# 构建通用架构（arm64 + x86_64）且带自定义安装页面的分发镜像 Folio.dmg
npm run desktop:macos:release
```

---

## 数据存储与隐私边界

| 数据 | 保存位置 |
| --- | --- |
| PDF、目录清单（`catalog.json`）与原生批注 | 本机文献库目录（首次修改前的 PDF 原件单独备份在 `state/originals`） |
| 精读路线图缓存、星标、阅读进度与历史对话 | 本机持久化状态与同源浏览器存储 |
| 外部 AI Skill API | 仅监听 `127.0.0.1`，写操作受同源与 `X-Reader-Action: 1` 保护 |
| 发送给模型的内容 | 翻译仅发送所选段落；问答按需读取当前论文片段；多 Agent 路线图在本地解析文本后发送 |

部署迁移、版本回退与备份说明见 [部署与更新](service/README.md)，完整变更记录见 [CHANGELOG.md](CHANGELOG.md)。

---

## 开发与许可

- 代码结构、质量检查与浏览器回归测试见 [贡献指南](CONTRIBUTING.md)
- 安全策略与漏洞反馈见 [SECURITY.md](SECURITY.md)
- 桌面端原生打包架构见 [desktop/README.md](desktop/README.md)
- Folio 原创代码采用 [MIT License](LICENSE)，第三方依赖与演示资源遵循 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
