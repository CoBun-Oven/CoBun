import AppKit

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

/// AppKit runs a nested modal event loop while waiting for a deferred quit.
/// A main-actor Task can be stuck behind the very terminate() call we must finish.
@MainActor
final class WorkspaceShutdown {
    private var pending: Timer?

    func begin(_ service: Process?, grace: TimeInterval = WorkspaceRecovery.shutdownGrace,
               reply: @escaping @MainActor () -> Void) -> Bool {
        if pending != nil { return true }
        guard let service, service.isRunning else { return false }
        service.terminationHandler = nil
        service.terminate()
        let deadline = ContinuousClock.now + .seconds(grace)
        let timer = Timer(timeInterval: 0.05, repeats: true) { [self] timer in
            MainActor.assumeIsolated {
                guard !service.isRunning || ContinuousClock.now >= deadline else { return }
                timer.invalidate()
                pending = nil
                if service.isRunning { kill(service.processIdentifier, SIGKILL) }
                reply()
            }
        }
        pending = timer
        RunLoop.main.add(timer, forMode: .common)
        RunLoop.main.add(timer, forMode: .modalPanel)
        return true
    }
}
