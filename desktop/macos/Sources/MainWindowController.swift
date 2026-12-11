import AppKit
import Foundation

final class MainWindowController: NSWindowController, NSWindowDelegate {
    let webHost: WebViewHost

    private static let defaultFrame = NSRect(x: 0, y: 0, width: 1360, height: 860)
    private static let autosaveKey = "FolioMainWindowFrame"

    init(bridgeDelegate: NativeBridgeDelegate) {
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
        window.minSize = NSSize(width: 920, height: 620)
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

        if !window.setFrameUsingName(Self.autosaveKey) {
            window.center()
        }
        window.setFrameAutosaveName(Self.autosaveKey)
        positionTrafficLights()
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
