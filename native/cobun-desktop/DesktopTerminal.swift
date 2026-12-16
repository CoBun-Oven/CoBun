import Foundation
import Darwin

/// An app-owned PTY. Never grants the workspace HTTP server access to a shell.
@MainActor final class DesktopTerminal {
    private final class Session {
        let fd: Int32
        let pid: pid_t
        var pending = Data()
        var output = Data()
        var closed = false
        var source: DispatchSourceRead?
        var writer: DispatchSourceWrite?

        init(fd: Int32, pid: pid_t) {
            self.fd = fd
            self.pid = pid
        }
        func start() {
            let reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
            source = reader
            reader.setEventHandler { [weak self] in self?.drain() }
            reader.resume()
        }
        func drain() {
            guard !closed else { return }
            var bytes = [UInt8](repeating: 0, count: 32768)
            let count = Darwin.read(fd, &bytes, bytes.count)
            if count > 0 {
                output.append(contentsOf: bytes.prefix(count))
                if output.count > 1048576 { output.removeFirst(output.count - 1048576) }
            } else if count == 0 || (errno != EAGAIN && errno != EINTR) {
                stop()
            }
        }
        func flush() {
            guard !closed else { return }
            let count = pending.withUnsafeBytes { Darwin.write(fd, $0.baseAddress, $0.count) }
            if count > 0 { pending.removeFirst(count) }
            if count < 0 && errno != EINTR && errno != EAGAIN { stop(); return }
            if pending.isEmpty {
                writer?.cancel()
                writer = nil
            } else if writer == nil {
                let notifier = DispatchSource.makeWriteSource(fileDescriptor: fd, queue: .main)
                writer = notifier
                notifier.setEventHandler { [weak self] in self?.flush() }
                notifier.resume()
            }
        }
        func stop() {
            guard !closed else { return }
            closed = true
            writer?.cancel()
            source?.cancel()
            let foreground = tcgetpgrp(fd)
            if foreground > 1 && foreground != getpgrp() { kill(-foreground, SIGHUP) }
            kill(pid, SIGHUP)
            let child = pid
            let descriptor = fd
            DispatchQueue.main.async { Darwin.close(descriptor) }
            DispatchQueue.global().async {
                for _ in 0..<20 {
                    if waitpid(child, nil, WNOHANG) != 0 { return }
                    usleep(50000)
                }
                kill(child, SIGKILL)
                waitpid(child, nil, 0)
            }
        }
    }
    private var sessions = [String: Session]()

    func stop() {
        for session in sessions.values { session.stop() }
        sessions.removeAll()
    }

    func handle(_ body: [String: Any], approve: (String) -> Bool) -> [String: Any]? {
        guard let action = body["action"] as? String else { return nil }
        if action == "open" {
            guard sessions.count < 8, let path = body["cwd"] as? String,
                  path.hasPrefix("/"), path.utf8.count < 4096,
                  !path.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { return nil }
            let cwd = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
            var isDir: ObjCBool = false
            guard cwd != "/", FileManager.default.fileExists(atPath: cwd, isDirectory: &isDir), isDir.boolValue else { return nil }
            guard approve(cwd) else { return [:] }
            var master: Int32 = -1
            let columns = body["cols"] as? Int ?? 80
            guard (15...400).contains(columns) else { return nil }
            let pid = cobun_open_pty(cwd, &master, Int32(columns))
            guard pid > 0 else { return nil }
            let id = UUID().uuidString
            let session = Session(fd: master, pid: pid)
            sessions[id] = session
            session.start()
            return ["id": id]
        }
        guard let id = body["id"] as? String, let session = sessions[id] else { return nil }
        switch action {
        case "read":
            let count = min(session.output.count, 65536)
            let encoded = session.output.prefix(count).base64EncodedString()
            session.output.removeFirst(count)
            return ["bytes": encoded, "done": session.closed && session.output.isEmpty]
        case "write":
            guard !session.closed, let text = body["text"] as? String,
                  text.utf8.count + session.pending.count <= 131072 else { return nil }
            session.pending.append(contentsOf: text.utf8)
            session.flush()
        case "resize":
            guard !session.closed, let cols = body["cols"] as? Int, let rows = body["rows"] as? Int,
                  (15...400).contains(cols), (4...200).contains(rows),
                  cobun_size_pty(session.fd, UInt16(cols), UInt16(rows)) == 0 else { return nil }
        case "close":
            session.stop()
            sessions.removeValue(forKey: id)
        default: return nil
        }
        return ["ok": true]
    }
}
