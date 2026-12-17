import Foundation

/// Persisted tool order, drag previews and screen geometry share one set of dimensions.
extension DeskRail {
    nonisolated static let width: CGFloat = 38
    nonisolated private static let outsideGap: CGFloat = 4
    nonisolated private static let insideGap: CGFloat = 4
    nonisolated static let insetWidth = width + 2 * insideGap
    nonisolated static let travel = outsideGap + width + insideGap
    nonisolated private static let stride = width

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
        var bodyHeight: CGFloat { Self.bodyHeight(main.count) }
        static func bodyHeight(_ count: Int) -> CGFloat { width + CGFloat(count - 1) * stride }
        var height: CGFloat { bodyHeight + CGFloat(separate.count) * Self.pitch }
        static let pitch = width + 8
        static let detachedCenter = width / 2 + 8

        func center(_ id: String) -> CGFloat {
            if let index = main.firstIndex(of: id) { return width / 2 + CGFloat(index) * stride }
            return bodyHeight + Self.detachedCenter + CGFloat(separate.firstIndex(of: id) ?? 0) * Self.pitch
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
                let slot = Int(((y - result.bodyHeight - Self.detachedCenter) / Self.pitch).rounded())
                result.separate.insert(id, at: max(0, min(slot, result.separate.count)))
            } else {
                let slot = Int(((y - width / 2) / stride).rounded())
                result.main.insert(id, at: max(0, min(slot, result.main.count)))
            }
            return result
        }
    }

    private static func topOffset(host: NSRect, height: CGFloat) -> CGFloat {
        min(58, host.height - height - 8)
    }

    static func placement(host: NSRect, visible: NSRect, count: Int, focused: Bool, fullScreen: Bool, detached: Int = 0, returningOutside: Bool = false) -> NSRect? {
        guard focused, !fullScreen, (1...symbols.count).contains(count), (0..<count).contains(detached) else { return nil }
        let height = Stack.bodyHeight(count - detached) + CGFloat(detached) * Stack.pitch
        let frame = NSRect(x: host.maxX + outsideGap, y: host.maxY - topOffset(host: host, height: height) - height, width: width, height: height)
        guard host.height >= height + 16, visible.insetBy(dx: 4, dy: 0).contains(frame) else { return nil }
        // Leave room before undocking again when a resize hovers on the screen edge.
        if returningOutside && frame.maxX + 12 > visible.maxX { return nil }
        return frame
    }

    // Only the floating placement needs screen clearance. A window can straddle
    // two displays or extend beyond visibleFrame, including in full screen.
    static func insetPlacement(host: NSRect, stack: Stack) -> NSRect {
        NSRect(x: host.maxX - insideGap - width, y: host.maxY - topOffset(host: host, height: stack.height) - stack.height,
               width: width, height: stack.height)
    }
}
