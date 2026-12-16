# 参与 Folio 开发

[报告问题](https://github.com/Tauh8/folio-paper-reader/issues/new?template=bug_report.yml) · [建议功能](https://github.com/Tauh8/folio-paper-reader/issues/new?template=feature_request.yml) · [改进文档](https://github.com/Tauh8/folio-paper-reader/issues/new?template=documentation.yml) · [私下报告安全问题](SECURITY.md)

第一次参与时，可以从复现一个阅读问题、补充回归用例或修正一段安装说明开始。已有解决方案可以直接提 PR。涉及文献格式、模型发送范围或数据迁移的改动，建议先在 [Issues](https://github.com/Tauh8/folio-paper-reader/issues) 说明用户场景和兼容性影响。

## 第一次提交

1. Fork 仓库，从最新的 `main` 创建分支。在下方命令中将 `YOUR_ACCOUNT` 换成自己的 GitHub 用户名。
2. 一次集中解决一个问题。修复缺陷时，尽量留下能在旧版复现的用例。
3. 按[改动范围](#按改动选择测试)验证，检查 `git diff --check` 和待提交文件。仅修改文档时，检查链接、命令、示例和 GitHub 预览即可。
4. 推送到自己的 Fork，向 `Tauh8/folio-paper-reader:main` 发起 PR。写清用户能看到的变化、验证结果和未覆盖的平台。版本号、标签和签名由维护者在发布时处理。

~~~sh
git clone https://github.com/YOUR_ACCOUNT/folio-paper-reader.git
cd folio-paper-reader
git remote add upstream https://github.com/Tauh8/folio-paper-reader.git
git fetch upstream main
git switch --no-track -c fix/reader-selection upstream/main
~~~

提交前确认没有个人 PDF、全库测试结果、`reader.env`、`model.json`、访问令牌或签名密钥。截图和录屏优先使用公开样本。讨论中请围绕复现步骤和代码说明分歧。

## 本地开发

下列命令从仓库根目录执行，适用于 macOS 和 Linux。Node.js 需要 22.13 或更高版本。只改阅读器界面和逻辑时，可以先运行前端检查。

~~~sh
npm ci
npm run check
~~~

`npm run check` 依次检查格式、ESLint、TypeScript 和 Node 测试。`npm run format` 会改写多个目录的格式，提交前请检查差异。

### 在独立文献库里试用

完整桌面服务还需要 Rust 1.91 或更高版本、Cargo、Python 3 和 pip。构建脚本从锁定的 wheel 提取 PDFium。运行时由 Rust 提供界面和文献接口。命令会为本次启动取消已有文献目录和状态目录的环境变量覆盖。

~~~sh
npm run desktop:build
env -u READER_LIBRARY -u READER_STATE \
  FOLIO_HOME="$(mktemp -d)" FOLIO_PORT=17331 \
  FOLIO_WEB_ROOT="$PWD/desktop/build/client" npm run desktop:start
~~~

在 Ego Browser 打开 [本机测试页](http://127.0.0.1:17331)，导入 [BERT 示例 PDF](public/papers/bert.pdf)。可在另一个终端执行 `curl -fsS http://127.0.0.1:17331/api/health`，正常响应包含 `folio-rust` 和版本号。按 Ctrl+C 停止服务。临时目录会保留到系统清理，重复执行启动命令会得到一个新库。

上面的命令通过 `FOLIO_WEB_ROOT` 直接读取客户端目录。只改前端时，运行 `npm run desktop:client` 后刷新页面。改 Rust 或打包资源时，重建并重启服务。独立 Web 构建使用 `npm run build`。需要验证原生菜单、文件关联或更新时，见 [macOS 客户端](desktop/README.md)。

## 按改动选择测试

| 改动 | 建议先跑 | 再核对 |
| --- | --- | --- |
| 双栏、跨页划词和文字层 | `node --experimental-strip-types --test tests/selection-stability.test.mjs tests/body-layout.test.mjs` | 在 macOS 跑 `npm run test:selection:macos`，检查正反拖选、高亮、复制和缩放。详见[划词批测](docs/selection-testing.md)。 |
| 阅读问答、流程图和滚动 | `node --experimental-strip-types --test tests/diagram.test.mjs tests/flowLayout.test.mjs tests/answer-scroll.test.mjs` | 用窄侧栏和研究工作台检查分支间距、路径聚焦、深色模式与放大。流式回答中途向上滚动，确认阅读位置保持不变。 |
| 研究工作台、路线图、文献检索 | `node --experimental-strip-types --test tests/research.test.mjs tests/roadmap.test.mjs`，以及 Rust 测试 | 用空文件夹、子文件夹和多篇样本核对范围、页码、引用和停止生成。 |
| PDF 写入、手写与撤销 | `node --experimental-strip-types --test tests/mark-editing.test.mjs` | 在同一会话内撤销和重做，再关闭、重开检查保存结果和原件备份。涉及后端写入时另跑接口测试。 |
| Rust 接口、权限、存储和升级 | 下方的 Cargo 检查和 `tests/rust_backend.py` | 在一次性数据目录里测试重启、取消、失败恢复及旧数据读取。 |
| Swift、桥接或安装包 | `npm run desktop:macos` | `bash desktop/macos/Tests/verify-bundle.sh desktop/build/Folio.app`，并在对应架构实测启动与退出。 |

### 流程图复现样例

把下面的源码作为回答中的 `mermaid` 代码块使用。应当显示四个节点、四条连线。选中「全文检索」时，输入和汇合节点保留，另一条并行分支淡出。放大后检查路径是否保留，按 `0` 适应窗口。

~~~mermaid
flowchart TD
    A["研究问题"] --> B["全文检索"]
    A --> C["查看原文"]
    B --> D["核对页码"]
    C --> D
~~~

图表代码完整前只显示绘制状态。后续文字不应让 PDF 重排。含分组、特殊形状和时序图的回答还要检查 Mermaid 兼容路径，错误源码应能看到重试与修复入口。

## 完整检查

下列命令对应 [Folio checks](.github/workflows/check.yml) 的 Linux `reader` 任务。CI 使用 Node.js 22、Python 3.12 和 Rust 1.91.1。若已在本地完成 `npm ci`，可跳过重复安装。需要 rustfmt 和 Clippy。

~~~sh
npm ci
python3.12 -m venv .venv-reader
. .venv-reader/bin/activate
python -m pip install --require-hashes -r service/requirements.txt
python -m pip install ruff==0.17.6
ruff check service scripts/folio.py scripts/build-runtime.py scripts/publish-update.py tests/browser/*.py tests/rust_*.py
ruff format --check service scripts/folio.py scripts/build-runtime.py scripts/publish-update.py tests/browser/*.py tests/rust_*.py
npm run check
python -m unittest discover -s service -q
npm run build
rustup toolchain install 1.91.1 --profile minimal --component rustfmt,clippy
export RUSTUP_TOOLCHAIN=1.91.1
cargo fmt --manifest-path backend/Cargo.toml --check
cargo clippy --manifest-path backend/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path backend/Cargo.toml --locked
npm run desktop:build
python tests/rust_backend.py
~~~

接口测试会启动临时服务和模拟模型，无需真实 API Key。可用 `FOLIO_TEST_RUNTIME` 指定已打包应用内 `Contents/Resources/runtime` 的绝对路径。批量核验 PDF 写入可用 `python tests/rust_corpus.py "$LIB/papers"`，其中 `LIB` 是含数字编号 PDF 的测试库目录。脚本只改动临时副本。

### GitHub 检查失败时

在 PR 的 **Checks** 中打开失败任务，先看第一个失败步骤。`reader` 涵盖 Web 构建、旧版 Python 兼容性、Rust 和桌面接口测试。PR 和 `main` 推送还会在 Apple Silicon 与 Intel 两种 macOS 环境运行下列命令。

~~~sh
npm ci
npm run desktop:client
npm run test:selection:macos
~~~

划词任务失败时，可以下载对应架构的 `selection.log`。若只在远端失败，先对照提交、运行器架构、工具链和锁文件。发布标签时，两个 [DMG 构建任务](.github/workflows/release.yml) 各自运行原生划词检查，因此复用工作流中的单独 `selection` 任务会显示跳过。

## 代码地图

| 区域 | 入口与职责 |
| --- | --- |
| [文献库](app/desk/data.ts) | `libraryApi.ts` 封装文献接口，`useStoredRecord.ts` 处理本机记录与同步。变更文献 ID、存储键或目录结构时，请用旧数据的测试副本核对迁移。 |
| [阅读器](app/desk/) | `pdfDocument.ts` 加载文档，`pageLayout.ts` 缓存版面，`readingOrder.ts` 和 `bodyLayout.ts` 计算正文顺序。`selectionLayer.ts` 管文字层，`selectionGeometry.ts` 与 `selection.ts` 管高亮和手势。 |
| [回答渲染](app/desk/Markdown.tsx) | `diagramText.ts` 识别代码块，`Diagram.tsx` 调度渲染和放大，`flowLayout.ts`、`FlowGraphic.tsx` 和 `flowTrace.ts` 负责布局、绘图和路径聚焦。`useAnswerScroll.ts` 管理跟随滚动。 |
| [Rust 服务](backend/README.md) | `harness.rs` 管单篇问答和工具授权，`research.rs`、`retrieval.rs` 与 `search.rs` 负责研究问答与搜索，`workspace.rs` 负责工作区和快照。`marks.rs` 与 `appearance.rs` 处理 PDF 批注。 |
| [桌面构建](desktop/README.md) | `desktop/web` 与 `scripts/build-desktop.mjs` 生成客户端，`scripts/build-runtime.py` 打包运行时。Swift 代码在 `desktop/macos/Sources`。 |
| [部署与兼容性](service/README.md) | `service/` 保留旧 Python 文献接口和测试，`scripts/folio.py` 管理源码安装、启动与回退。`app/api/reader` 和 `worker/` 用于独立 Web 部署。 |

## 依赖和演示素材

- 修改 npm 或 Cargo 依赖时同步锁文件。更新 Python 依赖时编辑 `service/requirements.in`，用下方命令重建哈希锁。检查上游许可并同步[第三方说明](THIRD_PARTY_NOTICES.md)。
- [中文首页](README.md)和[英文首页](README.en.md)介绍核心体验与安装入口，具体步骤放在[使用指南](docs/guide.md)，故障排查放在[使用帮助](SUPPORT.md)。调整功能时请同步核对菜单名、链接和快捷键。
- 演示素材放在 `docs/media/`。使用隔离的示例库和可公开的论文，注明演示版本、预设回复和拼接画面。请给图片写替代文字，确认手机宽度下也能看清重点，避免展示个人目录、密钥和真实对话。

~~~sh
uv pip compile --python-version 3.12 --universal --generate-hashes --no-emit-index-url --no-header service/requirements.in -o service/requirements.txt
~~~
