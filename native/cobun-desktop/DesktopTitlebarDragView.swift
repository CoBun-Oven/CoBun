import AppKit

@MainActor
final class DesktopTitlebarDragView: NSView {
    static let baseHeaderHeight: CGFloat = 54
    private var enabled = false
    private var blocked = false
    private var noDragRects: [CGRect] = []
    var pageZoom: () -> CGFloat = { 1.0 }

    var onWorkbenchDoubleClick: (() -> Void)?
    private var panel: Range<CGFloat>?
    private var secondPress: NSEvent?

    override var mouseDownCanMoveWindow: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    func update(blocked: Bool, rects: [CGRect], panel: Range<CGFloat>? = nil) {
        self.panel = panel
        self.enabled = true
        if blocked { secondPress = nil }
        self.blocked = blocked
        self.noDragRects = rects
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard enabled, !blocked, !isHidden else { return nil }
        let local = convert(point, from: superview)
        guard bounds.contains(local) else { return nil }
        // Window controls use native points, independent of web page zoom.
        if let window {
            for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                guard let button = window.standardWindowButton(kind), !button.isHiddenOrHasHiddenAncestor else { continue }
                let rect = convert(button.bounds, from: button)
                if rect.insetBy(dx: -2, dy: -2).contains(local) { return nil }
            }
        }
        let scale = max(pageZoom(), 0.25)
        let cssX = local.x / scale
        let cssY = (bounds.height - local.y) / scale
        if cssY < 0 || cssY > Self.baseHeaderHeight { return nil }
        let cssPoint = CGPoint(x: cssX, y: cssY)
        if noDragRects.contains(where: { $0.insetBy(dx: -2, dy: -2).contains(cssPoint) }) {
            return nil
        }
        return self
    }

    override func mouseDown(with event: NSEvent) {
        // A quick re-grab can begin as the second click. Only a stationary
        // release is a double click. Never delay the ordinary drag path.
        secondPress = event.clickCount == 2 ? event : nil
        if secondPress == nil { window?.performDrag(with: event) }
    }

    override func mouseDragged(with event: NSEvent) {
        guard let down = secondPress else { return }
        let start = down.locationInWindow, point = event.locationInWindow
        guard hypot(point.x - start.x, point.y - start.y) >= 2 else { return }
        secondPress = nil
        window?.performDrag(with: down)
    }

    override func mouseUp(with event: NSEvent) {
        guard secondPress != nil, let window else { return }
        secondPress = nil
        let x = convert(event.locationInWindow, from: nil).x / max(pageZoom(), 0.25)
        if panel?.contains(x) == true, let onWorkbenchDoubleClick {
            onWorkbenchDoubleClick()
            return
        }
        let action = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick")
        if action == "Minimize" {
            window.performMiniaturize(nil)
        } else if action != "None" {
            window.performZoom(nil)
        }
    }
}
