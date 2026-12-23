import AppKit

// Hidden test window. Record drag handoffs locally, never dispatch system input.
@MainActor
private final class TestWindow: NSWindow {
    var drags: [NSEvent] = []
    var doubleClicks = 0
    override func performDrag(with event: NSEvent) { drags.append(event) }
    override func performZoom(_ sender: Any?) { doubleClicks += 1 }
    override func performMiniaturize(_ sender: Any?) { doubleClicks += 1 }
}

@main
struct DesktopTitlebarDragTests {
    @MainActor static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let window = TestWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 640),
                                styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                                backing: .buffered, defer: false)
        let root = window.contentView!
        let bar = DesktopTitlebarDragView(frame: NSRect(x: 0, y: 586, width: 1000, height: 54))
        root.addSubview(bar)
        func hit(_ x: CGFloat, _ y: CGFloat) -> Bool {
            bar.hitTest(NSPoint(x: x, y: root.bounds.height - y)) === bar
        }
        precondition(!hit(100, 20))
        bar.update(blocked: false, rects: [CGRect(x: 200, y: 10, width: 30, height: 30)])
        precondition(hit(10, 4) && hit(110, 25) && !hit(215, 25) && hit(237, 25))
        precondition(!hit(300, 58) && bar.acceptsFirstMouse(for: nil))
        for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            let button = window.standardWindowButton(kind)!
            let rect = root.convert(button.bounds, from: button)
            precondition(bar.hitTest(NSPoint(x: rect.midX, y: rect.midY)) == nil)
        }
        bar.pageZoom = { 1.5 }
        bar.frame = NSRect(x: 0, y: 559, width: 1000, height: 81)
        precondition(hit(215, 25) && !hit(320, 32) && hit(350, 32))
        bar.update(blocked: true, rects: [])
        precondition(!hit(400, 20))
        bar.update(blocked: false, rects: [])
        func event(_ type: NSEvent.EventType, _ count: Int, _ dx: CGFloat = 0) -> NSEvent {
            NSEvent.mouseEvent(with: type, location: NSPoint(x: 400 + dx, y: 620), modifierFlags: [],
                              timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 1,
                              clickCount: count, pressure: 1)!
        }
        let first = event(.leftMouseDown, 1)
        bar.mouseDown(with: first)
        precondition(window.drags.count == 1 && window.drags[0] === first)
        let second = event(.leftMouseDown, 2)
        bar.mouseDown(with: second)
        precondition(window.doubleClicks == 0)
        bar.mouseDragged(with: event(.leftMouseDragged, 2, 3))
        bar.mouseDragged(with: event(.leftMouseDragged, 2, 10))
        bar.mouseUp(with: event(.leftMouseUp, 2, 10))
        precondition(window.drags.count == 2 && window.drags.last === second && window.doubleClicks == 0)
        bar.mouseDown(with: event(.leftMouseDown, 2))
        bar.mouseUp(with: event(.leftMouseUp, 2))
        let disabled = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") == "None"
        precondition(window.doubleClicks == (disabled ? 0 : 1) && !window.isVisible)
        var toggles = 0
        bar.onWorkbenchDoubleClick = { toggles += 1 }
        bar.update(blocked: false, rects: [], panel: 300..<640)
        bar.mouseDown(with: event(.leftMouseDown, 2, 120))
        bar.mouseUp(with: event(.leftMouseUp, 2, 120))
        precondition(toggles == 1 && window.doubleClicks == (disabled ? 0 : 1))
        bar.mouseDown(with: event(.leftMouseDown, 2, 120))
        bar.mouseDragged(with: event(.leftMouseDragged, 2, 130))
        bar.mouseUp(with: event(.leftMouseUp, 2, 130))
        precondition(toggles == 1 && window.drags.count == 3)
        print("Title bar hit tests, zoom, first press, repeated drag and double click passed")
    }
}
