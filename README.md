# Kroma Studio

A local-first browser image editor, restoration suite, and on-device AI studio powered by ONNX Runtime Web (WebGPU & WASM). All image editing and model inference run entirely in your browser — no images are uploaded to any server.

## Workspaces

1. **Restore**: Brush (size, hardness, opacity), Eraser, Box, Lasso, Smart Selection (MobileSAM click-to-select), Crop, Invert/All/Clear/Show-Hide, Save/Load mask PNG, dirty-rect redraw, 100-step checkpointed mask history, connected-ROI clustering, edge feathering (`0–16px`), and WebGPU/WASM worker inference (MI-GAN).
2. **Edit**: Resize (exact px, physical units, print presets, DPI metadata, aspect lock, fit/fill/stretch), Rotate (`90° / 180° / 270°` + custom straighten angle), Flip H/V, Perspective warp (Web Worker offloaded with 2D affine fast path), Basic Color & Tone (including Clarity and Dehaze), editable Curves, HSL, 3D `.cube` LUTs, in-place Local Mask tools (brush, gradients, feather), Text, Image Overlay, Annotate & Redact (with Shift-constrain and live export/undo guards), Frame/Border, Named Checkpoints with pin protection & version comparison, and unified Undo/Redo history.
3. **Outpaint (`expand`)**: Expand canvas borders independently (`Left / Right / Top / Bottom`), `3×3` anchor grid, fill modes (`Edge Extend`, `Solid Color`, `Transparent`), automatic border masking, and **LaMa 512 FP16** structural outpainting (with MI-GAN fallback).
4. **Enhance**: **Sharpen (CPU, No Grain)**, **Sharpen + Grain (CPU, Non-AI)** with mask-only option, **AI Denoise (RealPLKSR)**, **Face Restoration (YuNet + GFPGAN 1.4 W8)**, **AI Photo Colorizer (DDColor Tiny INT8)**, **Depth-guided Lens Blur (Depth Anything V2 Small Q4F16)**, and **2× / 4× AI Upscale (SPAN / 4xPurePhoto-Span)** with tiled inference, source alpha preservation, and `64 MP` memory guard.
5. **Cutout**: One-click on-device background removal (ORMBG), live **Backdrop Preview** (Transparent, White, Black, Custom color), **Edge Refinement** (feather, alpha threshold, cached distance field), **Touch-up Brush** (Keep / Remove), in-editor canvas size presets with native output compositing, Before/After comparison, and undoable commit.
6. **Generate**: On-device 512×512 text-to-image studio powered by **MiniT2I-B-16-MF (Default · ~314 MB · MIT, 4-step MeanFlow, FLAN-T5-Large)** with **DreamLite2-mobile (HQ Backup · ~727 MB · Non-Commercial `CC BY-NC 4.0`, real-data GPTQ Q4 Qwen3.5-0.8B `bs=32` + 0.39B hybrid DiT `bs=16` + TAEF2 FP16, English only)**, style presets, auto-random / locked seed, variation batching (`1 / 2 / 4`), in-session history strip, inline canvas handoff toolbar, and PNG metadata embedding.
7. **Batch**: Bounded-concurrency `createImageBitmap` import decoding, reusable batch presets, inline selection checkboxes, status filters, bulk remove with undo, naming templates & ZIP subfolder builder, and batch export (including AVIF).
8. **Collage**: Dedicated multi-image collage layout workspace.

**Export Modal (Top-Right)**: PNG, JPEG, WebP, and **AVIF** (native `canvas.toBlob("image/avif")` when supported, with lazy `@jsquash/avif` WASM worker fallback); social/display & print presets with physical units and DPI metadata; exact dimensions + aspect lock + fit/fill/stretch; quality slider; transparency/background color; custom filename; live estimated file size; and automatic target file size fitting (`500 KB`, `1 MB`, `2 MB`).

## Supported Formats

- **Import**: PNG, JPEG, WebP, BMP, **TIFF** (lazy `utif2` Web Worker decoder), **Camera RAW** (`CR2`, `NEF`, `ARW`, `DNG`, etc. via lazy `libraw-wasm` Web Worker decoder), and **SVG** (sanitized via `src/utils/svgSanitizer.ts`).
- **Export**: PNG, JPEG, WebP, **AVIF** (native or lazy `@jsquash/avif` WASM worker), ZIP archives, and `.kroma` project archives.
- **LUTs**: `.cube` 3D LUT stream parser with size/row limits.

## AI Models & First-Run Downloads

Kroma Studio uses **15 pinned, SHA-256-verified ONNX models** defined in [`src/models/manifest.json`](./src/models/manifest.json) plus **MiniT2I-B-16-MF** (`src/utils/minit2iConfig.ts`) and **DreamLite2-mobile v2** external weights/tokenizer (`src/utils/dreamlite2Config.ts`). Models are **not** bundled in git; they are downloaded on demand on first use (or pre-fetched for self-hosting via `npm run fetch-models`) and cached in the browser Cache API (`migan-model-v2`).

| Key | Name | Approx. Size | Source File |
|---|---|---|---|
| `migan` | Fast Object Removal (MI-GAN) | ~27 MB | `migan_pipeline_v2.onnx` |
| `lama` | HQ Outpaint & Large Fill (LaMa 512 FP16) | ~102 MB | `lama_512_fp16.onnx` |
| `span2x` | 2× AI Upscaler (SPAN) | ~1.6 MB | `2x-spanx2-ch48.onnx` |
| `span4x` | 4× AI Upscaler (4xPurePhoto-Span) | ~1.6 MB | `4xPurePhoto-Span.onnx` |
| `cutout` | Background Cutout (ORMBG) | ~42 MB | `ormbg_quantized.onnx` |
| `denoise` | AI Denoise (RealPLKSR) | ~28.5 MB | `1xDeNoise_realplksr_otf_fp32.onnx` |
| `faceDetect` | Face Detection (YuNet) | ~0.2 MB | `face_detection_yunet_2023mar.onnx` |
| `faceRestore` | Face Restoration (GFPGAN 1.4 W8) | ~84 MB | `gfpgan_1.4_w8.onnx` |
| `samEncoder` | Smart Selection Encoder (MobileSAM) | ~13.5 MB | `mobilesam_vision_encoder_quantized.onnx` |
| `samDecoder` | Smart Selection Decoder (MobileSAM) | ~4.5 MB | `mobilesam_prompt_decoder_quantized.onnx` |
| `colorize` | AI Photo Colorizer (DDColor Tiny INT8) | ~64 MB | `ddcolor_tiny_512_int8.onnx` |
| `depth` | Depth Estimation (Depth Anything V2 Small Q4F16) | ~18 MB | `depth_anything_v2_small_q4f16.onnx` |
| `dl2TextEncoder` | DreamLite2 Text Encoder Graph (Qwen3.5-0.8B GPTQ Q4) | ~5.9 MB | `text_encoder.onnx` |
| `dl2Transformer` | DreamLite2 Generator Graph (0.39B DiT GPTQ Q4) | ~2.1 MB | `transformer.onnx` |
| `dl2VaeDecoder` | DreamLite2 Decoder (TAEF2 FP16) | ~2.7 MB | `taef2_decoder_fp16.onnx` |

**Generator bundles (downloaded lazily on first Generate run):**
- **MiniT2I-B-16-MF (Default · MIT · ~314.0 MB):** `minit2i.onnx` (~2.3 MB) + `minit2i.onnx.data` (~310.5 MB) + `vocab.json` (~1.1 MB) from `cfahlgren1/MiniT2I-B-16-MF-compact-webgpu-int8`.
- **DreamLite2-mobile (HQ Backup · Non-Commercial `CC BY-NC 4.0` · ~726.5 MB):** `text_encoder.onnx` (~5.9 MB) + `text_encoder.onnx.data` (~401.5 MB) + `transformer.onnx` (~2.1 MB) + `transformer.onnx.data` (~310.6 MB) + `taef2_decoder_fp16.onnx` (~2.7 MB) + `tokenizer.json` (~3.8 MB) from `ajmalpy575/dreamlite2-mobile-webgpu-onnx`.

**Network requirement**: Internet access (or self-hosted `public/models/` via `npm run fetch-models`) is required only once per model to download and verify its SHA-256 digest. After caching, inference runs offline in the browser.

## Browser & WebGPU Requirements

- **Recommended**: Recent Chromium-based browser (Chrome/Edge) with **WebGPU** enabled for hardware-accelerated ONNX inference (especially Generate: MiniT2I ~314 MB, DreamLite2-mobile ~727 MB).
- **Fallback**: Automatic fallback to single-/multi-threaded **WASM** (`onnxruntime-web`) when WebGPU is unavailable or initialization fails. Multi-threaded WASM requires cross-origin isolation (`COOP`/`COEP` headers).
- **Troubleshooting**:
  - Clear corrupted or outdated cached models from the **Model Cache** popover in the app header (or clear site storage for `migan-model-v2`).
  - Large images are capped at `64 MP` (`MAX_SOURCE_PIXELS`) to prevent browser/worker OOM crashes.

## Run Locally & Verification Gates

Requirements: Node.js 22 recommended (`.nvmrc`); `package.json` declares `^20.19.0 || >=22.12.0`.

```bash
npm ci
npm run dev          # binds to 127.0.0.1
npm run check:css    # CSS brace-balance check on src/style.css
npm run check:contrast # design tokens, raw hex check, WCAG contrast
npm test             # full Vitest suite
npm run build        # sync-ort + tsc -b + vite build
npm run preview      # serves dist/ on 127.0.0.1
```

Additional commands:
- `npm run audit` — runs `npm audit --audit-level=high`
- `npm run benchmark:smoke` — deterministic Node 22 benchmark smoke check (`perf` & `preview`)
- `npm run benchmark` — full local wall-clock latency benchmarks
- `npm run fetch-models` — downloads and SHA-256-verifies all 15 manifest models into `public/models/` for same-origin hosting

To expose `dev` or `preview` on your local network, pass `-- --host 0.0.0.0`.

## Privacy & Limitations

- All editing, decoding, and AI inference happen locally in your browser; no user images are uploaded.
- Only pinned, SHA-256-verified model files and auxiliary assets are fetched from Hugging Face (or same-origin `public/models/`).
- Standard canvas exports strip original EXIF/GPS/camera metadata by default; generated MiniT2I / DreamLite2 PNGs embed generation metadata optionally.
- MI-GAN's and LaMa's internal repair crops are `512 × 512`; large outpaint expansions may show limited scene continuation.
- DreamLite2-mobile v2 is licensed **`CC BY-NC 4.0` (non-commercial)** and English-only; MiniT2I-B-16-MF (default) is **MIT**.
- See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for dependency and model licensing notices (including `libraw-wasm` / `LibRaw`).
