import AppKit
import CryptoKit

private struct DesktopUpdateResult: Decodable {
    struct Check: Decodable {
        let currentVersion: String
        let latestVersion: String
        let updateAvailable: Bool
        let installation: String
        let downloadSha256: String?
    }
    let schemaVersion: Int
    let check: Check
    let installerPath: String?
}

@MainActor
final class DesktopUpdater {
    enum Phase: String { case idle, checking, downloading, current, available, ready, opening, failed }

    private static let automaticKey = "automaticUpdateDownloads"
    private let onChange: ([String: Any]) -> Void
    private var scheduledCheck: Task<Void, Never>?
    private var operation: Task<Void, Never>?
    private var child: Process?
    private var backgroundOperation = false
    private var retryCount = 0
    private var automatic = UserDefaults.standard.bool(forKey: automaticKey)
    private var phase: Phase = .idle
    private var revision = 0
    private var update: DesktopUpdateResult?

    init(onChange: @escaping ([String: Any]) -> Void) {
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
                await self?.operation?.value
                let delay = switch self?.retryCount {
                case 1: 300
                case 2: 1_800
                default: 86_400
                }
                do { try await Task.sleep(for: .seconds(delay)) }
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
            retryCount = 0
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
        let previousUpdate = update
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
                if result.check.updateAvailable && download && !alreadyKnownAvailable {
                    update = result
                    phase = .downloading
                    publish()
                    result = try await query(download: true)
                    try Task.checkCancellation()
                }
                if result.check.updateAvailable && download {
                    guard result.installerPath != nil,
                          let digest = result.check.downloadSha256,
                          !digest.isEmpty else {
                        throw CocoaError(.fileNoSuchFile)
                    }
                }
                retryCount = 0
                update = result
                if result.check.updateAvailable {
                    phase = download ? .ready : .available
                } else {
                    phase = .current
                }
            } catch {
                if background && !Task.isCancelled {
                    retryCount = (retryCount + 1) % 3
                }
                update = previousUpdate
                phase = (Task.isCancelled || background) ? previousPhase : .failed
            }
        }
    }

    private func query(download: Bool) async throws -> DesktopUpdateResult {
        guard let executable = Bundle.main.url(forAuxiliaryExecutable: "cobun-updater"),
              let version = Bundle.main.object(forInfoDictionaryKey: "CoBunSemanticVersion") as? String,
              let cache = Self.cacheDirectory else { throw CocoaError(.fileNoSuchFile) }
        let process = Process()
        let output = Pipe()
        process.executableURL = executable
        process.arguments = [download ? "stage" : "check", version, cache.path]
        process.environment = ["PATH": "/usr/bin:/bin", "HOME": NSHomeDirectory()]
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
        let result = try JSONDecoder().decode(DesktopUpdateResult.self, from: data)
        guard result.schemaVersion == 1, result.check.currentVersion == version,
              result.check.installation == "desktop", result.check.downloadSha256?.count == 64 else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return result
    }

    private func openInstaller() {
        guard operation == nil,
              let path = update?.installerPath, let digest = update?.check.downloadSha256,
              let cache = Self.cacheDirectory
        else { return }
        let installer = cache.appendingPathComponent("CoBun.pkg").standardizedFileURL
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

    private static var cacheDirectory: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("CoBunDesktopUpdates", isDirectory: true).standardizedFileURL
    }

    private nonisolated static func verifyInstaller(_ url: URL, digest: String) throws -> Bool {
        guard url.deletingLastPathComponent().resolvingSymlinksInPath().path == url.deletingLastPathComponent().path else { return false }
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
