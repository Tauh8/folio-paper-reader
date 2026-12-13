// Run against the read-only selection-corpus server with the difficult-case
// manifest. Verify actual painted pixels, independently of SVG membership.
import AppKit
import WebKit

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
guard (2...3).contains(CommandLine.arguments.count),
      var url = URLComponents(string: CommandLine.arguments[1]),
      url.scheme == "http", url.host == "127.0.0.1", url.port != nil
else { fail("Usage: swift tests/selection-webkit.swift http://127.0.0.1:PORT/ [--repeat | new-results.json]") }
let option = CommandLine.arguments.dropFirst(2).first
let repeated = option == "--repeat"
let output = repeated ? nil : option
if output == nil { url.query = "hold=1&start=0&end=1" }
if url.queryItems?.contains(where: { $0.name == "hold" }) == true {
    url.queryItems?.removeAll(where: { $0.name == "lanes" })
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
let size = NSRect(x: 0, y: 0, width: 969, height: 860)
let web = WKWebView(frame: size, configuration: config)
let window = NSWindow(contentRect: size, styleMask: .borderless, backing: .buffered, defer: false)
window.contentView = web
window.ignoresMouseEvents = true
window.alphaValue = 0.01
window.orderFrontRegardless()
web.load(URLRequest(url: url.url!))
let scales = [100, 115, 85, 130, 70, 100]
let measure = #"""
    const {spec,host,forward,nav,drag} = window.probe;
    if (spec.kind!=="reported") throw Error("First case must be the reported 23-line abstract");
    const layer = () => host.querySelector('.page[data-page-number="1"] .paper-selection');
    if (forward.problems.length) throw Error("invalid initial selection");
    if (turn >= 0) {
        await window.probe.replayGesture(turn);
    } else {
        if (Number(layer()?.dataset.zoom)!==percent) nav.current.zoom(percent/100);
        const frame = () => new Promise(requestAnimationFrame);
        while (Number(layer()?.dataset.zoom)!==percent) await frame();
        const data = new DataTransfer();
        host.dispatchEvent(new ClipboardEvent("copy",{bubbles:true,clipboardData:data}));
        if (!forward.text || data.getData("text/plain")!==forward.text)
          throw Error("zoom changed the selected text");
        const result=drag(host,layer(),spec,backwards);
        if (result.problems.length || result.text!==forward.text)
          throw Error("incorrect selection: "+result.problems.join(","));
        await frame(); await frame();
    }
"""#

// Derive the sample points from independent PDFium coordinates. The SVG
// rectangles themselves can look correct even when WebKit omits the fill.
let points = #"""
    const rect=host.querySelector('.page[data-page-number="'+spec.page+'"] .paper-selection').getBoundingClientRect();
    return spec.lines.map(([x,y,r,h])=>[
        rect.left+x*rect.width/spec.width,
        rect.top+(y-0.34*h)*rect.height/spec.height,
        rect.left+r*rect.width/spec.width,
        rect.top+(y-h)*rect.height/spec.height,
        rect.top+(y+0.36*h)*rect.height/spec.height
    ]);
"""#

@MainActor func inspect(_ lines: [[Double]], cropped: Bool, completion: @escaping ([Int]) -> Void) {
    // Across columns the last line is often physically above the first.
    guard let left = lines.map({ $0[0] }).min(), let right = lines.map({ $0[2] }).max(),
          let top = lines.map({ $0[3] }).min(), let bottom = lines.map({ $0[4] }).max()
    else { fail("No selection to sample") }
    let clip = CGRect(x: left, y: top, width: right-left, height: bottom-top)
        .insetBy(dx: -10, dy: -3).integral
    let region = cropped ? clip.intersection(size) : size
    guard !region.isEmpty else { fail("Offscreen selection") }
    let config = WKSnapshotConfiguration()
    config.rect = region
    web.takeSnapshot(with: config) { image, error in
        guard let data = image?.tiffRepresentation, let snapshot = NSBitmapImageRep(data: data)
        else { fail("Snapshot failed: \(String(describing: error))") }
        let sx = Double(snapshot.pixelsWide) / region.width
        let sy = Double(snapshot.pixelsHigh) / region.height
        var missing = [Int]()
        for (row, line) in lines.enumerated() {
            let y = Int((line[1] - region.minY) * sy)
            let hits = (1...60).filter { step in
                let x = Int((line[0] - region.minX + (line[2] - line[0]) * Double(step) / 61) * sx)
                guard x >= 0 && x < snapshot.pixelsWide && y >= 0 && y < snapshot.pixelsHigh,
                      let c = snapshot.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)
                else { return false }
                return c.greenComponent - c.redComponent > 0.055 && c.greenComponent > c.blueComponent
            }
            if hits.count < 24 { missing.append(row + 1) }
        }
        completion(missing)
    }
}

@MainActor func run(_ i: Int) {
    guard i < (repeated ? 60 : scales.count) else { exit(0) }
    let percent = repeated ? 100 : scales[i]
    let trial = repeated ? "trial \(i + 1)" : "\(percent)%"
    let args: [String: Any] = ["percent": percent, "backwards": i % 2 == 1, "turn": repeated ? i : -1]
    web.callAsyncJavaScript(measure + "\n" + points, arguments: args,
                            in: nil, in: .page) { outcome in
        guard case let .success(value) = outcome, let lines = value as? [[Double]], lines.count == 23
        else { fail("Selection failed at \(trial) · \(outcome)") }
        inspect(lines, cropped: false) { missing in
            if !missing.isEmpty { fail("Missing full-page highlight at \(trial) on \(missing)") }
            // Keep all 23 lines selected but stop the repaint just below row 8.
            inspect(Array(lines.prefix(8)), cropped: true) { gaps in
                if !gaps.isEmpty { fail("Missing clipped highlight at \(trial) on \(gaps)") }
                print("\(trial) · \(lines.count) painted lines · text matches · first 8 clipped lines painted")
                run(i+1)
            }
        }
    }
}

// Exercise WKWebView's native event delivery. These events go only to the
// private test window. They do not move the cursor or post to the desktop.
let mouseBatch = url.queryItems?.contains(where: { $0.name == "mouse" }) == true
@MainActor func dragMouse(_ reverse: Bool, completion: @escaping () -> Void) {
    let prepare = #"""
        const p=window.probe, {spec,host,layer,endpoints}=p;
        p.expectedAnchors ??= JSON.stringify(host.picked?.anchors);
        host.picked=null;
        const handler=new AbortController();
        const seen=new Set();
        const started=performance.now(), trace=[];
        for (const name of ["pointerdown","pointermove","pointerup"]) {
            host.addEventListener(name, e=>{
                if (!e.isTrusted || e.pointerType!=="mouse") return;
                seen.add(e.type);
                trace.push([name, Math.round(performance.now()-started), e.buttons, e.button]);
            },{capture:true,signal:handler.signal});
        }
        p.checkMouse=async()=>{
            const start=performance.now();
            while(!seen.has("pointerup") && performance.now()-start<1500)
                await new Promise(requestAnimationFrame);
            handler.abort();
            const data=new DataTransfer();
            host.dispatchEvent(new ClipboardEvent("copy",{bubbles:true,clipboardData:data}));
            const issues=[];
            if (seen.size!==3) issues.push("events");
            if (host.picked?.text!==p.forward.text) issues.push("excerpt");
            if (JSON.stringify(host.picked?.anchors)!==p.expectedAnchors) issues.push("anchors");
            if (data.getData("text/plain")!==p.forward.text) issues.push("copy");
            (p.mouse ??= []).push(issues);
            if (issues.length) (p.incomplete ??= []).push({
                direction:p.mouse.length===1?"forward":"reverse",
                elapsed:Math.round(performance.now()-started),trace
            });
            return true;
        };
        return endpoints(spec,layer);
    """#
    web.callAsyncJavaScript(prepare, arguments: [:], in: nil, in: .page) { result in
        guard case let .success(value) = result, let points = value as? [[Double]], points.count == 2
        else { fail("No mouse endpoints: \(result)") }
        let start = points[reverse ? 1 : 0], end = points[reverse ? 0 : 1]
        let path: [(NSEvent.EventType, Double)] = [
            (.leftMouseDown, 0), (.leftMouseDragged, 0.45), (.leftMouseDragged, 1), (.leftMouseUp, 1),
        ]
        // WebKit reads the system button mask even for a private test window.
        // Check *after* the asynchronous WebKit round trip: a real click during
        // preparation can otherwise turn pointerup into a chorded pointermove.
        let deadline = Date().addingTimeInterval(15)
        func sendWhenIdle() {
            if NSEvent.pressedMouseButtons != 0 {
                if Date() > deadline { fail("Mouse is busy") }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { sendWhenIdle() }
                return
            }
            for (id, step) in path.enumerated() {
                let (type, f) = step
                let x = start[0] + f * (end[0]-start[0]), y = start[1] + f * (end[1]-start[1])
                let event = NSEvent.mouseEvent(with: type, location: NSPoint(x: x, y: size.height-y),
                    modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, eventNumber: id+1, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)
                guard let event else { fail("Cannot create mouse event") }
                window.sendEvent(event)
            }
            web.callAsyncJavaScript("return await window.probe.checkMouse()", arguments: [:],
                                    in: nil, in: .page) { outcome in
                guard case .success = outcome else { fail("Mouse check failed: \(outcome)") }
                completion()
            }
        }
        sendWhenIdle()
    }
}


let pixelBatch = url.queryItems?.contains(where: { $0.name == "hold" }) == true
@MainActor func sampleBatch(_ destination: URL) {
    let prepare = #"""
        const {spec,host}=window.probe;
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
    """#
    web.callAsyncJavaScript(prepare + "\n" + points, arguments: [:], in: nil, in: .page) { result in
        guard case let .success(value) = result, let lines = value as? [[Double]] else {
            fail("Cannot read selected lines: \(result)")
        }
        inspect(lines, cropped: true) { missing in
            let advance = #"""
                const {id,page,kind,lines}=window.probe.spec, {mouse,forward,backward}=window.probe;
                const record={id,page,kind,lines:lines.length,missing,mouse,incomplete:window.probe.incomplete};
                if(window.discrepancies[id]){
                    record.sameText=forward.text===backward.text;
                    record.anchors=[forward.anchors,backward.anchors];
                    record.bands=[forward.bands,backward.bands];
                    record.reverseIssues=backward.problems;
                }
                (window.results.physical ??= []).push(record);
                const advance=window.advance;
                window.probe=window.advance=undefined;
                advance();
                return true;
            """#
            web.callAsyncJavaScript(advance, arguments: ["missing":missing], in: nil, in: .page) { outcome in
                guard case .success = outcome else { fail("Cannot advance: \(outcome)") }
                batch(destination)
            }
        }
    }
}

@MainActor func ready() {
    web.evaluateJavaScript("!!window.probe") { result, _ in
        if result as? Bool == true { run(0) }
        else { DispatchQueue.main.asyncAfter(deadline: .now()+0.1) { ready() } }
    }
}
let checkInk = url.queryItems?.contains(where: { $0.name == "checkInk" }) == true
@MainActor func sampleBoundary(_ points: [[Double]], _ destination: URL) {
    guard points.count == 6 else { fail("Expected gap and canvas probes") }
    // WebKit can omit the system selection from an unscaled snapshot.
    // Ask it to composite a scaled view, including replaced elements.
    let config = WKSnapshotConfiguration()
    config.snapshotWidth = NSNumber(value: size.width / 2)
    web.takeSnapshot(with: config) { image, _ in
        guard let data = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data)
        else { fail("Cannot capture page boundary") }
        let colors: [[Double]] = points.map { p in
            let x = Int(p[0] * Double(bitmap.pixelsWide) / size.width)
            let y = Int(p[1] * Double(bitmap.pixelsHigh) / size.height)
            guard x >= 0, x < bitmap.pixelsWide, y >= 0, y < bitmap.pixelsHigh,
                  let c = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB)
            else { fail("Boundary sample outside viewport") }
            return [Double(c.redComponent), Double(c.greenComponent), Double(c.blueComponent)]
        }
        web.callAsyncJavaScript("window.boundaryProbe.finish(colors)", arguments: ["colors": colors], in: nil, in: .page) { r in
            guard case .success = r else { fail("Cannot resume boundary test") }
            batch(destination)
        }
    }
}

// Batch mode replays the same manifest at the desktop reader width.
// Save metrics only. Do not include window.discrepancies or copied text.
@MainActor func batch(_ destination: URL, count: Int = -1, last: Date = Date()) {
    if Date().timeIntervalSince(last)>90 { fail("Batch stopped advancing") }
    let script = "window.boundaryProbe?.points ?? (window.probe ? \"paint\" : window.results?.done ? JSON.stringify(window.results) : (window.results?.reports?.length ?? window.results?.total ?? -1))"
    web.evaluateJavaScript(script) { value, error in
        if checkInk, let points = value as? [[Double]] {
            sampleBoundary(points, destination)
            return
        }
        if value as? String == "paint" {
            if mouseBatch {
                dragMouse(false) { dragMouse(true) { sampleBatch(destination) } }
            } else { sampleBatch(destination) }
            return
        }
        if let json = value as? String {
            do {
                let data = Data(json.utf8)
                let summary = try JSONSerialization.jsonObject(with: data) as? [String:Any]
                try data.write(to: destination, options: .withoutOverwriting)
                if let total = summary?["expected"] as? Int, total > 0,
                   let reports = summary?["reports"] as? [[String:Any]], reports.count == total,
                   let failures = summary?["failures"] as? Int {
                    print("\(total) cases, \(failures) discrepancies")
                    if pixelBatch {
                        guard let samples = summary?["physical"] as? [[String:Any]], samples.count == total
                        else { fail("Missing pixel checks") }
                        let unseen = samples.filter { ($0["missing"] as? [Int])?.isEmpty != true }
                        print("\(samples.count) clipped repaints, \(unseen.count) with gaps")
                        if mouseBatch {
                            let errors = samples.filter { row in
                                guard let issues = row["mouse"] as? [[String]], issues.count == 2 else { return true }
                                return issues.contains { !$0.isEmpty }
                            }
                            print("\(samples.count * 2) native drags, \(errors.count) selections with discrepancies")
                            if !errors.isEmpty { exit(1) }
                        }
                        if !unseen.isEmpty { exit(1) }
                    }
                    exit(failures == 0 ? 0 : 1)
                }
                if let total = summary?["total"] as? Int, total > 0,
                   let passed = summary?["passed"] as? Int,
                   let errors = summary?["errors"] as? [Any],
                   let docs = summary?["docs"] as? [[Any]], let expected = summary?["expectedDocs"] as? Int,
                   docs.count == expected {
                    let boundaries = docs.reduce(0) { $0 + max(0, ($1.last as? Int ?? 0) - 1) }
                    print("\(passed)/\(boundaries) boundaries, \(errors.count) discrepancies")
                    exit(errors.isEmpty && passed == total && total == boundaries ? 0 : 1)
                }
                fail("No valid cases")
            } catch { fail("Could not save results: \(error)") }
        }
        if let error { fail(error.localizedDescription) }
        let next = value as? Int ?? count
        DispatchQueue.main.asyncAfter(deadline: .now() + (pixelBatch || checkInk ? 0.04 : 1)) {
            batch(destination, count: next, last: count == next ? last : Date())
        }
    }
}
DispatchQueue.main.async {
    if let output {
        batch(URL(fileURLWithPath: output))
    } else {
        DispatchQueue.main.asyncAfter(deadline: .now() + (repeated ? 150 : 45)) { fail("Selection test timed out") }
        ready()
    }
}
app.run()
