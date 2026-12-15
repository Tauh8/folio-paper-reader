import AppKit
import Foundation
import UniformTypeIdentifiers
import WebKit

final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "app"
    private let webRoot: URL?

    init(webRoot: URL?) {
        self.webRoot = webRoot
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url,
              let root = webRoot
        else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }

        var relative = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if relative.isEmpty {
            relative = "index.html"
        }

        let target = root.appendingPathComponent(relative).standardizedFileURL
        guard target.path.hasPrefix(root.standardizedFileURL.path),
              let data = try? Data(contentsOf: target)
        else {
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }

        let mime = Self.mimeType(for: target.pathExtension.lowercased())
        let response = URLResponse(
            url: url,
            mimeType: mime,
            expectedContentLength: data.count,
            textEncodingName: mime.hasPrefix("text/") || mime.contains("javascript") || mime.contains("svg") ? "utf-8" : nil
        )
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html"
        case "css": return "text/css"
        case "js", "mjs": return "application/javascript"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "webp": return "image/webp"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}

final class FolioWebView: WKWebView {
    var onPdfFilesDropped: (([URL]) -> Void)?

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        registerForDraggedTypes([.fileURL])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        if !pdfURLs(from: sender).isEmpty {
            return .copy
        }
        return super.draggingEntered(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let pdfs = pdfURLs(from: sender)
        if !pdfs.isEmpty {
            // Let HTML5 dropzone inside ImportDialog handle drops when a modal dialog is open.
            let dialogCheck = "!!document.querySelector('dialog[open] .dropzone')"
            var modalOpen = false
            let sem = DispatchSemaphore(value: 0)
            evaluateJavaScript(dialogCheck) { result, _ in
                modalOpen = (result as? Bool) == true
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + 0.08)
            if !modalOpen {
                onPdfFilesDropped?(pdfs)
                return true
            }
        }
        return super.performDragOperation(sender)
    }

    private func pdfURLs(from info: NSDraggingInfo) -> [URL] {
        guard let items = info.draggingPasteboard.readObjects(
            forClasses: [NSURL.self],
            options: [.urlReadingFileURLsOnly: true]
        ) as? [URL] else {
            return []
        }
        return items.filter { $0.pathExtension.lowercased() == "pdf" }
    }
}

final class WebViewHost: NSObject, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    let webView: FolioWebView
    let bridge: NativeBridge

    private var activeOriginHost: String = "127.0.0.1"
    private var activeOriginPort: Int = 17321
    private var downloadDestinations: [ObjectIdentifier: URL] = [:]
    private var isShowingSplash = true

    var onMainFrameError: ((Error) -> Void)?

    init(bridgeDelegate: NativeBridgeDelegate) {
        self.bridge = NativeBridge()

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.preferences.isElementFullscreenEnabled = true
        configuration.applicationNameForUserAgent = "FolioDesktop/\(AppConfig.appVersion)"

        let webRoot = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true)
        configuration.setURLSchemeHandler(AppSchemeHandler(webRoot: webRoot), forURLScheme: AppSchemeHandler.scheme)

        let controller = WKUserContentController()
        controller.add(bridge, name: NativeBridge.handlerName)

        // Inject platform metadata before first paint so header padding matches traffic lights with zero jitter.
        let bootstrapScript = WKUserScript(
            source: """
            (function() {
              try {
                document.documentElement.dataset.desktopPlatform = "macos";
                document.documentElement.dataset.desktopFullscreen = "false";
                document.documentElement.dataset.desktopFocused = "true";
                window.__FOLIO_DESKTOP_META__ = {
                  platform: "macos",
                  version: "\(AppConfig.appVersion)",
                  protocolVersion: 1
                };
              } catch (_) {}
            })();
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        controller.addUserScript(bootstrapScript)

        // Ensure seamless traffic-light spacing, titlebar drag/zoom, and menu shortcuts even when
        // attached to an earlier Folio server release that predates lib/desktop-bridge.ts.
        let chromeCompatScript = WKUserScript(
            source: """
            (function() {
              try {
                if (location.protocol === "app:") return;
                if (!document.getElementById("folio-desktop-chrome-compat")) {
                  var style = document.createElement("style");
                  style.id = "folio-desktop-chrome-compat";
                  style.textContent = [
                    'html[data-desktop-platform="macos"] .native .app-header { padding-left: 84px !important; -webkit-user-select: none; user-select: none; transition: padding-left 0.16s ease; }',
                    'html[data-desktop-platform="macos"][data-desktop-fullscreen="true"] .native .app-header { padding-left: 26px !important; }',
                    'html[data-desktop-platform] .native .document-tabs { -webkit-user-select: none; user-select: none; }',
                    'html[data-desktop-platform][data-desktop-focused="false"] .native .app-header { opacity: 0.88; }'
                  ].join("\\n");
                  (document.head || document.documentElement).appendChild(style);
                }
                function post(action, payload) {
                  var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.folio;
                  if (h) h.postMessage({ v: 1, action: action, payload: payload || {} });
                }
                function isInteractive(el) {
                  return !!(el && el.closest && el.closest('button, a, input, select, textarea, [role="button"], .popover-content'));
                }
                document.addEventListener("mousedown", function(e) {
                  if (window.__FOLIO_BRIDGE_ACTIVE__) return;
                  if (e.button !== 0 || e.detail !== 1) return;
                  var t = e.target;
                  if (t && t.closest && t.closest(".app-header") && !isInteractive(t)) {
                    post("window.startDrag");
                  }
                }, true);
                document.addEventListener("dblclick", function(e) {
                  if (window.__FOLIO_BRIDGE_ACTIVE__) return;
                  var t = e.target;
                  if (t && t.closest && t.closest(".app-header") && !isInteractive(t)) {
                    post("window.toggleZoom");
                  }
                }, true);
                if (!window.__FOLIO_DESKTOP_RECEIVE__) {
                  window.__FOLIO_DESKTOP_RECEIVE__ = function(env) {
                    if (!env || env.event !== "command") return;
                    var name = env.payload && env.payload.name;
                    if (name === "open-settings") {
                      var btn = document.querySelector(".head-settings-btn");
                      if (btn) btn.click();
                    } else if (name === "go-home") {
                      var home = document.querySelector(".home-tab, .wordmark");
                      if (home) home.click();
                    } else if (name === "focus-search") {
                      if (location.hash) location.hash = "";
                      setTimeout(function() {
                        var input = document.querySelector('input[type="search"], .search input');
                        if (input) input.focus();
                      }, 60);
                    } else if (name === "reload") {
                      location.reload();
                    }
                  };
                }
              } catch (_) {}
            })();
            """,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true
        )
        controller.addUserScript(chromeCompatScript)
        configuration.userContentController = controller

        self.webView = FolioWebView(frame: .zero, configuration: configuration)
        super.init()

        bridge.webView = webView
        bridge.delegate = bridgeDelegate

        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.allowsMagnification = false
        webView.allowsBackForwardNavigationGestures = false
        webView.setValue(false, forKey: "drawsBackground")

        if #available(macOS 13.3, *) {
            webView.isInspectable = true
        }

        webView.onPdfFilesDropped = { [weak self] urls in
            self?.bridge.enqueueOrDeliverPdfURLs(urls, openFirst: true)
        }
    }

    func loadSplash() {
        isShowingSplash = true
        bridge.resetReadyState()
        if let url = URL(string: "\(AppSchemeHandler.scheme)://folio/index.html") {
            webView.load(URLRequest(url: url))
        }
    }

    func loadApp(url: URL) {
        isShowingSplash = false
        activeOriginHost = url.host ?? "127.0.0.1"
        activeOriginPort = url.port ?? 17321
        bridge.resetReadyState()
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20))
    }

    func reload() {
        webView.reload()
    }

    func adjustPageZoom(delta: Double? = nil) {
        if let delta {
            let next = max(0.7, min(1.8, webView.pageZoom + delta))
            webView.pageZoom = next
        } else {
            webView.pageZoom = 1.0
        }
    }

    func printCurrentPage(in window: NSWindow?) {
        let info = NSPrintInfo.shared
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        let op = webView.printOperation(with: info)
        op.showsPrintPanel = true
        op.showsProgressPanel = true
        if let window {
            op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        } else {
            op.run()
        }
    }

    // MARK: - WKUIDelegate

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = [.pdf]
        panel.prompt = "导入"

        if let window = webView.window {
            panel.beginSheetModal(for: window) { response in
                completionHandler(response == .OK ? panel.urls : nil)
            }
        } else {
            let response = panel.runModal()
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            let scheme = url.scheme?.lowercased()
            if scheme == "http" || scheme == "https" {
                NSWorkspace.shared.open(url)
            }
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = AppConfig.appName
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        if let window = webView.window {
            alert.beginSheetModal(for: window) { _ in completionHandler() }
        } else {
            alert.runModal()
            completionHandler()
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = AppConfig.appName
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        if let window = webView.window {
            alert.beginSheetModal(for: window) { response in
                completionHandler(response == .alertFirstButtonReturn)
            }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        if let window = webView.window {
            alert.beginSheetModal(for: window) { response in
                completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
            }
        } else {
            completionHandler(alert.runModal() == .alertFirstButtonReturn ? field.stringValue : nil)
        }
    }

    // MARK: - WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }

        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }

        if let query = url.query, query.contains("download=true") {
            decisionHandler(.download)
            return
        }

        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == AppSchemeHandler.scheme || scheme == "about" || scheme == "blob" || scheme == "data" {
            decisionHandler(.allow)
            return
        }

        if scheme == "http" || scheme == "https" {
            let isSameLocalOrigin =
                (url.host == activeOriginHost || url.host == "localhost") &&
                (url.port ?? (scheme == "https" ? 443 : 80)) == activeOriginPort
            if isSameLocalOrigin || !(navigationAction.targetFrame?.isMainFrame ?? true) {
                decisionHandler(.allow)
                return
            }
            // Open external paper links (arXiv, publisher DOI, GitHub) in default browser.
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }

        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if let http = navigationResponse.response as? HTTPURLResponse,
           let disp = http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased(),
           disp.contains("attachment")
        {
            decisionHandler(.download)
            return
        }
        if !navigationResponse.canShowMIMEType {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsError = error as NSError
        if nsError.code == NSURLErrorCancelled { return }
        if !isShowingSplash {
            onMainFrameError?(error)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let window = webView.window else { return }
        let isFullscreen = window.styleMask.contains(.fullScreen)
        bridge.sendWindowState(fullscreen: isFullscreen, focused: window.isKeyWindow)
    }

    // MARK: - WKDownloadDelegate

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename.isEmpty ? "paper.pdf" : suggestedFilename
        panel.allowedContentTypes = [.pdf]
        panel.canCreateDirectories = true
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first

        let finish: (NSApplication.ModalResponse) -> Void = { [weak self] result in
            guard result == .OK, let dest = panel.url else {
                completionHandler(nil)
                return
            }
            try? FileManager.default.removeItem(at: dest)
            self?.downloadDestinations[ObjectIdentifier(download)] = dest
            completionHandler(dest)
        }

        if let window = webView.window {
            panel.beginSheetModal(for: window, completionHandler: finish)
        } else {
            finish(panel.runModal())
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        let key = ObjectIdentifier(download)
        if let dest = downloadDestinations.removeValue(forKey: key) {
            NSWorkspace.shared.activateFileViewerSelecting([dest])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadDestinations.removeValue(forKey: ObjectIdentifier(download))
    }
}
