# MI-GAN Image Restorer

A local-first browser application (PWA) for image inpainting and enhancement with MI-GAN, SPAN, and ONNX Runtime Web.

## Features
- **Local Web Worker inference**: `onnxruntime-web` runs off the main thread with automatic WebGPU adapter detection, WASM fallback, explicit tensor/session disposal, request IDs, and cancellation.
- **Clustered ROI processing**: Connected-component detection splits distant mask regions into independent ROIs with contextual padding, configurable ROI budget (`1024px` / `2048px` / `4096px`), and soft edge feathering (`0–16px`).
- **Precision mask & document editor**:
  - Brush (with size, hardness, opacity), Eraser, Box, Lasso, and reversible Crop.
  - Dirty-rectangle overlay redraw, incremental bounds, 100-step checkpointed vector mask history, and unified document edit undo/redo.
  - Invert, Select All, Clear, Show/Hide mask, Save/Load mask PNG.
  - Zoom toward cursor (`25%–600%`), `1:1` actual pixel inspection, `Fit`, Space+drag pan, and synchronized Before/After comparison slider.
- **Enhancement & Export**:
  - **Sharpen + Grain (CPU, Non-AI)** with optional mask-only mode.
  - **2× AI Upscale (SPAN)** and **4× AI Upscale (ClearReality)** with tiled inference, output-pixel memory guard (`64 MP`), and contract validation.
  - Export to **PNG**, **JPEG** (with quality slider), or **WebP**, with `1× / 0.5× / 0.25×` scaling, alpha preservation (PNG/WebP), and estimated file size.
- **Offline PWA & Verified Models**: Pinned ONNX models are SHA-256 verified, cached on disk via Cache API, and served from same-origin `./models/` on GitHub Pages (with pinned Hugging Face fallback).

## Run locally

Requirements: Node.js 20+ recommended.

```bash
npm install
npm test
npm run dev
```

Production build:

```bash
npm run build
npm run preview
```

## Privacy & Network Behavior
- **Images stay on your device**: No image data is uploaded to any application server.
- **Model downloads**: On first use, the browser downloads the pinned, SHA-256-verified `.onnx` model(s) from the app's `./models/` directory (on GitHub Pages) or Hugging Face, then caches them locally in the browser Cache API. Once cached, the PWA shell and models work offline.

## Important limitations
- **Metadata**: Browser canvas export does not preserve EXIF orientation tags, ICC color profiles, or camera metadata.
- **Large images**: Source images above `64 MP` and upscaled outputs above `64 MP` are blocked to protect browser memory.
- **Model scope**: MI-GAN's internal repair crop is `512 × 512`; generated pixels are plausible estimates, not recovered original pixels.

## Credits and licensing
- MI-GAN: Picsart AI Research, *MI-GAN: A Simple Baseline for Image Inpainting on Mobile Devices*, ICCV 2023 (`edgetools/migan`).
- SPAN upscalers: `huggingworld/onnx-image-models` (`2x-spanx2-ch48.onnx`, `4x-ClearRealityV1-fp32-opset17.onnx`).
