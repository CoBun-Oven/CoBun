import WebKit

/// Tracks the specific WebKit navigation requested by an agent in one tab.
@MainActor
final class BrowserNavigationTracker {
    private var pending: (navigation: WKNavigation, reply: (String?) -> Void)?
    private var timeoutWork: DispatchWorkItem?

    func wait(for navigation: WKNavigation?, timeout: TimeInterval = 4.5,
              reply: @escaping (String?) -> Void) {
        cancel("Navigation was replaced by another request.")
        guard let navigation else {
            reply("WebKit did not start the navigation.")
            return
        }
        pending = (navigation, reply)
        let work = DispatchWorkItem { [weak self, weak navigation] in
            self?.finish(navigation, error: "Navigation did not finish before the timeout.")
        }
        timeoutWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: work)
    }

    func finish(_ navigation: WKNavigation?, error: String? = nil) {
        guard let navigation, pending?.navigation === navigation else { return }
        settle(error)
    }

    func cancel(_ reason: String) {
        settle(reason)
    }

    private func settle(_ error: String?) {
        timeoutWork?.cancel()
        timeoutWork = nil
        let reply = pending?.reply
        pending = nil
        reply?(error)
    }
}
