import * as ort from "onnxruntime-web";
import modelManifest from "../models/manifest.json";
import { applySharpenAndGrain } from "../utils/compositing";
import {
  hasTransparency,
  resizeAlphaFloat32ToUint8,
  resizeRgbaToRgbNchwFloat32,
  sampleUpscaledAlpha
} from "../utils/cutout";
import {
  blendRestoredFaceOntoImage,
  blendRestoredRgba,
  decodeYuNetDetections,
  estimateSimilarityTransform,
  extractAlignedFaceTensor,
  FACE_RESTORE_INPUT_SIZE,
  FFHQ_TEMPLATE_512,
  prepareYuNetInput,
  YUNET_INPUT_SIZE,
  type YuNetRawOutputs
} from "../utils/faceRestore";
import { verifyIntegrity } from "../utils/sha256";
import { DEFAULT_SESSION_CACHE_CAPACITY, LruSessionCache } from "./sessionCache";

const MODEL_CACHE_NAME = "migan-model-v2";
const MAX_OUTPUT_PIXELS = 64_000_000; // ~256 MB RGBA cap for upscaled outputs
export const MODEL_DOWNLOAD_TIMEOUT_MS = 120_000;

export interface ModelAsset {
  localFile: string;
  url: string;
  sha256: string;
  maxBytes: number;
  label: string;
}

export const MIGAN_MODEL: ModelAsset = {
  ...modelManifest.migan,
  maxBytes: 28_079_181,
  label: "MI-GAN model (~28 MB)"
};

interface EnhanceModelSpec extends ModelAsset {
  scale: 1 | 2 | 4;
  tile: number;
  overlap: number;
  padMultiple: number;
}

export const ENHANCE_MODELS: Record<"denoise" | "span2x" | "span4x", EnhanceModelSpec> = {
  denoise: {
    ...modelManifest.denoise,
    maxBytes: 29_874_321,
    scale: 1,
    tile: 384,
    overlap: 16,
    padMultiple: 8,
    label: "1× AI Denoise RealPLKSR (~28.5 MB)"
  },
  span2x: {
    ...modelManifest.span2x,
    maxBytes: 1_659_067,
    scale: 2,
    tile: 512,
    overlap: 16,
    padMultiple: 8,
    label: "2x Upscale SPAN (~1.6 MB)"
  },
  span4x: {
    ...modelManifest.span4x,
    maxBytes: 1_718_947,
    scale: 4,
    tile: 320,
    overlap: 16,
    padMultiple: 8,
    label: "4x ClearReality SPAN (~1.6 MB)"
  }
};

export const FACE_DETECT_MODEL: ModelAsset = {
  ...modelManifest.faceDetect,
  maxBytes: 232_589,
  label: "YuNet Face Detector (~0.2 MB)"
};

export const FACE_RESTORE_MODEL: ModelAsset = {
  ...modelManifest.faceRestore,
  maxBytes: 188_577_164,
  label: "CodeFormer Face Restorer (~180 MB)"
};

const CUTOUT_INPUT_SIZE = 1024;

export const CUTOUT_MODEL: ModelAsset = {
  ...modelManifest.cutout,
  maxBytes: 44_315_205,
  label: "ORMBG Cutout (~42 MB)"
};

type Engine = "webgpu" | "wasm";
type EnhanceModelKey = keyof typeof ENHANCE_MODELS;

interface InpaintRequest {
  type: "run";
  requestId: number;
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  maskRgba: ArrayBuffer;
}

interface EnhanceRequest {
  type: "enhance";
  requestId: number;
  ortPath: string;
  engine: Engine;
  modelKey: EnhanceModelKey;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  blendPct?: number;
  maskRgba?: ArrayBuffer;
}

interface FaceRestoreRequest {
  type: "faceRestore";
  requestId: number;
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  fidelityPct: number;
  blendPct: number;
  imageRgba: ArrayBuffer;
  maskRgba?: ArrayBuffer;
}

interface SharpenRequest {
  type: "sharpen";
  requestId: number;
  width: number;
  height: number;
  detailPct: number;
  grainPct: number;
  imageRgba: ArrayBuffer;
  maskRgba?: ArrayBuffer;
}

interface CutoutRequest {
  type: "cutout";
  requestId: number;
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
}

type WorkerRequest = InpaintRequest | EnhanceRequest | FaceRestoreRequest | SharpenRequest | CutoutRequest;

let configured = false;
const sessionCache = new LruSessionCache<ort.InferenceSession>(DEFAULT_SESSION_CACHE_CAPACITY);

export async function streamDownload(
  requestId: number,
  url: string,
  label: string,
  maxBytes: number,
  timeoutMs: number = MODEL_DOWNLOAD_TIMEOUT_MS
): Promise<Uint8Array<ArrayBuffer>> {
  const controller = new AbortController();
  let timedOut = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void activeReader?.cancel().catch(() => {});
  }, timeoutMs);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const ctype = res.headers.get("content-type") || "";
    if (ctype.includes("text/html")) {
      throw new Error("Received HTML instead of ONNX binary");
    }

    const rawContentLength = res.headers.get("content-length");
    const parsedContentLength =
      rawContentLength !== null && rawContentLength.trim() !== "" ? Number(rawContentLength) : NaN;
    if (Number.isFinite(parsedContentLength) && parsedContentLength > maxBytes) {
      controller.abort();
      void res.body?.cancel().catch(() => {});
      throw new Error(`Model ${label} exceeds maximum allowed size (${parsedContentLength} > ${maxBytes} bytes)`);
    }
    const total = Number.isFinite(parsedContentLength) && parsedContentLength > 0 ? parsedContentLength : 0;

    const reader = res.body?.getReader();
    if (!reader) {
      const buf = new Uint8Array(await res.arrayBuffer());
      if (timedOut) {
        throw new Error(`Download timed out for ${label} after ${timeoutMs}ms`);
      }
      if (buf.byteLength > maxBytes) {
        throw new Error(`Model ${label} exceeds maximum allowed size (${buf.byteLength} > ${maxBytes} bytes)`);
      }
      return buf;
    }

    activeReader = reader;
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) {
        throw new Error(`Download timed out for ${label} after ${timeoutMs}ms`);
      }
      if (done) break;
      const nextLoaded = loaded + value.byteLength;
      if (nextLoaded > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new Error(`Model ${label} exceeds maximum allowed size (> ${maxBytes} bytes)`);
      }
      chunks.push(value);
      loaded = nextLoaded;
      if (typeof self !== "undefined" && typeof self.postMessage === "function") {
        self.postMessage({ type: "progress", requestId, loaded, total, label });
      }
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch (err) {
    if (timedOut) {
      throw new Error(`Download timed out for ${label} after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    activeReader = null;
  }
}

async function fetchModelWithProgress(requestId: number, ortPath: string, asset: ModelAsset): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof caches !== "undefined") {
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter(k => k.startsWith("migan-model-") && k !== MODEL_CACHE_NAME).map(k => caches.delete(k))
      );
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(asset.url);
      if (hit) {
        self.postMessage({ type: "status", requestId, message: `Verifying cached ${asset.label}…` });
        const bytes = new Uint8Array(await hit.arrayBuffer());
        try {
          await verifyIntegrity(bytes, asset.sha256, asset.label);
          return bytes;
        } catch {
          await cache.delete(asset.url);
        }
      }
    } catch {
      // Cache API may be unavailable; fall through to network fetch.
    }
  }

  // Prefer same-origin hosted models (e.g. GitHub Pages ./models/) before falling back to Hugging Face.
  const sameOriginUrl = new URL(`../models/${asset.localFile}`, ortPath).href;
  let merged: Uint8Array<ArrayBuffer> | null = null;

  self.postMessage({ type: "status", requestId, message: `Downloading ${asset.label}…` });
  try {
    const candidate = await streamDownload(requestId, sameOriginUrl, asset.label, asset.maxBytes);
    await verifyIntegrity(candidate, asset.sha256, asset.label);
    merged = candidate;
  } catch {
    merged = await streamDownload(requestId, asset.url, asset.label, asset.maxBytes);
    self.postMessage({ type: "status", requestId, message: `Verifying ${asset.label} SHA-256…` });
    await verifyIntegrity(merged, asset.sha256, asset.label);
  }

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await cache.put(
        asset.url,
        new Response(merged, { headers: { "Content-Type": "application/octet-stream" } })
      );
    } catch {
      // Ignore cache write errors.
    }
  }

  return merged;
}

interface GpuAdapterLike {
  info?: { vendor?: string; architecture?: string; description?: string };
}

let cachedWebGpuProbe: { available: boolean; gpuLabel: string } | null = null;

async function resolveEffectiveEngine(preferred: Engine): Promise<{ engine: Engine; gpuLabel: string }> {
  if (preferred === "wasm") return { engine: "wasm", gpuLabel: "" };
  if (cachedWebGpuProbe) {
    return { engine: cachedWebGpuProbe.available ? "webgpu" : "wasm", gpuLabel: cachedWebGpuProbe.gpuLabel };
  }
  const gpu = (navigator as Navigator & {
    gpu?: { requestAdapter: () => Promise<GpuAdapterLike | null> };
  }).gpu;
  if (!gpu) {
    cachedWebGpuProbe = { available: false, gpuLabel: "" };
    return { engine: "wasm", gpuLabel: "" };
  }
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      cachedWebGpuProbe = { available: false, gpuLabel: "" };
      return { engine: "wasm", gpuLabel: "" };
    }
    const label = adapter.info?.description || adapter.info?.vendor || "WebGPU";
    cachedWebGpuProbe = { available: true, gpuLabel: label };
    return { engine: "webgpu", gpuLabel: label };
  } catch {
    cachedWebGpuProbe = { available: false, gpuLabel: "" };
    return { engine: "wasm", gpuLabel: "" };
  }
}

async function getSession(
  requestId: number,
  ortPath: string,
  preferredEngine: Engine,
  asset: ModelAsset
): Promise<{ session: ort.InferenceSession; effectiveEngine: Engine; gpuLabel: string }> {
  if (!configured) {
    ort.env.wasm.wasmPaths = ortPath;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    ort.env.wasm.proxy = false;
    configured = true;
  }

  const { engine: effectiveEngine, gpuLabel } = await resolveEffectiveEngine(preferredEngine);
  await sessionCache.evictOtherEngines(effectiveEngine);

  const key = `${effectiveEngine}:${asset.url}`;
  const warmSession = sessionCache.get(key);
  if (warmSession) {
    return { session: warmSession, effectiveEngine, gpuLabel };
  }

  const modelBytes = await fetchModelWithProgress(requestId, ortPath, asset);
  self.postMessage({
    type: "status",
    requestId,
    message: `Initializing ${effectiveEngine.toUpperCase()}${gpuLabel ? ` (${gpuLabel})` : ""} runtime…`
  });

  const createOptions: ort.InferenceSession.SessionOptions = {
    graphOptimizationLevel: "all",
    executionProviders: effectiveEngine === "webgpu" ? ["webgpu", "wasm"] : ["wasm"]
  };

  try {
    let session: ort.InferenceSession;
    try {
      session = await ort.InferenceSession.create(modelBytes, createOptions);
    } catch (err) {
      if (sessionCache.size > 0) {
        await sessionCache.clear();
        session = await ort.InferenceSession.create(modelBytes, createOptions);
      } else {
        throw err;
      }
    }
    await sessionCache.set(key, session);
    return { session, effectiveEngine, gpuLabel };
  } catch (err) {
    if (effectiveEngine === "webgpu") {
      const reason = err instanceof Error ? err.message : String(err);
      self.postMessage({
        type: "status",
        requestId,
        message: `WebGPU failed (${reason}); falling back to WASM…`
      });
      await sessionCache.evictOtherEngines("wasm");
      const fallback = await ort.InferenceSession.create(modelBytes, {
        graphOptimizationLevel: "all",
        executionProviders: ["wasm"]
      });
      await sessionCache.set(`wasm:${asset.url}`, fallback);
      return { session: fallback, effectiveEngine: "wasm", gpuLabel: "" };
    }
    throw err;
  }
}

async function handleInpaint(msg: InpaintRequest) {
  const { session, effectiveEngine } = await getSession(msg.requestId, msg.ortPath, msg.engine, MIGAN_MODEL);
  const { width: w, height: h, requestId } = msg;
  const pixels = w * h;
  const imageData = new Uint8ClampedArray(msg.imageRgba);
  const maskData = new Uint8ClampedArray(msg.maskRgba);

  const rgb = new Uint8Array(3 * pixels);
  const mask = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p++) {
    rgb[p] = imageData[p * 4];
    rgb[pixels + p] = imageData[p * 4 + 1];
    rgb[2 * pixels + p] = imageData[p * 4 + 2];
    mask[p] = maskData[p * 4] < 128 ? 0 : 255;
  }

  self.postMessage({
    type: "status",
    requestId,
    message: `Running MI-GAN (${effectiveEngine.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} ROI…`
  });

  const imgTensor = new ort.Tensor("uint8", rgb, [1, 3, h, w]);
  const maskTensor = new ort.Tensor("uint8", mask, [1, 1, h, w]);
  let outTensor: ort.Tensor | undefined;

  try {
    const output = await session.run({ image: imgTensor, mask: maskTensor });
    const outputName = session.outputNames.includes("result") ? "result" : session.outputNames[0];
    outTensor = output[outputName];
    if (!outTensor || outTensor.dims.length !== 4 || outTensor.dims[1] !== 3 || outTensor.dims[2] !== h || outTensor.dims[3] !== w) {
      throw new Error(`Unexpected MI-GAN output shape: [${outTensor?.dims?.join(", ") ?? "none"}]`);
    }

    const data = outTensor.data as Uint8Array;
    const outRgba = new Uint8ClampedArray(4 * pixels);
    for (let p = 0; p < pixels; p++) {
      outRgba[p * 4] = data[p];
      outRgba[p * 4 + 1] = data[pixels + p];
      outRgba[p * 4 + 2] = data[2 * pixels + p];
      outRgba[p * 4 + 3] = imageData[p * 4 + 3];
    }

    self.postMessage(
      { type: "result", requestId, rgba: outRgba.buffer, width: w, height: h },
      { transfer: [outRgba.buffer] }
    );
  } finally {
    imgTensor.dispose();
    maskTensor.dispose();
    outTensor?.dispose();
  }
}

function padToMultiple(val: number, multiple: number): number {
  const rem = val % multiple;
  return rem === 0 ? val : val + (multiple - rem);
}

async function handleEnhance(msg: EnhanceRequest) {
  const spec = ENHANCE_MODELS[msg.modelKey];
  if (!spec) {
    throw new Error(`Unknown enhance model key: ${String(msg.modelKey)}`);
  }

  const { width: w, height: h, requestId } = msg;
  const { scale, tile, overlap, padMultiple } = spec;
  const outW = w * scale;
  const outH = h * scale;
  const outPixels = outW * outH;
  if (outPixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Upscaled output (${outW.toLocaleString()} × ${outH.toLocaleString()} = ${(outPixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard. Crop the image first or use 2×.`
    );
  }

  let { session, effectiveEngine } = await getSession(requestId, msg.ortPath, msg.engine, spec);
  if (session.inputNames.length < 1 || session.outputNames.length < 1) {
    throw new Error(`Invalid ONNX model I/O contract for ${spec.label}`);
  }
  let inputName = session.inputNames[0];
  let outputName = session.outputNames[0];

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const preserveAlpha = hasTransparency(srcRgba);
  let outRgba: Uint8ClampedArray<ArrayBuffer> | null = null;

  const cols = Math.max(1, Math.ceil(w / tile));
  const rows = Math.max(1, Math.ceil(h / tile));
  const totalTiles = cols * rows;
  let tileIdx = 0;

  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      tileIdx += 1;
      const xStart = tx * tile;
      const yStart = ty * tile;
      const xEnd = Math.min(w, xStart + tile);
      const yEnd = Math.min(h, yStart + tile);

      const padLeft = Math.max(0, xStart - overlap);
      const padTop = Math.max(0, yStart - overlap);
      const padRight = Math.min(w, xEnd + overlap);
      const padBottom = Math.min(h, yEnd + overlap);

      const rawTw = padRight - padLeft;
      const rawTh = padBottom - padTop;
      const tw = padToMultiple(rawTw, padMultiple);
      const th = padToMultiple(rawTh, padMultiple);
      const tPixels = tw * th;

      const tileRgb = new Float32Array(3 * tPixels);
      for (let py = 0; py < th; py++) {
        const sy = Math.min(padBottom - 1, padTop + py);
        for (let px = 0; px < tw; px++) {
          const sx = Math.min(padRight - 1, padLeft + px);
          const srcIdx = (sy * w + sx) * 4;
          const dstIdx = py * tw + px;
          tileRgb[dstIdx] = srcRgba[srcIdx] / 255;
          tileRgb[tPixels + dstIdx] = srcRgba[srcIdx + 1] / 255;
          tileRgb[2 * tPixels + dstIdx] = srcRgba[srcIdx + 2] / 255;
        }
      }

      const modePrefix = spec.scale === 1 ? "Denoising (1× AI" : `Enhancing (${spec.scale}× SPAN`;
      self.postMessage({
        type: "tileProgress",
        requestId,
        current: tileIdx,
        total: totalTiles,
        message: `${modePrefix} · ${effectiveEngine.toUpperCase()}) tile ${tileIdx} / ${totalTiles}…`
      });

      const inTensor = new ort.Tensor("float32", tileRgb, [1, 3, th, tw]);
      let outTensor: ort.Tensor | undefined;

      try {
        let outMap: Record<string, ort.Tensor>;
        try {
          outMap = await session.run({ [inputName]: inTensor });
        } catch (err) {
          if (effectiveEngine === "webgpu") {
            const reason = err instanceof Error ? err.message : String(err);
            self.postMessage({
              type: "status",
              requestId,
              message: `WebGPU execution failed (${reason}); falling back to WASM…`
            });
            const fallback = await getSession(requestId, msg.ortPath, "wasm", spec);
            session = fallback.session;
            effectiveEngine = fallback.effectiveEngine;
            inputName = session.inputNames[0];
            outputName = session.outputNames[0];
            outMap = await session.run({ [inputName]: inTensor });
          } else {
            throw err;
          }
        }
        outTensor = outMap[outputName];
        const expectedH = th * scale;
        const expectedW = tw * scale;
        if (
          !outTensor ||
          outTensor.type !== "float32" ||
          outTensor.dims.length !== 4 ||
          outTensor.dims[1] !== 3 ||
          outTensor.dims[2] !== expectedH ||
          outTensor.dims[3] !== expectedW
        ) {
          throw new Error(
            `Model output contract mismatch for ${spec.label}: expected float32 [1, 3, ${expectedH}, ${expectedW}], got ${outTensor?.type ?? "none"} [${outTensor?.dims?.join(", ") ?? "none"}]`
          );
        }

        if (!outRgba) {
          outRgba = new Uint8ClampedArray(4 * outPixels);
        }

        const outData = outTensor.data as Float32Array;
        const outTPixels = expectedW * expectedH;
        const validX0 = (xStart - padLeft) * scale;
        const validY0 = (yStart - padTop) * scale;
        const validW = (xEnd - xStart) * scale;
        const validH = (yEnd - yStart) * scale;
        const dstX0 = xStart * scale;
        const dstY0 = yStart * scale;

        for (let py = 0; py < validH; py++) {
          const sy = validY0 + py;
          const dy = dstY0 + py;
          for (let px = 0; px < validW; px++) {
            const sx = validX0 + px;
            const dx = dstX0 + px;
            const sIdx = sy * expectedW + sx;
            const dIdx = (dy * outW + dx) * 4;
            outRgba[dIdx] = Math.max(0, Math.min(255, Math.round(outData[sIdx] * 255)));
            outRgba[dIdx + 1] = Math.max(0, Math.min(255, Math.round(outData[outTPixels + sIdx] * 255)));
            outRgba[dIdx + 2] = Math.max(0, Math.min(255, Math.round(outData[2 * outTPixels + sIdx] * 255)));
            outRgba[dIdx + 3] = preserveAlpha
              ? scale === 1
                ? srcRgba[dIdx + 3]
                : sampleUpscaledAlpha(srcRgba, w, h, dx, dy, scale)
              : 255;
          }
        }
      } finally {
        inTensor.dispose();
        outTensor?.dispose();
      }
    }
  }

  if (!outRgba) {
    throw new Error("Enhancement produced no output tiles.");
  }

  const blendPct = msg.blendPct ?? 100;
  const maskRgba = msg.maskRgba ? new Uint8ClampedArray(msg.maskRgba) : undefined;
  if (scale === 1 && (blendPct < 100 || maskRgba)) {
    outRgba = blendRestoredRgba(srcRgba, outRgba, blendPct, maskRgba);
  }

  self.postMessage(
    { type: "result", requestId, rgba: outRgba.buffer, width: outW, height: outH },
    { transfer: [outRgba.buffer] }
  );
}

async function handleFaceRestore(msg: FaceRestoreRequest) {
  const { width: w, height: h, requestId, fidelityPct, blendPct } = msg;
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const maskRgba = msg.maskRgba ? new Uint8ClampedArray(msg.maskRgba) : undefined;

  // Stage 1: Local ONNX face detection (YuNet)
  let { session: detectSession, effectiveEngine: detectEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    FACE_DETECT_MODEL
  );

  self.postMessage({
    type: "status",
    requestId,
    message: `Detecting faces (${detectEngine.toUpperCase()})…`
  });

  const { data: yunetData, scale: yunetScale } = prepareYuNetInput(srcRgba, w, h, YUNET_INPUT_SIZE);
  const detectInTensor = new ort.Tensor("float32", yunetData, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE]);
  let detectOutputs: Record<string, ort.Tensor> | undefined;
  let faces: ReturnType<typeof decodeYuNetDetections> = [];

  try {
    const runDetect = async (activeSession: ort.InferenceSession) => {
      const inName = activeSession.inputNames[0];
      return activeSession.run({ [inName]: detectInTensor });
    };

    try {
      detectOutputs = await runDetect(detectSession);
    } catch (err) {
      if (detectEngine === "webgpu") {
        const reason = err instanceof Error ? err.message : String(err);
        self.postMessage({
          type: "status",
          requestId,
          message: `WebGPU face detection failed (${reason}); falling back to WASM…`
        });
        const fallback = await getSession(requestId, msg.ortPath, "wasm", FACE_DETECT_MODEL);
        detectSession = fallback.session;
        detectEngine = fallback.effectiveEngine;
        detectOutputs = await runDetect(detectSession);
      } else {
        throw err;
      }
    }

    const requiredHeads = [
      "cls_8", "cls_16", "cls_32",
      "obj_8", "obj_16", "obj_32",
      "bbox_8", "bbox_16", "bbox_32",
      "kps_8", "kps_16", "kps_32"
    ] as const;

    const rawHeads: Partial<YuNetRawOutputs> = {};
    for (const head of requiredHeads) {
      const tensor = detectOutputs[head];
      if (!tensor || tensor.type !== "float32") {
        throw new Error(`Unexpected face detector output head "${head}"`);
      }
      rawHeads[head] = tensor.data as Float32Array;
    }

    faces = decodeYuNetDetections(rawHeads as YuNetRawOutputs, w, h, yunetScale);
  } finally {
    detectInTensor.dispose();
    if (detectOutputs) {
      for (const tensor of Object.values(detectOutputs)) {
        tensor?.dispose();
      }
    }
  }

  if (faces.length === 0) {
    const unchanged = new Uint8ClampedArray(srcRgba);
    self.postMessage(
      { type: "result", requestId, rgba: unchanged.buffer, width: w, height: h, facesDetected: 0 },
      { transfer: [unchanged.buffer] }
    );
    return;
  }

  // Stage 2: Local ONNX 512x512 face restoration (CodeFormer)
  let { session: restoreSession, effectiveEngine: restoreEngine } = await getSession(
    requestId,
    msg.ortPath,
    detectEngine,
    FACE_RESTORE_MODEL
  );

  const outRgba = new Uint8ClampedArray(srcRgba);
  const clampedFidelity = Math.max(0, Math.min(1, fidelityPct / 100));

  for (let i = 0; i < faces.length; i++) {
    const face = faces[i];
    self.postMessage({
      type: "tileProgress",
      requestId,
      current: i + 1,
      total: faces.length,
      message: `Restoring face ${i + 1} / ${faces.length} (${restoreEngine.toUpperCase()})…`
    });

    const srcToAligned = estimateSimilarityTransform(face.landmarks, FFHQ_TEMPLATE_512, face, FACE_RESTORE_INPUT_SIZE);
    const cropTensorData = extractAlignedFaceTensor(srcRgba, w, h, srcToAligned, FACE_RESTORE_INPUT_SIZE);

    const xTensor = new ort.Tensor("float32", cropTensorData, [1, 3, FACE_RESTORE_INPUT_SIZE, FACE_RESTORE_INPUT_SIZE]);
    let wTensor: ort.Tensor | undefined;
    let restoreOutputs: Record<string, ort.Tensor> | undefined;

    try {
      const buildFeeds = (activeSession: ort.InferenceSession) => {
        const xName = activeSession.inputNames.includes("x") ? "x" : activeSession.inputNames[0];
        const feeds: Record<string, ort.Tensor> = { [xName]: xTensor };
        if (activeSession.inputNames.includes("w")) {
          if (!wTensor) {
            wTensor = new ort.Tensor("float64", new Float64Array([clampedFidelity]), []);
          }
          feeds.w = wTensor;
        }
        return feeds;
      };

      try {
        restoreOutputs = await restoreSession.run(buildFeeds(restoreSession));
      } catch (err) {
        if (restoreEngine === "webgpu") {
          const reason = err instanceof Error ? err.message : String(err);
          self.postMessage({
            type: "status",
            requestId,
            message: `WebGPU face restoration failed (${reason}); falling back to WASM…`
          });
          const fallback = await getSession(requestId, msg.ortPath, "wasm", FACE_RESTORE_MODEL);
          restoreSession = fallback.session;
          restoreEngine = fallback.effectiveEngine;
          restoreOutputs = await restoreSession.run(buildFeeds(restoreSession));
        } else {
          throw err;
        }
      }

      const outName = restoreSession.outputNames.includes("y") ? "y" : restoreSession.outputNames[0];
      const yTensor = restoreOutputs[outName];
      if (
        !yTensor ||
        yTensor.type !== "float32" ||
        yTensor.dims.length !== 4 ||
        yTensor.dims[1] !== 3 ||
        yTensor.dims[2] !== FACE_RESTORE_INPUT_SIZE ||
        yTensor.dims[3] !== FACE_RESTORE_INPUT_SIZE
      ) {
        throw new Error(
          `Unexpected face restoration output shape: ${yTensor?.type ?? "none"} [${yTensor?.dims?.join(", ") ?? "none"}]`
        );
      }

      blendRestoredFaceOntoImage(
        outRgba,
        w,
        h,
        yTensor.data as Float32Array,
        srcToAligned,
        blendPct,
        maskRgba,
        FACE_RESTORE_INPUT_SIZE
      );
    } finally {
      xTensor.dispose();
      wTensor?.dispose();
      if (restoreOutputs) {
        for (const tensor of Object.values(restoreOutputs)) {
          tensor?.dispose();
        }
      }
    }
  }

  self.postMessage(
    { type: "result", requestId, rgba: outRgba.buffer, width: w, height: h, facesDetected: faces.length },
    { transfer: [outRgba.buffer] }
  );
}

function handleSharpen(msg: SharpenRequest) {
  const { requestId, width, height, detailPct, grainPct, imageRgba, maskRgba } = msg;
  const srcRgba = new Uint8ClampedArray(imageRgba);
  const mask = maskRgba ? new Uint8ClampedArray(maskRgba) : undefined;
  const outRgba = applySharpenAndGrain(srcRgba, width, height, detailPct, grainPct, mask);
  self.postMessage(
    { type: "result", requestId, rgba: outRgba.buffer, width, height },
    { transfer: [outRgba.buffer] }
  );
}

async function handleCutout(msg: CutoutRequest) {
  const { width: w, height: h, requestId } = msg;
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  let { session, effectiveEngine } = await getSession(requestId, msg.ortPath, msg.engine, CUTOUT_MODEL);
  if (session.inputNames.length < 1 || session.outputNames.length < 1) {
    throw new Error(`Invalid ONNX model I/O contract for ${CUTOUT_MODEL.label}`);
  }

  self.postMessage({
    type: "status",
    requestId,
    message: `Preparing ${w.toLocaleString()} × ${h.toLocaleString()} image for cutout…`
  });

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const inputData = resizeRgbaToRgbNchwFloat32(srcRgba, w, h, CUTOUT_INPUT_SIZE, CUTOUT_INPUT_SIZE);
  const inTensor = new ort.Tensor("float32", inputData, [1, 3, CUTOUT_INPUT_SIZE, CUTOUT_INPUT_SIZE]);
  let outTensor: ort.Tensor | undefined;

  try {
    const runInference = async (activeSession: ort.InferenceSession, eng: Engine) => {
      const inputName = activeSession.inputNames[0];
      const outputName = activeSession.outputNames[0];
      self.postMessage({
        type: "status",
        requestId,
        message: `Removing background (${eng.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} image…`
      });
      const outMap = await activeSession.run({ [inputName]: inTensor });
      return outMap[outputName];
    };

    try {
      outTensor = await runInference(session, effectiveEngine);
    } catch (err) {
      if (effectiveEngine === "webgpu") {
        const reason = err instanceof Error ? err.message : String(err);
        self.postMessage({
          type: "status",
          requestId,
          message: `WebGPU execution failed (${reason}); falling back to WASM…`
        });
        const fallback = await getSession(requestId, msg.ortPath, "wasm", CUTOUT_MODEL);
        session = fallback.session;
        effectiveEngine = fallback.effectiveEngine;
        outTensor = await runInference(session, effectiveEngine);
      } else {
        throw err;
      }
    }

    if (
      !outTensor ||
      outTensor.type !== "float32" ||
      outTensor.dims.length !== 4 ||
      outTensor.dims[1] !== 1
    ) {
      throw new Error(
        `Unexpected cutout output shape: ${outTensor?.type ?? "none"} [${outTensor?.dims?.join(", ") ?? "none"}]`
      );
    }

    const matteH = Number(outTensor.dims[2]);
    const matteW = Number(outTensor.dims[3]);
    const rawMatte = outTensor.data as Float32Array;
    const fullAlpha = resizeAlphaFloat32ToUint8(rawMatte, matteW, matteH, w, h);

    self.postMessage(
      {
        type: "cutoutResult",
        requestId,
        alpha: fullAlpha.buffer,
        width: w,
        height: h,
        engine: effectiveEngine
      },
      { transfer: [fullAlpha.buffer] }
    );
  } finally {
    inTensor.dispose();
    outTensor?.dispose();
  }
}

async function handleWorkerMessage(event: MessageEvent<WorkerRequest>) {
  const msg = event.data;
  try {
    if (msg.type === "run") {
      await handleInpaint(msg);
    } else if (msg.type === "enhance") {
      await handleEnhance(msg);
    } else if (msg.type === "faceRestore") {
      await handleFaceRestore(msg);
    } else if (msg.type === "sharpen") {
      handleSharpen(msg);
    } else if (msg.type === "cutout") {
      await handleCutout(msg);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: "error", requestId: msg.requestId, message: detail });
  }
}

if (typeof self !== "undefined") {
  self.onmessage = handleWorkerMessage;
}
