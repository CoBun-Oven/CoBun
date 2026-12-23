import AppKit

@main
struct ProjectFolderDropTests {
    @MainActor static func main() throws {
        let files = FileManager.default
        let folder = files.temporaryDirectory.appendingPathComponent("CoBun 中文 # " + UUID().uuidString)
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: folder) }
        let file = folder.appendingPathComponent("notes.txt")
        try Data().write(to: file)
        let page = URL(string: "http://127.0.0.1:8100/")!
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        var drop = ProjectFolderDrop()
        func capture(_ urls: [URL]) {
            board.clearContents()
            precondition(board.writeObjects(urls as [NSURL]))
            drop.capture(board, page: page, now: 1)
        }
        capture([folder])
        precondition(drop.take(on: page, now: 1.1)?.path == folder.path)
        precondition(drop.take(on: page, now: 1.2) == nil)
        capture([folder])
        precondition(drop.take(on: page, now: 4) == nil)
        capture([folder])
        precondition(drop.take(on: URL(string: "http://127.0.0.1:8101/"), now: 1) == nil)
        capture([file])
        precondition(drop.take(on: page, now: 1) == nil)
        capture([folder, file])
        precondition(drop.take(on: page, now: 1) == nil)
        board.clearContents()
        board.setString(folder.path, forType: .string)
        drop.capture(board, page: page, now: 1)
        precondition(drop.take(on: page, now: 1) == nil)
    }
}
