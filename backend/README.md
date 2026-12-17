# Folio Rust 后端与 Harness

桌面服务和阅读器使用同一来源，默认地址为 `http://127.0.0.1:17321`。macOS 启动器通过 `/api/health` 识别本服务并管理其生命周期。前端由 Vite 在构建时生成，运行时只需 Rust 二进制、PDFium 和静态资源。PDF.js 仍负责显示文献和划词。

## 运行与打包

在仓库根目录执行以下命令。构建需要 Rust 1.91+、Node.js 22.13+、npm 和带 pip 的 Python 3。macOS 构建还需要 Swift 和 Command Line Tools。

~~~sh
npm ci
npm run desktop:build
npm run desktop:start
~~~

[运行时构建脚本](../scripts/build-runtime.py)把 `desktop/build/client/` 复制到 `desktop/build/runtime/client/`。只改前端时可以[直接读取开发目录](../CONTRIBUTING.md#在独立文献库里试用)。`desktop/build/runtime/` 可整体移动。直接执行其中的 `bin/folio` 会在可执行文件旁定位资源。构建脚本从哈希锁定的 pypdfium2 wheel 提取原生库和许可文件。已有相同版本的 wheel 安装时，也可将构建环境中的 `FOLIO_PDFIUM` 指向该安装目录内的动态库。

`npm run desktop:macos:release` 在当前 macOS 架构上生成独立应用和本地签名的 DMG。用 `bash desktop/macos/Tests/verify-bundle.sh` 校验文件、签名和桥接协议。

## 模型接入

桌面设置中的模型用于阅读问答、翻译、图表修复、译文定位、AI 整理和路线图。接口必须支持 `POST /chat/completions`。问答需要支持函数调用。兼容 SSE 增量响应和普通 JSON 响应。Folio 负责工具执行、证据、请求控制和回执。推理由配置的模型完成。

[AI 整理](src/filing.rs)每批处理 1 至 24 篇论文，至多参考 240 个目标目录。接口核对当前模型和请求范围；开启 `enrichMetadata` 时在本机提取论文首页与第二页节选（按模型上下文窗口动态限长）并参考缓存的路线图卡片，返回目录建议及经服务端校验清洗的 `metadata`（`authors`、`venue`、`year`、`translatedTitle`、`doi`、`abstract`）。模型只能返回按编号排列的建议，编号缺失、重复或越界时整批拒绝。阅读器校验目标范围与元信息字段，用户核对并确认后原子写入工作区并支持一键撤销。

可在 `$FOLIO_HOME/reader.env` 配置服务。指向局域网以外的服务时请使用公开的 HTTPS 地址。只有受信任的本机配置可以指定回环地址，本地免鉴权服务可留空密钥。

~~~dotenv
FOLIO_MODEL_BASE=http://127.0.0.1:8080/v1
FOLIO_MODEL=local-model
FOLIO_MODEL_KEY=
~~~

保留原有 `DEEPSEEK_API_KEY` 和 `READER_ASSISTANT_MODEL` 的直连方式。设置 `FOLIO_MODEL_BASE` 后仅使用对应的 `FOLIO_MODEL_KEY`。没有配置模型时依然可以阅读、导入和手动批注。可选 OCR 需要系统可执行文件 `tesseract`。

设置面板的配置优先于环境文件，以 0600 权限保存在 `state/model.json`，内容为明文。服务只向前端返回地址、模型、服务类型和配置状态。切换接口地址需要重新提供密钥。升级前保留原有 `FOLIO_HOME`、浏览器来源和站点数据。旧网页版 Cookie 内的自定义模型需要在桌面设置中重新配置。

## 论文问答

1. `harness.rs` 验证问题、当前页、最近历史和选区。按文献 ID 与 `run_id` 复用任务，参数不一致时返回 409。
2. `model.rs` 组装 Chat Completions 请求，在字节流中按完整行解析 SSE，按索引拼合工具参数。收到 429 或 5xx 时最多重试两次。已开始输出的流中断时保留已有内容并报告错误。
3. 工具仅接收类型化的参数和本轮绑定的文献。未授权时只开放 `read_page`、`search_paper`。开启文中批注后，有选区时仅允许 `annotate_selection` 写入用户提供的坐标，无选区时仅允许 `annotate_quote` 在指定页唯一匹配原文。外部文献管理 API 不进入工具列表。
4. `operation_id` 与文献、选区几何共同生成稳定的批注 ID。重试同一操作返回原有回执。批注按文献加锁，首次写入前保存原文件，增量写入临时 PDF 并重新解析校验，再原子替换。跨页段、中文标签、手写和页边注使用 PDF 原生批注与外观流。
5. POST 创建任务，GET 可在进程存活期间重连。首条消息和终态包含完整文本，增量追加内容，回执按批注 ID 去重。断开连接不会停止回答。显式停止会取消模型请求并阻止后续写入，已经保存的批注保留。
6. 同时运行至多 8 个问答，每轮最多 12 次模型请求、24 次工具执行，超时 5 分钟。完成后最多保留 32 轮，15 分钟后不再提供重连。历史对话仍由阅读器本地保存。

## 研究问答与全文检索

- [context.rs](src/context.rs) 依据模型名称与端点识别各模型最大上下文窗口（支持 `FOLIO_MODEL_CONTEXT` 覆盖），计算工作预算、工具返回上限与检索上限，并在单篇问答与研究工作台循环中执行三层上下文压缩（结构化去重微压缩 → 模型语义滚动摘要压缩 → 溢出自适应裁剪重试），严格保持工具调用与回执成对不被拆散。
- [research.rs](src/research.rs) 以受限工具链 Agent 处理研究工作台问答（开放只读工具 `get_roadmap_cards`、`search_papers`、`read_paper_pages`、`list_papers`）。推荐优先利用 `roadmap::cached_cards` 精读缓存，再按需检索与精读 PDF 原文；若接口不支持工具调用则自动降级为自适应预算的本地检索路径。所有 PDF 引文均在本地通过 PDFium 核验坐标。
- [retrieval.rs](src/retrieval.rs) 提供按模型上下文窗口动态分配预算的本地检索与限定范围读页能力，合并 `catalog.json` 与工作区最新元信息。回答中的文献编号沿用用户的选择顺序。
- [search.rs](src/search.rs) 在 `state/search.sqlite3` 保存页文本和 SQLite FTS5 三元组索引。索引可由 PDF 文字层重建。阅读器的逐页 OCR 结果不会自动加入全文索引。
- [workspace.rs](src/workspace.rs) 管理 `state/workspace.sqlite3` 和 `state/snapshots/`。测试存储和恢复操作请使用[独立数据目录](../CONTRIBUTING.md#在独立文献库里试用)，先核对需要备份的[文件范围](../docs/guide.md#回收备份和迁移)。

## 路线图

`roadmap.rs` 并发读取最多 6 篇文献，将模型身份、文献元数据、文件修改时间和提示词版本纳入阅读卡片缓存键。没有可读 PDF 时只使用元数据。规划阶段生成两层路线图，再按每批 25 篇分配论文。前端继续执行论文覆盖检查、分组和连线校验。停止请求或断开路线图连接会取消任务。

## 验证

~~~sh
cargo fmt --manifest-path backend/Cargo.toml --check
cargo clippy --manifest-path backend/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path backend/Cargo.toml --locked
.venv-reader/bin/python tests/rust_backend.py
.venv-reader/bin/python tests/rust_corpus.py "$HOME/.local/share/folio/library/papers"
~~~

测试环境依赖见 [CONTRIBUTING.md](../CONTRIBUTING.md)。端到端测试使用隔离的临时目录和本机模拟模型。设置 `FOLIO_TEST_RUNTIME` 可指定应用包内的运行目录。批量测试把数字编号 PDF 逐个复制到临时目录，写入覆盖各页的测试选区，使用 pypdf 独立核验，删除后比对原批注并校验备份。该测试关注 PDF 写入和读取，浏览器和原生划词另见[PDF 划词回归测试](../docs/selection-testing.md)。
