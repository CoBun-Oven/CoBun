import AppKit
import WebKit

@main
struct BrowserHostTests {
    @MainActor static func checkSnapshotBudget() {
        // Fine detail forces the encoder beyond its first quality and size choices.
        let width = 1280, height = 1800
        let pixels = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
                                     bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false,
                                     isPlanar: false, colorSpaceName: .deviceRGB,
                                     bytesPerRow: 0, bitsPerPixel: 0)!
        var random: UInt32 = 7
        let bytes = pixels.bitmapData!
        for i in 0..<(pixels.bytesPerRow * height) {
            random = 1664525 &* random &+ 1013904223
            bytes[i] = UInt8(random >> 24)
        }
        let image = NSImage(size: NSSize(width: width, height: height))
        image.addRepresentation(pixels)
        let result = BrowserSnapshot.jpeg(image, maxWidth: 1280)!
        precondition(result.width < width && result.data.count <= BrowserSnapshot.byteLimit)
        let decoded = NSBitmapImageRep(data: result.data)!
        precondition(decoded.pixelsWide == result.width && decoded.pixelsHigh == result.height)
        let tall = NSImage(size: NSSize(width: 40, height: 6000), flipped: false) { rect in
            NSColor.white.setFill()
            rect.fill()
            return true
        }
        precondition(BrowserSnapshot.jpeg(tall, maxWidth: 1280)?.height == 4096)
    }

    @MainActor static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        precondition(Bundle.main.bundleIdentifier == "com.cobun.tests.browserhost")
        let url = URL(string: "https://example.org/article?q=private#fragment")!
        let privatePage = BrowserPageMetadata(url: url, title: "Private", shared: false)
        precondition(privatePage.url == "https://example.org" && privatePage.title.isEmpty)
        let shared = BrowserPageMetadata(url: url, title: String(repeating: "🍞", count: 160), shared: true)
        precondition(shared.url == "https://example.org/article" && shared.title.utf16.count == 160)
        checkSnapshotBudget()
        let view = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
        let host = DesktopBrowserHost(container: view, allowedWorkspacePorts: { [] },
                                      sessionPersistenceEnabled: false, onStateChange: { _ in })
        func until(_ condition: () -> Bool) {
            let end = Date(timeIntervalSinceNow: 12)
            while !condition() && Date() < end { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01)) }
            precondition(condition(), "Timed out waiting for WebKit")
        }
        @discardableResult
        func command(_ action: String, _ fields: [String: Any] = [:]) -> [String: Any] {
            var reply: [String: Any]?
            host.handle(fields.merging(["action": action]) { _, new in new }) { data, error in
                precondition(error == nil, "\(action) failed: \(error ?? "")")
                reply = data as? [String: Any]
            }
            until { reply != nil }
            return reply!
        }
        command("navigate", ["url": CommandLine.arguments[1], "visible": true,
                             "x": 0, "y": 0, "width": 800, "height": 600])
        until { !host.browserWebView.isLoading && host.browserWebView.title == "Browser fixture" }
        command("toggleAgent")
        let read = command("agentRead")
        precondition((read["text"] as? String)?.contains("Visible article") == true)
        func evaluate(_ source: String) -> Any? {
            var finished = false
            var value: Any?
            host.browserWebView.evaluateJavaScript(source) { result, error in
                precondition(error == nil)
                value = result
                finished = true
            }
            until { finished }
            return value
        }
        _ = evaluate("""
            const catalog = document.createElement('section');
            catalog.id = 'catalog';
            catalog.innerHTML = '<button>Catalog choice A</button><button>Catalog choice B</button><p>Price £<b>24</b>.90</p>';
            document.querySelector('main').append(catalog);
            """)
        let choices = command("agentObserve", ["query": "Catalog choice", "limit": 1])
        precondition(choices["nextOffset"] as? Int == 1)
        let next = command("agentObserve", ["query": "Catalog choice", "limit": 1, "offset": 1])
        precondition((next["controls"] as? [[String: Any]])?.first?["label"] as? String == "Catalog choice B")
        let price = command("agentRead", ["query": "£24.90", "maxChars": 200])
        precondition(price["matchOffset"] as? Int != nil && (price["text"] as? String)?.contains("Price £24.90") == true)
        _ = evaluate("document.querySelector('#catalog').remove()")
        _ = evaluate("""
            const sample = document.createElement('form');
            sample.innerHTML = '<label>Sample <input></label><button>Register</button>';
            sample.onsubmit = event => { event.preventDefault(); window.registrations++; };
            window.registrations = 0;
            document.body.append(sample);
            """)
        let fields = command("agentObserve")["controls"] as! [[String: Any]]
        let field = fields.first { $0["label"] as? String == "Sample" }!
        let edit = command("agentType", ["target": field["id"]!, "text": "CB-1"])
        let buttons = edit["submitControls"] as! [[String: Any]]
        precondition(buttons.count == 1 && buttons[0]["label"] as? String == "Register")
        command("agentClick", ["target": buttons[0]["id"]!])
        precondition(evaluate("window.registrations") as? Int == 1)
        let observed = command("agentObserve")["controls"] as! [[String: Any]]
        let pendingField = observed.first { $0["label"] as? String == "Sample" }!
        var acknowledged = false
        host.handle(["action": "agentType", "target": pendingField["id"]!, "text": "CB-2"]) { data, error in
            let ack = data as? [String: Any]
            precondition(error == nil && ack?.count == 1 && ack?["ok"] as? Bool == true,
                         "Revocation must withhold fresh control handles, labels and site")
            acknowledged = true
        }
        command("revokeAgent")
        until { acknowledged }
        command("toggleAgent")
        _ = evaluate("document.querySelector('form').remove()")
        until { evaluate("!document.getElementById('__cobun_browser_overlay__')") as? Bool == true }
        // Move the control on the first annotation pass. The host must discard it and recapture.
        _ = evaluate("""
            window.passes = 0;
            const observer = new MutationObserver(records => {
                if (records.some(r => Array.from(r.addedNodes).some(n => n.id === '__cobun_browser_overlay__'))) {
                    if (++window.passes === 1 || window.keepMoving) {
                        document.querySelector('button').style.marginLeft = (20 * window.passes) + 'px';
                    }
                }
            });
            observer.observe(document.documentElement, { childList: true });
            """)
        let screenshot = command("agentScreenshot", ["annotate": true])
        let jpeg = Data(base64Encoded: screenshot["data"] as! String)!
        let bitmap = NSBitmapImageRep(data: jpeg)!
        precondition(jpeg.count == screenshot["size"] as? Int && jpeg.count <= BrowserSnapshot.byteLimit)
        precondition(bitmap.pixelsWide == screenshot["width"] as? Int && bitmap.pixelsHigh == screenshot["height"] as? Int)
        precondition(evaluate("window.passes") as? Int == 2, "Expected one fresh capture after reflow")
        let plain = command("agentScreenshot")
        let plainBitmap = NSBitmapImageRep(data: Data(base64Encoded: plain["data"] as! String)!)!
        var bluePixels = 0, changedPixels = 0
        for x in stride(from: 0, to: bitmap.pixelsWide, by: 2) {
            for y in stride(from: 0, to: bitmap.pixelsHigh, by: 2) {
                let base = plainBitmap.colorAt(x: x, y: y)!.usingColorSpace(.deviceRGB)!
                let marked = bitmap.colorAt(x: x, y: y)!.usingColorSpace(.deviceRGB)!
                if base.blueComponent > 0.7 && base.redComponent < 0.2 {
                    bluePixels += 1
                    if abs(base.blueComponent - marked.blueComponent) > 0.15 { changedPixels += 1 }
                }
            }
        }
        precondition(bluePixels > 400 && changedPixels > 10,
                     "Expected a rendered button and visible annotation in the captured JPEG")
        let control = (screenshot["annotations"] as! [[String: Any]]).first!
        precondition(control["label"] as? String == "Continue")
        command("agentClick", ["target": control["id"]!])
        precondition(command("agentWait", ["text": "Completed"])["matched"] as? Bool == true)

        let currentPage: [String: Any] = ["tabId": host.state["activeTabId"]!, "revision": host.state["documentRevision"]!]
        let mobile: [String: Any] = ["visible": true, "x": 0, "y": 0, "width": 390, "height": 580]
        for width in [800, 768, 390] {
            var frame = mobile
            frame["width"] = width
            let sample = command("agentObserve", ["expectedPage": currentPage, "frame": frame, "layoutOnly": true])
            precondition(sample["width"] as? Int == width && sample["sampled"] as? Int == 1)
            precondition(sample["controls"] == nil && sample["overflowX"] as? Int == 0)
        }
        let restored = command("agentObserve", ["expectedPage": currentPage, "frame": mobile, "restoreLayout": true])
        precondition((restored["controls"] as? [[String: Any]])?.first?["label"] as? String == "Completed")
        let resized = command("agentScreenshot", ["expectedPage": currentPage, "frame": mobile])
        precondition(resized["width"] as? Int == 390 && resized["height"] as? Int == 580)
        host.handle(["action": "agentScreenshot", "expectedPage": ["tabId": "retired", "revision": 0]]) { data, error in
            precondition(data == nil && error?.contains("permission changed") == true)
        }
        var denied = false
        host.handle(["action": "agentScreenshot", "annotate": true]) { data, error in
            precondition(data == nil && error?.contains("permission changed") == true)
            denied = true
        }
        host.handle(["action": "agentScreenshot"]) { data, error in
            precondition(data == nil && error?.contains("in progress") == true)
        }
        command("revokeAgent")
        until { denied }
        command("toggleAgent")
        let original = host.state["activeTabId"] as! String
        func invalidatedWait(_ change: () -> Void) {
            var answered = false
            host.handle(["action": "agentWait", "text": "Never appears", "timeoutMs": 500]) { data, error in
                precondition(data == nil && error?.contains("permission changed") == true,
                             "A stale wait returned data or an unexpected error: \(String(describing: error))")
                answered = true
            }
            change()
            until { answered }
        }
        invalidatedWait { command("revokeAgent") }
        command("toggleAgent")
        invalidatedWait {
            command("newTab")
            command("selectTab", ["tabId": original])
        }
        precondition(command("agentWait", ["text": "Completed"])["matched"] as? Bool == true)
        // Clear click feedback before attaching a new set of badges.
        until { evaluate("!document.getElementById('__cobun_browser_overlay__')") as? Bool == true }
        _ = evaluate("window.keepMoving = true")
        let from = evaluate("window.passes") as! Int
        var rejected = false
        host.handle(["action": "agentScreenshot", "annotate": true]) { data, error in
            precondition(data == nil && error?.contains("moved or changed") == true)
            rejected = true
        }
        until { rejected }
        precondition(evaluate("window.passes") as? Int == from + 2)
        precondition(evaluate("!document.getElementById('__cobun_browser_overlay__')") as? Bool == true)
        host.closeSession()

        // Verify persistent profile defaults to true and restores open tabs lazily without restoring agent grants.
        let suiteName = "com.cobun.tests.browserhost.\(UUID().uuidString)"
        let suite = UserDefaults(suiteName: suiteName)!
        defer { suite.removePersistentDomain(forName: suiteName) }
        func checkProfileSwitch(_ view: () -> WKWebView, toggle: () -> Void) {
            let name = UUID().uuidString
            func setLogin(_ value: String) {
                let cookie = HTTPCookie(properties: [
                    .name: name, .value: value, .domain: "profile.invalid", .path: "/",
                    .expires: Date(timeIntervalSinceNow: 300)
                ])!
                var saved = false
                view().configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { saved = true }
                until { saved }
            }
            func login() -> String? {
                var cookies: [HTTPCookie]?
                view().configuration.websiteDataStore.httpCookieStore.getAllCookies { cookies = $0 }
                until { cookies != nil }
                return cookies?.first { $0.name == name }?.value
            }
            precondition(view().configuration.websiteDataStore.isPersistent)
            setLogin("saved")
            precondition(login() == "saved")
            toggle()
            precondition(!view().configuration.websiteDataStore.isPersistent && login() == nil)
            setLogin("private")
            precondition(login() == "private")
            toggle()
            precondition(view().configuration.websiteDataStore.isPersistent && login() == "saved",
                         "Switching to private mode must preserve the saved login")
            toggle()
            precondition(login() == nil, "Each private session must start fresh")
        }
        let fixtureURL = CommandLine.arguments[1]
        let secondURL = fixtureURL + (fixtureURL.contains("?") ? "&tab=2" : "?tab=2")
        do {
            let persistentHost = DesktopBrowserHost(
                container: view,
                allowedWorkspacePorts: { [] },
                userDefaults: suite,
                sessionPersistenceEnabled: true,
                onStateChange: { _ in }
            )
            precondition(persistentHost.state["persistentProfile"] as? Bool == true,
                         "Expected persistentProfile to default to true")
            func pCommand(_ action: String, _ fields: [String: Any] = [:]) -> [String: Any] {
                var reply: [String: Any]?
                persistentHost.handle(fields.merging(["action": action]) { _, new in new }) { data, error in
                    precondition(error == nil, "\(action) failed: \(error ?? "")")
                    reply = data as? [String: Any]
                }
                until { reply != nil }
                return reply!
            }
            _ = pCommand("navigate", ["url": fixtureURL])
            until { !persistentHost.browserWebView.isLoading && persistentHost.browserWebView.title == "Browser fixture" }
            _ = pCommand("toggleAgent")
            precondition(persistentHost.state["agentGranted"] as? Bool == true)
            _ = pCommand("newTab", ["url": secondURL])
            until { !persistentHost.browserWebView.isLoading && persistentHost.browserWebView.title == "Browser fixture" }
            persistentHost.stop()
        }
        do {
            let restoredHost = DesktopBrowserHost(
                container: view,
                allowedWorkspacePorts: { [] },
                userDefaults: suite,
                sessionPersistenceEnabled: true,
                onStateChange: { _ in }
            )
            let restoredTabs = restoredHost.state["tabs"] as? [[String: Any]] ?? []
            precondition(restoredTabs.count == 2, "Expected 2 saved tabs to restore, got \(restoredTabs.count)")
            precondition(restoredTabs[0]["url"] as? String == fixtureURL)
            precondition(restoredTabs[0]["title"] as? String == "Browser fixture")
            precondition(restoredTabs[1]["url"] as? String == secondURL)
            precondition(restoredHost.state["url"] as? String == secondURL, "Expected selected tab index to restore")
            precondition(restoredHost.state["agentGranted"] as? Bool == false, "Agent grant must never persist across restarts")
            until { !restoredHost.browserWebView.isLoading }
            checkProfileSwitch({ restoredHost.browserWebView }) {
                let persistent = restoredHost.state["persistentProfile"] as! Bool
                var switched = false
                restoredHost.handle(["action": "setProfile", "persistent": !persistent]) { _, error in
                    precondition(error == nil)
                    switched = true
                }
                until { switched }
                precondition(restoredHost.state["persistentProfile"] as? Bool == !persistent)
            }
            precondition(suite.array(forKey: "CoBunDesktopBrowserSavedTabs") == nil,
                         "Private mode must clear saved tabs")
            restoredHost.stop()
        }

        let standalone = Browser(script: "", userDefaults: suite, sessionPersistenceEnabled: true)
        standalone.buildChrome()
        checkProfileSwitch({ standalone.guest }) { standalone.toggleProfile() }
        print("Both browser hosts preserved login data and isolated private sessions.")
        print("Windowless desktop host passed read, annotated screenshot, click, wait, revocation, tab switching and session restoration.")
    }
}
