# 使用帮助与反馈

[下载最新稳定版](https://github.com/Tauh8/folio-paper-reader/releases/latest) · [查看更新记录](CHANGELOG.md) · [阅读入门](README.md#阅读一篇论文) · [开发环境](CONTRIBUTING.md#本地开发)

## 核对安装包

在 Mac 的「关于本机」查看芯片。Apple Silicon 对应 `arm64`，Intel 对应 `x86_64`。在同一条 GitHub Release 的 **Assets** 下载对应的 `.dmg` 和 `.dmg.sha256`，放在同一个目录，保留原文件名。

例如，下面的命令核对位于「下载」目录的 0.8.5 Apple Silicon 安装包。请按实际下载的版本和架构替换文件名。

~~~sh
cd "$HOME/Downloads"
shasum -a 256 -c Folio-v0.8.5-macos-arm64.dmg.sha256
~~~

输出文件名和 `OK` 表示文件与公布的摘要一致。找不到文件时检查目录和浏览器是否给重名文件加了编号。摘要不匹配时请停止安装，从[本仓库的发布页](https://github.com/Tauh8/folio-paper-reader/releases)重新下载两份文件。若仍有异常，请记录版本、架构和校验输出。

## 首次打开应用

当前 macOS 安装包使用本地签名，尚未经 Apple 公证。核对来源和摘要后，打开镜像，把 Folio 拖入「应用程序」，再从那里启动。

- 若提示无法验证开发者，只有在确认来源可信且愿意继续时，才按 [Apple 官方说明](https://support.apple.com/zh-cn/102445)前往「系统设置 → 隐私与安全性」，找到对应应用并选择「仍要打开」。
- 若提示应用已损坏、含有恶意软件或将损害电脑，请停止打开。核对下载来源、系统提示和摘要。如仍有疑问，请按[安全报告指南](SECURITY.md)联系维护者。

## 更新与备份

在「设置 → 通用」查看当前版本并检查更新。0.8.2 起，macOS 使用 Sparkle 获取对应架构的签名更新。GitHub Release 和更新清单分步发布，发布页可能先出现新版本。若没有收到提示，请核对自动检查选项、稳定版或测试版通道，并稍后手动检查。也可以退出应用后，用核验过的 DMG 替换原应用。

- **准备迁移或回退**时，先在「回收与备份」创建并校验快照。快照不含模型连接和密钥。退出应用后，另行备份整个数据目录。默认是 `~/.local/share/folio/`，自定义过 `FOLIO_HOME` 时请使用实际路径。备份可能含有明文密钥。
- **更新后看不到旧文献**时，先核对登录用户、数据目录和启动方式。源码版还需检查 `READER_LIBRARY`、`READER_STATE` 以及浏览器使用的地址和端口。不要先清除站点数据或覆盖旧目录。详见[迁移说明](service/README.md#从现有安装迁移)。

## 常见问题

| 遇到的情况 | 先试什么 |
| --- | --- |
| 双栏划词漏行、选到图注 | 等文字层加载完成。阅读器自动识别双栏。请记录 PDF 页序、栏位、缩放和拖选方向。如页脚出现「按原始顺序划词」，可对照切换前后的结果。也可以用 [BERT 样本](public/papers/bert.pdf)复测。 |
| 扫描件不能划词或搜不到 | 确认页面有没有可复制的文字层。阅读器的逐页 OCR 需要本机 Tesseract 和英文语言包。全文索引使用 PDF 自带的文字层。 |
| 问答或翻译连不上 | 在「模型与翻译」核对厂商、接口地址、模型 ID 和账户权限，再点测试连接。测试会向该服务发出请求，可能计费。单篇问答还需要模型支持工具调用。 |
| 选了文件夹，回答只引用几篇 | 展开回答下方的检索记录，查看本轮使用的论文和页码。可缩小范围或明确指定文献和页码。[了解检索范围](README.md#全文检索和文件夹问答)。 |
| 图表报错或挤在一起 | 等图表代码生成完整，尝试放大。若仍异常，请保留可公开的最小 Mermaid 示例、窗口宽度和深浅模式。 |
| 改了前端却没看到变化 | 确认启动的是刚构建的服务。使用[独立测试库](CONTRIBUTING.md#在独立文献库里试用)和开发端口，重建客户端后刷新。 |

## 选择反馈入口

先[搜索已有问题](https://github.com/Tauh8/folio-paper-reader/issues)。相同问题可补充环境和复现线索，无需重复提交。

- [报告问题](https://github.com/Tauh8/folio-paper-reader/issues/new?template=bug_report.yml)时写明版本、运行环境、操作步骤和实际结果。
- [建议功能](https://github.com/Tauh8/folio-paper-reader/issues/new?template=feature_request.yml)时说说你在完成什么任务，以及目前哪一步不方便。
- [改进文档](https://github.com/Tauh8/folio-paper-reader/issues/new?template=documentation.yml)时附上页面和小节，或直接[提交修改](CONTRIBUTING.md#第一次提交)。

**Issues 和 PR 公开可见。** 请裁剪截图和日志，移除个人信息、密钥、私人对话及未公开论文。涉及安全风险时请先看[安全报告指南](SECURITY.md)。
