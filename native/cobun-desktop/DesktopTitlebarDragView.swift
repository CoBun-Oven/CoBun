import AppKit

@MainActor
final class DesktopTitlebarDragView: NSView {
    static let baseHeaderHeight: CGFloat = 54
    private var enabled = false
    private var blocked = false
    private var noDragRects: [CGRect] = []
    var pageZoom: () -> CGFloat = { 1.0 }
    weak var hoverTarget: NSView?
    private var hoverTrackingArea: NSTrackingArea?
    private var hoverClearedOnTrafficLights = false

    var onWorkbenchDoubleClick: (() -> Void)?
    private var panel: Range<CGFloat>?
    private var secondPress: NSEvent?

    override var mouseDownCanMoveWindow: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverTrackingArea {
            removeTrackingArea(hoverTrackingArea)
        }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        hoverTrackingArea = area
    }

    func update(blocked: Bool, rects: [CGRect], panel: Range<CGFloat>? = nil) {
        self.panel = panel
        self.enabled = true
        if blocked { secondPress = nil }
        self.blocked = blocked
        self.noDragRects = rects
    }

    private func isTrafficLightPoint(_ local: NSPoint) -> Bool {
        guard let window else { return false }
        // Window controls use native points, independent of web page zoom.
        for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            guard let button = window.standardWindowButton(kind), !button.isHiddenOrHasHiddenAncestor else { continue }
            let rect = convert(button.bounds, from: button)
            if rect.insetBy(dx: -2, dy: -2).contains(local) { return true }
        }
        return false
    }

    private func isNoDragPoint(_ local: NSPoint) -> Bool {
        let scale = max(pageZoom(), 0.25)
        let cssX = local.x / scale
        let cssY = (bounds.height - local.y) / scale
        if cssY < 0 || cssY > Self.baseHeaderHeight { return true }
        let cssPoint = CGPoint(x: cssX, y: cssY)
        return noDragRects.contains(where: { $0.insetBy(dx: -2, dy: -2).contains(cssPoint) })
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard enabled, !blocked, !isHidden else { return nil }
        let local = convert(point, from: superview)
        guard bounds.contains(local) else { return nil }
        if isTrafficLightPoint(local) || isNoDragPoint(local) { return nil }
        return self
    }

    func clearHover(timestamp: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        guard enabled, !isHidden, let target = hoverTarget, let window else { return }
        guard let synthetic = NSEvent.mouseEvent(
            with: .mouseMoved,
            location: NSPoint(x: -1, y: -1),
            modifierFlags: [],
            timestamp: timestamp,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 0,
            clickCount: 0,
            pressure: 0
        ) else { return }
        target.mouseMoved(with: synthetic)
    }

    private func forwardTitlebarHover(_ event: NSEvent) {
        guard enabled, !blocked, !isHidden, let target = hoverTarget else { return }
        let local = convert(event.locationInWindow, from: nil)
        guard bounds.contains(local) else { return }
        if isTrafficLightPoint(local) {
            // Traffic light controls sit above WKWebView and intercept pointer moves.
            // Push WebKit's cursor offscreen once so adjacent titlebar buttons drop :hover.
            if !hoverClearedOnTrafficLights {
                hoverClearedOnTrafficLights = true
                clearHover(timestamp: event.timestamp)
            }
            return
        }
        hoverClearedOnTrafficLights = false
        if isNoDragPoint(local) {
            // WKWebView owns no-drag cutouts and receives mouseMoved directly.
            return
        }
        // Empty titlebar drag area: hitTest returns self, so WKWebView never receives
        // pointer movement unless we forward a real mouseMoved event.
        if event.type == .mouseMoved {
            target.mouseMoved(with: event)
        } else if let window,
                  let moved = NSEvent.mouseEvent(
                      with: .mouseMoved,
                      location: event.locationInWindow,
                      modifierFlags: event.modifierFlags,
                      timestamp: event.timestamp,
                      windowNumber: window.windowNumber,
                      context: nil,
                      eventNumber: event.eventNumber,
                      clickCount: 0,
                      pressure: 0
                  ) {
            target.mouseMoved(with: moved)
        }
    }

    override func mouseEntered(with event: NSEvent) {
        forwardTitlebarHover(event)
    }

    override func mouseMoved(with event: NSEvent) {
        forwardTitlebarHover(event)
    }

    override func mouseExited(with event: NSEvent) {
        guard enabled, !blocked, !isHidden else { return }
        hoverClearedOnTrafficLights = false
        let local = convert(event.locationInWindow, from: nil)
        if bounds.contains(local) {
            if isTrafficLightPoint(local) {
                hoverClearedOnTrafficLights = true
                clearHover(timestamp: event.timestamp)
            }
            return
        }
        // Moving straight down enters WKWebView content below the titlebar, which
        // handles mouseMoved itself. Leaving the top/left/right edges exits the window.
        if local.y >= 0 || local.x < 0 || local.x >= bounds.width {
            clearHover(timestamp: event.timestamp)
        }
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
