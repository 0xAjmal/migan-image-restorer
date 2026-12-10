import * as ort from "onnxruntime-web";
import type { InferenceErrorCode, InferenceOperation } from "../types/inference";
import { applySharpenAndGrain } from "../utils/compositing";
import {
  hasTransparency,
  resizeAlphaFloat32ToUint8,
  resizeRgbaToRgbNchwFloat32,
  sampleUpscaledAlpha
} from "../utils/cutout";
import {
  clearAllCachedModels,
  deleteCachedModel,
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  type ModelKey
} from "../utils/modelCache";
import { verifyIntegrity } from "../utils/sha256";
import { DEFAULT_SESSION_CACHE_CAPACITY, LruSessionCache } from "./sessionCache";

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
  localFile: MODEL_CATALOG.migan.localFile,
  url: MODEL_CATALOG.migan.url,
  sha256: MODEL_CATALOG.migan.sha256,
  maxBytes: MODEL_CATALOG.migan.maxBytes,
  label: MODEL_CATALOG.migan.label
};

interface EnhanceModelSpec extends ModelAsset {
  scale: 2 | 4;
  tile: number;
  overlap: number;
  padMultiple: number;
}

export const ENHANCE_MODELS: Record<"span2x" | "span4x", EnhanceModelSpec> = {
  span2x: {
    localFile: MODEL_CATALOG.span2x.localFile,
    url: MODEL_CATALOG.span2x.url,
    sha256: MODEL_CATALOG.span2x.sha256,
    maxBytes: MODEL_CATALOG.span2x.maxBytes,
    scale: 2,
    tile: 512,
    overlap: 16,
    padMultiple: 8,
    label: MODEL_CATALOG.span2x.label
  },
  span4x: {
    localFile: MODEL_CATALOG.span4x.localFile,
    url: MODEL_CATALOG.span4x.url,
    sha256: MODEL_CATALOG.span4x.sha256,
    maxBytes: MODEL_CATALOG.span4x.maxBytes,
    scale: 4,
    tile: 320,
    overlap: 16,
    padMultiple: 8,
    label: MODEL_CATALOG.span4x.label
  }
};

const CUTOUT_INPUT_SIZE = 1024;

export const CUTOUT_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.cutout.localFile,
  url: MODEL_CATALOG.cutout.url,
  sha256: MODEL_CATALOG.cutout.sha256,
  maxBytes: MODEL_CATALOG.cutout.maxBytes,
  label: MODEL_CATALOG.cutout.label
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

interface ClearCacheRequest {
  type: "clearCache";
  requestId: number;
  modelKey?: ModelKey;
}

type WorkerRequest = InpaintRequest | EnhanceRequest | SharpenRequest | CutoutRequest | ClearCacheRequest;

export function classifyWorkerError(err: unknown, engine: Engine): InferenceErrorCode {
  const detail = err instanceof Error ? err.message : String(err);
  if (/timed out|timeout/i.test(detail)) {
    return "download_timeout";
  }
  if (/integrity check failed|sha-256 mismatch|exceeds maximum allowed size|received html instead of onnx/i.test(detail)) {
    return "integrity_mismatch";
  }
  if (/memory guard|exceeds the .* memory/i.test(detail)) {
    return "memory_guard";
  }
  if (/^http \d+|failed to fetch|networkerror|network error|load failed|err_network|fetch failed/i.test(detail)) {
    return "network_error";
  }
  if (
    engine === "webgpu" &&
    /out of memory|\boom\b|allocation failed|device lost|gpudevice|createbuffer|buffer.*size|webgpu|vk_error_out_of_device_memory|storage buffer/i.test(detail)
  ) {
    return "webgpu_oom";
  }
  return "inference_error";
}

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

async function handleInpaint(msg: InpaintRequest, onEngineResolved?: (engine: Engine) => void) {
  const { session, effectiveEngine } = await getSession(msg.requestId, msg.ortPath, msg.engine, MIGAN_MODEL);
  onEngineResolved?.(effectiveEngine);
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

async function handleEnhance(msg: EnhanceRequest, onEngineResolved?: (engine: Engine) => void) {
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

  const { session, effectiveEngine } = await getSession(requestId, msg.ortPath, msg.engine, spec);
  onEngineResolved?.(effectiveEngine);
  if (session.inputNames.length < 1 || session.outputNames.length < 1) {
    throw new Error(`Invalid ONNX model I/O contract for ${spec.label}`);
  }
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const preserveAlpha = hasTransparency(srcRgba);
  let outRgba: Uint8ClampedArray | null = null;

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

      self.postMessage({
        type: "tileProgress",
        requestId,
        current: tileIdx,
        total: totalTiles,
        message: `Enhancing (${spec.scale}× SPAN · ${effectiveEngine.toUpperCase()}) tile ${tileIdx} / ${totalTiles}…`
      });

      const inTensor = new ort.Tensor("float32", tileRgb, [1, 3, th, tw]);
      let outTensor: ort.Tensor | undefined;

      try {
        const outMap = await session.run({ [inputName]: inTensor });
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
            outRgba[dIdx + 3] = preserveAlpha ? sampleUpscaledAlpha(srcRgba, w, h, dx, dy, scale) : 255;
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

  self.postMessage(
    { type: "result", requestId, rgba: outRgba.buffer, width: outW, height: outH },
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

async function handleCutout(msg: CutoutRequest, onEngineResolved?: (engine: Engine) => void) {
  const { width: w, height: h, requestId } = msg;
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  let { session, effectiveEngine } = await getSession(requestId, msg.ortPath, msg.engine, CUTOUT_MODEL);
  onEngineResolved?.(effectiveEngine);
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
        onEngineResolved?.(effectiveEngine);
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

async function handleClearCache(msg: ClearCacheRequest) {
  if (msg.modelKey) {
    const entry = MODEL_CATALOG[msg.modelKey];
    if (entry) {
      await sessionCache.deleteByPredicate(key => key.endsWith(`:${entry.url}`));
      await deleteCachedModel(msg.modelKey);
    }
  } else {
    await sessionCache.clear();
    await clearAllCachedModels();
  }
  self.postMessage({
    type: "cacheCleared",
    requestId: msg.requestId,
    modelKey: msg.modelKey
  });
}

async function handleWorkerMessage(event: MessageEvent<WorkerRequest>) {
  const msg = event.data;
  let operation: InferenceOperation | undefined;
  let modelKey: ModelKey | undefined;
  let activeEngine: Engine = "wasm";

  if (msg.type === "run") {
    operation = "restore";
    modelKey = "migan";
    activeEngine = msg.engine;
  } else if (msg.type === "enhance") {
    operation = "enhance";
    modelKey = msg.modelKey;
    activeEngine = msg.engine;
  } else if (msg.type === "sharpen") {
    operation = "enhance";
    activeEngine = "wasm";
  } else if (msg.type === "cutout") {
    operation = "cutout";
    modelKey = "cutout";
    activeEngine = msg.engine;
  }

  const onEngineResolved = (resolved: Engine) => {
    activeEngine = resolved;
  };

  try {
    if (msg.type === "run") {
      await handleInpaint(msg, onEngineResolved);
    } else if (msg.type === "enhance") {
      await handleEnhance(msg, onEngineResolved);
    } else if (msg.type === "sharpen") {
      handleSharpen(msg);
    } else if (msg.type === "cutout") {
      await handleCutout(msg, onEngineResolved);
    } else if (msg.type === "clearCache") {
      await handleClearCache(msg);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const code = classifyWorkerError(err, activeEngine);
    self.postMessage({
      type: "error",
      requestId: msg.requestId,
      message: detail,
      code,
      operation,
      modelKey,
      engine: activeEngine
    });
  }
}

if (typeof self !== "undefined") {
  self.onmessage = handleWorkerMessage;
}
