import AppKit

@main
struct DeskRailTests {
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
        let above = NSPoint(x: frame.midX, y: frame.maxY + 5)
        precondition(DeskRail.dropIndex(above, frame: frame, count: 7) == 0)
        precondition(DeskRail.dropIndex(frame.origin, frame: frame, count: 7) == 7)
        let away = NSPoint(x: frame.maxX - 130, y: frame.midY)
        precondition(DeskRail.dropIndex(away, frame: frame, count: 7) == nil)
        layout.drop("terminal", ids: ids, before: "files")
        precondition(layout.sorted(ids).first == "terminal")
        layout.drop("files", ids: ids, before: nil, offset: away)
        precondition(DeskRail.Layout.load(try! JSONEncoder().encode(layout)) == layout)
        precondition(DeskRail.Layout.load(Data(#"{"order":["invalid"],"floating":{}}"#.utf8)) == DeskRail.Layout())
        let floating = DeskRail.floatingFrame(above, visible: screen, occupied: [frame])!
        let second = DeskRail.floatingFrame(above, visible: screen, occupied: [frame, floating])!
        precondition(!floating.intersects(frame) && !second.intersects(floating) && screen.contains(second))
        layout.drop("files", ids: ids.filter { $0 != "artifacts" }, before: "browser")
        precondition(layout.floating.isEmpty && layout.sorted(ids).suffix(2) == ["files","browser"])
        precondition(layout.sorted(ids).count == ids.count)

        let controller = DeskRail()
        let panel = DeskRail.RailPanel()
        panel.configure(state, target: controller)
        precondition(!panel.isVisible && !panel.canBecomeKey && !panel.canBecomeMain)
        precondition(panel.appearance?.name == .darkAqua && panel.frame.size == frame.size)
        let glass = panel.contentView as! NSGlassEffectView
        let buttons = glass.contentView!.subviews.compactMap { $0 as? NSButton }
        precondition(buttons.compactMap { $0.identifier?.rawValue } == ids)
        precondition(buttons.allSatisfy { $0.image != nil && glass.contentView!.bounds.contains($0.frame) })
        precondition(buttons[1].toolTip == "工具 run •" && buttons[2].toolTip == "工具 changes 123")
        precondition(buttons[3].toolTip == "工具 terminal")
        precondition(buttons.filter { $0.state == .on } == [buttons[3]])
        body["active"] = "browser"
        body["dark"] = false
        panel.configure(DeskRail.parse(body)!, target: controller)
        precondition(panel.appearance?.name == .aqua && buttons[6].state == .on && buttons[3].state == .off)
        body["open"] = false
        panel.configure(DeskRail.parse(body)!, target: controller)
        precondition(buttons.allSatisfy { $0.state == .off })
        panel.configure(state, target: controller, ids: ["terminal"])
        precondition(panel.frame.height == 46 && buttons[3].state == .on)
        panel.mark(0)
        panel.mark(nil)
        precondition(!controller.update(body))
        controller.stop()
        print("Desk rail validation, positioning, fallback, focus, themes and seven module buttons passed")
    }
}
