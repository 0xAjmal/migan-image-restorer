# Third-Party Notices

> **Repository License Notice:** This repository (`migan-image-restorer` / Kroma Studio) currently has **no root `LICENSE` file**. The repository owner must decide and add a project license before public redistribution.

## Runtime & Bundled Dependencies (`package.json` / `package-lock.json`)

| Package | Version (Locked) | Declared License | Notes |
|---|---|---|---|
| `@fontsource/dm-mono` | `5.3.1` | `OFL-1.1` | `LICENSE` present in package |
| `@fontsource/dm-sans` | `5.3.1` | `OFL-1.1` | `LICENSE` present in package |
| `@fontsource/manrope` | `5.3.2` | `OFL-1.1` | `LICENSE` present in package |
| `@jsquash/avif` | `2.1.1` | `Apache-2.0` | `LICENSE` present; wraps `libavif` WASM encoder |
| `libraw-wasm` | `1.6.0` | `ISC` ⚠️ | **No `LICENSE` file in npm tarball.** Its README states it statically compiles **`LibRaw`** (upstream dual-licensed **LGPL-2.1-or-later / CDDL-1.0**) and **`LCMS`** (upstream **MIT**) into `libraw.wasm` (1.35 MB). Exact build flags / source offer for the distributed WASM are **UNVERIFIED** — owner decision required for redistribution compliance or replacement. |
| `onnxruntime-web` | `1.31.1` | `MIT` | Declared floor `^1.22.0`; no `LICENSE` file in npm tarball |
| `react` | `19.3.1` | `MIT` | `LICENSE` present in package |
| `react-dom` | `19.3.1` | `MIT` | `LICENSE` present in package |
| `utif2` | `4.1.0` | `MIT` | `LICENSE` present in package |

## Build / Dev Dependencies

| Package | Version (Locked) | Declared License | Notes |
|---|---|---|---|
| `@types/react` | `19.3.4` | `MIT` | Dev/type definitions only |
| `@types/react-dom` | `19.3.0` | `MIT` | Dev/type definitions only |
| `@vitejs/plugin-react` | `6.3.1` | `MIT` | Dev/build plugin |
| `typescript` | `5.7.3` | `Apache-2.0` | Dev/typechecker |
| `vite` | `8.4.3` | `MIT` | Dev/build bundler |
| `vitest` | `5.1.2` | `MIT` | Dev/test runner |
| `lightningcss` (transitive) | `1.33.0` | `MPL-2.0` | Build-time CSS tooling (not shipped as runtime JS/WASM) |

## Downloaded AI Models & Auxiliary Assets

Models are **not** committed to this repository or bundled into the JS build; they are fetched on demand (or via `npm run fetch-models`) and verified by SHA-256. Licenses below were **not** locally verified from upstream model cards at audit time and are marked `UNVERIFIED` pending owner confirmation.

| Key | File | Upstream Source (Pinned Revision) | License |
|---|---|---|---|
| `migan` | `migan_pipeline_v2.onnx` | `huggingface.co/edgetools/migan` @ `9d6739f43236827151267aa44b71b930de5edf19` | `UNVERIFIED` |
| `lama` | `lama_512_fp16.onnx` | `huggingface.co/g-ronimo/lama` @ `7be723c92809c3b52f1bc11c1c403081b5243656` | `Apache-2.0` |
| `span2x` | `2x-spanx2-ch48.onnx` | `huggingface.co/huggingworld/onnx-image-models` @ `fd3643143948de5f606ff87d5f97372e238ba277` | `UNVERIFIED` |
| `span4x` | `4xPurePhoto-Span.onnx` | `huggingface.co/notaneimu/onnx-image-models` @ `f7bf1c91e94ef516900f68456528fa781e2e7174` | `CC-BY-SA-4.0` |
| `cutout` | `ormbg_quantized.onnx` | `huggingface.co/onnx-community/ormbg-ONNX` @ `034e2d884afbab897e10e78fc5bb566b29533fd6` | `UNVERIFIED` |
| `denoise` | `1xDeNoise_realplksr_otf_fp32.onnx` | `huggingface.co/huggingworld/onnx-image-models` @ `fd3643143948de5f606ff87d5f97372e238ba277` | `UNVERIFIED` |
| `faceDetect` | `face_detection_yunet_2023mar.onnx` | `huggingface.co/opencv/face_detection_yunet` @ `3cc26e7f1014a5ee5d74a42acee58bafc9d0a310` | `UNVERIFIED` |
| `faceRestore` | `gfpgan_1.4_w8.onnx` | `huggingface.co/Lakes0001/ai-photo-models` @ `146d56739c00758484d0f76a0c8b779cc6bfc74e` | `Apache-2.0` |
| `samEncoder` | `mobilesam_vision_encoder_quantized.onnx` | `huggingface.co/HRusby/mobilesam-onnx` @ `c67a738797c29b09d4eb593e46578719e67a926f` | `UNVERIFIED` |
| `samDecoder` | `mobilesam_prompt_decoder_quantized.onnx` | `huggingface.co/HRusby/mobilesam-onnx` @ `c67a738797c29b09d4eb593e46578719e67a926f` | `UNVERIFIED` |
| `colorize` | `ddcolor_tiny_512_int8.onnx` | `huggingface.co/robertwt7/bg-remover-models` @ `f426d007365e6ec26a793a9c6a6564f0b9b0c0c8` | `Apache-2.0` |
| `depth` | `depth_anything_v2_small_q4f16.onnx` | `huggingface.co/onnx-community/depth-anything-v2-small` @ `4472b7362082ad9968fee890ca0f1e5aca36b93d` | `Apache-2.0` |
| `minit2i` | `minit2i.onnx`, `minit2i.onnx.data`, `vocab.json` | `huggingface.co/cfahlgren1/MiniT2I-B-16-MF-compact-webgpu-int8` @ `cfdc0d1ed60ac43d922b7ba8da4f365dd8579feb` | `MIT` |
| `dl2TextEncoder` | `text_encoder.onnx`, `text_encoder.onnx.data`, `tokenizer.json` | `huggingface.co/ajmalpy575/dreamlite2-mobile-webgpu-onnx` @ `9f03e52358a5beb808a5529f3dc0a5ce48f65e12` (weights bit-identical to `Qwen/Qwen3.5-0.8B`) | `Apache-2.0` (upstream TE) / `CC-BY-NC-4.0` (bundle) |
| `dl2Transformer` | `transformer.onnx`, `transformer.onnx.data` | `huggingface.co/ajmalpy575/dreamlite2-mobile-webgpu-onnx` @ `9f03e52358a5beb808a5529f3dc0a5ce48f65e12` (derived from `ByteDance/DreamLite2` @ `416e6f2ef2136514d7bd036157ce6c31ea2767e6`) | **`CC-BY-NC-4.0` (Non-Commercial)** |
| `dl2VaeDecoder` | `taef2_decoder_fp16.onnx` | `huggingface.co/ajmalpy575/dreamlite2-mobile-webgpu-onnx` @ `9f03e52358a5beb808a5529f3dc0a5ce48f65e12` (TAESD/TAEF2 derivative) | `MIT` (`TAESD-MIT.md`) |
