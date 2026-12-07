import AppKit
import WebKit

@MainActor
final class DesktopBrowserHost: NSObject, WKNavigationDelegate, WKUIDelegate {
    private let container: NSView
    private let workspacePort: () -> Int?
    private let onStateChange: ([String: Any]) -> Void
    let browserWebView: WKWebView

    private var active = false
    private var requestedURL = ""
    private var lastError = ""
    private var observers: [NSKeyValueObservation] = []

    init(
        container: NSView,
        workspacePort: @escaping () -> Int?,
        onStateChange: @escaping ([String: Any]) -> Void
    ) {
        self.container = container
        self.workspacePort = workspacePort
        self.onStateChange = onStateChange

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.15.15"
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
        self.browserWebView = webView

        super.init()

        webView.navigationDelegate = self
        webView.uiDelegate = self
        container.addSubview(webView, positioned: .above, relativeTo: nil)

        observers = [
            webView.observe(\.url, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.emitState() }
            },
            webView.observe(\.title, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.emitState() }
            },
            webView.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.emitState() }
            },
            webView.observe(\.canGoForward, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.emitState() }
            },
            webView.observe(\.isLoading, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.emitState() }
            },
            webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
                Task { @MainActor [weak self] in self?.emitState() }
            },
        ]
    }

    private func usableHistoryItem(
        in items: [WKBackForwardListItem],
        reverse: Bool = false
    ) -> WKBackForwardListItem? {
        guard active else { return nil }
        let sequence = reverse ? items.reversed() : Array(items)
        return sequence.first { $0.url.absoluteString != "about:blank" }
    }

    private var usableBackItem: WKBackForwardListItem? {
        browserWebView.canGoBack ? usableHistoryItem(in: browserWebView.backForwardList.backList, reverse: true) : nil
    }

    private var usableForwardItem: WKBackForwardListItem? {
        browserWebView.canGoForward ? usableHistoryItem(in: browserWebView.backForwardList.forwardList) : nil
    }

    private func stepHistory(
        _ item: WKBackForwardListItem?,
        immediate: WKBackForwardListItem?,
        fallback: () -> Void
    ) {
        lastError = ""
        if let item {
            if item == immediate { fallback() } else { browserWebView.go(to: item) }
        }
        emitState()
    }

    var state: [String: Any] {
        let rawURL = browserWebView.url?.absoluteString ?? ""
        let resolvedURL: String
        if !active {
            resolvedURL = ""
        } else if !rawURL.isEmpty, rawURL != "about:blank" {
            resolvedURL = rawURL
        } else {
            resolvedURL = requestedURL
        }
        return [
            "active": active,
            "url": resolvedURL,
            "title": active ? (browserWebView.title ?? "") : "",
            "canGoBack": usableBackItem != nil,
            "canGoForward": usableForwardItem != nil,
            "isLoading": active && browserWebView.isLoading,
            "progress": active ? browserWebView.estimatedProgress : 0.0,
            "error": lastError,
        ]
    }

    func handle(_ body: [String: Any]) -> (Any?, String?) {
        guard let action = body["action"] as? String else {
            return (nil, "Invalid CoBun desktop browser request.")
        }

        switch action {
        case "state":
            return (state, nil)

        case "navigate":
            guard let raw = body["url"] as? String,
                  let url = URL(string: raw),
                  url.scheme?.lowercased() != "about",
                  isAllowedURL(url) else {
                return (nil, "Invalid or blocked website address.")
            }
            active = true
            requestedURL = url.absoluteString
            lastError = ""
            applyFrame(from: body)
            browserWebView.load(URLRequest(url: url))
            emitState()
            return (state, nil)

        case "back":
            stepHistory(usableBackItem, immediate: browserWebView.backForwardList.backItem) {
                browserWebView.goBack()
            }
            return (state, nil)

        case "forward":
            stepHistory(usableForwardItem, immediate: browserWebView.backForwardList.forwardItem) {
                browserWebView.goForward()
            }
            return (state, nil)

        case "reload":
            lastError = ""
            if browserWebView.url != nil, browserWebView.url?.absoluteString != "about:blank" {
                browserWebView.reload()
            } else if let url = URL(string: requestedURL), isAllowedURL(url) {
                browserWebView.load(URLRequest(url: url))
            }
            emitState()
            return (state, nil)

        case "stop":
            browserWebView.stopLoading()
            emitState()
            return (state, nil)

        case "close":
            active = false
            requestedURL = ""
            lastError = ""
            browserWebView.stopLoading()
            browserWebView.isHidden = true
            if let blank = URL(string: "about:blank") {
                browserWebView.load(URLRequest(url: blank))
            }
            emitState()
            return (state, nil)

        case "sync":
            applyFrame(from: body)
            return (["ok": true], nil)

        case "openExternal":
            let targetURL: URL?
            if let raw = body["url"] as? String, !raw.isEmpty {
                targetURL = URL(string: raw)
            } else {
                targetURL = browserWebView.url
            }
            guard let url = targetURL,
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  isAllowedURL(url) else {
                return (nil, "Invalid external website address.")
            }
            NSWorkspace.shared.open(url)
            return (["ok": true], nil)

        default:
            return (nil, "Unknown CoBun desktop browser action.")
        }
    }

    func stop() {
        for observer in observers {
            observer.invalidate()
        }
        observers.removeAll()
        browserWebView.stopLoading()
        browserWebView.isHidden = true
        browserWebView.navigationDelegate = nil
        browserWebView.uiDelegate = nil
    }

    private func emitState() {
        onStateChange(state)
    }

    private func applyFrame(from body: [String: Any]) {
        guard active,
              let visible = body["visible"] as? Bool, visible,
              let x = numericValue(body["x"]),
              let y = numericValue(body["y"]),
              let width = numericValue(body["width"]),
              let height = numericValue(body["height"]),
              width >= 40, height >= 40 else {
            browserWebView.isHidden = true
            return
        }

        let bounds = container.bounds
        let frame = NSRect(
            x: round(x),
            y: round(bounds.height - y - height),
            width: round(width),
            height: round(height)
        )
        if browserWebView.frame != frame {
            browserWebView.frame = frame
        }
        if browserWebView.isHidden {
            browserWebView.isHidden = false
        }
    }

    private func numericValue(_ raw: Any?) -> CGFloat? {
        if let value = raw as? Double { return CGFloat(value) }
        if let value = raw as? CGFloat { return value }
        if let value = raw as? Int { return CGFloat(value) }
        return nil
    }

    private func isWorkspaceLoopback(_ url: URL) -> Bool {
        guard let wsPort = workspacePort(),
              let host = url.host?.lowercased(),
              host == "127.0.0.1" || host == "localhost" || host == "::1" else {
            return false
        }
        let defaultPort = url.scheme?.lowercased() == "https" ? 443 : 80
        return (url.port ?? defaultPort) == wsPort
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
            return host == "localhost" || host == "127.0.0.1"
        }
        return false
    }

    private func isAllowedSubframeURL(_ url: URL) -> Bool {
        if let scheme = url.scheme?.lowercased(), scheme == "about" || scheme == "blob" {
            return true
        }
        return isAllowedURL(url)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let isMain = navigationAction.targetFrame?.isMainFrame ?? true
        if isMain {
            if url.absoluteString == "about:blank" {
                decisionHandler(active ? .cancel : .allow)
                return
            }
            if isAllowedURL(url) {
                requestedURL = url.absoluteString
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
            }
            return
        }
        decisionHandler(isAllowedSubframeURL(url) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        lastError = ""
        emitState()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        lastError = ""
        emitState()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleLoadError(error)
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        handleLoadError(error)
    }

    private func handleLoadError(_ error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        lastError = error.localizedDescription
        emitState()
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url,
           url.absoluteString != "about:blank",
           isAllowedURL(url) {
            requestedURL = url.absoluteString
            lastError = ""
            webView.load(URLRequest(url: url))
            emitState()
        }
        return nil
    }
}
