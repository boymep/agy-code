# Contributing to Agy Code

Thanks for contributing to **Agy Code**!

## Project Layout

- `src/` — VS Code extension host, ACP client, session management, settings, permissions, and unit tests.
- `webview/src/` — Svelte 5 webview UI for chat tabs, modals, and the Sessions sidebar.
- `e2e/` — Playwright end-to-end tests for chat, modals, and sidebar flows.
- `media/` — Extension icons and Marketplace screenshots.
- `scripts/macos-notifier/` & `vendor/mac.noindex/` — Source/build script and prebuilt universal (`arm64` + `x86_64`) macOS notification helper (`AgyCodeNotifier.app`).

## Commit Convention

This repository follows [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>: <short imperative description>
```

Allowed types:
- `feat` — new feature
- `fix` — bug fix
- `docs` — documentation changes
- `refactor` — code change without new features or bug fixes
- `test` — adding or updating tests
- `ci` — GitHub Actions and release workflow changes
- `chore` — dependencies, build config, and maintenance

Keep the subject line concise, lowercase after the colon, and without a trailing period.

## Local Verification

Install dependencies and run these checks before opening a pull request:

```bash
npm install
npm run typecheck
npm test
npm run build
npm run test:e2e
```

Run `npm run package` to build a local `.vsix` bundle.
