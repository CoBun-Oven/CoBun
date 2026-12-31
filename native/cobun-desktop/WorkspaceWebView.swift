import AppKit
import WebKit

/// WebKit omits absolute paths from File. Keep one external drop until the
/// workspace's folder target claims it, never a path supplied by page content.
struct ProjectFolderDrop {
    private var pending: (folder: URL, page: URL, uptime: TimeInterval)?

    mutating func capture(_ pasteboard: NSPasteboard, page: URL?,
                          now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        pending = nil
        guard let page, let items = pasteboard.pasteboardItems, items.count == 1,
              let value = items.first?.string(forType: .fileURL),
              let folder = URL(string: value), folder.isFileURL, folder.path.hasPrefix("/") else { return }
        pending = (folder, page, now)
    }

    mutating func take(on page: URL?, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> URL? {
        defer { pending = nil }
        guard let pending, pending.page == page, (0...2).contains(now - pending.uptime),
              let values = try? pending.folder.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey]),
              values.isDirectory == true, values.isPackage != true else { return nil }
        return pending.folder
    }
}

struct TrackpadSwipe: Equatable {
    enum PhysicalDirection: String { case left, right }
    let physical: PhysicalDirection
    let systemBack: Bool
}

struct TrackpadSwipeUpdate: Equatable {
    enum Phase: String { case move, commit, cancel }
    let phase: Phase
    let swipe: TrackpadSwipe
    let distance: Double
    let progress: Double
    let armed: Bool
}

struct TrackpadSwipeTracker {
    private static let startThreshold: CGFloat = 6
    private static let armThreshold: CGFloat = 34
    private static let disarmThreshold: CGFloat = 22

    private var active = false
    private var engaged = false
    private var engagedSign: CGFloat = 0
    private var sumX: CGFloat = 0
    private var sumY: CGFloat = 0
    private var armed = false
    private var lockedOut = false
    private var lastReportedX: CGFloat = -1
    private var lastReportedArmed = false
    private var lastSwipe: TrackpadSwipe?

    var isActive: Bool { active }

    private mutating func reset() {
        active = false
        engaged = false
        engagedSign = 0
        sumX = 0
        sumY = 0
        armed = false
        lockedOut = false
        lastReportedX = -1
        lastReportedArmed = false
        lastSwipe = nil
    }

    private func makeSwipe(signedX: CGFloat, isDirectionInvertedFromDevice: Bool) -> TrackpadSwipe {
        // AppKit scrollingDeltaX > 0 always matches macOS's system Back direction:
        // fingers right when natural scrolling is on, fingers left when natural scrolling is off.
        let systemBack = signedX > 0
        let physicalDx = isDirectionInvertedFromDevice ? signedX : -signedX
        return TrackpadSwipe(physical: physicalDx < 0 ? .left : .right, systemBack: systemBack)
    }

    mutating func consume(
        deltaX: CGFloat,
        deltaY: CGFloat,
        phase: NSEvent.Phase,
        momentumPhase: NSEvent.Phase = [],
        isDirectionInvertedFromDevice: Bool
    ) -> TrackpadSwipeUpdate? {
        if phase.contains(.began) {
            reset()
            active = true
        }
        let gestureFinished = phase.contains(.ended) || phase.contains(.cancelled) || (active && !momentumPhase.isEmpty)
        if gestureFinished {
            let result: TrackpadSwipeUpdate?
            if engaged, let swipe = lastSwipe {
                if !phase.contains(.cancelled), armed {
                    result = TrackpadSwipeUpdate(phase: .commit, swipe: swipe, distance: Double(Self.armThreshold), progress: 1, armed: true)
                } else {
                    result = TrackpadSwipeUpdate(phase: .cancel, swipe: swipe, distance: 0, progress: 0, armed: false)
                }
            } else {
                result = nil
            }
            reset()
            return result
        }
        if !active, phase.contains(.changed) {
            reset()
            active = true
        }
        guard active, phase.contains(.began) || phase.contains(.changed) else { return nil }
        sumX += deltaX
        sumY += deltaY
        if lockedOut { return nil }
        let ax = abs(sumX)
        let ay = abs(sumY)
        if !engaged {
            if ay > 12, ay >= ax * 0.85 {
                lockedOut = true
                return nil
            }
            guard ax >= Self.startThreshold, ax >= ay * 1.45 else { return nil }
            engaged = true
            engagedSign = sumX >= 0 ? 1 : -1
        }
        let clampedX = max(0, sumX * engagedSign)
        let effectiveX = max(0, clampedX - Self.startThreshold)
        let travelSpan = max(1, Self.armThreshold - Self.startThreshold)
        if !armed, clampedX >= Self.armThreshold {
            armed = true
        } else if armed, clampedX < Self.disarmThreshold {
            armed = false
        }
        let swipe = makeSwipe(signedX: engagedSign, isDirectionInvertedFromDevice: isDirectionInvertedFromDevice)
        lastSwipe = swipe
        if lastReportedX >= 0, abs(effectiveX - lastReportedX) < 0.5, armed == lastReportedArmed {
            return nil
        }
        lastReportedX = effectiveX
        lastReportedArmed = armed
        let progress = Double(effectiveX / travelSpan)
        return TrackpadSwipeUpdate(
            phase: .move,
            swipe: swipe,
            distance: Double(effectiveX),
            progress: progress,
            armed: armed
        )
    }
}

@MainActor
final class WorkspaceWebView: WKWebView {
    private var drop = ProjectFolderDrop()
    private var swipeTracker = TrackpadSwipeTracker()

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        drop.capture(sender.draggingPasteboard, page: sender.draggingSource == nil ? url : nil)
        // Keep WebKit's hit testing, file attachments and ordinary text drops intact.
        let accepted = super.performDragOperation(sender)
        if !accepted { drop = ProjectFolderDrop() }
        return accepted
    }

    override func scrollWheel(with event: NSEvent) {
        super.scrollWheel(with: event)
        let isTermination = event.phase.contains(.ended) || event.phase.contains(.cancelled) || !event.momentumPhase.isEmpty
        guard event.hasPreciseScrollingDeltas || (isTermination && swipeTracker.isActive) else { return }
        guard let update = swipeTracker.consume(
            deltaX: event.scrollingDeltaX,
            deltaY: event.scrollingDeltaY,
            phase: event.phase,
            momentumPhase: event.momentumPhase,
            isDirectionInvertedFromDevice: event.isDirectionInvertedFromDevice
        ) else { return }
        let local = convert(event.locationInWindow, from: nil)
        let zoom = max(pageZoom, 0.1)
        let clientX = local.x / zoom
        let clientY = (isFlipped ? local.y : bounds.height - local.y) / zoom
        let detail: [String: Any] = [
            "phase": update.phase.rawValue,
            "physical": update.swipe.physical.rawValue,
            "systemBack": update.swipe.systemBack,
            "distance": update.distance,
            "progress": update.progress,
            "armed": update.armed,
            "x": clientX,
            "y": clientY,
        ]
        let script = update.phase == .commit
            ? "window.dispatchEvent(new CustomEvent('cobun:trackpad-swipe-progress', { detail })); window.dispatchEvent(new CustomEvent('cobun:trackpad-swipe', { detail }));"
            : "window.dispatchEvent(new CustomEvent('cobun:trackpad-swipe-progress', { detail }));"
        callAsyncJavaScript(
            script,
            arguments: ["detail": detail],
            in: nil,
            in: .page,
            completionHandler: nil
        )
    }

    func takeDroppedFolder() -> URL? { drop.take(on: url) }
}
