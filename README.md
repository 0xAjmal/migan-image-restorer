# Kroma Studio

A local-first browser image editor and AI restoration studio powered by MI-GAN, SPAN, and ONNX Runtime Web.

## Workspaces
1. **Restore**: Brush (size, hardness, opacity), Eraser, Box, Lasso, Crop, Invert/All/Clear/Show-Hide, Save/Load mask PNG, dirty-rect redraw, 100-step checkpointed mask history, connected-ROI clustering, edge feathering (`0–16px`), and WebGPU/WASM worker inference.
2. **Edit**: Resize (exact px, aspect lock, fit/fill/stretch), Rotate (`90° / 180° / 270°` + custom straighten angle), Flip H/V, Color & Tone adjustments (Brightness, Contrast, Saturation, Exposure, Temperature, Tint, Grayscale, Vignette, Blur, Pixelate, with optional mask-only mode), Text overlay, Frame/Border, and unified **Undo/Redo edit** history.
3. **Outpaint**: Expand canvas borders independently (`Left / Right / Top / Bottom`), `3×3` anchor grid, fill modes (`Edge Extend`, `Solid Color`, `Transparent`), automatic border masking, and MI-GAN border fill.
4. **Enhance**: **Sharpen (CPU, No Grain)**, **Sharpen + Grain (CPU, Non-AI)** with mask-only option, plus **2× AI Upscale (SPAN)** and **4× AI Upscale (ClearReality)** with tiled inference, source alpha preservation, and `64 MP` memory guard.
5. **Cutout**: One-click on-device ONNX background removal (ORMBG), live **Backdrop Preview** (Transparent, White, Black, Custom color), **Edge Refinement** (Edge feather `0–20px`, Alpha threshold `0–100%`), **Touch-up Brush** (Keep / Remove), Before/After comparison, and undoable commit to edit history.
6. **Export (Top-Right)**: PNG, JPEG, WebP; social/display presets (`1080×1080`, `1920×1080`, `3840×2160`, etc.); exact dimensions + aspect lock + fit/fill/stretch; quality slider; transparency/background color; custom filename; live estimated file size; and automatic **Target file size** fitting (`500 KB`, `1 MB`, `2 MB`) for JPEG/WebP.

## Run locally

Requirements: Node.js 20.19+ or 22.12+ (Node 22 recommended).

```bash
npm install
npm test
npm run build
npm run preview
```

By default, `npm run dev` and `npm run preview` bind to `127.0.0.1` (loopback). To expose the server on your local network when needed, pass `-- --host 0.0.0.0` (for example, `npm run preview -- --host 0.0.0.0`).

## Privacy & Limitations
- All image editing and AI inference run locally in your browser; no images are uploaded to any server.
- Pinned, SHA-256-verified `.onnx` models are downloaded once and cached in the browser Cache API.
- Browser canvas export does not preserve EXIF orientation tags, camera metadata, or ICC profiles.
- MI-GAN's internal repair crop is `512 × 512`; large outpaint expansions may have limited scene continuation.
