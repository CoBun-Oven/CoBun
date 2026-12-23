<h1 align="center">
  <img
    src="packages/cli/src/runtime/oauth/marks/cobun.png"
    width="40"
    align="top"
    alt=""
  />
  CoBun
</h1>

<p align="center">
  <a href="CHANGELOG.md#release-3-5-8"><img src="docs/assets/release-3.5.8.svg" width="191" alt="3.5.8 · Release Notes" /></a>
</p>

<div align="center">

Chat with AI, run tasks and review code in one local workspace.

[Download](https://github.com/CoBun-Oven/CoBun/releases/latest) · [国内下载](https://cnb.cool/CoBun-Oven/CoBun/-/releases) · [Guide](docs/USER_GUIDE.md) · [Changelog](CHANGELOG.md)

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/cobun-webui-dark.png"
  />
  <img
    src="docs/assets/cobun-webui.png"
    width="100%"
    alt="CoBun desktop workspace showing chat, task review and project files."
  />
</picture>

</div>

## Highlights

- **Chat to Task in one studio workspace** · Start with a quick question in **Chat**, promote it into a project **Task**, revise and regenerate from any prior turn, and keep files, diffs, outputs album, terminal, activity and AI browser preview right beside the conversation.
- **Native desktop apps for macOS, Windows & Linux** · Standalone installers for macOS 26+ (Apple silicon, with native translucent sidebar material, floating DeskRail and project folder drag-and-drop), Windows 11 25H2+ (x64 / ARM64) and Ubuntu 24.04+ (amd64 / arm64) with synchronized light/dark appearance and zero cold-start flash.
- **Multi-provider & local-first** · Connect DeepSeek, OpenAI, Anthropic, Google AI Studio / Vertex AI, Hearth, OpenAI-compatible gateways or local Ollama. Switch chat, image and video models per conversation without losing context.
- **Auditable edits & safe automation** · Diff review, per-tool approvals, checkpoints and rollback, Skills & staged prompt workflows, MCP servers and a synchronized CLI/TUI runtime.

## Get started

**Desktop** · [Install for macOS, Windows or Linux](docs/USER_GUIDE.md#first-five-minutes), choose a provider in **Settings** and open a project.

**CLI** · Use Node.js 24 or 26 in your project folder.

```sh
npm install -g @cobun-oven/cobun
# Mainland China mirror:
# npm install -g @cobun-oven/cobun --registry=https://registry.npmmirror.com
cobun login
cobun
```

Chat history, checkpoints and project indexes stay on your machine. Your configured provider receives prompts and [selected context](docs/USER_GUIDE.md#context-tools-and-safety).

[User Guide](docs/USER_GUIDE.md) · [Mac Install](docs/MAC_INSTALL.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache 2.0](LICENSE)
