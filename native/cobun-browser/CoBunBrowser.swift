import AppKit
import WebKit

// One native window, two independent website data stores. Only the guest receives the
// fixed element-observation script. Its opaque handles expire on use or navigation.
final class Browser: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate,
  WKUIDelegate, NSTextFieldDelegate, WKScriptMessageHandler
{
  private static let profileDefaultsKey = "CoBunBrowserPersistentProfile"
  private static let savedURLDefaultsKey = "CoBunBrowserSavedURL"
  private static let isolatedProfileUUID = UUID(uuidString: "7B8C5E4A-2D91-4F3B-9C6E-1A4D8F2E3B5C")!

  let window = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 1240, height: 780),
    styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
  var guest: WKWebView
  let chat: WKWebView
  let world = WKContentWorld.world(name: "CoBunBrowserControls")
  private let guestTargetsScript: String
  private let guestDiagnosticsScript: String?
  private let userDefaults: UserDefaults
  private let canUsePersistentDataStore: Bool
  private let sessionPersistenceEnabled: Bool
  private(set) var persistentProfile: Bool
  let address = NSTextField()
  let status = NSTextField(labelWithString: "")
  let activity = NSTextField(labelWithString: "")
  let split = BrowserSplitController()
  let pageSurface = NSView()
  let mode = NSSegmentedControl()
  let toggle = NSButton()
  let titleControls = NSStackView()
  let locationBox = NSBox()
  let siteIcon = NSImageView()
  let authorityIcon = NSImageView()
  let stage = NSView()
  let panel = NSBox()
  let compass = BrowserCompass()
  let recoveryMark = NSImageView()
  let headline = NSTextField(labelWithString: "")
  let guidance = NSTextField(wrappingLabelWithString: "")
  let pageAction = NSButton()
  let progress = NSProgressIndicator()
  var lastCompact: Bool?
  var lastCanStack = false
  var prefersStacked = false
  private var stackedChatFraction: CGFloat = 0.46
  var wideChatVisible = true
  var requestedPage: URL?
  var failedPage: URL?
  var notice: String?
  var chatPane: NSSplitViewItem!
  var pagePane: NSSplitViewItem!
  let share = NSButton()
  let profile = NSButton()
  let draft = NSButton()
  let back = NSButton()
  let forward = NSButton()
  let reload = NSButton()
  var historyObservers: [NSKeyValueObservation] = []
  var workspace: URL?
  var grantedSite: String?
  var revision = 0
  var capturingSnapshot = false
  var observedRevision: Int?
  var observedCount: Int?
  var lastClickedLabel: String?
  var narrowChat = false
  var chinese = false
  var diagnostics: [[String: Any]] = []
  let agentNavigation = BrowserNavigationTracker()
  private var chatCrashReloadCount = 0

  init(
    script: String,
    diagnosticsScript: String? = nil,
    userDefaults: UserDefaults = .standard,
    sessionPersistenceEnabled: Bool? = nil
  ) {
    let hasBundle = !(Bundle.main.bundleIdentifier ?? "").isEmpty
    let persistSession = sessionPersistenceEnabled ?? hasBundle
    let initialPersistent = persistSession
      ? ((userDefaults.object(forKey: Self.profileDefaultsKey) as? Bool) ?? true)
      : false
    self.guestTargetsScript = script
    self.guestDiagnosticsScript = diagnosticsScript
    self.userDefaults = userDefaults
    self.canUsePersistentDataStore = hasBundle
    self.sessionPersistenceEnabled = persistSession
    self.persistentProfile = initialPersistent
    self.guest = Self.makeGuestWebView(
      persistent: initialPersistent && hasBundle,
      script: script,
      diagnosticsScript: diagnosticsScript,
      world: world
    )
    let trusted = WKWebViewConfiguration()
    trusted.websiteDataStore = .nonPersistent()
    trusted.applicationNameForUserAgent = "CoBunBrowserWorkspace/1"
    chat = WKWebView(frame: .zero, configuration: trusted)
    super.init()
    if diagnosticsScript != nil {
      guest.configuration.userContentController.add(self, name: "cobunBrowserDiagnostics")
    }
  }

  private static func makeGuestWebView(
    persistent: Bool,
    script: String,
    diagnosticsScript: String?,
    world: WKContentWorld
  ) -> WKWebView {
    let config = WKWebViewConfiguration()
    if persistent {
      config.websiteDataStore = WKWebsiteDataStore(forIdentifier: isolatedProfileUUID)
    } else {
      config.websiteDataStore = .nonPersistent()
    }
    config.userContentController.addUserScript(
      WKUserScript(
        source: script, injectionTime: .atDocumentStart,
        forMainFrameOnly: true, in: world))
    if let diag = diagnosticsScript {
      config.userContentController.addUserScript(
        WKUserScript(
          source: diag, injectionTime: .atDocumentStart,
          forMainFrameOnly: true, in: .page))
    }
    return WKWebView(frame: .zero, configuration: config)
  }

  func t(_ en: String, _ zh: String) -> String { chinese ? zh : en }
  func configure(_ button: NSButton, _ text: String, _ action: Selector, _ name: String? = nil) {
    button.title = text
    button.bezelStyle = .rounded
    button.target = self
    button.action = action
    button.setAccessibilityLabel(name ?? text)
  }

  func start(_ url: URL, language: String) {
    workspace = url
    chinese = language.hasPrefix("zh")
    window.title = "CoBun Browser"
    window.minSize = NSSize(width: 420, height: 360)
    window.delegate = self
    guest.navigationDelegate = self
    guest.uiDelegate = self
    guest.allowsBackForwardNavigationGestures = true
    guest.allowsMagnification = true
    chat.navigationDelegate = self
    chat.uiDelegate = self
    buildChrome()
    installMenus()
    chat.load(URLRequest(url: url))
    attachGuestObservers()
    layout()
    split.view.layoutSubtreeIfNeeded()
    split.splitView.setPosition(round(window.frame.width * 0.40), ofDividerAt: 0)
    window.center()
    activate()
    focusAddress()
  }

  private func attachGuestObservers() {
    for obs in historyObservers { obs.invalidate() }
    historyObservers = [
      guest.observe(\.url, options: [.new]) { [weak self] _, _ in self?.sync() },
      guest.observe(\.canGoBack, options: [.new]) { [weak self] _, _ in self?.sync() },
      guest.observe(\.canGoForward, options: [.new]) { [weak self] _, _ in self?.sync() },
      guest.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in self?.sync() },
      pagePane.observe(\.isCollapsed, options: [.new]) { [weak self] item, _ in
        guard let self else { return }
        if item.isCollapsed && self.grantedSite != nil { self.revoke() }
        self.sync()
      },
      guest.observe(\.isLoading, options: [.new]) { [weak self] _, _ in self?.sync() },
    ]
  }

  private func persistCurrentPage(_ url: URL?) {
    guard sessionPersistenceEnabled else { return }
    guard persistentProfile, let url, allowed(url) else {
      if !persistentProfile {
        userDefaults.removeObject(forKey: Self.savedURLDefaultsKey)
      }
      return
    }
    userDefaults.set(url.absoluteString, forKey: Self.savedURLDefaultsKey)
  }

  func restoreSavedPageIfNeeded() {
    guard sessionPersistenceEnabled, persistentProfile,
      let raw = userDefaults.string(forKey: Self.savedURLDefaultsKey),
      let url = URL(string: raw), allowed(url)
    else { return }
    openPage(url)
  }

  @objc func toggleProfile() {
    persistentProfile.toggle()
    if sessionPersistenceEnabled {
      userDefaults.set(persistentProfile, forKey: Self.profileDefaultsKey)
      if !persistentProfile {
        userDefaults.removeObject(forKey: Self.savedURLDefaultsKey)
      }
    }
    let currentURL = guest.url.flatMap { allowed($0) ? $0 : nil }
      ?? requestedPage.flatMap { allowed($0) ? $0 : nil }
    revoke()
    agentNavigation.cancel("The browser profile changed.")
    diagnostics.removeAll()
    for obs in historyObservers { obs.invalidate() }
    historyObservers.removeAll()
    let oldGuest = guest
    oldGuest.stopLoading()
    oldGuest.navigationDelegate = nil
    oldGuest.uiDelegate = nil
    if guestDiagnosticsScript != nil {
      oldGuest.configuration.userContentController.removeScriptMessageHandler(forName: "cobunBrowserDiagnostics")
    }
    if !oldGuest.configuration.websiteDataStore.isPersistent {
      oldGuest.configuration.websiteDataStore.removeData(
        ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
        modifiedSince: .distantPast
      ) {}
    }
    oldGuest.removeFromSuperview()

    let fresh = Self.makeGuestWebView(
      persistent: persistentProfile && canUsePersistentDataStore,
      script: guestTargetsScript,
      diagnosticsScript: guestDiagnosticsScript,
      world: world
    )
    fresh.navigationDelegate = self
    fresh.uiDelegate = self
    fresh.allowsBackForwardNavigationGestures = true
    fresh.allowsMagnification = true
    fresh.underPageBackgroundColor = window.backgroundColor
    if guestDiagnosticsScript != nil {
      fresh.configuration.userContentController.add(self, name: "cobunBrowserDiagnostics")
    }
    guest = fresh
    stage.addSubview(fresh, positioned: .below, relativeTo: panel)
    fresh.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      fresh.leadingAnchor.constraint(equalTo: stage.leadingAnchor),
      fresh.trailingAnchor.constraint(equalTo: stage.trailingAnchor),
      fresh.topAnchor.constraint(equalTo: stage.topAnchor),
      fresh.bottomAnchor.constraint(equalTo: stage.bottomAnchor),
    ])
    if pagePane != nil {
      attachGuestObservers()
    }
    if let reloadURL = currentURL {
      openPage(reloadURL)
    } else {
      requestedPage = nil
      failedPage = nil
      sync()
    }
  }

  func activate() {
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }
  func sync() {
    let reading = guest.url.flatMap { allowed($0) ? $0 : nil }
    let showing = failedPage ?? (guest.isLoading ? requestedPage : nil) ?? reading
    let editing = address.currentEditor() != nil
    if !editing { address.stringValue = showing?.absoluteString ?? "" }
    back.isEnabled = guest.canGoBack
    forward.isEnabled = guest.canGoForward
    reload.isEnabled = showing != nil
    let loading = guest.isLoading && failedPage == nil
    let reloadLabel = loading ? t("Stop loading", "停止加载") : t("Reload", "刷新")
    symbol(reload, loading ? "xmark" : "arrow.clockwise", label: reloadLabel)
    let profileLabel = persistentProfile
      ? t("Keep sign-in (click for private)", "持久登录态（点击切为无痕）")
      : t("Private browsing (click to keep sign-in)", "无痕浏览（点击保留登录态）")
    symbol(profile, persistentProfile ? "checkmark.shield" : "eyeglasses", label: profileLabel)
    profile.toolTip = profileLabel
    profile.contentTintColor = persistentProfile ? .secondaryLabelColor : browserAccent
    siteIcon.image = glyph(showing == nil ? "globe" : "network", size: 13)
    progress.doubleValue = guest.estimatedProgress
    progress.isHidden = !loading
    let available = reading != nil && !loading && failedPage == nil && !pagePane.isCollapsed
    draft.isEnabled = available
    let shared = grantedSite != nil
    share.isEnabled = shared || available
    share.title = shared ? t("Take over", "收回控制") : t("Allow agent", "允许 CoBun 操作")
    share.setAccessibilityLabel(share.title)
    share.setAccessibilityHelp(
      shared
      ? t("Return control to you", "收回此网页的控制权")
      : t("Let this chat inspect and click controls on this site", "允许当前对话查看和点击此站点的控件"))
    share.bezelColor = shared ? browserAccent : nil
    authorityIcon.image = glyph(shared ? "cursorarrow.rays" : "hand.raised", size: 14)
    authorityIcon.contentTintColor = shared ? browserAccent : .secondaryLabelColor
    let ownership =
      shared
      ? t("Agent can click · ", "CoBun 可操作 · ") + (reading?.host ?? "")
      : t("You control this page", "由你控制网页")
    status.stringValue = ownership
    status.textColor = shared ? browserAccent : .labelColor
    let detail: String?
    if let notice {
      detail = notice
    } else if shared, let label = lastClickedLabel {
      detail = t("Clicked “", "已点击「") + label + t("”", "」")
    } else if shared, let count = observedCount {
      detail = count == 0
        ? t("No visible buttons or links", "当前视野内没有可操作的按钮或链接")
        : t("Found \(count) visible control" + (count == 1 ? "" : "s"), "已找到 \(count) 个可操作控件")
    } else if shared {
      detail = canStack && !prefersStacked
        ? t("Choose Both to chat while the page stays visible.", "选择「同屏」，即可边聊天边看网页。")
        : t("Tell CoBun which button or link to click.", "在对话里告诉 CoBun 要点哪个按钮或链接。")
    } else {
      detail = nil
    }
    activity.stringValue = detail ?? ""
    activity.isHidden = detail == nil
    activity.textColor = notice == nil ? .secondaryLabelColor : .systemRed
    updateStage(empty: reading == nil && !loading, failed: failedPage != nil)
  }
  @objc func addToDraft() {
    guard let page = guest.url, allowed(page),
      var address = URLComponents(url: page, resolvingAgainstBaseURL: false)
    else { return }
    address.query = nil
    address.fragment = nil
    guard let link = address.url?.absoluteString else { return }
    let script = """
      const input = document.querySelector("#prompt");
      if (!document.querySelector("#connectionState.is-connected") || !input?.dataset.cobunDraftTarget ||
          input.disabled || input.getAttribute("aria-busy") === "true") return false;
      input.value += (input.value ? '\\n\\n' : '') + link;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      return true;
      """
    chat.callAsyncJavaScript(script, arguments: ["link": link], in: nil, in: .page) {
      [weak self] result in
      guard let self else { return }
      if case .success(let value) = result, value as? Bool == true {
        self.narrowChat = true
        self.wideChatVisible = true
        self.layout()
        self.window.makeFirstResponder(self.chat)
      } else {
        self.notice = self.t("Wait for the chat to connect.", "请等对话连接后重试。")
        self.sync()
      }
    }
  }
  @objc func goBack() { if !pagePane.isCollapsed { guest.goBack() } }
  @objc func goForward() { if !pagePane.isCollapsed { guest.goForward() } }
  @objc func refresh() {
    if pagePane.isCollapsed { return }
    if guest.isLoading {
      guest.stopLoading()
    } else if let page = failedPage {
      openPage(page)
    } else {
      guest.reload()
    }
  }
  @objc func focusAddress() {
    narrowChat = false
    layout()
    window.makeFirstResponder(address)
    address.selectText(nil)
    locationBox.borderColor = browserAccent
  }
  func controlTextDidChange(_ notification: Notification) {
    if notice != nil {
      notice = nil
      sync()
    }
  }
  func controlTextDidBeginEditing(_ notification: Notification) {
    locationBox.borderColor = browserAccent
  }
  func controlTextDidEndEditing(_ notification: Notification) {
    locationBox.borderColor = .separatorColor
  }
  func control(
    _ control: NSControl, textView: NSTextView, doCommandBy selector: Selector
  ) -> Bool {
    guard control === address, selector == #selector(NSResponder.cancelOperation(_:)),
      !textView.hasMarkedText()
    else { return false }
    notice = nil
    window.makeFirstResponder(panel.isHidden ? guest : pageAction)
    sync()
    return true
  }
  @objc func toggleChat() {
    if compact {
      narrowChat = chatPane.isCollapsed
      prefersStacked = false
    } else { wideChatVisible.toggle() }
    layout()
  }
  @objc func selectPane() {
    narrowChat = mode.selectedSegment == 0
    prefersStacked = mode.selectedSegment == 2
    layout()
    let pageFocus: NSView = panel.isHidden ? guest : pageAction
    window.makeFirstResponder(narrowChat || prefersStacked ? chat : pageFocus)
  }
  var compact: Bool { window.frame.width < 940 }
  var canStack: Bool { compact && window.frame.height >= 600 }
  func layout() {
    guard let pagePane, let chatPane else { return }
    lastCompact = compact
    lastCanStack = canStack
    let stacked = canStack && prefersStacked
    let splitView = split.splitView
    let orientationChanged = splitView.isVertical == stacked
    if orientationChanged {
      if !splitView.isVertical && splitView.bounds.height > 0 {
        stackedChatFraction = chat.frame.height / splitView.bounds.height
      }
      splitView.isVertical = !stacked
    }
    let showChat = stacked || (compact ? narrowChat : wideChatVisible)
    let showPage = stacked || !compact || !narrowChat
    if showChat && chatPane.isCollapsed { chatPane.isCollapsed = false }
    if showPage && pagePane.isCollapsed { pagePane.isCollapsed = false }
    if !showChat && !chatPane.isCollapsed { chatPane.isCollapsed = true }
    if !showPage && !pagePane.isCollapsed { pagePane.isCollapsed = true }
    toggle.isHidden = compact
    mode.isHidden = !compact
    mode.setEnabled(canStack, forSegment: 2)
    mode.setToolTip(
      canStack ? t("Show chat and webpage together", "同时显示对话和网页")
        : t("Make the window taller to show both panes", "加高窗口即可同时显示对话和网页"),
      forSegment: 2)
    mode.selectedSegment = stacked ? 2 : (narrowChat ? 0 : 1)
    if orientationChanged && showChat && showPage {
      split.view.layoutSubtreeIfNeeded()
      let position = stacked
        ? splitView.bounds.height * stackedChatFraction
        : splitView.bounds.width * 0.40
      splitView.setPosition(round(position), ofDividerAt: 0)
    }
    let name = wideChatVisible ? t("Hide chat", "隐藏对话") : t("Show chat", "显示对话")
    toggle.title = name
    toggle.setAccessibilityLabel(name)
    sync()
  }
  func windowDidResize(_ notification: Notification) {
    if compact != lastCompact || canStack != lastCanStack { layout() }
  }
  func windowWillClose(_ notification: Notification) {
    revoke()
    NSApp.terminate(nil)
  }

  func site(_ url: URL?) -> String? {
    guard let u = url, let scheme = u.scheme?.lowercased(), let host = u.host?.lowercased() else {
      return nil
    }
    return scheme + "://" + host + ":" + String(u.port ?? (scheme == "https" ? 443 : 80))
  }
  private func isLoopback(_ u: URL) -> Bool {
    guard let host = u.host?.lowercased() else { return false }
    return ["127.0.0.1", "localhost", "[::1]", "::1"].contains(host)
  }
  func allowed(_ u: URL) -> Bool {
    guard let scheme = u.scheme?.lowercased(), let host = u.host?.lowercased(), !host.isEmpty,
      u.user == nil, u.password == nil,
      u.fragment?.components(separatedBy: "&").contains(where: {
        $0.lowercased().hasPrefix("token=")
      }) != true
    else { return false }
    let local = isLoopback(u)
    let defaultPort = scheme == "https" ? 443 : 80
    if local && (u.port ?? defaultPort) == workspace?.port { return false }
    return scheme == "https" || (scheme == "http" && local)
  }
  @objc func navigate() {
    let raw = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let local =
      raw.range(
        of: #"^(localhost|127\.0\.0\.1|\[::1\])(:|/|$)"#, options: [.regularExpression, .caseInsensitive])
      != nil
    let value = raw.contains("://") ? raw : (local ? "http://" : "https://") + raw
    guard !raw.isEmpty, !raw.contains(where: { $0.isWhitespace || $0 == "\\" }),
      let url = URL(string: value), allowed(url)
    else {
      notice = t("Use an HTTPS or localhost address.", "请输入 HTTPS 网址或 localhost 地址。")
      sync()
      return
    }
    window.makeFirstResponder(guest)
    openPage(url)
  }
  @discardableResult
  func openPage(_ url: URL) -> WKNavigation? {
    notice = nil
    failedPage = nil
    requestedPage = url
    if address.currentEditor() != nil { window.makeFirstResponder(nil) }
    address.stringValue = url.absoluteString
    persistCurrentPage(url)
    return guest.load(URLRequest(url: url))
  }

  func revoke() {
    revision += 1
    grantedSite = nil
    observedRevision = nil
    observedCount = nil
    lastClickedLabel = nil
    notice = nil
  }
  @objc func toggleAgent() {
    if grantedSite != nil {
      revoke()
    } else if !guest.isLoading, !pagePane.isCollapsed, failedPage == nil, let url = guest.url,
      allowed(url)
    {
      grantedSite = site(url)
      revision += 1
      notice = nil
    }
    sync()
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if webView === chat {
      if site(url) == site(workspace) {
        decisionHandler(.allow)
      } else if action.targetFrame?.isMainFrame == false,
        ["about", "blob"].contains(url.scheme?.lowercased() ?? "")
      {
        decisionHandler(.allow)
      } else {
        decisionHandler(.cancel)
      }
      return
    }
    if url.absoluteString == "about:blank" && guest.url == nil {
      decisionHandler(.allow)
      return
    }
    if allowed(url) {
      if action.targetFrame?.isMainFrame == false,
        let mainURL = guest.url, mainURL.scheme?.lowercased() == "https",
        !isLoopback(mainURL), isLoopback(url)
      {
        decisionHandler(.cancel)
        return
      }
      if action.targetFrame?.isMainFrame == true {
        requestedPage = url
        if grantedSite != nil && site(url) != grantedSite { revoke() }
      }
      decisionHandler(.allow)
    } else {
      decisionHandler(.cancel)
    }
  }
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if webView === guest, navigationAction.targetFrame == nil,
      let url = navigationAction.request.url, url.absoluteString != "about:blank", allowed(url)
    {
      openPage(url)
    }
    return nil
  }
  func webView(
    _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) { decisionHandler(.deny) }
  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void
  ) {
    guard window.isVisible, window.attachedSheet == nil else {
      completionHandler()
      return
    }
    let alert = NSAlert()
    alert.messageText = webView === chat ? "CoBun" : (frame.request.url?.host ?? "Website")
    alert.informativeText = String(message.prefix(1500))
    alert.addButton(withTitle: t("OK", "好"))
    alert.beginSheetModal(for: window) { _ in completionHandler() }
  }
  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    guard window.isVisible, window.attachedSheet == nil else {
      completionHandler(false)
      return
    }
    let alert = NSAlert()
    alert.messageText = webView === chat ? "CoBun" : (frame.request.url?.host ?? "Website")
    alert.informativeText = String(message.prefix(1500))
    alert.addButton(withTitle: t("Continue", "继续"))
    alert.addButton(withTitle: t("Cancel", "取消"))
    alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
  }
  func webView(
    _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?, initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping (String?) -> Void
  ) {
    guard window.isVisible, window.attachedSheet == nil else {
      completionHandler(nil)
      return
    }
    let alert = NSAlert()
    alert.messageText = webView === chat ? "CoBun" : (frame.request.url?.host ?? "Website")
    alert.informativeText = String(prompt.prefix(1500))
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    field.stringValue = String((defaultText ?? "").prefix(500))
    alert.accessoryView = field
    alert.addButton(withTitle: t("OK", "确定"))
    alert.addButton(withTitle: t("Cancel", "取消"))
    alert.beginSheetModal(for: window) {
      completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil)
    }
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    guard window.isVisible, window.attachedSheet == nil else {
      completionHandler(nil)
      return
    }
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.name == "cobunBrowserDiagnostics", message.webView === guest,
      let raw = message.body as? [String: Any],
      let level = raw["level"] as? String, ["error", "warn", "network"].contains(level),
      let source = raw["source"] as? String,
      let text = raw["message"] as? String, !text.isEmpty
    else { return }
    var entry: [String: Any] = [
      "level": level,
      "source": String(source.prefix(40)),
      "message": String(text.prefix(400)),
      "timestamp": (raw["timestamp"] as? Double) ?? (Date().timeIntervalSince1970 * 1000),
    ]
    if let url = raw["url"] as? String, !url.isEmpty { entry["url"] = String(url.prefix(240)) }
    if let status = raw["status"] as? Int { entry["status"] = status }
    if let durationMs = raw["durationMs"] as? Int { entry["durationMs"] = durationMs }
    diagnostics.append(entry)
    if diagnostics.count > 50 { diagnostics.removeFirst(diagnostics.count - 50) }
  }
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    if webView === guest {
      revision += 1
      observedCount = nil
      lastClickedLabel = nil
      failedPage = nil
      notice = nil
      diagnostics.removeAll()
      sync()
    }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if webView === chat {
      chatCrashReloadCount = 0
    } else if webView === guest {
      if grantedSite != nil && site(guest.url) != grantedSite { revoke() }
      if let current = guest.url, allowed(current) {
        persistCurrentPage(current)
      }
      let host = guest.url?.host?.lowercased() ?? ""
      guest.isInspectable = host == "localhost" || host == "127.0.0.1" || host == "::1"
      sync()
      agentNavigation.finish(navigation)
    }
  }
  func failed(_ webView: WKWebView, navigation: WKNavigation?, _ error: Error) {
    guard webView === guest else { return }
    agentNavigation.finish(navigation, error: "Page navigation failed or was cancelled.")
    guard (error as NSError).code != NSURLErrorCancelled else { return }
    revoke()
    let failing = (error as NSError).userInfo[NSURLErrorFailingURLErrorKey] as? URL
    failedPage = [failing, requestedPage, guest.url].compactMap { $0 }.first(where: allowed)
    sync()
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) { failed(webView, navigation: navigation, error) }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    failed(webView, navigation: navigation, error)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if webView === guest {
      agentNavigation.cancel("The page process terminated during navigation.")
      revoke()
      failedPage = [guest.url, requestedPage].compactMap { $0 }.first(where: allowed)
      sync()
    } else if webView === chat, let workspace, chatCrashReloadCount < 3 {
      chatCrashReloadCount += 1
      chat.load(URLRequest(url: workspace))
    }
  }
}
