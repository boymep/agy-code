# Agy Code — Antigravity CLI

[![Visual Studio Marketplace Version](https://img.shields.io/visual-studio-marketplace/v/boymep.agy-code?label=VS%20Marketplace)](https://marketplace.visualstudio.com/items?itemName=boymep.agy-code)
[![Visual Studio Marketplace Installs](https://img.shields.io/visual-studio-marketplace/i/boymep.agy-code)](https://marketplace.visualstudio.com/items?itemName=boymep.agy-code)
[![CI](https://github.com/boymep/agy-code/actions/workflows/ci.yml/badge.svg)](https://github.com/boymep/agy-code/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Native multi-tab chat, session manager, diffs, and 5h/7d quota monitor for **Google Antigravity CLI (`agy`)** inside regular VS Code.

> **Disclaimer:** Independent MIT open-source extension for Antigravity CLI (`agy`). Not affiliated with or endorsed by Google.

![Agy Code — Antigravity CLI demo](media/screenshots/demo.gif)

## Features

- **Multi-tab chat** — Run independent `agy` ACP sessions in editor tabs with streaming, chronological thoughts (with live thinking duration & token usage) & tool calls, native diff viewer, `Send immediately` / `Queue` + **Send now**, and reload/restart recovery with **Continue**.
- **Workspace-scoped Session Manager** — Browse, open, pin/unpin, rename (persisted across windows), archive/unarchive, and delete sessions from the Activity Bar sidebar.
- **Permissions & Bypass mode** — Switch between `Default`, `Accept edits`, `Auto`, `Plan`, and `Bypass permissions`, save rules via **Always allow**, and manage rules in `/permissions`.
- **Remote control** — Manage `agy remote-control` from the `/remote` panel with silent background sync into open chat tabs.
- **Interactive polls & forms** — Answer `elicitation/create` poll and form cards inline; submitted answers collapse into compact **Answered** cards.
- **Files, images & Lightbox** — Attach via file picker, clipboard paste, or `Shift`+drag-and-drop; view inline local/`https://` images with Lightbox zoom & **Copy image**, clickable `file://` links, right-click open/reveal menus, and an active editor selection chip.
- **Composer & clipboard** — Ranked `/` command menu, automatic numbered/bulleted lists on `Shift+Enter`/`Tab`, `---` horizontal dividers in the composer and user messages, and reliable `Cut`/`Copy`/`Paste` plus link/image context menus on macOS, Windows, and Linux.
- **Live quota, notifications & built-in panels** — Track 5h and weekly quota limits with reset tooltips in the sidebar and `/usage`, receive clickable silent macOS/Windows notifications that focus the matching chat tab when unfocused, and open `/artifact`, `/mcp`, `/plugins`, `/models`, `/settings`, `/remote`, and `/help`.
- **Optional privacy & proxy** — Client-side secret/PII masking and optional `.env` proxy loading with `NO_PROXY` hosts.

## Install

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=boymep.agy-code) or via CLI:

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
| `/artifact` | `/artifacts` | Browse and open session markdown artifacts in Preview or Source |
| `/permissions` | — | Switch permission mode, toggle global flags, and edit allow/ask/deny rules |
| `/mcp` | — | View, toggle, add, or remove MCP servers (`stdio` or `http`) |
| `/plugins` | `/plugin` | View and toggle installed CLI plugins |
| `/models` | `/model` | Search and switch active model and thinking level |
| `/usage` | `/quota` | Inspect session context usage and 5h/weekly account limits |
| `/remote` | `/remote-control` | Manage `agy remote-control` and background session sync |
| `/settings` | `/config` | Adjust extension settings and open CLI or VS Code config files |
| `/login` | `/auth` | Sign in to Antigravity in your default browser or with an authorization code |
| `/help` | — | View built-in panels, keyboard shortcuts, and discovered agent skills |
| `/new` | `/clear` | Start a new session immediately |

## Keyboard Shortcuts

| macOS | Windows / Linux | Action |
| --- | --- | --- |
| `Cmd+Esc` | `Ctrl+Esc` | Focus or unfocus the active Agy Code chat |
| `Cmd+Shift+L` | `Ctrl+Shift+L` | Open a new Agy Code session |
| `Shift+Tab` | `Shift+Tab` | Cycle permission mode (`Default` → `Accept edits` → `Auto` → `Plan` → `Bypass permissions`) |
| `Shift+Enter` | `Shift+Enter` | Insert a newline and continue numbered/bulleted lists |
| `Esc` | `Esc` | Close Lightbox or modal, dismiss menu, cancel active poll, or stop generation |

## Configuration

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `agyCode.binaryPath` | `string` | `""` | Path to `agy` CLI binary. Leave empty to auto-detect on `PATH` and standard macOS, Linux, and Windows (including WinGet) locations. |
| `agyCode.defaultMode` | `string` | `"auto"` | Default permission mode for new sessions (`default`, `accept-edits`, `auto`, `plan`, `bypass`). |
| `agyCode.queueBehavior` | `string` | `"interrupt"` | Handle messages sent during an active turn: steer the active turn immediately (`interrupt`) or queue follow-up messages (`queue`). |
| `agyCode.notifications` | `boolean` | `true` | Send a native notification when VS Code is unfocused on errors, agent replies, or manual approval requests. |
| `agyCode.maskSensitiveData` | `boolean` | `false` | Mask secrets and personal data before sending prompts or attached files. |
| `agyCode.useProxy` | `boolean` | `false` | Load proxy environment variables from `agyCode.proxyEnvPath` when starting the ACP server. |
| `agyCode.proxyEnvPath` | `string` | `""` | Path to an optional proxy `.env` file loaded when starting ACP. |
| `agyCode.noProxy` | `string` | `"localhost,127.0.0.1,::1"` | Comma-separated list of hosts that bypass the proxy. |

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for project layout, local build/test commands, and commit conventions.

## Contributors

Thanks to everyone who has contributed to **Agy Code**: [@EthanLiao](https://github.com/EthanLiao)

## License

[MIT](LICENSE) © 2026 [boymep](https://github.com/boymep/agy-code)
