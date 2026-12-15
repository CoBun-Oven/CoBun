import Foundation

@main
struct WorkspaceRecoveryTests {
    static func main() {
        var policy = WorkspaceRecovery()
        precondition(policy.failed(at: 0) == .retry(milliseconds: 150))
        precondition(policy.failed(at: 0.1) == .ignore)
        policy.dispatched()
        precondition(policy.failed(at: 1) == .retry(milliseconds: 900))
        policy.dispatched()
        precondition(policy.failed(at: 3) == .ask)
        precondition(policy.failed(at: 5) == .ignore)
        policy.dispatched()
        precondition(policy.failed(at: 62) == .retry(milliseconds: 150))
        precondition(WorkspaceRecovery.shutdownGrace > 3)
        print("Workspace recovery passed")
    }
}
