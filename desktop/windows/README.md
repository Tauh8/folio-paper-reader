# Folio Windows 客户端工程

**当前阶段为开发骨架。** 仓库包含 Win32 窗口、单实例控制、DPI 设置、PDF 命令行参数解析和资源构建脚本。WebView2 阅读界面、Rust 服务托管和文件打开流程仍待接入。当前[发布页](https://github.com/Tauh8/folio-paper-reader/releases)提供 macOS 安装包。

## 在 Windows 上构建窗口

需要 Visual Studio 2022 或 Build Tools 的 C++ 桌面开发组件、CMake 3.24+ 和 PowerShell。项目使用 C++20。从仓库根目录执行以下命令。

~~~powershell
.\desktop\windows\scripts\build.ps1
~~~

[脚本](scripts/build.ps1)默认构建 x64，将结果放入 `desktop\build\Folio-win-x64\`。再次构建会清空对应输出目录。可用 `-Arch ARM64` 指定另一架构，`-Portable` 额外压缩生成的文件。压缩包仅供工程调试。

- [CMake 配置](CMakeLists.txt)允许缺少 WebView2 SDK 时编译窗口骨架。可通过 `-WebView2SdkDir` 指定已解压的 [Microsoft.Web.WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2) 包目录。
- `-BuildWeb` 额外执行 Web 类型检查与生产构建。先准备 Node.js 22.13+ 和 npm，在仓库根目录运行 `npm ci`。完整的阅读器运行时仍需另行集成。

## 可以参与的工作

1. 在 [main.cpp](src/main.cpp) 初始化 WebView2，连接本机服务，按[共享协议](../shared/bridge-protocol.json)实现消息桥接。
2. 在 [RuntimeSupervisor.h](src/RuntimeSupervisor.h) 对应的进程管理层接入 [Rust 服务](../../backend/README.md)，验证启动、端口占用、已有服务复用和退出清理。
3. 补齐系统打开 PDF、向已有实例转发文献和标题栏适配。完成安装、签名与双架构回归验证后再提供用户安装包。

提交 PR 时请说明测试使用的 Windows 版本、架构、SDK 和实际验证的功能。详见[贡献指南](../../CONTRIBUTING.md)。
