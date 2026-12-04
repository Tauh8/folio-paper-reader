// Run on macOS with a running reader: swift tests/diagram-webkit.swift [site-url]
import AppKit
import WebKit

let origin = URL(string: CommandLine.arguments.dropFirst().first ?? "http://127.0.0.1:17321/")!
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let size = NSRect(x: 0, y: 0, width: 1120, height: 780)
let web = WKWebView(frame: size, configuration: config)
let window = NSWindow(contentRect: size, styleMask: .borderless, backing: .buffered, defer: false)
window.contentView = web
window.ignoresMouseEvents = true
window.alphaValue = 0.05
window.setFrameOrigin(NSPoint(x: NSScreen.main!.visibleFrame.maxX - 6, y: 50))
window.orderFrontRegardless()
web.load(URLRequest(url: origin))

let stages = [
    "!!document.querySelector('.app-shell[data-ready=true] .paper-row .native-paper-title') && (document.querySelector('.paper-row .native-paper-title').click(), true)",
    #"""
    (() => {
      if (!document.querySelector('.pdf-mark-host')) return false;
      const rows = [
        '1. 方法\n\n   ~~~Mermaid\n   %%{init: {"theme":"neutral"}}%%\n   flowchart TD\n   A[输入 (q)] --> B[检索]\n   B --> C[答案]\n   ~~~',
        '~~~mermaid\nflowchart TD\n A --> B\n B --> C[未完成\n~~~',
        '~~~python\nprint("flowchart TD")\n~~~'
      ].map((content, i) => ({id: String(i), role:'assistant', content}));
      window.beforeDiagramReload = true;
      localStorage.setItem('whale.chat.'+location.hash.split('/').pop(), JSON.stringify(rows));
      return true;
    })()
    """#,
    "!window.beforeDiagramReload && !!document.querySelector('.pdf-mark-host') && (document.querySelector('.tool-rail button').click(), true)",
    #"""
    (() => {
      const figs=document.querySelectorAll('.paper-diagram'), graph=figs[0];
      if (figs.length!==2 || graph.dataset.renderState!=='ready' || figs[1].dataset.renderState!=='error' || !figs[1].querySelector('summary') || figs[1].querySelector('.diagram-image svg')) return false;
      if (!document.querySelector('pre code.language-python') || graph.querySelector('summary')) return false;
      if (graph.querySelectorAll('.node').length!==3 || graph.querySelectorAll('.flowchart-link').length!==2) return false;
      graph.querySelector('.diagram-toolbar button').click();
      return true;
    })()
    """#,
    #"""
    (() => {
      const svg=document.querySelector('dialog[open] .diagram-image > svg');
      if (!svg || svg.getBoundingClientRect().width<100) return false;
      return Array.from(svg.querySelectorAll('.node text')).map(n=>n.textContent).join('|')==='输入 (q)|检索|答案';
    })()
    """#
]
var phase = 0
var busy = false
let start = Date()
let timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { _ in
    if Date().timeIntervalSince(start) > 60 { print("Diagram check timed out at step", phase + 1); exit(1) }
    if busy { return }
    busy = true
    web.evaluateJavaScript(stages[phase]) { value, error in
        if let error { print(error.localizedDescription); exit(1) }
        guard (value as? Bool) == true else { busy = false; return }
        phase += 1
        if phase == 2 { web.reload() }
        if phase < stages.count { busy = false; return }
        web.evaluateJavaScript("""
          (() => {const r=document.querySelector('dialog .node text').getBoundingClientRect();
          return [r.x,r.y,r.width,r.height]})()
        """) { coords, _ in
            guard let r = coords as? [Double], r.count == 4, r[2] > 10, r[3] > 6 else { exit(1) }
            let crop = WKSnapshotConfiguration()
            crop.rect = NSRect(x: r[0], y: r[1], width: r[2], height: r[3])
            web.takeSnapshot(with: crop) { image, _ in
                guard let bytes = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: bytes) else { exit(1) }
                var ink = 0, light = 0
                for y in 0..<bitmap.pixelsHigh {
                    for x in 0..<bitmap.pixelsWide {
                        guard let color = bitmap.colorAt(x:x,y:y)?.usingColorSpace(.deviceRGB) else { continue }
                        if color.alphaComponent > 0.8 && color.redComponent < 0.45 { ink += 1 }
                        if color.alphaComponent > 0.8 && color.redComponent > 0.75 { light += 1 }
                    }
                }
                guard ink >= 8, light >= 8 else { print("Invisible label", ink, light); exit(1) }
                print("PASS: three labels, two edges, ordinary code, explicit invalid-graph state and visible label pixels", ink, light)
                exit(0)
            }
        }
    }
}
app.run()
