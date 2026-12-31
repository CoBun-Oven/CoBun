import AppKit
import WebKit

private struct Runtime: Decodable { let node: String; let cli: String }

@main
final class CoBunDesktop: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandlerWithReply {
    // Match CoBun canvas (#fffefb light / #191715 dark) before WebKit paints.
    private static let warmCanvas = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 25.0 / 255.0, green: 23.0 / 255.0, blue: 21.0 / 255.0, alpha: 1.0)
            : NSColor(srgbRed: 255.0 / 255.0, green: 254.0 / 255.0, blue: 251.0 / 255.0, alpha: 1.0)
    }
    private let isChineseLanguage = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    private var window: NSWindow!
    private let rootView = NSView(frame: .zero)
    private let web = WorkspaceWebView()
    private let sidebarMaterial = SidebarMaterial()
    private let sidebarDrag = SidebarDragOverlay()
    private let deskRail = DeskRail()
    private var browserEscapeMonitor: Any?
    private var windowResignObserver: NSObjectProtocol?
    private let terminal = DesktopTerminal()
    private let dragOverlay = DesktopTitlebarDragView(frame: .zero)
    private var service: Process?
    private var servicePort: Int?
    private let shutdown = WorkspaceShutdown()
    private var shuttingDown = false
    private var workspaceReady = false
    private var workspaceEntry: URL?
    private var recovery = WorkspaceRecovery()
    private var retryTask: Task<Void, Never>?
    private var recoveryAlert: NSAlert?

    private weak var paletteItem: NSMenuItem?
    private var activeLogURL: URL?
    private var pendingAttentionCount = 0
    private var workspacePort: Int?
    private var allowedWorkspacePorts: Set<Int> = []
    private var installingFromImage = false
    private lazy var browserHost = DesktopBrowserHost(
        container: rootView,
        windowProvider: { [weak self] in self?.window },
        isChinese: isChineseLanguage,
        allowedWorkspacePorts: { [weak self] in
            guard let self else { return [] }
            var ports = self.allowedWorkspacePorts
            if let current = self.workspacePort { ports.insert(current) }
            return ports
        },
        pageZoom: { [weak self] in self?.web.pageZoom ?? 1.0 },
        onStateChange: { [weak self] state in
            guard let self, isWorkspaceURL(web.url) else { return }
            web.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('cobun:desktop-browser', { detail: state }));",
                arguments: ["state": state], in: nil, in: .page, completionHandler: nil
            )
        },
        onElementPicked: { [weak self] element in
            guard let self, isWorkspaceURL(web.url) else { return }
            if window?.firstResponder !== web {
                window?.makeFirstResponder(web)
            }
            web.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('cobun:desktop-browser-picked', { detail: element }));",
                arguments: ["element": element], in: nil, in: .page, completionHandler: nil
            )
        }
    )
    private lazy var updater = DesktopUpdater(onChange: { [weak self] state in
        guard let self, isWorkspaceURL(web.url) else { return }
        web.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('cobun:desktop-update', { detail: state }));",
            arguments: ["state": state], in: nil, in: .page, completionHandler: nil
        )
    })
    private lazy var backgroundStatus = DesktopBackgroundStatus(
        chinese: isChineseLanguage,
        onActivateWorkspace: { [weak self] in
            self?.returnToWorkspace()
        },
        onSelectTarget: { [weak self] sessionId, projectPath in
            self?.activateNotificationSession(sessionId: sessionId, projectPath: projectPath)
        }
    )

    static func main() {
        let app = NSApplication.shared
        let desktop = CoBunDesktop()
        app.delegate = desktop
        app.setActivationPolicy(.regular)
        withExtendedLifetime(desktop) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let path = Bundle.main.bundleURL.path
        if path.contains("/AppTranslocation/") || path.hasPrefix("/Volumes/CoBun/") ||
            (try? Bundle.main.bundleURL.resourceValues(forKeys: [.volumeIsReadOnlyKey]).volumeIsReadOnly) == true {
            installingFromImage = true
            Task { @MainActor in
                await ImageInstaller.offer(source: Bundle.main.bundleURL, chinese: isChineseLanguage)
            }
            return
        }
        web.customUserAgent = "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1"
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopUpdate")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopTerminal")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopBrowser")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopWindowDrag")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopSidebarDrag")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopNotify")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopMode")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunProjectFolder")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDeskRail")
        web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "cobunDesktopHaptic")
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.title = "CoBun"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = Self.warmCanvas
        window.toolbar = NSToolbar(identifier: "CoBunDesktopToolbar")
        window.toolbarStyle = .unified
        window.minSize = NSSize(width: 480, height: 400)
        rootView.frame = NSRect(x: 0, y: 0, width: 1180, height: 780)
        web.frame = rootView.bounds
        web.autoresizingMask = [.width, .height]
        web.underPageBackgroundColor = Self.warmCanvas
        rootView.addSubview(web)
        sidebarMaterial.install(behind: web)
        _ = browserHost
        dragOverlay.pageZoom = { [weak self] in self?.web.pageZoom ?? 1.0 }
        dragOverlay.hoverTarget = web
        updateDragOverlayFrame()
        dragOverlay.onWorkbenchDoubleClick = { [weak self] in
            guard let self, !shuttingDown, isWorkspaceURL(web.url), web.url?.port == workspacePort else { return }
            web.evaluateJavaScript("window.dispatchEvent(new Event('cobun:workbench-focus'))")
        }
        dragOverlay.autoresizingMask = [.width, .minYMargin]
        rootView.addSubview(dragOverlay, positioned: .above, relativeTo: nil)
        window.contentView = rootView
        windowResignObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didResignKeyNotification,
            object: window,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.dragOverlay.clearHover()
            }
        }
        deskRail.pageZoom = dragOverlay.pageZoom
        deskRail.onChange = { [weak self] action in
            guard let self, !shuttingDown, isWorkspaceURL(web.url), web.url?.port == workspacePort else { return }
            var detail = deskRail.detail
            switch action {
            case .layout: break
            case .select(let id): detail["select"] = id
            }
            web.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('cobun:rail', { detail }));",
                arguments: ["detail": detail], in: nil, in: .page, completionHandler: nil
            )
        }
        deskRail.observe(window)
        // Native web content has its own responder chain outside the workspace document.
        browserEscapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard event.keyCode == 53, !event.isARepeat, let self, event.window === window,
                  let responder = window.firstResponder as? NSView,
                  responder.isDescendant(of: browserHost.browserWebView),
                  (responder as? NSTextInputClient)?.hasMarkedText() != true,
                  !shuttingDown, isWorkspaceURL(web.url) else { return event }
            web.evaluateJavaScript("window.dispatchEvent(new Event('cobun:browser-escape'))")
            return event
        }
        if !window.setFrameAutosaveName("CoBunDesktopMainWindow") {
            window.center()
        }
        window.makeKeyAndOrderFront(nil)
        let zh = isChineseLanguage
        let menu = NSMenu()
        NSApp.mainMenu = menu
        let appMenu = NSMenu()
        menu.addItem(withTitle: "CoBun", action: nil, keyEquivalent: "").submenu = appMenu
        appMenu.addItem(withTitle: zh ? "关于 CoBun" : "About CoBun", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        let prefs = appMenu.addItem(withTitle: zh ? "偏好设置…" : "Settings…", action: #selector(openPreferences), keyEquivalent: ",")
        prefs.target = self
        let update = appMenu.addItem(withTitle: zh ? "检查更新…" : "Check for Updates…", action: #selector(checkForUpdates), keyEquivalent: "")
        update.target = self
        let cli = appMenu.addItem(withTitle: zh ? "安装命令行工具…" : "Install Command Line Tool…", action: #selector(installCLI), keyEquivalent: "")
        cli.target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: zh ? "隐藏 CoBun" : "Hide CoBun", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: zh ? "隐藏其他" : "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: zh ? "全部显示" : "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: zh ? "退出 CoBun" : "Quit CoBun", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fileMenu = NSMenu(title: zh ? "文件" : "File")
        menu.addItem(withTitle: zh ? "文件" : "File", action: nil, keyEquivalent: "").submenu = fileMenu
        let newChat = fileMenu.addItem(withTitle: zh ? "新建对话" : "New Chat", action: #selector(newConversation), keyEquivalent: "n")
        newChat.target = self
        let palette = fileMenu.addItem(withTitle: zh ? "命令与 Skills…" : "Commands & Skills…", action: #selector(openCommandPalette), keyEquivalent: "k")
        palette.target = self
        paletteItem = palette
        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: zh ? "关闭窗口" : "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")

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
        let focusAddressItem = viewMenu.addItem(withTitle: zh ? "聚焦浏览器地址栏" : "Focus Browser Address Bar", action: #selector(focusBrowserAddress), keyEquivalent: "l")
        focusAddressItem.target = self
        let newTabItem = viewMenu.addItem(withTitle: zh ? "新建浏览器标签页" : "New Browser Tab", action: #selector(newBrowserTab), keyEquivalent: "t")
        newTabItem.target = self
        let findItem = viewMenu.addItem(withTitle: zh ? "在浏览器页面中查找…" : "Find in Browser Page…", action: #selector(findInBrowser), keyEquivalent: "f")
        findItem.target = self
        let inspectItem = viewMenu.addItem(withTitle: zh ? "点选浏览器元素到对话" : "Inspect Browser Element", action: #selector(inspectBrowserElement), keyEquivalent: "i")
        inspectItem.keyEquivalentModifierMask = [.command, .shift]
        inspectItem.target = self
        let profileItem = viewMenu.addItem(withTitle: zh ? "切换浏览器持久 / 无痕模式" : "Toggle Browser Persistent / Private Mode", action: #selector(toggleBrowserProfile), keyEquivalent: "p")
        profileItem.keyEquivalentModifierMask = [.command, .shift]
        profileItem.target = self
        viewMenu.addItem(.separator())
        let reloadBrowserItem = viewMenu.addItem(withTitle: zh ? "刷新浏览器页面" : "Reload Browser Page", action: #selector(reloadBrowser), keyEquivalent: "r")
        reloadBrowserItem.target = self
        let backBrowserItem = viewMenu.addItem(withTitle: zh ? "浏览器后退" : "Browser Back", action: #selector(browserBack), keyEquivalent: "[")
        backBrowserItem.target = self
        let forwardBrowserItem = viewMenu.addItem(withTitle: zh ? "浏览器前进" : "Browser Forward", action: #selector(browserForward), keyEquivalent: "]")
        forwardBrowserItem.target = self
        viewMenu.addItem(.separator())
        let actualSizeItem = viewMenu.addItem(withTitle: zh ? "实际大小" : "Actual Size", action: #selector(resetPageZoom), keyEquivalent: "0")
        actualSizeItem.target = self
        let zoomInItem = viewMenu.addItem(withTitle: zh ? "放大" : "Zoom In", action: #selector(zoomInPage), keyEquivalent: "=")
        zoomInItem.target = self
        let zoomOutItem = viewMenu.addItem(withTitle: zh ? "缩小" : "Zoom Out", action: #selector(zoomOutPage), keyEquivalent: "-")
        zoomOutItem.target = self
        viewMenu.addItem(.separator())
        let fullScreenItem = viewMenu.addItem(withTitle: zh ? "进入全屏幕" : "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullScreenItem.keyEquivalentModifierMask = [.command, .control]

        let windowMenu = NSMenu(title: zh ? "窗口" : "Window")
        menu.addItem(withTitle: zh ? "窗口" : "Window", action: nil, keyEquivalent: "").submenu = windowMenu
        windowMenu.addItem(withTitle: zh ? "最小化" : "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: zh ? "缩放" : "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windowMenu
        NSApp.activate(ignoringOtherApps: true)
        if CommandLine.arguments.contains("--update-rolled-back") {
            let alert = NSAlert()
            alert.messageText = zh ? "更新未完成，已重新打开 CoBun" : "The update did not finish. CoBun has reopened."
            alert.beginSheetModal(for: window)
        }
        updater.start()
        backgroundStatus.installNotificationDelegateIfAvailable()
        Task { await start() }
    }

    @objc private func installCLI() {
        let files = FileManager.default
        let zh = isChineseLanguage
        let alert = NSAlert()
        let directory = files.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin")
        let link = directory.appendingPathComponent("cobun")
        do {
            guard let launcher = Bundle.main.url(forResource: "cobun", withExtension: nil),
                  files.isExecutableFile(atPath: launcher.path) else { throw CocoaError(.fileNoSuchFile) }
            if files.fileExists(atPath: "/usr/local/bin/cobun") {
                alert.messageText = zh ? "已有 /usr/local/bin/cobun，已保留原命令" : "Kept your existing /usr/local/bin/cobun"
            } else {
                if link.resolvingSymlinksInPath() != launcher.resolvingSymlinksInPath() {
                    try files.createDirectory(at: directory, withIntermediateDirectories: true)
                    try files.createSymbolicLink(at: link, withDestinationURL: launcher)
                }
                alert.messageText = zh ? "命令行工具已就绪" : "Command line tool ready"
                alert.informativeText = zh ? "运行 ~/.local/bin/cobun，或将 ~/.local/bin 加入 PATH" : "Run ~/.local/bin/cobun or add ~/.local/bin to PATH"
            }
        } catch {
            alert.messageText = zh ? "无法创建命令行入口，已有文件会保留" : "Cannot create the command line link. Existing files are preserved."
            alert.informativeText = error.localizedDescription
        }
        alert.beginSheetModal(for: window)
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
        clearWorkspaceRecovery()
        deskRail.reset()
        allowedWorkspacePorts.removeAll()
        workspacePort = nil
        workspaceReady = false
        servicePort = nil
        let (logURL, logHandle) = prepareDesktopLogURL()
        activeLogURL = logURL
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
            defer { try? output.fileHandleForReading.close() }
            let process = Process()
            process.executableURL = node
            process.arguments = [resources.appendingPathComponent("launch.mjs").path, cli.path]
            process.currentDirectoryURL = directory
            var env = ProcessInfo.processInfo.environment
            env["COBUN_DESKTOP_HOST_PID"] = String(ProcessInfo.processInfo.processIdentifier)
            process.environment = env
            process.standardOutput = output
            process.standardError = logHandle ?? FileHandle.nullDevice
            process.terminationHandler = { [weak self] terminated in
                Task { @MainActor [weak self] in
                    self?.handleUnexpectedServiceExit(terminated)
                }
            }
            service = process
            try process.run()
            for try await line in output.fileHandleForReading.bytes.lines {
                guard let url = try? JSONDecoder().decode(URL.self, from: Data(line.utf8)),
                      isValidWorkspaceHandoffURL(url) else { continue }
                if let port = url.port {
                    servicePort = port
                    workspacePort = port
                    allowedWorkspacePorts.insert(port)
                }
                guard !shuttingDown else { return }
                guard service === process, process.isRunning else { break }
                workspaceEntry = url
                workspaceReady = true
                web.load(URLRequest(url: url))
                return
            }
        } catch {
            failureDetail = error.localizedDescription
        }
        if shuttingDown { return }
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

    @MainActor private func handleUnexpectedServiceExit(_ terminated: Process) {
        guard service === terminated else { return }
        let exitedPort = servicePort
        service = nil
        servicePort = nil
        clearWorkspaceRecovery()
        guard !shuttingDown, workspaceReady else { return }
        if let exitedPort, let currentPort = workspacePort, currentPort != exitedPort {
            allowedWorkspacePorts.remove(exitedPort)
            return
        }
        if terminated.terminationReason == .exit && terminated.terminationStatus == 0 {
            return
        }
        workspaceReady = false
        backgroundStatus.stop()
        browserHost.closeSession()
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = isChineseLanguage ? "本地 CoBun 服务已意外退出" : "Local CoBun service stopped unexpectedly"
        let logPath = activeLogURL?.path ?? "~/Library/Logs/CoBun/desktop.log"
        alert.informativeText = isChineseLanguage
            ? "退出码：\(terminated.terminationStatus)。你可以重新启动本地服务，或查看日志：\(logPath)"
            : "Exit code: \(terminated.terminationStatus). Restart the local service or inspect log: \(logPath)"
        alert.addButton(withTitle: isChineseLanguage ? "重启服务" : "Restart")
        alert.addButton(withTitle: isChineseLanguage ? "退出" : "Quit")
        if alert.runModal() == .alertFirstButtonReturn {
            Task { await start() }
        } else {
            NSApp.terminate(nil)
        }
    }

    @MainActor private func updateDragOverlayFrame() {
        let height = ceil(DesktopTitlebarDragView.baseHeaderHeight * max(web.pageZoom, 0.25))
        dragOverlay.frame = NSRect(x: 0, y: max(0, rootView.bounds.height - height), width: rootView.bounds.width, height: height)
    }

    @MainActor private func setPageZoom(_ value: CGFloat) {
        let clamped = min(2.0, max(0.6, (value * 10).rounded() / 10))
        web.pageZoom = clamped
        sidebarMaterial.zoomChanged()
        deskRail.zoomChanged()
        updateDragOverlayFrame()
    }

    @MainActor @objc private func resetPageZoom() { setPageZoom(1.0) }
    @MainActor @objc private func zoomInPage() { setPageZoom(web.pageZoom + 0.1) }
    @MainActor @objc private func zoomOutPage() { setPageZoom(web.pageZoom - 0.1) }

    @MainActor private func clearDockAttention() {
        pendingAttentionCount = 0
        NSApp.dockTile.badgeLabel = nil
    }

    @MainActor private func activateNotificationSession(sessionId: String, projectPath: String) {
        guard !shuttingDown, isWorkspaceURL(web.url) else { return }
        if window?.firstResponder !== web {
            window?.makeFirstResponder(web)
        }
        let detail: [String: String] = [
            "sessionId": sessionId,
            "projectPath": projectPath,
        ]
        web.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('cobun:notification-activate', { detail }));",
            arguments: ["detail": detail],
            in: nil,
            in: .page,
            completionHandler: nil
        )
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
        if window?.firstResponder !== web {
            window?.makeFirstResponder(web)
        }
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
    @MainActor @objc private func focusBrowserAddress() { sendDesktopCommand("focus-browser-address") }
    @MainActor @objc private func newBrowserTab() { sendDesktopCommand("new-browser-tab") }
    @MainActor @objc private func findInBrowser() { sendDesktopCommand("find-in-browser") }
    @MainActor @objc private func inspectBrowserElement() { sendDesktopCommand("inspect-browser-element") }
    @MainActor @objc private func toggleBrowserProfile() { sendDesktopCommand("toggle-browser-profile") }
    @MainActor @objc private func reloadBrowser() { sendDesktopCommand("reload-browser") }
    @MainActor @objc private func browserBack() { sendDesktopCommand("browser-back") }
    @MainActor @objc private func browserForward() { sendDesktopCommand("browser-forward") }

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
        if message.name == "cobunProjectFolder" {
            guard !shuttingDown, workspaceReady, let port = workspacePort,
                  message.frameInfo.request.url?.port == port, web.url?.port == port,
                  window.attachedSheet == nil else {
                replyHandler(nil, "Folder picker unavailable.")
                return
            }
            if body["action"] as? String == "drop" {
                guard let folder = web.takeDroppedFolder() else {
                    replyHandler(["invalidDrop": true], nil)
                    return
                }
                replyHandler(["path": folder.path], nil)
                return
            }
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.canCreateDirectories = true
            panel.allowsMultipleSelection = false
            panel.message = isChineseLanguage ? "选择或新建项目文件夹" : "Choose or create a project folder"
            panel.beginSheetModal(for: window) { [weak self] response in
                guard response == .OK, let url = panel.url, url.isFileURL,
                      let self, !self.shuttingDown, self.workspacePort == port,
                      self.web.url?.port == port, self.isWorkspaceURL(self.web.url) else {
                    replyHandler(["cancelled": true], nil)
                    return
                }
                replyHandler(["path": url.path], nil)
            }
            return
        }
        if message.name == "cobunDesktopTerminal" {
            guard message.frameInfo.request.url?.port == workspacePort, web.url?.port == workspacePort else {
                replyHandler(nil, "Workspace changed.")
                return
            }
            let value = terminal.handle(body) { cwd in
                let alert = NSAlert()
                alert.messageText = isChineseLanguage ? "在此目录启动本机终端？" : "Start a local shell here?"
                alert.informativeText = cwd + "\n\n" + (isChineseLanguage
                    ? "命令使用你的 Mac 账户权限运行，不受智能体权限设置限制。"
                    : "Commands run with your Mac account privileges, independently of agent permissions.")
                alert.addButton(withTitle: isChineseLanguage ? "取消" : "Cancel")
                alert.addButton(withTitle: isChineseLanguage ? "启动终端" : "Start shell")
                return alert.runModal() == .alertSecondButtonReturn
            }
            replyHandler(value, value == nil ? "Terminal unavailable." : nil)
            return
        }
        if message.name == "cobunDesktopBrowser" {
            browserHost.handle(body, replyHandler: replyHandler)
            return
        }
        if message.name == "cobunDesktopHaptic" {
            let style = (body["style"] as? String) ?? "alignment"
            let pattern: NSHapticFeedbackManager.FeedbackPattern =
                style == "level" ? .levelChange : style == "generic" ? .generic : .alignment
            NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
            replyHandler(true, nil)
            return
        }
        if message.name == "cobunDeskRail" {
            guard !shuttingDown, message.frameInfo.request.url?.port == workspacePort, web.url?.port == workspacePort else {
                replyHandler(nil, "Workspace changed.")
                return
            }
            _ = deskRail.update(body)
            replyHandler(deskRail.detail, nil)
            return
        }
        if message.name == "cobunDesktopSidebarDrag" {
            if window.isKeyWindow && NSEvent.pressedMouseButtons & 1 != 0 {
                sidebarDrag.update(body, in: web)
            } else {
                sidebarDrag.hide()
            }
            replyHandler(true, nil)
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
            let left = (body["panelLeft"] as? NSNumber)?.doubleValue
            let right = (body["panelRight"] as? NSNumber)?.doubleValue
            var panel: Range<CGFloat>?
            if let left, let right, left >= 0, left < right, right.isFinite {
                panel = CGFloat(left)..<CGFloat(right)
            }
            dragOverlay.update(blocked: blocked, rects: rects, panel: panel)
            replyHandler(["ok": true], nil)
            return
        }
        if message.name == "cobunDesktopMode" {
            guard let mode = body["mode"] as? String, mode == "chat" || mode == "task" else {
                replyHandler(nil, "Invalid workspace mode.")
                return
            }
            paletteItem?.title = mode == "chat"
                ? (isChineseLanguage ? "搜索对话…" : "Search Chats…")
                : (isChineseLanguage ? "命令与 Skills…" : "Commands & Skills…")
            if let theme = body["theme"] as? String {
                switch theme {
                case "dark":
                    window.appearance = NSAppearance(named: .darkAqua)
                case "light":
                    window.appearance = NSAppearance(named: .aqua)
                case "system":
                    window.appearance = nil
                default:
                    break
                }
                sidebarMaterial.refresh()
            }
            replyHandler(["ok": true], nil)
            return
        }
        if message.name == "cobunDesktopNotify" {
            let kind = (body["kind"] as? String) ?? "completed"
            if let snapshot = DesktopBackgroundSnapshot.parse(body) {
                backgroundStatus.updateStatus(snapshot)
            }
            if kind == "status" {
                replyHandler(["ok": true, "menuBarVisible": backgroundStatus.hasVisibleStatusItem], nil)
                return
            }
            if kind == "oauth-connected" {
                guard !shuttingDown, workspaceReady else {
                    replyHandler(nil, "CoBun workspace unavailable.")
                    return
                }
                returnToWorkspace()
                replyHandler(["ok": true], nil)
                return
            }
            if kind == "clear" {
                clearDockAttention()
                replyHandler(["ok": true, "notified": false], nil)
                return
            }
            if NSApp.isActive && window?.isKeyWindow == true && window?.isVisible == true {
                clearDockAttention()
                replyHandler(["ok": true, "notified": false], nil)
                return
            }
            let title = body["title"] as? String
            let detailBody = body["body"] as? String
            let sessionId = body["sessionId"] as? String
            let projectPath = body["projectPath"] as? String
            if kind == "approval" || kind == "error" {
                NSApp.dockTile.badgeLabel = "!"
                NSApp.requestUserAttention(.informationalRequest)
                backgroundStatus.postBannerIfPossible(
                    kind: kind,
                    title: title,
                    body: detailBody,
                    sessionId: sessionId,
                    projectPath: projectPath
                )
                replyHandler(["ok": true, "notified": true], nil)
                return
            }
            if kind == "completed" {
                pendingAttentionCount = min(pendingAttentionCount + 1, 100)
                if NSApp.dockTile.badgeLabel != "!" {
                    NSApp.dockTile.badgeLabel = pendingAttentionCount > 99 ? "99+" : String(pendingAttentionCount)
                }
                NSApp.requestUserAttention(.informationalRequest)
                backgroundStatus.postBannerIfPossible(
                    kind: kind,
                    title: title,
                    body: detailBody,
                    sessionId: sessionId,
                    projectPath: projectPath
                )
                replyHandler(["ok": true, "notified": true], nil)
                return
            }
            replyHandler(nil, "Unknown CoBun desktop notification kind.")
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
            if updater.readyToRestart {
                let alert = NSAlert()
                alert.messageText = isChineseLanguage ? "重启并更新 CoBun？" : "Restart and update CoBun?"
                alert.informativeText = isChineseLanguage ? "重启将中断正在运行的任务" : "Restarting interrupts running tasks."
                alert.addButton(withTitle: isChineseLanguage ? "重启并更新" : "Restart and update")
                alert.addButton(withTitle: isChineseLanguage ? "取消" : "Cancel")
                guard alert.runModal() == .alertFirstButtonReturn else { break }
            }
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

    private func isValidWorkspaceHandoffURL(_ url: URL) -> Bool {
        guard local(url),
              url.query == nil,
              url.path.isEmpty || url.path == "/",
              let fragment = url.fragment,
              fragment.hasPrefix("token=") else {
            return false
        }
        let token = fragment.dropFirst("token=".count)
        guard token.count >= 32, token.count <= 128 else { return false }
        return token.unicodeScalars.allSatisfy { scalar in
            let v = scalar.value
            return (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122) || v == 45 || v == 95
        }
    }

    private func clearWorkspaceRecovery() {
        retryTask?.cancel()
        retryTask = nil
        workspaceEntry = nil
        recovery = WorkspaceRecovery()
        if let alert = recoveryAlert {
            recoveryAlert = nil
            window.endSheet(alert.window, returnCode: .cancel)
        }
    }

    private var needsHealthCheck = CommandLine.arguments.contains("--confirm-update")

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard view === web, isWorkspaceURL(view.url) else { return }
        sidebarMaterial.refresh()
        guard needsHealthCheck else { return }
        needsHealthCheck = false
        Task { @MainActor in
            for _ in 0..<240 {
                guard !shuttingDown else { return }
                if service?.isRunning == true, isWorkspaceURL(web.url),
                   (try? await web.evaluateJavaScript("document.getElementById('connectionState')?.classList.contains('is-connected') === true") as? Bool) == true {
                    try? FileHandle.standardOutput.write(contentsOf: Data("ready".utf8))
                    dup2(STDERR_FILENO, STDOUT_FILENO)
                    return
                }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
        if view === web { sidebarDrag.hide(); deskRail.reset(); terminal.stop() }
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
        if view === web { sidebarDrag.hide(); deskRail.reset(); terminal.stop(); recoverWorkspace() }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        handleWorkspaceFailure(view, error)
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleWorkspaceFailure(view, error)
    }

    private func handleWorkspaceFailure(_ view: WKWebView, _ error: Error) {
        let failure = error as NSError
        guard view === web, failure.domain == NSURLErrorDomain,
              [NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost,
               NSURLErrorTimedOut].contains(failure.code) else { return }
        recoverWorkspace()
    }

    // Only reload the entry issued by the running service. No task is resubmitted.
    private func recoverWorkspace() {
        guard !shuttingDown, workspaceReady, let process = service, process.isRunning,
              let entry = workspaceEntry, workspacePort == entry.port, entry.port == servicePort else { return }
        switch recovery.failed(at: ProcessInfo.processInfo.systemUptime) {
        case .ignore: return
        case .retry(let delay):
            retryTask = Task { @MainActor [weak self] in
                do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
                guard let self, !Task.isCancelled, service === process else { return }
                recovery.dispatched()
                guard !shuttingDown, process.isRunning, workspacePort == entry.port else { return }
                web.load(URLRequest(url: entry, cachePolicy: .reloadIgnoringLocalCacheData))
            }
        case .ask:
            let alert = NSAlert()
            recoveryAlert = alert
            alert.messageText = isChineseLanguage ? "工作区暂时无法显示" : "Workspace unavailable"
            alert.informativeText = isChineseLanguage ? "重新连接不会重复提交任务。" : "Reconnecting will not resubmit tasks."
            alert.addButton(withTitle: isChineseLanguage ? "重新连接" : "Reconnect")
            alert.addButton(withTitle: isChineseLanguage ? "退出" : "Quit")
            alert.beginSheetModal(for: window) { [weak self, weak alert] response in
                guard let self, let alert, recoveryAlert === alert, service === process, !shuttingDown else { return }
                recoveryAlert = nil
                recovery = WorkspaceRecovery()
                if response == .alertFirstButtonReturn { recoverWorkspace() }
                else { NSApp.terminate(nil) }
            }
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload {
            if view === web, isWorkspaceURL(web.url), (url.scheme == "blob" || isWorkspaceURL(url)) {
                decisionHandler(.download)
            } else {
                decisionHandler(.cancel)
            }
            return
        }
        if url.scheme == "blob" {
            if view === web, isWorkspaceURL(web.url), action.navigationType == .linkActivated {
                decisionHandler(.download)
            } else {
                decisionHandler(.cancel)
            }
            return
        }
        if view === web, isWorkspaceURL(web.url),
           action.targetFrame?.isMainFrame == false,
           url.absoluteString == "about:srcdoc" {
            decisionHandler(.allow)
            return
        }
        if local(url) {
            if isWorkspaceURL(url) {
                if view === web,
                   action.targetFrame?.isMainFrame != false,
                   action.navigationType != .linkActivated,
                   isValidWorkspaceHandoffURL(url),
                   let port = url.port,
                   port != workspacePort {
                    workspacePort = port
                    browserHost.workspaceChanged()
                }
                decisionHandler(.allow)
                return
            }
            if view === web,
               action.targetFrame?.isMainFrame != false,
               action.navigationType != .linkActivated,
               isWorkspaceURL(web.url),
               isValidWorkspaceHandoffURL(url),
               let port = url.port {
                allowedWorkspacePorts.insert(port)
                if port != workspacePort {
                    workspacePort = port
                    browserHost.workspaceChanged()
                }
                decisionHandler(.allow)
                return
            }
            if action.navigationType == .linkActivated {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel)
            return
        }
        if action.navigationType == .linkActivated && ["http", "https"].contains(url.scheme) {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let base = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        let cleanName = (base.isEmpty || base == "." || base == "..") ? "cobun-export" : base
        let panel = NSSavePanel()
        panel.canCreateDirectories = true
        panel.nameFieldStringValue = cleanName
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.url : nil)
        }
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
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        clearDockAttention()
    }
    private func showWorkspaceWindow() {
        guard let window else { return }
        if NSApp.isHidden { NSApp.unhide(nil) }
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }
    private func returnToWorkspace() {
        showWorkspaceWindow()
        NSApp.activate()
    }
    // A manual return link can only focus the app. Authorization stays on loopback.
    func application(_ application: NSApplication, open urls: [URL]) {
        guard !shuttingDown, urls.contains(where: { $0.absoluteString == "cobun://oauth/return" }) else { return }
        returnToWorkspace()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { showWorkspaceWindow() }
        return true
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !shuttingDown else { return .terminateLater }
        shuttingDown = true
        clearWorkspaceRecovery()
        let waiting = shutdown.begin(service) {
            sender.reply(toApplicationShouldTerminate: true)
        }
        return waiting ? .terminateLater : .terminateNow
    }

    func applicationWillTerminate(_ notification: Notification) {
        guard !installingFromImage else { return }
        shuttingDown = true
        clearDockAttention()
        backgroundStatus.stop()
        updater.stop()
        terminal.stop()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopTerminal", contentWorld: .page)
        if let browserEscapeMonitor { NSEvent.removeMonitor(browserEscapeMonitor) }
        if let windowResignObserver { NotificationCenter.default.removeObserver(windowResignObserver) }
        browserHost.stop()
        deskRail.stop()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDeskRail", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopHaptic", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopUpdate", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopBrowser", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopWindowDrag", contentWorld: .page)
        sidebarMaterial.stop()
        sidebarDrag.hide()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopSidebarDrag", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopNotify", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunDesktopMode", contentWorld: .page)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "cobunProjectFolder", contentWorld: .page)
        if let service, service.isRunning { service.terminate() }
    }
}
