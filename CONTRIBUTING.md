# Contributing to ChunZen

Thanks for your interest in improving ChunZen. This guide covers local development, checks, and pull request expectations.

## Prerequisites

- Node.js 20 or later (the CI workflow runs on Node 20)
- VS Code 1.85.0 or later (for manually testing the extension with F5)
- Git

## Local Development

```bash
git clone https://github.com/itcuihao/chunzen.git
cd chunzen
npm install
npm run compile      # build extension, side panel and PDF viewer
npm run watch        # rebuild on change
```

Press `F5` in VS Code to launch the Extension Development Host and open a `.pdf` file to test changes.

### Useful Scripts

| Command | Purpose |
|---------|---------|
| `npm run compile` | Multi-target webpack build into `dist/` |
| `npm run package` | Production build |
| `npm run typecheck` | TypeScript type check (`tsc --noEmit`) |
| `npm run lint` | ESLint over `src/` (must stay at 0 errors, 0 warnings) |
| `npm test` | Unit tests and page-layout snapshots (no VS Code required) |
| `UPDATE_SNAPSHOTS=1 npm test` | Regenerate page-layout snapshots after an intentional layout change |

The test suite runs on Node's native test runner and TypeScript stripping, so `npm test` does not require the VS Code runtime. Review snapshot diffs carefully before committing regenerated snapshots.

## Before Opening a Pull Request

1. Keep changes focused and minimal; avoid unrelated refactors.
2. Run `npm run typecheck`, `npm run lint`, and `npm test` locally and make sure all pass.
3. Add or update tests for behavior changes. Pure logic belongs in modules without a `vscode` import so it can be unit tested.
4. Never commit API keys, real PDFs under `pdf/`, build artifacts (`dist/`, `out/`), or `node_modules/`.
5. Update `README.md` / `README.zh-CN.md` or `CHANGELOG.md` when user-facing behavior or settings change.

## Commit Messages

Use short, imperative subject lines, optionally prefixed with a type:

- `feat:` new user-facing capability
- `fix:` bug fix
- `perf:` performance improvement
- `refactor:` internal restructuring without behavior change
- `test:` test-only changes
- `docs:` documentation changes
- `chore:` maintenance, release or build changes

Keep each commit self-contained and explain the "why" in the body when it is not obvious.

## Pull Request Guidelines

- Describe the problem and the approach, and link related issues.
- Include screenshots or a short recording for UI changes.
- Confirm that `npm run typecheck`, `npm run lint`, and `npm test` pass; CI runs the same checks on every pull request.
- Note any privacy or network-behavior impact explicitly: API keys must only ever be sent to the Base URL the user configured, and no provider address may be hard-coded as a fallback.

## Reporting Bugs and Requesting Features

Use the issue templates in `.github/ISSUE_TEMPLATE/`. For security-sensitive reports (for example, a key being sent to an unexpected host), please avoid posting secrets in the issue text.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
