# Changelog

Notable changes to **Agy Code**. See [GitHub Releases](https://github.com/boymep/agy-code/releases) for full release notes.

## 0.1.35
- Include the `token`/`tokens` unit on every metric in the turn usage breakdown tooltip (e.g. `Input: 4,200 tokens, Thinking: 972 tokens, Output: 123 tokens`).
- Keep `Create GitHub Release` running even if Open VSX publishing fails in CI.

## 0.1.34
- Show the `token`/`tokens` unit after the thinking count as well as the output count in the turn usage footer (e.g. `935 thinking tokens, 1.5K output tokens`).

## 0.1.33
- Update `README.md` and `CONTRIBUTING.md` to document session pinning, live Thought duration/token usage, and the bundled macOS notification helper (`AgyCodeNotifier.app`).

## 0.1.32
- Bundle a native universal (`arm64` + `x86_64`) macOS notification helper (`AgyCodeNotifier.app`) using `UNUserNotificationCenter` with Agy Code's own app icon so clicking macOS notifications focuses VS Code and the matching chat tab out of the box (no Homebrew `terminal-notifier` required, no Script Editor popup), with automatic fallback to system `terminal-notifier` (including `/opt/homebrew/bin` and `/usr/local/bin`) and `osascript`.

## 0.1.31
- Align the sidebar `Limits` panel left/right gutters with the session list (`Pinned` and session rows) and level the inline `Unavailable` / `Refresh failed` / `Loading…` status text with `Limits` and the refresh button.

## 0.1.30
- Add session pinning in the Sessions sidebar: pin/unpin active chats into a dedicated **Pinned** section at the top of the list, persist pins in a separate `globalState` key for cross-window isolation, and auto-unpin on archive or delete.
- Fix usage limits failing across the sidebar and `/usage` modal by switching quota fetches from removed `agy usage --json` to `agy -p "/usage" --output-format json`, adding safe Windows `.cmd`/`.bat` quoting, 30s timeout with clean abort/kill, and making the sidebar refresh button cancel/retry stuck requests with inline header error/loading status.
- Show live per-second thinking duration and estimated tokens while the model thinks (`Thinking for 14s (~61 tokens)`), freeze duration when each Thought completes, and display exact turn token usage from `agy acp` (`Thought for 7s (640 tokens)` and turn summary footer with detailed breakdown tooltip).

## 0.1.29
- Update Marketplace listing title (`Agy Code — Antigravity CLI`), search keywords, and add an animated hero demo GIF to `README.md`.

## 0.1.28
- Fix `Auto` mode (and session config options) silently resetting to server default after quiet remote refresh (`session/close` + `session/load`) or ACP reconnect, and record the server's `updatedAt` after local turns so the 12s remote poll no longer triggers redundant reloads.
- Fix Windows `Open externally` failing with `0x2` on `.mp4`, `.html`, Cyrillic, or space-containing paths by launching the native filesystem path via PowerShell `Start-Process -FilePath $env:AGY_OPEN_PATH` instead of `vscode.env.openExternal(file://...)`.

## 0.1.27
- Focus VS Code and reveal the matching chat tab when clicking OS notifications: register a `vscode://boymep.agy-code/focus` URI handler, add protocol launch activation and verified VS Code `AppUserModelID` on Windows toasts, and use `terminal-notifier` when available on macOS.
- Harden Remote Control & ACP reliability: stop auto-cancelling permissions/elicitations or dropping live chunks during active remote turns, call `session/close` before quiet refresh to evict stale in-memory cache, prevent `session_info_update` and clock skew from suppressing sync, preempt in-flight refresh on send, fix rapid double-send race in interrupt mode, re-probe remote status & sync hidden tabs on focus, recover stuck turns on ACP transport errors/disconnects, guard `stopRemoteControl` against stopping local servers, and add a **Restart remote server** action + split-process sync note in `/remote`.
- Improve long-conversation performance with host-windowed history (latest 40 messages on open + top scroll auto-load and **Show earlier messages** button with exact scroll anchoring), in-place webview state reconciliation, bounded LRU Markdown caching, `requestAnimationFrame`-batched streaming/autoscroll, and scoped image revalidation.

## 0.1.26
- Add Antigravity sign-in form in chat and the Sessions sidebar (replacing raw `-32000` errors) with default-browser Google OAuth (`agy login`), authorization-code fallback (`agy login --no-browser`), `/login` (`/auth`) slash command, `Agy Code: Sign In` command, and automatic ACP restart + tab recovery after signing in.
- Fix stuck "Drop files to attach" overlay after Shift-clicks or interrupted drags: add top-priority `Escape` dismissal (without cancelling active turns), suppress internal webview drags, and auto-clear on pointer movement, click, blur, or leave.

## 0.1.25
- Add status dots on editor chat tabs (blue while running, orange on background completion, errors, or pending approvals/questions) and open-tab status dots in the Sessions sidebar (gray when open and idle, blue while running, orange when unread or awaiting attention), originally contributed by [@EthanLiao](https://github.com/EthanLiao) in [#1](https://github.com/boymep/agy-code/pull/1).

## 0.1.24
- Add silent native macOS/Windows OS notifications when unfocused (`agyCode.notifications` / **Notifications** in `/settings`), `/artifact` (`/artifacts`) session markdown artifact browser, styled sidebar quota reset tooltips, and `---` horizontal dividers in the composer and user messages.
- Fix stuck `Writing…` streaming indicators after turn completion, revalidate overwritten local image previews and Lightbox views, and clarify **Mask sensitive data & PII** in `/settings`.

## 0.1.23
- Detect Windows Remote Control daemons running via Registry Run fallback (`agy server status` in `remote-control` mode), preserve `start` output, extend startup polling, and fall back to `agy server stop`.

## 0.1.22
- Default `agyCode.queueBehavior` to `interrupt` (**Send immediately**) and place **Send immediately** on the left in `/settings`.

## 0.1.21
- Use native `agy acp` steering for `Send immediately` and **Send now**, await cancellation before follow-up prompts (`-32603` fix), preserve queues on errors, and harden ACP restart, permission/poll, refresh, and webview sync races.

## 0.1.20
- Refresh and streamline `README.md`, `CONTRIBUTING.md`, and `CHANGELOG.md` for Marketplace and contributors.

## 0.1.19
- Roll back failed `/settings` updates and show a **Reload window** action when VS Code has not yet registered a newly added setting after an update.

## 0.1.18
- Add **Send now** on queued prompts and the `agyCode.queueBehavior` (`queue` / `interrupt`) setting; add cross-platform `Cut`/`Copy`/`Paste`, link/image context menus, and Lightbox **Copy image**.

## 0.1.17
- Render submitted poll and elicitation answers as collapsible **Answered** cards in chat.

## 0.1.16
- Harden composer list continuation, indentation, and automatic renumbering.

## 0.1.15
- Add automatic numbered/bulleted lists in the composer, show submitted poll answers in chat, and fix duplicate sending of queued prompts.

## 0.1.14
- Fix cross-OS `agy remote-control` status parsing and polish the `/remote` toggle switch styling.

## 0.1.13
- Add `Bypass permissions` mode (`bypass` in `agyCode.defaultMode` and `Shift+Tab`), **Always allow** rule saving, and consistent menu item spacing.

## 0.1.12
- Add `/remote` (`/remote-control`) panel with silent background sync into open chat tabs; refine tool call row spacing.

## 0.1.11
- Render thoughts and tool calls chronologically, add `Shift`+drag-and-drop attachments, ranked `/` slash command filtering, and chat UX improvements.

## 0.1.10
- Widen max widths by `60px` on wide screens (`710px` composer and banners, `640px` chat stream).

## 0.1.9
- Align chat banners (`ElicitationCard`, permissions, errors, queue) to composer width and refresh README showcase screenshots.

## 0.1.8
- Render inline local/`https://` markdown images with Lightbox zoom, clickable `file://` links, and local image preview cards; normalize Windows POSIX/URL-encoded paths in `session/list`.

## 0.1.7
- Automatically recover orphaned `agyCode.chat` webview tabs after **Restart Extension Host** without reloading the window.

## 0.1.6
- Support ACP `elicitation/create` interactive poll and form cards (single/multi-select, text/number/boolean fields, `Esc` to cancel).

## 0.1.5
- Persist and restore open tabs, drafts, and queued prompts across reloads with **Continue** recovery; fix Stop ignoring trailing stream chunks.

## 0.1.4
- Scope sidebar sessions strictly to the exact workspace directory with case-insensitive Windows path matching.

## 0.1.3
- Show inline italic notices for slash commands (`/compact`, errors) and persist renamed titles across VS Code windows.

## 0.1.2
- Auto-detect Windows WinGet installations of `Google.AntigravityCLI`.

## 0.1.1
- Auto-detect `agy` on Windows (`PATH`, standard locations, `.cmd`/`.bat` shims) with hidden console windows; add README screenshots and CI/Marketplace workflows.

## 0.1.0
- Initial public release: multi-tab ACP chat, workspace Session Manager, 5h/weekly quota meters, attachments, editor selection context, native diff viewer, built-in slash panels, optional PII masking, and proxy `.env` support.
