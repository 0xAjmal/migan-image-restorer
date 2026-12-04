# MI-GAN Image Restorer

A local-first browser application for general image inpainting with MI-GAN and ONNX Runtime Web.

## Features
- React + TypeScript + Vite.
- MI-GAN ONNX pipeline loaded from Hugging Face on first inference (~28 MB).
- WebGPU execution provider with WASM fallback option.
- Brush-based free-form repair mask.
- Original image dimensions retained for input and output.
- PNG export.
- Image processing occurs in the browser; no application server receives the image.

## Run locally

Requirements: Node.js 20+ recommended.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite. Internet access is required the first time to fetch the ONNX model and runtime assets.

Production build:

```bash
npm run build
npm run preview
```

## Model and mask contract

Model: `edgetools/migan`, file `migan_pipeline_v2.onnx`.

- Input `image`: uint8 NCHW RGB `[1, 3, H, W]`
- Input `mask`: uint8 NCHW `[1, 1, H, W]`
- Output `result`: uint8 NCHW RGB `[1, 3, H, W]`
- Mask polarity: `0` means inpaint; `255` means preserve.

The pipeline supports arbitrary image dimensions and handles its internal crop/resize/composite steps. Output dimensions match input dimensions. The model's internal repair crop is 512 × 512, so output pixel dimensions should not be confused with native 4K/8K generative detail. For large images, inference memory and latency depend on browser, GPU, and image dimensions.

## Important limitations
- The current app exports PNG; source metadata, EXIF orientation tags, ICC profiles, and original file format are not preserved.
- Canvas image decoding may normalize orientation and color.
- Very large images can exceed browser memory/GPU limits. Try WASM or a smaller working copy if inference fails.
- The model produces plausible content; it cannot recover the exact hidden pixels.
- The app is a general-purpose inpainting demo for images you own or are authorized to edit. It is not designed to remove provenance marks or defeat authenticity signals.

## Credits and licensing
- MI-GAN: Picsart AI Research, *MI-GAN: A Simple Baseline for Image Inpainting on Mobile Devices*, ICCV 2023.
- ONNX pipeline hosted at `https://huggingface.co/edgetools/migan`.
- Review the model repository's MIT license and upstream model/weight notices before redistribution or commercial deployment.

## Next engineering steps
1. Add worker-based inference so long operations do not block the UI.
2. Add tiled high-resolution processing with overlap and seam blending, subject to model quality tests.
3. Preserve alpha, EXIF orientation, ICC profiles, and metadata where appropriate.
4. Add undo/redo and mask feathering.
5. Benchmark WebGPU and WASM across target devices and establish safe maximum dimensions.
