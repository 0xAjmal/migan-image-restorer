# Kroma Studio

A local-first browser image editor, restoration suite, and on-device AI studio powered by ONNX Runtime Web (WebGPU & WASM). All image editing and model inference run entirely in your browser — no images are uploaded to any server.

## Workspaces

1. **Restore**: Brush (size, hardness, opacity), Eraser, Box, Lasso, Smart Selection (MobileSAM click-to-select), Crop, Invert/All/Clear/Show-Hide, Save/Load mask PNG, dirty-rect redraw, 100-step checkpointed mask history, connected-ROI clustering, edge feathering (`0–16px`), and WebGPU/WASM worker inference (MI-GAN).
2. **Edit**: Resize (exact px, physical units, print presets, DPI metadata, aspect lock, fit/fill/stretch), Rotate (`90° / 180° / 270°` + custom straighten angle), Flip H/V, Perspective warp (Web Worker offloaded with 2D affine fast path), Basic Color & Tone (including Clarity and Dehaze), editable Curves, HSL, 3D `.cube` LUTs, in-place Local Mask tools (brush, gradients, feather), Text, Image Overlay, Annotate & Redact (with Shift-constrain and live export/undo guards), Frame/Border, Named Checkpoints with pin protection & version comparison, and unified Undo/Redo history.
3. **Outpaint (`expand`)**: Expand canvas borders independently (`Left / Right / Top / Bottom`), `3×3` anchor grid, fill modes (`Edge Extend`, `Solid Color`, `Transparent`), automatic border masking, and MI-GAN border fill.
4. **Enhance**: **Sharpen (CPU, No Grain)**, **Sharpen + Grain (CPU, Non-AI)** with mask-only option, **AI Denoise (RealPLKSR)**, **Face Restoration (YuNet + CodeFormer)**, **AI Photo Colorizer (DDColor Tiny)**, **Depth-guided Lens Blur (Depth Anything V2 Small)**, and **2× / 4× AI Upscale (SPAN / ClearReality)** with tiled inference, source alpha preservation, and `64 MP` memory guard.
5. **Cutout**: One-click on-device background removal (ORMBG), live **Backdrop Preview** (Transparent, White, Black, Custom color), **Edge Refinement** (feather, alpha threshold, cached distance field), **Touch-up Brush** (Keep / Remove), in-editor canvas size presets with native output compositing, Before/After comparison, and undoable commit.
6. **Generate**: On-device text-to-image studio powered by **Nitro-E 512px (Q4 DiT + DC-AE MP16)** with a 6-template BoPTW SVD-512 LUT prompt encoder, style presets, configurable sampling steps (`4 / 6 / 8`), auto-random / locked seed, variation batching (`1 / 2 / 4`), in-session history strip, inline canvas handoff toolbar, prompt feedback, and PNG metadata embedding.
7. **Batch**: Bounded-concurrency `createImageBitmap` import decoding, reusable batch presets, inline selection checkboxes, status filters, bulk remove with undo, naming templates & ZIP subfolder builder, and batch export (including AVIF).
8. **Collage**: Dedicated multi-image collage layout workspace.

**Export Modal (Top-Right)**: PNG, JPEG, WebP, and **AVIF** (native `canvas.toBlob("image/avif")` when supported, with lazy `@jsquash/avif` WASM worker fallback); social/display & print presets with physical units and DPI metadata; exact dimensions + aspect lock + fit/fill/stretch; quality slider; transparency/background color; custom filename; live estimated file size; and automatic target file size fitting (`500 KB`, `1 MB`, `2 MB`).

## Supported Formats

- **Import**: PNG, JPEG, WebP, BMP, **TIFF** (lazy `utif2` Web Worker decoder), **Camera RAW** (`CR2`, `NEF`, `ARW`, `DNG`, etc. via lazy `libraw-wasm` Web Worker decoder), and **SVG** (sanitized via `src/utils/svgSanitizer.ts`).
- **Export**: PNG, JPEG, WebP, **AVIF** (native or lazy `@jsquash/avif` WASM worker), ZIP archives, and `.kroma` project archives.
- **LUTs**: `.cube` 3D LUT stream parser with size/row limits.

## AI Models & First-Run Downloads

Kroma Studio uses **13 pinned, SHA-256-verified ONNX models** defined in [`src/models/manifest.json`](./src/models/manifest.json) plus **3 pinned Nitro-E auxiliary assets** (`src/utils/nitroConfig.ts`). Models are **not** bundled in git; they are downloaded on demand on first use (or pre-fetched for self-hosting via `npm run fetch-models`) and cached in the browser Cache API (`migan-model-v2`).

| Key | Name | Approx. Size | Source File |
|---|---|---|---|
| `migan` | Object Removal & Fill (MI-GAN) | ~28 MB | `migan_pipeline_v2.onnx` |
| `span2x` | 2× AI Upscaler (SPAN) | ~1.6 MB | `2x-spanx2-ch48.onnx` |
| `span4x` | 4× AI Upscaler (ClearReality SPAN) | ~1.6 MB | `4x-ClearRealityV1-fp32-opset17.onnx` |
| `cutout` | Background Cutout (ORMBG) | ~42 MB | `ormbg_quantized.onnx` |
| `denoise` | AI Denoise (RealPLKSR) | ~28.5 MB | `1xDeNoise_realplksr_otf_fp32.onnx` |
| `faceDetect` | Face Detection (YuNet) | ~0.2 MB | `face_detection_yunet_2023mar.onnx` |
| `faceRestore` | Face Restoration (CodeFormer) | ~180 MB | `CodeFormerFP16.onnx` |
| `samEncoder` | Smart Selection Encoder (MobileSAM) | ~13.5 MB | `mobilesam_vision_encoder_quantized.onnx` |
| `samDecoder` | Smart Selection Decoder (MobileSAM) | ~4.5 MB | `mobilesam_prompt_decoder_quantized.onnx` |
| `colorize` | AI Photo Colorizer (DDColor Tiny) | ~129 MB | `ddcolor_tiny.onnx` |
| `depth` | Depth Estimation (Depth Anything V2 Small) | ~26 MB | `depth_anything_v2_small_quantized.onnx` |
| `nitroDit` | Nitro-E Text-to-Image DiT (Q4) | ~258 MB | `nitro_e_dit_q4.onnx` |
| `nitroVae` | Nitro-E DC-AE Decoder (MP16) | ~319 MB | `dcae_decoder_mp16.onnx` |

**Nitro-E auxiliary assets** (`src/utils/nitroConfig.ts`, ~27.9 MB combined):
- `nitro_e_lut_boptw_svd512_i8.bin` (~10.5 MB) — BoPTW SVD-512 LUT
- `nitro_e_lut_boptw_vocab.json` (~208 KB) — BoPTW vocabulary
- `llama32_tokenizer.json` (~17.2 MB) — Llama-3.2 tokenizer

**Network requirement**: Internet access (or self-hosted `public/models/` via `npm run fetch-models`) is required only once per model to download and verify its SHA-256 digest. After caching, inference runs offline in the browser.

## Browser & WebGPU Requirements

- **Recommended**: Recent Chromium-based browser (Chrome/Edge) with **WebGPU** enabled for hardware-accelerated ONNX inference (especially Nitro-E Generate, which downloads ~605 MB total across model + auxiliary assets).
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
- `npm run fetch-models` — downloads and SHA-256-verifies all 13 models into `public/models/` for same-origin hosting

To expose `dev` or `preview` on your local network, pass `-- --host 0.0.0.0`.

## Privacy & Limitations

- All editing, decoding, and AI inference happen locally in your browser; no user images are uploaded.
- Only pinned, SHA-256-verified model files and auxiliary assets are fetched from Hugging Face (or same-origin `public/models/`).
- Standard canvas exports strip original EXIF/GPS/camera metadata by default; generated Nitro-E PNGs embed generation metadata optionally.
- MI-GAN's internal repair crop is `512 × 512`; large outpaint expansions may show limited scene continuation.
- See [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for dependency and model licensing notices (including `libraw-wasm` / `LibRaw`).
