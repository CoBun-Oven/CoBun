import AppKit

@main
struct ProjectFolderDropTests {
    @MainActor static func main() throws {
        let files = FileManager.default
        let folder = files.temporaryDirectory.appendingPathComponent("CoBun 中文 # " + UUID().uuidString)
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: folder) }
        let file = folder.appendingPathComponent("notes.txt")
        try Data().write(to: file)
        let page = URL(string: "http://127.0.0.1:8100/")!
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        var drop = ProjectFolderDrop()
        func capture(_ urls: [URL]) {
            board.clearContents()
            precondition(board.writeObjects(urls as [NSURL]))
            drop.capture(board, page: page, now: 1)
        }
        capture([folder])
        precondition(drop.take(on: page, now: 1.1)?.path == folder.path)
        precondition(drop.take(on: page, now: 1.2) == nil)
        capture([folder])
        precondition(drop.take(on: page, now: 4) == nil)
        capture([folder])
        precondition(drop.take(on: URL(string: "http://127.0.0.1:8101/"), now: 1) == nil)
        capture([file])
        precondition(drop.take(on: page, now: 1) == nil)
        capture([folder, file])
        precondition(drop.take(on: page, now: 1) == nil)
        board.clearContents()
        board.setString(folder.path, forType: .string)
        drop.capture(board, page: page, now: 1)
        precondition(drop.take(on: page, now: 1) == nil)

        // TrackpadSwipeTracker: traditional scroll (natural OFF) -> fingers left yields deltaX > 0
        var tracker = TrackpadSwipeTracker()
        let tradStart = tracker.consume(deltaX: 20, deltaY: 1, phase: .began, isDirectionInvertedFromDevice: false)
        precondition(tradStart?.phase == .move && tradStart?.armed == false && tradStart?.swipe == TrackpadSwipe(physical: .left, systemBack: true))
        let tradArmed = tracker.consume(deltaX: 24, deltaY: 1, phase: .changed, isDirectionInvertedFromDevice: false)
        precondition(tradArmed?.phase == .move && tradArmed?.armed == true && tradArmed?.swipe == TrackpadSwipe(physical: .left, systemBack: true))
        let tradCommit = tracker.consume(deltaX: 0, deltaY: 0, phase: .ended, isDirectionInvertedFromDevice: false)
        precondition(tradCommit?.phase == .commit && tradCommit?.swipe == TrackpadSwipe(physical: .left, systemBack: true))
        // Momentum after ended must not re-fire.
        precondition(tracker.consume(deltaX: 80, deltaY: 0, phase: [], isDirectionInvertedFromDevice: false) == nil)

        // Pulling back below disarmThreshold disarms and cancels cleanly on release.
        _ = tracker.consume(deltaX: 22, deltaY: 0, phase: .began, isDirectionInvertedFromDevice: false)
        let armedPull = tracker.consume(deltaX: 24, deltaY: 0, phase: .changed, isDirectionInvertedFromDevice: false)
        precondition(armedPull?.armed == true)
        let disarmedPull = tracker.consume(deltaX: -26, deltaY: 0, phase: .changed, isDirectionInvertedFromDevice: false)
        precondition(disarmedPull?.phase == .move && disarmedPull?.armed == false)
        let canceled = tracker.consume(deltaX: 0, deltaY: 0, phase: .ended, isDirectionInvertedFromDevice: false)
        precondition(canceled?.phase == .cancel && canceled?.armed == false)

        // Natural scroll ON -> fingers right yields deltaX > 0 (systemBack = true, physical = .right)
        _ = tracker.consume(deltaX: 20, deltaY: 0, phase: .began, isDirectionInvertedFromDevice: true)
        let natRightMove = tracker.consume(deltaX: 24, deltaY: 1, phase: .changed, isDirectionInvertedFromDevice: true)
        precondition(natRightMove?.armed == true && natRightMove?.swipe == TrackpadSwipe(physical: .right, systemBack: true))
        let natRightCommit = tracker.consume(deltaX: 0, deltaY: 0, phase: .ended, isDirectionInvertedFromDevice: true)
        precondition(natRightCommit?.phase == .commit && natRightCommit?.swipe == TrackpadSwipe(physical: .right, systemBack: true))

        // Natural scroll ON -> fingers left yields deltaX < 0 (systemBack = false, physical = .left)
        _ = tracker.consume(deltaX: -20, deltaY: 0, phase: .began, isDirectionInvertedFromDevice: true)
        let natLeftMove = tracker.consume(deltaX: -24, deltaY: 0, phase: .changed, isDirectionInvertedFromDevice: true)
        precondition(natLeftMove?.armed == true && natLeftMove?.swipe == TrackpadSwipe(physical: .left, systemBack: false))
        let natLeftCommit = tracker.consume(deltaX: 0, deltaY: 0, phase: .ended, isDirectionInvertedFromDevice: true)
        precondition(natLeftCommit?.phase == .commit && natLeftCommit?.swipe == TrackpadSwipe(physical: .left, systemBack: false))

        // Momentum beginning while armed finalizes and commits even if .ended was omitted.
        _ = tracker.consume(deltaX: 18, deltaY: 0, phase: .began, isDirectionInvertedFromDevice: false)
        let momArmed = tracker.consume(deltaX: 20, deltaY: 0, phase: .changed, isDirectionInvertedFromDevice: false)
        precondition(momArmed?.armed == true)
        let momCommit = tracker.consume(deltaX: 12, deltaY: 0, phase: [], momentumPhase: .began, isDirectionInvertedFromDevice: false)
        precondition(momCommit?.phase == .commit && !tracker.isActive)
        precondition(tracker.consume(deltaX: 12, deltaY: 0, phase: [], momentumPhase: .changed, isDirectionInvertedFromDevice: false) == nil)

        // Zero-origin continuous distance: starts at 0 right at threshold and keeps advancing past 1.5 without freezing.
        let atStart = tracker.consume(deltaX: 6, deltaY: 0, phase: .began, isDirectionInvertedFromDevice: false)
        precondition(atStart?.phase == .move && atStart?.distance == 0 && atStart?.progress == 0)
        let farPull = tracker.consume(deltaX: 90, deltaY: 0, phase: .changed, isDirectionInvertedFromDevice: false)
        precondition((farPull?.distance ?? 0) >= 90 && (farPull?.progress ?? 0) > 2.5 && farPull?.armed == true)
        _ = tracker.consume(deltaX: 0, deltaY: 0, phase: .cancelled, isDirectionInvertedFromDevice: false)

        // Vertical scroll locks out accidental horizontal drift.
        precondition(tracker.consume(deltaX: 4, deltaY: -22, phase: .began, isDirectionInvertedFromDevice: false) == nil)
        precondition(tracker.consume(deltaX: 90, deltaY: -2, phase: .changed, isDirectionInvertedFromDevice: false) == nil)
        precondition(tracker.consume(deltaX: 0, deltaY: 0, phase: .ended, isDirectionInvertedFromDevice: false) == nil)
    }
}
