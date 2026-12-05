import AppKit
import WebKit

private struct Runtime: Decodable { let node: String; let cli: String }

@main
final class CoBunDesktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    private var window: NSWindow!
    private let web = WKWebView()
    private var service: Process?

    static func main() {
        let app = NSApplication.shared
        let desktop = CoBunDesktop()
        app.delegate = desktop
        app.setActivationPolicy(.regular)
        withExtendedLifetime(desktop) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        web.customUserAgent = "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1"
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1120, height: 760),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "CoBun"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 480, height: 400)
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        let menu = NSMenu()
        NSApp.mainMenu = menu
        let appMenu = NSMenu()
        menu.addItem(withTitle: "CoBun", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: "退出 CoBun", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "编辑")
        menu.addItem(withTitle: "编辑", action: nil, keyEquivalent: "").submenu = edit
        for (label, action, key) in [("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"),
                                     ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
        }
        NSApp.activate(ignoringOtherApps: true)
        Task { await start() }
    }

    @MainActor private func start() async {
        do {
            let resources = Bundle.main.resourceURL!
            let runtime = try JSONDecoder().decode(Runtime.self, from: Data(contentsOf: resources.appendingPathComponent("runtime.json")))
            let files = FileManager.default
            let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let desktop = support.appendingPathComponent("CoBun Desktop", isDirectory: true)
            let legacy = support.appendingPathComponent("Orbit Desktop", isDirectory: true)
            if !files.fileExists(atPath: desktop.path), files.fileExists(atPath: legacy.path) {
                do { try files.moveItem(at: legacy, to: desktop) }
                catch { if !files.fileExists(atPath: desktop.path) { throw error } }
            }
            let directory = desktop.appendingPathComponent("聊天", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                   attributes: [.posixPermissions: 0o700])
            let output = Pipe()
            let process = Process()
            process.executableURL = URL(fileURLWithPath: runtime.node)
            process.arguments = [resources.appendingPathComponent("launch.mjs").path, runtime.cli]
            process.currentDirectoryURL = directory
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            service = process
            try process.run()
            for try await line in output.fileHandleForReading.bytes.lines {
                guard let url = try? JSONDecoder().decode(URL.self, from: Data(line.utf8)),
                      local(url), url.fragment?.hasPrefix("token=") == true else { continue }
                web.load(URLRequest(url: url))
                return
            }
        } catch {}
        let alert = NSAlert()
        alert.messageText = "无法启动本地 CoBun WebUI"
        alert.informativeText = "请检查本机的 CoBun CLI 和 Node 安装，然后重新打开。"
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func local(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1" && url.port != nil && url.user == nil && url.password == nil
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if local(url) { decisionHandler(.allow); return }
        if action.navigationType == .linkActivated && ["http", "https"].contains(url.scheme) {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }
    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }
    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        if let service, service.isRunning { service.terminate() }
    }
}
