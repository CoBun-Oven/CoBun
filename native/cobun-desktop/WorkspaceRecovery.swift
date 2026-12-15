import Foundation

/// A retry belongs to one live service. Use monotonic time so sleep or a clock change
/// cannot turn a failing renderer into an endless series of immediate reloads.
struct WorkspaceRecovery {
    enum Decision: Equatable {
        case ignore
        case retry(milliseconds: Int)
        case ask
    }

    private var failures: [TimeInterval] = []
    private(set) var pending = false

    mutating func failed(at now: TimeInterval) -> Decision {
        guard !pending else { return .ignore }
        failures.removeAll { now - $0 >= 60 }
        pending = true
        guard failures.count < 2 else { return .ask }
        failures.append(now)
        return .retry(milliseconds: failures.count == 1 ? 150 : 900)
    }

    mutating func dispatched() {
        pending = false
    }

    // Longer than the Task worker's 3 s graceful stop, with room for the host to flush.
    static let shutdownGrace: TimeInterval = 5
}
