import AppKit
import WebKit

extension Browser {
  func reply(_ id: Int, _ data: Any? = nil, error: String? = nil) {
    let result: [String: Any] =
      error.map { ["id": id, "error": $0] } ?? ["id": id, "data": data ?? NSNull()]
    let payload: Data
    if let encoded = try? JSONSerialization.data(withJSONObject: result), encoded.count <= 524288 {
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
    if action == "console" {
      let levelFilter = (message["level"] as? String) ?? "all"
      let limit = max(1, min(50, (message["limit"] as? Int) ?? 30))
      let filtered = diagnostics.filter { entry in
        levelFilter == "all" || (entry["level"] as? String) == levelFilter
      }
      reply(id, ["site": grant, "total": diagnostics.count, "entries": Array(filtered.suffix(limit))])
      return
    }
    if action == "screenshot" {
      let annotate = (message["annotate"] as? Bool) ?? false
      let current = revision
      let takeActual: ([[String: Any]]?) -> Void = { [weak self] annotations in
        guard let self else { return }
        let cleanup: () -> Void = {
          if annotate {
            self.guest.callAsyncJavaScript(
              "return globalThis.cobunAnnotate(false)", arguments: [:], in: nil, in: self.world,
              completionHandler: nil)
          }
        }
        guard current == self.revision, self.grantedSite == grant else {
          cleanup()
          self.reply(id, error: "The page or control permission changed. Try again.")
          return
        }
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = NSNumber(value: min(Int(max(self.guest.bounds.width, 320)), 1280))
        self.guest.takeSnapshot(with: config) { [weak self] image, error in
          cleanup()
          guard let self else { return }
          guard current == self.revision, self.grantedSite == grant else {
            self.reply(id, error: "The page or control permission changed. Try again.")
            return
          }
          guard error == nil, let image, let encoded = Self.encodeGuestJPEG(image, maxWidth: 1280) else {
            self.reply(id, error: "Could not capture a screenshot of the current page.")
            return
          }
          var cleanURL = grant
          if let u = self.guest.url, var comps = URLComponents(url: u, resolvingAgainstBaseURL: false) {
            comps.query = nil
            comps.fragment = nil
            cleanURL = comps.url?.absoluteString ?? grant
          }
          var response: [String: Any] = [
            "mediaType": "image/jpeg",
            "data": encoded.data.base64EncodedString(),
            "width": encoded.width,
            "height": encoded.height,
            "size": encoded.data.count,
            "site": grant,
            "url": cleanURL,
            "title": String((self.guest.title ?? "").prefix(160)),
          ]
          if let annotations {
            response["annotations"] = annotations
          }
          self.reply(id, response)
        }
      }
      if annotate {
        guest.callAsyncJavaScript(
          "return globalThis.cobunAnnotate(true)", arguments: [:], in: nil, in: world
        ) { [weak self] result in
          let annotations: [[String: Any]]?
          if case .success(let output) = result,
            let dict = output as? [String: Any],
            let list = dict["annotations"] as? [[String: Any]]
          {
            annotations = list
            if let self, current == self.revision {
              self.observedRevision = current
              self.observedCount = list.count
            }
          } else {
            annotations = nil
          }
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
            takeActual(annotations)
          }
        }
        return
      }
      takeActual(nil)
      return
    }
    if action == "navigate" {
      let op = (message["operation"] as? String) ?? "goto"
      func navReply(sameOrigin: Bool? = nil) {
        var payload: [String: Any] = [
          "ok": true,
          "operation": op,
          "activeTabId": "main",
          "url": guest.url?.absoluteString ?? "",
          "title": String((guest.title ?? "").prefix(160)),
          "agentGranted": grantedSite != nil && grantedSite == site(guest.url),
          "loading": guest.isLoading,
          "tabs": [[
            "id": "main",
            "active": true,
            "url": guest.url?.absoluteString ?? "",
            "title": String((guest.title ?? "").prefix(160)),
            "agentGranted": grantedSite != nil && grantedSite == site(guest.url),
          ]],
        ]
        if let sameOrigin { payload["sameOrigin"] = sameOrigin }
        reply(id, payload)
      }
      func awaitGuestNav(sameOrigin: Bool? = nil) {
        var settled = false
        let fire: () -> Void = {
          guard !settled else { return }
          settled = true
          navReply(sameOrigin: sameOrigin)
        }
        pendingNavWaiters.append(fire)
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.5, execute: fire)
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
        openPage(url)
        if sameOrigin { grantedSite = grant }
        sync()
        awaitGuestNav(sameOrigin: sameOrigin)
      case "reload":
        guest.reload()
        awaitGuestNav()
      case "back":
        guard guest.canGoBack else {
          reply(id, error: "Cannot go back further in browser history.")
          return
        }
        guest.goBack()
        awaitGuestNav()
      case "forward":
        guard guest.canGoForward else {
          reply(id, error: "Cannot go forward further in browser history.")
          return
        }
        guest.goForward()
        awaitGuestNav()
      default:
        reply(id, error: "Multi-tab navigation is available in the embedded desktop Browser panel.")
      }
      return
    }
    if action != "wait", guest.isLoading {
      reply(id, error: "Page is still loading; wait briefly and observe again.")
      return
    }
    let current = revision
    let complete: (Result<Any, Error>) -> Void = { [weak self] result in
      guard let self else { return }
      let samePage = current == self.revision && self.grantedSite == grant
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
      if action == "wait", case .success(let output) = result {
        self.reply(id, output)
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
        "return globalThis.cobunObserve()", arguments: [:], in: nil, in: world,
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
        "return globalThis.cobunType(target, text, { clear, submit })",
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
      let maxChars = message["maxChars"] as? Int ?? 4000
      guest.callAsyncJavaScript(
        "return globalThis.cobunRead(offset, maxChars)",
        arguments: ["offset": offset, "maxChars": maxChars],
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

  private static func encodeGuestJPEG(
    _ image: NSImage, maxWidth: CGFloat
  ) -> (data: Data, width: Int, height: Int)? {
    let size = image.size
    guard size.width > 1, size.height > 1 else { return nil }
    let scale = min(1.0, maxWidth / size.width)
    let targetW = max(1, Int(round(size.width * scale)))
    let targetH = max(1, Int(round(size.height * scale)))
    guard let rep = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: targetW, pixelsHigh: targetH,
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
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
      let smaller = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.55])
    {
      jpeg = smaller
    }
    return (jpeg, targetW, targetH)
  }
}
