import AppKit
import WebKit

/// WebKit omits absolute paths from File. Keep one external drop until the
/// workspace's folder target claims it, never a path supplied by page content.
struct ProjectFolderDrop {
    private var pending: (folder: URL, page: URL, uptime: TimeInterval)?

    mutating func capture(_ pasteboard: NSPasteboard, page: URL?,
                          now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        pending = nil
        guard let page, let items = pasteboard.pasteboardItems, items.count == 1,
              let value = items.first?.string(forType: .fileURL),
              let folder = URL(string: value), folder.isFileURL, folder.path.hasPrefix("/") else { return }
        pending = (folder, page, now)
    }

    mutating func take(on page: URL?, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> URL? {
        defer { pending = nil }
        guard let pending, pending.page == page, (0...2).contains(now - pending.uptime),
              let values = try? pending.folder.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey]),
              values.isDirectory == true, values.isPackage != true else { return nil }
        return pending.folder
    }
}

@MainActor
final class WorkspaceWebView: WKWebView {
    private var drop = ProjectFolderDrop()

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        drop.capture(sender.draggingPasteboard, page: sender.draggingSource == nil ? url : nil)
        // Keep WebKit's hit testing, file attachments and ordinary text drops intact.
        let accepted = super.performDragOperation(sender)
        if !accepted { drop = ProjectFolderDrop() }
        return accepted
    }

    func takeDroppedFolder() -> URL? { drop.take(on: url) }
}
