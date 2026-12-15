import Foundation
import CryptoKit

// A headless bundle with a synthetic old version and the installed updater binary.
// The fixture is only allowed to use a disposable runner's empty update cache.
@main
struct DesktopUpdaterTests {
    @MainActor static func main() async throws {
        precondition(ProcessInfo.processInfo.environment["RUNNER_ENVIRONMENT"] == "github-hosted")
        let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("CoBunDesktopUpdates")
        let installer = cache.appendingPathComponent("CoBun.pkg")
        precondition(!FileManager.default.fileExists(atPath: installer.path))
        let updater = DesktopUpdater { state in
            print("Mac update phase", state["phase"] as? String ?? "unknown")
        }
        func waitFor(_ phase: String) async throws {
            let deadline = ContinuousClock.now + .seconds(680)
            while let current = updater.state["phase"] as? String, current != phase {
                precondition(current != "failed" && ContinuousClock.now < deadline, "Failed waiting for " + phase)
                try await Task.sleep(for: .milliseconds(100))
            }
            precondition(updater.state["phase"] as? String == phase)
        }
        updater.checkFromMenu()
        try await waitFor("available")
        updater.performAction()
        try await waitFor("ready")
        let bytes = try Data(contentsOf: installer)
        precondition(bytes.count > 0)
        print("Staged SHA-256", SHA256.hash(data: bytes))
        // Replace the bytes after the Rust process has exited. Swift must block handoff.
        try Data("tampered".utf8).write(to: installer, options: .atomic)
        updater.performAction()
        try await waitFor("failed")
        try FileManager.default.removeItem(at: installer)
        updater.stop()
    }
}
