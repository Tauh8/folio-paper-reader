// Folio Windows Native Shell (Win32 + Edge WebView2)
// Mirrors desktop/macos/Sources/main.swift + AppDelegate.swift + MainWindowController.swift.

#include <windows.h>
#include <shellapi.h>

#include <string>
#include <vector>

#include "BridgeProtocol.h"
#include "RuntimeSupervisor.h"

#ifdef FOLIO_HAS_WEBVIEW2
#include <WebView2.h>
#endif

namespace {

constexpr wchar_t kWindowClassName[] = L"FolioDesktopMainWindow";
constexpr wchar_t kSingleInstanceMutex[] = L"Local\\FolioDesktopSingleInstance";
constexpr wchar_t kDefaultLocalUrl[] = L"http://127.0.0.1:17321/";

LRESULT CALLBACK MainWndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
  switch (msg) {
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
    default:
      return DefWindowProcW(hwnd, msg, wParam, lParam);
  }
}

std::vector<std::wstring> ParsePdfArguments() {
  int argc = 0;
  LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  std::vector<std::wstring> pdfs;
  if (!argv) return pdfs;
  for (int i = 1; i < argc; ++i) {
    std::wstring arg(argv[i]);
    if (arg.size() > 4) {
      std::wstring tail = arg.substr(arg.size() - 4);
      if (_wcsicmp(tail.c_str(), L".pdf") == 0) {
        pdfs.push_back(arg);
      }
    }
  }
  LocalFree(argv);
  return pdfs;
}

}  // namespace

int WINAPI wWinMain(HINSTANCE hInstance, HINSTANCE, PWSTR, int nCmdShow) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

  HANDLE instanceMutex = CreateMutexW(nullptr, TRUE, kSingleInstanceMutex);
  if (instanceMutex && GetLastError() == ERROR_ALREADY_EXISTS) {
    if (HWND existing = FindWindowW(kWindowClassName, nullptr)) {
      ShowWindow(existing, SW_RESTORE);
      SetForegroundWindow(existing);
    }
    CloseHandle(instanceMutex);
    return 0;
  }

  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  const auto startupPdfs = ParsePdfArguments();
  (void)startupPdfs;

  WNDCLASSEXW wc{};
  wc.cbSize = sizeof(WNDCLASSEXW);
  wc.style = CS_HREDRAW | CS_VREDRAW;
  wc.lpfnWndProc = MainWndProc;
  wc.hInstance = hInstance;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
  wc.lpszClassName = kWindowClassName;
  RegisterClassExW(&wc);

  HWND hwnd = CreateWindowExW(
      0,
      kWindowClassName,
      L"Folio",
      WS_OVERLAPPEDWINDOW,
      CW_USEDEFAULT,
      CW_USEDEFAULT,
      1360,
      860,
      nullptr,
      nullptr,
      hInstance,
      nullptr);

  if (!hwnd) {
    CoUninitialize();
    if (instanceMutex) CloseHandle(instanceMutex);
    return 1;
  }

  ShowWindow(hwnd, nCmdShow);
  UpdateWindow(hwnd);

#ifndef FOLIO_HAS_WEBVIEW2
  // Scaffold fallback when compiled without WebView2 SDK headers.
  // Production builds link Microsoft.Web.WebView2 and mount kDefaultLocalUrl inside ICoreWebView2.
  (void)kDefaultLocalUrl;
  MessageBoxW(
      hwnd,
      L"Folio Windows shell scaffold built without WebView2 SDK.\n"
      L"Pass -DWEBVIEW2_SDK_DIR=<path> (see desktop/windows/README.md) to enable embedded WebView2.",
      L"Folio",
      MB_OK | MB_ICONINFORMATION);
#endif

  MSG msg{};
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  CoUninitialize();
  if (instanceMutex) CloseHandle(instanceMutex);
  return static_cast<int>(msg.wParam);
}
