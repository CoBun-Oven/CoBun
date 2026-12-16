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
        let previous = CommandLine.arguments.count > 2 ? URL(fileURLWithPath: CommandLine.arguments[2]) : source
        func info(_ bundle: URL) throws -> Data {
            try Data(contentsOf: bundle.appendingPathComponent("Contents/Info.plist"))
        }
        let original = try info(previous)
        let replacement = try info(source)
        if previous != source { precondition(original != replacement) }
        try await ImageInstaller.install(source: previous, directory: dir, replacing: false) { installed in
            precondition(fm.fileExists(atPath: installed.appendingPathComponent("Contents/MacOS/CoBun").path))
        }
        func inode() throws -> UInt64 {
            let attrs = try fm.attributesOfItem(atPath: target.path)
            return (attrs[.systemFileNumber] as! NSNumber).uint64Value
        }
        let before = try inode()
        let initial = try info(target)
        precondition(initial == original)
        do {
            try await ImageInstaller.install(source: source, directory: dir, replacing: true) { _ in
                let during = try inode()
                precondition(during != before)
                let current = try info(target)
                precondition(current == replacement)
                throw Failure.simulated
            }
            fatalError("Expected launch failure")
        } catch Failure.simulated {}
        let afterRollback = try inode()
        precondition(afterRollback == before)
        let restored = try info(target)
        precondition(restored == original)
        try await ImageInstaller.install(source: source, directory: dir, replacing: true) { _ in }
        let afterUpgrade = try inode()
        precondition(afterUpgrade != before)
        let upgraded = try info(target)
        precondition(upgraded == replacement)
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
