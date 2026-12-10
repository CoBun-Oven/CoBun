import AppKit
import WebKit

@MainActor
private final class BrowserTab {
    let id = UUID().uuidString
    var webView: WKWebView
    var active = false
    var requestedURL = ""
    var userInitiatedURL = ""
    var lastError = ""
    var grantedSite: String?
    var revision = 0
    var observedRevision: Int?
    var observedCount: Int?
    var lastAgentAction = ""
    var lastDownload = ""
    var isInspecting = false
    var diagnostics: [[String: Any]] = []
    var observers: [NSKeyValueObservation] = []
    var pendingNavWaiters: [() -> Void] = []

    init(webView: WKWebView) {
        self.webView = webView
    }
}

@MainActor
final class DesktopBrowserHost: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private static let profileDefaultsKey = "CoBunDesktopBrowserPersistentProfile"
    private static let isolatedProfileUUID = UUID(uuidString: "7B8C5E4A-2D91-4F3B-9C6E-1A4D8F2E3B5C")!
    private static let maxTabs = 8
    private static let maxDiagnosticsPerTab = 50

    private let container: NSView
    private let windowProvider: () -> NSWindow?
    private let isChinese: Bool
    private let allowedWorkspacePorts: () -> Set<Int>
    private let pageZoom: () -> CGFloat
    private let onStateChange: ([String: Any]) -> Void
    private let onElementPicked: ([String: Any]) -> Void
    private let controlWorld = WKContentWorld.world(name: "CoBunDesktopBrowserControls")
    private let targetsScript: String?
    private let diagnosticsScript: String?

    private var tabs: [BrowserTab] = []
    private var selectedIndex = 0
    private var persistentProfile: Bool
    private var lastFrameBody: [String: Any]?
    private var pendingEmitWorkItem: DispatchWorkItem?
    private var downloadNames: [ObjectIdentifier: String] = [:]

    private static var supportsPersistentProfile: Bool {
        if #available(macOS 14.0, *) { return true }
        return false
    }

    private var activeTab: BrowserTab {
        tabs[selectedIndex]
    }

    var browserWebView: WKWebView {
        activeTab.webView
    }

    init(
        container: NSView,
        windowProvider: @escaping () -> NSWindow? = { nil },
        isChinese: Bool = false,
        allowedWorkspacePorts: @escaping () -> Set<Int>,
        pageZoom: @escaping () -> CGFloat = { 1.0 },
        onStateChange: @escaping ([String: Any]) -> Void,
        onElementPicked: @escaping ([String: Any]) -> Void = { _ in }
    ) {
        self.container = container
        self.windowProvider = windowProvider
        self.isChinese = isChinese
        self.allowedWorkspacePorts = allowedWorkspacePorts
        self.pageZoom = pageZoom
        self.onStateChange = onStateChange
        self.onElementPicked = onElementPicked
        if let url = Bundle.main.url(forResource: "Targets", withExtension: "js") {
            self.targetsScript = try? String(contentsOf: url, encoding: .utf8)
        } else {
            self.targetsScript = nil
        }
        if let url = Bundle.main.url(forResource: "Diagnostics", withExtension: "js") {
            self.diagnosticsScript = try? String(contentsOf: url, encoding: .utf8)
        } else {
            self.diagnosticsScript = nil
        }
        self.persistentProfile = Self.supportsPersistentProfile
            && UserDefaults.standard.bool(forKey: Self.profileDefaultsKey)

        super.init()
        let initial = createTab()
        tabs = [initial]
        selectedIndex = 0
    }

    private func makeWebView(persistent: Bool) -> WKWebView {
        let config = WKWebViewConfiguration()
        if persistent, #available(macOS 14.0, *) {
            config.websiteDataStore = WKWebsiteDataStore(forIdentifier: Self.isolatedProfileUUID)
        } else {
            config.websiteDataStore = .nonPersistent()
        }
        if let script = targetsScript {
            config.userContentController.add(self, contentWorld: controlWorld, name: "cobunBrowserPicker")
            config.userContentController.addUserScript(
                WKUserScript(
                    source: script,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true,
                    in: controlWorld
                )
            )
        }
        if let diag = diagnosticsScript {
            config.userContentController.add(self, name: "cobunBrowserDiagnostics")
            config.userContentController.addUserScript(
                WKUserScript(
                    source: diag,
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true,
                    in: .page
                )
            )
        }
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsMagnification = true
        webView.wantsLayer = true
        webView.layer?.masksToBounds = true
        if #available(macOS 12.0, *) {
            webView.underPageBackgroundColor = NSColor(name: nil) { appearance in
                let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                return isDark
                    ? NSColor(calibratedRed: 28.0 / 255.0, green: 25.0 / 255.0, blue: 22.0 / 255.0, alpha: 1.0)
                    : NSColor(calibratedRed: 251.0 / 255.0, green: 250.0 / 255.0, blue: 247.0 / 255.0, alpha: 1.0)
            }
        }
        webView.isHidden = true
        return webView
    }

    private func attachWebView(_ webView: WKWebView, to tab: BrowserTab) {
        webView.navigationDelegate = self
        webView.uiDelegate = self
        container.addSubview(webView, positioned: .above, relativeTo: nil)

        tab.observers = [
            webView.observe(\.url, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.scheduleEmitState() }
            },
            webView.observe(\.title, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.scheduleEmitState() }
            },
            webView.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.scheduleEmitState() }
            },
            webView.observe(\.canGoForward, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.scheduleEmitState() }
            },
            webView.observe(\.isLoading, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.scheduleEmitState() }
            },
            webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.scheduleEmitState() }
            },
        ]
    }

    private func createTab() -> BrowserTab {
        let webView = makeWebView(persistent: persistentProfile)
        let tab = BrowserTab(webView: webView)
        attachWebView(webView, to: tab)
        return tab
    }

    private func teardownTab(_ tab: BrowserTab, clearStore: Bool) {
        for observer in tab.observers {
            observer.invalidate()
        }
        tab.observers.removeAll()
        tab.diagnostics.removeAll()
        let waiters = tab.pendingNavWaiters
        tab.pendingNavWaiters.removeAll()
        for waiter in waiters { waiter() }
        let webView = tab.webView
        webView.stopLoading()
        webView.isHidden = true
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "cobunBrowserDiagnostics")
        webView.configuration.userContentController.removeScriptMessageHandler(
            forName: "cobunBrowserPicker",
            contentWorld: controlWorld
        )
        if clearStore {
            webView.configuration.websiteDataStore.removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                modifiedSince: .distantPast
            ) {}
        }
        webView.removeFromSuperview()
    }

    private func resetSingleTab(_ tab: BrowserTab, clearStore: Bool) {
        let previousFrame = tab.webView.frame
        let wasVisible = !tab.webView.isHidden
        teardownTab(tab, clearStore: clearStore)
        let fresh = makeWebView(persistent: persistentProfile)
        tab.webView = fresh
        attachWebView(fresh, to: tab)
        if tab === activeTab && tab.active && wasVisible && previousFrame.width >= 40 && previousFrame.height >= 40 {
            fresh.frame = previousFrame
            fresh.isHidden = false
        }
    }

    private func tab(for webView: WKWebView) -> BrowserTab? {
        tabs.first { $0.webView === webView }
    }

    func closeSession() {
        pendingEmitWorkItem?.cancel()
        pendingEmitWorkItem = nil
        for tab in tabs {
            revokeAgent(on: tab)
            teardownTab(tab, clearStore: !persistentProfile)
        }
        tabs = [createTab()]
        selectedIndex = 0
        emitState()
    }

    private func revokeAgent(on tab: BrowserTab) {
        tab.revision += 1
        tab.grantedSite = nil
        tab.observedRevision = nil
        tab.observedCount = nil
        tab.lastAgentAction = ""
    }

    private func site(_ url: URL?) -> String? {
        guard let url, let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(), !host.isEmpty else {
            return nil
        }
        let defaultPort = scheme == "https" ? 443 : 80
        return "\(scheme)://\(host):\(url.port ?? defaultPort)"
    }

    private func resolvedURL(for tab: BrowserTab) -> String {
        let rawURL = tab.webView.url?.absoluteString ?? ""
        if !tab.active {
            return ""
        } else if !rawURL.isEmpty, rawURL != "about:blank" {
            return rawURL
        } else {
            return tab.requestedURL
        }
    }

    private func isAgentGranted(for tab: BrowserTab) -> Bool {
        tab.active && tab.grantedSite != nil && tab.grantedSite == site(tab.webView.url)
    }

    private func errorCount(for tab: BrowserTab) -> Int {
        tab.diagnostics.reduce(into: 0) { count, item in
            let level = (item["level"] as? String) ?? ""
            if level == "error" || level == "network" { count += 1 }
        }
    }

    private func usableHistoryItem(
        for tab: BrowserTab,
        in items: [WKBackForwardListItem],
        reverse: Bool = false
    ) -> WKBackForwardListItem? {
        guard tab.active else { return nil }
        let sequence = reverse ? items.reversed() : Array(items)
        return sequence.first { $0.url.absoluteString != "about:blank" }
    }

    private func usableBackItem(for tab: BrowserTab) -> WKBackForwardListItem? {
        tab.webView.canGoBack ? usableHistoryItem(for: tab, in: tab.webView.backForwardList.backList, reverse: true) : nil
    }

    private func usableForwardItem(for tab: BrowserTab) -> WKBackForwardListItem? {
        tab.webView.canGoForward ? usableHistoryItem(for: tab, in: tab.webView.backForwardList.forwardList) : nil
    }

    private func stepHistory(
        _ item: WKBackForwardListItem?,
        immediate: WKBackForwardListItem?,
        fallback: () -> Void
    ) {
        activeTab.lastError = ""
        if let item {
            if item == immediate { fallback() } else { activeTab.webView.go(to: item) }
        }
        emitState()
    }

    private func syncVisibleTabWebViews() {
        for (idx, tab) in tabs.enumerated() where idx != selectedIndex {
            tab.webView.isHidden = true
        }
        if let body = lastFrameBody {
            applyFrame(from: body)
        } else if !activeTab.active {
            activeTab.webView.isHidden = true
        }
    }

    var state: [String: Any] {
        let tab = activeTab
        let agentActive = isAgentGranted(for: tab)
        let tabSnapshots: [[String: Any]] = tabs.map { entry in
            [
                "id": entry.id,
                "active": entry.active,
                "url": resolvedURL(for: entry),
                "title": entry.active ? (entry.webView.title ?? "") : "",
                "isLoading": entry.active && entry.webView.isLoading,
                "agentGranted": isAgentGranted(for: entry),
                "errorCount": errorCount(for: entry),
            ]
        }
        return [
            "active": tab.active,
            "url": resolvedURL(for: tab),
            "title": tab.active ? (tab.webView.title ?? "") : "",
            "canGoBack": usableBackItem(for: tab) != nil,
            "canGoForward": usableForwardItem(for: tab) != nil,
            "isLoading": tab.active && tab.webView.isLoading,
            "progress": tab.active ? tab.webView.estimatedProgress : 0.0,
            "error": tab.lastError,
            "agentGranted": agentActive,
            "agentSite": agentActive ? (tab.grantedSite ?? "") : "",
            "agentActivity": agentActive ? tab.lastAgentAction : "",
            "observedCount": agentActive ? (tab.observedCount as Any? ?? NSNull()) : NSNull(),
            "persistentProfile": persistentProfile,
            "supportsPersistentProfile": Self.supportsPersistentProfile,
            "activeTabId": tab.id,
            "tabs": tabSnapshots,
            "errorCount": errorCount(for: tab),
            "lastDownload": tab.lastDownload,
            "isInspecting": tab.active && tab.isInspecting,
        ]
    }

    func handle(_ body: [String: Any], replyHandler: @escaping (Any?, String?) -> Void) {
        guard let action = body["action"] as? String else {
            replyHandler(nil, "Invalid CoBun desktop browser request.")
            return
        }

        switch action {
        case "state":
            replyHandler(state, nil)

        case "navigate":
            guard let raw = body["url"] as? String,
                  let url = URL(string: raw),
                  url.scheme?.lowercased() != "about",
                  isAllowedURL(url) else {
                replyHandler(nil, "Invalid or blocked website address.")
                return
            }
            let tab = activeTab
            if tab.grantedSite != nil && site(url) != tab.grantedSite {
                revokeAgent(on: tab)
            }
            tab.active = true
            tab.requestedURL = url.absoluteString
            tab.userInitiatedURL = url.absoluteString
            tab.lastError = ""
            tab.lastDownload = ""
            tab.diagnostics.removeAll()
            if body["visible"] != nil {
                applyFrame(from: body)
            }
            tab.webView.load(URLRequest(url: url))
            emitState()
            replyHandler(state, nil)

        case "newTab":
            guard tabs.count < Self.maxTabs else {
                replyHandler(nil, "Maximum of \(Self.maxTabs) browser tabs reached.")
                return
            }
            activeTab.webView.isHidden = true
            let tab = createTab()
            tabs.append(tab)
            selectedIndex = tabs.count - 1
            if let raw = body["url"] as? String, !raw.isEmpty,
               let url = URL(string: raw), url.scheme?.lowercased() != "about", isAllowedURL(url) {
                tab.active = true
                tab.requestedURL = url.absoluteString
                tab.userInitiatedURL = url.absoluteString
                tab.webView.load(URLRequest(url: url))
            }
            syncVisibleTabWebViews()
            emitState()
            replyHandler(state, nil)

        case "selectTab":
            guard let tabId = body["tabId"] as? String,
                  let idx = tabs.firstIndex(where: { $0.id == tabId }) else {
                replyHandler(nil, "Browser tab not found.")
                return
            }
            if idx != selectedIndex {
                stopInspect(on: activeTab)
                activeTab.webView.isHidden = true
                selectedIndex = idx
                syncVisibleTabWebViews()
                emitState()
            }
            replyHandler(state, nil)

        case "closeTab":
            let targetId = (body["tabId"] as? String) ?? activeTab.id
            guard let idx = tabs.firstIndex(where: { $0.id == targetId }) else {
                replyHandler(state, nil)
                return
            }
            if tabs.count <= 1 {
                closeSession()
                replyHandler(state, nil)
                return
            }
            let removed = tabs.remove(at: idx)
            revokeAgent(on: removed)
            teardownTab(removed, clearStore: !persistentProfile)
            if selectedIndex >= tabs.count {
                selectedIndex = tabs.count - 1
            } else if idx < selectedIndex {
                selectedIndex -= 1
            }
            syncVisibleTabWebViews()
            emitState()
            replyHandler(state, nil)

        case "back":
            let tab = activeTab
            stepHistory(usableBackItem(for: tab), immediate: tab.webView.backForwardList.backItem) {
                tab.webView.goBack()
            }
            replyHandler(state, nil)

        case "forward":
            let tab = activeTab
            stepHistory(usableForwardItem(for: tab), immediate: tab.webView.backForwardList.forwardItem) {
                tab.webView.goForward()
            }
            replyHandler(state, nil)

        case "reload":
            let tab = activeTab
            tab.lastError = ""
            tab.diagnostics.removeAll()
            if let current = tab.webView.url, current.absoluteString != "about:blank" {
                tab.userInitiatedURL = current.absoluteString
                tab.webView.reload()
            } else if let url = URL(string: tab.requestedURL), isAllowedURL(url) {
                tab.userInitiatedURL = url.absoluteString
                tab.webView.load(URLRequest(url: url))
            }
            emitState()
            replyHandler(state, nil)

        case "stop":
            activeTab.webView.stopLoading()
            emitState()
            replyHandler(state, nil)

        case "close":
            let tab = activeTab
            tab.active = false
            tab.requestedURL = ""
            tab.userInitiatedURL = ""
            tab.lastError = ""
            tab.lastDownload = ""
            revokeAgent(on: tab)
            resetSingleTab(tab, clearStore: !persistentProfile)
            emitState()
            replyHandler(state, nil)

        case "sync":
            applyFrame(from: body)
            replyHandler(["ok": true], nil)

        case "find":
            let query = (body["query"] as? String) ?? ""
            let backwards = (body["backwards"] as? Bool) ?? false
            guard activeTab.active else {
                replyHandler(["found": false], nil)
                return
            }
            if #available(macOS 11.0, *) {
                let config = WKFindConfiguration()
                config.backwards = backwards
                config.caseSensitive = false
                config.wraps = true
                activeTab.webView.find(query, configuration: config) { result in
                    replyHandler(["found": result.matchFound], nil)
                }
            } else {
                replyHandler(["found": false], nil)
            }

        case "clearFind":
            if #available(macOS 11.0, *) {
                activeTab.webView.find("", configuration: WKFindConfiguration()) { _ in
                    replyHandler(["ok": true], nil)
                }
            } else {
                replyHandler(["ok": true], nil)
            }

        case "openExternal":
            let targetURL: URL?
            if let raw = body["url"] as? String, !raw.isEmpty {
                targetURL = URL(string: raw)
            } else {
                targetURL = activeTab.webView.url
            }
            guard let url = targetURL,
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  isAllowedURL(url) else {
                replyHandler(nil, "Invalid external website address.")
                return
            }
            NSWorkspace.shared.open(url)
            replyHandler(["ok": true], nil)

        case "toggleAgent":
            let tab = activeTab
            if tab.grantedSite != nil {
                revokeAgent(on: tab)
            } else if tab.active, !tab.webView.isLoading, tab.lastError.isEmpty,
                      let url = tab.webView.url, isAllowedURL(url), let origin = site(url) {
                tab.grantedSite = origin
                tab.revision += 1
                tab.observedRevision = nil
                tab.observedCount = nil
                tab.lastAgentAction = ""
            }
            emitState()
            replyHandler(state, nil)

        case "revokeAgent":
            for tab in tabs {
                revokeAgent(on: tab)
            }
            emitState()
            replyHandler(state, nil)

        case "setProfile":
            guard Self.supportsPersistentProfile,
                  let persistent = body["persistent"] as? Bool else {
                replyHandler(nil, "Isolated persistent browser profiles require macOS 14 or later.")
                return
            }
            if persistent != persistentProfile {
                persistentProfile = persistent
                UserDefaults.standard.set(persistent, forKey: Self.profileDefaultsKey)
                for tab in tabs {
                    let currentURL = tab.active ? (tab.webView.url ?? URL(string: tab.requestedURL)) : nil
                    revokeAgent(on: tab)
                    resetSingleTab(tab, clearStore: !persistent)
                    if tab.active, let reloadURL = currentURL, reloadURL.absoluteString != "about:blank", isAllowedURL(reloadURL) {
                        tab.requestedURL = reloadURL.absoluteString
                        tab.userInitiatedURL = reloadURL.absoluteString
                        tab.webView.load(URLRequest(url: reloadURL))
                    }
                }
                syncVisibleTabWebViews()
                emitState()
            }
            replyHandler(state, nil)

        case "clearData":
            for tab in tabs {
                revokeAgent(on: tab)
                tab.diagnostics.removeAll()
            }
            let types = WKWebsiteDataStore.allWebsiteDataTypes()
            let group = DispatchGroup()
            for tab in tabs {
                group.enter()
                tab.webView.configuration.websiteDataStore.removeData(ofTypes: types, modifiedSince: .distantPast) {
                    group.leave()
                }
            }
            if #available(macOS 14.0, *) {
                group.enter()
                WKWebsiteDataStore(forIdentifier: Self.isolatedProfileUUID)
                    .removeData(ofTypes: types, modifiedSince: .distantPast) {
                        group.leave()
                    }
            }
            group.notify(queue: .main) { [weak self] in
                guard let self else {
                    replyHandler(["ok": true], nil)
                    return
                }
                self.emitState()
                replyHandler(["ok": true, "state": self.state], nil)
            }

        case "startInspect":
            let tab = activeTab
            guard tab.active, !tab.webView.isLoading, tab.lastError.isEmpty, targetsScript != nil else {
                replyHandler(nil, "Open a loaded page before inspecting elements.")
                return
            }
            tab.isInspecting = true
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunStartPicker()",
                arguments: [:],
                in: nil,
                in: controlWorld,
                completionHandler: nil
            )
            emitState()
            replyHandler(state, nil)

        case "stopInspect":
            stopInspect(on: activeTab)
            emitState()
            replyHandler(state, nil)

        case "getDiagnostics":
            let tab = activeTab
            replyHandler([
                "site": site(tab.webView.url) ?? "",
                "url": resolvedURL(for: tab),
                "total": tab.diagnostics.count,
                "entries": tab.diagnostics,
            ], nil)

        case "clearDiagnostics":
            activeTab.diagnostics.removeAll()
            emitState()
            replyHandler(["ok": true, "state": state], nil)

        case "agentObserve", "agentClick", "agentType", "agentPressKey", "agentScroll", "agentRead", "agentWait", "agentScreenshot", "agentConsole", "agentNavigate":
            handleAgentAction(action, body: body, replyHandler: replyHandler)

        default:
            replyHandler(nil, "Unknown CoBun desktop browser action.")
        }
    }

    private func handleAgentAction(
        _ action: String,
        body: [String: Any],
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let tab = activeTab
        guard tab.active else {
            replyHandler(nil, "Open a page in the Browser panel and choose Allow agent.")
            return
        }
        guard let grant = tab.grantedSite, grant == site(tab.webView.url) else {
            replyHandler(nil, "Choose Allow agent in the Browser panel to let CoBun inspect or control this page.")
            return
        }
        guard tab.lastError.isEmpty else {
            replyHandler(nil, "The page failed to load. Reload or open a valid page.")
            return
        }

        if action == "agentConsole" {
            let levelFilter = (body["level"] as? String) ?? "all"
            let limit = max(1, min(50, (body["limit"] as? Int) ?? 30))
            let filtered = tab.diagnostics.filter { entry in
                if levelFilter == "all" { return true }
                return (entry["level"] as? String) == levelFilter
            }
            let entries = Array(filtered.suffix(limit))
            tab.lastAgentAction = entries.isEmpty ? "No console errors" : "Read \(entries.count) console entries"
            emitState()
            replyHandler([
                "site": grant,
                "total": tab.diagnostics.count,
                "entries": entries,
            ], nil)
            return
        }

        if action == "agentScreenshot" {
            let annotate = (body["annotate"] as? Bool) ?? false
            captureSnapshot(for: tab, grant: grant, annotate: annotate, replyHandler: replyHandler)
            return
        }

        if action == "agentNavigate" {
            handleAgentNavigate(body: body, grant: grant, replyHandler: replyHandler)
            return
        }

        guard targetsScript != nil else {
            replyHandler(nil, "Browser automation script is unavailable in this desktop build.")
            return
        }
        if action != "agentWait", tab.webView.isLoading {
            replyHandler(nil, "Page is still loading; wait briefly and observe again.")
            return
        }

        let currentRevision = tab.revision
        let complete: @MainActor @Sendable (Result<Any, Error>) -> Void = { [weak self, weak tab] result in
            guard let self, let tab else {
                replyHandler(nil, "Browser closed.")
                return
            }
            let samePage = currentRevision == tab.revision && tab.grantedSite == grant
            if (action == "agentClick" || action == "agentType"),
               case .success(let output) = result,
               let label = output as? String, !label.isEmpty {
                if samePage {
                    let prefix = action == "agentClick" ? "Clicked " : "Typed in "
                    tab.lastAgentAction = prefix + String(label.prefix(80))
                    self.emitState()
                }
                replyHandler(["ok": true, "label": label], nil)
                return
            }
            if action == "agentWait", case .success(let output) = result {
                if tab.grantedSite == grant {
                    tab.lastAgentAction = "Waited for page"
                    self.emitState()
                }
                replyHandler(output, nil)
                return
            }
            guard samePage else {
                replyHandler(nil, "The page or control permission changed. Observe again.")
                return
            }
            switch result {
            case .success(let output):
                if action == "agentClick" || action == "agentType" {
                    replyHandler(nil, "Control changed. Observe again.")
                } else if action == "agentObserve" {
                    tab.observedRevision = currentRevision
                    let count = ((output as? [String: Any])?["controls"] as? [Any])?.count
                    tab.observedCount = count
                    if let count {
                        tab.lastAgentAction = count == 0 ? "No visible controls" : "Found \(count) controls"
                    }
                    self.emitState()
                    replyHandler(output, nil)
                } else if action == "agentScroll" {
                    tab.observedRevision = nil
                    tab.lastAgentAction = "Scrolled page"
                    self.emitState()
                    replyHandler(output, nil)
                } else if action == "agentPressKey" {
                    if let key = (body["key"] as? String), !key.isEmpty {
                        tab.lastAgentAction = "Pressed \(String(key.prefix(24)))"
                    }
                    self.emitState()
                    replyHandler(output, nil)
                } else {
                    tab.lastAgentAction = "Read page content"
                    self.emitState()
                    replyHandler(output, nil)
                }
            case .failure:
                replyHandler(nil, "Page changed. Observe again.")
            }
        }

        switch action {
        case "agentObserve":
            tab.observedRevision = nil
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunObserve()",
                arguments: [:],
                in: nil,
                in: controlWorld,
                completionHandler: complete
            )

        case "agentClick":
            guard let target = body["target"] as? String,
                  UUID(uuidString: target) != nil,
                  tab.observedRevision == currentRevision else {
                replyHandler(nil, "Observe the page before clicking a control.")
                return
            }
            tab.observedRevision = nil
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunClick(target)",
                arguments: ["target": target],
                in: nil,
                in: controlWorld,
                completionHandler: complete
            )

        case "agentType":
            guard let target = body["target"] as? String,
                  UUID(uuidString: target) != nil,
                  let text = body["text"] as? String,
                  tab.observedRevision == currentRevision else {
                replyHandler(nil, "Observe the page before typing into a control.")
                return
            }
            tab.observedRevision = nil
            let clear = (body["clear"] as? Bool) ?? true
            let submit = (body["submit"] as? Bool) ?? false
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunType(target, text, { clear, submit })",
                arguments: ["target": target, "text": text, "clear": clear, "submit": submit],
                in: nil,
                in: controlWorld,
                completionHandler: complete
            )

        case "agentPressKey":
            guard let key = body["key"] as? String, !key.isEmpty else {
                replyHandler(nil, "Specify a valid key to press.")
                return
            }
            let shift = (body["shift"] as? Bool) ?? false
            let alt = (body["alt"] as? Bool) ?? false
            let ctrl = (body["ctrl"] as? Bool) ?? false
            let meta = (body["meta"] as? Bool) ?? false
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunPressKey(key, { shift, alt, ctrl, meta })",
                arguments: ["key": key, "shift": shift, "alt": alt, "ctrl": ctrl, "meta": meta],
                in: nil,
                in: controlWorld,
                completionHandler: complete
            )

        case "agentScroll":
            tab.observedRevision = nil
            let direction = (body["direction"] as? String) ?? "down"
            let amount = body["amount"] as? Double ?? 0
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunScroll(direction, amount > 0 ? amount : undefined)",
                arguments: ["direction": direction, "amount": amount],
                in: nil,
                in: controlWorld,
                completionHandler: complete
            )

        case "agentRead":
            let offset = body["offset"] as? Int ?? 0
            let maxChars = body["maxChars"] as? Int ?? 4000
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunRead(offset, maxChars)",
                arguments: ["offset": offset, "maxChars": maxChars],
                in: nil,
                in: controlWorld,
                completionHandler: complete
            )

        case "agentWait":
            let text = (body["text"] as? String) ?? ""
            let gone = (body["gone"] as? String) ?? ""
            let timeoutMs = body["timeoutMs"] as? Int ?? 4000
            tab.webView.callAsyncJavaScript(
                "return await globalThis.cobunWait({ text, gone, timeoutMs })",
                arguments: ["text": text, "gone": gone, "timeoutMs": timeoutMs],
                in: nil,
                in: controlWorld,
                completionHandler: complete
            )

        default:
            replyHandler(nil, "Unknown browser agent action.")
        }
    }

    private func syncInspectable(for tab: BrowserTab) {
        if #available(macOS 13.3, *) {
            let allowDevTools = tab.active && (tab.webView.url.map(isLoopbackHost) ?? false)
            if tab.webView.isInspectable != allowDevTools {
                tab.webView.isInspectable = allowDevTools
            }
        }
    }

    private func flushNavigationWaiters(for tab: BrowserTab) {
        guard !tab.pendingNavWaiters.isEmpty else { return }
        let waiters = tab.pendingNavWaiters
        tab.pendingNavWaiters.removeAll()
        for waiter in waiters { waiter() }
    }

    private func awaitNavigation(
        on tab: BrowserTab,
        timeout: TimeInterval = 4.5,
        completion: @escaping @MainActor () -> Void
    ) {
        var settled = false
        let fire: @MainActor () -> Void = {
            guard !settled else { return }
            settled = true
            completion()
        }
        tab.pendingNavWaiters.append(fire)
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) {
            fire()
        }
    }

    private func stopInspect(on tab: BrowserTab) {
        guard tab.isInspecting else { return }
        tab.isInspecting = false
        tab.webView.callAsyncJavaScript(
            "return globalThis.cobunStopPicker()",
            arguments: [:],
            in: nil,
            in: controlWorld,
            completionHandler: nil
        )
    }

    private func handleAgentNavigate(
        body: [String: Any],
        grant: String,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        let op = (body["operation"] as? String) ?? "goto"
        func tabSummaries() -> [[String: Any]] {
            tabs.map { entry in
                [
                    "id": entry.id,
                    "active": entry.id == activeTab.id,
                    "url": resolvedURL(for: entry),
                    "title": String((entry.webView.title ?? "").prefix(160)),
                    "agentGranted": isAgentGranted(for: entry),
                ]
            }
        }
        func resultPayload(extra: [String: Any] = [:]) -> [String: Any] {
            var res: [String: Any] = [
                "ok": true,
                "operation": op,
                "activeTabId": activeTab.id,
                "url": resolvedURL(for: activeTab),
                "title": String((activeTab.webView.title ?? "").prefix(160)),
                "agentGranted": isAgentGranted(for: activeTab),
                "loading": activeTab.active && activeTab.webView.isLoading,
                "tabs": tabSummaries(),
            ]
            for (k, v) in extra { res[k] = v }
            return res
        }

        switch op {
        case "list_tabs":
            replyHandler(resultPayload(), nil)

        case "goto":
            guard let raw = body["url"] as? String,
                  let url = URL(string: raw),
                  url.scheme?.lowercased() != "about",
                  isAllowedURL(url) else {
                replyHandler(nil, "Invalid or blocked website address.")
                return
            }
            let tab = activeTab
            let sameOrigin = site(url) == grant
            if !sameOrigin {
                revokeAgent(on: tab)
            }
            tab.active = true
            tab.requestedURL = url.absoluteString
            tab.userInitiatedURL = url.absoluteString
            tab.lastError = ""
            tab.diagnostics.removeAll()
            tab.lastAgentAction = "Navigated to \(url.path.isEmpty ? (url.host ?? "page") : url.path)"
            tab.webView.load(URLRequest(url: url))
            emitState()
            awaitNavigation(on: tab) {
                replyHandler(resultPayload(extra: ["sameOrigin": sameOrigin]), nil)
            }

        case "reload":
            let tab = activeTab
            tab.lastError = ""
            tab.diagnostics.removeAll()
            tab.lastAgentAction = "Reloaded page"
            tab.webView.reload()
            emitState()
            awaitNavigation(on: tab) {
                replyHandler(resultPayload(), nil)
            }

        case "back":
            let tab = activeTab
            guard let backItem = usableBackItem(for: tab) else {
                replyHandler(nil, "Cannot go back further in browser history.")
                return
            }
            tab.lastAgentAction = "Went back"
            stepHistory(backItem, immediate: tab.webView.backForwardList.backItem) {
                tab.webView.goBack()
            }
            awaitNavigation(on: tab) {
                replyHandler(resultPayload(), nil)
            }

        case "forward":
            let tab = activeTab
            guard let fwdItem = usableForwardItem(for: tab) else {
                replyHandler(nil, "Cannot go forward further in browser history.")
                return
            }
            tab.lastAgentAction = "Went forward"
            stepHistory(fwdItem, immediate: tab.webView.backForwardList.forwardItem) {
                tab.webView.goForward()
            }
            awaitNavigation(on: tab) {
                replyHandler(resultPayload(), nil)
            }

        case "new_tab":
            guard tabs.count < Self.maxTabs else {
                replyHandler(nil, "Maximum of \(Self.maxTabs) browser tabs reached.")
                return
            }
            guard let raw = body["url"] as? String,
                  let url = URL(string: raw),
                  url.scheme?.lowercased() != "about",
                  isAllowedURL(url) else {
                replyHandler(nil, "Specify a valid allowed URL when opening a new tab.")
                return
            }
            stopInspect(on: activeTab)
            activeTab.webView.isHidden = true
            let nextTab = createTab()
            nextTab.active = true
            nextTab.requestedURL = url.absoluteString
            nextTab.userInitiatedURL = url.absoluteString
            if site(url) == grant {
                nextTab.grantedSite = grant
                nextTab.lastAgentAction = "Opened tab"
            }
            tabs.append(nextTab)
            selectedIndex = tabs.count - 1
            syncVisibleTabWebViews()
            nextTab.webView.load(URLRequest(url: url))
            emitState()
            awaitNavigation(on: nextTab) {
                replyHandler(resultPayload(), nil)
            }

        case "switch_tab":
            guard let tabId = body["tabId"] as? String,
                  let idx = tabs.firstIndex(where: { $0.id == tabId }) else {
                replyHandler(nil, "Browser tab not found.")
                return
            }
            if idx != selectedIndex {
                stopInspect(on: activeTab)
                activeTab.webView.isHidden = true
                selectedIndex = idx
                syncVisibleTabWebViews()
                emitState()
            }
            replyHandler(resultPayload(), nil)

        case "close_tab":
            let targetId = (body["tabId"] as? String) ?? activeTab.id
            guard let idx = tabs.firstIndex(where: { $0.id == targetId }) else {
                replyHandler(nil, "Browser tab not found.")
                return
            }
            if tabs.count <= 1 {
                replyHandler(nil, "Cannot close the last remaining browser tab.")
                return
            }
            let removed = tabs.remove(at: idx)
            revokeAgent(on: removed)
            teardownTab(removed, clearStore: !persistentProfile)
            if selectedIndex >= tabs.count {
                selectedIndex = tabs.count - 1
            } else if idx < selectedIndex {
                selectedIndex -= 1
            }
            syncVisibleTabWebViews()
            emitState()
            replyHandler(resultPayload(), nil)

        default:
            replyHandler(nil, "Unsupported browser navigation operation.")
        }
    }

    private func captureSnapshot(
        for tab: BrowserTab,
        grant: String,
        annotate: Bool,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard !tab.webView.isHidden, tab.webView.bounds.width >= 40, tab.webView.bounds.height >= 40 else {
            replyHandler(nil, "Open the Browser panel so the page is visible before taking a screenshot.")
            return
        }
        let currentRevision = tab.revision
        let takeActualSnapshot: @MainActor @Sendable ([[String: Any]]?) -> Void = { [weak self, weak tab] annotations in
            guard let self, let tab else {
                replyHandler(nil, "Browser closed.")
                return
            }
            let cleanupAnnotations: @MainActor () -> Void = {
                if annotate {
                    tab.webView.callAsyncJavaScript(
                        "return globalThis.cobunAnnotate(false)",
                        arguments: [:],
                        in: nil,
                        in: self.controlWorld,
                        completionHandler: nil
                    )
                }
            }
            guard currentRevision == tab.revision, tab.grantedSite == grant else {
                cleanupAnnotations()
                replyHandler(nil, "The page or control permission changed. Try again.")
                return
            }
            let config = WKSnapshotConfiguration()
            config.snapshotWidth = NSNumber(value: min(Int(tab.webView.bounds.width), 1280))
            tab.webView.takeSnapshot(with: config) { [weak self, weak tab] image, error in
                cleanupAnnotations()
                guard let self, let tab else {
                    replyHandler(nil, "Browser closed.")
                    return
                }
                guard currentRevision == tab.revision, tab.grantedSite == grant else {
                    replyHandler(nil, "The page or control permission changed. Try again.")
                    return
                }
                guard error == nil, let image,
                      let encoded = Self.encodeSnapshotJPEG(image, maxWidth: 1280) else {
                    replyHandler(nil, "Could not capture a screenshot of the current page.")
                    return
                }
                tab.lastAgentAction = annotate ? "Captured annotated screenshot" : "Captured screenshot"
                self.emitState()
                let cleanURL: String
                if let u = tab.webView.url, var comps = URLComponents(url: u, resolvingAgainstBaseURL: false) {
                    comps.query = nil
                    comps.fragment = nil
                    cleanURL = comps.url?.absoluteString ?? grant
                } else {
                    cleanURL = grant
                }
                var response: [String: Any] = [
                    "mediaType": "image/jpeg",
                    "data": encoded.data.base64EncodedString(),
                    "width": encoded.width,
                    "height": encoded.height,
                    "size": encoded.data.count,
                    "site": grant,
                    "url": cleanURL,
                    "title": String((tab.webView.title ?? "").prefix(160)),
                ]
                if let annotations {
                    response["annotations"] = annotations
                }
                replyHandler(response, nil)
            }
        }

        if annotate && targetsScript != nil {
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunAnnotate(true)",
                arguments: [:],
                in: nil,
                in: controlWorld
            ) { [weak tab] result in
                let annotations: [[String: Any]]?
                if case .success(let output) = result,
                   let dict = output as? [String: Any],
                   let list = dict["annotations"] as? [[String: Any]] {
                    annotations = list
                    if let tab, currentRevision == tab.revision {
                        tab.observedRevision = currentRevision
                        tab.observedCount = list.count
                    }
                } else {
                    annotations = nil
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
                    takeActualSnapshot(annotations)
                }
            }
            return
        }
        takeActualSnapshot(nil)
    }

    private static func encodeSnapshotJPEG(
        _ image: NSImage,
        maxWidth: CGFloat
    ) -> (data: Data, width: Int, height: Int)? {
        let size = image.size
        guard size.width > 1, size.height > 1 else { return nil }
        let scale = min(1.0, maxWidth / size.width)
        let targetW = max(1, Int(round(size.width * scale)))
        let targetH = max(1, Int(round(size.height * scale)))
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: targetW,
            pixelsHigh: targetH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else { return nil }
        rep.size = NSSize(width: targetW, height: targetH)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSGraphicsContext.current?.imageInterpolation = .high
        image.draw(in: NSRect(x: 0, y: 0, width: targetW, height: targetH))
        NSGraphicsContext.restoreGraphicsState()
        guard var jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.78]) else {
            return nil
        }
        if jpeg.count > 260_000,
           let smaller = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.55]) {
            jpeg = smaller
        }
        return (jpeg, targetW, targetH)
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard let webView = message.webView, let tab = tab(for: webView) else {
            return
        }
        if message.name == "cobunBrowserPicker" {
            tab.isInspecting = false
            emitState()
            guard let raw = message.body as? [String: Any],
                  (raw["kind"] as? String) == "picked",
                  var element = raw["element"] as? [String: Any] else {
                return
            }
            let point = element.removeValue(forKey: "point") as? [String: Any]
            let isLocalDev = tab.webView.url.map(isLoopbackHost) ?? false
            let finishPick: @MainActor ([String: Any]) -> Void = { [weak self, weak tab] enriched in
                guard let self, let tab else { return }
                let flashPicked: @MainActor () -> Void = {
                    tab.webView.callAsyncJavaScript(
                        "return globalThis.cobunFlashPicked?.('Sent to CoBun')",
                        arguments: [:],
                        in: nil,
                        in: self.controlWorld,
                        completionHandler: nil
                    )
                }
                let bounds = tab.webView.bounds
                if !tab.webView.isHidden, bounds.width >= 40, bounds.height >= 40,
                   let rectDict = enriched["rect"] as? [String: Any],
                   let rx = self.numericValue(rectDict["x"]),
                   let ry = self.numericValue(rectDict["y"]),
                   let rw = self.numericValue(rectDict["width"]),
                   let rh = self.numericValue(rectDict["height"]) {
                    let pad: CGFloat = 18
                    let cropX = max(0, rx - pad)
                    let cropY = max(0, ry - pad)
                    let cropW = min(bounds.width - cropX, rw + pad * 2)
                    let cropH = min(bounds.height - cropY, rh + pad * 2)
                    if cropW >= 12 && cropH >= 12 {
                        let config = WKSnapshotConfiguration()
                        config.rect = CGRect(x: cropX, y: cropY, width: cropW, height: cropH)
                        config.snapshotWidth = NSNumber(value: min(Int(cropW), 720))
                        // Wait one frame after cobunStopPicker() so the blue overlay is never captured.
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self, weak tab] in
                            guard let self, let tab else { return }
                            var payload = enriched
                            tab.webView.takeSnapshot(with: config) { [weak self] image, _ in
                                flashPicked()
                                guard let self else { return }
                                if let image, let encoded = Self.encodeSnapshotJPEG(image, maxWidth: 720) {
                                    payload["screenshot"] = encoded.data.base64EncodedString()
                                    payload["screenshotMediaType"] = "image/jpeg"
                                }
                                self.onElementPicked(payload)
                            }
                        }
                        return
                    }
                }
                flashPicked()
                self.onElementPicked(enriched)
            }
            if isLocalDev,
               let px = point.flatMap({ numericValue($0["x"]) }),
               let py = point.flatMap({ numericValue($0["y"]) }) {
                var enriched = element
                tab.webView.callAsyncJavaScript(
                    "return typeof globalThis.__cobunInspectSourceAt === 'function' ? globalThis.__cobunInspectSourceAt(x, y) : null",
                    arguments: ["x": Double(px), "y": Double(py)],
                    in: nil,
                    in: .page
                ) { result in
                    if case .success(let output) = result, let info = output as? [String: Any] {
                        if let comp = info["component"] as? String, !comp.isEmpty {
                            enriched["frameworkComponent"] = String(comp.prefix(80))
                        }
                        if let src = info["source"] as? String, !src.isEmpty {
                            enriched["sourceLocation"] = String(src.prefix(180))
                        }
                    }
                    finishPick(enriched)
                }
                return
            }
            finishPick(element)
            return
        }
        guard message.name == "cobunBrowserDiagnostics",
              let raw = message.body as? [String: Any],
              let level = raw["level"] as? String,
              ["error", "warn", "network"].contains(level),
              let source = raw["source"] as? String,
              let text = raw["message"] as? String, !text.isEmpty else {
            return
        }
        var entry: [String: Any] = [
            "level": level,
            "source": String(source.prefix(40)),
            "message": String(text.prefix(400)),
            "timestamp": (raw["timestamp"] as? Double) ?? (Date().timeIntervalSince1970 * 1000),
        ]
        if let url = raw["url"] as? String, !url.isEmpty {
            entry["url"] = String(url.prefix(240))
        }
        if let status = raw["status"] as? Int {
            entry["status"] = status
        }
        if let durationMs = raw["durationMs"] as? Int {
            entry["durationMs"] = durationMs
        }
        tab.diagnostics.append(entry)
        if tab.diagnostics.count > Self.maxDiagnosticsPerTab {
            tab.diagnostics.removeFirst(tab.diagnostics.count - Self.maxDiagnosticsPerTab)
        }
        if tab === activeTab {
            scheduleEmitState()
        }
    }

    func stop() {
        pendingEmitWorkItem?.cancel()
        pendingEmitWorkItem = nil
        for tab in tabs {
            revokeAgent(on: tab)
            teardownTab(tab, clearStore: false)
        }
        tabs.removeAll()
    }

    private func scheduleEmitState() {
        guard pendingEmitWorkItem == nil else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.tabs.isEmpty else { return }
            self.pendingEmitWorkItem = nil
            self.onStateChange(self.state)
        }
        pendingEmitWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03, execute: work)
    }

    private func emitState() {
        pendingEmitWorkItem?.cancel()
        pendingEmitWorkItem = nil
        guard !tabs.isEmpty else { return }
        onStateChange(state)
    }

    private func applyFrame(from body: [String: Any]) {
        lastFrameBody = body
        let tab = activeTab
        guard tab.active,
              let visible = body["visible"] as? Bool, visible,
              let rawX = numericValue(body["x"]),
              let rawY = numericValue(body["y"]),
              let rawWidth = numericValue(body["width"]),
              let rawHeight = numericValue(body["height"]),
              rawX.isFinite, rawY.isFinite, rawWidth.isFinite, rawHeight.isFinite else {
            tab.webView.isHidden = true
            return
        }

        let rawZoom = pageZoom()
        let zoom = (rawZoom.isFinite && rawZoom > 0.1 && rawZoom <= 4.0) ? rawZoom : 1.0
        let bounds = container.bounds
        let maxW = max(bounds.width * 2, 4096)
        let maxH = max(bounds.height * 2, 4096)
        let x = rawX * zoom
        let y = rawY * zoom
        let width = min(rawWidth * zoom, maxW)
        let height = min(rawHeight * zoom, maxH)
        guard width >= 40, height >= 40 else {
            tab.webView.isHidden = true
            return
        }

        let frame = NSRect(
            x: round(x),
            y: round(bounds.height - y - height),
            width: round(width),
            height: round(height)
        )
        if tab.webView.frame != frame {
            tab.webView.frame = frame
        }
        let rawRadius = numericValue(body["cornerRadius"]) ?? 0
        let cornerRadius = rawRadius.isFinite ? max(0, min(28, rawRadius)) * zoom : 0
        if let layer = tab.webView.layer {
            if layer.cornerRadius != cornerRadius {
                layer.cornerRadius = cornerRadius
                layer.cornerCurve = .continuous
            }
        }
        if tab.webView.isHidden {
            tab.webView.isHidden = false
        }
    }

    private func numericValue(_ raw: Any?) -> CGFloat? {
        if let value = raw as? Double { return CGFloat(value) }
        if let value = raw as? CGFloat { return value }
        if let value = raw as? Int { return CGFloat(value) }
        return nil
    }

    private func isLoopbackHost(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased() else { return false }
        return host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "[::1]"
    }

    private func isWorkspaceLoopback(_ url: URL) -> Bool {
        let ports = allowedWorkspacePorts()
        guard !ports.isEmpty, isLoopbackHost(url) else {
            return false
        }
        let defaultPort = url.scheme?.lowercased() == "https" ? 443 : 80
        return ports.contains(url.port ?? defaultPort)
    }

    func isAllowedURL(_ url: URL) -> Bool {
        if url.absoluteString == "about:blank" { return true }
        guard url.user == nil, url.password == nil,
              let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased(), !host.isEmpty else {
            return false
        }
        if isWorkspaceLoopback(url) { return false }
        if scheme == "https" { return true }
        if scheme == "http" {
            return isLoopbackHost(url)
        }
        return false
    }

    private func isAllowedSubframeURL(_ url: URL, in webView: WKWebView) -> Bool {
        if let scheme = url.scheme?.lowercased(), scheme == "about" || scheme == "blob" {
            return true
        }
        if let mainURL = webView.url,
           mainURL.scheme?.lowercased() == "https",
           !isLoopbackHost(mainURL),
           isLoopbackHost(url) {
            return false
        }
        return isAllowedURL(url)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url, let tab = tab(for: webView) else {
            decisionHandler(.cancel)
            return
        }
        let isMain = navigationAction.targetFrame?.isMainFrame ?? true
        if isMain {
            if url.absoluteString == "about:blank" {
                decisionHandler(tab.active ? .cancel : .allow)
                return
            }
            guard isAllowedURL(url) else {
                decisionHandler(.cancel)
                return
            }
            if isLoopbackHost(url),
               let currentURL = webView.url,
               currentURL.scheme?.lowercased() == "https",
               !isLoopbackHost(currentURL),
               navigationAction.navigationType != .linkActivated,
               tab.userInitiatedURL != url.absoluteString {
                decisionHandler(.cancel)
                return
            }
            if tab.userInitiatedURL == url.absoluteString {
                tab.userInitiatedURL = ""
            }
            if tab.grantedSite != nil && site(url) != tab.grantedSite {
                revokeAgent(on: tab)
            }
            tab.requestedURL = url.absoluteString
            decisionHandler(.allow)
            return
        }
        decisionHandler(isAllowedSubframeURL(url, in: webView) ? .allow : .cancel)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        if !navigationResponse.canShowMIMEType {
            if #available(macOS 11.3, *) {
                decisionHandler(.download)
            } else {
                decisionHandler(.cancel)
            }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        guard let tab = tab(for: webView) else { return }
        tab.revision += 1
        tab.observedRevision = nil
        tab.observedCount = nil
        tab.lastAgentAction = ""
        tab.isInspecting = false
        tab.diagnostics.removeAll()
        syncInspectable(for: tab)
        if tab === activeTab { emitState() }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard let tab = tab(for: webView) else { return }
        tab.lastError = ""
        syncInspectable(for: tab)
        if tab === activeTab { emitState() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let tab = tab(for: webView) else { return }
        tab.lastError = ""
        if tab.grantedSite != nil && site(webView.url) != tab.grantedSite {
            revokeAgent(on: tab)
        }
        syncInspectable(for: tab)
        emitState()
        flushNavigationWaiters(for: tab)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard let tab = tab(for: webView) else { return }
        revokeAgent(on: tab)
        tab.lastError = "Page process terminated. Reload to try again."
        emitState()
        flushNavigationWaiters(for: tab)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleLoadError(error, for: webView)
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        handleLoadError(error, for: webView)
    }

    private func handleLoadError(_ error: Error, for webView: WKWebView) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 {
            return
        }
        guard let tab = tab(for: webView) else { return }
        revokeAgent(on: tab)
        tab.lastError = error.localizedDescription
        emitState()
        flushNavigationWaiters(for: tab)
    }

    @available(macOS 12.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.deny)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        guard let window = windowProvider(), window.isVisible, window.attachedSheet == nil else {
            completionHandler()
            return
        }
        let alert = NSAlert()
        alert.messageText = frame.request.url?.host ?? "Website"
        alert.informativeText = String(message.prefix(1500))
        alert.addButton(withTitle: isChinese ? "好" : "OK")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        guard let window = windowProvider(), window.isVisible, window.attachedSheet == nil else {
            completionHandler(false)
            return
        }
        let alert = NSAlert()
        alert.messageText = frame.request.url?.host ?? "Website"
        alert.informativeText = String(message.prefix(1500))
        alert.addButton(withTitle: isChinese ? "继续" : "Continue")
        alert.addButton(withTitle: isChinese ? "取消" : "Cancel")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        guard let window = windowProvider(), window.isVisible, window.attachedSheet == nil else {
            completionHandler(nil)
            return
        }
        let alert = NSAlert()
        alert.messageText = frame.request.url?.host ?? "Website"
        alert.informativeText = String(prompt.prefix(1500))
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = String((defaultText ?? "").prefix(500))
        alert.accessoryView = field
        alert.addButton(withTitle: isChinese ? "确定" : "OK")
        alert.addButton(withTitle: isChinese ? "取消" : "Cancel")
        alert.beginSheetModal(for: window) { response in
            completionHandler(response == .alertFirstButtonReturn ? field.stringValue : nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        guard let window = windowProvider(), window.isVisible, window.attachedSheet == nil else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard navigationAction.navigationType == .linkActivated,
              let url = navigationAction.request.url,
              url.absoluteString != "about:blank",
              isAllowedURL(url) else {
            return nil
        }
        if tabs.count < Self.maxTabs {
            activeTab.webView.isHidden = true
            let nextTab = createTab()
            nextTab.active = true
            nextTab.requestedURL = url.absoluteString
            nextTab.userInitiatedURL = url.absoluteString
            tabs.append(nextTab)
            selectedIndex = tabs.count - 1
            syncVisibleTabWebViews()
            nextTab.webView.load(URLRequest(url: url))
            emitState()
            return nil
        }
        let tab = activeTab
        if tab.grantedSite != nil && site(url) != tab.grantedSite {
            revokeAgent(on: tab)
        }
        tab.requestedURL = url.absoluteString
        tab.userInitiatedURL = url.absoluteString
        tab.lastError = ""
        tab.webView.load(URLRequest(url: url))
        emitState()
        return nil
    }
}

@available(macOS 11.3, *)
extension DesktopBrowserHost: WKDownloadDelegate {
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let downloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        guard let downloads else {
            completionHandler(nil)
            return
        }
        let cleanName = suggestedFilename
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let baseName = cleanName.isEmpty ? "download" : String(cleanName.prefix(120))
        var candidate = downloads.appendingPathComponent(baseName)
        let ext = candidate.pathExtension
        let stem = candidate.deletingPathExtension().lastPathComponent
        var suffix = 1
        while FileManager.default.fileExists(atPath: candidate.path) && suffix < 1000 {
            let nextName = ext.isEmpty ? "\(stem) (\(suffix))" : "\(stem) (\(suffix)).\(ext)"
            candidate = downloads.appendingPathComponent(nextName)
            suffix += 1
        }
        downloadNames[ObjectIdentifier(download)] = candidate.lastPathComponent
        completionHandler(candidate)
    }

    func downloadDidFinish(_ download: WKDownload) {
        let filename = downloadNames.removeValue(forKey: ObjectIdentifier(download)) ?? "file"
        activeTab.lastDownload = filename
        emitState()
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadNames.removeValue(forKey: ObjectIdentifier(download))
    }
}
