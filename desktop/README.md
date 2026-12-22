# Folio 桌面客户端

[下载安装](../SUPPORT.md) · [本地开发与隔离测试](../CONTRIBUTING.md#在独立文献库里试用) · [Rust 服务](../backend/README.md) · [Windows 客户端工程](windows/README.md)

macOS 客户端使用 Swift、AppKit 和系统 WKWebView，Windows 客户端使用纯 Rust、Win32 和 Edge WebView2。两端共用内置 Rust 服务、PDFium 与静态阅读器前端，运行已安装的应用无需 Node.js、Python 或 Rust 工具链，并均支持签名应用内自动更新。只开发阅读器界面时，可以直接启动本机 Web 服务。

## 从源码构建 macOS 版

在目标架构的 Mac 上准备 Swift 和 Command Line Tools、Rust 1.91+、Node.js 22.13+、npm、Python 3 和 pip。从仓库根目录执行以下命令。首次构建会下载依赖，并由[构建脚本](macos/Scripts/sparkle.sh)校验 Sparkle SDK。

~~~sh
npm ci
npm run desktop:macos
bash desktop/macos/Tests/verify-bundle.sh desktop/build/Folio.app
~~~

| 命令 | 用途 |
| --- | --- |
| `npm run desktop:client` | 用 Vite 生成 `desktop/build/client/`，仅重建前端。 |
| `npm run desktop:build` | 重建前端，在 `desktop/build/runtime/` 组装服务和资源。之后可用 `npm run desktop:start` 启动。 |
| `npm run desktop:macos` | 构建当前架构的 `desktop/build/Folio.app`，保留已安装的应用。 |
| `npm run desktop:macos:install` | 构建并替换 `/Applications/Folio.app`。请先退出应用、备份数据。 |
| `npm run desktop:macos:release` | 在本机生成独立应用和 `desktop/build/Folio.dmg`。正式分发还需执行[发布与签发步骤](../docs/deployment.md#macos-签名更新)。 |

本机构建也会使用默认文献库。验证文献写入或迁移时请使用测试数据。检查当前架构的划词交互可运行 `npm run desktop:client` 和 `npm run test:selection:macos`，参见[原生回归说明](../docs/selection-testing.md#用公开样本快速复测)。

## 从启动到打开论文

1. [AppConfig.swift](macos/Sources/AppConfig.swift) 解析数据目录和端口。默认目录为 `~/.local/share/folio/`，默认地址为 `http://127.0.0.1:17321`。
2. [RuntimeSupervisor.swift](macos/Sources/RuntimeSupervisor.swift) 查询 `/api/health`。已有可用服务时复用，否则寻找运行时并启动服务。应用退出时回收自己启动的进程。调试时要注意同一端口上已有的服务，避免读到旧版页面。
3. [WebViewHost.swift](macos/Sources/WebViewHost.swift) 承载界面。[NativeBridge.swift](macos/Sources/NativeBridge.swift) 和 [TypeScript 桥接层](../lib/desktop-bridge.ts) 处理原生交互。修改消息时请对照[共享协议](shared/bridge-protocol.json)，同步实现并检查没有原生桥接的浏览器路径。
4. macOS 通过 [Updates.swift](macos/Sources/Updates.swift)（Sparkle）、Windows 通过 [updater.rs](windows/src/updater.rs)（Ed25519 + SHA-256 签名更新器）向界面提供检查、下载和安装状态。

## 验证安装包

本地校验脚本会检查应用结构、配置信息、签名和桥接协议。还应实际打开应用，检查文件导入、阅读位置、菜单、更新提示和退出。启动异常时可查看数据目录内的 `logs/desktop-runtime.log`。反馈时仅提供必要的脱敏片段。公开发布在 [GitHub Actions](../.github/workflows/release.yml) 上同时构建 macOS（Apple Silicon / Intel）与 Windows（x64 安装版 / 便携版）并发布至同一个 Release 页面。
