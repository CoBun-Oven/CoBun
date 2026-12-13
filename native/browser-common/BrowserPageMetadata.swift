import Foundation

/// Page identity exposed to the agent by either native host.
struct BrowserPageMetadata {
    let url: String
    let title: String

    init(url: URL?, title: String?, shared: Bool) {
        self.title = shared ? String(decoding: (title ?? "").utf16.prefix(160), as: UTF16.self) : ""
        guard let url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = parts.scheme?.lowercased(), ["http", "https"].contains(scheme),
              parts.host != nil else {
            self.url = ""
            return
        }
        parts.user = nil
        parts.password = nil
        parts.query = nil
        parts.fragment = nil
        if !shared || (parts.string?.utf16.count ?? 0) > 2048 { parts.percentEncodedPath = "" }
        self.url = parts.string ?? ""
    }
}
