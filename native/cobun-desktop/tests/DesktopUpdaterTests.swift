import AppKit

// Only run from the synthetic older app on a disposable runner. Its query
// fixture is replaced by the test-key Rust binary before the actual handoff.
@main
struct DesktopUpdaterTests {
    @MainActor static func main() {
        precondition(ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted")
        let app = NSApplication.shared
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
        app.run()
    }
}
