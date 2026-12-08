# Contributing to Agy Code

Thanks for contributing to **Agy Code**!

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

Run these checks before opening a pull request:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```
