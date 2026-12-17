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
  <a href="CHANGELOG.md#first-edition"><img src="docs/assets/first-edition.svg" width="191" alt="3.5.7 · First Edition — read the release notes" /></a>
</p>

<div align="center">

Chat with AI, run tasks and review code in one local workspace.

[Download](https://github.com/CoBun-Oven/CoBun/releases/latest) · [国内下载](https://cnb.cool/CoBun-Oven/CoBun/-/releases) · [Guide](docs/USER_GUIDE.md)

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="docs/assets/cobun-webui-dark.png"
  />
  <img
    src="docs/assets/cobun-webui.png"
    width="100%"
    alt="CoBun showing a draft recovery task, the command to run its regression test and the project files."
  />
</picture>

</div>

## Get started

**Desktop** · [Install for macOS, Windows or Linux](docs/USER_GUIDE.md#first-five-minutes), choose a provider in **Settings** and open a project.

**CLI** · Use Node.js 24 or 26 in your project folder.

```sh
npm install -g @cobun-oven/cobun
cobun login
cobun
```

Chat history is stored locally. Your provider receives prompts and [selected context](docs/USER_GUIDE.md#context-tools-and-safety).

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Apache 2.0](LICENSE)
