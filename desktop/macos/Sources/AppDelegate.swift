import AppKit
import Foundation
import UniformTypeIdentifiers
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NativeBridgeDelegate, NSMenuItemValidation {
    private var updates: Updates?
    private let config = AppConfig()
    private lazy var supervisor = RuntimeSupervisor(config: config)
    private var controllers: [MainWindowController] = []
    private var runtimeURL: URL?
    private var activeController: MainWindowController? {
        (NSApp.keyWindow?.windowController as? MainWindowController)
            ?? (NSApp.mainWindow?.windowController as? MainWindowController)
            ?? controllers.last
    }

    @discardableResult
    private func createWindow(paperID: String? = nil) -> MainWindowController {
        let controller = MainWindowController(bridgeDelegate: self, alongside: activeController?.window, paperID: paperID)
        controllers.append(controller)
        controller.onClose = { [weak self, weak controller] in
            self?.controllers.removeAll { $0 === controller }
        }
        controller.webHost.onMainFrameError = { [weak self, weak controller] error in
            guard let controller else { return }
            self?.handleWebLoadFailure(error, in: controller)
        }
        if let runtimeURL {
            controller.loadReader(at: runtimeURL)
        } else {
            controller.waitForRuntime()
        }
        controller.showAndActivate()
        return controller
    }

    private func activateReader() -> MainWindowController {
        guard let controller = activeController else { return createWindow() }
        controller.showAndActivate()
        return controller
    }

    private var pendingOpenURLs: [URL] = []
    private var pendingPaperID: String?
    private var lastRuntimePayload: [String: Any]?

    private func paperID(from url: URL) -> String? {
        guard url.scheme?.lowercased() == "folio" else { return nil }
        let host = url.host?.lowercased() ?? ""
        var rawID: String?
        if host == "read" || host == "paper" {
            let parts = url.pathComponents.filter { $0 != "/" }
            if parts.count == 1 {
                rawID = parts[0]
            }
        } else if host == "open" || host.isEmpty {
            if let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
               let id = comps.queryItems?.first(where: { $0.name == "id" })?.value
            {
                rawID = id
            } else {
                let parts = url.pathComponents.filter { $0 != "/" }
                if parts.count == 2 && (parts[0].lowercased() == "read" || parts[0].lowercased() == "paper") {
                    rawID = parts[1]
                }
            }
        }
        guard let candidate = rawID?.removingPercentEncoding,
              candidate.range(of: #"\A[A-Za-z0-9][A-Za-z0-9_-]{0,81}\z"#, options: .regularExpression) != nil
        else {
            return nil
        }
        return candidate
    }

    private func openPaperFromDeepLink(_ paperID: String) {
        if let controller = activeController {
            controller.openPaper(id: paperID)
            controller.showAndActivate()
        } else {
            _ = createWindow(paperID: paperID)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = MenuBuilder.buildMainMenu(target: self)

        supervisor.onStateChange = { [weak self] state in
            self?.handleRuntimeState(state)
        }

        let initialPaperID = pendingPaperID
        pendingPaperID = nil
        let controller = createWindow(paperID: initialPaperID)

        if !pendingOpenURLs.isEmpty {
            controller.webHost.bridge.enqueueOrDeliverPdfURLs(pendingOpenURLs, openFirst: true)
            pendingOpenURLs.removeAll()
        }

        let updates = Updates()
        self.updates = updates
        updates.emit = { [weak self] state in
            self?.controllers.forEach { $0.webHost.bridge.send(event: "updates", payload: state) }
        }
        updates.start()
        supervisor.start()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        var deepLinkPaperID: String?
        var pdfURLs: [URL] = []
        for url in urls {
            if let id = paperID(from: url) {
                deepLinkPaperID = id
            } else if url.isFileURL {
                pdfURLs.append(url)
            }
        }
        if let id = deepLinkPaperID {
            if updates != nil {
                openPaperFromDeepLink(id)
            } else {
                pendingPaperID = id
            }
        }
        if !pdfURLs.isEmpty {
            if updates != nil {
                activateReader().webHost.bridge.enqueueOrDeliverPdfURLs(pdfURLs, openFirst: true)
            } else {
                pendingOpenURLs.append(contentsOf: pdfURLs)
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            _ = activateReader()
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
            controllers.filter(\.awaitingRuntime).forEach { $0.webHost.bridge.send(event: "runtime-status", payload: payload) }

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
            controllers.filter(\.awaitingRuntime).forEach { $0.webHost.bridge.send(event: "runtime-status", payload: payload) }

        case let .ready(url, _):
            lastRuntimePayload = nil
            runtimeURL = url
            controllers.forEach { $0.loadReader(at: url) }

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
            controllers.filter(\.awaitingRuntime).forEach { $0.webHost.bridge.send(event: "runtime-status", payload: payload) }
        }
    }

    private func handleWebLoadFailure(_ error: Error, in controller: MainWindowController) {
        controller.waitForRuntime()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak controller] in
            guard let controller, controller.awaitingRuntime else { return }
            controller.webHost.bridge.send(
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

    func bridgeNewWindow(paperID: String?) {
        createWindow(paperID: paperID)
    }

    func bridgeRetryRuntime(_ controller: MainWindowController) {
        controller.waitForRuntime()
        runtimeURL = nil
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

    func bridgePickPdfFiles(_ controller: MainWindowController) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.pdf]
        panel.prompt = "导入到 Folio"

        let finish: (NSApplication.ModalResponse) -> Void = { [weak controller] response in
            guard response == .OK, !panel.urls.isEmpty else { return }
            controller?.webHost.bridge.enqueueOrDeliverPdfURLs(panel.urls, openFirst: true)
        }

        if let window = controller.window {
            panel.beginSheetModal(for: window, completionHandler: finish)
        } else {
            finish(panel.runModal())
        }
    }

    @MainActor func bridgeUpdate(_ command: String, value: Bool) {
        updates?.act(command, value: value)
    }

    @MainActor @objc func menuCheckUpdates(_ sender: Any?) {
        _ = activateReader()
        updates?.act("check")
    }

    @MainActor func bridgeWebAppDidReady(_ controller: MainWindowController) {
        updates?.refresh()
        guard let window = controller.window else { return }
        controller.webHost.bridge.sendWindowState(
            fullscreen: window.styleMask.contains(.fullScreen),
            focused: window.isKeyWindow
        )
        if controller.awaitingRuntime, let lastRuntimePayload {
            controller.webHost.bridge.send(event: "runtime-status", payload: lastRuntimePayload)
        }
    }

    // MARK: - Menu Actions

    @objc func menuNewWindow(_ sender: Any?) {
        createWindow()
    }

    // Keep the previous paper on the left, and the newly opened one on the right.
    private var tilePair: (NSWindow, NSWindow, NSRect)? {
        guard let front = activeController?.window, front.isVisible,
              !front.styleMask.contains(.fullScreen), let frame = front.screen?.visibleFrame,
              let other = NSApp.orderedWindows.first(where: {
                  $0 !== front && $0.windowController is MainWindowController &&
                  $0.isVisible && !$0.styleMask.contains(.fullScreen) && $0.isOnActiveSpace
              }),
              frame.width >= front.minSize.width + other.minSize.width + 4 else { return nil }
        return (front, other, frame)
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        menuItem.action != #selector(menuTileWindows(_:)) || tilePair != nil
    }

    @objc func menuTileWindows(_ sender: Any?) {
        guard let (front, other, frame) = tilePair else { return }
        let width = floor((frame.width - 4) / 2)
        other.setFrame(NSRect(x: frame.minX, y: frame.minY, width: width, height: frame.height), display: true)
        front.setFrame(NSRect(x: frame.minX + width + 4, y: frame.minY, width: frame.width - width - 4, height: frame.height), display: true)
        other.orderFront(nil)
        front.makeKeyAndOrderFront(nil)
    }

    @objc func menuOpenSettings(_ sender: Any?) {
        activateReader().webHost.bridge.sendCommand("open-settings")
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
        runtimeURL = nil
        controllers.forEach { $0.waitForRuntime() }
        supervisor.restart()
    }

    @objc func menuImportPdf(_ sender: Any?) {
        bridgePickPdfFiles(activateReader())
    }

    @objc func menuPrint(_ sender: Any?) {
        activeController?.webHost.printCurrentPage(in: activeController?.window)
    }

    // AppKit consumes Command-Z as a menu equivalent before WebKit sees
    // keydown. Keep the native responder chain for text and modal editors.
    @objc func menuMarkHistory(_ sender: NSMenuItem) {
        let redo = sender.tag == 1
        let fallback = {
            _ = NSApp.sendAction(Selector(redo ? "redo:" : "undo:"), to: nil, from: sender)
        }
        guard let controller = activeController, controller.window?.isKeyWindow == true else {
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
        activateReader().webHost.bridge.sendCommand("focus-search")
    }

    @objc func menuGoHome(_ sender: Any?) {
        activateReader().webHost.bridge.sendCommand("go-home")
    }

    @objc func menuReload(_ sender: Any?) {
        activeController?.webHost.reload()
    }

    @objc func menuResetZoom(_ sender: Any?) {
        activeController?.webHost.adjustPageZoom(delta: nil)
    }

    @objc func menuZoomIn(_ sender: Any?) {
        activeController?.webHost.adjustPageZoom(delta: 0.1)
    }

    @objc func menuZoomOut(_ sender: Any?) {
        activeController?.webHost.adjustPageZoom(delta: -0.1)
    }
}
