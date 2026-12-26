# Changelog

All notable changes are documented from verified repository history (`git log` and merged GitHub PRs). No git tags exist yet, so entries are grouped under `[Unreleased]`.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security & Hardening
- **`16cfc31` (2026-12-27)** — Comprehensive audit fixes:
  - Hardened `src/utils/svgSanitizer.ts` (`math` forbidden element, `by` URL attribute, CSS escape decoding in `sanitizeCssText`, slash-delimited `on*` and unquoted `style=` fallback handling) with regression tests.
  - Added SHA-256 `verifyIntegrity` checks and mismatch eviction in `nitroWorker.ts` `loadCachedVocabsOnly`.
  - Enforced `maxPixels` in `src/worker/tiffDecoderWorker.ts` even when `maxDim` is set, preventing oversized full-RGBA allocations before downscaling.
  - Excluded `libraw` WASM/JS from eager Service Worker precaching in `vite.config.ts`.
  - Added `scripts/check-css.mjs`, `npm run check:css`, and CI enforcement in `.github/workflows/deploy.yml`.
- **#221 (2026-12-26)** — Hardened XMP GPS scrubbing and filtered PNG text chunks.
- **#219 (2026-12-26)** — Enforced manifest and base64 size bounds on `.kroma` import.
- **#217 (2026-12-26)** — Scanned full JPEG headers and failed closed on unrecognized archive images.

### Added
- **#236 (2026-12-27)** — Lazy Web Worker decoders for Camera RAW (`libraw-wasm`), TIFF (`utif2`), and SVG.
- **#247 (2026-12-27)** — Inline canvas handoff toolbar with direct tab routing and clipboard copy.
- **#233 (2026-12-27)** — Edit Image Overlay tool and dedicated **Collage** workspace.
- **#252 (2026-12-27)** — **AVIF** export with native `canvas.toBlob` encoding and lazy `@jsquash/avif` WASM worker fallback.
- **#253 (2026-12-27)** — Cutout in-editor canvas size presets and native output compositing.
- **#251 (2026-12-26)** — Variation batching (`1 / 2 / 4`) and in-session history strip in **Generate** workspace.
- **#250 (2026-12-26)** — Crop overlay guide selector and Lightroom `O`/`X` shortcuts.
- **#249 (2026-12-26)** — Presence Clarity and Dehaze sliders in Basic Color & Tone.
- **#248 (2026-12-26)** — Editable numeric inputs replacing static Curves coordinates.
- **#246 (2026-12-26)** — Inline batch selection checkboxes, status filters, and bulk remove with undo.
- **#245 (2026-12-26)** — Auto-random / locked seed, prompt feedback, shortcuts, and PNG metadata in **Generate**.
- **#244 (2026-12-26)** — Shift-constrain geometry helpers for Annotate and Redact.
- **#243 (2026-12-26)** — Global backslash shortcut for Before/After comparison.
- **#242 (2026-12-26)** — Inline Open from URL form in `EmptyCanvasDropzone`.
- **#235 (2026-12-26)** — In-place local mask tools with brush, gradients, and feather in **Edit**.
- **#234 (2026-12-26)** — Dedicated depth-guided Lens Blur mode in **Enhance**.
- **#232 (2026-12-26)** — Named checkpoints, pin protection, and version comparison.
- **#231 (2026-12-26)** — Inline physical units, print presets, and DPI metadata in export modal.
- **#229 (2026-12-26)** — Integrated Annotate and Redact into live export, undo, guards, and retry.
- **#224 (2026-12-26)** — Geometry draft guardrails, mode isolation, keyboard preview, and live export.
- **#220 (2026-12-26)** — Inline naming template and ZIP subfolder builder in Batch Export Settings.
- **`f664037` (2026-12-26)** — Upgraded Nitro-E to BoPTW 6-template SVD-512 LUT with style presets, configurable steps, and seed lock.

### Changed & Performance
- **`16cfc31` (2026-12-27)** — Added sticky WebGPU-to-WASM fallback flag in `nitroWorker.ts`, guarded `buildFlowMatchSchedule(NaN)`, added `"generate"` to `VALID_WORKSPACES` and SEO metadata, hid Undo/Redo on Generate tab, fixed uncommitted color modal tab label, and made the Generate grid toggle label dynamic (`1×2 Grid` / `2×2 Grid`).
- **`6a5c673` (2026-12-27)** — Fixed unclosed CSS blocks affecting Generate/Overlay/Collage styles and hid `RecentProjectsStrip`.
- **#237 (2026-12-26)** — Added 2D affine fast path and Web Worker offload for geometry warps.
- **#228 (2026-12-26)** — Reused RGBA blur buffers with reciprocal math and preview caching in Cutout.
- **#227 (2026-12-26)** — Cached cutout outline 2D distance field and alpha mask.
- **#226 (2026-12-26)** — Added viewport proxy preview and per-region redaction bounds.
- **#225 (2026-12-26)** — Cached morphological response map in `maskWorker` and routed defect scans to worker.
- **#223 (2026-12-26)** — Stream-parsed `.cube` LUTs and optimized Base64 encoding.
- **#222 (2026-12-26)** — Wrote `Content-Length` on cache put and updated Model Cache popover state incrementally.
- **#218 (2026-12-26)** — Parallelized batch import decoding with bounded concurrency and `createImageBitmap`.
- **#240 / #239 / #238 (2026-12-26)** — Bumped `actions/upload-pages-artifact` (`5.0.0 → 5.0.1`), `@types/react` (`19.3.3 → 19.3.4`), and `vite` (`8.4.2 → 8.4.3`).
