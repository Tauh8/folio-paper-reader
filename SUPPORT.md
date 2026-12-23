# 使用帮助与反馈

[下载最新稳定版](https://github.com/Tauh8/folio-paper-reader/releases/latest) · [查看更新记录](CHANGELOG.md) · [阅读入门](docs/guide.md#阅读一篇论文) · [开发环境](CONTRIBUTING.md#本地开发)

## 核对安装包

在同一条 GitHub Release 的 **Assets** 中下载对应平台的安装包和同名 `.sha256` 文件，放在同一目录并保留原文件名。

### macOS

在「关于本机」查看芯片，Apple Silicon 对应 `arm64`，Intel 对应 `x86_64`。例如核对位于「下载」目录的 1.0.2 Apple Silicon 安装包：

~~~sh
cd "$HOME/Downloads"
shasum -a 256 -c Folio-v1.0.2-macos-arm64.dmg.sha256
~~~

输出文件名和 `OK` 表示文件与公布的摘要一致。

### Windows（10 / 11 · x64）

下载 `Folio-v1.0.2-win-x64-setup.exe`（或便携版 `Folio-v1.0.2-win-x64-portable.zip`）与对应 `.sha256` 文件，在 PowerShell 中核对：

~~~powershell
cd "$env:USERPROFILE\Downloads"
Get-FileHash .\Folio-v1.0.2-win-x64-setup.exe -Algorithm SHA256
Get-Content .\Folio-v1.0.2-win-x64-setup.exe.sha256
~~~

比对两行哈希一致即可继续安装。找不到文件时检查目录和浏览器是否给重名文件加了编号。摘要不匹配时请停止安装，从[本仓库的发布页](https://github.com/Tauh8/folio-paper-reader/releases)重新下载两份文件。若仍有异常，请记录版本、架构和校验输出。

## 首次打开应用

- **macOS**：当前安装包使用本地签名，尚未经 Apple 公证。核对来源和摘要后，打开镜像，把 Folio 拖入「应用程序」，再从那里启动。若提示无法验证开发者，只有在确认来源可信且愿意继续时，才按 [Apple 官方说明](https://support.apple.com/zh-cn/102445)前往「系统设置 → 隐私与安全性」，找到对应应用并选择「仍要打开」。
- **Windows**：当前安装包尚未购置商业代码签名证书。核对 SHA-256 一致后，若 Windows SmartScreen 提示未知发布者，点击「更多信息 → 仍要运行」即可。安装版默认安装至 `%LOCALAPPDATA%\Programs\Folio`，无需管理员权限。
- 若系统提示应用已损坏或发现安全异常，请停止打开并核对来源与摘要，如有疑问请按[安全报告指南](SECURITY.md)联系维护者。

## 更新与备份

在「设置 → 通用」查看当前版本并检查更新。macOS 通过 Sparkle、Windows 通过内置 Ed25519 + SHA-256 签名更新器获取对应平台的更新。GitHub Release 和签名更新清单分步发布，发布页可能先出现新版本。若没有收到提示，请核对自动检查选项、稳定版或测试版通道，并稍后手动检查；也可以退出应用后手动安装新版本覆盖更新。

- **准备迁移或回退**时，先在「回收与备份」创建并校验快照。快照不含模型连接和密钥。退出应用后，另行备份整个数据目录：macOS 默认为 `~/.local/share/folio/`，Windows 默认为 `%LOCALAPPDATA%\Folio\`（自定义过 `FOLIO_HOME` 时请使用实际路径）。备份可能含有明文密钥。
- **更新后看不到旧文献**时，先核对登录用户、数据目录和启动方式。自定义目录还需检查 `READER_LIBRARY`、`READER_STATE` 以及地址和端口。不要先清除站点数据或覆盖旧目录。详见[迁移说明](docs/deployment.md#从现有安装迁移)。

## 常见问题

| 遇到的情况 | 先试什么 |
| --- | --- |
| Mac 上「左右并排」不可用 | 用 ⌘N 或右键「在新窗口中打开」建立第二个窗口。退出全屏，确认两个窗口都可见且屏幕宽度足够，再选「窗口 → 左右并排」。[查看步骤](docs/guide.md#多窗口对照阅读)。 |
| 改名后找不到原来的 PDF | 重命名只改变文献库标题。点阅读器顶部「位置」在访达中定位文件。想恢复旧标题，在文献库右键选「重命名 → 恢复原标题」，再保存。 |
| 双栏划词漏行、选到图注 | 等文字层加载完成。阅读器自动识别双栏。请记录 PDF 页序、栏位、缩放和拖选方向。如页脚出现「按原始顺序划词」，可对照切换前后的结果。也可以用 [BERT 样本](public/papers/bert.pdf)复测。 |
| 扫描件不能划词或搜不到 | 确认页面有没有可复制的文字层。阅读器的逐页 OCR 需要本机 Tesseract 和英文语言包。全文索引使用 PDF 自带的文字层。 |
| 问答或翻译连不上 | 在「模型与翻译」核对厂商、接口地址、模型 ID 和账户权限，再点测试连接。测试会向该服务发出请求，可能计费。单篇问答还需要模型支持工具调用。 |
| 选了文件夹，回答只引用几篇 | 展开回答下方的检索记录，查看本轮使用的论文和页码。可缩小范围或明确指定文献和页码。[了解检索范围](docs/guide.md#全文检索和文件夹问答)。 |
| 图表报错或挤在一起 | 等图表代码生成完整，尝试放大。若仍异常，请保留可公开的最小 Mermaid 示例、窗口宽度和深浅模式。 |
| 改了前端却没看到变化 | 确认启动的是刚构建的服务。使用[独立测试库](CONTRIBUTING.md#在独立文献库里试用)和开发端口，重建客户端后刷新。 |

## 选择反馈入口

先[搜索已有问题](https://github.com/Tauh8/folio-paper-reader/issues)。相同问题可补充环境和复现线索，无需重复提交。

- [报告问题](https://github.com/Tauh8/folio-paper-reader/issues/new?template=bug_report.yml)时写明版本、运行环境、操作步骤和实际结果。
- [建议功能](https://github.com/Tauh8/folio-paper-reader/issues/new?template=feature_request.yml)时说说你在完成什么任务，以及目前哪一步不方便。
- [改进文档](https://github.com/Tauh8/folio-paper-reader/issues/new?template=documentation.yml)时附上页面和小节，或直接[提交修改](CONTRIBUTING.md#第一次提交)。

**Issues 和 PR 公开可见。** 请裁剪截图和日志，移除个人信息、密钥、私人对话及未公开论文。涉及安全风险时请先看[安全报告指南](SECURITY.md)。
