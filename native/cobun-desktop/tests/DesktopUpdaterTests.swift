import AppKit

// Only run from the synthetic older app on a disposable runner. Its query
// fixture is replaced by the test-key Rust binary before the actual handoff.
@MainActor
final class UpdateDelegate: NSObject, NSApplicationDelegate {
    let shutdown = WorkspaceShutdown()
    let service = Process()
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 240),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        precondition(service.isRunning)
        let waiting = shutdown.begin(service) {
            print("Workspace shutdown replied during update")
            sender.reply(toApplicationShouldTerminate: true)
        }
        precondition(waiting)
        return .terminateLater
    }
}

@main
struct DesktopUpdaterTests {
    @MainActor static func main() {
        precondition(ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted")
        let app = NSApplication.shared
        let delegate = UpdateDelegate()
        app.delegate = delegate
        delegate.window.orderFrontRegardless()
        delegate.service.executableURL = URL(fileURLWithPath: "/bin/sleep")
        delegate.service.arguments = ["180"]
        try! delegate.service.run()
        let partial = Pipe()
        partial.fileHandleForWriting.write(Data("rea".utf8))
        precondition(!DesktopUpdater.waitUntilPrepared(partial.fileHandleForReading, timeout: 0.1))
        Task { @MainActor in
            do {
                let files = FileManager.default
                let bin = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS")
                let helper = bin.appendingPathComponent("cobun-updater")
                let updater = DesktopUpdater { state in
                    print("Mac update phase", state["phase"] as? String ?? "unknown")
                }
                @MainActor func waitFor(_ phase: String) async throws {
                    let deadline = ContinuousClock.now + .seconds(45)
                    while let current = updater.state["phase"] as? String, current != phase {
                        precondition(current != "failed" && ContinuousClock.now < deadline, "Failed waiting for " + phase)
                        try await Task.sleep(for: .milliseconds(100))
                    }
                    precondition(updater.state["phase"] as? String == phase)
                }
                updater.setAutomatic(false)
                updater.checkFromMenu()
                try await waitFor("available")
                updater.performAction()
                try await waitFor("ready")
                try files.moveItem(at: helper, to: bin.appendingPathComponent("query-fixture"))
                try files.moveItem(at: bin.appendingPathComponent("apply-fixture"), to: helper)
                updater.performAction()
                try await Task.sleep(for: .seconds(60))
                fatalError("Failed to hand off the prepared disk image")
            } catch {
                fatalError("Probe failed: \(error)")
            }
        }
        withExtendedLifetime(delegate) { app.run() }
    }
}
