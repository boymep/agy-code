# Agy Code

[![Visual Studio Marketplace Version](https://img.shields.io/visual-studio-marketplace/v/boymep.agy-code?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=boymep.agy-code)
[![Visual Studio Marketplace Installs](https://img.shields.io/visual-studio-marketplace/i/boymep.agy-code)](https://marketplace.visualstudio.com/items?itemName=boymep.agy-code)
[![CI](https://github.com/boymep/agy-code/actions/workflows/ci.yml/badge.svg)](https://github.com/boymep/agy-code/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Native multi-tab chat, session manager, and quota monitor for the Antigravity CLI (`agy`) inside VS Code.

> **Disclaimer:** Unofficial community extension for Antigravity CLI (`agy`). Not affiliated with or endorsed by Google.

![Agy Code workspace](media/screenshots/workspace.png)

## Features

- **Multi-tab chat in VS Code editor tabs** — Run multiple independent `agy` ACP sessions side by side with streaming responses, collapsible thought traces, tool call status, inline slash-command notices, and permission prompts.
- **Workspace-scoped Session Manager** — Browse, open, inline-rename, archive, unarchive, and delete sessions from the Activity Bar sidebar with persistent custom titles across windows.
- **Session recovery across reloads** — Automatically restore open chat tabs, unsent composer drafts, and queued prompts after Reload Window or Restart Extension Host, with an inline **Continue** action for interrupted generations.
- **Interactive agent polls & forms** — Answer structured single-select, multi-select, and free-text agent questions (`elicitation/create`) directly inside chat cards.
- **Inline images, `file://` links & Lightbox** — View local and `https://` markdown images inline, open clickable `file://` file and image links in VS Code, see automatic preview cards for linked local images, and click any image to zoom in a Lightbox.
- **Live 5h & weekly quota limits** — Track remaining quota across model groups right in the sidebar and in the `/usage` modal.
- **Files, images & drag-and-drop** — Paste screenshots from the clipboard, drag and drop files into the composer, or pick files and images via the attach menu.
- **Active editor selection context** — Automatically shows a dismissible context chip for the current editor selection and attaches it to your prompt.
- **Native diff viewer** — Click any file edit tool card to inspect changes directly in VS Code's built-in diff editor.
- **Built-in slash command panels** — Manage permissions, MCP servers, plugins, models, quota usage, settings, and shortcuts without leaving chat.
- **Optional client-side PII & secret masking** — Redact API keys, tokens, private keys, and sensitive personal data before prompts or attached files leave your machine.
- **Optional proxy environment file** — Load `HTTP_PROXY` / `HTTPS_PROXY` variables from a configurable `.env` file with custom `NO_PROXY` hosts when starting the ACP server.

## Install

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=boymep.agy-code) or from the command line:

```bash
code --install-extension boymep.agy-code
```

## Requirements

- [Antigravity CLI (`agy`)](https://antigravity.google) installed and signed in.
- VS Code `>= 1.96.0`.

## Highlights & Built-in Panels

| Permissions (`/permissions`) | MCP Servers (`/mcp`) |
| :---: | :---: |
| ![Permissions panel](media/screenshots/permissions.png) | ![MCP Servers panel](media/screenshots/mcp.png) |

| Interactive Agent Polls | Inline Images & Previews |
| :---: | :---: |
| ![Interactive agent poll](media/screenshots/polls.png) | ![Inline images and previews](media/screenshots/images.png) |

## Built-in Slash Commands

| Command | Aliases | Description |
| --- | --- | --- |
| `/permissions` | — | Switch session permission mode, toggle global flags, and edit allow/ask/deny rules |
| `/mcp` | — | View, toggle, add, or remove MCP servers (`stdio` or `http`) |
| `/plugins` | `/plugin` | View and toggle installed CLI plugins |
| `/models` | `/model` | Search and switch active model and thinking level |
| `/usage` | `/quota` | Inspect session context window usage and 5h/weekly account limits |
| `/settings` | `/config` | Adjust extension settings and open CLI or VS Code config files |
| `/help` | — | View built-in panels, keyboard shortcuts, and discovered agent skills |
| `/new` | `/clear` | Start a new session immediately |

## Keyboard Shortcuts

| Shortcut (macOS) | Shortcut (Windows / Linux) | Action |
| --- | --- | --- |
| `Cmd+Esc` | `Ctrl+Esc` | Focus or unfocus the active Agy Code chat |
| `Cmd+Shift+L` | `Ctrl+Shift+L` | Open a new Agy Code session |
| `Shift+Tab` | `Shift+Tab` | Cycle permission mode (`Default` → `Accept edits` → `Auto` → `Plan`) |
| `Shift+Enter` | `Shift+Enter` | Insert a newline in the composer |
| `Esc` | `Esc` | Close image Lightbox or modal, dismiss menu, cancel active poll, or stop generation |

## Configuration

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `agyCode.binaryPath` | `string` | `""` | Path to the `agy` CLI binary. Leave empty to auto-detect `agy` on `PATH` and standard macOS, Linux, and Windows (including WinGet) install locations. |
| `agyCode.defaultMode` | `string` | `"auto"` | Default permission mode for new sessions (`default`, `accept-edits`, `auto`, `plan`). |
| `agyCode.maskSensitiveData` | `boolean` | `false` | Mask secrets and personal data before sending prompts or attached files. |
| `agyCode.useProxy` | `boolean` | `false` | Load proxy environment variables from `agyCode.proxyEnvPath` when starting the ACP server. |
| `agyCode.proxyEnvPath` | `string` | `""` | Path to an optional proxy `.env` file loaded when starting ACP. |
| `agyCode.noProxy` | `string` | `"localhost,127.0.0.1,::1"` | Comma-separated list of hosts that bypass the proxy. |

## Development & Testing

```bash
npm install
npm run build
npm test
npm run test:e2e
npm run package
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for commit conventions and contribution guidelines.

## License

[MIT](LICENSE) © 2026 [boymep](https://github.com/boymep/agy-code)
