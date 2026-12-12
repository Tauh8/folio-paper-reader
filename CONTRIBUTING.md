# 开发与验证

## 代码结构

| 位置 | 负责内容 |
| --- | --- |
| app/desk | 文献库、连续阅读、选区、批注、研究路线图和问答。 |
| app/api/reader、worker | 翻译源配置、模型请求以及面向本机文献服务的代理。 |
| backend/src | Rust 单进程桌面服务。harness 管理会话、权限、工具和重连，model 处理兼容接口，roadmap 构建阅读路线，library、marks、appearance、pdf 和 skill 管理本机文献。 |
| desktop/web、scripts/build-desktop.mjs | 构建静态 React 阅读器，显式列出可分发的资源。 |
| service | 旧版 Python 文献接口和兼容性测试。桌面端不启动此服务。 |
| tests、service/test_*.py | 前端逻辑、服务端、旧版 PDF 兼容、升级回退和真实浏览器回归。 |
| scripts/folio.py | macOS / Linux 单用户版本安装、运行与回退。 |

## 阅读器的模块边界

- `data.ts` 定义文献与阅读记录，合并目录时按文献 ID 去重。`useStoredRecord.ts` 统一处理多窗口同步和存储失败，保留 `whale.library` 和 `whale.roadmaps` 两个存储键。列表与阅读器从 `roadmap.ts` 的同一份索引读取前后篇目。
- `libraryApi.ts` 统一文献接口路径与上传请求。`pdfDocument.ts` 负责 PDF 加载、导入和浏览器文件缓存。当前 PDF.js 5.4 在同一窗口共享页数，所有读取入口都经过 `loadPdf`。升级依赖后，用长短两份文献交错读取末页的用例核对是否仍需兼容处理。
- `pageLayout.ts` 在每份打开的文档中缓存最近 16 页，复用页眉采样、正文和 OCR 结果。缩放复用版面，切换模式分别取正文或原始顺序。原始文字保持不变。`readingOrder.ts` 计算几何顺序，`bodyLayout.ts` 过滤非正文。
- `PdfPage.tsx` 管理查看器生命周期与缩放。`selectionLayer.ts` 只安装符合当下页面、画布、模式和缩放的文字层。`selectionGeometry.ts` 负责行框与高亮坐标，`selection.ts` 处理拖选、复制和摘录。

## 本地开发

~~~sh
npm ci
python3.12 -m venv .venv-reader
.venv-reader/bin/python -m pip install --require-hashes -r service/requirements.txt
.venv-reader/bin/python -m pip install ruff==0.17.6
npm run check
# 修改 TypeScript 后，可用 npm run format 统一格式
.venv-reader/bin/ruff check service scripts/folio.py tests/browser/fixture.py
.venv-reader/bin/ruff format --check service scripts/folio.py tests/browser/fixture.py
.venv-reader/bin/python -m unittest discover -s service -q
cargo fmt --manifest-path backend/Cargo.toml --check
cargo clippy --manifest-path backend/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path backend/Cargo.toml --locked
npm run desktop:build
.venv-reader/bin/python tests/rust_backend.py
npm run desktop:start
~~~

修改 Python 依赖时编辑 `service/requirements.in`，执行以下命令并一并提交锁文件。更新现有依赖时显式加入 `--upgrade-package 包名`，审查版本变化和上游许可。

~~~sh
uv pip compile --python-version 3.12 --universal --generate-hashes --no-emit-index-url --no-header service/requirements.in -o service/requirements.txt
~~~

独立 Web 构建仍使用 `npm run build`。桌面端的接口验收在一次性目录运行，内置模拟模型服务。可设置 `FOLIO_TEST_RUNTIME` 为打包后 `Contents/Resources/runtime` 的绝对路径。批量验证原生批注可执行以下命令，脚本只改动临时副本。

~~~sh
.venv-reader/bin/python tests/rust_corpus.py "$HOME/.local/share/folio/library/papers"
~~~

## 跨页划词批测

在 macOS 上运行 `npm run test:selection:macos`，可用仓库自带的 BERT 论文在独立 WKWebView 中检查每个跨页边界的正反向拖选和四次缩放及宽度变化。测试还会在第 15 页跨栏选取正文，再单独选取图中标签，验证缩放后原生鼠标拖选、复制内容与实际高亮。最后模拟前 14 页延迟排版，验证重新打开文献和连续缩放后选区仍在视野内。再模拟 32 步缩放往返，检查页内定位偏移不超过 1 像素，并核对复制文字和高亮。测试只使用临时目录。推送至主分支和发布 macOS 版时，两种处理器架构都会执行这些检查。

准备一个包含 `papers/数字编号.pdf` 的本地文献库。可选的 `layout-v1/数字编号.json` 用于复用版面检测结果。以下命令在本机启动只读测试页，默认额外包含仓库里的 BERT 样本。

~~~sh
node scripts/pdf-assets.mjs
FOLIO_PYTHON="$PWD/.venv-reader/bin/python" node tests/browser/selection-corpus.mjs "$HOME/.local/share/folio/library"
~~~

在 Ego Browser 打开终端打印的回环地址。测试页对每一对相邻页发送正向和反向指针事件，检查选区端点、复制文字、页码锚点和高亮范围。没有正文端点的页面单独记录并切换到原始文本模式。识别扫描页需要本机 Tesseract 和英文语言包。如需验证桌面版 OCR，先用同一份测试文献库启动本机 Rust 阅读服务，再用 `FOLIO_OCR_PORT` 指定其端口。测试页只转发本机对应的 OCR 请求。未指定端口时沿用旧版 Python 对照路径。

结果保存在页面的 `window.results` 中。`errors` 列出异常文件和页码，`raw` 记录原始模式边界，`ocr` 记录使用识别文字的页码。可在地址末尾加 `?ids=123,456` 单独复测，或用 `?lanes=3` 在同一窗口并发打开长短不同的论文，检查页数是否相互干扰。核对文档总数、相邻页总数和异常清单后，用 Ctrl+C 停止测试服务。

附加 `?reflow=1` 会逐份测试每篇论文的第一个跨页选区。程序先放大到 115%，然后收窄、恢复阅读区，最后回到 100%。每步都等两页文字层重建后再核对复制内容和两页高亮，`reflows` 记录通过的变更次数。

每个跨页边界在正向和反向拖选时各测试两处页缝。检查 `gapChecks` 等于边界数的四倍。macOS 可以把回环地址（含末尾的 `/`）存入 `URL`，用以下命令比较拖选前后的页缝和画布像素。请使用新的输出路径。

~~~sh
swift tests/selection-webkit.swift "${URL}?reflow=1&checkInk=all" work/boundaries.json
~~~

`inkChecks` 应为边界数的两倍。像素检查需要 Swift 测试窗口，单独查看 DOM 高亮矩形无法检测 WebKit 的整页选色。仅对随附的 BERT 论文附加 `?ids=0&reflow=1&lifecycle=1` 可检查按住鼠标滚动、延迟松手交付、离屏缩放、返回选段后调整侧栏，以及中间页延迟与取消。若本地已有编号 0，请换为测试服务为 BERT 分配的编号。

返回选段的检查还会模拟小窗口和文字层先于页面高度更新的情况。`quoteOffsets` 记录目标行与阅读区顶部的距离。预期留白为跳转时可视高度的 12%，最多 72 像素，允许 2 像素的定位误差。

### 复测段落中间漏行、短行、双栏和行内公式

用独立的 PDFium 字形坐标固定真实选区。第一批覆盖索引文献的全部页面和上传文献的首页、第二页及中间页。第二批扫描整个文献库，挑出上一批未覆盖的页面，在三行连续正文中检查图表引用。所有批次均只读原 PDF。脚本使用 Python 3.12 和上面安装的 PDF 依赖，桌面程序无需这些测试依赖。

~~~sh
umask 077
mkdir -p work
LIB="$HOME/.local/share/folio/library"
PY="$PWD/.venv-reader/bin/python"
"$PY" tests/browser/selection-reference.py "$LIB" work/rows.jsonl.gz
"$PY" tests/browser/selection-cases.py work/rows.jsonl.gz work/cases.json
"$PY" tests/browser/selection-reference.py "$LIB" work/cases.json work/reference.json
"$PY" tests/browser/selection-reference.py "$LIB" work/all.jsonl.gz --all-pages
"$PY" tests/browser/selection-cases.py work/all.jsonl.gz work/inside.json work/cases.json
"$PY" tests/browser/selection-reference.py "$LIB" work/inside.json work/inside-reference.json
"$PY" tests/browser/selection-cases.py work/all.jsonl.gz work/more.json work/cases.json work/inside.json
"$PY" tests/browser/selection-reference.py "$LIB" work/more.json work/more-reference.json
node tests/browser/selection-corpus.mjs "$LIB" work/reference.json
~~~

在 Ego Browser 打开服务打印的地址，附加 `?lanes=2`。再分别用 `work/inside-reference.json` 和 `work/more-reference.json` 启动服务。每批优先选择不同论文，最后一批补测同篇论文中尚未覆盖的页面。每次启动时打包当前阅读器，修改源码后需重启。新旧版本应使用相同的清单和测试脚本。清单、调试摘录和中间结果包含文献原文，只能留在本机的 `work/` 中。脚本会检查 PDF 内容哈希。扫描输出路径必须是新文件。

每个案例在实际阅读器里正向和反向拖选，验证每行五个横向位置的高亮覆盖、选区锚点、复制文字及摘录。文字对照做 NFKC 规范化后只比较字母和数字的顺序，不能据此断言所有标点、空格和公式语义正确。另用 `?stress=1&ids=文献编号` 检查快速拖选、中断、多指针和五次缩放。macOS 可把第一批服务的回环地址传给 `swift tests/selection-webkit.swift`，逐行取样验证问题论文第 1 页的实际高亮像素。该测试要求清单首项是第 8 行包含 “designed with GPU” 的 23 行摘要（`reported`）。没有该论文时，使用下文指定输出文件的批量模式。

等 `window.results.done` 为真后保存 `window.results`。把两版结果交给汇总脚本。它核对文件编号、页码、行数和错误总数，按文件内容哈希、物理页和选区坐标去重，输出不包含论文原文。

macOS 还可以用 `swift tests/selection-webkit.swift "$URL" work/after.json` 在独立的 WKWebView 运行整批测试，`URL` 为本机服务打印的地址。输出路径须为新文件。跨页批测和单页清单都支持这种方式。

单页批测使用 `swift tests/selection-webkit.swift "${URL}?hold=1" work/painted.json` 可同时检查 WebKit 实际绘制的像素。用 PDFium 坐标确定每行的取样位置，在选区下边界附近截取局部画面。每行横向取 60 点，至少 24 点需要显示绿色高亮。输出中 `physical` 记录各选区的漏绘行号，不保存截图或复制原文。可用 `&start=0&end=80` 指定清单下标范围，含起点、不含终点。

加上 `&mouse=1` 可在同一页再用 AppKit 发送正向和反向鼠标事件，只发往独立的测试窗口。测试检查 WebKit 是否收到了原生按下、移动和松开事件，再比对摘录、复制内容和锚点。最后对反向拖选结果取样。每个选区的 `mouse` 数组分别列出两次拖选的问题。此处没有操作系统级光标移动，真实鼠标和触控板的输入时序可能不同。

使用含问题摘要的第一批清单时，运行 `swift tests/selection-webkit.swift "$URL" --repeat` 可连续执行 60 次手势。在不同滚动位置交替正反拖动，覆盖按下后立即松开、短拖、逐行拖动、来回折返和连续移动。每次检查摘录、复制、锚点数量和全部 23 行的实际高亮。再保持选区不动，截到第 8 行下方，检查这一行在局部重绘时是否消失。

~~~sh
"$PY" tests/browser/selection-report.py work/report.json \
  work/reference.json work/before.json work/after.json \
  work/inside-reference.json work/inside-before.json work/inside-after.json \
  work/more-reference.json work/more-before.json work/more-after.json
~~~

用相同的清单分别汇总 Ego Browser 和 WebKit 的结果，得到下面的两个汇总文件。可以再针对两个环境都漏掉的同一行，以及问题摘要的第 8 行，检查单词边界。

~~~sh
"$PY" tests/browser/selection-reference.py "$LIB" --words work/words.json \
  work/ego-summary.json work/webkit-summary.json \
  work/reference.json work/inside-reference.json work/more-reference.json
node tests/browser/selection-corpus.mjs "$LIB" work/words.json
~~~

脚本根据 PDFium 的字符位置选取独立英文单词，打印成功提取的数量。保留这份清单，在不同版本中使用同一组坐标。每个词分别测试双击、正反向选整词和正反向跳过首尾字母。每次核对复制文字、摘录、锚点和高亮是否覆盖选区中点。结果中的 `wordIssues` 列出失败的步骤。这里的拖选使用浏览器事件，和上面的 AppKit 整段拖选分开统计。

## 浏览器回归与 GIF

先构建网站，然后运行：

~~~sh
npx playwright install chromium webkit
export FOLIO_PYTHON="$PWD/.venv-reader/bin/python"
npm run test:browser
FOLIO_BROWSER=webkit npm run test:browser
~~~

拉取请求的 Linux 兼容性检查用 `npx playwright install --with-deps chromium webkit` 安装浏览器系统依赖。每次运行创建独立数据目录和回环端口，生成一份原创双栏论文。浏览器实际从左栏拖到右栏，检查请求中的正文与排除的图注，保存、重开、删除 PDF 批注，断言 Mermaid 的节点和连线可见，并验证长回答流式更新期间的滚动位置。仅模型响应由本地 HTTP 回放，无需 API Key。

安装 ffmpeg 后，执行 `npm run test:browser -- --record` 可从同一交互更新 README 的三份 GIF。提交阅读器修改时，请写明浏览器、触发步骤和预期结果；使用可以公开的最小 PDF 样本。
