import AppKit

// Finder positions the draggable icons and labels over this artwork.
func drawBackdrop(in context: CGContext, size: CGSize, row: CGFloat, landscape: CGImage) {
    // Finder can expose more canvas when resized. Leave transparent space
    // on every side of the watercolor, including below the foreground.
    context.clear(CGRect(origin: .zero, size: size))
    let inset: CGFloat = 24
    let width = size.width - 2 * inset
    let height = width * CGFloat(landscape.height) / CGFloat(landscape.width)
    context.interpolationQuality = .high
    context.draw(landscape, in: CGRect(x: inset, y: 16, width: width, height: height))

    // Map the 100 x 36 design to a 68 pt span, with the shaft tapering on the left.
    context.saveGState()
    let arrowCenterY = row + 12
    context.translateBy(x: size.width / 2, y: size.height - arrowCenterY)
    context.scaleBy(x: 0.68, y: -0.68)
    context.translateBy(x: -50, y: -18)
    let sage = CGColor(srgbRed: 118 / 255, green: 130 / 255, blue: 122 / 255, alpha: 1)
    context.setFillColor(sage)
    context.move(to: CGPoint(x: 11, y: 20.6))
    context.addCurve(to: CGPoint(x: 87, y: 17.9), control1: CGPoint(x: 26, y: 20),
                     control2: CGPoint(x: 65, y: 17.5))
    context.addCurve(to: CGPoint(x: 87, y: 19.7), control1: CGPoint(x: 88.3, y: 18),
                     control2: CGPoint(x: 88.1, y: 19.6))
    context.addCurve(to: CGPoint(x: 11, y: 20.6), control1: CGPoint(x: 59, y: 19),
                     control2: CGPoint(x: 33, y: 20.9))
    context.fillPath()

    context.setStrokeColor(sage)
    context.setLineWidth(1.8)
    context.setLineCap(.round)
    context.setLineJoin(.round)
    context.move(to: CGPoint(x: 77, y: 10))
    context.addCurve(to: CGPoint(x: 90, y: 18.8), control1: CGPoint(x: 81.5, y: 14.8),
                     control2: CGPoint(x: 85.1, y: 17.4))
    context.addQuadCurve(to: CGPoint(x: 77, y: 27), control: CGPoint(x: 84.6, y: 20))
    context.strokePath()
    context.restoreGState()
}

let args = CommandLine.arguments
guard args.count == 5, let width = Int(args[2]), let height = Int(args[3]), let row = Int(args[4]) else {
    fatalError("Expected output.png, width, height and icon row")
}
let artwork = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("InstallerLandscape.png")
guard let landscape = NSImage(contentsOf: artwork)?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fatalError("Could not load the installer landscape")
}

let output = URL(fileURLWithPath: args[1])
for scale in 1...2 {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width * scale, pixelsHigh: height * scale,
                                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let graphics = NSGraphicsContext(bitmapImageRep: bitmap)!
    graphics.cgContext.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
    bitmap.size = CGSize(width: width, height: height)
    drawBackdrop(in: graphics.cgContext, size: bitmap.size, row: CGFloat(row), landscape: landscape)
    let base = output.deletingPathExtension().lastPathComponent
    let target = scale == 1 ? output : output.deletingLastPathComponent().appendingPathComponent(base + "@2x.png")
    try bitmap.representation(using: .png, properties: [:])!.write(to: target)
}
