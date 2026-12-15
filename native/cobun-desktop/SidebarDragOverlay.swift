import AppKit
import WebKit

/// Continues the leading edge of a dragged sidebar row past the WebView's clip.
@MainActor
final class SidebarDragOverlay: NSObject {
    private var panel: NSPanel?
    private var watchdog: Timer?

    func update(_ body: [String: Any], in web: WKWebView) {
        guard body["action"] as? String == "show",
              let host = web.window,
              let width = body["width"] as? Double, (0...44).contains(width), width > 0,
              let height = body["height"] as? Double, (16...60).contains(height),
              let top = body["top"] as? Double, top >= 0,
              (top + height) * web.pageZoom <= web.bounds.height,
              let rgb = body["color"] as? [Double], rgb.count == 3,
              rgb.allSatisfy({ (0...255).contains($0) }) else {
            hide()
            return
        }

        // At the window edge AppKit may replace WebKit's grabbing cursor with a resize arrow.
        if host.isKeyWindow && NSEvent.pressedMouseButtons & 1 != 0 { NSCursor.closedHand.set() }
        let zoom = web.pageZoom
        let radius = 8 * zoom
        let viewFrame = host.convertToScreen(web.convert(web.bounds, to: nil))
        // Overlap only the rounded corner, stopping before the title's 9px inset.
        let frame = host.backingAlignedRect(
            NSRect(x: viewFrame.minX - width * zoom, y: viewFrame.maxY - (top + height) * zoom,
                   width: width * zoom + radius, height: height * zoom),
            options: .alignAllEdgesNearest)
        let edge = panel ?? makePanel()
        edge.setFrame(frame, display: false)
        let layer = edge.contentView?.layer
        layer?.cornerRadius = radius
        layer?.backgroundColor = NSColor(srgbRed: rgb[0] / 255, green: rgb[1] / 255,
                                         blue: rgb[2] / 255, alpha: 1).cgColor
        if edge.parent !== host {
            host.addChildWindow(edge, ordered: .above)
            // A lost mouse-up or a stalled renderer must not leave a floating strip.
            watchdog = Timer.scheduledTimer(timeInterval: 0.1, target: self,
                                             selector: #selector(checkDrag), userInfo: nil, repeats: true)
        }
    }

    private func makePanel() -> NSPanel {
        let edge = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                           backing: .buffered, defer: false)
        edge.isOpaque = false
        edge.backgroundColor = .clear
        edge.hasShadow = false
        edge.ignoresMouseEvents = true
        edge.isExcludedFromWindowsMenu = true
        edge.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
        edge.contentView?.wantsLayer = true
        edge.contentView?.layer?.maskedCorners = [.layerMinXMinYCorner, .layerMinXMaxYCorner]
        panel = edge
        return edge
    }

    @objc private func checkDrag() {
        guard panel?.parent?.isKeyWindow == true, NSEvent.pressedMouseButtons & 1 != 0 else {
            hide()
            return
        }
        // WebKit stops sending geometry changes once the row reaches its travel limit.
        if NSCursor.current != .closedHand { NSCursor.closedHand.set() }
    }

    func hide() {
        watchdog?.invalidate()
        watchdog = nil
        guard let panel, let host = panel.parent else { return }
        panel.orderOut(nil)
        host.removeChildWindow(panel)
        if host.isKeyWindow && NSEvent.pressedMouseButtons & 1 == 0 { NSCursor.arrow.set() }
    }
}
