import AppKit
import WebKit

@main
struct SidebarDragOverlayTests {
    @MainActor static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let host = NSWindow(contentRect: NSRect(x: -12000, y: -12000, width: 900, height: 700),
                            styleMask: [.borderless], backing: .buffered, defer: false)
        let web = WKWebView(frame: host.contentView!.bounds)
        host.contentView = web
        host.orderBack(nil)
        defer { host.orderOut(nil) }

        let overlay = SidebarDragOverlay()
        var body: [String: Any] = ["action": "show", "width": 26.0, "top": 120.0,
                                   "height": 28.0, "color": [213.0, 223.0, 217.0]]
        overlay.update(body, in: web)
        guard let panel = host.childWindows?.first else { fatalError("Missing drag surface") }
        precondition(panel.isVisible && panel.ignoresMouseEvents && !panel.canBecomeKey)
        precondition(panel.frame.minX == host.frame.minX - 26)
        precondition(panel.frame.maxY == host.frame.maxY - 120)
        precondition(panel.frame.height == 28 && panel.frame.maxX == host.frame.minX + 8)
        precondition(panel.contentView?.layer?.backgroundColor != nil)
        body["top"] = 200.0
        overlay.update(body, in: web)
        precondition(panel.frame.minX == host.frame.minX - 26 && panel.frame.maxY == host.frame.maxY - 200)
        body["top"] = 120.0
        web.pageZoom = 1.5
        body["width"] = 44.0
        overlay.update(body, in: web)
        precondition(host.childWindows?.count == 1 && panel.frame.minX == host.frame.minX - 66)
        precondition(panel.frame.maxY == host.frame.maxY - 180 && panel.frame.height == 42)
        overlay.update(["action": "hide"], in: web)
        precondition(panel.parent == nil && !panel.isVisible)

        for (key, value) in ["width": 45.0, "top": -10.0, "height": Double.nan, "color": [300.0]] as [String: Any] {
            var invalid = body
            invalid[key] = value
            overlay.update(invalid, in: web)
            precondition(panel.parent == nil && !panel.isVisible)
        }
        overlay.update(body, in: web)
        precondition(panel.isVisible)
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        precondition(panel.parent == nil && !panel.isVisible)
        print("Sidebar edge placement, zoom, input passthrough, bounds and cleanup passed")
    }
}
