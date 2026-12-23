<div align="center">

<br />

<img
  src="packages/cli/src/runtime/oauth/marks/cobun.png"
  width="68"
  height="68"
  alt="CoBun"
/>

<h1>CoBun</h1>

<p>
  <a href="CHANGELOG.md#release-3-5-8"><img src="docs/assets/release-3.5.8.svg" width="196" alt="CoBun 3.5.8 · Release Notes" /></a>
</p>

<p>
  <strong>Start in Chat. Carry into Task.</strong><br />
  <sub>A local-first AI coding studio — conversation, code review, diffs, media outputs, terminal and AI browser in one native workspace.</sub>
</p>

<p>
  <a href="https://github.com/CoBun-Oven/CoBun/releases/latest">
    <picture>
      <source
        media="(prefers-color-scheme: dark)"
        srcset="docs/assets/readme-btn-download-dark.svg"
      />
      <img
        src="docs/assets/readme-btn-download-light.svg"
        height="38"
        alt="Download Desktop"
      />
    </picture>
  </a>&nbsp;
  <a href="https://cnb.cool/CoBun-Oven/CoBun/-/releases">
    <picture>
      <source
        media="(prefers-color-scheme: dark)"
        srcset="docs/assets/readme-btn-cnb-dark.svg"
      />
      <img
        src="docs/assets/readme-btn-cnb-light.svg"
        height="38"
        alt="国内镜像下载"
      />
    </picture>
  </a>&nbsp;
  <a href="docs/USER_GUIDE.md">
    <picture>
      <source
        media="(prefers-color-scheme: dark)"
        srcset="docs/assets/readme-btn-guide-dark.svg"
      />
      <img
        src="docs/assets/readme-btn-guide-light.svg"
        height="38"
        alt="User Guide"
      />
    </picture>
  </a>&nbsp;
  <a href="#quick-start">
    <picture>
      <source
        media="(prefers-color-scheme: dark)"
        srcset="docs/assets/readme-btn-cli-dark.svg"
      />
      <img
        src="docs/assets/readme-btn-cli-light.svg"
        height="38"
        alt="CLI &amp; TUI"
      />
    </picture>
  </a>
</p>

<p>
  <sub>macOS 26+ (Apple silicon) &nbsp;·&nbsp; Windows 11 25H2+ (x64 &amp; ARM64) &nbsp;·&nbsp; Ubuntu 24.04+ (amd64 &amp; arm64) &nbsp;·&nbsp; Node.js 24 / 26 &nbsp;·&nbsp; Apache-2.0</sub>
</p>

<br />

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/cobun-webui-dark.png"
  />
  <img
    src="docs/assets/cobun-webui.png"
    width="100%"
    alt="CoBun native macOS desktop workspace showing Chat, Task review, Outputs gallery and floating DeskRail."
  />
</picture>

<sub><em>CoBun 3.5.8 native desktop studio — automatically switches between Light &amp; Dark appearance.</em></sub>

<br />
<br />

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/readme-divider-dark.svg"
  />
  <img src="docs/assets/readme-divider-light.svg" width="100%" alt="" />
</picture>

</div>

## The Studio Flow

<div align="center">

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/readme-studio-flow-dark.svg"
  />
  <img
    src="docs/assets/readme-studio-flow-light.svg"
    width="100%"
    alt="CoBun Studio Workflow: 01 Chat, 02 Task, 03 Verify"
  />
</picture>

</div>

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Chat to Task, without context loss</strong><br /><br />
      Begin with a quick question in <strong>Chat</strong>, promote the thread into a project <strong>Task</strong> in one click, edit and regenerate from any prior turn, or branch a conversation in place. Files, diffs, media outputs, terminal, activity and AI browser stay right beside the thread.
    </td>
    <td width="50%" valign="top">
      <strong>Crafted for macOS, Windows &amp; Linux</strong><br /><br />
      Standalone native apps built for each desktop — translucent macOS <code>SidebarMaterial</code>, floating <code>DeskRail</code> and drag-and-drop folders; Windows DWM caption and WebView2; Linux GTK4 and WebKitGTK 6.0 — unified on one Light/Dark appearance with zero startup flash.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Built-in AI Browser &amp; Local Previews</strong><br /><br />
      Pair chat with the bundled native WebKit <strong>CoBun Browser</strong> (10 automation tools, Set-of-Mark annotations, visual element picking and Console/Network 1-click fix) or the Safari extension. Preview HTML, SVG, Markdown, PDF, Office files and generated media directly inside Task.
    </td>
    <td width="50%" valign="top">
      <strong>Auditable Edits &amp; Safe Automation</strong><br /><br />
      Every change stays reviewable and reversible with per-tool approvals, visual diff review, checkpoints and rollback, verification contracts, reusable Skills &amp; staged workflows, MCP servers, and a synchronized CLI / TUI / durable daemon runtime.
    </td>
  </tr>
</table>

<br />

## Models & Providers

<div align="center">

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/readme-providers-dark.svg"
  />
  <img
    src="docs/assets/readme-providers-light.svg"
    width="100%"
    alt="Supported providers: DeepSeek V4, OpenAI, Anthropic, Google AI / Vertex, Hearth, Ollama, OpenAI-Compatible"
  />
</picture>

</div>

<p align="center">
  <sub>Optimized for <strong>DeepSeek V4</strong> (1M context · native reasoning · KV-cache routing) while remaining provider-neutral. Choose separate chat, image and video models per conversation without resetting context.</sub>
</p>

<br />

<div align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="docs/assets/readme-divider-dark.svg"
    />
    <img src="docs/assets/readme-divider-light.svg" width="100%" alt="" />
  </picture>
</div>

<a id="downloads"></a>

## Downloads

| Platform           | Requirements              | Architecture / Installer                                                         | Native Desktop Craft                                                                               |
| :----------------- | :------------------------ | :------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| **macOS**          | macOS 26 or later         | [Apple silicon (`.dmg`)](https://github.com/CoBun-Oven/CoBun/releases/latest)    | Translucent `SidebarMaterial`, floating `DeskRail`, native `CoBun Browser` & drag-and-drop folders |
| **Windows**        | Windows 11 25H2 or later  | [x64 & ARM64 (`Setup.exe`)](https://github.com/CoBun-Oven/CoBun/releases/latest) | Win32 DWM light/dark caption, WebView2 shell & AppContainer sandbox helper                         |
| **Linux**          | Ubuntu 24.04 LTS or later | [amd64 & arm64 (`.deb`)](https://github.com/CoBun-Oven/CoBun/releases/latest)    | GTK4 native chrome, WebKitGTK 6.0 & synchronized system theme                                      |
| **Mainland China** | All platforms             | [CNB 国内镜像下载](https://cnb.cool/CoBun-Oven/CoBun/-/releases)                 | Verified mirror with matching SHA-256 checksums & macOS block-reuse updates                        |

<sub>Always verify the accompanying <code>.sha256</code> checksum and quit CoBun before upgrading. macOS builds are not Apple-notarized — see the <a href="docs/MAC_INSTALL.md">Mac installation guide</a>.</sub>

<br />

<a id="quick-start"></a>

## Quick Start

### Desktop App

1. Download and install CoBun for [macOS, Windows, or Linux](#downloads) (see [First Five Minutes](docs/USER_GUIDE.md#first-five-minutes)).
2. Open **Settings → Models & Reasoning** to connect DeepSeek, OpenAI, Anthropic, Google AI Studio / Vertex AI, Hearth, or local Ollama.
3. Start directly in **Chat**, or drag a local project folder into the sidebar to open a full **Task** studio.

### CLI, TUI & Synchronized WebUI

Requires **Node.js 24 or 26**. The terminal TUI, local WebUI (`/webui`), and desktop app share the exact same project chats, permissions, checkpoints, and state.

```sh
npm install -g @cobun-oven/cobun
# Mainland China mirror (npmmirror):
# npm install -g @cobun-oven/cobun --registry=https://registry.npmmirror.com

cobun login        # connect a provider (credentials stored in OS keychain)
cobun              # launch full-screen TUI in your project folder
cobun webui --open # open the authenticated local WebUI in your browser
```

<details>
<summary><strong>Explore Power Workflows · CLI, Browser, Skills, Daemon &amp; CI Review</strong></summary>

<br />

#### Interactive Commands (TUI &amp; WebUI)

```text
/model                  Switch chat, image or video model mid-conversation
/goal ship this safely  Set a durable objective tracked across turns
/plan                   Inspect or resume the structured task plan
/agent reviewer         Switch to a schema-validated Agent Profile
/workflow run <name>    Execute a checkpointed multi-stage prompt workflow
/webui                  Launch or reuse the synchronized browser workspace
```

#### Headless Automation, Durable Daemon, ACP &amp; Code Review

```sh
cobun exec "Review src and verify tests" --jsonl   # CI/script JSONL automation
cobun daemon start --root . --background           # durable local task daemon
cobun acp list                                     # external ACP v1 agent bridge
cobun review export --format sarif                 # SARIF 2.1.0 review findings
cobun doctor --probe                               # configuration & provider check
cobun backup create                                # verifiable local state backup
```

See the [CLI package README](packages/cli/README.md) and [User Guide](docs/USER_GUIDE.md) for full documentation on **CoBun Browser**, **Safari Extension**, **Skills &amp; Staged Workflows**, **Lifecycle Hooks**, and **MCP server policies**.

</details>

<br />

> **Local-First Privacy &amp; Security** — Chat history, checkpoints, codebase indexes, and project state stay on your machine. Credentials are stored in native OS secure storage and redacted from configuration, logs, diagnostics, and exported traces. Only prompts and [selected context](docs/USER_GUIDE.md#context-tools-and-safety) are sent to your configured provider.

<br />

<div align="center">

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/readme-divider-dark.svg"
  />
  <img src="docs/assets/readme-divider-light.svg" width="100%" alt="" />
</picture>

<br />

[User Guide](docs/USER_GUIDE.md) &nbsp;·&nbsp; [Mac Install](docs/MAC_INSTALL.md) &nbsp;·&nbsp; [Architecture](docs/ARCHITECTURE.md) &nbsp;·&nbsp; [CLI Reference](packages/cli/README.md) &nbsp;·&nbsp; [Changelog](CHANGELOG.md) &nbsp;·&nbsp; [Security](SECURITY.md) &nbsp;·&nbsp; [Contributing](CONTRIBUTING.md) &nbsp;·&nbsp; [Apache 2.0](LICENSE)

<br />

<sub>Crafted with care by <strong>CoBun Oven</strong></sub>

</div>
