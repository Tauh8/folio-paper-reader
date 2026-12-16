#pragma once

// Canonical protocol constants shared with desktop/shared/bridge-protocol.json
// and desktop/macos/Sources/NativeBridge.swift.

namespace folio::bridge {

inline constexpr int kProtocolVersion = 1;
inline constexpr wchar_t kPlatformName[] = L"windows";
inline constexpr wchar_t kVirtualSplashHost[] = L"app.folio.local";
inline constexpr wchar_t kReceiveGlobalFn[] = L"__FOLIO_DESKTOP_RECEIVE__";

// Web -> Native actions
namespace action {
inline constexpr char kWindowNew[] = "window.new";
inline constexpr char kWindowStartDrag[] = "window.startDrag";
inline constexpr char kWindowToggleZoom[] = "window.toggleZoom";
inline constexpr char kWindowToggleFullscreen[] = "window.toggleFullscreen";
inline constexpr char kShellOpenExternal[] = "shell.openExternal";
inline constexpr char kShellOpenDataDir[] = "shell.openDataDir";
inline constexpr char kShellOpenConfig[] = "shell.openConfig";
inline constexpr char kShellOpenLogs[] = "shell.openLogs";
inline constexpr char kAppPickPdfs[] = "app.pickPdfs";
inline constexpr char kRuntimeRetry[] = "runtime.retry";
inline constexpr char kRuntimeCopyCommand[] = "runtime.copyCommand";
inline constexpr char kAppUpdate[] = "app.update";  // reserved for macOS
inline constexpr char kAppReady[] = "app.ready";
}  // namespace action

// Native -> Web events
namespace event {
inline constexpr char kCommand[] = "command";
inline constexpr char kImportFiles[] = "import-files";
inline constexpr char kUpdates[] = "updates";  // reserved for macOS
inline constexpr char kWindowState[] = "window-state";
inline constexpr char kRuntimeStatus[] = "runtime-status";
}  // namespace event

}  // namespace folio::bridge
