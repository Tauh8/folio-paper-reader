#!/usr/bin/env swift
// Synthesizes all 10 macOS Retina PNG icon sizes via CoreGraphics from Folio's
// official vector emblem, then packs AppIcon.icns using Apple's iconutil.
// Usage: swift make_icon.swift <output-icns-path>

import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: swift make_icon.swift <output-icns-path>\n", stderr)
    exit(1)
}

let outputICNS = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
let iconsetDir = outputICNS.deletingLastPathComponent().appendingPathComponent("AppIcon.iconset", isDirectory: true)
let fm = FileManager.default

try? fm.removeItem(at: iconsetDir)
try fm.createDirectory(at: iconsetDir, withIntermediateDirectories: true)

func makeColor(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
    CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [r / 255.0, g / 255.0, b / 255.0, a])!
}

func primaryRibbonPath() -> CGPath {
    // Exact path from public/favicon.svg (#125548)
    let p = CGMutablePath()
    p.move(to: CGPoint(x: 7.5, y: 17.9))
    p.addCurve(to: CGPoint(x: 30.0, y: 10.6), control1: CGPoint(x: 9.4, y: 11.1), control2: CGPoint(x: 21.4, y: 11.6))
    p.addCurve(to: CGPoint(x: 57.7, y: 4.8), control1: CGPoint(x: 41.0, y: 9.4), control2: CGPoint(x: 50.6, y: 7.7))
    p.addLine(to: CGPoint(x: 50.3, y: 21.4))
    p.addCurve(to: CGPoint(x: 40.0, y: 27.2), control1: CGPoint(x: 48.6, y: 25.2), control2: CGPoint(x: 46.8, y: 26.7))
    p.addCurve(to: CGPoint(x: 17.0, y: 30.4), control1: CGPoint(x: 31.9, y: 27.8), control2: CGPoint(x: 22.0, y: 28.1))
    p.addLine(to: CGPoint(x: 17.0, y: 35.7))
    p.addCurve(to: CGPoint(x: 28.1, y: 31.9), control1: CGPoint(x: 19.6, y: 32.2), control2: CGPoint(x: 22.9, y: 32.0))
    p.addCurve(to: CGPoint(x: 44.9, y: 31.2), control1: CGPoint(x: 34.2, y: 31.8), control2: CGPoint(x: 40.0, y: 32.3))
    p.addLine(to: CGPoint(x: 41.2, y: 38.1))
    p.addCurve(to: CGPoint(x: 35.8, y: 41.9), control1: CGPoint(x: 39.5, y: 41.0), control2: CGPoint(x: 38.4, y: 41.7))
    p.addCurve(to: CGPoint(x: 22.4, y: 43.9), control1: CGPoint(x: 30.1, y: 42.2), control2: CGPoint(x: 25.5, y: 42.9))
    p.addLine(to: CGPoint(x: 22.4, y: 58.6))
    p.addLine(to: CGPoint(x: 12.0, y: 58.6))
    p.addCurve(to: CGPoint(x: 7.5, y: 55.4), control1: CGPoint(x: 9.6, y: 58.6), control2: CGPoint(x: 7.5, y: 57.2))
    p.closeSubpath()
    return p
}

func accentRibbonPath() -> CGPath {
    // Exact path from public/favicon.svg (#509576)
    let p = CGMutablePath()
    p.move(to: CGPoint(x: 17.0, y: 30.4))
    p.addCurve(to: CGPoint(x: 54.8, y: 11.3), control1: CGPoint(x: 23.5, y: 23.2), control2: CGPoint(x: 47.2, y: 22.6))
    p.addLine(to: CGPoint(x: 50.3, y: 21.4))
    p.addCurve(to: CGPoint(x: 40.0, y: 27.2), control1: CGPoint(x: 48.6, y: 25.2), control2: CGPoint(x: 46.8, y: 26.7))
    p.addCurve(to: CGPoint(x: 17.0, y: 30.4), control1: CGPoint(x: 31.9, y: 27.8), control2: CGPoint(x: 22.0, y: 28.1))
    p.closeSubpath()

    p.move(to: CGPoint(x: 17.0, y: 46.6))
    p.addCurve(to: CGPoint(x: 25.1, y: 41.0), control1: CGPoint(x: 17.4, y: 42.6), control2: CGPoint(x: 20.4, y: 40.8))
    p.addCurve(to: CGPoint(x: 35.8, y: 41.9), control1: CGPoint(x: 28.1, y: 41.1), control2: CGPoint(x: 32.2, y: 41.3))
    p.addCurve(to: CGPoint(x: 17.0, y: 46.6), control1: CGPoint(x: 28.1, y: 42.4), control2: CGPoint(x: 21.9, y: 43.2))
    p.closeSubpath()
    return p
}

func renderIcon(pixels: Int, to url: URL) throws {
    let size = CGFloat(pixels)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: pixels,
        height: pixels,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        throw NSError(domain: "MakeIcon", code: 1)
    }

    ctx.interpolationQuality = .high
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)

    // macOS HIG icon inset (~9.7% margin around the 824/1024 squircle).
    let inset = size * 0.097
    let cardRect = CGRect(x: inset, y: inset, width: size - inset * 2.0, height: size - inset * 2.0)
    let radius = cardRect.width * 0.225
    let cardPath = CGPath(roundedRect: cardRect, cornerWidth: radius, cornerHeight: radius, transform: nil)

    // Soft ambient drop shadow beneath the icon tile.
    ctx.saveGState()
    ctx.setShadow(
        offset: CGSize(width: 0, height: -size * 0.018),
        blur: size * 0.036,
        color: makeColor(16, 42, 34, 0.22)
    )
    ctx.addPath(cardPath)
    ctx.setFillColor(makeColor(248, 251, 249))
    ctx.fillPath()
    ctx.restoreGState()

    // Clip to squircle and paint a refined paper-to-sage-tint vertical gradient.
    ctx.saveGState()
    ctx.addPath(cardPath)
    ctx.clip()

    let bgColors = [
        makeColor(255, 255, 255),
        makeColor(244, 249, 246),
        makeColor(231, 242, 236),
    ] as CFArray
    let locations: [CGFloat] = [0.0, 0.58, 1.0]
    if let grad = CGGradient(colorsSpace: colorSpace, colors: bgColors, locations: locations) {
        ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: cardRect.midX, y: cardRect.maxY),
            end: CGPoint(x: cardRect.midX, y: cardRect.minY),
            options: []
        )
    }

    // Subtle academic folio ruled margin hairline on the right for depth at large sizes.
    if pixels >= 128 {
        ctx.setFillColor(makeColor(18, 85, 72, 0.045))
        let lineX = cardRect.minX + cardRect.width * 0.12
        let lineW = cardRect.width * 0.76
        for i in 0..<3 {
            let y = cardRect.minY + cardRect.height * (0.14 + CGFloat(i) * 0.065)
            let h = max(1.0, size * 0.008)
            let bar = CGRect(x: lineX + cardRect.width * 0.28, y: y, width: lineW * (0.58 - CGFloat(i) * 0.08), height: h)
            ctx.addPath(CGPath(roundedRect: bar, cornerWidth: h / 2, cornerHeight: h / 2, transform: nil))
            ctx.fillPath()
        }
    }

    // Draw Folio's SVG emblem (viewBox="3 1 59 61") centered inside the squircle.
    ctx.saveGState()
    let emblemBox = cardRect.insetBy(dx: cardRect.width * 0.165, dy: cardRect.height * 0.145)
    let scale = min(emblemBox.width / 59.0, emblemBox.height / 61.0)
    let drawW = 59.0 * scale
    let drawH = 61.0 * scale
    let originX = emblemBox.midX - drawW / 2.0
    let originY = emblemBox.midY - drawH / 2.0

    // Flip Y from CoreGraphics bottom-up to SVG top-down coordinates.
    ctx.translateBy(x: originX - 3.0 * scale, y: originY + drawH + 1.0 * scale)
    ctx.scaleBy(x: scale, y: -scale)

    ctx.saveGState()
    ctx.setShadow(
        offset: CGSize(width: 0, height: -size * 0.008),
        blur: size * 0.016,
        color: makeColor(18, 85, 72, 0.18)
    )
    ctx.addPath(primaryRibbonPath())
    ctx.setFillColor(makeColor(18, 85, 72))
    ctx.fillPath()
    ctx.restoreGState()

    ctx.addPath(accentRibbonPath())
    ctx.setFillColor(makeColor(80, 149, 118))
    ctx.fillPath()
    ctx.restoreGState()

    // Crisp inner hairline rim.
    ctx.addPath(cardPath)
    ctx.setStrokeColor(makeColor(18, 85, 72, 0.14))
    ctx.setLineWidth(max(1.0, size * 0.006))
    ctx.strokePath()
    ctx.restoreGState()

    guard let image = ctx.makeImage() else {
        throw NSError(domain: "MakeIcon", code: 2)
    }

    let rep = NSBitmapImageRep(cgImage: image)
    guard let png = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "MakeIcon", code: 3)
    }
    try png.write(to: url)
}

let specs: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

for (filename, px) in specs {
    try renderIcon(pixels: px, to: iconsetDir.appendingPathComponent(filename))
}

let proc = Process()
proc.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
proc.arguments = ["-c", "icns", iconsetDir.path, "-o", outputICNS.path]
try proc.run()
proc.waitUntilExit()

try? fm.removeItem(at: iconsetDir)

if proc.terminationStatus != 0 {
    fputs("iconutil failed with status \(proc.terminationStatus)\n", stderr)
    exit(proc.terminationStatus)
}
