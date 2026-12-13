import AppKit
import WebKit

/// Produces a JPEG that fits both browser transports, including room for base64 and control labels.
enum BrowserSnapshot {
    static let byteLimit = 260_000

    enum CaptureError: String, LocalizedError {
        case changed = "The page or control permission changed. Try again."
        case unstable = "The numbered controls moved or changed during capture. Wait for the page and try again."
        case unavailable = "Could not capture the current browser page."
        case annotations = "Could not annotate the current browser page."

        var errorDescription: String? { rawValue }
    }

    /// Capture, verify, and remove annotations as one operation on the original web view.
    @MainActor
    static func capture(_ view: WKWebView, world: WKContentWorld, grant: String, annotate: Bool,
                        stillShared: @MainActor () -> Bool) async throws -> [String: Any] {
        let address = view.url
        let size = view.bounds.size
        for attempt in 0..<(annotate ? 2 : 1) {
            guard stillShared(), view.url == address else { throw CaptureError.changed }
            guard view.bounds.size == size else { throw CaptureError.changed }
            guard size.width >= 1, size.height >= 1 else { throw CaptureError.unavailable }
            var annotations: [[String: Any]]?
            var overlayPending = annotate
            do {
                if annotate {
                    let output = try await view.callAsyncJavaScript("return globalThis.cobunAnnotate(true)",
                                                                     contentWorld: world)
                    guard let result = output as? [String: Any], result["active"] as? Bool == true,
                          let labels = result["annotations"] as? [[String: Any]] else { throw CaptureError.annotations }
                    annotations = labels
                }
                guard stillShared(), view.url == address else { throw CaptureError.changed }
                let config = WKSnapshotConfiguration()
                config.snapshotWidth = NSNumber(value: min(1280, Int(size.width)))
                config.afterScreenUpdates = true
                let image = try await view.takeSnapshot(configuration: config)
                guard stillShared(), view.url == address else { throw CaptureError.changed }
                if annotate {
                    let valid = try await view.callAsyncJavaScript("return globalThis.cobunFinishAnnotations()",
                                                                    contentWorld: world)
                    overlayPending = false
                    guard stillShared(), view.url == address else { throw CaptureError.changed }
                    guard view.bounds.size == size else { throw CaptureError.changed }
                    if valid as? Bool != true {
                        if attempt == 0 { continue }
                        throw CaptureError.unstable
                    }
                }
                guard view.bounds.size == size else { throw CaptureError.changed }
                guard let encoded = jpeg(image, maxWidth: 1280) else { throw CaptureError.unavailable }
                let page = BrowserPageMetadata(url: address, title: view.title, shared: true)
                var payload: [String: Any] = [
                    "mediaType": "image/jpeg", "data": encoded.data.base64EncodedString(),
                    "width": encoded.width, "height": encoded.height, "size": encoded.data.count,
                    "site": grant, "url": page.url, "title": page.title,
                ]
                if let annotations { payload["annotations"] = annotations }
                return payload
            } catch {
                if overlayPending {
                    _ = try? await view.callAsyncJavaScript("return globalThis.cobunAnnotate(false)",
                                                            contentWorld: world)
                }
                guard stillShared(), view.url == address else { throw CaptureError.changed }
                throw error as? CaptureError ?? .unavailable
            }
        }
        throw CaptureError.unstable
    }

    @MainActor
    static func jpeg(_ image: NSImage, maxWidth: CGFloat) -> (data: Data, width: Int, height: Int)? {
        let size = image.size
        guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0,
              maxWidth.isFinite, maxWidth >= 1 else { return nil }
        var scale = min(1, min(4096, maxWidth) / size.width, 4096 / size.height)
        while scale > 0 {
            let width = max(1, Int((size.width * scale).rounded()))
            let height = max(1, Int((size.height * scale).rounded()))
            guard let rep = NSBitmapImageRep(
                bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
                bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
            ), let context = NSGraphicsContext(bitmapImageRep: rep) else { return nil }
            let bounds = NSRect(x: 0, y: 0, width: width, height: height)
            rep.size = bounds.size
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = context
            context.imageInterpolation = .high
            NSColor.white.setFill()
            bounds.fill()
            image.draw(in: bounds)
            NSGraphicsContext.restoreGraphicsState()
            for quality in [0.78, 0.55] {
                guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: quality])
                else { return nil }
                if data.count <= byteLimit { return (data, width, height) }
                // Preserve as much detail as the measured compressed size allows.
                if quality == 0.55 {
                    scale *= min(0.85, sqrt(Double(byteLimit) / Double(data.count)))
                }
            }
            if width == 1 && height == 1 { break }
        }
        return nil
    }
}
