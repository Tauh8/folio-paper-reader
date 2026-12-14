# PDF 划词回归测试

[返回贡献指南](../CONTRIBUTING.md) · [提交划词问题](https://github.com/Tauh8/folio-paper-reader/issues/new?template=bug_report.yml)

只想验证一次跨页拖选时，从下面的 BERT 样本开始。要定位某篇论文的漏行问题，再用同一份坐标清单复测修改前后的版本。命令都从仓库根目录运行。

## 用公开样本快速复测

先按[开发环境说明](../CONTRIBUTING.md#本地开发)安装依赖。以下命令使用仓库随附的 BERT PDF，无需模型密钥和个人文献库。

~~~sh
npm run desktop:client
npm run test:selection:macos
~~~

在 macOS 上，脚本会在独立的 WKWebView 中检查每个跨页边界的正反向拖选和四次缩放及宽度变化。测试还会在第 15 页跨栏选取正文，再单独选取图中标签，验证缩放后原生鼠标拖选、复制内容与实际高亮。最后模拟前 14 页延迟排版，验证重新打开文献和连续缩放后选区仍在视野内。再模拟 32 步缩放往返，检查页内定位偏移不超过 1 像素，并核对复制文字和高亮。测试只使用临时目录。推送至主分支和发布 macOS 版时，两种处理器架构都会执行这些检查。

## 用 Ego Browser 检查相邻页

如果只需要 BERT，下面的命令会创建一个空的测试目录。要批测自己的样本，可将 `LIB` 换为包含 `papers/数字编号.pdf` 的测试库路径。可选的 `layout-v1/数字编号.json` 用于复用版面检测结果。以下命令在本机启动只读测试页，默认额外包含仓库里的 BERT 样本。

~~~sh
umask 077
mkdir -p work/selection-sample/papers
LIB="$PWD/work/selection-sample"
node scripts/pdf-assets.mjs
FOLIO_PYTHON="$PWD/.venv-reader/bin/python" node tests/browser/selection-corpus.mjs "$LIB"
~~~

在 Ego Browser 打开终端打印的回环地址。测试页对每一对相邻页发送正向和反向指针事件，检查选区端点、复制文字、页码锚点和高亮范围。没有正文端点的页面单独记录并切换到原始文本模式。识别扫描页需要本机 Tesseract 和英文语言包。如需验证桌面版 OCR，先用同一份测试文献库启动本机 Rust 阅读服务，再用 `FOLIO_OCR_PORT` 指定其端口。测试页只转发本机对应的 OCR 请求。未指定端口时沿用旧版 Python 对照路径，需先按[完整检查](../CONTRIBUTING.md#完整检查)安装 Python 依赖。

结果保存在页面的 `window.results` 中。`errors` 列出异常文件和页码，`raw` 记录原始模式边界，`ocr` 记录使用识别文字的页码。可在地址末尾加 `?ids=123,456` 单独复测，或用 `?lanes=3` 在同一窗口并发打开长短不同的论文，检查页数是否相互干扰。核对文档总数、相邻页总数和异常清单后，用 Ctrl+C 停止测试服务。

附加 `?reflow=1` 会逐份测试每篇论文的第一个跨页选区。程序先放大到 115%，然后收窄、恢复阅读区，最后回到 100%。每步都等两页文字层重建后再核对复制内容和两页高亮，`reflows` 记录通过的变更次数。

每个跨页边界在正向和反向拖选时各测试两处页缝。检查 `gapChecks` 等于边界数的四倍。macOS 可以把回环地址（含末尾的 `/`）存入 `URL`，用以下命令比较拖选前后的页缝和画布像素。保持服务运行，在第二个终端进入仓库根目录，粘贴实际地址并回车。请使用新的输出路径。

~~~sh
mkdir -p work
read -r URL
swift tests/selection-webkit.swift "${URL}?reflow=1&checkInk=all" work/boundaries.json
~~~

`inkChecks` 应为边界数的两倍。像素检查需要 Swift 测试窗口，单独查看 DOM 高亮矩形无法检测 WebKit 的整页选色。仅对随附的 BERT 论文附加 `?ids=0&reflow=1&lifecycle=1` 可检查按住鼠标滚动、延迟松手交付、离屏缩放、返回选段后调整侧栏，以及中间页延迟与取消。若本地已有编号 0，请换为测试服务为 BERT 分配的编号。

返回选段的检查还会模拟小窗口和文字层先于页面高度更新的情况。`quoteOffsets` 记录目标行与阅读区顶部的距离。预期留白为跳转时可视高度的 12%，最多 72 像素，允许 2 像素的定位误差。

## 复测段落中间漏行、短行、双栏和行内公式

用独立的 PDFium 字形坐标固定真实选区。第一批覆盖索引文献的全部页面和上传文献的首页、第二页及中间页。第二批扫描整个文献库，挑出上一批未覆盖的页面，在三行连续正文中检查图表引用。所有批次均只读原 PDF。脚本使用 Python 3.12 和[贡献指南](../CONTRIBUTING.md#完整检查)中的 Python 依赖，桌面程序无需这些测试依赖。

~~~sh
umask 077
mkdir -p work
LIB="$HOME/.local/share/folio/library"  # 按实际样本库位置修改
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

## 汇总与复验

等 `window.results.done` 为真后保存 `window.results`。按下方命令中的文件名，分别保存修改前后、三批清单的六份结果。把两版结果交给汇总脚本。它核对文件编号、页码、行数和错误总数，按文件内容哈希、物理页和选区坐标去重，输出不包含论文原文。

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
