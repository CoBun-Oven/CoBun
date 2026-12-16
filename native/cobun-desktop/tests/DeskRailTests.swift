import AppKit

@main
struct DeskRailTests {
    @MainActor static func checkFeedback(_ button: NSButton, dark: Bool, select: (Bool) -> Void) {
        let frame = button.frame
        let point = button.convert(NSPoint(x: button.bounds.midX, y: button.bounds.midY), to: nil)
        func event(_ kind: NSEvent.EventType) -> NSEvent {
            NSEvent.mouseEvent(with: kind, location: point, modifierFlags: [], timestamp: 0,
                               windowNumber: button.window!.windowNumber, context: nil,
                               eventNumber: 1, clickCount: 1, pressure: 1)!
        }
        func tint() -> NSColor {
            var color: NSColor!
            button.effectiveAppearance.performAsCurrentDrawingAppearance {
                color = button.contentTintColor!.usingColorSpace(.sRGB)!
            }
            return color
        }
        // Sample just outside the symbol, but inside the old hover disc.
        func fill() -> NSColor {
            let rep = button.bitmapImageRepForCachingDisplay(in: button.bounds)!
            button.cacheDisplay(in: button.bounds, to: rep)
            return rep.colorAt(x: rep.pixelsWide / 2, y: rep.pixelsHigh / 5)!
        }
        let down = event(.leftMouseDown)
        button.mouseExited(with: down)
        let idle = tint(), base = fill()
        precondition(dark ? idle.greenComponent > 0.7 : idle.greenComponent < 0.3)
        button.mouseEntered(with: down)
        let hover = tint()
        precondition(hover.greenComponent > hover.redComponent && fill() == base)
        let glyph = button.subviews.compactMap { $0 as? NSImageView }.first!
        precondition(glyph.image != nil && glyph.hitTest(.zero) == nil)
        let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        button.mouseDown(with: down)
        precondition((glyph.layer?.animation(forKey: "railPress") != nil) == !reduced)
        precondition(tint().greenComponent < hover.greenComponent && button.frame == frame)
        button.mouseUp(with: event(.leftMouseUp))
        precondition(tint() == hover && button.frame == frame)
        if !reduced {
            let layer = glyph.layer!
            let release = layer.animation(forKey: "railPress") as! CAKeyframeAnimation
            let frames = release.values as! [NSValue]
            precondition(frames.first!.caTransform3DValue.m11 < 1 && frames[1].caTransform3DValue.m11 > 1)
            precondition(CATransform3DIsIdentity(frames.last!.caTransform3DValue))
            for frame in frames {
                let t = frame.caTransform3DValue
                let x = (0.5 - layer.anchorPoint.x) * layer.bounds.width
                let y = (0.5 - layer.anchorPoint.y) * layer.bounds.height
                precondition(abs(t.m11 * x + t.m41 - x) < 0.001 && abs(t.m22 * y + t.m42 - y) < 0.001)
            }
        }
        button.mouseExited(with: down)
        precondition(tint() == idle && fill() == base)
        select(true)
        let selected = tint()
        let rgb = [selected.redComponent, selected.greenComponent, selected.blueComponent].map { Int(($0 * 255).rounded()) }
        precondition(button.state == .on && rgb == (dark ? [86, 172, 255] : [241, 61, 71]))
        button.mouseEntered(with: down)
        precondition(tint() == selected && selected != hover && fill() == base && button.frame == frame)
        button.mouseExited(with: down)
        select(false)
        precondition(button.state == .off && tint() == idle)
    }

    @MainActor static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let ids = ["files", "run", "changes", "terminal", "context", "artifacts", "browser"]
        var tabs = ids.map { ["id": $0, "label": "工具 " + $0] }
        tabs[1]["badge"] = "•"
        tabs[2]["badge"] = "123"
        tabs[3]["badge"] = "1234"
        var body: [String: Any] = ["visible": true, "active": "terminal", "tabs": tabs, "dark": true]
        guard let state = DeskRail.parse(body) else { fatalError("Invalid rail") }
        precondition(DeskRail.parse(["visible": false]) == nil)
        for (key, value) in ["tabs": [tabs[0], tabs[0]], "active": "unknown", "visible": 1,
                             "dark": "yes", "invalid": Date()] as [String: Any] {
            var invalid = body
            invalid[key] = value
            precondition(DeskRail.parse(invalid) == nil)
        }
        for invalid in [[], tabs + [tabs[0]], [["id": "terminal", "label": "a\nb"]],
                        [tabs[3], ["id": "unknown", "label": "X"]]] {
            var copy = body
            copy["tabs"] = invalid
            precondition(DeskRail.parse(copy) == nil)
        }

        for id in ids {
            var clicks = DeskRail.Clicks()
            precondition(clicks.action(id, count: 1, selected: false) == .select(id))
            precondition(clicks.action(id, count: 2, selected: true) == .toggleFocus(id))
            precondition(clicks.action(id, count: 1, selected: true) == nil)
            precondition(clicks.action(id, count: 2, selected: true) == .toggleFocus(id))
            precondition(clicks.action(id, count: 3, selected: true) == nil)
            precondition(clicks.action(id, count: 4, selected: true) == .toggleFocus(id))
            precondition(clicks.action(id, count: 1, selected: true) == nil)
            let other = id == "files" ? "browser" : "files"
            precondition(clicks.action(other, count: 2, selected: false) == .select(other))
        }

        let screen = NSRect(x: -1440, y: 45, width: 1440, height: 810)
        let host = NSRect(x: -1258, y: 100, width: 1200, height: 740)
        func rect(_ window: NSRect, count: Int = 7, focus: Bool = true, full: Bool = false) -> NSRect? {
            DeskRail.placement(host: window, visible: screen, count: count, focused: focus, fullScreen: full)
        }
        let frame = rect(host)!
        precondition(frame.minX == host.maxX + 8 && frame.maxY == host.maxY - 58)
        precondition(rect(host.offsetBy(dx: 1, dy: 0)) == nil)
        precondition(rect(host.offsetBy(dx: -60, dy: -20)) == frame.offsetBy(dx: -60, dy: -20))
        precondition(rect(host.offsetBy(dx: 0, dy: -700)) == nil)
        precondition(rect(host, count: 1)?.height == 46 && rect(host, count: 8) == nil)
        precondition(rect(host, focus: false) == nil && rect(host, full: true) == nil)

        var layout = DeskRail.Layout()
        let initial = layout.stack(ids)
        let moved = initial.moving("terminal", dx: 6, dy: -105, wasSeparate: false)
        precondition(moved.ids.first == "terminal" && moved.separate.isEmpty)
        layout.commit("terminal", in: moved, ids: ids)
        precondition(layout.stack(ids) == moved)
        let withoutArtifacts = ids.filter { $0 != "artifacts" }
        let reordered = layout.stack(withoutArtifacts).moving("browser", dx: 0, dy: -600, wasSeparate: false)
        var partial = layout
        partial.commit("browser", in: reordered, ids: withoutArtifacts)
        precondition(partial.stack(ids).main.first == "browser" && partial.stack(ids).ids.contains("artifacts"))
        let split = moved.moving("files", dx: -90, dy: 0, wasSeparate: false)
        precondition(split.separate == ["files"] && split.height == frame.height + 16)
        precondition(moved.moving("files", dx: 900, dy: -700, wasSeparate: false) == split)
        layout.commit("files", in: split, ids: moved.ids)
        precondition(DeskRail.Layout.load(try! JSONEncoder().encode(layout)) == layout)
        precondition(DeskRail.Layout.load(Data(#"{"order":["invalid"],"floating":{}}"#.utf8)) == DeskRail.Layout())
        let legacy = Data(#"{"order":["terminal"],"floating":{"files":[-280,-130],"context":[30,-70]}}"#.utf8)
        let migrated = DeskRail.Layout.load(legacy).stack(ids)
        precondition(migrated.separate == ["context","files"])
        let swapped = migrated.moving("files", dx: 0, dy: -54, wasSeparate: true)
        precondition(swapped.separate == ["files","context"])
        let returned = swapped.moving("files", dx: 0, dy: 0, wasSeparate: false)
        precondition(returned == swapped)
        let joined = swapped.moving("files", dx: 0, dy: -300, wasSeparate: true)
        precondition(joined.main.first == "files" && joined.separate == ["context"])
        precondition(DeskRail.Layout(order: ids, detached: ids).stack(ids).main == ["files"])
        for n in 0..<ids.count {
            let stack = DeskRail.Layout(order: ids, detached: Array(ids.suffix(n))).stack(ids)
            let bounds = DeskRail.placement(host: host, visible: screen, count: ids.count,
                                            focused: true, fullScreen: false, detached: n)!
            precondition(bounds.maxY == frame.maxY && bounds.midX == frame.midX && bounds.height == stack.height)
            precondition(stack.center(stack.ids.last!) == stack.height - 23)
        }

        let controller = DeskRail()
        let panel = DeskRail.RailPanel()
        panel.configure(state, target: controller)
        panel.place(frame, stack: initial)
        precondition(!panel.isVisible && !panel.hasShadow && !panel.canBecomeKey && !panel.canBecomeMain)
        precondition(panel.appearance?.name == .darkAqua && panel.frame.size == frame.size)
        let buttons = panel.contentView!.subviews.compactMap { $0 as? NSButton }
        precondition(buttons.compactMap { $0.identifier?.rawValue } == ids)
        precondition(buttons.allSatisfy { $0.image != nil && panel.contentView!.bounds.contains($0.frame) })
        precondition(buttons[1].toolTip == "工具 run • · Double-click to expand or restore" && buttons[2].toolTip == "工具 changes 123 · Double-click to expand or restore")
        precondition(buttons[3].toolTip == "工具 terminal · Double-click to expand or restore")
        precondition(buttons.filter { $0.state == .on } == [buttons[3]])
        func selectFiles(_ selected: Bool) {
            var next = body
            if selected { next["open"] = true; next["active"] = "files" }
            panel.configure(DeskRail.parse(next)!, target: controller)
        }
        checkFeedback(buttons[0], dark: true, select: selectFiles)
        body["active"] = "browser"
        body["dark"] = false
        panel.configure(DeskRail.parse(body)!, target: controller)
        precondition(panel.appearance?.name == .aqua && buttons[6].state == .on && buttons[3].state == .off)
        body["open"] = false
        panel.configure(DeskRail.parse(body)!, target: controller)
        precondition(buttons.allSatisfy { $0.state == .off })
        panel.place(frame, stack: migrated)
        precondition(panel.frame.height == migrated.height && panel.frame.maxY == frame.maxY)
        let shapes = panel.contentView!.subviews.filter { !($0 is NSButton) }
        // Detached buttons own the whole circle. There is no second backing circle to leave behind.
        precondition(shapes.count == 1 && shapes[0].frame.height == migrated.bodyHeight)
        for (index, button) in buttons.enumerated() {
            let size: CGFloat = migrated.separate.contains(ids[index]) ? 46 : 36
            precondition(button.frame.size == NSSize(width: size, height: size))
            precondition(button.frame.midX == 23 && button.frame.midY == migrated.center(ids[index]))
        }
        let grabbed = buttons[0]
        checkFeedback(grabbed, dark: false, select: selectFiles)
        let start = NSPoint(x: panel.frame.midX, y: panel.frame.maxY - migrated.center("files"))
        let railViews = panel.contentView!.subviews
        panel.follow("files", center: start)
        let ball = panel.childWindows!.first!
        precondition(panel.contentView!.subviews == railViews)
        precondition(ball.ignoresMouseEvents && !ball.hasShadow && !ball.canBecomeKey)
        precondition(ball.frame.size == grabbed.frame.size && grabbed.alphaValue == 0)
        let carried = ball.contentView!.subviews.compactMap { $0 as? NSButton }
        precondition(carried.count == 1 && carried[0].identifier == grabbed.identifier)
        panel.arrange(swapped, lifted: "files")
        for (dx, dy) in [(-120, 50), (89, -77), (0, 12), (-6, 490)] {
            let pointer = NSPoint(x: start.x + CGFloat(dx), y: start.y + CGFloat(dy))
            panel.follow("files", center: pointer)
            precondition(panel.contentView!.subviews == railViews)
            precondition(panel.childWindows?.first === ball && ball.frame.midX == pointer.x && ball.frame.midY == pointer.y)
            precondition(grabbed.alphaValue == 0 && grabbed.layer?.shadowOpacity == 0)
        }
        // Approaching from either side should not add a line or a placeholder to the rail.
        for dx: CGFloat in [-12, 0, 12] {
            let near = NSPoint(x: panel.frame.midX + dx, y: panel.frame.maxY - swapped.center("files"))
            panel.follow("files", center: near)
            precondition(panel.contentView!.subviews == railViews && ball.frame.midX == near.x)
        }
        panel.arrange(swapped)
        precondition(panel.contentView!.subviews == railViews)
        RunLoop.main.run(until: Date().addingTimeInterval(0.03))
        precondition(ball.parent == nil && grabbed.alphaValue == 1)
        precondition(grabbed.frame.midX == 23 && grabbed.frame.midY == swapped.center("files"))
        panel.follow("files", center: start)
        panel.dismiss()
        precondition(panel.childWindows?.isEmpty != false && grabbed.alphaValue == 1)
        panel.arrange(initial)
        precondition(grabbed.frame.midY == 23 && grabbed.frame.width == 36)
        let single = DeskRail.Stack(main: ["files"], separate: Array(ids.dropFirst()))
        panel.place(frame, stack: single)
        panel.follow("files", center: start)
        panel.arrange(single, lifted: "files")
        precondition(shapes[0].isHidden && grabbed.alphaValue == 0)
        panel.dismiss()
        precondition(!shapes[0].isHidden && grabbed.alphaValue == 1)
        precondition(!controller.update(body))
        controller.stop()
        print("Desk rail hover, press, selection, docking, pointer tracking, cleanup, alignment, migration, detach, reorder, restoration, themes and shadow checks passed")
    }
}
