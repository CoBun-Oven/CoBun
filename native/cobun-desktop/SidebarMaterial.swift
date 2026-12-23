import AppKit
import WebKit

/// Gives the workspace sidebar a system backdrop. The document owns the tint and
/// the exact edge, so dragging or collapsing the sidebar never waits on IPC.
@MainActor
final class SidebarMaterial: NSObject {
    private let backdrop = NSVisualEffectView()
    private weak var workspace: WKWebView?

    func install(behind web: WKWebView) {
        guard workspace == nil, let host = web.superview else { return }
        // underPageBackgroundColor alone only changes overscroll on macOS. WebKit's
        // drawsBackground key is not public API. Fail closed on unsupported builds.
        guard web.responds(to: NSSelectorFromString("_setDrawsBackground:")) else { return }
        web.setValue(false, forKey: "drawsBackground")
        guard !web.isOpaque else { return }
        web.underPageBackgroundColor = .clear
        workspace = web

        backdrop.material = .sidebar
        backdrop.blendingMode = .behindWindow
        backdrop.state = .followsWindowActiveState
        // CoBun can use a light theme even when the surrounding desktop is dark.
        backdrop.appearance = NSAppearance(named: .aqua)
        backdrop.autoresizingMask = [.height]
        backdrop.isHidden = true
        host.addSubview(backdrop, positioned: .below, relativeTo: web)
        zoomChanged()
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(displayOptionsChanged(_:)),
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil
        )
    }

    func zoomChanged() {
        guard let web = workspace else { return }
        // Match sidebarResizer's maximum width without blurring the entire window.
        backdrop.frame = NSRect(x: 0, y: 0, width: ceil(320 * web.pageZoom), height: web.bounds.height)
    }

    /// Reapply the capability to each new workspace document, including mode switches.
    func refresh() {
        let system = NSWorkspace.shared
        update(reduceTransparency: system.accessibilityDisplayShouldReduceTransparency,
               increaseContrast: system.accessibilityDisplayShouldIncreaseContrast)
    }

    @objc private func displayOptionsChanged(_ notification: Notification) {
        refresh()
    }

    func update(reduceTransparency: Bool, increaseContrast: Bool) {
        guard let web = workspace else { return }
        let enabled = !reduceTransparency && !increaseContrast
        backdrop.isHidden = !enabled
        web.callAsyncJavaScript(
            "document.documentElement.toggleAttribute('data-sidebar-material', enabled)",
            arguments: ["enabled": enabled], in: nil, in: .defaultClient, completionHandler: nil
        )
    }

    func stop() {
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        backdrop.removeFromSuperview()
        workspace = nil
    }
}
