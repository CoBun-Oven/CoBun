# Changelog

## 1.1.1 - 2026-12-15

- Keep Chat and Task running in the background as you switch projects. Expand several projects and drag projects and conversations to reorder them. CoBun remembers the order after restart.
- Review files, context, changes and outputs alongside your conversation. Open a native terminal in the Mac app and keep separate sessions for each project.
- Restore interrupted tasks, coordinate writes to shared workspaces and follow related tests from the current checkout.
- Check signed Mac updates across GitHub and CNB, resume interrupted downloads and recover the installed app after a failed upgrade.
- Update directly from Mac 1.0.0 via GitHub or install the matching package manually. This release covers Apple silicon, Intel and the npm CLI. The Windows desktop app remains at 1.0.0.

## 1.1.0-preview.1 - 2026-12-15

- Follow previews of this release until its stable build is available. Keep stable installations on the stable channel.
- Recover the Mac workspace after a renderer exit and allow active workers to finish shutdown.
- Preview independent Chat and Task runs across projects. Switch conversations while work continues and keep multiple project groups expanded.
- Isolate task workers, coordinate workspace writes, and restore interrupted sessions with their recorded progress.
- Trace callers and related tests from the current checkout. Share index work, keep search results diverse, and reduce repeated reads.

## 1.0.0 - 2026-12-14

- Launch CoBun in a standalone Windows x64 window with Start menu and desktop shortcuts. Setup includes Node.js and installs WebView2 Runtime when needed.
- Use Chat and Task on Windows and macOS. Move conversations between projects, switch providers and combine custom model IDs with automatic discovery.
- Install this release manually once to move from the previous release series. Profiles, conversations and project directories keep their existing locations. The new update channel uses `cobun-v` tags.
