import AppKit
import WebKit

@MainActor
private final class BrowserTab {
    let id = UUID().uuidString
    var webView: WKWebView
    var active = false
    var requestedURL = ""
    var userInitiatedURL = ""
    var restoredTitle = ""
    var needsDeferredLoad = false
    var lastError = ""
    var grantedSite: String?
    var revision = 0
    var capturingSnapshot = false
    var observedRevision: Int?
    var observedCount: Int?
    var lastAgentAction = ""
    var lastDownload = ""
    var isInspecting = false
    var pickId: String?
    var diagnostics: [[String: Any]] = []
    var observers: [NSKeyValueObservation] = []
    let agentNavigation = BrowserNavigationTracker()

    init(webView: WKWebView) {
        self.webView = webView
    }
}

@MainActor
final class DesktopBrowserHost: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private static let profileDefaultsKey = "CoBunDesktopBrowserPersistentProfile"
    private static let savedTabsDefaultsKey = "CoBunDesktopBrowserSavedTabs"
    private static let selectedTabDefaultsKey = "CoBunDesktopBrowserSelectedTab"
    private static let isolatedProfileUUID = UUID(uuidString: "7B8C5E4A-2D91-4F3B-9C6E-1A4D8F2E3B5C")!
    private static let maxTabs = 8
    private static let maxDiagnosticsPerTab = 50

    private let container: NSView
    private let windowProvider: () -> NSWindow?
    private let isChinese: Bool
    private let allowedWorkspacePorts: () -> Set<Int>
    private let pageZoom: () -> CGFloat
    private let userDefaults: UserDefaults
    private let canUsePersistentDataStore: Bool
    private let sessionPersistenceEnabled: Bool
    private let onStateChange: ([String: Any]) -> Void
    private let onElementPicked: ([String: Any]) -> Void
    private let controlWorld = WKContentWorld.world(name: "CoBunDesktopBrowserControls")
    private let targetsScript: String?
    private let diagnosticsScript: String?

    private var tabs: [BrowserTab] = []
    private var selectedIndex = 0
    private var persistentProfile: Bool
    private var isRestoringTabs = false
    private var lastFrameBody: [String: Any]?
    private var pendingEmitWorkItem: DispatchWorkItem?
    private var downloadNames: [ObjectIdentifier: String] = [:]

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
        userDefaults: UserDefaults = .standard,
        sessionPersistenceEnabled: Bool? = nil,
        onStateChange: @escaping ([String: Any]) -> Void,
        onElementPicked: @escaping ([String: Any]) -> Void = { _ in }
    ) {
        let hasBundle = !(Bundle.main.bundleIdentifier ?? "").isEmpty
        self.container = container
        self.windowProvider = windowProvider
        self.isChinese = isChinese
        self.allowedWorkspacePorts = allowedWorkspacePorts
        self.pageZoom = pageZoom
        self.userDefaults = userDefaults
        self.canUsePersistentDataStore = hasBundle
        let persistEnabled = sessionPersistenceEnabled ?? hasBundle
        self.sessionPersistenceEnabled = persistEnabled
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
        if persistEnabled {
            if let explicit = userDefaults.object(forKey: Self.profileDefaultsKey) as? Bool {
                self.persistentProfile = explicit
            } else {
                self.persistentProfile = true
            }
        } else {
            self.persistentProfile = false
        }

        super.init()
        if !restorePersistedTabs() {
            let initial = createTab()
            tabs = [initial]
            selectedIndex = 0
        }
    }

    private func makeWebView(persistent: Bool) -> WKWebView {
        let config = WKWebViewConfiguration()
        if persistent && canUsePersistentDataStore {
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
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsMagnification = true
        webView.wantsLayer = true
        webView.layer?.masksToBounds = true
        webView.underPageBackgroundColor = NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return isDark
                ? NSColor(calibratedRed: 28.0 / 255.0, green: 25.0 / 255.0, blue: 22.0 / 255.0, alpha: 1.0)
                : NSColor(calibratedRed: 251.0 / 255.0, green: 250.0 / 255.0, blue: 247.0 / 255.0, alpha: 1.0)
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

    private func teardownTab(_ tab: BrowserTab) {
        for observer in tab.observers {
            observer.invalidate()
        }
        tab.observers.removeAll()
        tab.diagnostics.removeAll()
        tab.agentNavigation.cancel("The browser tab closed during navigation.")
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
        // During a profile switch the outgoing view still owns the previous store.
        if !webView.configuration.websiteDataStore.isPersistent {
            webView.configuration.websiteDataStore.removeData(
                ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
                modifiedSince: .distantPast
            ) {}
        }
        webView.removeFromSuperview()
    }

    private func resetSingleTab(_ tab: BrowserTab) {
        let previousFrame = tab.webView.frame
        let wasVisible = !tab.webView.isHidden
        teardownTab(tab)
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

    func closeSession(clearSavedTabs: Bool = false) {
        pendingEmitWorkItem?.cancel()
        pendingEmitWorkItem = nil
        lastFrameBody = nil
        for tab in tabs {
            revokeAgent(on: tab)
            teardownTab(tab)
        }
        tabs = [createTab()]
        selectedIndex = 0
        if clearSavedTabs {
            clearPersistedTabs()
        }
        emitState(persistSession: clearSavedTabs)
    }

    func workspaceChanged() {
        guard persistentProfile else {
            closeSession(clearSavedTabs: true)
            return
        }
        pendingEmitWorkItem?.cancel()
        pendingEmitWorkItem = nil
        lastFrameBody = nil
        var retained: [BrowserTab] = []
        let previousActive = tabs.indices.contains(selectedIndex) ? tabs[selectedIndex] : nil
        for tab in tabs {
            stopInspect(on: tab)
            revokeAgent(on: tab)
            tab.webView.isHidden = true
            if tab.active, let url = URL(string: resolvedURL(for: tab)), !isAllowedURL(url) {
                teardownTab(tab)
                continue
            }
            retained.append(tab)
        }
        if retained.isEmpty {
            retained = [createTab()]
            selectedIndex = 0
        } else if let previousActive, let nextIdx = retained.firstIndex(where: { $0 === previousActive }) {
            selectedIndex = nextIdx
        } else {
            selectedIndex = min(selectedIndex, retained.count - 1)
        }
        tabs = retained
        loadDeferredTabIfNeeded(activeTab)
        emitState()
    }

    private func isPersistableTabURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() != "about",
              !(url.fragment?.lowercased().contains("token=") ?? false) else {
            return false
        }
        return isAllowedURL(url)
    }

    private func clearPersistedTabs() {
        guard sessionPersistenceEnabled else { return }
        userDefaults.removeObject(forKey: Self.savedTabsDefaultsKey)
        userDefaults.removeObject(forKey: Self.selectedTabDefaultsKey)
    }

    private func persistTabs() {
        guard sessionPersistenceEnabled, !isRestoringTabs else { return }
        guard persistentProfile else {
            clearPersistedTabs()
            return
        }
        var entries: [[String: String]] = []
        var persistedSelected = 0
        for (index, tab) in tabs.enumerated() {
            guard tab.active else { continue }
            let raw = resolvedURL(for: tab)
            guard let url = URL(string: raw), isPersistableTabURL(url) else { continue }
            if index == selectedIndex {
                persistedSelected = entries.count
            }
            entries.append([
                "url": url.absoluteString,
                "title": tabTitle(for: tab),
            ])
            if entries.count >= Self.maxTabs { break }
        }
        if entries.isEmpty {
            clearPersistedTabs()
        } else {
            userDefaults.set(entries, forKey: Self.savedTabsDefaultsKey)
            userDefaults.set(min(persistedSelected, entries.count - 1), forKey: Self.selectedTabDefaultsKey)
        }
    }

    private func restorePersistedTabs() -> Bool {
        guard sessionPersistenceEnabled, persistentProfile,
              let rawList = userDefaults.array(forKey: Self.savedTabsDefaultsKey),
              !rawList.isEmpty else {
            return false
        }
        var validEntries: [(url: URL, title: String)] = []
        for item in rawList {
            if let dict = item as? [String: Any],
               let rawURL = dict["url"] as? String,
               let url = URL(string: rawURL),
               isPersistableTabURL(url) {
                let title = (dict["title"] as? String) ?? ""
                validEntries.append((url, title))
            } else if let rawURL = item as? String,
                      let url = URL(string: rawURL),
                      isPersistableTabURL(url) {
                validEntries.append((url, ""))
            }
            if validEntries.count >= Self.maxTabs { break }
        }
        guard !validEntries.isEmpty else { return false }
        isRestoringTabs = true
        defer { isRestoringTabs = false }
        let savedSelected = userDefaults.integer(forKey: Self.selectedTabDefaultsKey)
        let targetSelected = min(max(0, savedSelected), validEntries.count - 1)
        tabs = validEntries.enumerated().map { idx, entry in
            let tab = createTab()
            tab.active = true
            tab.requestedURL = entry.url.absoluteString
            tab.userInitiatedURL = entry.url.absoluteString
            tab.restoredTitle = entry.title
            tab.needsDeferredLoad = idx != targetSelected
            return tab
        }
        selectedIndex = targetSelected
        activeTab.webView.load(URLRequest(url: validEntries[targetSelected].url))
        return true
    }

    private func loadDeferredTabIfNeeded(_ tab: BrowserTab) {
        guard tab.needsDeferredLoad else { return }
        tab.needsDeferredLoad = false
        guard tab.active, let url = URL(string: tab.requestedURL), isAllowedURL(url) else {
            tab.active = false
            tab.requestedURL = ""
            tab.restoredTitle = ""
            return
        }
        tab.userInitiatedURL = url.absoluteString
        tab.webView.load(URLRequest(url: url))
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

    private func tabTitle(for tab: BrowserTab) -> String {
        guard tab.active else { return "" }
        if let live = tab.webView.title, !live.isEmpty {
            return live
        }
        return tab.restoredTitle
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

    @discardableResult
    private func stepHistory(
        _ item: WKBackForwardListItem?,
        immediate: WKBackForwardListItem?,
        fallback: () -> WKNavigation?
    ) -> WKNavigation? {
        activeTab.lastError = ""
        let navigation = item.flatMap { $0 == immediate ? fallback() : activeTab.webView.go(to: $0) }
        emitState()
        return navigation
    }

    private func leaveSelectedTab() {
        let tab = activeTab
        stopInspect(on: tab)
        tab.revision += 1
        tab.observedRevision = nil
        tab.observedCount = nil
        tab.agentNavigation.cancel("The active browser tab changed.")
        tab.webView.isHidden = true
    }

    private func stillShared(_ tab: BrowserTab, revision: Int, grant: String) -> Bool {
        tab === activeTab && tab.revision == revision && tab.grantedSite == grant &&
            site(tab.webView.url) == grant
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
                "title": tabTitle(for: entry),
                "isLoading": entry.active && entry.webView.isLoading,
                "agentGranted": isAgentGranted(for: entry),
                "errorCount": errorCount(for: entry),
            ]
        }
        return [
            "active": tab.active,
            "url": resolvedURL(for: tab),
            "title": tabTitle(for: tab),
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
            "supportsPersistentProfile": true,
            "activeTabId": tab.id,
            "tabs": tabSnapshots,
            "errorCount": errorCount(for: tab),
            "lastDownload": tab.lastDownload,
            "isInspecting": tab.active && tab.isInspecting,
            "documentRevision": tab.revision,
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
            tab.needsDeferredLoad = false
            if tab.requestedURL != url.absoluteString {
                tab.restoredTitle = ""
            }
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
            leaveSelectedTab()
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
                leaveSelectedTab()
                selectedIndex = idx
                loadDeferredTabIfNeeded(activeTab)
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
                closeSession(clearSavedTabs: true)
                replyHandler(state, nil)
                return
            }
            let removed = tabs.remove(at: idx)
            revokeAgent(on: removed)
            teardownTab(removed)
            if selectedIndex >= tabs.count {
                selectedIndex = tabs.count - 1
            } else if idx < selectedIndex {
                selectedIndex -= 1
            }
            loadDeferredTabIfNeeded(activeTab)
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
            tab.restoredTitle = ""
            tab.needsDeferredLoad = false
            tab.lastError = ""
            tab.lastDownload = ""
            revokeAgent(on: tab)
            resetSingleTab(tab)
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
            let config = WKFindConfiguration()
            config.backwards = backwards
            config.caseSensitive = false
            config.wraps = true
            activeTab.webView.find(query, configuration: config) { result in
                replyHandler(["found": result.matchFound], nil)
            }

        case "clearFind":
            activeTab.webView.find("", configuration: WKFindConfiguration()) { _ in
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
            guard let persistent = body["persistent"] as? Bool else {
                replyHandler(nil, "Invalid browser profile.")
                return
            }
            if persistent != persistentProfile {
                persistentProfile = persistent
                if sessionPersistenceEnabled {
                    userDefaults.set(persistent, forKey: Self.profileDefaultsKey)
                }
                for (idx, tab) in tabs.enumerated() {
                    let currentURL = tab.active ? (tab.webView.url ?? URL(string: tab.requestedURL)) : nil
                    revokeAgent(on: tab)
                    resetSingleTab(tab)
                    if tab.active, let reloadURL = currentURL, reloadURL.absoluteString != "about:blank", isAllowedURL(reloadURL) {
                        tab.requestedURL = reloadURL.absoluteString
                        tab.userInitiatedURL = reloadURL.absoluteString
                        if idx == selectedIndex {
                            tab.needsDeferredLoad = false
                            tab.webView.load(URLRequest(url: reloadURL))
                        } else {
                            tab.needsDeferredLoad = true
                        }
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
            if canUsePersistentDataStore {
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
            guard let pickId = body["pickId"] as? String, UUID(uuidString: pickId) != nil else {
                replyHandler(nil, "Missing browser selection request.")
                return
            }
            tab.pickId = pickId
            tab.isInspecting = true
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunStartPicker(pickId)",
                arguments: ["pickId": pickId],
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

        guard !tab.capturingSnapshot else {
            replyHandler(nil, "A screenshot is in progress. Retry after it finishes.")
            return
        }

        let measuring = action == "agentObserve" && body["layoutOnly"] as? Bool == true
        if action == "agentScreenshot" || measuring || (action == "agentObserve" && body["restoreLayout"] as? Bool == true) {
            if let expected = body["expectedPage"] as? [String: Any],
               (expected["tabId"] as? String != tab.id || expected["revision"] as? Int != tab.revision) {
                replyHandler(nil, "The page or control permission changed. Try again.")
                return
            }
            if let frame = body["frame"] as? [String: Any] { applyFrame(from: frame) }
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
            let samePage = self.stillShared(tab, revision: currentRevision, grant: grant)
            if action == "agentType", case .success(let output) = result, let edit = output as? [String: Any],
               let controls = edit["submitControls"] as? [[String: Any]], let label = edit["label"] as? String {
                if samePage {
                    tab.observedRevision = currentRevision
                    tab.observedCount = controls.count
                    tab.lastAgentAction = "Typed in " + String(label.prefix(80))
                    self.emitState()
                    replyHandler(edit, nil)
                } else { replyHandler(["ok": true], nil) }
                return
            }
            if (action == "agentClick" || action == "agentType"),
               case .success(let output) = result,
               let label = output as? String, !label.isEmpty {
                if samePage {
                    let prefix = action == "agentClick" ? "Clicked " : "Typed in "
                    tab.lastAgentAction = prefix + String(label.prefix(80))
                    self.emitState()
                }
                replyHandler(samePage ? ["ok": true, "label": label] : ["ok": true], nil)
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
                } else if measuring {
                    replyHandler(output, nil)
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
                    tab.lastAgentAction = action == "agentWait" ? "Waited for page" : "Read page content"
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
            let afterResize = measuring || body["restoreLayout"] as? Bool == true
            let settle = afterResize
                ? "await new Promise(r => {setTimeout(r, 200); requestAnimationFrame(() => requestAnimationFrame(() => r()))}); "
                : ""
            let inspect = measuring ? "return globalThis.cobunLayout()" : "return globalThis.cobunObserve(options)"
            tab.webView.callAsyncJavaScript(
                settle + inspect,
                arguments: ["options": body.filter { ["offset", "limit", "query"].contains($0.key) }],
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
                "return globalThis.cobunType(target, text, { clear, submit, includeSubmitControls: true })",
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
            let query = body["query"] as? String ?? ""
            let maxChars = body["maxChars"] as? Int ?? (query.isEmpty ? 4000 : 600)
            tab.webView.callAsyncJavaScript(
                "return globalThis.cobunRead(offset, maxChars, query)",
                arguments: ["offset": offset, "maxChars": maxChars, "query": query],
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
        let allowDevTools = tab.active && (tab.webView.url.map(isLoopbackHost) ?? false)
        if tab.webView.isInspectable != allowDevTools {
            tab.webView.isInspectable = allowDevTools
        }
    }

    private func stopInspect(on tab: BrowserTab) {
        tab.pickId = nil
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
        func metadata(_ tab: BrowserTab) -> BrowserPageMetadata {
            let url = tab.webView.url ?? URL(string: tab.requestedURL)
            return BrowserPageMetadata(url: url, title: tab.webView.title, shared: isAgentGranted(for: tab))
        }
        func tabSummaries() -> [[String: Any]] {
            tabs.map { entry in
                let page = metadata(entry)
                return [
                    "id": entry.id,
                    "active": entry.id == activeTab.id,
                    "url": page.url,
                    "title": page.title,
                    "agentGranted": isAgentGranted(for: entry),
                ]
            }
        }
        func resultPayload(extra: [String: Any] = [:]) -> [String: Any] {
            let page = metadata(activeTab)
            var res: [String: Any] = [
                "ok": true,
                "operation": op,
                "activeTabId": activeTab.id,
                "url": page.url,
                "title": page.title,
                "agentGranted": isAgentGranted(for: activeTab),
                "loading": activeTab.active && activeTab.webView.isLoading,
                "tabs": tabSummaries(),
            ]
            for (k, v) in extra { res[k] = v }
            return res
        }

        func wait(on tab: BrowserTab, for navigation: WKNavigation?, extra: [String: Any] = [:]) {
            tab.agentNavigation.wait(for: navigation) { error in
                if let error { replyHandler(nil, error) }
                else if tab !== self.activeTab { replyHandler(nil, "The active browser tab changed.") }
                else { replyHandler(resultPayload(extra: extra), nil) }
            }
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
            let navigation = tab.webView.load(URLRequest(url: url))
            emitState()
            wait(on: tab, for: navigation, extra: ["sameOrigin": sameOrigin])

        case "reload":
            let tab = activeTab
            tab.lastError = ""
            tab.diagnostics.removeAll()
            tab.lastAgentAction = "Reloaded page"
            let navigation = tab.webView.reload()
            emitState()
            wait(on: tab, for: navigation)

        case "back":
            let tab = activeTab
            guard let backItem = usableBackItem(for: tab) else {
                replyHandler(nil, "Cannot go back further in browser history.")
                return
            }
            tab.lastAgentAction = "Went back"
            let navigation = stepHistory(backItem, immediate: tab.webView.backForwardList.backItem) {
                tab.webView.goBack()
            }
            wait(on: tab, for: navigation)

        case "forward":
            let tab = activeTab
            guard let fwdItem = usableForwardItem(for: tab) else {
                replyHandler(nil, "Cannot go forward further in browser history.")
                return
            }
            tab.lastAgentAction = "Went forward"
            let navigation = stepHistory(fwdItem, immediate: tab.webView.backForwardList.forwardItem) {
                tab.webView.goForward()
            }
            wait(on: tab, for: navigation)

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
            leaveSelectedTab()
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
            let navigation = nextTab.webView.load(URLRequest(url: url))
            emitState()
            wait(on: nextTab, for: navigation)

        case "switch_tab":
            guard let tabId = body["tabId"] as? String,
                  let idx = tabs.firstIndex(where: { $0.id == tabId }) else {
                replyHandler(nil, "Browser tab not found.")
                return
            }
            if idx != selectedIndex {
                leaveSelectedTab()
                selectedIndex = idx
                loadDeferredTabIfNeeded(activeTab)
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
            teardownTab(removed)
            if selectedIndex >= tabs.count {
                selectedIndex = tabs.count - 1
            } else if idx < selectedIndex {
                selectedIndex -= 1
            }
            loadDeferredTabIfNeeded(activeTab)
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
        guard !annotate || targetsScript != nil else {
            replyHandler(nil, "Browser annotation script is unavailable.")
            return
        }
        tab.capturingSnapshot = true
        let currentRevision = tab.revision
        let view = tab.webView
        if annotate { tab.observedRevision = nil; tab.observedCount = nil }
        Task { @MainActor in
            defer { tab.capturingSnapshot = false }
            @MainActor func stillShared() -> Bool {
                self.stillShared(tab, revision: currentRevision, grant: grant) &&
                    tab.webView === view && !view.isHidden
            }
            do {
                let result = try await BrowserSnapshot.capture(view, world: controlWorld, grant: grant,
                                                               annotate: annotate, stillShared: stillShared)
                guard stillShared() else { throw BrowserSnapshot.CaptureError.changed }
                if let labels = result["annotations"] as? [[String: Any]] {
                    tab.observedRevision = currentRevision
                    tab.observedCount = labels.count
                }
                tab.lastAgentAction = annotate ? "Captured annotated screenshot" : "Captured screenshot"
                emitState()
                replyHandler(result, nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard let webView = message.webView, let tab = tab(for: webView) else {
            return
        }
        if message.name == "cobunBrowserPicker" {
            guard tab === activeTab, tab.isInspecting, let pickId = tab.pickId,
                  let raw = message.body as? [String: Any], raw["pickId"] as? String == pickId else { return }
            tab.isInspecting = false
            emitState()
            guard (raw["kind"] as? String) == "picked",
                  var element = raw["element"] as? [String: Any] else {
                return
            }
            element["pickId"] = pickId
            let revision = tab.revision
            let point = element.removeValue(forKey: "point") as? [String: Any]
            let isLocalDev = tab.webView.url.map(isLoopbackHost) ?? false
            let finishPick: @MainActor ([String: Any]) -> Void = { [weak self, weak tab] enriched in
                guard let self, let tab, tab === self.activeTab, tab.webView === webView,
                      tab.revision == revision, tab.pickId == pickId else { return }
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
                            guard let self, let tab, tab === self.activeTab, tab.webView === webView,
                      tab.revision == revision, tab.pickId == pickId else { return }
                            var payload = enriched
                            tab.webView.takeSnapshot(with: config) { [weak self] image, _ in
                                guard let self, tab === self.activeTab, tab.webView === webView,
                                      tab.revision == revision, tab.pickId == pickId else { return }
                                flashPicked()
                                if let image, let encoded = BrowserSnapshot.jpeg(image, maxWidth: 720) {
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
            teardownTab(tab)
        }
        tabs.removeAll()
    }

    private func scheduleEmitState() {
        guard pendingEmitWorkItem == nil else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.tabs.isEmpty else { return }
            self.pendingEmitWorkItem = nil
            self.persistTabs()
            self.onStateChange(self.state)
        }
        pendingEmitWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03, execute: work)
    }

    private func emitState(persistSession: Bool = true) {
        pendingEmitWorkItem?.cancel()
        pendingEmitWorkItem = nil
        guard !tabs.isEmpty else { return }
        if persistSession {
            persistTabs()
        }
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
            decisionHandler(.download)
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
        if let liveTitle = webView.title, !liveTitle.isEmpty {
            tab.restoredTitle = liveTitle
        }
        if tab.grantedSite != nil && site(webView.url) != tab.grantedSite {
            revokeAgent(on: tab)
        }
        syncInspectable(for: tab)
        emitState()
        tab.agentNavigation.finish(navigation)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard let tab = tab(for: webView) else { return }
        revokeAgent(on: tab)
        tab.lastError = "Page process terminated. Reload to try again."
        emitState()
        tab.agentNavigation.cancel("The page process terminated during navigation.")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleLoadError(error, for: webView, navigation: navigation)
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        handleLoadError(error, for: webView, navigation: navigation)
    }

    private func handleLoadError(_ error: Error, for webView: WKWebView, navigation: WKNavigation?) {
        guard let tab = tab(for: webView) else { return }
        tab.agentNavigation.finish(navigation, error: "Page navigation failed or was cancelled.")
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == 102 {
            return
        }
        revokeAgent(on: tab)
        tab.lastError = error.localizedDescription
        emitState()
    }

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
        guard navigationAction.targetFrame == nil,
              let url = navigationAction.request.url,
              url.absoluteString != "about:blank",
              isAllowedURL(url) else {
            return nil
        }
        if tabs.count < Self.maxTabs {
            leaveSelectedTab()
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
