# 配置、迁移与发布

使用 [macOS 或 Windows 安装包](../SUPPORT.md)的用户可直接安装并在本地使用。本文档面向需要自定义数据目录、从旧安装迁移数据，或负责签发桌面更新的维护者。

## 配置与目录

Folio 首次启动会自动创建数据目录与 `reader.env` 配置文件（[配置模板](../config/reader.env.example)）：

- **macOS**：默认数据根目录为 `~/.local/share/folio`
- **Windows**：默认数据根目录为 `%LOCALAPPDATA%\Folio`
- 可通过环境变量 `FOLIO_HOME` 指定自定义绝对路径。

| reader.env 设置 | 用途 |
| --- | --- |
| `FOLIO_PORT` | Rust 服务绑定 `127.0.0.1`，默认端口 `17321`。 |
| `FOLIO_MODEL_BASE`、`FOLIO_MODEL`、`FOLIO_MODEL_KEY` | 兼容 Chat Completions 的接口根地址、模型标识和密钥。支持在本机配置回环地址。 |
| `DEEPSEEK_API_KEY`、`READER_ASSISTANT_MODEL` | 默认直连 DeepSeek 的 API 配置（也用于联网搜索）。设置自定义地址后不会复用原服务的密钥。 |
| `READER_DESKTOP` | 设为 `1` 可调起系统默认 PDF 阅读器和文件管理器。 |
| `READER_IMPORT_SOURCE` | 可选的原件目录。批注始终写入库内副本。 |

默认路径相对于数据根目录。若单独配置了 `READER_LIBRARY` 或 `READER_STATE`，备份时也要包含实际目录。

| 位置 | 内容 |
| --- | --- |
| `library/` | 文献目录 `catalog.json`、PDF、上传文件和版面缓存 |
| `state/originals/`、`state/cards/` | 首次批注前的原件和路线图精读卡片缓存 |
| `state/workspace.sqlite3`、`state/snapshots/` | 桌面工作区、用量记录和本机快照。快照覆盖范围见[备份说明](guide.md#回收备份和迁移)。 |
| `state/search.sqlite3` | 可重建的本机全文索引和页文本 |
| `state/model.json`、`reader.env` | 模型配置或凭据。请保护数据目录和备份，避免泄露明文密钥。 |

## 本机源码运行

在仓库根目录执行 `npm ci` 和 `npm run desktop:build`，随后运行 `npm run desktop:start`（Windows 下运行 `desktop\build\runtime\bin\folio.exe`）。桌面端由原生壳直接托管同一个 Rust 二进制，无需任何外部 Python 或 Node 运行时。技术细节见 [Folio Harness](../backend/README.md)。

## 从现有安装迁移

1. 退出正在运行的 Folio，备份原数据目录和浏览器站点数据。
2. 将原库的 `catalog.json`、`papers/`、`uploads/`、`layout-v1/`（若有）复制到新根目录的 `library/`，将原 `state/` 内容复制到新根目录的 `state/`。
3. 启动新版本并打开一篇已有批注的论文，确认文件夹、原文、批注和历史对话均完整可读。

## macOS 签名更新

Folio 0.8.2 起在 macOS 上使用 [Sparkle](https://sparkle-project.org/documentation/publishing/) 检查独立的 Apple Silicon 和 Intel 更新清单。默认自动检查，后台下载需手动开启。更新仅替换应用，数据和配置目录独立。需要手动恢复时，退出 Folio，下载并验证上一版 DMG 后替换应用。回退前先备份文献库和设置。

发布前请先完成以下检查：

1. 核对 `package.json`、npm 锁文件、Rust 清单与锁文件，以及 macOS、Windows 工程中的版本字段。同步 macOS 构建号和安装包资源。用 `git diff --check` 检查提交内容。
2. 在 [CHANGELOG.md](../CHANGELOG.md) 添加版本小节，标题使用 `## 版本号`，省略 `v`。说明可见变化、迁移方式和兼容性影响。[发布工作流](../.github/workflows/release.yml)从这里提取说明。
3. 按[贡献指南](../CONTRIBUTING.md#完整检查)核验，确认 `main` 的 [Folio checks](https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml) 已通过。只改文档和仓库模板时无需触发应用更新。

发布者在持有发布密钥的 Mac 上使用完整克隆。确认主分支检查通过后，在与远端主分支一致的干净工作区运行 `python3.12 scripts/publish-update.py --release`，一次完成打标签、等待 GitHub 构建和签发更新清单。已发布标签可在检出后单独执行以下签发命令。Python 需 3.12 或更新版本，私钥文件权限为 `0600`，通过环境变量 `FOLIO_SIGNING_KEY` 指定路径。

~~~sh
python3.12 scripts/publish-update.py --publish
~~~

脚本核对官方仓库、版本、架构、摘要和应用内公钥，在本机签名并验证安装包和两份 XML，最后将清单一起推至 `folio-updates` 分支。不带参数运行可演练签发。缺少清单或签名校验失败时不会更新。不要改写已经签名的发布物，修复请递增版本与构建号。私钥应在仓库外安全备份。
