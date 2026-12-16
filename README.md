<div align="center">

# CoBun

**A local workspace for coding with AI**

Keep a conversation open while another task runs. Review files, commands and changes beside the conversation that produced them.

[Mac](#mac) · [Windows](#windows) · [Linux](#linux) · [CLI](#command-line) · [User guide](docs/USER_GUIDE.md) · [Release notes](CHANGELOG.md)

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/cobun-webui-dark.png"
  />
  <img
    src="docs/assets/cobun-webui.png"
    width="100%"
    alt="CoBun Task workspace showing three projects, a conversation about drafts, a test command and the project file tree."
  />
</picture>

English &nbsp; · &nbsp; 简体中文 &nbsp; · &nbsp; 繁體中文

</div>

**New in 2.4.3** · [Review a mission before applying changes](docs/USER_GUIDE.md#review-a-mission). Choose whole files, test them together and compare local edits before writing.

## Get started

### Mac

**Apple silicon · macOS 26 or later**

[GitHub releases](https://github.com/CoBun-Oven/CoBun/releases) · [CNB 国内下载](https://cnb.cool/CoBun-Oven/CoBun/-/releases) · [Installation and recovery](docs/MAC_INSTALL.md)

Download [CoBun 2.4.3 for Apple silicon](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v2.4.3/CoBun-2.4.3-macOS-arm64.dmg). Verify its SHA-256 checksum before opening it. macOS may block this build because it lacks Apple notarization.

Open the disk image and drag **CoBun** into **Applications**. You can also open CoBun inside the image and choose **Install and Open**. When moving from an older installer, quit CoBun and replace it manually once. Your chats and projects stay in place.

### Windows

**Windows 11 25H2 or later · x64 and ARM64**

Choose [Setup for Intel or AMD](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v2.4.3/CoBun-2.4.3-Windows-x64-Setup.exe) or [Setup for Windows on Arm](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v2.4.3/CoBun-2.4.3-Windows-arm64-Setup.exe). Quit CoBun before running Setup over an existing installation.

### Linux

**Ubuntu 24.04 LTS or later · amd64 and arm64**

Run `dpkg --print-architecture` and download the matching [amd64](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v2.4.3/CoBun-2.4.3-Linux-amd64.deb) or [arm64](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v2.4.3/CoBun-2.4.3-Linux-arm64.deb) package and its [checksum](https://github.com/CoBun-Oven/CoBun/releases/tag/cobun-v2.4.3). In the download folder, run the following commands.

```sh
pkg="CoBun-2.4.3-Linux-$(dpkg --print-architecture).deb"
sha256sum -c "$pkg.sha256" && sudo apt install "./$pkg"
```

Open **CoBun** from Applications. To update, install the next package the same way. All desktop installers include a private Node.js runtime.

### Command line

Use the [npm package](https://www.npmjs.com/package/@cobun-oven/cobun) with Node.js 24 or 26 LTS on the systems above or Ubuntu 24.04 LTS and newer. On Mac, **CoBun → Install Command Line Tool…** also provides the CLI without a separate Node.js installation.

```sh
npm install --global @cobun-oven/cobun@latest
cobun login
cd path/to/project
cobun
```

Run `cobun webui` for a browser workspace. To add project guidance, start with `cobun init --minimal` and review the generated `COBUN.md`.

## A first task

Choose a provider in **Settings** or run `cobun login`. You can combine models discovered from an endpoint with custom model IDs. Select a model for new conversations or reuse your last selection.

1. **Explore in Chat.** Ask a question or attach a document. Keep draft answers and snippets in view as you switch conversations.
2. **Open a folder in Task.** Select the files the agent needs. Pin a reference or mark it read-only. Try a request like the one below.
3. **Review the result.** Follow the plan in Run, inspect diffs and verification in Changes, then rerun a command in the Mac terminal if needed.

> Trace where an unsent draft is stored. Write a regression test for switching projects, fix the issue and show me the test result.

Click a project to expand it. Click a conversation to switch to it. Drag projects and conversations into your preferred order. Drag an item past the left edge to pin or unpin it. Move it back before releasing to cancel. Several groups can stay open while a task runs. Empty drafts stay out of history until you send a message.

## What stays local

CoBun keeps workspace history and checkpoints on your computer. The provider you select receives prompts and the context used for a request, which can include file contents and tool output. Review permissions before running project commands or connecting an MCP server.

Use Git for isolated worktrees and reviewable changes. Filesystem checkpoints provide a fallback when Git is unavailable. Review the [security policy](SECURITY.md) and [user guide](docs/USER_GUIDE.md) before working with sensitive projects.

## Explore further

| Topic                          | Resources                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Models and context             | [Provider setup](docs/USER_GUIDE.md) · [DeepSeek integration](docs/DEEPSEEK_ADAPTATION.md) · [Retrieval measurements](docs/PERFORMANCE_BASELINE_2026-12-10.md) |
| Skills and tools               | [Extension manifest](docs/EXTENSIONS.md) · [Maintainer guide](docs/MAINTAINER_GUIDE.md)                                                                        |
| Runtime and editor integration | [Architecture](docs/ARCHITECTURE.md) · [Documentation index](docs/README.md)                                                                                   |
| Releases                       | [Changelog](CHANGELOG.md) · [GitHub releases](https://github.com/CoBun-Oven/CoBun/releases) · [CNB](https://cnb.cool/CoBun-Oven/CoBun/-/releases)              |

### Develop from source

```sh
git clone https://github.com/CoBun-Oven/CoBun.git
cd CoBun
corepack pnpm install --frozen-lockfile
corepack pnpm verify
```

See [Contributing](CONTRIBUTING.md) for development checks. Release verification also covers the packed CLI, installed app, WebKit and native Safari.

[Apache License 2.0](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
