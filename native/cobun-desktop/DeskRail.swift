import AppKit

/// The workspace owns module order and selection. Native controls can only request an existing tab.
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
        let tabs: [Tab]
        let dark: Bool?
    }

    private static let symbols = [
        "files": "folder", "run": "play.circle", "changes": "plusminus",
        "terminal": "terminal", "context": "square.stack.3d.up", "artifacts": "shippingbox",
        "browser": "globe"
    ]
    private static let width: CGFloat = 46
    private static let stride: CGFloat = 38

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
        let frame = NSRect(x: host.maxX + 8, y: host.maxY - 8 - height, width: width, height: height)
        guard host.height >= height + 16, visible.insetBy(dx: 4, dy: 0).contains(frame) else { return nil }
        return frame
    }

    func observe(_ window: NSWindow) {
        host = window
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
            if let next {
                let rail = panel ?? RailPanel()
                panel = rail
                rail.configure(next, target: self)
            }
        }
        refresh()
        return external
    }

    private func refresh() {
        guard let host, let panel, let state, let screen = host.screen,
              let frame = Self.placement(host: host.frame, visible: screen.visibleFrame, count: state.tabs.count,
                                         focused: NSApp.isActive && host.isKeyWindow && host.isVisible && !host.isMiniaturized,
                                         fullScreen: transitioning || host.styleMask.contains(.fullScreen)) else {
            hide()
            return
        }
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        if panel.parent !== host { host.addChildWindow(panel, ordered: .above) }
        if !external && panel.isVisible {
            external = true
            onChange?(true, nil)
        }
    }

    @objc private func select(_ sender: NSButton) {
        guard external, host?.isKeyWindow == true, let id = sender.identifier?.rawValue,
              let state, state.tabs.contains(where: { $0.id == id }) else { return }
        sender.state = state.active == id ? .on : .off
        onChange?(true, id)
    }

    private func hide() {
        if let panel, let parent = panel.parent {
            panel.orderOut(nil)
            parent.removeChildWindow(panel)
        }
        if external {
            external = false
            onChange?(false, nil)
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

    /// Draw badges inside the button so they never intercept module selection.
    private final class ModuleButton: NSButton {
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
                let fill: NSColor = state == .on ? .controlAccentColor : .labelColor
                fill.withAlphaComponent(isHighlighted ? 0.20 : state == .on ? 0.14 : 0.07).setFill()
                NSBezierPath(ovalIn: bounds.insetBy(dx: 1, dy: 1)).fill()
            }
            super.draw(dirtyRect)
            guard let marker else { return }
            let dot = marker == "•"
            let width = dot ? 6 : CGFloat(marker.count * 6 + 5)
            let height: CGFloat = dot ? 6 : 11
            let rect = NSRect(x: bounds.maxX - width, y: isFlipped ? 0 : bounds.maxY - height,
                              width: width, height: height)
            (dot ? NSColor.systemOrange : NSColor.controlAccentColor).setFill()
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

        func configure(_ state: State, target: DeskRail) {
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
                button.state = tab.id == state.active ? .on : .off
                button.contentTintColor = tab.id == state.active ? .controlAccentColor : .labelColor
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
