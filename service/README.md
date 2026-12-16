# 部署与更新

使用 [macOS 安装包](../SUPPORT.md)的用户可以在应用内检查更新。下面的 `scripts/folio.py` 面向在 macOS 或 Linux 上从源码管理本机服务的用户。维护者发布桌面更新时请看[签名更新](#macos-签名更新)。

## 配置与目录

从项目根目录执行 `python3.12 scripts/folio.py init`。默认数据根目录为 `~/.local/share/folio`。可以事先设置绝对路径 `FOLIO_HOME`，随后为所有 Folio 命令使用同一路径。`init` 会生成随机服务令牌并以 0600 创建 `reader.env`，重复执行会保留已有配置。[配置模板](../config/reader.env.example)

| reader.env 设置 | 用途 |
| --- | --- |
| FOLIO_PORT | Rust 服务绑定 127.0.0.1，默认端口 17321。 |
| FOLIO_MODEL_BASE、FOLIO_MODEL、FOLIO_MODEL_KEY | 兼容 Chat Completions 的接口根地址、模型标识和密钥。支持在本机配置回环地址。 |
| DEEPSEEK_API_KEY、READER_ASSISTANT_MODEL | 保留原有的直连 API 配置。设置自定义地址后不会复用原服务的密钥。 |
| READER_DESKTOP | 设为 1 可调起系统阅读器和文件管理器。 |
| READER_IMPORT_SOURCE | 可选的原件目录。批注写入库内副本。 |
| READER_SERVICE_TOKEN、READER_SERVICE_URL | 保留给旧 Web 部署。桌面端只使用一个端口。 |

默认路径相对于数据根目录。若单独配置了 `READER_LIBRARY` 或 `READER_STATE`，备份时也要包含实际目录。

| 位置 | 内容 |
| --- | --- |
| `library/` | 文献目录 `catalog.json`、PDF、上传文件和版面缓存 |
| `state/originals/`、`state/cards/` | 首次批注前的原件和阅读卡片 |
| `state/workspace.sqlite3`、`state/snapshots/` | 桌面工作区、用量记录和本机快照。快照覆盖范围见[备份说明](../docs/guide.md#回收备份和迁移)。 |
| `state/search.sqlite3` | 可重建的本机全文索引和页文本 |
| `state/model.json`、`reader.env` | 模型配置或凭据。设置面板保存的 `model.json` 权限为 0600，优先于环境配置。 |

配置文件可能包含明文密钥，请保护数据目录和备份。旧网页加密 Cookie 内的自定义密钥需要在新桌面端重新输入。

## 本机运行

先从工作区根目录运行 `npm ci` 和 `npm run desktop:build`，随后运行 `npm run desktop:start`。桌面端由 Swift 直接启动同一个 Rust 二进制。应用在本机使用，无须再启动内部模型代理或工具回调服务。技术细节见 [Folio Harness](../backend/README.md)。

旧 Python 服务保留文献接口及回归测试，问答迁移到了 Rust。可选 Web Worker 代理文献时，将该 Worker 的 `READER_SERVICE_URL` 指向 Rust 的 `http://127.0.0.1:17321/api/library`，并设置与本机一致的 `READER_SERVICE_TOKEN`。这要求 Worker 与服务位于同一台机器。独立网页的模型设置与桌面端各自保存。

## 从现有安装迁移

1. 停止对旧网站文献库的写入，备份旧库和原浏览器站点数据。
2. 把**旧网站库**的 `catalog.json`、`papers/`、`uploads/`、`layout-v1/`（若有）复制到新根目录的 `library/`。目录层级和论文 ID 随索引保留。把已有的服务 `state/` 内容复制到新根目录的 `state/`。
3. 保留原浏览器、协议、主机名与端口，即可继续使用保存在该来源下的阅读记录和手动清单。在 macOS 桌面模式可配置 Finder 入口。
4. 打开一篇已有批注的论文，检查文件夹、原文、批注和历史对话。已有 PDF 上的 Folio 批注可继续修改和删除。

## 更新和回退

安装新版本时，先在本地仓库取得目标提交或发布标签。以下 shell 示例会让你输入选定的版本：

~~~sh
git fetch --tags
printf '%s ' '要安装的标签或提交：'
read -r revision
python3.12 scripts/folio.py install "$revision"
python3.12 scripts/folio.py status
~~~

安装器从包含 Rust 工程的提交导出源码，在单独目录执行 npm ci、静态检查、Rust 测试和生产构建，再用临时文献库验证服务能否启动。成功后原子切换版本记录，**下一次启动**使用新版本。正在进行的阅读会话可先结束，再停止旧进程并重新运行 `start`。失败的安装会保留之前的版本选择。

~~~sh
python3.12 scripts/folio.py rollback
python3.12 scripts/folio.py start
~~~

回退会选回上一次通过检查的代码版本。当前启动器仅运行带 Rust 后端的版本。两个版本共享同一份文献和配置。回退前请备份数据，并在[更新记录](../CHANGELOG.md)中核对格式兼容性。

## macOS 签名更新

Folio 0.8.2 起使用 [Sparkle](https://sparkle-project.org/documentation/publishing/) 检查独立的 Apple Silicon 和 Intel 更新清单。默认自动检查，后台下载需手动开启。更新仅替换应用，数据和配置目录独立。需要手动恢复时，退出 Folio，下载并验证上一版 DMG 后替换应用。回退前先备份文献库和设置。

发布前请先完成以下检查。

1. 核对 `package.json`、npm 锁文件、Rust 清单与锁文件，以及 macOS、Windows 工程中的版本字段。同步 macOS 构建号和 DMG 资源。用 `git diff --check` 检查提交内容。
2. 在 [CHANGELOG.md](../CHANGELOG.md) 添加版本小节，标题使用 `## 版本号`，省略 `v`。说明可见变化、迁移方式和兼容性影响。[发布工作流](../.github/workflows/release.yml)从这里提取说明。
3. 按[贡献指南](../CONTRIBUTING.md#完整检查)核验，确认 `main` 的 [Folio checks](https://github.com/Tauh8/folio-paper-reader/actions/workflows/check.yml) 已通过。只改文档和仓库模板时无需触发应用更新。

发布者在持有发布密钥的 Mac 上使用完整克隆。确认主分支检查通过后，在与远端主分支一致的干净工作区运行 `python3.12 scripts/publish-update.py --release`，一次完成打标签、等待 GitHub 构建和签发更新清单。已发布标签可在检出后单独执行以下签发命令。Python 需 3.12 或更新版本，私钥文件权限为 0600，通过环境变量 `FOLIO_SIGNING_KEY` 指定路径。

~~~sh
python3.12 scripts/publish-update.py --publish
~~~

脚本核对官方仓库、版本、架构、摘要和应用内公钥，在本机签名并验证安装包和两份 XML，最后将清单一起推至 `folio-updates` 分支。不带参数运行可演练签发。缺少清单或签名校验失败时不会更新。不要改写已经签名的发布物，修复请递增版本与构建号。私钥应在仓库外安全备份。Sparkle 更新签名和 Apple Developer ID 公证是独立的步骤。
