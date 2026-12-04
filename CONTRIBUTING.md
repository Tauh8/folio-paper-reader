# 开发与验证

## 代码结构

| 位置 | 负责内容 |
| --- | --- |
| app/desk | 文献库、连续阅读、选区和批注交互。bodyLayout 和 selection 处理阅读顺序，useSelectionTranslation 管理整段翻译请求，AssistantChat 和 Diagram 显示回答与图表。 |
| app/api/reader、worker | 翻译源配置、模型请求以及面向本机文献服务的代理。 |
| service | FastAPI 服务。mark_models 校验几何与版本，pdf_text 定位引文，pdf_annotations 生成原生批注外观，library 负责并发控制、原件备份与原子替换。assistant 和 chat_stream 管理论文范围内的工具与流式会话。 |
| tests、service/test_*.py | 前端逻辑、服务端、旧版 PDF 兼容、升级回退和真实浏览器回归。 |
| scripts/folio.py | macOS / Linux 单用户版本安装、运行与回退。 |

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
npm run build
python3.12 scripts/folio.py init
python3.12 scripts/folio.py start --checkout
~~~

修改 Python 依赖时编辑 `service/requirements.in`，执行以下命令并一并提交锁文件。更新现有依赖时显式加入 `--upgrade-package 包名`，审查版本变化和上游许可。

~~~sh
uv pip compile --python-version 3.12 --universal --generate-hashes --no-emit-index-url --no-header service/requirements.in -o service/requirements.txt
~~~

## 浏览器回归与 GIF

先构建网站，然后运行：

~~~sh
npx playwright install chromium webkit
export FOLIO_PYTHON="$PWD/.venv-reader/bin/python"
npm run test:browser
FOLIO_BROWSER=webkit npm run test:browser
~~~

Linux CI 用 `npx playwright install --with-deps chromium webkit` 安装浏览器系统依赖。每次运行创建独立数据目录和回环端口，生成一份原创双栏论文。浏览器实际从左栏拖到右栏，检查请求中的正文与排除的图注，保存、重开、删除 PDF 批注，断言 Mermaid 的节点和连线可见，并验证长回答流式更新期间的滚动位置。仅模型响应由本地 HTTP 回放，无需 API Key。

安装 ffmpeg 后，执行 `npm run test:browser -- --record` 可从同一交互更新 README 的三份 GIF。提交阅读器修改时，请写明浏览器、触发步骤和预期结果；使用可以公开的最小 PDF 样本。
