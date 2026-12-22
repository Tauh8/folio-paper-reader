import AppKit
import Foundation
import WebKit

final class MainWindowController: NSWindowController, NSWindowDelegate {
    let webHost: WebViewHost
    var onClose: (() -> Void)?
    private let secondary: Bool
    private var route: String?
    private var titleObserver: NSKeyValueObservation?
    private(set) var awaitingRuntime = true

    private static let defaultFrame = NSRect(x: 0, y: 0, width: 1360, height: 860)
    private static let autosaveKey = "FolioMainWindowFrame"

    init(bridgeDelegate: NativeBridgeDelegate, alongside parent: NSWindow?, paperID: String?) {
        secondary = parent != nil
        route = paperID.map { "read/" + $0 }
        self.webHost = WebViewHost(bridgeDelegate: bridgeDelegate)

        let style: NSWindow.StyleMask = [
            .titled,
            .closable,
            .miniaturizable,
            .resizable,
            .fullSizeContentView,
        ]

        let window = NSWindow(
            contentRect: Self.defaultFrame,
            styleMask: style,
            backing: .buffered,
            defer: false
        )
        window.title = AppConfig.appName
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        window.isReleasedWhenClosed = false
        window.backgroundColor = NSColor(calibratedRed: 0.984, green: 0.988, blue: 0.992, alpha: 1.0)
        window.minSize = NSSize(width: 560, height: 460)
        window.collectionBehavior = [.fullScreenPrimary]
        window.tabbingMode = .disallowed

        let container = NSView(frame: Self.defaultFrame)
        container.autoresizingMask = [.width, .height]

        let webView = webHost.webView
        webView.frame = container.bounds
        webView.autoresizingMask = [.width, .height]
        container.addSubview(webView)
        window.contentView = container

        super.init(window: window)
        window.delegate = self

        if let parent, let screen = parent.screen {
            let bounds = screen.visibleFrame
            let width = min(parent.frame.width, bounds.width - 32)
            let height = min(parent.frame.height, bounds.height - 32)
            let x = parent.frame.minX + 26
            let y = parent.frame.maxY - 26
            let origin = NSPoint(x: x + width > bounds.maxX ? bounds.minX : x,
                                 y: y - height < bounds.minY ? bounds.maxY - height : y - height)
            window.setFrame(NSRect(origin: origin, size: NSSize(width: width, height: height)), display: false)
        } else {
            if !window.setFrameUsingName(Self.autosaveKey) {
                window.center()
            }
            window.setFrameAutosaveName(Self.autosaveKey)
        }
        titleObserver = webView.observe(\.title, options: [.new]) { [weak window] view, _ in
            if let title = view.title, !title.isEmpty { window?.title = title }
        }
        positionTrafficLights()
    }

    func waitForRuntime() {
        if let url = webHost.webView.url, url.scheme == "http" { route = url.fragment }
        awaitingRuntime = true
        webHost.loadSplash()
    }

    func loadReader(at base: URL) {
        guard awaitingRuntime, var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return }
        if secondary { parts.queryItems = [URLQueryItem(name: "window", value: "secondary")] }
        parts.fragment = route
        guard let url = parts.url else { return }
        awaitingRuntime = false
        webHost.loadApp(url: url)
    }

    func openPaper(id paperID: String) {
        let targetRoute = "read/" + paperID
        route = targetRoute
        if awaitingRuntime {
            return
        }
        guard let url = webHost.webView.url, url.scheme == "http",
              url.host == "127.0.0.1" || url.host == "localhost"
        else {
            return
        }
        guard let encoded = try? JSONSerialization.data(withJSONObject: [paperID], options: []),
              let arrayLiteral = String(data: encoded, encoding: .utf8)
        else {
            return
        }
        let js = """
        (() => {
          const id = (\(arrayLiteral))[0];
          if (!id) return;
          const nextHash = "#read/" + encodeURIComponent(id);
          if (window.location.hash !== nextHash) {
            window.location.hash = nextHash;
          }
        })();
        """
        webHost.webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func windowWillClose(_ notification: Notification) {
        webHost.webView.stopLoading()
        onClose?()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func showAndActivate() {
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        positionTrafficLights()
    }

    func startWindowDrag() {
        guard let window, let event = NSApp.currentEvent else { return }
        window.performDrag(with: event)
    }

    func toggleWindowZoom() {
        window?.performZoom(nil)
    }

    func toggleFullscreen() {
        window?.toggleFullScreen(nil)
    }

    func positionTrafficLights() {
        guard let window, !window.styleMask.contains(.fullScreen) else { return }
        let buttons: [(NSWindow.ButtonType, CGFloat)] = [
            (.closeButton, 18),
            (.miniaturizeButton, 38),
            (.zoomButton, 58),
        ]
        guard let closeButton = window.standardWindowButton(.closeButton),
              let titlebarContainer = closeButton.superview
        else {
            return
        }

        // Align macOS traffic light buttons cleanly inside Folio's 49px .app-header bar.
        let containerHeight = titlebarContainer.bounds.height
        let buttonHeight = closeButton.frame.height
        let topOffset = (AppConfig.titlebarHeight - buttonHeight) / 2.0
        let y = max(4.0, containerHeight - topOffset - buttonHeight)

        for (kind, x) in buttons {
            if let button = window.standardWindowButton(kind) {
                button.setFrameOrigin(NSPoint(x: x, y: y))
            }
        }
    }

    // MARK: - NSWindowDelegate

    func windowDidResize(_ notification: Notification) {
        positionTrafficLights()
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        positionTrafficLights()
    }

    func windowWillEnterFullScreen(_ notification: Notification) {
        webHost.bridge.sendWindowState(fullscreen: true, focused: window?.isKeyWindow ?? true)
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        webHost.bridge.sendWindowState(fullscreen: true, focused: window?.isKeyWindow ?? true)
    }

    func windowWillExitFullScreen(_ notification: Notification) {
        webHost.bridge.sendWindowState(fullscreen: false, focused: window?.isKeyWindow ?? true)
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        positionTrafficLights()
        webHost.bridge.sendWindowState(fullscreen: false, focused: window?.isKeyWindow ?? true)
    }

    func windowDidBecomeKey(_ notification: Notification) {
        positionTrafficLights()
        let fs = window?.styleMask.contains(.fullScreen) ?? false
        webHost.bridge.sendWindowState(fullscreen: fs, focused: true)
    }

    func windowDidResignKey(_ notification: Notification) {
        let fs = window?.styleMask.contains(.fullScreen) ?? false
        webHost.bridge.sendWindowState(fullscreen: fs, focused: false)
    }
}
