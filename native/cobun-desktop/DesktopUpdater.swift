import AppKit
import CryptoKit

private struct DesktopUpdateResult: Decodable {
    struct Check: Decodable {
        let latestVersion: String
        let updateAvailable: Bool
        let installation: String
        let downloadSha256: String?
    }
    let check: Check
    let installerPath: String?
}

@MainActor
final class DesktopUpdater {
    enum Phase: String { case idle, checking, downloading, current, available, ready, opening, failed }

    private static let automaticKey = "automaticUpdateDownloads"
    private let runtime: () throws -> (node: URL, cli: URL)
    private let onChange: ([String: Any]) -> Void
    private var scheduledCheck: Task<Void, Never>?
    private var operation: Task<Void, Never>?
    private var child: Process?
    private var backgroundOperation = false
    private var automatic = UserDefaults.standard.bool(forKey: automaticKey)
    private var phase: Phase = .idle
    private var revision = 0
    private var update: DesktopUpdateResult?

    init(runtime: @escaping () throws -> (node: URL, cli: URL), onChange: @escaping ([String: Any]) -> Void) {
        self.runtime = runtime
        self.onChange = onChange
    }

    var state: [String: Any] {
        [
            "automatic": automatic,
            "phase": phase.rawValue,
            "revision": revision,
            "version": update?.check.latestVersion ?? "",
        ]
    }

    func start() {
        guard automatic, scheduledCheck == nil else { return }
        scheduledCheck = Task { [weak self] in
            while !Task.isCancelled {
                self?.check(download: true, background: true)
                do { try await Task.sleep(for: .seconds(86_400)) }
                catch { return }
            }
        }
    }

    private func terminateChild(waitSync: Bool) {
        guard let child, child.isRunning else { return }
        let pid = child.processIdentifier
        child.terminate()
        if waitSync {
            let deadline = Date().addingTimeInterval(0.6)
            while child.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if child.isRunning {
                kill(pid, SIGKILL)
            }
        } else {
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 1.5) {
                if child.isRunning {
                    kill(pid, SIGKILL)
                }
            }
        }
    }

    func stop() {
        scheduledCheck?.cancel()
        scheduledCheck = nil
        operation?.cancel()
        terminateChild(waitSync: true)
    }

    func setAutomatic(_ enabled: Bool) {
        guard enabled != automatic else { return }
        automatic = enabled
        UserDefaults.standard.set(enabled, forKey: Self.automaticKey)
        if enabled {
            start()
        } else {
            scheduledCheck?.cancel()
            scheduledCheck = nil
            if backgroundOperation {
                operation?.cancel()
                terminateChild(waitSync: false)
            }
        }
        publish()
    }

    func checkFromMenu() {
        if phase != .ready { check(download: automatic) }
    }

    func performAction() {
        switch phase {
        case .ready: openInstaller()
        case .available: check(download: true)
        case .idle, .current, .failed: check(download: automatic)
        case .checking, .downloading, .opening: break
        }
    }

    private func publish() {
        revision += 1
        onChange(state)
    }

    private func check(download: Bool, background: Bool = false) {
        guard operation == nil else { return }
        let previousPhase = phase
        let alreadyKnownAvailable = previousPhase == .available && download
        phase = alreadyKnownAvailable ? .downloading : .checking
        backgroundOperation = background
        publish()
        operation = Task {
            defer {
                child = nil
                operation = nil
                backgroundOperation = false
                publish()
                if automatic && scheduledCheck != nil && (Task.isCancelled || (phase == .available && !download)) {
                    check(download: true, background: true)
                }
            }
            do {
                try Task.checkCancellation()
                var result = try await query(download: alreadyKnownAvailable)
                try Task.checkCancellation()
                guard result.check.installation == "desktop" else { throw CocoaError(.fileReadCorruptFile) }
                if result.check.updateAvailable && download && !alreadyKnownAvailable {
                    update = result
                    phase = .downloading
                    publish()
                    result = try await query(download: true)
                    try Task.checkCancellation()
                    guard result.check.installation == "desktop" else { throw CocoaError(.fileReadCorruptFile) }
                }
                if result.check.updateAvailable && download {
                    guard result.installerPath != nil,
                          let digest = result.check.downloadSha256,
                          !digest.isEmpty else {
                        throw CocoaError(.fileNoSuchFile)
                    }
                }
                update = result
                if result.check.updateAvailable {
                    phase = download ? .ready : .available
                } else {
                    Self.cleanupCachedInstallers(removeInstaller: true)
                    phase = .current
                }
            } catch {
                phase = (Task.isCancelled || background) ? previousPhase : .failed
            }
        }
    }

    private func query(download: Bool) async throws -> DesktopUpdateResult {
        let (node, cli) = try runtime()
        let process = Process()
        let output = Pipe()
        process.executableURL = node
        process.arguments = [cli.path, "update", "--check", "--json"] + (download ? ["--stage-desktop"] : [])
        var environment = ProcessInfo.processInfo.environment
        environment["COBUN_DESKTOP_RUNTIME"] = "1"
        process.environment = environment
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        child = process
        let data: Data = try await withCheckedThrowingContinuation { continuation in
            process.terminationHandler = { child in
                if child.terminationStatus == 0 {
                    continuation.resume(returning: output.fileHandleForReading.readDataToEndOfFile())
                } else {
                    continuation.resume(throwing: CocoaError(.fileReadUnknown))
                }
            }
            do {
                try process.run()
            } catch {
                process.terminationHandler = nil
                continuation.resume(throwing: error)
            }
        }
        return try JSONDecoder().decode(DesktopUpdateResult.self, from: data)
    }

    private func openInstaller() {
        guard operation == nil,
              let path = update?.installerPath, let digest = update?.check.downloadSha256,
              let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        else { return }
        let installer = caches.appendingPathComponent("CoBunDesktopUpdates/CoBun.pkg").standardizedFileURL
        guard installer.path == path else {
            phase = .failed
            publish()
            return
        }
        phase = .opening
        publish()
        operation = Task {
            defer { operation = nil; publish() }
            do {
                let verified = try await Task.detached {
                    try Self.verifyInstaller(installer, digest: digest)
                }.value
                try Task.checkCancellation()
                guard verified, NSWorkspace.shared.open(installer) else { throw CocoaError(.fileReadCorruptFile) }
                phase = .ready
            } catch {
                phase = .failed
            }
        }
    }

    private nonisolated static func cleanupCachedInstallers(removeInstaller: Bool) {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return
        }
        let directory = caches.appendingPathComponent("CoBunDesktopUpdates", isDirectory: true)
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil
        ) else {
            return
        }
        for entry in entries {
            let name = entry.lastPathComponent
            if name.hasPrefix("download-") || (name.hasSuffix(".pkg") && name != "CoBun.pkg") {
                try? FileManager.default.removeItem(at: entry)
            } else if removeInstaller && name == "CoBun.pkg" {
                try? FileManager.default.removeItem(at: entry)
            }
        }
    }

    private nonisolated static func verifyInstaller(_ url: URL, digest: String) throws -> Bool {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let size = values.fileSize, size > 0, size <= 64 * 1024 * 1024 else { return false }
        let reader = try FileHandle(forReadingFrom: url)
        defer { try? reader.close() }
        var hash = SHA256()
        var count = 0
        while let data = try reader.read(upToCount: 256 * 1024), !data.isEmpty {
            count += data.count
            if count > size { return false }
            hash.update(data: data)
        }
        return count == size && hash.finalize().map { String(format: "%02x", $0) }.joined() == digest
    }
}
