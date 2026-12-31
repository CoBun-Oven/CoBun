import AppKit
import UserNotifications

struct DesktopBackgroundSnapshot: Equatable {
    struct Target: Equatable {
        let sessionId: String
        let projectPath: String
        let label: String
        var approval: Bool = false
    }

    var runningCount: Int = 0
    var approvalCount: Int = 0
    var targets: [Target] = []

    var isActive: Bool {
        runningCount > 0 || approvalCount > 0
    }

    func menuBarTitle(chinese: Bool) -> String {
        if approvalCount > 0 {
            return runningCount > 0 ? "!\(runningCount)" : "!"
        }
        return runningCount > 0 ? "\(runningCount)" : ""
    }

    func summaryText(chinese: Bool) -> String {
        if approvalCount > 0 && runningCount > 0 {
            return chinese
                ? "\(runningCount) 个后台任务运行中 · \(approvalCount) 项待审批"
                : "\(runningCount) running · \(approvalCount) awaiting approval"
        }
        if approvalCount > 0 {
            return chinese
                ? "\(approvalCount) 项操作等待你的审批"
                : "\(approvalCount) action(s) awaiting approval"
        }
        if runningCount > 0 {
            return chinese
                ? "\(runningCount) 个任务正在运行"
                : "\(runningCount) task(s) running"
        }
        return chinese ? "当前无后台任务" : "No active background tasks"
    }

    static func parse(_ body: [String: Any]) -> DesktopBackgroundSnapshot? {
        let rawRunning = (body["runningCount"] as? Int) ?? (body["runningCount"] as? NSNumber)?.intValue
        let rawApproval = (body["approvalCount"] as? Int) ?? (body["approvalCount"] as? NSNumber)?.intValue
        guard rawRunning != nil || rawApproval != nil else { return nil }
        let running = max(0, min(99, rawRunning ?? 0))
        let approval = max(0, min(99, rawApproval ?? 0))
        var parsedTargets: [Target] = []
        if let rawList = body["targets"] as? [[String: Any]] {
            for item in rawList.prefix(8) {
                let sid = ((item["sessionId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let path = ((item["projectPath"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let label = ((item["label"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let itemApproval = (item["approval"] as? Bool) ?? false
                guard !sid.isEmpty || !path.isEmpty else { continue }
                parsedTargets.append(
                    Target(
                        sessionId: String(sid.prefix(200)),
                        projectPath: String(path.prefix(4096)),
                        label: String((label.isEmpty ? "CoBun" : label).prefix(120)),
                        approval: itemApproval
                    )
                )
            }
        }
        return DesktopBackgroundSnapshot(
            runningCount: running,
            approvalCount: approval,
            targets: parsedTargets
        )
    }
}

@MainActor
final class DesktopBackgroundStatus: NSObject, UNUserNotificationCenterDelegate {
    private let chinese: Bool
    private let hasBundleIdentifier: Bool
    private let createStatusItems: Bool
    private let onActivateWorkspace: () -> Void
    private let onSelectTarget: (_ sessionId: String, _ projectPath: String) -> Void

    private(set) var snapshot = DesktopBackgroundSnapshot()
    private var statusItem: NSStatusItem?
    private var authorizationRequested = false
    private var latestNotificationTarget: (sessionId: String, projectPath: String)?

    var hasVisibleStatusItem: Bool {
        statusItem != nil
    }

    init(
        chinese: Bool,
        createStatusItems: Bool = true,
        hasBundleIdentifier: Bool? = nil,
        onActivateWorkspace: @escaping () -> Void,
        onSelectTarget: @escaping (_ sessionId: String, _ projectPath: String) -> Void
    ) {
        self.chinese = chinese
        self.createStatusItems = createStatusItems
        self.hasBundleIdentifier = hasBundleIdentifier ?? !(Bundle.main.bundleIdentifier ?? "").isEmpty
        self.onActivateWorkspace = onActivateWorkspace
        self.onSelectTarget = onSelectTarget
        super.init()
    }

    func installNotificationDelegateIfAvailable() {
        guard hasBundleIdentifier else { return }
        UNUserNotificationCenter.current().delegate = self
    }

    func updateStatus(_ next: DesktopBackgroundSnapshot) {
        snapshot = next
        syncStatusItem()
    }

    func stop() {
        if let item = statusItem {
            NSStatusBar.system.removeStatusItem(item)
            statusItem = nil
        }
        snapshot = DesktopBackgroundSnapshot()
    }

    func postBannerIfPossible(
        kind: String,
        title: String?,
        body: String?,
        sessionId: String?,
        projectPath: String?
    ) {
        let sid = (sessionId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let path = (projectPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !sid.isEmpty || !path.isEmpty {
            latestNotificationTarget = (sid, path)
        }
        guard hasBundleIdentifier else { return }
        let center = UNUserNotificationCenter.current()
        if !authorizationRequested {
            authorizationRequested = true
            center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        }
        let defaultTitle: String
        let defaultBody: String
        switch kind {
        case "approval":
            defaultTitle = chinese ? "CoBun 等待审批" : "CoBun Needs Approval"
            defaultBody = chinese ? "点击返回会话确认待审批操作" : "Click to review the pending action."
        case "error":
            defaultTitle = chinese ? "CoBun 任务异常停止" : "CoBun Task Stopped"
            defaultBody = chinese ? "点击查看错误详情" : "Click to inspect the failure details."
        default:
            defaultTitle = chinese ? "CoBun 任务已完成" : "CoBun Task Completed"
            defaultBody = chinese ? "点击直达对应会话查看结果" : "Click to open the completed conversation."
        }
        let cleanTitle = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanBody = (body ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let content = UNMutableNotificationContent()
        content.title = String((cleanTitle.isEmpty ? defaultTitle : cleanTitle).prefix(120))
        content.body = String((cleanBody.isEmpty ? defaultBody : cleanBody).prefix(260))
        content.sound = .default
        content.userInfo = [
            "kind": kind,
            "sessionId": sid,
            "projectPath": path,
        ]
        let identifier = sid.isEmpty ? "cobun.\(kind)" : "cobun.\(kind).\(sid.prefix(64))"
        let request = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
        center.add(request, withCompletionHandler: nil)
    }

    private func syncStatusItem() {
        guard snapshot.isActive else {
            if let item = statusItem {
                NSStatusBar.system.removeStatusItem(item)
                statusItem = nil
            }
            return
        }
        guard createStatusItems else { return }
        let item: NSStatusItem
        if let existing = statusItem {
            item = existing
        } else {
            let created = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            statusItem = created
            item = created
        }
        if let button = item.button {
            let symbolName = snapshot.approvalCount > 0
                ? "exclamationmark.bubble.fill"
                : "sparkles"
            let config = NSImage.SymbolConfiguration(pointSize: 13, weight: .medium)
            let image = NSImage(
                systemSymbolName: symbolName,
                accessibilityDescription: "CoBun"
            )?.withSymbolConfiguration(config)
            image?.isTemplate = true
            button.image = image
            button.imagePosition = .imageLeading
            let badge = snapshot.menuBarTitle(chinese: chinese)
            button.title = badge.isEmpty ? "" : " \(badge)"
            button.toolTip = snapshot.summaryText(chinese: chinese)
        }
        item.menu = buildMenu()
    }

    private func buildMenu() -> NSMenu {
        let menu = NSMenu(title: "CoBun")
        let summaryItem = NSMenuItem(title: snapshot.summaryText(chinese: chinese), action: nil, keyEquivalent: "")
        summaryItem.isEnabled = false
        menu.addItem(summaryItem)
        menu.addItem(.separator())

        if !snapshot.targets.isEmpty {
            for (idx, target) in snapshot.targets.enumerated() {
                let item = NSMenuItem(
                    title: target.label,
                    action: #selector(openMenuTarget(_:)),
                    keyEquivalent: ""
                )
                item.target = self
                item.tag = idx
                item.image = NSImage(
                    systemSymbolName: target.approval ? "exclamationmark.bubble.fill" : "arrow.up.forward.app",
                    accessibilityDescription: nil
                )
                menu.addItem(item)
            }
            menu.addItem(.separator())
        } else if latestNotificationTarget != nil {
            let item = NSMenuItem(
                title: chinese ? "直达最近活跃会话" : "Jump to Active Session",
                action: #selector(openLatestTarget),
                keyEquivalent: ""
            )
            item.target = self
            menu.addItem(item)
            menu.addItem(.separator())
        }

        let openMain = NSMenuItem(
            title: chinese ? "打开 CoBun 主窗口" : "Open CoBun Window",
            action: #selector(openMainWindow),
            keyEquivalent: ""
        )
        openMain.target = self
        menu.addItem(openMain)
        return menu
    }

    @objc private func openMainWindow() {
        onActivateWorkspace()
    }

    @objc private func openLatestTarget() {
        onActivateWorkspace()
        if let target = latestNotificationTarget {
            onSelectTarget(target.sessionId, target.projectPath)
        }
    }

    @objc private func openMenuTarget(_ sender: NSMenuItem) {
        onActivateWorkspace()
        guard snapshot.targets.indices.contains(sender.tag) else { return }
        let target = snapshot.targets[sender.tag]
        onSelectTarget(target.sessionId, target.projectPath)
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        Task { @MainActor in
            if NSApp.isActive {
                completionHandler([])
            } else {
                completionHandler([.banner, .list, .sound])
            }
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        let sessionId = (info["sessionId"] as? String) ?? ""
        let projectPath = (info["projectPath"] as? String) ?? ""
        Task { @MainActor [weak self] in
            guard let self else {
                completionHandler()
                return
            }
            self.onActivateWorkspace()
            if !sessionId.isEmpty || !projectPath.isEmpty {
                self.onSelectTarget(sessionId, projectPath)
            }
            completionHandler()
        }
    }
}
