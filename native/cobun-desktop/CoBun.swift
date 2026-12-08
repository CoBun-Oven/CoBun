import AppKit
import WebKit

private struct Runtime: Decodable { let node: String; let cli: String }

@MainActor
private final class DesktopTitlebarDragView: NSView {
    private let headerHeight: CGFloat = 54
    private var enabled = false
    private var blocked = false
    private var noDragRects: [CGRect] = []

    override var mouseDownCanMoveWindow: Bool { true }

    func update(blocked: Bool, rects: [CGRect]) {
        self.enabled = true
        self.blocked = blocked
        self.noDragRects = rects
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard enabled, !blocked, !isHidden else { return nil }
        let local = convert(point, from: superview)
        guard bounds.contains(local) else { return nil }
        let cssX = local.x
        let cssY = bounds.height - local.y
        if cssX < 78 || cssY < 0 || cssY > headerHeight { return nil }
        let cssPoint = CGPoint(x: cssX, y: cssY)
        if noDragRects.contains(where: { $0.insetBy(dx: -2, dy: -2).contains(cssPoint) }) {
            return nil
        }
        return self
    }

    override func mouseDown(with event: NSEvent) {
        guard let window else { return }
        if event.clickCount == 2 {
            let action = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick")
            if action == "Minimize" {
                window.performMiniaturize(nil)
            } else if action != "None" {
                window.performZoom(nil)
            }
            return
        }
        window.performDrag(with: event)
    }
}

@main
final class CoBunDesktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private let isChineseLanguage = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    private var window: NSWindow!
    private let rootView = NSView(frame: .zero)
    private let web = WKWebView()
    private let dragOverlay = DesktopTitlebarDragView(frame: .zero)
    private var service: Process?
    private var workspacePort: Int?
    private var allowedWorkspacePorts: Set<Int> = []
    private lazy var browserHost = DesktopBrowserHost(
        container: rootView,
        workspacePort: { [weak self] in self?.workspacePort },
        onStateChange: { [weak self] state in
            guard let self, isWorkspaceURL(web.url) else { return }
            web.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('cobun:desktop-browser', { detail: state }));",
                arguments: ["state": state], in: nil, in: .page, completionHandler: nil
            )
        }
    )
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
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopBrowser")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopWindowDrag")
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "CoBun"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.toolbar = NSToolbar(identifier: "CoBunDesktopToolbar")
        window.toolbarStyle = .unified
        window.minSize = NSSize(width: 480, height: 400)
        rootView.frame = NSRect(x: 0, y: 0, width: 1180, height: 780)
        web.frame = rootView.bounds
        web.autoresizingMask = [.width, .height]
        rootView.addSubview(web)
        _ = browserHost
        dragOverlay.frame = NSRect(x: 0, y: rootView.bounds.height - 54, width: rootView.bounds.width, height: 54)
        dragOverlay.autoresizingMask = [.width, .minYMargin]
        rootView.addSubview(dragOverlay, positioned: .above, relativeTo: nil)
        window.contentView = rootView
        if !window.setFrameAutosaveName("CoBunDesktopMainWindow") {
            window.center()
        }
        window.makeKeyAndOrderFront(nil)
        let zh = isChineseLanguage
        let menu = NSMenu()
        NSApp.mainMenu = menu
        let appMenu = NSMenu()
        menu.addItem(withTitle: "CoBun", action: nil, keyEquivalent: "").submenu = appMenu
        let prefs = appMenu.addItem(withTitle: zh ? "偏好设置…" : "Settings…", action: #selector(openPreferences), keyEquivalent: ",")
        prefs.target = self
        let update = appMenu.addItem(withTitle: zh ? "检查更新…" : "Check for Updates…", action: #selector(checkForUpdates), keyEquivalent: "")
        update.target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: zh ? "退出 CoBun" : "Quit CoBun", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fileMenu = NSMenu(title: zh ? "文件" : "File")
        menu.addItem(withTitle: zh ? "文件" : "File", action: nil, keyEquivalent: "").submenu = fileMenu
        let newChat = fileMenu.addItem(withTitle: zh ? "新建对话" : "New Chat", action: #selector(newConversation), keyEquivalent: "n")
        newChat.target = self
        let palette = fileMenu.addItem(withTitle: zh ? "命令与 Skills…" : "Commands & Skills…", action: #selector(openCommandPalette), keyEquivalent: "k")
        palette.target = self

        let edit = NSMenu(title: zh ? "编辑" : "Edit")
        menu.addItem(withTitle: zh ? "编辑" : "Edit", action: nil, keyEquivalent: "").submenu = edit
        edit.addItem(withTitle: zh ? "撤销" : "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: zh ? "重做" : "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        for (label, action, key) in [
            (zh ? "剪切" : "Cut", "cut:", "x"),
            (zh ? "复制" : "Copy", "copy:", "c"),
            (zh ? "粘贴" : "Paste", "paste:", "v"),
            (zh ? "全选" : "Select All", "selectAll:", "a"),
        ] {
            edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
        }

        let viewMenu = NSMenu(title: zh ? "视图" : "View")
        menu.addItem(withTitle: zh ? "视图" : "View", action: nil, keyEquivalent: "").submenu = viewMenu
        let sidebarItem = viewMenu.addItem(withTitle: zh ? "展开 / 折叠左侧栏" : "Toggle Sidebar", action: #selector(toggleSidebar), keyEquivalent: "b")
        sidebarItem.target = self
        let workbenchItem = viewMenu.addItem(withTitle: zh ? "展开 / 收起工作台" : "Toggle Workbench", action: #selector(toggleWorkbench), keyEquivalent: "\\")
        workbenchItem.target = self

        let windowMenu = NSMenu(title: zh ? "窗口" : "Window")
        menu.addItem(withTitle: zh ? "窗口" : "Window", action: nil, keyEquivalent: "").submenu = windowMenu
        windowMenu.addItem(withTitle: zh ? "最小化" : "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: zh ? "缩放" : "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windowMenu
        NSApp.activate(ignoringOtherApps: true)
        updater.start()
        Task { await start() }
    }

    private func prepareDesktopLogURL() -> (url: URL, handle: FileHandle?) {
        let files = FileManager.default
        let library = files.urls(for: .libraryDirectory, in: .userDomainMask)[0]
        let logDir = library.appendingPathComponent("Logs/CoBun", isDirectory: true)
        let logFile = logDir.appendingPathComponent("desktop.log")
        try? files.createDirectory(at: logDir, withIntermediateDirectories: true,
                                   attributes: [.posixPermissions: 0o700])
        if let attrs = try? files.attributesOfItem(atPath: logFile.path),
           let size = attrs[.size] as? NSNumber, size.intValue > 1_048_576 {
            try? Data().write(to: logFile)
        }
        if !files.fileExists(atPath: logFile.path) {
            files.createFile(atPath: logFile.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        let handle = try? FileHandle(forWritingTo: logFile)
        _ = try? handle?.seekToEnd()
        return (logFile, handle)
    }

    @MainActor private func start() async {
        let (logURL, logHandle) = prepareDesktopLogURL()
        var failureDetail = ""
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
            var env = ProcessInfo.processInfo.environment
            env["COBUN_DESKTOP_HOST_PID"] = String(ProcessInfo.processInfo.processIdentifier)
            process.environment = env
            process.standardOutput = output
            process.standardError = logHandle ?? FileHandle.nullDevice
            service = process
            try process.run()
            for try await line in output.fileHandleForReading.bytes.lines {
                guard let url = try? JSONDecoder().decode(URL.self, from: Data(line.utf8)),
                      local(url), url.fragment?.hasPrefix("token=") == true else { continue }
                if let port = url.port {
                    workspacePort = port
                    allowedWorkspacePorts.insert(port)
                }
                web.load(URLRequest(url: url))
                return
            }
        } catch {
            failureDetail = error.localizedDescription
        }
        if failureDetail.isEmpty, let tail = try? String(contentsOf: logURL, encoding: .utf8).split(separator: "\n").last {
            failureDetail = String(tail)
        }
        let alert = NSAlert()
        alert.messageText = isChineseLanguage ? "无法启动本地 CoBun WebUI" : "Failed to start local CoBun WebUI"
        let detailLine = failureDetail.isEmpty ? "" : "\n\n\(failureDetail)"
        alert.informativeText = (isChineseLanguage
            ? "请检查 CoBun 安装或查看日志：\(logURL.path)"
            : "Please check your CoBun installation or inspect log: \(logURL.path)") + detailLine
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

    @MainActor private func sendDesktopCommand(_ command: String) {
        guard isWorkspaceURL(web.url) else { return }
        web.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('cobun:desktop-command', { detail: command }));",
            arguments: ["command": command], in: nil, in: .page, completionHandler: nil
        )
    }

    @MainActor @objc private func openPreferences() { sendDesktopCommand("settings") }
    @MainActor @objc private func newConversation() { sendDesktopCommand("new-chat") }
    @MainActor @objc private func openCommandPalette() { sendDesktopCommand("command-palette") }
    @MainActor @objc private func toggleSidebar() { sendDesktopCommand("toggle-sidebar") }
    @MainActor @objc private func toggleWorkbench() { sendDesktopCommand("toggle-workbench") }

    @MainActor @objc private func checkForUpdates() {
        guard isWorkspaceURL(web.url) else { return }
        web.evaluateJavaScript("window.dispatchEvent(new Event('cobun:show-update-settings'));")
        updater.checkFromMenu()
    }

    private func isWorkspaceURL(_ url: URL?) -> Bool {
        guard let url, local(url), let port = url.port else { return false }
        return port == workspacePort || allowedWorkspacePorts.contains(port)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              message.webView === web, isWorkspaceURL(message.frameInfo.request.url), isWorkspaceURL(web.url),
              let body = message.body as? [String: Any] else {
            replyHandler(nil, "Invalid CoBun desktop request.")
            return
        }
        if message.name == "cobunDesktopBrowser" {
            let (result, error) = browserHost.handle(body)
            replyHandler(result, error)
            return
        }
        if message.name == "cobunDesktopWindowDrag" {
            let blocked = (body["blocked"] as? Bool) ?? false
            let rawRects = (body["rects"] as? [[String: Any]]) ?? []
            let rects: [CGRect] = rawRects.compactMap { item in
                guard let x = (item["x"] as? NSNumber)?.doubleValue,
                      let y = (item["y"] as? NSNumber)?.doubleValue,
                      let w = (item["width"] as? NSNumber)?.doubleValue,
                      let h = (item["height"] as? NSNumber)?.doubleValue,
                      w > 0, h > 0 else { return nil }
                return CGRect(x: x, y: y, width: w, height: h)
            }
            dragOverlay.update(blocked: blocked, rects: rects)
            replyHandler(["ok": true], nil)
            return
        }
        guard message.name == "cobunDesktopUpdate",
              let action = body["action"] as? String else {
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
        if local(url) {
            if view === web,
               action.targetFrame?.isMainFrame != false,
               url.fragment?.hasPrefix("token=") == true,
               let port = url.port {
                allowedWorkspacePorts.insert(port)
                if port != workspacePort {
                    workspacePort = port
                    _ = browserHost.handle(["action": "close"])
                }
            }
            decisionHandler(.allow)
            return
        }
        if action.navigationType == .linkActivated && ["http", "https"].contains(url.scheme) {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }
    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: isChineseLanguage ? "继续" : "Continue")
        alert.addButton(withTitle: isChineseLanguage ? "取消" : "Cancel")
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
        browserHost.stop()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopUpdate", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopBrowser", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopWindowDrag", contentWorld: .page)
        if let service, service.isRunning {
            service.terminate()
            let deadline = Date().addingTimeInterval(1.2)
            while service.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if service.isRunning {
                kill(service.processIdentifier, SIGKILL)
            }
        }
    }
}
