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
| `span2x` | `2x-spanx2-ch48.onnx` | `huggingface.co/huggingworld/onnx-image-models` @ `fd3643143948de5f606ff87d5f97372e238ba277` | `UNVERIFIED` |
| `span4x` | `4x-ClearRealityV1-fp32-opset17.onnx` | `huggingface.co/huggingworld/onnx-image-models` @ `fd3643143948de5f606ff87d5f97372e238ba277` | `UNVERIFIED` |
| `cutout` | `ormbg_quantized.onnx` | `huggingface.co/onnx-community/ormbg-ONNX` @ `034e2d884afbab897e10e78fc5bb566b29533fd6` | `UNVERIFIED` |
| `denoise` | `1xDeNoise_realplksr_otf_fp32.onnx` | `huggingface.co/huggingworld/onnx-image-models` @ `fd3643143948de5f606ff87d5f97372e238ba277` | `UNVERIFIED` |
| `faceDetect` | `face_detection_yunet_2023mar.onnx` | `huggingface.co/opencv/face_detection_yunet` @ `3cc26e7f1014a5ee5d74a42acee58bafc9d0a310` | `UNVERIFIED` |
| `faceRestore` | `CodeFormerFP16.onnx` | `huggingface.co/Oil3/faster_codeformer_onnx` @ `bdc482f87050fd09e5ce80f3c12dab6d4057b846` | `UNVERIFIED` |
| `samEncoder` | `mobilesam_vision_encoder_quantized.onnx` | `huggingface.co/HRusby/mobilesam-onnx` @ `c67a738797c29b09d4eb593e46578719e67a926f` | `UNVERIFIED` |
| `samDecoder` | `mobilesam_prompt_decoder_quantized.onnx` | `huggingface.co/HRusby/mobilesam-onnx` @ `c67a738797c29b09d4eb593e46578719e67a926f` | `UNVERIFIED` |
| `colorize` | `ddcolor_tiny.onnx` | `huggingface.co/animateoldphotosai/ddcolor-tiny-onnx` @ `cf914c7c2c213a270e3a7f723cb827cec941c296` | `UNVERIFIED` |
| `depth` | `depth_anything_v2_small_quantized.onnx` | `huggingface.co/onnx-community/depth-anything-v2-small` @ `4472b7362082ad9968fee890ca0f1e5aca36b93d` | `UNVERIFIED` |
| `nitroDit` | `nitro_e_dit_q4.onnx` | `huggingface.co/ajmalpy575/nitro-e-512-webgpu-onnx` @ `bfd1afac1d388f36dbeecb8d4d9c1e6a2a8c1d30` | `UNVERIFIED` |
| `nitroVae` | `dcae_decoder_mp16.onnx` | `huggingface.co/ajmalpy575/nitro-e-512-webgpu-onnx` @ `c79c7e7604675fa740b752898f886f9ba70c68a5` | `UNVERIFIED` |
| `lutBin` | `nitro_e_lut_boptw_svd512_i8.bin` | `huggingface.co/ajmalpy575/nitro-e-512-webgpu-onnx` @ `5da8018b5f4c22e293233167b015279e63bb3ea3` | `UNVERIFIED` |
| `lutVocab` | `nitro_e_lut_boptw_vocab.json` | `huggingface.co/ajmalpy575/nitro-e-512-webgpu-onnx` @ `5da8018b5f4c22e293233167b015279e63bb3ea3` | `UNVERIFIED` |
| `tokenizer` | `llama32_tokenizer.json` | `huggingface.co/unsloth/Llama-3.2-1B` @ `9535bd9b1d1dea6acafbdc4813b728796aeb28da` | `UNVERIFIED` (Meta Llama 3.2 Community License — verify before redistributing) |
