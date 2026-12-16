import AppKit
import QuartzCore

/// The workspace owns selection. AppKit owns positioning and local order. Native controls can only request an existing tab.
@MainActor
final class DeskRail: NSObject {
    struct State: Decodable, Equatable {
        struct Tab: Decodable, Equatable {
            let id: String
            let label: String
            let badge: String?

            var marker: String? {
                guard let badge, (1...3).contains(badge.utf8.count),
                      badge == "•" || badge.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
                return badge
            }
        }
        let visible: Bool
        let active: String
        let open: Bool?
        let tabs: [Tab]
        let dark: Bool?
        let language: String?
    }

    nonisolated private static let symbols = [
        "files": "folder", "run": "play.circle", "changes": "doc",
        "terminal": "terminal", "context": "square.stack.3d.up", "artifacts": "shippingbox",
        "browser": "safari"
    ]
    nonisolated private static let width: CGFloat = 46
    nonisolated private static let stride: CGFloat = 38

    /// Keep the relative order of unavailable modules when moving a visible one.
    struct Layout: Codable, Equatable {
        var order: [String] = []
        var detached: [String] = []

        func stack(_ ids: [String]) -> Stack {
            let sorted = order.filter(ids.contains) + ids.filter { !order.contains($0) }
            var main = sorted.filter { !detached.contains($0) }
            var separate = detached.filter(ids.contains)
            if main.isEmpty && !separate.isEmpty { main.append(separate.removeFirst()) }
            return Stack(main: main, separate: separate)
        }

        mutating func commit(_ id: String, in stack: Stack, ids: [String]) {
            guard stack.ids.contains(id) else { return }
            order += ids.filter { !order.contains($0) }
            detached.removeAll { $0 == id }
            if let index = stack.separate.firstIndex(of: id) {
                let next = stack.separate.dropFirst(index + 1).first
                detached.insert(id, at: next.flatMap { detached.firstIndex(of: $0) } ?? detached.endIndex)
            } else if let index = stack.main.firstIndex(of: id) {
                let next = stack.main.dropFirst(index + 1).first
                order.removeAll { $0 == id }
                order.insert(id, at: next.flatMap { order.firstIndex(of: $0) } ?? order.endIndex)
            }
        }

        static func load(_ data: Data?) -> Self {
            // Migrate the freeform preview by reading only its top-to-bottom order.
            struct Legacy: Decodable { let order: [String]; let floating: [String: NSPoint] }
            guard let data else { return Self() }
            let decoder = JSONDecoder()
            let value: Self
            if let saved = try? decoder.decode(Self.self, from: data) {
                value = saved
            } else if let old = try? decoder.decode(Legacy.self, from: data) {
                let ids = old.floating.sorted { a, b in
                    a.value.y == b.value.y ? a.key < b.key : a.value.y > b.value.y
                }.map(\.key)
                value = Self(order: old.order, detached: ids)
            } else { return Self() }
            guard [value.order, value.detached].allSatisfy({ ids in
                Set(ids).count == ids.count && ids.allSatisfy { DeskRail.symbols[$0] != nil }
            }) else { return Self() }
            return value
        }
    }

    /// All positions are measured down from the same top edge. A drag edits a copy.
    struct Stack: Equatable {
        var main: [String] = []
        var separate: [String] = []
        var ids: [String] { main + separate }
        var bodyHeight: CGFloat { 8 + CGFloat(main.count) * stride }
        var height: CGFloat { bodyHeight + CGFloat(separate.count) * Self.pitch }
        static let pitch: CGFloat = 54

        func center(_ id: String) -> CGFloat {
            if let index = main.firstIndex(of: id) { return 23 + CGFloat(index) * stride }
            return bodyHeight + 31 + CGFloat(separate.firstIndex(of: id) ?? 0) * Self.pitch
        }

        func moving(_ id: String, dx: CGFloat, dy: CGFloat, wasSeparate: Bool) -> Self {
            guard ids.contains(id) else { return self }
            var result = self
            result.main.removeAll { $0 == id }
            result.separate.removeAll { $0 == id }
            let y = center(id) + dy
            // A small dead band keeps the stack steady when the pointer grazes the seam.
            let joinThreshold: CGFloat = separate.contains(id) ? 8 : 32
            let splitThreshold: CGFloat = separate.contains(id) ? 20 : 55
            let split = abs(dx) > (wasSeparate ? 29 : 43)
                || y > result.bodyHeight + (wasSeparate ? joinThreshold : splitThreshold)
            if split && !result.main.isEmpty {
                let slot = Int(((y - result.bodyHeight - 31) / Self.pitch).rounded())
                result.separate.insert(id, at: max(0, min(slot, result.separate.count)))
            } else {
                let slot = Int(((y - 23) / stride).rounded())
                result.main.insert(id, at: max(0, min(slot, result.main.count)))
            }
            return result
        }
    }

    private var layout = Layout()
    private let layoutKey = "CoBunTaskRailLayout"
    private var stack = Stack()
    private var preview: Stack?
    private var dragging: String?
    private var inset = false
    private var escapeMonitor: Any?
    var pageZoom: () -> CGFloat = { 1 }
    var detail: [String: Any] {
        ["external": external, "inset": inset ? 58 / max(0.25, pageZoom()) : 0, "order": stack.ids]
    }

    private weak var host: NSWindow?
    private var state: State?
    private var panel: RailPanel?
    private var transitioning = false
    private var external = false
    enum Action: Equatable {
        case layout, select(String), toggleFocus(String)
    }
    var onChange: ((Action) -> Void)?

    // Only a possible close must wait. Opening and switching respond to the first click.
    struct Clicks {
        private var last: String?
        mutating func action(_ id: String, count: Int, selected: Bool) -> Action? {
            if count.isMultiple(of: 2), last == id {
                last = nil
                return .toggleFocus(id)
            }
            last = count.isMultiple(of: 2) ? nil : id
            return selected ? nil : .select(id)
        }
    }
    private var clicks = Clicks()
    private var pendingClose: DispatchWorkItem?

    private func cancelClick() {
        pendingClose?.cancel()
        pendingClose = nil
        clicks = Clicks()
    }

    static func parse(_ body: [String: Any]) -> State? {
        guard let raw = body["tabs"] as? [Any], (1...symbols.count).contains(raw.count),
              JSONSerialization.isValidJSONObject(body),
              let data = try? JSONSerialization.data(withJSONObject: body),
              let state = try? JSONDecoder().decode(State.self, from: data), state.visible,
              Set(state.tabs.map(\.id)).count == raw.count,
              state.tabs.contains(where: { $0.id == state.active }),
              state.tabs.allSatisfy({ tab in
                  symbols[tab.id] != nil && (1...80).contains(tab.label.count)
                      && !tab.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                      && tab.label.rangeOfCharacter(from: .controlCharacters) == nil
              }) else { return nil }
        return state
    }

    static func placement(host: NSRect, visible: NSRect, count: Int, focused: Bool, fullScreen: Bool, detached: Int = 0) -> NSRect? {
        guard focused, !fullScreen, (1...symbols.count).contains(count), (0..<count).contains(detached) else { return nil }
        let height = CGFloat(count - detached) * stride + 8 + CGFloat(detached) * Stack.pitch
        let frame = NSRect(x: host.maxX + 8, y: host.maxY - min(58, host.height - height - 8) - height, width: width, height: height)
        guard host.height >= height + 16, visible.insetBy(dx: 4, dy: 0).contains(frame) else { return nil }
        return frame
    }

    func zoomChanged() {
        if inset { onChange?(.layout) }
    }

    func observe(_ window: NSWindow) {
        host = window
        layout = Layout.load(UserDefaults.standard.data(forKey: layoutKey))
        let center = NotificationCenter.default
        for name in [NSWindow.didMoveNotification, NSWindow.didResizeNotification,
                     NSWindow.didChangeScreenNotification, NSWindow.didBecomeKeyNotification,
                     NSWindow.didResignKeyNotification, NSWindow.didMiniaturizeNotification,
                     NSWindow.didDeminiaturizeNotification, NSWindow.willCloseNotification,
                     NSWindow.willEnterFullScreenNotification, NSWindow.willExitFullScreenNotification,
                     NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification] {
            center.addObserver(self, selector: #selector(changed), name: name, object: window)
        }
        for name in [NSApplication.didChangeScreenParametersNotification,
                     NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
            center.addObserver(self, selector: #selector(changed), name: name, object: NSApp)
        }
    }

    @objc private func changed(_ note: Notification) {
        switch note.name {
        case NSWindow.willEnterFullScreenNotification, NSWindow.willExitFullScreenNotification:
            transitioning = true
        case NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification:
            transitioning = false
        case NSWindow.willCloseNotification, NSWindow.didResignKeyNotification, NSApplication.didResignActiveNotification:
            hide()
            return
        default: break
        }
        refresh()
    }

    func update(_ body: [String: Any]) -> Bool {
        let next = Self.parse(body)
        if next != state {
            if state?.active != next?.active || state?.open != next?.open {
                pendingClose?.cancel()
                pendingClose = nil
            }
            state = next
            if let dragging, next?.tabs.contains(where: { $0.id == dragging }) != true { cancelDrag() }
        }
        refresh()
        return external
    }

    private func refresh(animated: Bool = false) {
        guard let host, let state, let screen = host.screen, NSApp.isActive, host.isKeyWindow,
              host.isVisible, !host.isMiniaturized, !transitioning else { hide(); return }
        let current = layout.stack(state.tabs.map(\.id))
        if stack != current { cancelDrag() }
        let visible = screen.visibleFrame
        let outside = Self.placement(host: host.frame, visible: visible, count: current.ids.count, focused: true,
                                     fullScreen: host.styleMask.contains(.fullScreen), detached: current.separate.count)
        let inner = Self.placement(host: host.frame.offsetBy(dx: -60, dy: 0), visible: visible,
                                   count: current.ids.count, focused: true, fullScreen: false, detached: current.separate.count)
        guard let frame = outside ?? inner else { hide(); return }
        let changed = !external || inset != (outside == nil) || stack != current
        inset = outside == nil
        stack = current
        let rail = panel ?? RailPanel()
        panel = rail
        rail.configure(state, target: self)
        rail.place(frame, stack: preview ?? stack, lifted: dragging, animated: animated)
        if rail.parent !== host { host.addChildWindow(rail, ordered: .above) }
        guard rail.isVisible else { hide(); return }
        external = true
        if changed { onChange?(.layout) }
    }

    private func saveLayout() {
        if let data = try? JSONEncoder().encode(layout) { UserDefaults.standard.set(data, forKey: layoutKey) }
        refresh(animated: true)
    }

    private func clearDrag() {
        if let escapeMonitor { NSEvent.removeMonitor(escapeMonitor) }
        escapeMonitor = nil
        dragging = nil
        preview = nil
    }

    private func cancelDrag() {
        guard dragging != nil else { return }
        clearDrag()
        panel?.arrange(stack, animated: true)
    }

    private func drag(_ id: String, dx: CGFloat, dy: CGFloat, done: Bool) {
        guard let panel, external, host?.isKeyWindow == true, stack.ids.contains(id) else {
            cancelDrag()
            return
        }
        if dragging == nil {
            guard !done else { return }
            cancelClick()
            dragging = id
            escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                guard event.keyCode == 53 else { return event }
                self?.cancelDrag()
                return nil
            }
        }
        guard dragging == id else { return }
        let previous = preview ?? stack
        let next = stack.moving(id, dx: dx, dy: dy, wasSeparate: !previous.main.contains(id))
        if done {
            clearDrag()
            if next != stack {
                layout.commit(id, in: next, ids: stack.ids)
                saveLayout()
            } else { panel.arrange(stack, animated: true) }
            return
        }
        // Only the drop destination snaps to the column. Keep the grab offset even across groups.
        panel.follow(id, center: NSPoint(x: panel.frame.midX + dx, y: panel.frame.maxY - stack.center(id) - dy))
        var visible = next
        if abs(dx) > DeskRail.width / 2 { visible.separate.removeAll { $0 == id } }
        if preview != visible {
            preview = visible
            panel.arrange(visible, lifted: id, animated: true)
        }
    }

    @objc private func restore(_ item: NSMenuItem) {
        if let id = item.representedObject as? String { layout.detached.removeAll { $0 == id } }
        else { layout = Layout() }
        saveLayout()
    }

    @objc private func select(_ sender: NSButton) {
        guard external, host?.isKeyWindow == true, let id = sender.identifier?.rawValue,
              let state, state.tabs.contains(where: { $0.id == id }) else { return }
        (sender as? ModuleButton)?.feedback(press: false)
        sender.state = state.open != false && state.active == id ? .on : .off
        cancelClick()
        onChange?(.select(id))
    }

    private func click(_ id: String, count: Int) {
        guard external, host?.isKeyWindow == true, let state,
              state.tabs.contains(where: { $0.id == id }) else { return }
        pendingClose?.cancel()
        pendingClose = nil
        if let action = clicks.action(id, count: count, selected: state.open != false && state.active == id) {
            onChange?(action)
            return
        }
        let close = DispatchWorkItem { [weak self] in
            guard let self, external, self.state?.active == id, self.state?.open != false else { return }
            cancelClick()
            onChange?(.select(id))
        }
        pendingClose = close
        DispatchQueue.main.asyncAfter(deadline: .now() + NSEvent.doubleClickInterval, execute: close)
    }

    private func hide() {
        cancelClick()
        cancelDrag()
        panel?.dismiss()
        inset = false
        if external {
            external = false
            onChange?(.layout)
        }
    }

    func reset() {
        state = nil
        hide()
        panel = nil
    }

    func stop() {
        NotificationCenter.default.removeObserver(self)
        onChange = nil
        reset()
        host = nil
    }

    private static let idle = NSColor(name: nil) { appearance in
        NSColor(white: appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? 0.83 : 0.2, alpha: 1)
    }

    private static let pressedInk = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 0.39, green: 0.74, blue: 0.66, alpha: 1)
            : NSColor(srgbRed: 0.08, green: 0.31, blue: 0.27, alpha: 1)
    }

    private static let accent = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 86 / 255, green: 172 / 255, blue: 1, alpha: 1)
            : NSColor(srgbRed: 241 / 255, green: 61 / 255, blue: 71 / 255, alpha: 1)
    }

    private static let contact = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 0.39, green: 0.90, blue: 0.79, alpha: 1)
            : NSColor(srgbRed: 0.05, green: 0.51, blue: 0.44, alpha: 1)
    }

    /// Draw badges inside the button so they never intercept module selection.
    // File outline and both edit marks remain legible at the rail's 16 pt optical size.
    private static let diffIcon: NSImage = {
        let image = NSImage(size: NSSize(width: 16, height: 16), flipped: true) { _ in
            NSColor.black.setStroke()
            let path = NSBezierPath()
            path.lineWidth = 1.35
            path.lineCapStyle = .round
            path.lineJoinStyle = .round
            path.move(to: NSPoint(x: 4, y: 1))
            path.line(to: NSPoint(x: 10, y: 1))
            path.line(to: NSPoint(x: 13.5, y: 4.5))
            path.line(to: NSPoint(x: 13.5, y: 13.5))
            path.curve(to: NSPoint(x: 12, y: 15), controlPoint1: NSPoint(x: 13.5, y: 14.4),
                       controlPoint2: NSPoint(x: 12.9, y: 15))
            path.line(to: NSPoint(x: 4, y: 15))
            path.curve(to: NSPoint(x: 2.5, y: 13.5), controlPoint1: NSPoint(x: 3.1, y: 15),
                       controlPoint2: NSPoint(x: 2.5, y: 14.4))
            path.line(to: NSPoint(x: 2.5, y: 2.5))
            path.curve(to: NSPoint(x: 4, y: 1), controlPoint1: NSPoint(x: 2.5, y: 1.6),
                       controlPoint2: NSPoint(x: 3.1, y: 1))
            path.close()
            path.move(to: NSPoint(x: 5.5, y: 6.5))
            path.line(to: NSPoint(x: 10.5, y: 6.5))
            path.move(to: NSPoint(x: 8, y: 4))
            path.line(to: NSPoint(x: 8, y: 9))
            path.move(to: NSPoint(x: 5.5, y: 11.5))
            path.line(to: NSPoint(x: 10.5, y: 11.5))
            path.stroke()
            return true
        }
        image.isTemplate = true
        return image
    }()

    private final class Glyph: NSImageView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }

    private final class ModuleButton: NSButton {
        // Only the glyph moves. Keep the badge, hit target and detached disc fixed.
        private let glyph = Glyph(frame: NSRect(x: 0, y: 0, width: 24, height: 24))

        func installGlyph() {
            glyph.wantsLayer = true
            glyph.imageScaling = .scaleNone
            glyph.setAccessibilityElement(false)
            glyph.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
            addSubview(glyph)
        }

        override func layout() {
            super.layout()
            glyph.setFrameOrigin(NSPoint(x: bounds.midX - 12, y: bounds.midY - 12))
        }

        func feedback(press: Bool) {
            guard let layer = glyph.layer else { return }
            let key = "railPress"
            let from = layer.presentation()?.transform.m11 ?? 1
            layer.removeAnimation(forKey: key)
            guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
            // AppKit can pin a backing layer to a corner. Scale around the optical center.
            func centered(_ scale: CGFloat) -> NSValue {
                var transform = CATransform3DMakeScale(scale, scale, 1)
                transform.m41 = (0.5 - layer.anchorPoint.x) * layer.bounds.width * (1 - scale)
                transform.m42 = (0.5 - layer.anchorPoint.y) * layer.bounds.height * (1 - scale)
                return NSValue(caTransform3D: transform)
            }
            let animation = CAKeyframeAnimation(keyPath: "transform")
            if press {
                animation.values = [from, 0.81].map(centered)
                animation.duration = 0.075
                animation.fillMode = .forwards
                animation.isRemovedOnCompletion = false
            } else {
                // Even a down/up within a single display frame has a visible release.
                animation.values = [min(from, 0.83), 1.115, 1].map(centered)
                animation.keyTimes = [0, 0.48, 1]
                animation.duration = 0.245
            }
            animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
            layer.add(animation, forKey: key)
        }

        override var mouseDownCanMoveWindow: Bool { false }

        private var start: NSPoint?
        private var moved = false

        override func mouseDown(with event: NSEvent) {
            if event.clickCount.isMultiple(of: 2), let controller = target as? DeskRail {
                controller.pendingClose?.cancel()
                controller.pendingClose = nil
            }
            start = window?.convertPoint(toScreen: event.locationInWindow)
            moved = false
            updateSymbol()
            feedback(press: true)
        }

        override func mouseDragged(with event: NSEvent) {
            guard let start, let point = window?.convertPoint(toScreen: event.locationInWindow),
                  let controller = target as? DeskRail, let id = identifier?.rawValue else { return }
            let dx = point.x - start.x, dy = start.y - point.y
            if moved && controller.dragging != id { return }
            guard moved || hypot(dx, dy) >= 5 else { return }
            if !moved { glyph.layer?.removeAnimation(forKey: "railPress") }
            moved = true
            controller.drag(id, dx: dx, dy: dy, done: false)
        }

        override func mouseUp(with event: NSEvent) {
            defer {
                if start != nil && !moved { feedback(press: false) }
                start = nil
                moved = false
                updateSymbol()
            }
            guard let start, let point = window?.convertPoint(toScreen: event.locationInWindow),
                  let controller = target as? DeskRail, let id = identifier?.rawValue else { return }
            if moved { controller.drag(id, dx: point.x - start.x, dy: start.y - point.y, done: true) }
            else if bounds.contains(convert(event.locationInWindow, from: nil)) { controller.click(id, count: event.clickCount) }
        }

        override func menu(for event: NSEvent) -> NSMenu? {
            guard let controller = target as? DeskRail, let id = identifier?.rawValue else { return nil }
            let menu = NSMenu()
            let language = controller.state?.language
            func label(_ en: String, _ zh: String, _ tw: String) -> String {
                language == "zh-TW" ? tw : language == "zh-CN" ? zh : en
            }
            func add(_ title: String, _ value: String?) {
                let item = menu.addItem(withTitle: title, action: #selector(DeskRail.restore(_:)), keyEquivalent: "")
                item.representedObject = value
                item.target = controller
            }
            if controller.layout.detached.contains(id) { add(label("Return to toolbar", "放回工具栏", "放回工具列"), id) }
            add(label("Reset toolbar", "恢复默认排列", "恢復預設排列"), nil)
            return menu
        }

        var separate = false { didSet { if oldValue != separate { needsDisplay = true } } }

        var marker: String? { didSet { needsDisplay = true } }

        private var hovering = false {
            didSet { if hovering != oldValue { updateSymbol(animated: true) } }
        }
        var carried = false

        func updateSymbol(animated: Bool = false) {
            let pressed = start != nil && !moved
            let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
            let tint: NSColor
            if pressed {
                tint = DeskRail.pressedInk
            } else if carried || (hovering && state != .on) {
                tint = DeskRail.contact
            } else {
                tint = state == .on ? DeskRail.accent : DeskRail.idle
            }
            if pressed { glyph.layer?.removeAnimation(forKey: "symbolTint") }
            if animated && !reduceMotion && contentTintColor != tint {
                let fade = CATransition()
                fade.type = .fade
                fade.duration = 0.12
                glyph.layer?.add(fade, forKey: "symbolTint")
            }
            contentTintColor = tint
            glyph.image = image
            glyph.contentTintColor = tint
            glyph.symbolConfiguration = .init(pointSize: 14, weight: state == .on ? .semibold : .medium)
            needsDisplay = true
        }

        private var hoverArea: NSTrackingArea?

        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            if let hoverArea { removeTrackingArea(hoverArea) }
            let area = NSTrackingArea(rect: .zero, options: [.activeInActiveApp, .mouseEnteredAndExited, .inVisibleRect],
                                      owner: self, userInfo: nil)
            addTrackingArea(area)
            hoverArea = area
            syncHover()
        }

        func syncHover() {
            hovering = window.map { bounds.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false
        }

        func clearInteraction() {
            glyph.layer?.removeAnimation(forKey: "railPress")
            start = nil
            moved = false
            hovering = false
            updateSymbol()
        }

        override func mouseEntered(with event: NSEvent) { hovering = true }
        override func mouseExited(with event: NSEvent) { hovering = false }

        override func draw(_ dirtyRect: NSRect) {
            // A detached module paints its own disc, so the two can never reorder independently.
            if separate { DeskRail.drawCapsule(bounds) }
            // The image view draws the symbol independently of the button cell.
            guard let marker else { return }
            let icon = NSRect(x: bounds.midX - 18, y: bounds.midY - 18, width: 36, height: 36)
            let dot = marker == "•"
            let width = dot ? 6 : CGFloat(marker.count * 6 + 5)
            let height: CGFloat = dot ? 6 : 10
            let rect = NSRect(x: icon.maxX - width + 1, y: isFlipped ? icon.minY - 1 : icon.maxY - height + 1,
                              width: width, height: height)
            (dot ? NSColor.systemOrange : NSColor(srgbRed: 0.15, green: 0.42, blue: 0.37, alpha: 1)).setFill()
            NSBezierPath(roundedRect: rect, xRadius: height / 2, yRadius: height / 2).fill()
            guard !dot else { return }
            let text = NSAttributedString(string: marker, attributes: [
                .font: NSFont.monospacedDigitSystemFont(ofSize: 8, weight: .semibold),
                .foregroundColor: NSColor.white
            ])
            text.draw(at: NSPoint(x: rect.midX - text.size().width / 2, y: rect.midY - text.size().height / 2))
        }
    }

    private static func drawCapsule(_ bounds: NSRect) {
        let base = NSColor.windowBackgroundColor
        let fill = base.blended(withFraction: 0.4, of: .controlBackgroundColor) ?? base
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.25, dy: 0.25), xRadius: width / 2, yRadius: width / 2)
        fill.withAlphaComponent(0.97).setFill()
        path.fill()
        NSColor.labelColor.withAlphaComponent(0.12).setStroke()
        path.lineWidth = 0.5
        path.stroke()
    }

    /// The rail stays anchored. A temporary, click-through child carries the module outside its bounds.
    final class RailPanel: NSPanel {
        private final class Canvas: NSView {
            override var isFlipped: Bool { true }
        }
        override var canBecomeKey: Bool { false }
        override var canBecomeMain: Bool { false }
        private let canvas = Canvas()
        private let capsule = Backdrop()
        private var flight: (id: String, ball: RailPanel)?
        private var settling = false
        private var buttons: [String: ModuleButton] = [:]
        private var snapshot: State?
        private var revision = 0

        init() {
            super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                       backing: .buffered, defer: false)
            isOpaque = false
            hasShadow = false
            backgroundColor = .clear
            isExcludedFromWindowsMenu = true
            isMovable = false
            collectionBehavior = [.transient, .ignoresCycle]
            canvas.wantsLayer = true
            contentView = canvas
            canvas.addSubview(capsule)
        }

        /// The same radius makes a single tool a disc and the main group a capsule.
        private final class Backdrop: NSView {
            override func draw(_ dirtyRect: NSRect) { DeskRail.drawCapsule(bounds) }
        }

        func dismiss() {
            revision += 1
            endFlight()
            for button in buttons.values { button.clearInteraction() }
            orderOut(nil)
            parent?.removeChildWindow(self)
        }

        func place(_ rect: NSRect, stack: Stack, lifted: String? = nil, animated: Bool = false) {
            let height = animated ? max(frame.height, stack.height) : stack.height
            let target = NSRect(x: rect.minX, y: rect.maxY - height, width: DeskRail.width, height: height)
            if frame != target { setFrame(target, display: true) }
            arrange(stack, lifted: lifted, animated: animated)
        }

        func follow(_ id: String, center: NSPoint) {
            guard let button = buttons[id], let target = button.target as? DeskRail, let snapshot else { return }
            if settling || flight?.id != id { endFlight() }
            let origin = NSPoint(x: center.x - DeskRail.width / 2, y: center.y - DeskRail.width / 2)
            if let flight {
                flight.ball.setFrameOrigin(origin)
                return
            }
            let ball = RailPanel()
            ball.ignoresMouseEvents = true
            ball.configure(snapshot, target: target, only: id)
            ball.place(NSRect(origin: origin, size: NSSize(width: DeskRail.width, height: DeskRail.width)),
                       stack: Stack(main: [id]))
            flight = (id, ball)
            // The original control retains the mouse sequence, including mouseUp outside the rail.
            button.alphaValue = 0
            addChildWindow(ball, ordered: .above)
        }

        private func endFlight() {
            guard let flight else { return }
            buttons[flight.id]?.syncHover()
            buttons[flight.id]?.alphaValue = 1
            capsule.isHidden = false
            flight.ball.dismiss()
            self.flight = nil
            settling = false
        }

        func arrange(_ stack: Stack, lifted: String? = nil, animated: Bool = false) {
            revision += 1
            let token = revision
            let motion = animated && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
            if stack.height > frame.height {
                setFrame(NSRect(x: frame.minX, y: frame.maxY - stack.height, width: DeskRail.width,
                                height: stack.height), display: true)
            }
            // With one docked tool the main capsule is itself the disc being carried.
            capsule.isHidden = stack.main.count == 1 && stack.main.first == flight?.id
            let landing = lifted == nil && !settling ? flight : nil
            if landing != nil { settling = true }
            NSAnimationContext.runAnimationGroup { context in
                context.duration = motion ? 0.19 : 0
                context.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.85, 0.25, 1)
                let body = motion ? capsule.animator() : capsule
                body.frame = NSRect(x: 0, y: 0, width: DeskRail.width, height: stack.bodyHeight)
                for id in stack.ids {
                    guard let button = buttons[id] else { continue }
                    let separate = stack.separate.contains(id)
                    button.separate = separate
                    let size: CGFloat = separate ? DeskRail.width : 36
                    let view = motion && id != flight?.id && !button.frame.isEmpty ? button.animator() : button
                    view.frame = NSRect(x: (DeskRail.width - size) / 2, y: stack.center(id) - size / 2,
                                        width: size, height: size)
                }
                if let landing, motion, stack.ids.contains(landing.id) {
                    var target = landing.ball.frame
                    target.origin = NSPoint(x: frame.minX, y: frame.maxY - stack.center(landing.id) - target.height / 2)
                    landing.ball.animator().setFrame(target, display: true)
                }
            } completionHandler: { [weak self, weak ball = landing?.ball] in
                if let ball, self?.flight?.ball === ball { self?.endFlight() }
                guard let self, revision == token else { return }
                if lifted == nil && frame.height > stack.height {
                    setFrame(NSRect(x: frame.minX, y: frame.maxY - stack.height, width: DeskRail.width,
                                    height: stack.height), display: true)
                }
            }
        }

        func configure(_ state: State, target: DeskRail, only: String? = nil) {
            guard snapshot != state else { return }
            snapshot = state
            appearance = state.dark.flatMap { NSAppearance(named: $0 ? .darkAqua : .aqua) }
            for (id, button) in buttons where !state.tabs.contains(where: { $0.id == id }) {
                button.removeFromSuperview()
                buttons[id] = nil
            }
            if let flight { flight.ball.configure(state, target: target, only: flight.id) }
            for tab in state.tabs where only == nil || tab.id == only {
                let button = buttons[tab.id] ?? ModuleButton()
                if buttons[tab.id] == nil {
                    buttons[tab.id] = button
                    canvas.addSubview(button)
                    button.wantsLayer = true
                    button.identifier = NSUserInterfaceItemIdentifier(tab.id)
                    button.title = ""
                    button.imagePosition = .noImage
                    button.installGlyph()
                    button.isBordered = false
                    button.setButtonType(.pushOnPushOff)
                    button.target = target
                    button.action = #selector(DeskRail.select(_:))
                }
                button.image = tab.id == "changes" ? DeskRail.diffIcon :
                    NSImage(systemSymbolName: DeskRail.symbols[tab.id]!, accessibilityDescription: tab.label)
                button.carried = only == tab.id
                button.state = state.open != false && tab.id == state.active ? .on : .off
                button.updateSymbol()
                button.marker = tab.marker
                let label = tab.label + (tab.marker.map { " " + $0 } ?? "")
                let hint = state.language == "zh-CN" ? "双击放大或还原" :
                    state.language == "zh-TW" ? "按兩下放大或還原" : "Double-click to expand or restore"
                button.toolTip = label + " · " + hint
                button.setAccessibilityLabel(label)
            }
        }
    }
}
