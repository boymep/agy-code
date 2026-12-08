# Changelog

All notable changes to **Agy Code** will be documented in this file.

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
