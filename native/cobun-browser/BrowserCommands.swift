import AppKit
import WebKit

extension Browser {
  func reply(_ id: Int, _ data: Any? = nil, error: String? = nil) {
    let result: [String: Any] =
      error.map { ["id": id, "error": $0] } ?? ["id": id, "data": data ?? NSNull()]
    let payload: Data
    if let encoded = try? JSONSerialization.data(withJSONObject: result, options: [.withoutEscapingSlashes]), encoded.count <= 524288 {
      payload = encoded
    } else if let fallback = try? JSONSerialization.data(withJSONObject: [
      "id": id, "error": "Response too large",
    ]) {
      payload = fallback
    } else {
      return
    }
    try? FileHandle.standardOutput.write(contentsOf: payload + Data([10]))
  }
  func command(_ message: [String: Any]) {
    guard let id = message["id"] as? Int, let action = message["action"] as? String else { return }
    if workspace == nil {
      guard action == "start", let raw = message["workspace"] as? String,
        let url = URL(string: raw),
        url.scheme == "http", url.host == "127.0.0.1", url.port != nil, url.path == "/",
        url.query == nil, url.user == nil, url.password == nil,
        url.fragment?.range(of: #"^token=[a-zA-Z0-9_-]{32,128}$"#, options: .regularExpression)
          != nil
      else {
        reply(id, error: "Invalid workspace")
        return
      }
      start(url, language: message["language"] as? String ?? "en")
      if let address = message["address"] as? String, let page = URL(string: address), allowed(page)
      {
        openPage(page)
      } else {
        restoreSavedPageIfNeeded()
      }
      reply(id, true)
      return
    }
    if action == "focus" {
      activate()
      narrowChat = false
      layout()
      if let raw = message["address"] as? String, let page = URL(string: raw), allowed(page) {
        openPage(page)
      }
      reply(id, true)
      return
    }
    if action == "revoke" {
      revoke()
      sync()
      reply(id, true)
      return
    }
    guard let grant = grantedSite, grant == site(guest.url) else {
      reply(id, error: "Open a page in CoBun Browser and choose Allow agent.")
      return
    }
    guard !pagePane.isCollapsed else {
      reply(id, error: "The browser pane is collapsed.")
      return
    }
    guard failedPage == nil else {
      reply(id, error: "The page failed to load. Reload or open a valid page.")
      return
    }
    guard window.isVisible, !window.isMiniaturized else {
      reply(id, error: "CoBun Browser window is hidden or minimized.")
      return
    }
    let current = revision
    @MainActor func stillShared() -> Bool {
      current == revision && grantedSite == grant && site(guest.url) == grant &&
        !pagePane.isCollapsed && window.isVisible && !window.isMiniaturized
    }
    if action == "console" {
      let levelFilter = (message["level"] as? String) ?? "all"
      let limit = max(1, min(50, (message["limit"] as? Int) ?? 30))
      let filtered = diagnostics.filter { entry in
        levelFilter == "all" || (entry["level"] as? String) == levelFilter
      }
      reply(id, ["site": grant, "total": diagnostics.count, "entries": Array(filtered.suffix(limit))])
      return
    }
    guard !capturingSnapshot else {
      reply(id, error: "A screenshot is in progress. Retry after it finishes.")
      return
    }
    if action == "screenshot" {
      if message["viewport"] is String {
        reply(id, error: "Viewport presets are available in the desktop Browser panel. Omit viewport to capture this window.")
        return
      }
      let annotate = (message["annotate"] as? Bool) ?? false
      capturingSnapshot = true
      if annotate { observedRevision = nil; observedCount = nil }
      Task { @MainActor in
        defer { capturingSnapshot = false }
        do {
          let result = try await BrowserSnapshot.capture(guest, world: world, grant: grant,
                                                         annotate: annotate, stillShared: stillShared)
          guard stillShared() else { throw BrowserSnapshot.CaptureError.changed }
          if let labels = result["annotations"] as? [[String: Any]] {
            observedRevision = current
            observedCount = labels.count
            sync()
          }
          reply(id, result)
        } catch {
          reply(id, error: error.localizedDescription)
        }
      }
      return
    }
    if action == "navigate" {
      let op = (message["operation"] as? String) ?? "goto"
      func navReply(sameOrigin: Bool? = nil) {
        let shared = grantedSite != nil && grantedSite == site(guest.url)
        let page = BrowserPageMetadata(url: guest.url, title: guest.title, shared: shared)
        var payload: [String: Any] = [
          "ok": true,
          "operation": op,
          "activeTabId": "main",
          "url": page.url,
          "title": page.title,
          "agentGranted": shared,
          "loading": guest.isLoading,
          "tabs": [[
            "id": "main",
            "active": true,
            "url": page.url,
            "title": page.title,
            "agentGranted": shared,
          ]],
        ]
        if let sameOrigin { payload["sameOrigin"] = sameOrigin }
        reply(id, payload)
      }
      func awaitGuestNav(_ navigation: WKNavigation?, sameOrigin: Bool? = nil) {
        agentNavigation.wait(for: navigation) { error in
          if let error { self.reply(id, error: error) }
          else { navReply(sameOrigin: sameOrigin) }
        }
      }
      switch op {
      case "list_tabs":
        navReply()
      case "goto":
        guard let raw = message["url"] as? String, let url = URL(string: raw), allowed(url) else {
          reply(id, error: "Invalid or blocked website address.")
          return
        }
        let sameOrigin = site(url) == grant
        let navigation = openPage(url)
        if sameOrigin { grantedSite = grant }
        sync()
        awaitGuestNav(navigation, sameOrigin: sameOrigin)
      case "reload":
        awaitGuestNav(guest.reload())
      case "back":
        guard guest.canGoBack else {
          reply(id, error: "Cannot go back further in browser history.")
          return
        }
        awaitGuestNav(guest.goBack())
      case "forward":
        guard guest.canGoForward else {
          reply(id, error: "Cannot go forward further in browser history.")
          return
        }
        awaitGuestNav(guest.goForward())
      default:
        reply(id, error: "Multi-tab navigation is available in the embedded desktop Browser panel.")
      }
      return
    }
    if action != "wait", guest.isLoading {
      reply(id, error: "Page is still loading; wait briefly and observe again.")
      return
    }
    let complete: (Result<Any, Error>) -> Void = { [weak self] result in
      guard let self else { return }
      let samePage = stillShared()
      if action == "type", case .success(let output) = result, let edit = output as? [String: Any],
        let controls = edit["submitControls"] as? [[String: Any]], let label = edit["label"] as? String {
        if samePage {
          self.observedRevision = current
          self.observedCount = controls.count
          self.lastClickedLabel = String(label.prefix(120))
          self.sync()
          self.reply(id, edit)
        } else { self.reply(id, true) }
        return
      }
      // A link or form submission can navigate and revoke the grant before WebKit acknowledges the action.
      if (action == "click" || action == "type"), case .success(let output) = result,
        let label = output as? String, !label.isEmpty
      {
        if samePage {
          self.lastClickedLabel = String(label.prefix(120))
          self.sync()
        }
        self.reply(id, true)
        return
      }
      guard samePage else {
        self.reply(id, error: "The page or control permission changed. Observe again.")
        return
      }
      switch result {
      case .success(let output):
        if action == "click" || action == "type" {
          self.reply(id, error: "Control changed. Observe again.")
        } else if action == "observe" {
          self.observedRevision = current
          self.observedCount = ((output as? [String: Any])?["controls"] as? [Any])?.count
          self.sync()
          self.reply(id, output)
        } else {
          if action == "scroll" {
            self.observedRevision = nil
          }
          self.reply(id, output)
        }
      case .failure: self.reply(id, error: "Page changed. Observe again.")
      }
    }
    if action == "observe" {
      observedRevision = nil
      guest.callAsyncJavaScript(
        "return globalThis.cobunObserve(options)", arguments: ["options": message.filter { ["offset", "limit", "query"].contains($0.key) }], in: nil, in: world,
        completionHandler: complete)
    } else if action == "click", let target = message["target"] as? String,
      UUID(uuidString: target) != nil, observedRevision == current
    {
      observedRevision = nil
      guest.callAsyncJavaScript(
        "return globalThis.cobunClick(target)", arguments: ["target": target], in: nil, in: world,
        completionHandler: complete)
    } else if action == "type", let target = message["target"] as? String,
      UUID(uuidString: target) != nil, let text = message["text"] as? String,
      observedRevision == current
    {
      observedRevision = nil
      let clear = (message["clear"] as? Bool) ?? true
      let submit = (message["submit"] as? Bool) ?? false
      guest.callAsyncJavaScript(
        "return globalThis.cobunType(target, text, { clear, submit, includeSubmitControls: true })",
        arguments: ["target": target, "text": text, "clear": clear, "submit": submit],
        in: nil, in: world, completionHandler: complete)
    } else if action == "press_key", let key = message["key"] as? String, !key.isEmpty {
      let shift = (message["shift"] as? Bool) ?? false
      let alt = (message["alt"] as? Bool) ?? false
      let ctrl = (message["ctrl"] as? Bool) ?? false
      let meta = (message["meta"] as? Bool) ?? false
      guest.callAsyncJavaScript(
        "return globalThis.cobunPressKey(key, { shift, alt, ctrl, meta })",
        arguments: ["key": key, "shift": shift, "alt": alt, "ctrl": ctrl, "meta": meta],
        in: nil, in: world, completionHandler: complete)
    } else if action == "scroll" {
      observedRevision = nil
      let direction = (message["direction"] as? String) ?? "down"
      let amount = message["amount"] as? Double ?? 0
      guest.callAsyncJavaScript(
        "return globalThis.cobunScroll(direction, amount > 0 ? amount : undefined)",
        arguments: ["direction": direction, "amount": amount],
        in: nil, in: world, completionHandler: complete)
    } else if action == "read" {
      let offset = message["offset"] as? Int ?? 0
      let query = message["query"] as? String ?? ""
      let maxChars = message["maxChars"] as? Int ?? (query.isEmpty ? 4000 : 600)
      guest.callAsyncJavaScript(
        "return globalThis.cobunRead(offset, maxChars, query)",
        arguments: ["offset": offset, "maxChars": maxChars, "query": query],
        in: nil, in: world, completionHandler: complete)
    } else if action == "wait" {
      let text = (message["text"] as? String) ?? ""
      let gone = (message["gone"] as? String) ?? ""
      let timeoutMs = message["timeoutMs"] as? Int ?? 4000
      guest.callAsyncJavaScript(
        "return await globalThis.cobunWait({ text, gone, timeoutMs })",
        arguments: ["text": text, "gone": gone, "timeoutMs": timeoutMs],
        in: nil, in: world, completionHandler: complete)
    } else {
      reply(id, error: "Invalid browser command")
    }
  }

}
