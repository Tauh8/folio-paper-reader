import AppKit
import Foundation
import UniformTypeIdentifiers
import WebKit

protocol NativeBridgeDelegate: AnyObject {
    func bridgeNewWindow(paperID: String?)
    func bridgeRetryRuntime(_ controller: MainWindowController)
    func bridgeOpenDataDirectory()
    func bridgeOpenConfigFile()
    func bridgeOpenLogsDirectory()
    func bridgePickPdfFiles(_ controller: MainWindowController)
    @MainActor func bridgeUpdate(_ command: String, value: Bool)
    @MainActor func bridgeWebAppDidReady(_ controller: MainWindowController)
}

final class NativeBridge: NSObject, WKScriptMessageHandler {
    static let handlerName = "folio"
    static let maxInlineFileBytes = 32 * 1024 * 1024

    weak var webView: WKWebView?
    weak var delegate: NativeBridgeDelegate?

    private var webAppReady = false
    private var queuedPdfURLs: [URL] = []
    private var pendingCommand: String?

    func resetReadyState() {
        webAppReady = false
    }

    @MainActor func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName,
              let body = message.body as? [String: Any],
              let action = body["action"] as? String
        else {
            return
        }

        let payload = body["payload"] as? [String: Any] ?? [:]

        guard message.frameInfo.isMainFrame,
              let owner = webView?.window?.windowController as? MainWindowController else { return }
        switch action {
        case "window.new":
            let origin = message.frameInfo.securityOrigin
            guard origin.host == "127.0.0.1", origin.protocol == "http",
                  origin.port == webView?.url?.port else { return }
            let id = payload["id"] as? String
            if let id, id.range(of: #"\A[A-Za-z0-9][A-Za-z0-9_-]{0,81}\z"#, options: .regularExpression) == nil { return }
            delegate?.bridgeNewWindow(paperID: id)
        case "window.startDrag":
            owner.startWindowDrag()
        case "window.toggleZoom":
            owner.toggleWindowZoom()
        case "window.toggleFullscreen":
            owner.toggleFullscreen()
        case "window.minimize":
            owner.window?.miniaturize(nil)
        case "window.close":
            owner.window?.performClose(nil)
        case "window.setTheme":
            if let dark = payload["dark"] as? Bool {
                owner.window?.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            }
        case "shell.openExternal":
            if let raw = payload["url"] as? String,
               let url = URL(string: raw),
               let scheme = url.scheme?.lowercased(),
               scheme == "http" || scheme == "https" || scheme == "mailto"
            {
                NSWorkspace.shared.open(url)
            }
        case "shell.openDataDir":
            delegate?.bridgeOpenDataDirectory()
        case "shell.openConfig":
            delegate?.bridgeOpenConfigFile()
        case "shell.openLogs":
            delegate?.bridgeOpenLogsDirectory()
        case "app.pickPdfs":
            delegate?.bridgePickPdfFiles(owner)
        case "runtime.retry":
            delegate?.bridgeRetryRuntime(owner)
        case "runtime.copyCommand":
            if let text = payload["text"] as? String, !text.isEmpty {
                let pb = NSPasteboard.general
                pb.clearContents()
                pb.setString(text, forType: .string)
            }
        case "app.update":
            guard message.frameInfo.securityOrigin.host == "127.0.0.1",
                  let command = payload["command"] as? String else { return }
            delegate?.bridgeUpdate(command, value: payload["value"] as? Bool ?? false)
        case "app.ready":
            delegate?.bridgeWebAppDidReady(owner)
            guard message.frameInfo.securityOrigin.host == "127.0.0.1" else { return }
            webAppReady = true
            if let pendingCommand {
                self.pendingCommand = nil
                sendCommand(pendingCommand)
            }
            flushQueuedPdfURLs()
        default:
            break
        }
    }

    func send(event: String, payload: [String: Any]) {
        let envelope: [String: Any] = [
            "v": 1,
            "event": event,
            "payload": payload,
        ]
        guard JSONSerialization.isValidJSONObject(envelope),
              let data = try? JSONSerialization.data(withJSONObject: envelope, options: []),
              let json = String(data: data, encoding: .utf8)
        else {
            return
        }

        let script = "window.__FOLIO_DESKTOP_RECEIVE__ && window.__FOLIO_DESKTOP_RECEIVE__(\(json));"
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    func sendCommand(_ name: String) {
        guard webAppReady else {
            pendingCommand = name
            return
        }
        send(event: "command", payload: ["name": name])
    }

    func sendWindowState(fullscreen: Bool, focused: Bool) {
        send(
            event: "window-state",
            payload: [
                "platform": "macos",
                "fullscreen": fullscreen,
                "focused": focused,
                "appVersion": AppConfig.appVersion,
            ]
        )

        let js = """
        (function() {
          var root = document.documentElement;
          if (!root) return;
          root.dataset.desktopPlatform = "macos";
          root.dataset.desktopFullscreen = "\(fullscreen ? "true" : "false")";
          root.dataset.desktopFocused = "\(focused ? "true" : "false")";
        })();
        """
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func enqueueOrDeliverPdfURLs(_ urls: [URL], openFirst: Bool = true) {
        let pdfs = urls.filter { $0.isFileURL && $0.pathExtension.lowercased() == "pdf" }
        guard !pdfs.isEmpty else { return }

        if !webAppReady {
            queuedPdfURLs.append(contentsOf: pdfs)
            return
        }
        deliverPdfURLs(pdfs, openFirst: openFirst)
    }

    private func flushQueuedPdfURLs() {
        guard !queuedPdfURLs.isEmpty else { return }
        let pending = queuedPdfURLs
        queuedPdfURLs.removeAll()
        deliverPdfURLs(pending, openFirst: true)
    }

    private func deliverPdfURLs(_ urls: [URL], openFirst: Bool) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            var encodedFiles: [[String: Any]] = []
            var oversizedNames: [String] = []

            for url in urls {
                let accessed = url.startAccessingSecurityScopedResource()
                defer {
                    if accessed { url.stopAccessingSecurityScopedResource() }
                }
                guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
                      let size = attrs[.size] as? Int
                else {
                    continue
                }
                if size > Self.maxInlineFileBytes {
                    oversizedNames.append(url.lastPathComponent)
                    continue
                }
                guard let data = try? Data(contentsOf: url) else { continue }
                encodedFiles.append([
                    "name": url.lastPathComponent,
                    "mimeType": "application/pdf",
                    "base64": data.base64EncodedString(),
                ])
            }

            DispatchQueue.main.async {
                if !encodedFiles.isEmpty {
                    self.send(
                        event: "import-files",
                        payload: [
                            "files": encodedFiles,
                            "openFirst": openFirst,
                        ]
                    )
                }
                if !oversizedNames.isEmpty {
                    let alert = NSAlert()
                    alert.messageText = "部分 PDF 体积较大"
                    alert.informativeText = "以下文件超过 32 MB，请使用 Folio 内的「导入文献」弹窗直接选择以流式上传：\n\(oversizedNames.joined(separator: "、"))"
                    alert.alertStyle = .informational
                    alert.runModal()
                    self.sendCommand("open-import")
                }
            }
        }
    }
}
