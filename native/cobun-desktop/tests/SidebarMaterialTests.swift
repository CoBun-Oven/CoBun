import AppKit
import WebKit

@main
struct SidebarMaterialTests {
    @MainActor static func main() async throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let host = NSView(frame: NSRect(x: 0, y: 0, width: 1040, height: 480))
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: host.bounds, configuration: config)
        web.autoresizingMask = [.width, .height]
        host.addSubview(web)
        let material = SidebarMaterial()
        material.install(behind: web)
        material.install(behind: web)
        guard web.responds(to: NSSelectorFromString("_setDrawsBackground:")) else {
            precondition(host.subviews == [web])
            return
        }
        guard let effect = host.subviews.first as? NSVisualEffectView else {
            fatalError("Sidebar material missing")
        }
        precondition(host.subviews == [effect, web] && !web.isOpaque && effect.isHidden)
        precondition(effect.material == .sidebar && effect.blendingMode == .behindWindow)
        precondition(effect.state == .followsWindowActiveState)
        host.setFrameSize(NSSize(width: 1120, height: 620))
        precondition(effect.frame == NSRect(x: 0, y: 0, width: 320, height: 620))
        web.pageZoom = 1.5
        material.zoomChanged()
        precondition(effect.frame.width == 480)
        web.pageZoom = 1
        material.zoomChanged()

        // Exercise the shipped stylesheet and WebKit's actual alpha channel, without
        // showing a window or using any content from the user's desktop.
        let css = try String(contentsOfFile: "packages/cli/src/workspace-ui/layout/desktop.css", encoding: .utf8)
        web.loadHTMLString("""
          <!doctype html><html data-theme="light"><style>
          :root {color-scheme:light;--canvas-deep:#eeeae3;--sidebar:#f2efe9}
          body{margin:0;background:white}
          .app-shell{display:grid;grid-template-columns:var(--sidebar-width) 1fr;height:100vh}
          main{background:#fffefb}
          \(css)
          </style><body data-desktop="true"><div class="app-shell">
          <aside class="sidebar"></aside><main></main></div></body></html>
          """, baseURL: nil)
        for _ in 0..<200 where web.isLoading { try await Task.sleep(for: .milliseconds(20)) }
        precondition(!web.isLoading)
        for (reduce, contrast) in [(true, false), (false, false), (false, true), (false, false)] {
            let enabled = !reduce && !contrast
            material.update(reduceTransparency: reduce, increaseContrast: contrast)
            let flag = try await web.evaluateJavaScript("document.documentElement.hasAttribute('data-sidebar-material')")
            precondition((flag as? Bool) == enabled && effect.isHidden != enabled)
            let snapshot = WKSnapshotConfiguration()
            snapshot.afterScreenUpdates = false
            let image = try await web.takeSnapshot(configuration: snapshot)
            let pixels = NSBitmapImageRep(data: image.tiffRepresentation!)!
            let left = pixels.colorAt(x: pixels.pixelsWide / 10, y: pixels.pixelsHigh / 2)!
            let right = pixels.colorAt(x: pixels.pixelsWide / 2, y: pixels.pixelsHigh / 2)!
            precondition(right.alphaComponent == 1)
            if enabled && !NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast {
                precondition((0.1...0.95).contains(left.alphaComponent))
                let tint = left.usingColorSpace(.sRGB)!
                precondition(tint.redComponent > tint.greenComponent && tint.greenComponent > tint.blueComponent)
            } else {
                precondition(left.alphaComponent == 1)
            }
        }
        material.stop()
        precondition(host.subviews == [web])
    }
}
