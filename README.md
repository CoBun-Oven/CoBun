<div align="center">

# CoBun

**A local workspace for coding with AI**

Keep a conversation open while another task runs. Review files, commands and changes beside the conversation that produced them.

[Mac](#mac) · [Windows](#windows) · [Install the CLI](#command-line) · [User guide](docs/USER_GUIDE.md) · [Release notes](CHANGELOG.md)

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

## Get started

### Mac

Both installers include CoBun.app, the command-line tools and Node.js. Open **About This Mac** to identify your chip.

| Mac                      | GitHub                                                                                                          | CNB 国内下载                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Apple silicon (M series) | [Download .pkg](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v1.1.1/CoBun-1.1.1-macOS-arm64.pkg) | [苹果芯片](https://cnb.cool/CoBun-Oven/CoBun/-/releases/download/cobun-v1.1.1/CoBun-1.1.1-macOS-arm64.pkg) |
| Intel                    | [Download .pkg](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v1.1.1/CoBun-1.1.1-macOS-x64.pkg)   | [英特尔芯片](https://cnb.cool/CoBun-Oven/CoBun/-/releases/download/cobun-v1.1.1/CoBun-1.1.1-macOS-x64.pkg) |

**Already on 1.0.0?** Choose **CoBun → Check for Updates…** and confirm installation. That version checks GitHub directly. If GitHub is unreachable, quit CoBun and install the matching package from CNB. Keep your profile and project folders in place.

These installers lack Apple notarization. macOS may block installation. Check the download against the SHA-256 hashes on the [release page](https://github.com/CoBun-Oven/CoBun/releases/tag/cobun-v1.1.1).

### Windows

[Download Setup (.exe)](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v1.1.1/CoBun-1.1.1-Windows-x64-Setup.exe) · [Portable version (.zip)](https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v1.1.1/CoBun-1.1.1-Windows-x64.zip)

For Windows 10 (version 2004 or later) and Windows 11 on x64. Setup adds CoBun to the Start menu and includes Node.js. If WebView2 is missing, Setup needs an internet connection to install it. For portable use, extract the entire ZIP and open `runtime\desktop\CoBun.exe`.

**Already on 1.0.0?** Open **Settings → Software Updates**. Finish running tasks before installing the update. The installer is unsigned. Each Windows download has a matching `.sha256` file on the [release page](https://github.com/CoBun-Oven/CoBun/releases/tag/cobun-v1.1.1).

### Command line

Install the [npm package](https://www.npmjs.com/package/@cobun-oven/cobun) with Node.js 24 or later on macOS, Linux or Windows. Skip this step if you installed the desktop app.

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

Click a project to expand it. Click a conversation to switch to it. Drag projects and conversations into your preferred order. You can leave several groups open while a task runs in the background.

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
