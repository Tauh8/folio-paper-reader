# Folio Desktop 原生客户端架构

参考「原生薄壳 + 系统内置 WebView」的轻量桌面架构，Folio 将桌面端清晰拆分为 **三层解耦模块**，避免 Electron 带来的数百 MB 体积和重复内核开销，同时保证与网页版 100% 一致的双栏阅读、跨栏翻译、PDF 原生批注与 AI 问答体验。

## 整体架构

```text
desktop/
├── shared/
│   ├── bridge-protocol.json        # 跨平台统一双向通信协议 (v1)
│   └── splash/index.html           # 零依赖离线启动页与诊断面板 (app:// 协议秒开)
├── macos/                          # macOS 原生实现 (Swift + AppKit + WKWebView)
│   ├── Sources/
│   │   ├── main.swift              # NSApplication 启动入口
│   │   ├── AppConfig.swift         # FOLIO_HOME、reader.env、PATH 与运行时发现
│   │   ├── RuntimeSupervisor.swift # 本机服务探测/拉起/健康检查/进程组安全回收
│   │   ├── MainWindowController.swift # 一体化无边框标题栏、红绿灯垂直居中、窗口状态记忆
│   │   ├── WebViewHost.swift       # WKWebView、app:// 协议、文件选择/下载/打印/外链代理
│   │   ├── NativeBridge.swift      # WKScriptMessageHandler 桥接与 PDF 队列投递
│   │   ├── MenuBuilder.swift       # 原生 macOS 菜单栏与全套标准快捷键
│   │   └── AppDelegate.swift       # 生命周期、Finder/Dock 打开 PDF 关联
│   ├── Resources/Info.plist        # Bundle 元数据、com.adobe.pdf 打开方式、ATS 本地白名单
│   └── Scripts/
│       ├── make_icon.swift         # CoreGraphics 实时渲染 10 档 Retina PNG -> AppIcon.icns
│       ├── make_dmg_background.swift # CoreGraphics 渲染 1x+2x Retina DMG 安装页背景图 (.tiff)
│       ├── write_dmg_dsstore.py    # 零依赖生成规范 .DS_Store（窗口尺寸、背景图与图标坐标）
│       ├── bundle_runtime.sh       # 打包精简便携 Python 3.12 + Node 22 + dist/ 独立运行时
│       ├── create_dmg.sh           # 组装自定义卷标图标 + 拖拽安装布局的 ULMO (LZMA) DMG
│       └── build.sh                # 零 Xcode 工程一键构建脚本（支持轻量壳与自包含独立包）
└── windows/                        # Windows 预留原生架构 (Win32 C++20 + Edge WebView2)
    ├── CMakeLists.txt
    ├── Resources/ (app.manifest, Folio.rc)
    ├── src/ (main.cpp, BridgeProtocol.h, RuntimeSupervisor.h)
    └── scripts/ (make_icon.ps1, build.ps1)
```

对应的前端桥接层位于 [`lib/desktop-bridge.ts`](../lib/desktop-bridge.ts)，普通浏览器环境下自动零开销退化，不影响 Web 与 CI 回归测试。

## 为什么采用这套架构？

1. **极小体积**：macOS 仅调用系统内置 `Cocoa`、`WebKit`、`UniformTypeIdentifiers`，`swiftc -O` 编译为单个原生二进制，整包（含 10 档 Retina 图标）仅约 **1–2 MB**。
2. **完整还原**：WKWebView 直连本机 `http://127.0.0.1:<FOLIO_PORT>`，完整保留 PDF.js Worker、ONNX 版面分析、KaTeX 公式、Mermaid 图表、SSE 流式翻译/问答、IndexedDB/LocalStorage 同源存储与 FastAPI 原生 PDF 批注引擎。
3. **原生桌面体验**：
   - 无边框一体化标题栏，交通灯按钮精准居中对齐 Folio 49px 顶栏，全屏时自动复位。
   - 完整实现 `WKUIDelegate`（原生 `NSOpenPanel` 导入 PDF、`NSAlert`、外链跳转默认浏览器）与 `WKDownloadDelegate`（原生 `NSSavePanel` 保存含批注 PDF）。
   - 支持 Finder「打开方式 -> Folio」、拖入窗口/Dock 图标导入 PDF、`Cmd+O` 导入、`Cmd+,` 打开翻译源设置、`Cmd+K` 搜索、`Cmd+P` 原生打印。
   - 智能服务托管：若本机 Folio 已运行则毫秒级直接附着；未运行时自动启动并在退出应用时按进程组干净回收，无僵尸进程残留。
4. **跨平台扩展性**：macOS 与 Windows 共用同一份 `bridge-protocol.json` 与 `lib/desktop-bridge.ts`，后续在 Windows 上只需补全 `desktop/windows/src/main.cpp` 的 WebView2 绑定即可共享全部前端交互与标题栏适配。

## 快速构建 macOS 应用

不依赖 Xcode 工程文件，仅需系统自带 Swift 工具链（Command Line Tools）：

```sh
# 1. 快速构建 desktop/build/Folio.app（约 2–4 秒）
npm run desktop:macos

# 2. 同时重新构建前端并安装到 /Applications/Folio.app
bash desktop/macos/Scripts/build.sh --build-web --install

# 3. 构建完全自包含、开箱即用（零脚本）且 ULMO 高压缩率的独立安装包 Folio.dmg
bash desktop/macos/Scripts/build.sh --build-web --release --bundle-runtime --dmg
```

> **体积优化说明**：独立包采用纯 Node.js 启动器（`scripts/standalone-server.mjs`）直接运行 `dist/server/index.js`，移除了约 152 MB 的 `wrangler`/`miniflare`/`workerd` 依赖；同时裁剪了便携 Python 3.12 的开发头文件、Tcl/Tk、pip 与字节码缓存，并采用 macOS 原生 `ULMO`（LZMA）DMG 压缩，将 ~410 MB 完整运行时压缩至约 **140 MB**。

## 未签名 DMG 安装提示（macOS Gatekeeper）

默认打包采用本地 ad-hoc 签名（`codesign --sign "-"`），未经过 Apple Developer ID 签名与公证。用户从 GitHub Releases 下载 `.dmg` 并拖入 `/Applications` 后，首次打开若遇到 macOS 提示「已损坏，无法打开」或「无法验证开发者」，只需在终端运行以下命令解除隔离属性即可正常打开：

```sh
xattr -cr /Applications/Folio.app
```

> 如提示权限不足，可改用 `sudo xattr -cr /Applications/Folio.app`。

## Windows 打包入口

参见 [`desktop/windows/README.md`](windows/README.md)，在 Windows 上执行：

```powershell
.\desktop\windows\scripts\build.ps1 -BuildWeb -Portable
```
