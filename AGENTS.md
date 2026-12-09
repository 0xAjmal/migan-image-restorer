# Contributor & Agent Guidelines

## Local Setup

Run `npm install` after cloning the repository. The `prepare` script in `package.json` automatically configures Husky so the `.husky/pre-commit` hook is active without manual setup.

## Local Verification Commands (CI Parity)

Run these commands locally before pushing to match the checks executed in `.github/workflows/deploy.yml`:

```bash
npm run typecheck
npm test
npm run build
```

- `npm run typecheck` runs `tsc -b` using `tsconfig.json` (do not pass individual file paths to `tsc -b`, as TypeScript ignores `tsconfig.json` when given file arguments).
- `npm test` runs the full Vitest suite (`vitest run`).
- `npm run build` runs `prebuild` (`sync-ort`), `tsc -b`, and `vite build`.

## Pre-Commit Guardrails

- Staging changes under `src/**/*.{ts,tsx}` triggers `lint-staged` via `.husky/pre-commit`, running `npm run typecheck` and `npx vitest related --run` on the staged files.
- Documentation-only commits (such as `README.md` or `AGENTS.md`) skip TypeScript and Vitest checks.
- **Never bypass Git hooks** with `--no-verify` (e.g., `git commit --no-verify`).
- **Never weaken `tsconfig.json`** (keep `"strict": true`) or disable tests to make checks pass.
