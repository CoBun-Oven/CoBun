import Foundation

@main struct TerminalTest {
    @MainActor static func main() async throws {
        let host = DesktopTerminal()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            host.stop()
            try? FileManager.default.removeItem(at: root)
        }
        let create: [String: Any] = ["action":"open", "cwd":root.path, "cols":37]
        precondition(host.handle(create) { _ in false }?["id"] == nil)
        func openShell() -> String {
            host.handle(create) { $0 == root.resolvingSymlinksInPath().path }!["id"] as! String
        }
        func send(_ id: String, _ text: String) {
            precondition(host.handle(["action":"write","id":id,"text":text]) { _ in false } != nil)
        }
        func waitFor(_ id: String, _ value: String) async throws {
            var output = Data()
            for _ in 0..<150 {
                let result = host.handle(["action":"read","id":id]) { _ in false }!
                output.append(Data(base64Encoded: result["bytes"] as! String)!)
                if String(decoding: output, as: UTF8.self).contains(value) { return }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            fatalError("Expected shell output missing")
        }
        let first = openShell()
        send(first, "stty size\n")
        try await waitFor(first, "24 37")
        precondition(host.handle(["action":"open","cwd":root.path,"cols":401]) { _ in true } == nil)
        let second = openShell()
        precondition(first != second)
        precondition(host.handle(["action":"resize","id":first,"rows":31,"cols":89]) { _ in false } != nil)
        send(first,"pwd; stty size; export CB_PTY=first\n")
        try await waitFor(first,"31 89")
        send(second,"printf '%s/%s' \"$PWD\" \"${CB_PTY-unset}\"\n")
        try await waitFor(second,root.resolvingSymlinksInPath().path + "/unset")
        send(first,"printf '%s!' \"$CB_PTY\"\n")
        try await waitFor(first,"first!")
        send(first,"sleep 5\n")
        try await Task.sleep(nanoseconds: 100_000_000)
        send(first,"\u{03}")
        send(first,"echo $((800+43))\n")
        try await waitFor(first,"843")
        precondition(host.handle(["action":"close","id":first]) { _ in false } != nil)
        precondition(host.handle(["action":"read","id":first]) { _ in false } == nil)
        host.stop()
        precondition(host.handle(["action":"read","id":second]) { _ in false } == nil)
        print("Native PTY sessions, working directory, TTY resize, interrupt and disposal passed")
    }
}
