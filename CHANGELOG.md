# Changelog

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
