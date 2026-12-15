import Foundation

@main
struct ImageInstallerTests {
    enum Failure: Error { case simulated }

    static func main() async throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".noindex")
        try fm.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: dir) }
        let source = URL(fileURLWithPath: CommandLine.arguments[1])
        let target = dir.appendingPathComponent("CoBun.app")
        let marker = target.appendingPathComponent("Contents/Resources/previous")
        try await ImageInstaller.install(source: source, directory: dir, replacing: false) { installed in
            precondition(fm.fileExists(atPath: installed.appendingPathComponent("Contents/MacOS/CoBun").path))
        }
        try Data("previous".utf8).write(to: marker)
        do {
            try await ImageInstaller.install(source: source, directory: dir, replacing: true) { _ in
                precondition(!fm.fileExists(atPath: marker.path))
                throw Failure.simulated
            }
            fatalError("Expected launch failure")
        } catch Failure.simulated {}
        let restored = try Data(contentsOf: marker)
        precondition(restored == Data("previous".utf8))
        try await ImageInstaller.install(source: source, directory: dir, replacing: true) { _ in }
        precondition(!fm.fileExists(atPath: marker.path))
        try fm.removeItem(at: target)
        try fm.createSymbolicLink(at: target, withDestinationURL: source)
        do {
            try await ImageInstaller.install(source: source, directory: dir, replacing: true) { _ in
                fatalError("Replaced symlink")
            }
            fatalError("Expected rejection")
        } catch CocoaError.fileWriteFileExists {}
        let alias = dir.appendingPathComponent("Applications")
        try fm.createSymbolicLink(at: alias, withDestinationURL: dir)
        do {
            try await ImageInstaller.install(source: source, directory: alias, replacing: true) { _ in
                fatalError("Installed through symlink")
            }
            fatalError("Expected symlink directory rejection")
        } catch CocoaError.fileWriteNoPermission {}
        try fm.removeItem(at: alias)
        let remaining = try fm.contentsOfDirectory(atPath: dir.path)
        precondition(remaining == ["CoBun.app"])
        print("Verified clean install, replacement, rollback and symlink rejection")
    }
}
