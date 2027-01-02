# Repository Guidelines (AGENTS.md)

This document describes the local verification commands, CI parity gates, and testing conventions for `migan-image-restorer`.

## Runtime & Setup

- **Node.js**: Supported range is `^20.19.0 || >=22.12.0` (`engines.node` in `package.json`). `.github/workflows/deploy.yml` runs the `verify` job matrix on Node 20 and Node 22, while `.nvmrc` pins Node 22 for local development and release builds (`build` job in `.github/workflows/deploy.yml`).
- **Install dependencies**:
  ```bash
  npm ci
  ```

## Local & CI Verification Commands

Run these commands locally before opening or updating a pull request (listed in the order executed by the `verify` job in `.github/workflows/deploy.yml`):

- **Dependency vulnerability audit** (mandatory PR & `main` CI gate):
  ```bash
  npm run audit
  ```
  Runs `npm audit --audit-level=high` to block high or critical vulnerabilities.

  > Note: `npm run audit` requires npm registry network access and can fail in offline environments.

- **Unit tests** (mandatory PR & `main` CI gate):
  ```bash
  npm test
  ```
  Runs the full Vitest suite in parallel (`vitest run`).

- **CSS syntax & conflict-marker check** (mandatory PR & `main` CI gate):
  ```bash
  npm run check:css
  ```
  Runs `node scripts/check-css.mjs` to check `src/style.css` for merge conflict markers and balanced braces.

- **Pointer target-size audit** (mandatory PR & `main` CI gate):
  ```bash
  npm run check:target-size
  ```
  Runs `node scripts/check-target-size.mjs` to enforce 24px base and 28px coarse-pointer `--target-min-size` rules in `src/style.css`.

- **Design-token & WCAG contrast audit** (mandatory PR & `main` CI gate):
  ```bash
  npm run check:contrast
  ```
  Verifies CSS custom property resolution, zero raw hex color literals outside `:root`, and WCAG contrast ratios in `src/style.css`.

- **Typecheck & production build** (mandatory PR & `main` CI gate):
  ```bash
  npm run build
  ```
  Runs `prebuild` (`npm run sync-ort`), strict TypeScript compilation (`tsc -b`, including `src/**/*.test.ts`), and `vite build`.

- **Benchmark smoke check** (mandatory Node 22 PR & `main` CI gate):
  ```bash
  npm run benchmark:smoke
  ```
  Runs `scripts/benchmark-perf.mjs --smoke` and `scripts/benchmark-preview.mjs --smoke` on Node 22 using the shared `scripts/ts-loader.mjs` resolver hook with reduced single-pass inputs and deterministic functional invariants (skipping wall-clock thresholds). Requires Node 22 (`.github/workflows/deploy.yml` runs this step only on Node 22).

- **GitHub Pages `dist/` size budget** (mandatory `main` deploy CI gate in `.github/workflows/deploy.yml`):
  After `npm run fetch-models` and `npm run build`, the `build` job verifies that the uncompressed `dist/` directory is at most `950,000,000` bytes (950 MB, leaving a 50 MB margin below GitHub Pages' 1 GB limit). Models marked `"remoteOnly": true` in `src/models/manifest.json` (such as `minit2i` and `dreamlite2`) are skipped by `scripts/fetch-models.mjs` and fetched directly from Hugging Face at runtime.

- **Performance & latency benchmarks** (local verification, non-blocking in CI):
  ```bash
  npm run benchmark
  ```
  Executes `scripts/benchmark-perf.mjs` (50 ms cooperative-yield timer gaps, 150 ms mask selection/morph, 500 ms ROI clustering, and 1500 ms worker cancellation budgets) and `scripts/benchmark-preview.mjs` (4K and 64 MP preview proxy speedup and allocation budgets) on Node 22 with zero external dependencies.

  > Note: Full `npm run benchmark` is intentionally **not** a blocking CI gate on shared `ubuntu-latest` runners because multi-tenant CPU jitter introduces wall-clock flakes; `npm run benchmark:smoke` guards script imports and functional invariants in CI on Node 22.

## Testing Conventions

- **No raw wall-clock assertions in unit tests**: Do not assert raw `performance.now()` or `setInterval` wall-clock thresholds inside `src/**/*.test.ts`. Unit tests run in parallel under `npm test` and must remain deterministic under concurrent CPU load.
- **Test contracts deterministically**: Verify cooperative yielding by mocking `performance.now()` and spying on `globalThis.scheduler.yield`, verify algorithmic bounds (e.g. dirty-rect dimensions and ROI cluster counts/ordering), and verify cancellation ordering via deterministic event sequences.
- **Place wall-clock latency budgets in `scripts/`**: Add or update wall-clock latency thresholds in `scripts/benchmark-perf.mjs` (or `scripts/benchmark-preview.mjs`) and run `npm run benchmark` locally when modifying hot paths.
