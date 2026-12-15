import AppKit
import WebKit

/// Exercise xterm, the reply bridge and the PTY together in an offscreen view.
@main @MainActor final class TerminalWebView: NSObject, WKScriptMessageHandlerWithReply {
    var wrote = 0, received = 0, outputVerified = false
    let terminal = DesktopTerminal()
    let workspace = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath().path
    let address = URL(string: readLine()!)!

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.host == "127.0.0.1",
              message.frameInfo.request.url?.port == address.port, let body = message.body as? [String: Any]
        else { replyHandler(nil, "Unexpected sender"); return }
        let result = terminal.handle(body) { $0 == workspace }
        if body["action"] as? String == "write" {wrote += (body["text"] as? String)?.utf8.count ?? 0}
        if let bytes = result?["bytes"] as? String, let data = Data(base64Encoded: bytes),
           String(decoding: data, as: UTF8.self).contains("8426") { outputVerified = true }
        received += (result?["bytes"] as? String)?.utf8.count ?? 0
        replyHandler(result, result == nil ? "Unexpected request" : nil)
    }

    static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let bridge = TerminalWebView()
        defer { bridge.terminal.stop() }
        let config = WKWebViewConfiguration()
        config.preferences.inactiveSchedulingPolicy = .none
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "cobunDesktopTerminal")
        let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 820), configuration: config)
        view.customUserAgent = "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1"
        view.load(URLRequest(url: bridge.address))
        func wait(_ phase: String, _ condition: () -> Bool) {
            let limit = Date(timeIntervalSinceNow: 10)
            while Date() < limit {
                RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.03))
                if condition() { return }
            }
            fatalError("Timeout during \(phase), wrote \(bridge.wrote), received \(bridge.received)")
        }
        @discardableResult func eval(_ source: String) -> Bool {
            var result: Bool?
            view.evaluateJavaScript(source) { value, error in
                precondition(error == nil, "JS failed \(String(describing: error))")
                result = (value as? Bool) ?? false
            }
            wait("JavaScript") { result != nil }
            return result!
        }
        // Wait for the initial desk restoration before choosing a different tab.
        wait("workspace connection") {
            !view.isLoading && eval("document.body?.dataset.mode === 'task' && !!document.querySelector('#connectionState.is-connected')")
        }
        eval("if (document.querySelector('#workbench').hidden) document.querySelector('#tasksButton').click()")
        wait("terminal tab") { eval("!!document.querySelector('#terminalTab')?.getClientRects().length") }
        eval("document.querySelector('#terminalTab').click()")
        wait("actions") { eval("!!document.querySelector('#shellActions button')") }
        // An unattached WKWebView has no display link. Drive animation frames with its timer.
        eval("window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16); window.cancelAnimationFrame = clearTimeout; true")
        eval("document.querySelector('#shellActions button').click()")
        wait("shell") { eval("!!document.querySelector('.xterm-rows')") }
        wait("prompt") { bridge.received > 0 }
        eval(#"""
          const area = document.querySelector('.xterm-helper-textarea');
          const transfer = new DataTransfer();
          transfer.setData('text/plain','echo $((7741+685))');
          area.dispatchEvent(new ClipboardEvent('paste', {clipboardData:transfer, bubbles:true}));
          area.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter',keyCode:13,which:13,bubbles:true}));
        """#)
        wait("PTY output") { bridge.outputVerified }
        wait("shell command output") { eval("document.querySelector('.xterm-rows').textContent.includes('8426')") }
        print("Offscreen WKWebView → xterm → native zsh → rendered output passed")
    }
}
