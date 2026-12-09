# Repository Guidelines

This project uses [Biome](https://biomejs.dev/) for unified linting and formatting, [Vitest](https://vitest.dev/) for unit tests, and TypeScript + Vite for production builds.

## Local Verification Commands

Run these commands from the repository root before opening or updating a pull request. The CI workflow in `.github/workflows/deploy.yml` runs the same checks on every pull request and push to `main`.

- **Format code**: `npm run format`
- **Check formatting only**: `npm run format:check`
- **Run linter (strict, fails on warnings)**: `npm run lint`
- **Run unified lint + format check (matches CI)**: `npm run check`
- **Run unit tests**: `npm test`
- **Type-check and build**: `npm run build`

## Guardrails

- Keep `biome.json` strict: do not disable standard Biome lint rules or mask errors/warnings to make code pass.
- Do not modify `tsconfig.json` compiler strictness settings (`strict`, `isolatedModules`) to bypass type checks.
- Generated and vendor directories (`node_modules/`, `dist/`, `public/ort/`, `public/models/`) are excluded from Biome checks in `biome.json`.
