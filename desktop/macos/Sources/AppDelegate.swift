import AppKit
import Foundation
import UniformTypeIdentifiers
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NativeBridgeDelegate {
    private var updates: Updates?
    private let config = AppConfig()
    private lazy var supervisor = RuntimeSupervisor(config: config)
    private var mainWindowController: MainWindowController?
    private var pendingOpenURLs: [URL] = []
    private var lastRuntimePayload: [String: Any]?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = MenuBuilder.buildMainMenu(target: self)

        let controller = MainWindowController(bridgeDelegate: self)
        self.mainWindowController = controller

        controller.webHost.onMainFrameError = { [weak self] error in
            self?.handleWebLoadFailure(error)
        }

        supervisor.onStateChange = { [weak self] state in
            self?.handleRuntimeState(state)
        }

        controller.webHost.loadSplash()
        controller.showAndActivate()

        if !pendingOpenURLs.isEmpty {
            controller.webHost.bridge.enqueueOrDeliverPdfURLs(pendingOpenURLs, openFirst: true)
            pendingOpenURLs.removeAll()
        }

        let updates = Updates()
        self.updates = updates
        updates.emit = { [weak controller] state in
            controller?.webHost.bridge.send(event: "updates", payload: state)
        }
        updates.start()
        supervisor.start()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if let controller = mainWindowController {
            controller.showAndActivate()
            controller.webHost.bridge.enqueueOrDeliverPdfURLs(urls, openFirst: true)
        } else {
            pendingOpenURLs.append(contentsOf: urls)
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            mainWindowController?.showAndActivate()
        }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }

    func applicationWillTerminate(_ notification: Notification) {
        supervisor.stopIfOwned()
    }

    // MARK: - Runtime state handling

    private func handleRuntimeState(_ state: RuntimeState) {
        guard let controller = mainWindowController else { return }

        switch state {
        case let .checking(headline, detail):
            let payload: [String: Any] = [
                "state": "checking",
                "headline": headline,
                "detail": detail,
                "checks": [],
                "logs": [],
                "setupCommand": "",
            ]
            lastRuntimePayload = payload
            controller.webHost.bridge.send(event: "runtime-status", payload: payload)

        case let .starting(headline, detail, logs):
            let payload: [String: Any] = [
                "state": "starting",
                "headline": headline,
                "detail": detail,
                "checks": [],
                "logs": logs,
                "setupCommand": "",
            ]
            lastRuntimePayload = payload
            controller.webHost.bridge.send(event: "runtime-status", payload: payload)

        case let .ready(url, _):
            lastRuntimePayload = nil
            controller.webHost.loadApp(url: url)

        case let .error(headline, detail, checks, logs, setupCommand):
            let payload: [String: Any] = [
                "state": "error",
                "headline": headline,
                "detail": detail,
                "checks": checks.map { $0.toDictionary() },
                "logs": logs,
                "setupCommand": setupCommand,
            ]
            lastRuntimePayload = payload
            controller.webHost.bridge.send(event: "runtime-status", payload: payload)
        }
    }

    private func handleWebLoadFailure(_ error: Error) {
        guard let controller = mainWindowController else { return }
        controller.webHost.loadSplash()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self else { return }
            self.mainWindowController?.webHost.bridge.send(
                event: "runtime-status",
                payload: [
                    "state": "error",
                    "headline": "页面连接中断",
                    "detail": error.localizedDescription,
                    "checks": [],
                    "logs": [],
                    "setupCommand": "",
                ]
            )
        }
    }

    // MARK: - NativeBridgeDelegate

    func bridgeStartWindowDrag() {
        mainWindowController?.startWindowDrag()
    }

    func bridgeToggleWindowZoom() {
        mainWindowController?.toggleWindowZoom()
    }

    func bridgeToggleFullscreen() {
        mainWindowController?.toggleFullscreen()
    }

    func bridgeRetryRuntime() {
        mainWindowController?.webHost.loadSplash()
        supervisor.start()
    }

    func bridgeOpenDataDirectory() {
        config.ensureDataDirectories()
        NSWorkspace.shared.open(config.homeDirectory)
    }

    func bridgeOpenConfigFile() {
        config.ensureDataDirectories()
        if !FileManager.default.fileExists(atPath: config.envFileURL.path) {
            let fallback = """
            READER_SERVICE_TOKEN=\(UUID().uuidString)
            READER_SERVICE_URL=http://127.0.0.1:17322
            FOLIO_PORT=17321
            DEEPSEEK_API_KEY=
            READER_ASSISTANT_MODEL=deepseek-flash
            READER_DESKTOP=1
            """
            _ = FileManager.default.createFile(atPath: config.envFileURL.path,
                                               contents: Data(fallback.utf8),
                                               attributes: [.posixPermissions: 0o600])
        }
        if !NSWorkspace.shared.open(config.envFileURL) {
            NSWorkspace.shared.activateFileViewerSelecting([config.envFileURL])
        }
    }

    func bridgeOpenLogsDirectory() {
        config.ensureDataDirectories()
        if FileManager.default.fileExists(atPath: config.runtimeLogURL.path) {
            NSWorkspace.shared.activateFileViewerSelecting([config.runtimeLogURL])
        } else {
            NSWorkspace.shared.open(config.logsDirectory)
        }
    }

    func bridgePickPdfFiles() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.pdf]
        panel.prompt = "导入到 Folio"

        let finish: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard response == .OK, !panel.urls.isEmpty else { return }
            self?.mainWindowController?.webHost.bridge.enqueueOrDeliverPdfURLs(panel.urls, openFirst: true)
        }

        if let window = mainWindowController?.window {
            panel.beginSheetModal(for: window, completionHandler: finish)
        } else {
            finish(panel.runModal())
        }
    }

    @MainActor func bridgeUpdate(_ command: String, value: Bool) {
        updates?.act(command, value: value)
    }

    @MainActor @objc func menuCheckUpdates(_ sender: Any?) {
        mainWindowController?.showAndActivate()
        updates?.act("check")
    }

    @MainActor func bridgeWebAppDidReady() {
        updates?.refresh()
        guard let window = mainWindowController?.window else { return }
        mainWindowController?.webHost.bridge.sendWindowState(
            fullscreen: window.styleMask.contains(.fullScreen),
            focused: window.isKeyWindow
        )
        if let lastRuntimePayload {
            mainWindowController?.webHost.bridge.send(event: "runtime-status", payload: lastRuntimePayload)
        }
    }

    // MARK: - Menu Actions

    @objc func menuOpenSettings(_ sender: Any?) {
        mainWindowController?.showAndActivate()
        mainWindowController?.webHost.bridge.sendCommand("open-settings")
    }

    @objc func menuOpenDataDirectory(_ sender: Any?) {
        bridgeOpenDataDirectory()
    }

    @objc func menuOpenConfigFile(_ sender: Any?) {
        bridgeOpenConfigFile()
    }

    @objc func menuOpenLogs(_ sender: Any?) {
        bridgeOpenLogsDirectory()
    }

    @objc func menuRestartRuntime(_ sender: Any?) {
        mainWindowController?.webHost.loadSplash()
        supervisor.restart()
    }

    @objc func menuImportPdf(_ sender: Any?) {
        mainWindowController?.showAndActivate()
        bridgePickPdfFiles()
    }

    @objc func menuPrint(_ sender: Any?) {
        mainWindowController?.webHost.printCurrentPage(in: mainWindowController?.window)
    }

    // AppKit consumes Command-Z as a menu equivalent before WebKit sees
    // keydown. Keep the native responder chain for text and modal editors.
    @objc func menuMarkHistory(_ sender: NSMenuItem) {
        let redo = sender.tag == 1
        let fallback = {
            _ = NSApp.sendAction(Selector(redo ? "redo:" : "undo:"), to: nil, from: sender)
        }
        guard let controller = mainWindowController, controller.window?.isKeyWindow == true else {
            fallback()
            return
        }
        let action = redo ? "redo" : "undo"
        controller.webHost.webView.evaluateJavaScript("""
            (() => {
              if (document.activeElement?.closest("input,textarea,select,[contenteditable=true]") ||
                  document.querySelector("dialog[open]")) return false;
              const button = document.querySelector('.paper-mark-tools [data-history="\(action)"]');
              if (!button) return false;
              if (!button.disabled) button.click();
              return true;
            })()
        """) { handled, _ in
            if handled as? Bool != true { fallback() }
        }
    }

    @objc func menuFocusSearch(_ sender: Any?) {
        mainWindowController?.showAndActivate()
        mainWindowController?.webHost.bridge.sendCommand("focus-search")
    }

    @objc func menuGoHome(_ sender: Any?) {
        mainWindowController?.showAndActivate()
        mainWindowController?.webHost.bridge.sendCommand("go-home")
    }

    @objc func menuReload(_ sender: Any?) {
        mainWindowController?.webHost.reload()
    }

    @objc func menuResetZoom(_ sender: Any?) {
        mainWindowController?.webHost.adjustPageZoom(delta: nil)
    }

    @objc func menuZoomIn(_ sender: Any?) {
        mainWindowController?.webHost.adjustPageZoom(delta: 0.1)
    }

    @objc func menuZoomOut(_ sender: Any?) {
        mainWindowController?.webHost.adjustPageZoom(delta: -0.1)
    }
}
