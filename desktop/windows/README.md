# Folio Desktop — Windows Native Shell (WebView2)

Windows 原生桌面壳采用与 macOS (`Swift + WKWebView`) 完全对等的轻量原生混合架构：**Win32 C++20 + 系统内置 Microsoft Edge WebView2**（共享 Windows 10/11 系统级 Chromium 内核，打包体积约 2–4 MB，无 Electron 冗余）。

## 与 macOS 架构对等矩阵

| 职责 | macOS (`desktop/macos`) | Windows (`desktop/windows`) |
| --- | --- | --- |
| 原生窗口与无边框标题栏 | `AppKit` (`NSWindow` + `.fullSizeContentView`) | `Win32` (`CreateWindowExW` + `WM_NCCALCSIZE` / DWM) |
| 系统 WebView 内核 | `WebKit` (`WKWebView`，共享 Safari 内核) | `Edge WebView2` (`ICoreWebView2`，共享 Edge 内核) |
| 离线启动页协议 | `app://` (`WKURLSchemeHandler`) | `SetVirtualHostNameToFolderMapping("app.folio.local", ...)` |
| 双向消息桥接 | `WKScriptMessageHandler` (`folio`) | `ICoreWebView2::add_WebMessageReceived` / `PostWebMessageAsJson` |
| 统一协议规范 | `desktop/shared/bridge-protocol.json` | `desktop/shared/bridge-protocol.json` + `src/BridgeProtocol.h` |
| 前端平台标识 | `data-desktop-platform="macos"` | `data-desktop-platform="windows"` |
| 本机服务托管与退出清理 | `RuntimeSupervisor.swift` (`setpgid` + `SIGTERM`) | `RuntimeSupervisor.h` (Win32 `Job Object` + `KILL_ON_JOB_CLOSE`) |
| PDF 文件关联 | `Info.plist` (`CFBundleDocumentTypes` / `com.adobe.pdf`) | 安装器注册 `.pdf` `ProgID` + 命令行参数转发 |
| 打包构建脚本 | `Scripts/build.sh` (4 步零 Xcode) | `scripts/build.ps1` (4 步 CMake/MSVC) |

## 目录结构

```text
desktop/windows/
├── CMakeLists.txt          # CMake 3.24+ 构建配置（x64 / ARM64，自动接入 WebView2 SDK）
├── Resources/
│   ├── app.manifest        # PerMonitorV2 高 DPI 与 Windows 10/11 兼容清单
│   └── Folio.rc            # 版本信息、图标与资源脚本
├── src/
│   ├── BridgeProtocol.h    # 与 desktop/shared/bridge-protocol.json 对齐的协议常量
│   ├── RuntimeSupervisor.h # Windows 本机服务监管接口（Job Object 进程树回收）
│   └── main.cpp            # WinMain 单实例入口、DPI 感知与 WebView2 宿主骨架
└── scripts/
    ├── make_icon.ps1       # 多分辨率 Folio.ico 合成脚本
    └── build.ps1           # 一键四步构建与便携包/安装器打包入口
```

## 在 Windows 上构建（预留流程）

前置工具：
- Visual Studio 2022（含「使用 C++ 的桌面开发」工作负载）或 Build Tools
- CMake 3.24+、Node.js 22.13+、Python 3.12
- [Microsoft.Web.WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2) NuGet 包（`build.ps1` 会自动从 `packages/` 或环境变量 `WEBVIEW2_SDK_DIR` 定位）

运行四步构建：

```powershell
# 仅编译原生壳（开发调试）
.\desktop\windows\scripts\build.ps1

# 连同前端一并构建并生成便携压缩包
.\desktop\windows\scripts\build.ps1 -BuildWeb -Portable
```

## 后续在 Windows 上补齐的 4 项实现点

1. **WebView2 初始化**：在 `src/main.cpp` 中接入 `CreateCoreWebView2EnvironmentWithOptions`（持久化 `UserDataFolder` 指向 `%LOCALAPPDATA%\Folio\WebView2`），挂载 `desktop/shared/splash` 虚拟主机并注入 `data-desktop-platform="windows"` 初始化脚本。
2. **自定义标题栏与窗口按钮**：在 `WndProc` 中处理 `WM_NCCALCSIZE` / `WM_NCHITTEST`，并通过 CSS 变量 `--desktop-titlebar-right-inset` 给 Windows 右上角最小化/最大化/关闭按钮预留空间（`app/globals.css` 已预留对应样式）。
3. **本机服务监管**：实现 `RuntimeSupervisor.h`，使用 `CreateJobObjectW` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 启动 `scripts/folio.py start`（注：Windows 下需把 `scripts/folio.py` 的 `fcntl` 文件锁替换为 `msvcrt` 或 `filelock`）。
4. **分发打包**：使用 Inno Setup（`FolioSetup.exe`）或 MSIX 注册 `.pdf` 打开方式并完成 Authenticode 签名。
