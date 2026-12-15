import AppKit

/// Copy into the destination volume first. Keep the original bundle until Launch Services accepts the new one.
enum ImageInstaller {
    private static let files = FileManager.default
    private static let identity = "com.cobun-oven.desktop.local"

    private static func existingApp(_ url: URL) throws -> Bool {
        guard files.fileExists(atPath: url.path) else { return false }
        let info = try url.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey])
        guard info.isDirectory == true, info.isSymbolicLink == false,
              Bundle(url: url)?.bundleIdentifier == identity else { throw CocoaError(.fileWriteFileExists) }
        return true
    }

    private static func running(_ target: URL) -> Bool {
        NSRunningApplication.runningApplications(withBundleIdentifier: identity).contains {
            $0.bundleURL?.path == target.path && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier
        }
    }

    private static func verify(_ app: URL) throws {
        guard try existingApp(app) else { throw CocoaError(.fileReadNoSuchFile) }
        let check = Process()
        check.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
        check.arguments = ["--verify", "--strict", "--deep", app.path]
        try check.run()
        check.waitUntilExit()
        guard check.terminationStatus == 0 else { throw CocoaError(.fileReadCorruptFile) }
    }

    static func install(source: URL, directory: URL, replacing: Bool,
                        launch: (URL) async throws -> Void) async throws {
        let target = directory.appendingPathComponent("CoBun.app")
        guard try directory.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false else {
            throw CocoaError(.fileWriteNoPermission)
        }
        let scratch = directory.appendingPathComponent(".CoBun-install-" + UUID().uuidString)
        try files.createDirectory(at: scratch, withIntermediateDirectories: false,
                                  attributes: [.posixPermissions: 0o700])
        let candidate = scratch.appendingPathComponent("CoBun.app")
        var containsBackup = false
        defer { if !containsBackup { try? files.removeItem(at: scratch) } }
        try await Task.detached(priority: .userInitiated) {
            try files.copyItem(at: source, to: candidate)
            try verify(candidate)
        }.value
        guard try existingApp(target) == replacing else { throw CocoaError(.fileWriteFileExists) }
        guard !running(target) else { throw CocoaError(.fileWriteNoPermission) }
        let flags = UInt32(replacing ? RENAME_SWAP : RENAME_EXCL)
        guard renamex_np(candidate.path, target.path, flags) == 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
        containsBackup = replacing
        do {
            try await launch(target)
        } catch {
            if replacing {
                guard renamex_np(candidate.path, target.path, UInt32(RENAME_SWAP)) == 0 else {
                    // Never discard the only copy of the original if the volume became unavailable.
                    throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: candidate.path])
                }
                containsBackup = false
            }
            throw error
        }
        containsBackup = false
    }

    @MainActor
    static func offer(source: URL, chinese zh: Bool) async {
        defer { NSApp.terminate(nil) }
        let alert = NSAlert()
        guard let volume = try? source.resourceValues(forKeys: [.volumeURLKey]).volume,
              volume.deletingLastPathComponent().path == "/Volumes",
              source.deletingLastPathComponent().path == volume.path,
              (try? files.destinationOfSymbolicLink(atPath: volume.appendingPathComponent("Applications").path)) == "/Applications",
              files.fileExists(atPath: volume.appendingPathComponent(".background.tiff").path) else {
            alert.messageText = zh ? "请先将 CoBun 拖到「应用程序」再打开" : "Drag CoBun to Applications before opening it"
            alert.runModal()
            return
        }
        let system = URL(fileURLWithPath: "/Applications", isDirectory: true)
        let user = files.homeDirectoryForCurrentUser.appendingPathComponent("Applications")
        let systemInstalled = files.fileExists(atPath: system.appendingPathComponent("CoBun.app").path)
        let userInstalled = files.fileExists(atPath: user.appendingPathComponent("CoBun.app").path)
        let destination = !systemInstalled && (userInstalled || !files.isWritableFile(atPath: system.path)) ? user : system
        let replacing = systemInstalled || userInstalled
        let target = destination.appendingPathComponent("CoBun.app")
        if running(target) {
            alert.messageText = zh ? "请先退出已安装的 CoBun，再重新安装" : "Quit the installed copy of CoBun and try again"
            alert.runModal()
            return
        }
        alert.messageText = replacing ? (zh ? "替换已安装的 CoBun？" : "Replace the installed CoBun?") :
            (zh ? "将 CoBun 安装到「应用程序」？" : "Install CoBun in Applications?")
        alert.informativeText = target.path + "\n" + (zh ? "保留聊天记录和项目，安装后打开 CoBun" : "Keep chats and projects and open CoBun after installation")
        alert.addButton(withTitle: replacing ? (zh ? "替换并打开" : "Replace and Open") : (zh ? "安装并打开" : "Install and Open"))
        alert.addButton(withTitle: zh ? "取消" : "Cancel").keyEquivalent = "\u{1b}"
        alert.showsSuppressionButton = true
        alert.suppressionButton?.title = zh ? "完成后推出磁盘" : "Eject disk when done"
        alert.suppressionButton?.state = .on
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        do {
            if destination == user && !userInstalled {
                try files.createDirectory(at: user, withIntermediateDirectories: true)
            }
            try await install(source: source, directory: destination, replacing: replacing) { url in
                let config = NSWorkspace.OpenConfiguration()
                config.createsNewApplicationInstance = true
                _ = try await NSWorkspace.shared.openApplication(at: url, configuration: config)
            }
            if alert.suppressionButton?.state == .on {
                // The installer must release its executable before the volume can be ejected.
                let eject = Process()
                eject.executableURL = URL(fileURLWithPath: "/bin/sh")
                eject.currentDirectoryURL = URL(fileURLWithPath: "/")
                eject.arguments = ["-c", "sleep 2 && exec /usr/sbin/diskutil eject \"$1\"", "CoBun", volume.path]
                try? eject.run()
            }
        } catch {
            let errorAlert = NSAlert(error: error)
            errorAlert.messageText = zh ? "无法完成安装，请在访达中检查「应用程序」" : "Check Applications in Finder to finish installing CoBun"
            errorAlert.runModal()
        }
    }
}
