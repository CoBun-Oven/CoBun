// Runs only on an ephemeral macOS Actions runner. Never captures the display.
import AppKit
import WebKit

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else { exit(1) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let rect = NSRect(x: 0, y: 0, width: 1200, height: 780)
let window = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let view = WKWebView(frame: rect, configuration: config)
view.customUserAgent = "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1"
window.contentView = view
window.orderFrontRegardless()

func respond(_ value: Bool) {
    print(value ? "review:1" : "review:0")
    fflush(stdout)
}

DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async {
            let parts = line.split(separator: " ", maxSplits: 1)
            let value = String(parts[1])
            switch parts[0] {
            case "open":
                view.load(URLRequest(url: URL(string: value)!))
                respond(true)
            case "js":
                view.evaluateJavaScript(value) { result, _ in respond(result as? Bool == true) }
            case "shot":
                view.takeSnapshot(with: nil) { image, _ in
                    guard let data = image?.tiffRepresentation,
                          let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:])
                    else { respond(false); return }
                    do {
                        try png.write(to: URL(fileURLWithPath: value))
                        respond(true)
                    } catch { respond(false) }
                }
            default: exit(2)
            }
        }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
app.run()
