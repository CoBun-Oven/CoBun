import AppKit
import WebKit

signal(SIGPIPE, SIG_IGN)

if CommandLine.arguments.dropFirst() == ["--version"] {
  print("CoBun Browser 1")
  exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let targetsURL =
  Bundle.main.url(forResource: "Targets", withExtension: "js")
  ?? URL(fileURLWithPath: CommandLine.arguments[0])
    .deletingLastPathComponent().appendingPathComponent("../Resources/Targets.js")
let diagnosticsURL =
  Bundle.main.url(forResource: "Diagnostics", withExtension: "js")
  ?? URL(fileURLWithPath: CommandLine.arguments[0])
    .deletingLastPathComponent().appendingPathComponent("../Resources/Diagnostics.js")
guard let script = try? String(contentsOf: targetsURL, encoding: .utf8) else { exit(1) }
let diagnosticsScript = try? String(contentsOf: diagnosticsURL, encoding: .utf8)
let browser = Browser(script: script, diagnosticsScript: diagnosticsScript)
app.delegate = browser
DispatchQueue.global(qos: .userInitiated).async {
  while let line = readLine() {
    if line.utf8.count >= 16384 {
      if let idMatch = line.range(of: #""id"\s*:\s*(\d+)"#, options: .regularExpression),
        let id = Int(line[idMatch].split(separator: ":").last?.trimmingCharacters(in: .whitespaces) ?? "")
      {
        DispatchQueue.main.async { browser.reply(id, error: "Command exceeds maximum IPC size.") }
      }
      continue
    }
    guard let raw = line.data(using: .utf8),
      let message = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any]
    else { continue }
    DispatchQueue.main.async { browser.command(message) }
  }
  DispatchQueue.main.async { NSApp.terminate(nil) }
}
app.run()
