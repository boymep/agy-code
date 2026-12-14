# Changelog

All notable changes to **Agy Code** will be documented in this file.

## 0.1.10

### Changed
- Increased wide-screen max width by `60px`: composer and banners cap at `710px` (`--agy-composer-width`), chat stream caps at `640px` (`--agy-chat-width`).

## 0.1.9

### Changed
- Updated Marketplace `README.md` with new feature highlights and showcase screenshots for interactive agent polls and inline image previews.

### Fixed
- Aligned chat banners (`ElicitationCard`, permission prompts, errors, and queued messages) to the same `650px` max width (`--agy-composer-width`) as the composer.

## 0.1.8

### Added
- Render local and remote (`https://`) markdown images inline in chat, resolve `file://` links with click-to-open support, display inline preview cards for linked local images, preserve ACP image content blocks in messages and tool outputs, and open any image in a click-to-zoom Lightbox with an **Open in Editor** action.

### Changed
- Cap composer and banner max width to `650px` (`--agy-composer-width`) and chat stream max width to `580px` (`--agy-chat-width`) on wide displays while remaining fluid on narrow panes.

### Fixed
- Normalize Windows POSIX-style and URL-encoded drive paths (e.g. `"/e:/..."` and `"/e%3A/..."`) returned by `agy acp` `session/list` so workspace session filtering works reliably on Windows.

## 0.1.7

### Fixed
- Automatically detect and replace orphaned `agyCode.chat` webview tabs after **Restart Extension Host** ("Restart Extensions") using persisted open-tab metadata (`workspaceState`) and `vscode.window.tabGroups`, so chats stay responsive without requiring **Reload Window**.

## 0.1.6

### Added
- Support ACP `elicitation` capability (`form`) and `elicitation/create` requests with an interactive poll/form card in chat (single-select, multi-select, paired Other input, text/number/boolean fields, Submit/Decline/Cancel, and `Escape` to cancel).

### Fixed
- Resolve interactive agent polls (`ask_question`) directly via `elicitation/create` instead of falling back to plain text bullets with a pending question state that blocked media attachments (`-32602`).

## 0.1.5

### Added
- Restore open chat tabs and composer drafts across Reload Window and Restart Extension Host via `WebviewPanelSerializer`.
- Recover interrupted generations and queued prompts after reload with an inline italic notice and **Continue** button.

### Fixed
- Stop button now ignores trailing stream chunks, tool updates, and permission prompts after cancel, clears active tool spinners, and displays a *Generation stopped* notice.

## 0.1.4

### Fixed
- Scope sidebar sessions by exact workspace directory instead of matching nested child repositories, with case-insensitive path normalization on Windows.

## 0.1.3

### Added
- Inline italic status and error notices in chat for slash commands (e.g., `/compact` token delta and failure messages).

### Fixed
- Persist renamed chat titles in a dedicated `globalState` key with read-merge-write and cross-window focus sync so custom titles are never overwritten by other VS Code windows or unused tab closes.

## 0.1.2

### Fixed
- Auto-detect Windows WinGet installations of `Google.AntigravityCLI` under `%LOCALAPPDATA%\Microsoft\WinGet\Links` and `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.AntigravityCLI*`.

## 0.1.1

### Fixed
- Auto-detect the Antigravity CLI (`agy`) on Windows across `PATH` and standard install locations including `%LOCALAPPDATA%\agy\bin\agy.exe`, `%LOCALAPPDATA%\Programs\Antigravity\bin`, and `.cmd`/`.bat` shims.
- Hide console windows (`windowsHide: true`) and enable Windows shell execution for `.cmd`/`.bat` shims when spawning `agy`.
- Show a clearer error message with `agyCode.binaryPath` guidance when `agy` cannot be found (`ENOENT`).

### Added
- Screenshots in `README.md`.
- GitHub Actions CI and VS Code Marketplace Trusted Publishing workflows.

## 0.1.0

Initial public release.

### Added
- Multi-tab chat in VS Code editor tabs backed by the Antigravity CLI (`agy`) over ACP.
- Workspace-scoped Session Manager sidebar with live session status, inline rename, archive/unarchive, and delete actions.
- Live 5h and weekly quota limit meters in the sidebar and `/usage` panel.
- File and image attachments via clipboard paste, drag-and-drop, and file pickers.
- Active editor selection context chip attached automatically to outgoing prompts.
- Native VS Code diff viewer integration for agent file edit tool calls.
- Built-in slash command panels: `/permissions`, `/mcp`, `/plugins`, `/models`, `/usage`, `/settings`, `/help`, and `/new`.
- Optional client-side masking for secrets and PII (`agyCode.maskSensitiveData`).
- Optional proxy `.env` loading and `NO_PROXY` bypass list (`agyCode.useProxy`, `agyCode.proxyEnvPath`, `agyCode.noProxy`).
