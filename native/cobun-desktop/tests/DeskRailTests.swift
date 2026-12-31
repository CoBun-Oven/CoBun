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
        precondition(button.state == .on && rgb == (dark ? [77, 163, 255] : [10, 122, 255]))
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
            precondition(clicks.action(id, count: 1) == .select(id))
            precondition(clicks.action(id, count: 2) == nil)
            precondition(clicks.action(id, count: 3) == .select(id))
            precondition(clicks.action(id, count: 4) == nil)
            precondition(clicks.action(id, count: 1) == .select(id))
            let other = id == "files" ? "browser" : "files"
            precondition(clicks.action(other, count: 2) == .select(other))
        }

        let screen = NSRect(x: -1440, y: 45, width: 1440, height: 810)
        let host = NSRect(x: -1246, y: 100, width: 1200, height: 740)
        func rect(_ window: NSRect, count: Int = 7, focus: Bool = true, full: Bool = false) -> NSRect? {
            DeskRail.placement(host: window, visible: screen, count: count, focused: focus, fullScreen: full)
        }
        let frame = rect(host)!
        precondition(frame.minX == host.maxX + 4 && frame.maxY == host.maxY - 58)
        precondition(frame.width == 38 && rect(host.offsetBy(dx: 1, dy: 0)) == nil)
        func undock(_ extra: CGFloat) -> NSRect? {
            DeskRail.placement(host: host.offsetBy(dx: -extra, dy: 0), visible: screen, count: 7,
                               focused: true, fullScreen: false, returningOutside: true)
        }
        precondition(undock(7) == nil && undock(8) == frame.offsetBy(dx: -8, dy: 0))
        precondition(rect(host.offsetBy(dx: -60, dy: -20)) == frame.offsetBy(dx: -60, dy: -20))
        precondition(rect(host.offsetBy(dx: 0, dy: -700)) == nil)
        precondition(rect(host, count: 1)?.height == 38 && rect(host, count: 8) == nil)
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
        precondition(split.separate == ["files"] && split.height == frame.height + 8)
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
            precondition(stack.center(stack.ids.last!) == stack.height - frame.width / 2)
        }

        let controller = DeskRail()
        let panel = DeskRail.RailPanel()
        panel.configure(state, target: controller)
        panel.place(frame, stack: initial)
        precondition(!panel.isVisible && !panel.hasShadow && !panel.canBecomeKey && !panel.canBecomeMain)
        precondition(panel.appearance?.name == .darkAqua && panel.frame.size == frame.size)
        let canvas = panel.contentView!.subviews.first!
        func checkSurface(dark: Bool) {
            let backdrop = canvas.subviews.first { !($0 is NSButton) }!
            let bitmap = backdrop.bitmapImageRepForCachingDisplay(in: backdrop.bounds)!
            backdrop.cacheDisplay(in: backdrop.bounds, to: bitmap)
            let center = bitmap.colorAt(x: bitmap.pixelsWide / 2, y: bitmap.pixelsHigh / 2)!.usingColorSpace(.sRGB)!
            precondition(center.alphaComponent > 0.99 && center.redComponent > center.blueComponent)
            precondition(dark ? center.greenComponent < 0.3 : center.greenComponent > 0.9)
            precondition(bitmap.colorAt(x: 0, y: 0)!.alphaComponent == 0)
        }
        checkSurface(dark: true)
        let buttons = canvas.subviews.compactMap { $0 as? NSButton }
        precondition(buttons.compactMap { $0.identifier?.rawValue } == ids)
        precondition(buttons.allSatisfy { $0.image != nil && panel.contentView!.bounds.contains($0.frame) })
        precondition(buttons[1].toolTip == "工具 run •" && buttons[2].toolTip == "工具 changes 123")
        precondition(buttons[3].toolTip == "工具 terminal")
        // Numeric count badges stay hidden on the compact floating rail while tooltips retain the count.
        precondition(buttons[2].subviews.filter { !($0 is NSImageView) }.allSatisfy(\.isHidden))
        precondition(buttons[1].subviews.filter { !($0 is NSImageView) }.contains { !$0.isHidden })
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
        checkSurface(dark: false)
        body["open"] = false
        panel.configure(DeskRail.parse(body)!, target: controller)
        precondition(buttons.allSatisfy { $0.state == .off })
        panel.place(frame, stack: migrated)
        precondition(panel.frame.height == migrated.height && panel.frame.maxY == frame.maxY)
        let shapes = canvas.subviews.filter { !($0 is NSButton) }
        // Detached buttons own the whole circle. There is no second backing circle to leave behind.
        precondition(shapes.count == 1 && shapes[0].frame.height == migrated.bodyHeight)
        for (index, button) in buttons.enumerated() {
            let size: CGFloat = migrated.separate.contains(ids[index]) ? frame.width : 36
            precondition(button.frame.size == NSSize(width: size, height: size))
            precondition(button.frame.midX == frame.width / 2 && button.frame.midY == migrated.center(ids[index]))
        }
        let inner = DeskRail.insetPlacement(host: host, stack: migrated)
        precondition(inner.maxX == host.maxX - 4 && inner.maxY == frame.maxY)
        let overlap = host.offsetBy(dx: 62, dy: 0)
        precondition(rect(overlap) == nil && DeskRail.insetPlacement(host: overlap, stack: migrated).midX == overlap.maxX - 23)
        let workspace = NSWindow(contentRect: host, styleMask: [.borderless], backing: .buffered, defer: false)
        let root = workspace.contentView!
        panel.place(inner, stack: migrated, inset: true, host: root)
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            RunLoop.main.run(until: Date().addingTimeInterval(0.045))
            let progress = shapes[0].alphaValue
            precondition(progress > 0 && progress < 1)
            precondition(abs(panel.frame.minX - inner.minX - 46 * progress) < 1)
            panel.place(frame, stack: migrated)
            precondition(shapes[0].alphaValue == progress)
            panel.place(inner, stack: migrated, inset: true, host: root)
        }
        RunLoop.main.run(until: Date().addingTimeInterval(0.28))
        precondition(shapes[0].alphaValue == 0 && panel.frame.midX == host.maxX - 23)
        precondition(buttons.allSatisfy { $0.alphaValue == 1 && $0.frame.width >= 36 })
        precondition(canvas.window === workspace && panel.ignoresMouseEvents)
        for button in buttons {
            for x in [CGFloat(3), button.bounds.midX, button.bounds.maxX - 3] {
                let point = button.convert(NSPoint(x: x, y: button.bounds.midY), to: root.superview)
                precondition(root.hitTest(point) === button)
            }
        }
        panel.place(frame, stack: migrated)
        RunLoop.main.run(until: Date().addingTimeInterval(0.28))
        precondition(shapes[0].alphaValue == 1 && panel.frame.midX == frame.midX)
        precondition(canvas.window === panel && !panel.ignoresMouseEvents)
        let grabbed = buttons[0]
        checkFeedback(grabbed, dark: false, select: selectFiles)
        let start = NSPoint(x: panel.frame.midX, y: panel.frame.maxY - migrated.center("files"))
        let railViews = canvas.subviews
        panel.follow("files", center: start)
        let ball = panel.childWindows!.first!
        precondition(canvas.subviews == railViews)
        precondition(ball.ignoresMouseEvents && !ball.hasShadow && !ball.canBecomeKey)
        precondition(ball.frame.size == grabbed.frame.size && grabbed.alphaValue == 0)
        let carried = ball.contentView!.subviews.first!.subviews.compactMap { $0 as? NSButton }
        precondition(carried.count == 1 && carried[0].identifier == grabbed.identifier)
        panel.arrange(swapped, lifted: "files")
        for (dx, dy) in [(-120, 50), (89, -77), (0, 12), (-6, 490)] {
            let pointer = NSPoint(x: start.x + CGFloat(dx), y: start.y + CGFloat(dy))
            panel.follow("files", center: pointer)
            precondition(canvas.subviews == railViews)
            precondition(panel.childWindows?.first === ball && ball.frame.midX == pointer.x && ball.frame.midY == pointer.y)
            precondition(grabbed.alphaValue == 0 && grabbed.layer?.shadowOpacity == 0)
        }
        // Approaching from either side should not add a line or a placeholder to the rail.
        for dx: CGFloat in [-12, 0, 12] {
            let near = NSPoint(x: panel.frame.midX + dx, y: panel.frame.maxY - swapped.center("files"))
            panel.follow("files", center: near)
            precondition(canvas.subviews == railViews && ball.frame.midX == near.x)
        }
        panel.arrange(swapped)
        precondition(canvas.subviews == railViews)
        RunLoop.main.run(until: Date().addingTimeInterval(0.03))
        precondition(ball.parent == nil && grabbed.alphaValue == 1)
        precondition(grabbed.frame.midX == frame.width / 2 && grabbed.frame.midY == swapped.center("files"))
        panel.follow("files", center: start)
        panel.dismiss()
        precondition(panel.childWindows?.isEmpty != false && grabbed.alphaValue == 1)
        panel.arrange(initial)
        precondition(grabbed.frame.midY == frame.width / 2 && grabbed.frame.width == 36)
        let single = DeskRail.Stack(main: ["files"], separate: Array(ids.dropFirst()))
        panel.place(frame, stack: single)
        panel.follow("files", center: start)
        panel.arrange(single, lifted: "files")
        precondition(shapes[0].isHidden && grabbed.alphaValue == 0)
        panel.dismiss()
        precondition(!shapes[0].isHidden && grabbed.alphaValue == 1)
        // Reuse the same controls when the closed inspector docks first.
        body["open"] = false
        panel.configure(DeskRail.parse(body)!, target: controller)
        for _ in 0..<2 {
            panel.place(inner, stack: migrated, inset: true, host: root)
            precondition(canvas.window === workspace && panel.ignoresMouseEvents)
            precondition(buttons.allSatisfy { $0.state == .off })
            let hit = grabbed.convert(NSPoint(x: 4, y: 8), to: root.superview)
            precondition(root.hitTest(hit) === grabbed)
            panel.dismiss()
            precondition(canvas.window === panel && !panel.ignoresMouseEvents)
            precondition(root.hitTest(hit) !== grabbed && root.subviews.isEmpty)
        }
        precondition(!controller.update(body))
        controller.stop()
        print("Desk rail hover, press, selection, docking, pointer tracking, cleanup, alignment, migration, detach, reorder, restoration, themes and shadow checks passed")
    }
}
