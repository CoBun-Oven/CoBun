import AppKit
import WebKit

@MainActor
private final class Delegate: NSObject, WKNavigationDelegate {
    let tracker = BrowserNavigationTracker()

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        tracker.finish(navigation)
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        tracker.finish(navigation, error: "Load failed")
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        tracker.finish(navigation, error: "Load failed")
    }
}

@main
struct BrowserNavigationTests {
    @MainActor static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: config)
        let delegate = Delegate()
        web.navigationDelegate = delegate
        let tracker = delegate.tracker
        var replies: [String] = []
        func record(_ error: String?) { replies.append(error ?? "Finished") }
        func waitForReply(_ count: Int) {
            let deadline = Date(timeIntervalSinceNow: 10)
            while replies.count < count && Date() < deadline {
                RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01))
            }
            precondition(replies.count == count, "Missing or duplicate navigation reply")
        }

        let first = web.loadHTMLString("<title>First</title>", baseURL: nil)
        tracker.wait(for: first, reply: record)
        waitForReply(1)
        precondition(replies.last == "Finished")

        let missing = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let failed = web.loadFileURL(missing, allowingReadAccessTo: missing.deletingLastPathComponent())
        tracker.wait(for: failed, reply: record)
        tracker.finish(first)
        waitForReply(2)
        precondition(replies.last == "Load failed")

        web.navigationDelegate = nil
        let delayed = web.loadHTMLString("<title>Delayed</title>", baseURL: nil)
        tracker.wait(for: delayed, timeout: 0.02, reply: record)
        waitForReply(3)
        precondition(replies.last?.contains("timeout") == true)
        tracker.finish(delayed)

        let replaced = web.loadHTMLString("A", baseURL: nil)
        tracker.wait(for: replaced, reply: record)
        let latest = web.loadHTMLString("B", baseURL: nil)
        tracker.wait(for: latest, reply: record)
        precondition(replies.last?.contains("replaced") == true)
        tracker.finish(replaced)
        tracker.cancel("Tab closed")
        tracker.finish(latest)
        precondition(replies.count == 5 && replies.last == "Tab closed")
        print("Windowless WKWebView navigation lifecycle passed.")
    }
}
