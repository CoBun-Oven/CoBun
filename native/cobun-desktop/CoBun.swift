import AppKit
import WebKit

private struct Runtime: Decodable { let node: String; let cli: String }

@main
final class CoBunDesktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private var window: NSWindow!
    private let web = WKWebView()
    private var service: Process?
    private var workspacePort: Int?
    private lazy var updater = DesktopUpdater(runtime: { [unowned self] in
        let (_, node, cli) = try runtimeLocations()
        return (node, cli)
    }, onChange: { [weak self] state in
        guard let self, isWorkspaceURL(web.url) else { return }
        web.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('cobun:desktop-update', { detail: state }));",
            arguments: ["state": state], in: nil, in: .page, completionHandler: nil
        )
    })

    static func main() {
        let app = NSApplication.shared
        let desktop = CoBunDesktop()
        app.delegate = desktop
        app.setActivationPolicy(.regular)
        withExtendedLifetime(desktop) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        web.customUserAgent = "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1"
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopUpdate")
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1120, height: 760),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "CoBun"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.toolbar = NSToolbar(identifier: "CoBunDesktopToolbar")
        window.toolbarStyle = .unified
        window.minSize = NSSize(width: 480, height: 400)
        window.contentView = web
        window.center()
        window.makeKeyAndOrderFront(nil)
        let menu = NSMenu()
        NSApp.mainMenu = menu
        let appMenu = NSMenu()
        menu.addItem(withTitle: "CoBun", action: nil, keyEquivalent: "").submenu = appMenu
        let update = appMenu.addItem(withTitle: "检查更新…", action: #selector(checkForUpdates), keyEquivalent: "")
        update.target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 CoBun", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "编辑")
        menu.addItem(withTitle: "编辑", action: nil, keyEquivalent: "").submenu = edit
        for (label, action, key) in [("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"),
                                     ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
        }
        NSApp.activate(ignoringOtherApps: true)
        updater.start()
        Task { await start() }
    }

    @MainActor private func start() async {
        do {
            let (resources, node, cli) = try runtimeLocations()
            let files = FileManager.default
            let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            let desktop = support.appendingPathComponent("CoBun Desktop", isDirectory: true)
            let directory = desktop.appendingPathComponent("聊天", isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                   attributes: [.posixPermissions: 0o700])
            let output = Pipe()
            let process = Process()
            process.executableURL = node
            process.arguments = [resources.appendingPathComponent("launch.mjs").path, cli.path]
            process.currentDirectoryURL = directory
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            service = process
            try process.run()
            for try await line in output.fileHandleForReading.bytes.lines {
                guard let url = try? JSONDecoder().decode(URL.self, from: Data(line.utf8)),
                      local(url), url.fragment?.hasPrefix("token=") == true else { continue }
                workspacePort = url.port
                web.load(URLRequest(url: url))
                return
            }
        } catch {}
        let alert = NSAlert()
        alert.messageText = "无法启动本地 CoBun WebUI"
        alert.informativeText = "请检查 CoBun 安装，再重新打开。"
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func runtimeLocations() throws -> (resources: URL, node: URL, cli: URL) {
        guard let resources = Bundle.main.resourceURL else { throw CocoaError(.fileNoSuchFile) }
        let manifest = resources.appendingPathComponent("runtime.json")
        let runtime = try JSONDecoder().decode(Runtime.self, from: Data(contentsOf: manifest))
        return (
            resources,
            URL(fileURLWithPath: runtime.node, relativeTo: resources).standardizedFileURL,
            URL(fileURLWithPath: runtime.cli, relativeTo: resources).standardizedFileURL
        )
    }

    @MainActor @objc private func checkForUpdates() {
        guard isWorkspaceURL(web.url) else { return }
        web.evaluateJavaScript("window.dispatchEvent(new Event('cobun:show-update-settings'));")
        updater.checkFromMenu()
    }

    private func isWorkspaceURL(_ url: URL?) -> Bool {
        guard let url, let workspacePort else { return false }
        return local(url) && url.port == workspacePort
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.name == "cobunDesktopUpdate", message.frameInfo.isMainFrame,
              message.webView === web, isWorkspaceURL(message.frameInfo.request.url), isWorkspaceURL(web.url),
              let body = message.body as? [String: Any], let action = body["action"] as? String else {
            replyHandler(nil, "Invalid CoBun desktop update request.")
            return
        }
        switch action {
        case "read":
            break
        case "setAutomatic":
            guard let enabled = body["enabled"] as? Bool else {
                replyHandler(nil, "Invalid CoBun desktop update setting.")
                return
            }
            updater.setAutomatic(enabled)
        case "update":
            updater.performAction()
        default:
            replyHandler(nil, "Unknown CoBun desktop update action.")
            return
        }
        replyHandler(updater.state, nil)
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
        updater.stop()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopUpdate", contentWorld: .page)
        if let service, service.isRunning { service.terminate() }
    }
}
