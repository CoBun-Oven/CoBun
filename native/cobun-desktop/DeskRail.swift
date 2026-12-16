import AppKit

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
        "files": "folder", "run": "play.circle", "changes": "plusminus",
        "terminal": "terminal", "context": "square.stack.3d.up", "artifacts": "shippingbox",
        "browser": "globe"
    ]
    private static let width: CGFloat = 46
    private static let stride: CGFloat = 38

    /// Offsets are measured from the host's top right, in screen points.
    struct Layout: Codable, Equatable {
        var order: [String] = []
        var floating: [String: NSPoint] = [:]

        func sorted(_ ids: [String]) -> [String] {
            order.filter(ids.contains) + ids.filter { !order.contains($0) }
        }

        mutating func drop(_ id: String, ids: [String], before: String?, offset: NSPoint? = nil) {
            guard ids.contains(id) else { return }
            floating[id] = offset
            guard offset == nil, before != id else { return }
            // Keep temporarily unavailable modules, e.g. Outputs in an empty project.
            order += ids.filter { !order.contains($0) }
            order.removeAll { $0 == id }
            order.insert(id, at: before.flatMap { order.firstIndex(of: $0) } ?? order.endIndex)
        }

        static func load(_ data: Data?) -> Self {
            guard let data, let value = try? JSONDecoder().decode(Self.self, from: data),
                  Set(value.order).count == value.order.count,
                  (value.order + value.floating.keys).allSatisfy({ DeskRail.symbols[$0] != nil }),
                  value.floating.values.allSatisfy({ $0.x.isFinite && $0.y.isFinite }) else { return Self() }
            return value
        }
    }

    private var layout = Layout()
    private let layoutKey = "CoBunTaskRailLayout"
    private var singles: [String: RailPanel] = [:]
    private var ghost: RailPanel?
    private var dragging: String?
    private var docked: [String] = []
    private var inset = false
    private var dropFrame = NSRect.zero
    var pageZoom: () -> CGFloat = { 1 }
    var detail: [String: Any] {
        ["external": external, "inset": inset ? 58 / max(0.25, pageZoom()) : 0,
         "order": docked + layout.sorted(state?.tabs.map(\.id) ?? []).filter { !docked.contains($0) }]
    }

    static func floatingFrame(_ center: NSPoint, visible: NSRect, occupied: [NSRect]) -> NSRect? {
        let area = visible.insetBy(dx: 4, dy: 4)
        let x = max(area.minX, min(center.x - width / 2, area.maxX - width))
        let y = max(area.minY, min(center.y - width / 2, area.maxY - width))
        let start = NSRect(x: x, y: y, width: width, height: width)
        let choices = [start] + occupied.flatMap { rect in
            [NSRect(x: x, y: rect.maxY + 6, width: width, height: width),
             NSRect(x: x, y: rect.minY - 6 - width, width: width, height: width),
             NSRect(x: rect.minX - 6 - width, y: y, width: width, height: width),
             NSRect(x: rect.maxX + 6, y: y, width: width, height: width)]
        }
        func distance(_ r: NSRect) -> CGFloat { hypot(r.midX - center.x, r.midY - center.y) }
        return choices.filter { candidate in
            area.contains(candidate) && !occupied.contains { $0.insetBy(dx: -4, dy: -4).intersects(candidate) }
        }.min { distance($0) < distance($1) }
    }

    private weak var host: NSWindow?
    private var state: State?
    private var panel: RailPanel?
    private var transitioning = false
    private var external = false
    var onChange: ((Bool, String?) -> Void)?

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

    static func placement(host: NSRect, visible: NSRect, count: Int, focused: Bool, fullScreen: Bool) -> NSRect? {
        guard focused, !fullScreen, (1...symbols.count).contains(count) else { return nil }
        let height = CGFloat(count) * stride + 8
        let frame = NSRect(x: host.maxX + 8, y: host.maxY - min(58, host.height - height - 8) - height, width: width, height: height)
        guard host.height >= height + 16, visible.insetBy(dx: 4, dy: 0).contains(frame) else { return nil }
        return frame
    }

    func zoomChanged() {
        if inset { onChange?(external, nil) }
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
            state = next
            if let dragging, next?.tabs.contains(where: { $0.id == dragging }) != true { cancelDrag() }
        }
        refresh()
        return external
    }

    private func show(_ child: RailPanel, frame: NSRect, in host: NSWindow) {
        if child.frame != frame { child.setFrame(frame, display: true) }
        if child.parent !== host { host.addChildWindow(child, ordered: .above) }
    }

    private func refresh() {
        guard let host, let state, let screen = host.screen, NSApp.isActive, host.isKeyWindow,
              host.isVisible, !host.isMiniaturized, !transitioning else { hide(); return }
        let visible = screen.visibleFrame
        let ids = layout.sorted(state.tabs.map(\.id))
        let attached = ids.filter { layout.floating[$0] == nil }
        let count = max(1, attached.count)
        let outside = Self.placement(host: host.frame, visible: visible, count: count, focused: true,
                                     fullScreen: host.styleMask.contains(.fullScreen))
        let inner = Self.placement(host: host.frame.offsetBy(dx: -60, dy: 0), visible: visible,
                                   count: count, focused: true, fullScreen: false)
        guard let frame = outside ?? inner else { hide(); return }
        let changed = !external || inset != (outside == nil) || docked != attached
        inset = outside == nil
        docked = attached
        dropFrame = frame
        let rail = panel ?? RailPanel()
        panel = rail
        if attached.isEmpty { rail.dismiss() }
        else {
            rail.configure(state, target: self, ids: attached)
            show(rail, frame: frame, in: host)
        }
        var occupied = [frame]
        var kept: [String: RailPanel] = [:]
        for id in ids {
            guard let offset = layout.floating[id] else { continue }
            let center = NSPoint(x: host.frame.maxX + offset.x, y: host.frame.maxY + offset.y)
            guard let position = Self.floatingFrame(center, visible: visible, occupied: occupied) else {
                hide()
                return
            }
            occupied.append(position)
            let child = singles[id] ?? RailPanel()
            kept[id] = child
            singles[id] = child
            child.configure(state, target: self, ids: [id])
            show(child, frame: position, in: host)
        }
        for (id, child) in singles where kept[id] == nil { child.dismiss() }
        singles = kept
        guard (attached.isEmpty || rail.isVisible) && singles.values.allSatisfy(\.isVisible) else {
            hide()
            return
        }
        external = true
        if changed { onChange?(true, nil) }
    }

    private func saveLayout() {
        if let data = try? JSONEncoder().encode(layout) { UserDefaults.standard.set(data, forKey: layoutKey) }
        refresh()
    }

    private func cancelDrag() {
        ghost?.dismiss()
        ghost = nil
        dragging = nil
        panel?.mark(nil)
    }

    static func dropIndex(_ point: NSPoint, frame: NSRect, count: Int) -> Int? {
        guard frame.insetBy(dx: -17, dy: -22).contains(point) else { return nil }
        return max(0, min(count, Int(((frame.maxY - point.y - 4) / stride).rounded())))
    }

    private func drag(_ id: String, to point: NSPoint, done: Bool) {
        guard let host, let state, external, host.isKeyWindow, state.tabs.contains(where: { $0.id == id }) else {
            cancelDrag()
            return
        }
        let slot = Self.dropIndex(point, frame: dropFrame, count: docked.count)
        let dock = slot != nil
        if done {
            guard dragging == id else { return }
            cancelDrag()
            let offset = NSPoint(x: point.x - host.frame.maxX, y: point.y - host.frame.maxY)
            layout.drop(id, ids: state.tabs.map(\.id), before: slot.flatMap { $0 < docked.count ? docked[$0] : nil },
                        offset: dock ? nil : offset)
            saveLayout()
            return
        }
        if ghost == nil {
            let child = RailPanel()
            child.configure(state, target: self, ids: [id])
            child.ignoresMouseEvents = true
            child.alphaValue = 0.83
            ghost = child
            dragging = id
        }
        panel?.mark(slot)
        let frame = NSRect(x: point.x - Self.width / 2, y: point.y - Self.width / 2,
                           width: Self.width, height: Self.width)
        if let ghost { show(ghost, frame: frame, in: host) }
    }

    @objc private func restore(_ item: NSMenuItem) {
        if let id = item.representedObject as? String { layout.floating[id] = nil }
        else { layout = Layout() }
        saveLayout()
    }

    @objc private func select(_ sender: NSButton) {
        guard external, host?.isKeyWindow == true, let id = sender.identifier?.rawValue,
              let state, state.tabs.contains(where: { $0.id == id }) else { return }
        sender.state = state.open != false && state.active == id ? .on : .off
        onChange?(true, id)
    }

    private func hide() {
        cancelDrag()
        panel?.dismiss()
        for child in singles.values { child.dismiss() }
        inset = false
        if external {
            external = false
            onChange?(false, nil)
        }
    }

    func reset() {
        state = nil
        hide()
        panel = nil
        singles.removeAll()
    }

    func stop() {
        NotificationCenter.default.removeObserver(self)
        onChange = nil
        reset()
        host = nil
    }

    private static let accent = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 0.54, green: 0.81, blue: 0.74, alpha: 1)
            : NSColor(srgbRed: 0.12, green: 0.39, blue: 0.34, alpha: 1)
    }

    /// Draw badges inside the button so they never intercept module selection.
    private final class ModuleButton: NSButton {
        override var mouseDownCanMoveWindow: Bool { false }

        override func mouseDown(with event: NSEvent) {
            guard let controller = target as? DeskRail, let window, let id = identifier?.rawValue else { return }
            let start = window.convertPoint(toScreen: event.locationInWindow)
            highlight(true)
            defer { highlight(false); controller.cancelDrag() }
            var moved = false
            while let next = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp, .keyDown]) {
                if next.type == .keyDown {
                    if next.keyCode == 53 { return }
                    continue
                }
                guard controller.external, controller.host?.isKeyWindow == true else { return }
                let point = window.convertPoint(toScreen: next.locationInWindow)
                if next.type == .leftMouseUp {
                    if moved { controller.drag(id, to: point, done: true) }
                    else if bounds.contains(convert(next.locationInWindow, from: nil)) { controller.select(self) }
                    return
                }
                if !moved && hypot(point.x - start.x, point.y - start.y) < 5 { continue }
                moved = true
                controller.drag(id, to: point, done: false)
            }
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
            if controller.layout.floating[id] != nil { add(label("Return to toolbar", "放回工具栏", "放回工具列"), id) }
            add(label("Reset toolbar", "恢复默认排列", "恢復預設排列"), nil)
            return menu
        }

        var marker: String? { didSet { needsDisplay = true } }

        private var hovering = false { didSet { needsDisplay = true } }
        private var hoverArea: NSTrackingArea?

        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            if let hoverArea { removeTrackingArea(hoverArea) }
            let area = NSTrackingArea(rect: .zero, options: [.activeInActiveApp, .mouseEnteredAndExited, .inVisibleRect],
                                      owner: self, userInfo: nil)
            addTrackingArea(area)
            hoverArea = area
            hovering = window.map { bounds.contains(convert($0.mouseLocationOutsideOfEventStream, from: nil)) } ?? false
        }

        override func mouseEntered(with event: NSEvent) { hovering = true }
        override func mouseExited(with event: NSEvent) { hovering = false }

        override func draw(_ dirtyRect: NSRect) {
            if state == .on || hovering || isHighlighted {
                let fill: NSColor = state == .on ? DeskRail.accent : .labelColor
                fill.withAlphaComponent(isHighlighted ? 0.24 : state == .on ? 0.15 : 0.055).setFill()
                NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 12, yRadius: 12).fill()
            }
            super.draw(dirtyRect)
            guard let marker else { return }
            let dot = marker == "•"
            let width = dot ? 6 : CGFloat(marker.count * 6 + 5)
            let height: CGFloat = dot ? 6 : 11
            let rect = NSRect(x: bounds.maxX - width, y: isFlipped ? 0 : bounds.maxY - height,
                              width: width, height: height)
            (dot ? NSColor.systemOrange : NSColor(srgbRed: 0.15, green: 0.42, blue: 0.37, alpha: 1)).setFill()
            NSBezierPath(roundedRect: rect, xRadius: height / 2, yRadius: height / 2).fill()
            guard !dot else { return }
            let text = NSAttributedString(string: marker, attributes: [
                .font: NSFont.monospacedDigitSystemFont(ofSize: 9, weight: .semibold),
                .foregroundColor: NSColor.white
            ])
            text.draw(at: NSPoint(x: rect.midX - text.size().width / 2, y: rect.midY - text.size().height / 2))
        }
    }

    /// A non-activating child leaves editing focus in the workspace, including its embedded browser.
    final class RailPanel: NSPanel {
        override var canBecomeKey: Bool { false }
        override var canBecomeMain: Bool { false }
        private let buttons = NSView()

        init() {
            super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                       backing: .buffered, defer: false)
            isOpaque = false
            backgroundColor = .clear
            isExcludedFromWindowsMenu = true
            isMovable = false
            collectionBehavior = [.transient, .ignoresCycle]
            if #available(macOS 26, *) {
                let glass = NSGlassEffectView()
                glass.cornerRadius = DeskRail.width / 2
                glass.tintColor = NSColor.windowBackgroundColor.withAlphaComponent(0.55)
                glass.contentView = buttons
                contentView = glass
            } else {
                let backdrop = NSVisualEffectView()
                backdrop.material = .popover
                backdrop.state = .active
                backdrop.wantsLayer = true
                backdrop.layer?.cornerRadius = DeskRail.width / 2
                backdrop.layer?.masksToBounds = true
                backdrop.addSubview(buttons)
                contentView = backdrop
            }
        }

        private let indicator = NSView()
        private var snapshot: State?

        func dismiss() {
            orderOut(nil)
            parent?.removeChildWindow(self)
        }

        func mark(_ slot: Int?) {
            guard let slot else { indicator.removeFromSuperview(); return }
            indicator.wantsLayer = true
            indicator.layer?.backgroundColor = DeskRail.accent.cgColor
            indicator.layer?.cornerRadius = 1
            indicator.frame = NSRect(x: 11, y: buttons.bounds.height - CGFloat(slot) * DeskRail.stride - 5,
                                     width: 24, height: 2)
            if indicator.superview == nil { buttons.addSubview(indicator) }
        }

        func configure(_ source: State, target: DeskRail, ids: [String]? = nil) {
            let tabs = ids?.compactMap { id in source.tabs.first { $0.id == id } } ?? source.tabs
            let state = State(visible: true, active: source.active, open: source.open, tabs: tabs, dark: source.dark, language: source.language)
            guard snapshot != state else { return }
            snapshot = state
            appearance = state.dark.flatMap { NSAppearance(named: $0 ? .darkAqua : .aqua) }
            let height = CGFloat(state.tabs.count) * DeskRail.stride + 8
            setContentSize(NSSize(width: DeskRail.width, height: height))
            buttons.frame = NSRect(x: 0, y: 0, width: DeskRail.width, height: height)
            let previous = buttons.subviews.compactMap { $0 as? ModuleButton }
            for button in previous { button.removeFromSuperview() }
            for (index, tab) in state.tabs.enumerated() {
                let button = previous.first { $0.identifier?.rawValue == tab.id } ?? ModuleButton()
                button.identifier = NSUserInterfaceItemIdentifier(tab.id)
                button.frame = NSRect(x: 5, y: height - 41 - CGFloat(index) * DeskRail.stride, width: 36, height: 36)
                button.title = ""
                button.imagePosition = .imageOnly
                button.image = NSImage(systemSymbolName: DeskRail.symbols[tab.id]!, accessibilityDescription: tab.label)
                button.symbolConfiguration = .init(pointSize: 14, weight: .medium)
                button.isBordered = false
                button.setButtonType(.pushOnPushOff)
                button.state = state.open != false && tab.id == state.active ? .on : .off
                button.contentTintColor = state.open != false && tab.id == state.active ? DeskRail.accent : .labelColor
                button.marker = tab.marker
                let label = tab.label + (tab.marker.map { " " + $0 } ?? "")
                button.toolTip = label
                button.setAccessibilityLabel(label)
                button.target = target
                button.action = #selector(DeskRail.select(_:))
                buttons.addSubview(button)
            }
        }
    }
}
