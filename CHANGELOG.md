# Changelog

All notable changes are documented from verified repository history (`git log` and merged GitHub PRs). No git tags exist yet, so entries are grouped under `[Unreleased]`.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed
- **2027-01-02** — Upgraded **`DreamLite2-mobile`** (`ajmalpy575/dreamlite2-mobile-webgpu-onnx` @ `7696423b40c88f18f19a224c59c077107deabc0e`, `CC BY-NC 4.0`, `726.55 MB` T2I, `-71.6%` vs BF16) to real-data GPTQ Q4 (`TE bs=32` + `DiT bs=16` calibrated on 32 real `Qwen3.5` embeddings × 4 steps, 1D `zero_points` built-in):
  - Official 3-prompt comparison (identical CPU noise): mean `PSNR` `15.98 → 18.58 dB`, `MAE` `28.79 → 20.77/255`, `CLIP Img Cos` `0.9203 → 0.9658` (woman portrait `0.9189 → 0.9810`, dragon `0.9793 → 0.9839`, corgi astronaut `0.8626 → 0.9324`).
  - 12-prompt hard eval: `CLIPScore` `35.37 → 35.87` (BF16 = `35.75`), `CLIP Img Cos` `0.9674 → 0.9801`.
  - DiT `corgi s0 (t=1000)` ORT `cos` `0.8800 → 0.95622`, `s2 (t=485)` `0.99710`; TE `"a corgi astronaut"` ORT `cos` `0.96816 → 0.98579`.

### Fixed
- **2027-01-01** — Fixed DreamLite2-mobile v2 WebGPU runtime failures:
  - Patched `transformer.onnx` on Hugging Face (`ajmalpy575/dreamlite2-mobile-webgpu-onnx` @ `3cd5bd7e06955259797151b819f309e4fe2b2f29`, `sha256: b5b45243b4cfcb837f09162b8ccfbfc0f0622d57daa3c0ef9a96319281eff62b`, `2,062,728 B`) by flattening all 200 `MatMulNBits` `zero_points` initializers from 2D (`[1152, 18]`, `[2880, 18]`, `[1152, 45]`) to 1D (`[20736]`, `[51840]`), fixing `onnxruntime-web` WebGPU `ShapeUtil.convertShape` throwing `cannot convert shape` on trailing dims not divisible by 4 (verified `max_diff = 0.0` on ORT CPU, zero changes to `transformer.onnx.data`).
  - Added automatic per-stage runtime WebGPU → WASM fallback (`runWithWebGpuFallback`) in `src/worker/generateWorker.ts` for DreamLite2 text encoder, DiT, and TAEF2 decoder so intermittent WebGPU kernel errors (e.g. `[Pow] /lm/layers.0/input_layernorm/Pow` `no GPU data for input: 2674`) recover transparently on WASM without aborting generation or forcing unaffected stages off WebGPU.

### Added
- **2027-01-01** — Replaced `Nitro-E` completely with **`DreamLite2-mobile v2` (`ajmalpy575/dreamlite2-mobile-webgpu-onnx` @ `9f03e52358a5beb808a5529f3dc0a5ce48f65e12`, `CC BY-NC 4.0`, ~655.7 MB)** as the higher-quality backup generator alongside **`MiniT2I-B-16-MF`** (MIT default, ~314.0 MB):
  - Pure-TypeScript `QwenBpeTokenizer` (`src/utils/qwenBpeTokenizer.ts`) reading the English-pruned 123,119-row Qwen3.5 BPE `tokenizer.json`.
  - GPTQ 4-bit `Qwen3.5-0.8B` text encoder (`chunk_size=8` GDN fix, `prompt_cos = 0.98676`) + GPTQ 4-bit `0.39B` hybrid DiT (`graphOptimizationLevel: "basic"`, `rmse = 0.1447`) + `TAEF2` FP16 decoder (`PSNR = 89.1 dB`), achieving `CLIPScore = 35.37` vs `35.73` BF16 (`IMG_COS = 0.9674`).
  - Renamed `nitroWorker.ts` → `generateWorker.ts` and `nitroSampler.ts` → `generateSampler.ts`; removed `nitroConfig.ts` and `nitroLut.ts`.
- **`d6d91c6` (2026-12-29)** — Fixed 5 outpainting black-box bugs, added **LaMa 512 FP16** (`Apache-2.0`) as outpainter/large-area fill, and upgraded `span4x` (`4xPurePhoto-Span`), `faceRestore` (`GFPGAN 1.4 W8`), `colorize` (`DDColor Tiny INT8`), and `depth` (`Depth Anything V2 Small Q4F16`).
- **`953fe3e` (2026-12-27)** — Added **`MiniT2I-B-16-MF`** (`MIT`, ~314.0 MB, FLAN-T5-Large, 4-step MeanFlow) as the default text-to-image generator.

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
