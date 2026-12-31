import AppKit

@main
struct DesktopBackgroundStatusTests {
    @MainActor static func main() {
        NSApplication.shared.setActivationPolicy(.prohibited)

        precondition(DesktopBackgroundSnapshot.parse(["kind": "completed"]) == nil)

        let runningSnap = DesktopBackgroundSnapshot.parse([
            "runningCount": 2,
            "approvalCount": 0,
            "targets": [
                ["sessionId": "sess-1", "projectPath": "/tmp/projA", "label": "ProjA · 修复构建"],
                ["sessionId": "sess-2", "projectPath": "/tmp/projB", "label": "ProjB · 生成海报"],
            ],
        ])!
        precondition(runningSnap.isActive)
        precondition(runningSnap.runningCount == 2 && runningSnap.approvalCount == 0)
        precondition(runningSnap.menuBarTitle(chinese: true) == "2")
        precondition(runningSnap.summaryText(chinese: true).contains("2 个任务正在运行"))
        precondition(runningSnap.targets.count == 2)

        let approvalSnap = DesktopBackgroundSnapshot.parse([
            "runningCount": 1,
            "approvalCount": 1,
            "targets": [
                ["sessionId": "sess-9", "projectPath": "/tmp/projZ", "label": "待审批 · ProjZ", "approval": true],
            ],
        ])!
        precondition(approvalSnap.isActive)
        precondition(approvalSnap.menuBarTitle(chinese: true) == "!1")
        precondition(approvalSnap.summaryText(chinese: true).contains("待审批"))
        precondition(approvalSnap.targets.first?.approval == true)

        let idleSnap = DesktopBackgroundSnapshot.parse([
            "runningCount": 0,
            "approvalCount": 0,
        ])!
        precondition(!idleSnap.isActive)
        precondition(idleSnap.menuBarTitle(chinese: true).isEmpty)

        var activated = 0
        var routed: [(String, String)] = []
        let controller = DesktopBackgroundStatus(
            chinese: true,
            createStatusItems: false,
            hasBundleIdentifier: false,
            onActivateWorkspace: { activated += 1 },
            onSelectTarget: { sid, path in routed.append((sid, path)) }
        )
        // Must never crash when bundle identifier is absent.
        controller.installNotificationDelegateIfAvailable()
        controller.updateStatus(runningSnap)
        precondition(controller.snapshot == runningSnap)
        controller.postBannerIfPossible(
            kind: "completed",
            title: "任务完成",
            body: "已完成构建",
            sessionId: "sess-1",
            projectPath: "/tmp/projA"
        )
        controller.updateStatus(idleSnap)
        precondition(!controller.snapshot.isActive)
        controller.stop()
        precondition(activated == 0 && routed.isEmpty)
        print("Passed DesktopBackgroundStatus snapshot parsing, ephemeral lifecycle, and unbundled safety checks.")
    }
}
