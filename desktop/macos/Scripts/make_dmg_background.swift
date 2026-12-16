#!/usr/bin/env swift
// Renders a crisp 1x + 2x Retina macOS DMG installer background for Folio
// using CoreGraphics + AppKit typography, then packs a multi-representation
// Retina TIFF via Apple's `tiffutil -cathidpicheck`.
//
// Usage:
//   swift make_dmg_background.swift <output-tiff-path> [version] [preview-2x-png-path]

import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: swift make_dmg_background.swift <output-tiff-path> [version] [preview-2x-png-path]\n", stderr)
    exit(1)
}

let outputTIFF = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
let versionArg = CommandLine.arguments.count >= 3 ? CommandLine.arguments[2] : "0.10.0"
let versionLabel = versionArg.hasPrefix("v") ? versionArg : "v\(versionArg)"
let previewPNG: URL? = CommandLine.arguments.count >= 4
    ? URL(fileURLWithPath: CommandLine.arguments[3]).standardizedFileURL
    : nil

// Logical Finder window content size in points (must match create_dmg.sh)
let canvasW: CGFloat = 660
let canvasH: CGFloat = 420

// Icon centers in Finder top-down coordinates (must match create_dmg.sh)
let appIconCenter = CGPoint(x: 186, y: 210)
let appsIconCenter = CGPoint(x: 474, y: 210)

func rgba(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> CGColor {
    CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [r / 255.0, g / 255.0, b / 255.0, a])!
}

func nsColor(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1.0) -> NSColor {
    NSColor(calibratedRed: r / 255.0, green: g / 255.0, blue: b / 255.0, alpha: a)
}

func primaryRibbonPath() -> CGPath {
    // Exact Folio vector emblem path (#125548), viewBox="3 1 59 61"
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
    // Exact Folio vector emblem accent (#509576)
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

func drawEmblem(in ctx: CGContext, rect: CGRect) {
    ctx.saveGState()
    let scale = min(rect.width / 59.0, rect.height / 61.0)
    let drawW = 59.0 * scale
    let drawH = 61.0 * scale
    let originX = rect.midX - drawW / 2.0
    let originY = rect.midY - drawH / 2.0

    // Context is already flipped (top-down), matching SVG Y-axis directly.
    ctx.translateBy(x: originX - 3.0 * scale, y: originY - 1.0 * scale)
    ctx.scaleBy(x: scale, y: scale)

    ctx.addPath(primaryRibbonPath())
    ctx.setFillColor(rgba(18, 85, 72))
    ctx.fillPath()

    ctx.addPath(accentRibbonPath())
    ctx.setFillColor(rgba(80, 149, 118))
    ctx.fillPath()
    ctx.restoreGState()
}

func drawCenteredText(_ attr: NSAttributedString, centerX: CGFloat, y: CGFloat) {
    let size = attr.size()
    attr.draw(at: NSPoint(x: centerX - size.width / 2.0, y: y))
}

func renderCanvas(scale: Int, to url: URL) throws {
    let pxW = Int(canvasW) * scale
    let pxH = Int(canvasH) * scale
    let colorSpace = CGColorSpaceCreateDeviceRGB()

    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: pxW,
        pixelsHigh: pxH,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        throw NSError(domain: "MakeDMGBg", code: 1)
    }
    rep.size = NSSize(width: canvasW, height: canvasH)

    guard let nsCtx = NSGraphicsContext(bitmapImageRep: rep) else {
        throw NSError(domain: "MakeDMGBg", code: 2)
    }

    NSGraphicsContext.saveGraphicsState()
    let flippedCtx = NSGraphicsContext(cgContext: nsCtx.cgContext, flipped: true)
    NSGraphicsContext.current = flippedCtx

    let ctx = flippedCtx.cgContext
    // NSGraphicsContext(bitmapImageRep:) already scales logical points (canvasW x canvasH)
    // to bitmap pixels (pxW x pxH) via rep.size; we only flip Y to top-down logical points.
    ctx.translateBy(x: 0, y: canvasH)
    ctx.scaleBy(x: 1.0, y: -1.0)
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    ctx.setAllowsFontSmoothing(true)
    ctx.setShouldSmoothFonts(true)
    ctx.interpolationQuality = .high

    // 1. Base editorial paper-to-sage background gradient
    let bgColors = [
        rgba(252, 254, 253),
        rgba(246, 250, 248),
        rgba(236, 245, 240),
    ] as CFArray
    if let bgGrad = CGGradient(colorsSpace: colorSpace, colors: bgColors, locations: [0.0, 0.56, 1.0]) {
        ctx.drawLinearGradient(
            bgGrad,
            start: CGPoint(x: canvasW / 2, y: 0),
            end: CGPoint(x: canvasW / 2, y: canvasH),
            options: []
        )
    }

    // 2. Soft ambient radial glows (subtle Folio emerald + airy daylight highlight)
    let leftGlowColors = [rgba(18, 85, 72, 0.075), rgba(18, 85, 72, 0.0)] as CFArray
    if let g1 = CGGradient(colorsSpace: colorSpace, colors: leftGlowColors, locations: [0.0, 1.0]) {
        ctx.drawRadialGradient(
            g1,
            startCenter: CGPoint(x: 155, y: 65),
            startRadius: 0,
            endCenter: CGPoint(x: 155, y: 65),
            endRadius: 270,
            options: []
        )
    }

    let rightGlowColors = [rgba(80, 149, 118, 0.068), rgba(80, 149, 118, 0.0)] as CFArray
    if let g2 = CGGradient(colorsSpace: colorSpace, colors: rightGlowColors, locations: [0.0, 1.0]) {
        ctx.drawRadialGradient(
            g2,
            startCenter: CGPoint(x: 520, y: 310),
            startRadius: 0,
            endCenter: CGPoint(x: 520, y: 310),
            endRadius: 250,
            options: []
        )
    }

    // 3. Subtle academic folio dot grid in the middle band for depth
    ctx.saveGState()
    ctx.setFillColor(rgba(18, 85, 72, 0.045))
    var gx: CGFloat = 24
    while gx <= canvasW - 24 {
        var gy: CGFloat = 112
        while gy <= 340 {
            ctx.fillEllipse(in: CGRect(x: gx - 0.8, y: gy - 0.8, width: 1.6, height: 1.6))
            gy += 24
        }
        gx += 24
    }
    ctx.restoreGState()

    // 4. Header lockup: Folio emblem + Folio wordmark + version pill
    let wordmarkFont = NSFont.systemFont(ofSize: 23, weight: .semibold)
    let wordmarkAttr = NSAttributedString(
        string: "Folio",
        attributes: [
            .font: wordmarkFont,
            .foregroundColor: nsColor(23, 55, 47),
            .kern: 0.2,
        ]
    )
    let badgeFont = NSFont.monospacedSystemFont(ofSize: 11, weight: .medium)
    let badgeAttr = NSAttributedString(
        string: versionLabel,
        attributes: [
            .font: badgeFont,
            .foregroundColor: nsColor(18, 85, 72),
        ]
    )

    let emblemTileSize: CGFloat = 30
    let wordmarkSize = wordmarkAttr.size()
    let badgeTextSize = badgeAttr.size()
    let badgeW = badgeTextSize.width + 16
    let badgeH: CGFloat = 20
    let gap1: CGFloat = 9
    let gap2: CGFloat = 10
    let totalHeaderW = emblemTileSize + gap1 + wordmarkSize.width + gap2 + badgeW
    let headerStartX = (canvasW - totalHeaderW) / 2.0
    let headerCenterY: CGFloat = 46

    // Small emblem squircle badge
    let emblemTileRect = CGRect(
        x: headerStartX,
        y: headerCenterY - emblemTileSize / 2.0,
        width: emblemTileSize,
        height: emblemTileSize
    )
    let emblemTilePath = CGPath(roundedRect: emblemTileRect, cornerWidth: 7.5, cornerHeight: 7.5, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -2), blur: 6, color: rgba(18, 85, 72, 0.14))
    ctx.addPath(emblemTilePath)
    ctx.setFillColor(rgba(255, 255, 255, 0.96))
    ctx.fillPath()
    ctx.restoreGState()

    ctx.addPath(emblemTilePath)
    ctx.setStrokeColor(rgba(18, 85, 72, 0.16))
    ctx.setLineWidth(1.0)
    ctx.strokePath()
    drawEmblem(in: ctx, rect: emblemTileRect.insetBy(dx: 5.5, dy: 5.0))

    // Wordmark
    let wordmarkX = emblemTileRect.maxX + gap1
    wordmarkAttr.draw(at: NSPoint(x: wordmarkX, y: headerCenterY - wordmarkSize.height / 2.0 + 0.5))

    // Version pill
    let badgeRect = CGRect(
        x: wordmarkX + wordmarkSize.width + gap2,
        y: headerCenterY - badgeH / 2.0,
        width: badgeW,
        height: badgeH
    )
    let badgePath = CGPath(roundedRect: badgeRect, cornerWidth: badgeH / 2, cornerHeight: badgeH / 2, transform: nil)
    ctx.addPath(badgePath)
    ctx.setFillColor(rgba(18, 85, 72, 0.085))
    ctx.fillPath()
    ctx.addPath(badgePath)
    ctx.setStrokeColor(rgba(18, 85, 72, 0.18))
    ctx.setLineWidth(0.8)
    ctx.strokePath()
    badgeAttr.draw(at: NSPoint(
        x: badgeRect.midX - badgeTextSize.width / 2.0,
        y: badgeRect.midY - badgeTextSize.height / 2.0 + 0.5
    ))

    // Primary Chinese instruction subtitle
    let subtitleFont = NSFont(name: "PingFangSC-Medium", size: 13.5) ?? NSFont.systemFont(ofSize: 13.5, weight: .medium)
    let subtitleAttr = NSAttributedString(
        string: "将 Folio 拖入右侧 Applications 文件夹完成安装",
        attributes: [
            .font: subtitleFont,
            .foregroundColor: nsColor(72, 97, 89),
            .kern: 0.3,
        ]
    )
    drawCenteredText(subtitleAttr, centerX: canvasW / 2.0, y: 74)

    // 5. Two balanced frosted icon pedestals aligned precisely to Finder icon + label
    let cardW: CGFloat = 172
    let cardH: CGFloat = 188
    let cardTopY: CGFloat = 132

    // Left pedestal (Folio.app)
    let leftCard = CGRect(x: appIconCenter.x - cardW / 2.0, y: cardTopY, width: cardW, height: cardH)
    let leftCardPath = CGPath(roundedRect: leftCard, cornerWidth: 24, cornerHeight: 24, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -8), blur: 22, color: rgba(16, 48, 39, 0.09))
    ctx.addPath(leftCardPath)
    ctx.setFillColor(rgba(255, 255, 255, 0.80))
    ctx.fillPath()
    ctx.restoreGState()

    ctx.addPath(leftCardPath)
    ctx.setStrokeColor(rgba(18, 85, 72, 0.12))
    ctx.setLineWidth(1.0)
    ctx.strokePath()

    // Right pedestal (Applications drop target with refined dashed ring)
    let rightCard = CGRect(x: appsIconCenter.x - cardW / 2.0, y: cardTopY, width: cardW, height: cardH)
    let rightCardPath = CGPath(roundedRect: rightCard, cornerWidth: 24, cornerHeight: 24, transform: nil)
    ctx.saveGState()
    ctx.addPath(rightCardPath)
    ctx.setFillColor(rgba(255, 255, 255, 0.56))
    ctx.fillPath()
    ctx.addPath(rightCardPath)
    ctx.setStrokeColor(rgba(18, 85, 72, 0.28))
    ctx.setLineWidth(1.4)
    ctx.setLineDash(phase: 0, lengths: [6, 5])
    ctx.strokePath()
    ctx.restoreGState()

    // 6. Center directional drag arrow between the two pedestals
    let arrowY = appIconCenter.y
    let centerX = canvasW / 2.0

    // Soft circular emerald pill behind arrow
    let arrowPillRect = CGRect(x: centerX - 38, y: arrowY - 22, width: 76, height: 44)
    let arrowPillPath = CGPath(roundedRect: arrowPillRect, cornerWidth: 22, cornerHeight: 22, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -4), blur: 12, color: rgba(18, 85, 72, 0.10))
    ctx.addPath(arrowPillPath)
    ctx.setFillColor(rgba(255, 255, 255, 0.90))
    ctx.fillPath()
    ctx.restoreGState()

    ctx.addPath(arrowPillPath)
    ctx.setStrokeColor(rgba(18, 85, 72, 0.16))
    ctx.setLineWidth(1.0)
    ctx.strokePath()

    // Trailing motion dots + sleek arrow shaft + chevron head
    let dotXs: [(CGFloat, CGFloat)] = [
        (centerX - 22, 0.28),
        (centerX - 15, 0.52),
    ]
    for (dx, alpha) in dotXs {
        ctx.setFillColor(rgba(80, 149, 118, alpha))
        ctx.fillEllipse(in: CGRect(x: dx - 2.0, y: arrowY - 2.0, width: 4.0, height: 4.0))
    }

    ctx.saveGState()
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    ctx.setLineWidth(2.6)
    ctx.setStrokeColor(rgba(18, 85, 72, 0.92))

    ctx.beginPath()
    ctx.move(to: CGPoint(x: centerX - 8, y: arrowY))
    ctx.addLine(to: CGPoint(x: centerX + 18, y: arrowY))
    ctx.strokePath()

    ctx.beginPath()
    ctx.move(to: CGPoint(x: centerX + 10.5, y: arrowY - 7.5))
    ctx.addLine(to: CGPoint(x: centerX + 18.5, y: arrowY))
    ctx.addLine(to: CGPoint(x: centerX + 10.5, y: arrowY + 7.5))
    ctx.strokePath()
    ctx.restoreGState()

    let dragHintFont = NSFont(name: "PingFangSC-Regular", size: 10.5) ?? NSFont.systemFont(ofSize: 10.5)
    let dragHintAttr = NSAttributedString(
        string: "拖拽安装",
        attributes: [
            .font: dragHintFont,
            .foregroundColor: nsColor(95, 118, 110),
        ]
    )
    drawCenteredText(dragHintAttr, centerX: centerX, y: arrowY + 30)

    // 7. Bottom subtle unsigned Gatekeeper terminal hint bar
    let tipW: CGFloat = 584
    let tipH: CGFloat = 34
    let tipRect = CGRect(x: (canvasW - tipW) / 2.0, y: 360, width: tipW, height: tipH)
    let tipPath = CGPath(roundedRect: tipRect, cornerWidth: 10, cornerHeight: 10, transform: nil)

    ctx.addPath(tipPath)
    ctx.setFillColor(rgba(255, 255, 255, 0.72))
    ctx.fillPath()
    ctx.addPath(tipPath)
    ctx.setStrokeColor(rgba(18, 85, 72, 0.14))
    ctx.setLineWidth(0.9)
    ctx.strokePath()

    let tipTextFont = NSFont(name: "PingFangSC-Regular", size: 11.2) ?? NSFont.systemFont(ofSize: 11.2)
    let tipCodeFont = NSFont.monospacedSystemFont(ofSize: 11.0, weight: .medium)
    let tipCombined = NSMutableAttributedString()
    tipCombined.append(NSAttributedString(
        string: "首次打开若提示「已损坏」，请在终端运行：",
        attributes: [
            .font: tipTextFont,
            .foregroundColor: nsColor(78, 96, 90),
        ]
    ))
    tipCombined.append(NSAttributedString(
        string: "xattr -cr /Applications/Folio.app",
        attributes: [
            .font: tipCodeFont,
            .foregroundColor: nsColor(18, 85, 72),
        ]
    ))
    let tipTextSize = tipCombined.size()
    tipCombined.draw(at: NSPoint(
        x: tipRect.midX - tipTextSize.width / 2.0,
        y: tipRect.midY - tipTextSize.height / 2.0 - 0.5
    ))

    NSGraphicsContext.restoreGraphicsState()

    guard let pngData = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "MakeDMGBg", code: 3)
    }
    try pngData.write(to: url)
}

let fm = FileManager.default
let tmpDir = outputTIFF.deletingLastPathComponent().appendingPathComponent(".dmg-bg-tmp", isDirectory: true)
try? fm.removeItem(at: tmpDir)
try fm.createDirectory(at: tmpDir, withIntermediateDirectories: true)

let png1x = tmpDir.appendingPathComponent("background.png")
let png2x = tmpDir.appendingPathComponent("background@2x.png")

try renderCanvas(scale: 1, to: png1x)
try renderCanvas(scale: 2, to: png2x)

if let previewURL = previewPNG {
    try? fm.removeItem(at: previewURL)
    try fm.copyItem(at: png2x, to: previewURL)
}

let proc = Process()
proc.executableURL = URL(fileURLWithPath: "/usr/bin/tiffutil")
proc.arguments = ["-cathidpicheck", png1x.path, png2x.path, "-out", outputTIFF.path]
try proc.run()
proc.waitUntilExit()

try? fm.removeItem(at: tmpDir)

if proc.terminationStatus != 0 {
    fputs("tiffutil failed with status \(proc.terminationStatus)\n", stderr)
    exit(proc.terminationStatus)
}
