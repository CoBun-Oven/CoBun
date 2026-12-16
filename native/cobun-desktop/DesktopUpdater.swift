import AppKit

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
    enum Phase: String { case idle, checking, downloading, current, available, ready, verifying, opening, failed }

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
        // Let an in-progress mount finish and detach. Without the explicit
        // confirmation byte the helper discards its staging directory on EOF.
        if phase != .verifying && phase != .opening { terminateChild(waitSync: true) }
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
        case .ready: restartAndUpdate()
        case .available: check(download: true)
        case .idle, .current, .failed: check(download: automatic)
        case .checking, .downloading, .verifying, .opening: break
        }
    }

    private func publish() {
        revision += 1
        onChange(state)
    }

    private func check(download: Bool, background: Bool = false) {
        guard operation == nil, phase != .opening else { return }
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
              result.check.installation == "desktop",
              !result.check.updateAvailable || result.check.downloadSha256?.count == 64 else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return result
    }

    var readyToRestart: Bool { phase == .ready && operation == nil }

    private func restartAndUpdate() {
        guard operation == nil, let result = update, let digest = result.check.downloadSha256,
              let cache = Self.cacheDirectory,
              result.installerPath == cache.appendingPathComponent("CoBun.dmg").path,
              let helper = Bundle.main.url(forAuxiliaryExecutable: "cobun-updater")
        else {
            phase = .failed
            publish()
            return
        }
        phase = .verifying
        publish()
        operation = Task {
            defer { operation = nil; child = nil; publish() }
            let process = Process()
            let input = Pipe()
            let output = Pipe()
            process.executableURL = helper
            process.arguments = ["apply", result.check.currentVersion, cache.path, result.check.latestVersion, digest]
            process.environment = ProcessInfo.processInfo.environment.filter {
                ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "PATH", "SHELL"].contains($0.key)
            }
            process.standardInput = input
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            child = process
            do {
                try Task.checkCancellation()
                try process.run()
                // Rust rechecks the signed catalog, image and bundle while the app is still usable.
                let prepared = await Task.detached {
                    Self.waitUntilPrepared(output.fileHandleForReading)
                }.value
                try Task.checkCancellation()
                guard prepared, process.isRunning else { throw CocoaError(.fileReadCorruptFile) }
                try input.fileHandleForWriting.write(contentsOf: Data([1]))
                // The helper now owns the replacement and rollback, including across stop().
                child = nil
                phase = .opening
                publish()
                NSApp.terminate(nil)
                // If AppKit vetoes termination, never leave the button spinning.
                phase = .failed
            } catch {
                try? input.fileHandleForWriting.close()
                phase = .failed
            }
        }
    }

    // Bound the handshake even if mounting stalls or only a partial reply arrives.
    // Closing stdin on timeout denies the swap. Rust can still detach and clean up.
    nonisolated static func waitUntilPrepared(_ handle: FileHandle, timeout: TimeInterval = 90) -> Bool {
        let deadline = ProcessInfo.processInfo.systemUptime + timeout
        var descriptor = pollfd(fd: handle.fileDescriptor, events: Int16(POLLIN), revents: 0)
        for expected in "ready".utf8 {
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            guard remaining > 0, poll(&descriptor, 1, Int32(remaining * 1000)) > 0,
                  let byte = try? handle.read(upToCount: 1), byte.first == expected else { return false }
        }
        return true
    }

    private static var cacheDirectory: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("CoBunDesktopUpdates", isDirectory: true).standardizedFileURL
    }
}
