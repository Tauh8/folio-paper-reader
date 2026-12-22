# Folio Windows 客户端工程（纯 Rust · Win32 + Edge WebView2）

Folio Windows 原生客户端使用 **纯 Rust（`windows` + `webview2-com`）** 构建，与 macOS 的 Swift + WKWebView 原生壳保持架构对称：

- **零外部运行时**：应用内自带 `Folio.exe` 原生壳、Rust 后端 `runtime\bin\folio.exe`、原生 `pdfium.dll` 与静态阅读器前端，用户安装后无需 Node.js、Python 或 Rust 环境。
- **融合自定义标题栏**：基于 `WS_OVERLAPPEDWINDOW` + `WM_NCCALCSIZE` + DWM 扩展帧，保留 Windows 11 原生圆角、阴影、边缘缩放与分屏贴靠（Aero Snap / Snap Layouts），49px 顶栏直接融合右上角最小化 / 最大化·还原 / 关闭三键，并实时同步深浅色主题。
- **可靠进程树托管**：内置 Win32 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），应用退出或异常结束时自动回收 `folio.exe` 与 OCR 子进程，不留僵尸进程。
- **标准数据目录**：默认使用 `%LOCALAPPDATA%\Folio`（可通过 `FOLIO_HOME` 覆盖），WebView2 数据独立保存在 `%LOCALAPPDATA%\Folio\WebView2`。
- **签名应用内自动更新**：与 macOS 共用同一把 Ed25519 发布签名公钥（`updater.rs`），通过 WinHTTP（自动遵循系统代理）拉取 `folio-updates` 分支的 `folio-win-x64.json` 签名清单，严格校验 GitHub Release 域名与安装包 SHA-256 摘要，支持定时检查、后台下载、立即重启静默升级以及退出时安装。
- **完整桌面集成**：支持单实例 PDF 打开 / `folio://read/<id>` 深链转发、原生多窗口并排阅读（`Ctrl+N` / `Ctrl+Shift+T` 左右并排）、原生打开/保存对话框与全部 [bridge-protocol.json](../shared/bridge-protocol.json) 协议能力。

## 从源码构建（Windows 10 / 11）

需要 **Rust 1.91+（MSVC 工具链）**、**Node.js 22.13+**、**Python 3.12**（安装 `tests/requirements.txt` 用于提取锁定哈希的 `pdfium.dll` 和生成 `Folio.ico`）；生成安装包需要 **Inno Setup 6**。无需单独下载 CMake 或 WebView2 NuGet SDK。

从仓库根目录在 PowerShell 执行：

~~~powershell
npm ci
python -m pip install --require-hashes -r tests/requirements.txt

# 构建独立运行目录（desktop\build\Folio-win-x64\）
pwsh -File desktop/windows/scripts/build.ps1 -BuildWeb -BundleRuntime -Arch x64

# 校验构建产物与跨平台协议一致性
pwsh -File desktop/windows/Tests/verify-bundle.ps1 desktop/build/Folio-win-x64

# 额外生成 Inno Setup 安装包与绿色便携 ZIP（含 .sha256）
pwsh -File desktop/windows/scripts/build.ps1 -BuildWeb -BundleRuntime -Portable -Installer -Arch x64
~~~

## 在 macOS / Linux 上做交叉静态校验

无需 Windows 机器即可在本地对全部 Win32 + WebView2 Rust 代码执行类型检查与 Clippy 校验：

~~~sh
rustup target add x86_64-pc-windows-msvc
cargo test --manifest-path desktop/windows/Cargo.toml
cargo clippy --manifest-path desktop/windows/Cargo.toml --target x86_64-pc-windows-msvc -- -D warnings
~~~

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl+N` | 新建窗口 |
| `Ctrl+Shift+T` | 与上一个可见窗口左右并排 |
| `Ctrl+O` | 导入 PDF |
| `Ctrl+K` / `Ctrl+F` / `Ctrl+Shift+F` | 搜索文献 / 文内查找 / 全库检索 |
| `Ctrl+,` | 打开系统设置 |
| `Ctrl+1` | 返回文献库首页 |
| `Ctrl+0` / `Ctrl+=` / `Ctrl+-` | 重置 / 放大 / 缩小界面 |
| `F11` | 进入或退出全屏 |
| `Ctrl+Shift+D` / `Ctrl+Shift+L` | 打开数据目录 / 定位运行日志 |
