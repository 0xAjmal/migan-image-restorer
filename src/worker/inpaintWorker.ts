import * as ort from "onnxruntime-web";
import type { InferenceErrorCode, InferenceOperation } from "../types/inference";
import { applySharpenAndGrainChunked } from "../utils/compositing";
import { HealCancelledError, poissonHealRoiChunked, type HealBlendMode } from "../utils/healing";
import {
  applyAlphaMatteToRgba,
  compositeCutoutResult,
  decontaminateForegroundRgba,
  hasTransparency,
  refineAlphaMatte,
  resizeAlphaFloat32ToUint8,
  resizeRgbaToRgbNchwFloat32,
  sampleUpscaledAlpha,
  type CutoutPostProcessOptions
} from "../utils/cutout";
import {
  clearAllCachedModels,
  deleteCachedModel,
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  parseContentLengthHeader,
  type ModelKey
} from "../utils/modelCache";
import {
  blendRestoredFaceOntoImage,
  blendRestoredRgba,
  decodeYuNetDetections,
  doesAlignedFaceOverlapMask,
  estimateSimilarityTransform,
  extractAlignedFaceTensor,
  FACE_RESTORE_INPUT_SIZE,
  FFHQ_TEMPLATE_512,
  prepareYuNetInput,
  YUNET_INPUT_SIZE,
  type DetectedFace,
  type FaceRestoreTarget,
  type YuNetRawOutputs
} from "../utils/faceRestore";
import {
  applyColorizeAbToRgba,
  COLORIZE_INPUT_SIZE,
  prepareColorizeInput
} from "../utils/colorize";
import {
  computeDepthMapDimensions,
  DEPTH_INPUT_SIZE,
  normalizeDepthMap,
  prepareDepthInput,
  renderDepthLensBlurChunked
} from "../utils/lensBlur";
import { verifyIntegrity } from "../utils/sha256";
import {
  decodeSamLogitsToMaskPatch,
  decodeSamLogitsToPreviewPatch,
  preprocessRgbaForSam,
  SAM_IMAGE_SIZE,
  SAM_MASK_SIZE,
  scalePromptPointsForSam,
  selectBestSamMaskIndex,
  type SegmentPromptPoint
} from "../utils/segmentMask";
import { MAX_OUTPUT_PIXELS } from "../utils/upscaleSizing";
import { LAMA_INPUT_SIZE } from "../utils/maskRoi";
import {
  DEFAULT_SESSION_CACHE_CAPACITY,
  DEFAULT_SESSION_CACHE_MAX_BYTES,
  LruSessionCache
} from "./sessionCache";

export const MODEL_DOWNLOAD_TIMEOUT_MS = 120_000;
export const SESSION_CREATE_TIMEOUT_MS = 90_000;
export const INFERENCE_RUN_TIMEOUT_MS = 120_000;
export const PROGRESS_THROTTLE_INTERVAL_MS = 100;

export class WorkerCancelledError extends Error {
  readonly requestId: number;
  constructor(requestId: number, message = `Request ${requestId} was cancelled.`) {
    super(message);
    this.name = "AbortError";
    this.requestId = requestId;
  }
}

export class WorkerTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerTimeoutError";
  }
}

export function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const secs = Math.max(1, Math.round(timeoutMs / 1000));
      reject(new WorkerTimeoutError(`${label} timed out after ${secs}s.`));
    }, timeoutMs);

    promise.then(
      value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export interface ModelAsset {
  localFile: string;
  url: string;
  sha256: string;
  maxBytes: number;
  label: string;
  remoteOnly?: boolean;
}

export const MIGAN_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.migan.localFile,
  url: MODEL_CATALOG.migan.url,
  sha256: MODEL_CATALOG.migan.sha256,
  maxBytes: MODEL_CATALOG.migan.maxBytes,
  label: MODEL_CATALOG.migan.label
};

export { LAMA_INPUT_SIZE };

export const LAMA_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.lama.localFile,
  url: MODEL_CATALOG.lama.url,
  sha256: MODEL_CATALOG.lama.sha256,
  maxBytes: MODEL_CATALOG.lama.maxBytes,
  label: MODEL_CATALOG.lama.label
};

interface EnhanceModelSpec extends ModelAsset {
  scale: 1 | 2 | 4;
  tile: number;
  overlap: number;
  padMultiple: number;
}

export const ENHANCE_MODELS: Record<"denoise" | "span2x" | "span4x", EnhanceModelSpec> = {
  denoise: {
    localFile: MODEL_CATALOG.denoise.localFile,
    url: MODEL_CATALOG.denoise.url,
    sha256: MODEL_CATALOG.denoise.sha256,
    maxBytes: MODEL_CATALOG.denoise.maxBytes,
    scale: 1,
    tile: 384,
    overlap: 16,
    padMultiple: 8,
    label: MODEL_CATALOG.denoise.label
  },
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

export const FACE_DETECT_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.faceDetect.localFile,
  url: MODEL_CATALOG.faceDetect.url,
  sha256: MODEL_CATALOG.faceDetect.sha256,
  maxBytes: MODEL_CATALOG.faceDetect.maxBytes,
  label: MODEL_CATALOG.faceDetect.label
};

export const FACE_RESTORE_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.faceRestore.localFile,
  url: MODEL_CATALOG.faceRestore.url,
  sha256: MODEL_CATALOG.faceRestore.sha256,
  maxBytes: MODEL_CATALOG.faceRestore.maxBytes,
  label: MODEL_CATALOG.faceRestore.label
};

const CUTOUT_INPUT_SIZE = 1024;

export const CUTOUT_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.cutout.localFile,
  url: MODEL_CATALOG.cutout.url,
  sha256: MODEL_CATALOG.cutout.sha256,
  maxBytes: MODEL_CATALOG.cutout.maxBytes,
  label: MODEL_CATALOG.cutout.label
};

export const SAM_ENCODER_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.samEncoder.localFile,
  url: MODEL_CATALOG.samEncoder.url,
  sha256: MODEL_CATALOG.samEncoder.sha256,
  maxBytes: MODEL_CATALOG.samEncoder.maxBytes,
  label: MODEL_CATALOG.samEncoder.label
};

export const SAM_DECODER_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.samDecoder.localFile,
  url: MODEL_CATALOG.samDecoder.url,
  sha256: MODEL_CATALOG.samDecoder.sha256,
  maxBytes: MODEL_CATALOG.samDecoder.maxBytes,
  label: MODEL_CATALOG.samDecoder.label
};

export const COLORIZE_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.colorize.localFile,
  url: MODEL_CATALOG.colorize.url,
  sha256: MODEL_CATALOG.colorize.sha256,
  maxBytes: MODEL_CATALOG.colorize.maxBytes,
  label: MODEL_CATALOG.colorize.label
};

export const DEPTH_MODEL: ModelAsset = {
  localFile: MODEL_CATALOG.depth.localFile,
  url: MODEL_CATALOG.depth.url,
  sha256: MODEL_CATALOG.depth.sha256,
  maxBytes: MODEL_CATALOG.depth.maxBytes,
  label: MODEL_CATALOG.depth.label
};

type Engine = "webgpu" | "wasm";
type EnhanceModelKey = keyof typeof ENHANCE_MODELS;

interface InpaintRequest {
  type: "run";
  requestId: number;
  ortPath: string;
  engine: Engine;
  modelKey?: "migan" | "lama";
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  maskRgba: ArrayBuffer;
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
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
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
  blendPct?: number;
  maskRgba?: ArrayBuffer;
}

interface FaceDetectRequest {
  type: "faceDetect";
  requestId: number;
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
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
  faces?: FaceRestoreTarget[];
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
}

interface ColorizeRequest {
  type: "colorize";
  requestId: number;
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  saturationPct: number;
  blendPct: number;
  imageRgba: ArrayBuffer;
  maskRgba?: ArrayBuffer;
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
}

interface EstimateDepthRequest {
  type: "estimateDepth";
  requestId: number;
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
}

interface LensBlurRequest {
  type: "lensBlur";
  requestId: number;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  depthMap: ArrayBuffer;
  depthWidth: number;
  depthHeight: number;
  aperturePct: number;
  focusDepthPct: number;
  focusRangePct: number;
  bokehBoostPct: number;
  refineMask?: ArrayBuffer;
  rowsPerChunk?: number;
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
  rowsPerChunk?: number;
}

interface HealRequest {
  type: "heal";
  requestId: number;
  width: number;
  height: number;
  blendMode: HealBlendMode;
  targetRgba: ArrayBuffer;
  sourceRgba: ArrayBuffer;
  maskAlpha: ArrayBuffer;
  maxIterations?: number;
}

interface CutoutRequest {
  type: "cutout";
  requestId: number;
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  postProcess?: CutoutPostProcessOptions;
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
}

interface SegmentEncodeRequest {
  type: "segmentEncode";
  requestId: number;
  ortPath: string;
  engine: Engine;
  imageVersion: number;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
}

interface SegmentDecodeRequest {
  type: "segmentDecode";
  requestId: number;
  ortPath: string;
  engine: Engine;
  imageVersion: number;
  points: SegmentPromptPoint[];
  previewMode?: boolean;
  maxDecodeDim?: number;
  sessionCreateTimeoutMs?: number;
  inferenceTimeoutMs?: number;
}

interface SegmentMaterializeRequest {
  type: "segmentMaterialize";
  requestId: number;
  imageVersion: number;
  decodeId?: number;
}

interface ClearSegmentEmbeddingRequest {
  type: "clearSegmentEmbedding";
  requestId: number;
}

interface ClearCacheRequest {
  type: "clearCache";
  requestId: number;
  modelKey?: ModelKey;
}

interface PrefetchModelRequest {
  type: "prefetchModel";
  requestId: number;
  ortPath: string;
  modelKey: ModelKey;
}

interface CancelRequest {
  type: "cancel";
  requestId: number;
}

type WorkerRequest =
  | InpaintRequest
  | EnhanceRequest
  | FaceDetectRequest
  | FaceRestoreRequest
  | ColorizeRequest
  | EstimateDepthRequest
  | LensBlurRequest
  | SharpenRequest
  | HealRequest
  | CutoutRequest
  | SegmentEncodeRequest
  | SegmentDecodeRequest
  | SegmentMaterializeRequest
  | ClearSegmentEmbeddingRequest
  | ClearCacheRequest
  | PrefetchModelRequest
  | CancelRequest;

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
const sessionCache = new LruSessionCache<ort.InferenceSession>(
  DEFAULT_SESSION_CACHE_CAPACITY,
  DEFAULT_SESSION_CACHE_MAX_BYTES
);
const inFlightRequestIds = new Set<number>();
const cancelledRequestIds = new Set<number>();
const activeDownloadControllers = new Map<number, AbortController>();

interface VerifiedCacheEntry {
  sha256: string;
  byteLength: number;
}

const verifiedCacheEntries = new Map<string, VerifiedCacheEntry>();
let legacyCacheCleanupPromise: Promise<void> | null = null;

function cleanupLegacyModelCachesOnce(): Promise<void> {
  if (!legacyCacheCleanupPromise) {
    legacyCacheCleanupPromise = (async () => {
      if (typeof caches === "undefined") return;
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter(k => k.startsWith("migan-model-") && k !== MODEL_CACHE_NAME)
            .map(k => caches.delete(k))
        );
      } catch {
        // Ignore legacy cache cleanup errors so model loading can proceed.
      }
    })();
  }
  return legacyCacheCleanupPromise;
}

interface CachedSegmentEmbedding {
  imageVersion: number;
  width: number;
  height: number;
  resizedW: number;
  resizedH: number;
  imageEmbeddings: ort.Tensor;
  imagePositionalEmbeddings: ort.Tensor;
}

interface CachedSegmentLogitPlane {
  imageVersion: number;
  decodeId: number;
  logits: Float32Array;
  maskW: number;
  maskH: number;
  resizedW: number;
  resizedH: number;
  width: number;
  height: number;
  iouScore: number;
  engine: Engine;
}

let cachedSegmentEmbedding: CachedSegmentEmbedding | null = null;
let cachedSegmentLogits: CachedSegmentLogitPlane | null = null;
let segmentDecodeSeq = 0;

function disposeSegmentEmbedding(): void {
  cachedSegmentLogits = null;
  if (!cachedSegmentEmbedding) return;
  for (const tensor of [
    cachedSegmentEmbedding.imageEmbeddings,
    cachedSegmentEmbedding.imagePositionalEmbeddings
  ]) {
    try {
      tensor.dispose();
    } catch {
      // Ignore already-disposed tensors.
    }
  }
  cachedSegmentEmbedding = null;
}

function isCancelled(requestId: number): boolean {
  return cancelledRequestIds.has(requestId);
}

function throwIfCancelled(requestId: number): void {
  if (cancelledRequestIds.has(requestId)) {
    throw new WorkerCancelledError(requestId);
  }
}

export async function streamDownload(
  requestId: number,
  url: string,
  label: string,
  maxBytes: number,
  timeoutMs: number = MODEL_DOWNLOAD_TIMEOUT_MS,
  onProgress?: (loaded: number, total: number) => void
): Promise<Uint8Array<ArrayBuffer>> {
  throwIfCancelled(requestId);
  const controller = new AbortController();
  activeDownloadControllers.set(requestId, controller);
  let timedOut = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const onAbort = () => {
    void activeReader?.cancel().catch(() => {});
  };
  controller.signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void activeReader?.cancel().catch(() => {});
  }, timeoutMs);

  try {
    const res = await fetch(url, { signal: controller.signal });
    throwIfCancelled(requestId);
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
    const rawEncoding = res.headers.get("content-encoding");
    const hasContentEncoding = Boolean(
      rawEncoding && rawEncoding.trim() !== "" && rawEncoding.trim().toLowerCase() !== "identity"
    );
    const total =
      !hasContentEncoding && Number.isFinite(parsedContentLength) && parsedContentLength > 0
        ? parsedContentLength
        : 0;

    const reader = res.body?.getReader();
    if (!reader) {
      const buf = new Uint8Array(await res.arrayBuffer());
      if (timedOut) {
        throw new Error(`Download timed out for ${label} after ${timeoutMs}ms`);
      }
      throwIfCancelled(requestId);
      if (buf.byteLength > maxBytes) {
        throw new Error(`Model ${label} exceeds maximum allowed size (${buf.byteLength} > ${maxBytes} bytes)`);
      }
      return buf;
    }

    activeReader = reader;
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    const nowFn = () =>
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    let hasEmittedProgress = false;
    let lastEmitTime = -Infinity;
    let lastEmitPct = -1;
    let lastEmitLoaded = -1;

    const emitProgress = (currentLoaded: number, force = false) => {
      const reportedTotal = total > 0 && currentLoaded <= total ? total : 0;
      const currentPct = reportedTotal > 0 ? Math.floor((currentLoaded * 100) / reportedTotal) : -1;
      const now = nowFn();

      if (!force && hasEmittedProgress) {
        const elapsedEnough = now - lastEmitTime >= PROGRESS_THROTTLE_INTERVAL_MS;
        const pctIncreased = currentPct >= 0 && currentPct > lastEmitPct;
        if (!elapsedEnough && !pctIncreased) {
          return;
        }
      }
      if (force && hasEmittedProgress && currentLoaded === lastEmitLoaded) {
        return;
      }

      hasEmittedProgress = true;
      lastEmitTime = now;
      lastEmitPct = currentPct;
      lastEmitLoaded = currentLoaded;

      if (onProgress) {
        onProgress(currentLoaded, reportedTotal);
      } else if (typeof self !== "undefined" && typeof self.postMessage === "function") {
        self.postMessage({ type: "progress", requestId, loaded: currentLoaded, total: reportedTotal, label });
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) {
        throw new Error(`Download timed out for ${label} after ${timeoutMs}ms`);
      }
      throwIfCancelled(requestId);
      if (done) break;
      const nextLoaded = loaded + value.byteLength;
      if (nextLoaded > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new Error(`Model ${label} exceeds maximum allowed size (> ${maxBytes} bytes)`);
      }
      chunks.push(value);
      loaded = nextLoaded;
      emitProgress(loaded, false);
    }
    if (loaded > 0) {
      emitProgress(loaded, true);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch (err) {
    if (isCancelled(requestId)) {
      throw new WorkerCancelledError(requestId);
    }
    if (timedOut) {
      throw new Error(`Download timed out for ${label} after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
    if (activeDownloadControllers.get(requestId) === controller) {
      activeDownloadControllers.delete(requestId);
    }
    activeReader = null;
  }
}

async function fetchModelWithProgress(
  requestId: number,
  ortPath: string,
  asset: ModelAsset,
  onProgress?: (loaded: number, total: number) => void
): Promise<Uint8Array<ArrayBuffer>> {
  const contentType = asset.localFile.endsWith(".json")
    ? "application/json"
    : "application/octet-stream";
  if (typeof caches !== "undefined") {
    try {
      await cleanupLegacyModelCachesOnce();
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(asset.url);
      if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        const verified = verifiedCacheEntries.get(asset.url);
        const alreadyVerified =
          verified !== undefined &&
          verified.sha256 === asset.sha256 &&
          verified.byteLength === bytes.byteLength;
        try {
          if (!alreadyVerified) {
            self.postMessage({ type: "status", requestId, message: `Verifying cached ${asset.label}…` });
            await verifyIntegrity(bytes, asset.sha256, asset.label);
            verifiedCacheEntries.set(asset.url, {
              sha256: asset.sha256,
              byteLength: bytes.byteLength
            });
          }
          if (parseContentLengthHeader(hit.headers) === null && typeof cache.put === "function") {
            try {
              await cache.put(
                asset.url,
                new Response(bytes, {
                  headers: {
                    "Content-Type": contentType,
                    "Content-Length": String(bytes.byteLength)
                  }
                })
              );
            } catch {
              // Ignore cache backfill write errors.
            }
          }
          return bytes;
        } catch {
          verifiedCacheEntries.delete(asset.url);
          await cache.delete(asset.url);
        }
      }
    } catch {
      // Cache API may be unavailable; fall through to network fetch.
    }
  }

  let merged: Uint8Array<ArrayBuffer> | null = null;

  self.postMessage({ type: "status", requestId, message: `Downloading ${asset.label}…` });
  if (asset.remoteOnly) {
    merged = await streamDownload(
      requestId,
      asset.url,
      asset.label,
      asset.maxBytes,
      MODEL_DOWNLOAD_TIMEOUT_MS,
      onProgress
    );
    throwIfCancelled(requestId);
    self.postMessage({ type: "status", requestId, message: `Verifying ${asset.label} SHA-256…` });
    await verifyIntegrity(merged, asset.sha256, asset.label);
  } else {
    // Prefer same-origin hosted models (e.g. GitHub Pages ./models/) before falling back to Hugging Face.
    const sameOriginUrl = new URL(`../models/${asset.localFile}`, ortPath).href;
    try {
      const candidate = await streamDownload(
        requestId,
        sameOriginUrl,
        asset.label,
        asset.maxBytes,
        MODEL_DOWNLOAD_TIMEOUT_MS,
        onProgress
      );
      throwIfCancelled(requestId);
      await verifyIntegrity(candidate, asset.sha256, asset.label);
      merged = candidate;
    } catch (err) {
      if (err instanceof WorkerCancelledError || isCancelled(requestId)) {
        throw new WorkerCancelledError(requestId);
      }
      merged = await streamDownload(
        requestId,
        asset.url,
        asset.label,
        asset.maxBytes,
        MODEL_DOWNLOAD_TIMEOUT_MS,
        onProgress
      );
      throwIfCancelled(requestId);
      self.postMessage({ type: "status", requestId, message: `Verifying ${asset.label} SHA-256…` });
      await verifyIntegrity(merged, asset.sha256, asset.label);
    }
  }

  throwIfCancelled(requestId);

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await cache.put(
        asset.url,
        new Response(merged, {
          headers: {
            "Content-Type": contentType,
            "Content-Length": String(merged.byteLength)
          }
        })
      );
      verifiedCacheEntries.set(asset.url, {
        sha256: asset.sha256,
        byteLength: merged.byteLength
      });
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
  asset: ModelAsset,
  sessionCreateTimeoutMs: number = SESSION_CREATE_TIMEOUT_MS
): Promise<{ session: ort.InferenceSession; effectiveEngine: Engine; gpuLabel: string }> {
  throwIfCancelled(requestId);
  if (!configured) {
    ort.env.wasm.wasmPaths = ortPath;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    ort.env.wasm.proxy = false;
    configured = true;
  }

  const { engine: effectiveEngine, gpuLabel } = await resolveEffectiveEngine(preferredEngine);
  throwIfCancelled(requestId);
  await sessionCache.evictOtherEngines(effectiveEngine);

  const key = `${effectiveEngine}:${asset.url}`;
  const warmSession = sessionCache.get(key);
  if (warmSession) {
    return { session: warmSession, effectiveEngine, gpuLabel };
  }

  const modelBytes = await fetchModelWithProgress(requestId, ortPath, asset);
  throwIfCancelled(requestId);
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
      session = await runWithTimeout(
        ort.InferenceSession.create(modelBytes, createOptions),
        sessionCreateTimeoutMs,
        `ONNX session initialization (${asset.label})`
      );
    } catch (err) {
      if (err instanceof WorkerTimeoutError || err instanceof WorkerCancelledError) {
        throw err;
      }
      if (sessionCache.size > 0) {
        await sessionCache.clear();
        throwIfCancelled(requestId);
        session = await runWithTimeout(
          ort.InferenceSession.create(modelBytes, createOptions),
          sessionCreateTimeoutMs,
          `ONNX session initialization (${asset.label})`
        );
      } else {
        throw err;
      }
    }
    await sessionCache.set(key, session, asset.maxBytes);
    throwIfCancelled(requestId);
    return { session, effectiveEngine, gpuLabel };
  } catch (err) {
    if (err instanceof WorkerTimeoutError || err instanceof WorkerCancelledError) {
      throw err;
    }
    if (effectiveEngine === "webgpu") {
      const reason = err instanceof Error ? err.message : String(err);
      self.postMessage({
        type: "status",
        requestId,
        message: `WebGPU failed (${reason}); falling back to WASM…`
      });
      await sessionCache.evictOtherEngines("wasm");
      throwIfCancelled(requestId);
      const fallback = await runWithTimeout(
        ort.InferenceSession.create(modelBytes, {
          graphOptimizationLevel: "all",
          executionProviders: ["wasm"]
        }),
        sessionCreateTimeoutMs,
        `ONNX WASM session initialization (${asset.label})`
      );
      await sessionCache.set(`wasm:${asset.url}`, fallback, asset.maxBytes);
      throwIfCancelled(requestId);
      return { session: fallback, effectiveEngine: "wasm", gpuLabel: "" };
    }
    throw err;
  }
}

async function runWithWasmFallback<T>(
  options: {
    requestId: number;
    ortPath: string;
    asset: ModelAsset;
    session: ort.InferenceSession;
    effectiveEngine: Engine;
    failureLabel: string;
    sessionCreateTimeoutMs?: number;
    onEngineResolved?: (engine: Engine) => void;
    skipOnCancelOrTimeout?: boolean;
  },
  run: (activeSession: ort.InferenceSession, activeEngine: Engine) => Promise<T>
): Promise<{ output: T; session: ort.InferenceSession; effectiveEngine: Engine }> {
  let { session, effectiveEngine } = options;
  try {
    return { output: await run(session, effectiveEngine), session, effectiveEngine };
  } catch (err) {
    if (options.skipOnCancelOrTimeout && (err instanceof WorkerCancelledError || err instanceof WorkerTimeoutError || isCancelled(options.requestId))) {
      throw err;
    }
    if (effectiveEngine !== "webgpu") throw err;
    const reason = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: "status", requestId: options.requestId, message: `${options.failureLabel} (${reason}); falling back to WASM…` });
    ({ session, effectiveEngine } = await getSession(options.requestId, options.ortPath, "wasm", options.asset, options.sessionCreateTimeoutMs));
    options.onEngineResolved?.(effectiveEngine);
    return { output: await run(session, effectiveEngine), session, effectiveEngine };
  }
}

export function buildLamaInputTensor(
  imageData: Uint8ClampedArray,
  maskData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstSize: number
): Float32Array {
  const plane = dstSize * dstSize;
  const out = new Float32Array(4 * plane);
  if (srcW === dstSize && srcH === dstSize) {
    const inv255 = 1 / 255;
    for (let idx = 0; idx < plane; idx++) {
      const p = idx * 4;
      if (maskData[p] < 128) {
        // LaMa expects masked region RGB zeroed out
        out[3 * plane + idx] = 1.0;
        continue;
      }
      out[idx] = imageData[p] * inv255;
      out[plane + idx] = imageData[p + 1] * inv255;
      out[2 * plane + idx] = imageData[p + 2] * inv255;
    }
    return out;
  }

  const scaleX = srcW / dstSize;
  const scaleY = srcH / dstSize;

  for (let y = 0; y < dstSize; y++) {
    const sy = Math.min(srcH - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = sy - y0;
    const my = Math.min(srcH - 1, Math.floor((y + 0.5) * scaleY));

    for (let x = 0; x < dstSize; x++) {
      const sx = Math.min(srcW - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = sx - x0;
      const mx = Math.min(srcW - 1, Math.floor((x + 0.5) * scaleX));

      const isHole = maskData[(my * srcW + mx) * 4] < 128 ? 1.0 : 0.0;
      const dstIdx = y * dstSize + x;
      out[3 * plane + dstIdx] = isHole;
      if (isHole > 0.5) {
        // LaMa expects masked region RGB zeroed out
        continue;
      }

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      const inv255 = 1 / 255;

      out[dstIdx] = (imageData[i00] * w00 + imageData[i10] * w10 + imageData[i01] * w01 + imageData[i11] * w11) * inv255;
      out[plane + dstIdx] = (imageData[i00 + 1] * w00 + imageData[i10 + 1] * w10 + imageData[i01 + 1] * w01 + imageData[i11 + 1] * w11) * inv255;
      out[2 * plane + dstIdx] = (imageData[i00 + 2] * w00 + imageData[i10 + 2] * w10 + imageData[i01 + 2] * w01 + imageData[i11 + 2] * w11) * inv255;
    }
  }
  return out;
}

export function lamaOutputToRgba(
  chw: Float32Array,
  srcSize: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  const srcPlane = srcSize * srcSize;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  if (dstW === srcSize && dstH === srcSize) {
    const gOff = srcPlane;
    const bOff = 2 * srcPlane;
    for (let idx = 0; idx < srcPlane; idx++) {
      const dst = idx * 4;
      const r = chw[idx];
      const g = chw[gOff + idx];
      const b = chw[bOff + idx];
      out[dst] = Number.isFinite(r) ? Math.round((r <= 0 ? 0 : r >= 1 ? 1 : r) * 255) : 0;
      out[dst + 1] = Number.isFinite(g) ? Math.round((g <= 0 ? 0 : g >= 1 ? 1 : g) * 255) : 0;
      out[dst + 2] = Number.isFinite(b) ? Math.round((b <= 0 ? 0 : b >= 1 ? 1 : b) * 255) : 0;
      out[dst + 3] = 255;
    }
    return out;
  }

  const scaleX = srcSize / dstW;
  const scaleY = srcSize / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcSize - 1, Math.max(0, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcSize - 1, y0 + 1);
    const wy = sy - y0;

    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcSize - 1, Math.max(0, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcSize - 1, x0 + 1);
      const wx = sx - x0;

      const i00 = y0 * srcSize + x0;
      const i10 = y0 * srcSize + x1;
      const i01 = y1 * srcSize + x0;
      const i11 = y1 * srcSize + x1;
      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;
      const dst = (y * dstW + x) * 4;

      for (let c = 0; c < 3; c++) {
        const off = c * srcPlane;
        const v = chw[off + i00] * w00 + chw[off + i10] * w10 + chw[off + i01] * w01 + chw[off + i11] * w11;
        const safe = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
        out[dst + c] = Math.round(safe * 255);
      }
      out[dst + 3] = 255;
    }
  }
  return out;
}

async function handleLamaInpaint(msg: InpaintRequest, onEngineResolved?: (engine: Engine) => void) {
  const { width: w, height: h, requestId } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;
  throwIfCancelled(requestId);
  const { session: initialSession, effectiveEngine: initialEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    LAMA_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(initialEngine);
  throwIfCancelled(requestId);

  const imageData = new Uint8ClampedArray(msg.imageRgba);
  const maskData = new Uint8ClampedArray(msg.maskRgba);
  const inputData = buildLamaInputTensor(imageData, maskData, w, h, LAMA_INPUT_SIZE);
  const inputTensor = new ort.Tensor("float32", inputData, [1, 4, LAMA_INPUT_SIZE, LAMA_INPUT_SIZE]);
  let outTensor: ort.Tensor | undefined;

  self.postMessage({
    type: "status",
    requestId,
    message: `Running LaMa HQ (${initialEngine.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} region…`
  });

  try {
    const { output, session: activeSession } = await runWithWasmFallback(
      {
        requestId,
        ortPath: msg.ortPath,
        asset: LAMA_MODEL,
        session: initialSession,
        effectiveEngine: initialEngine,
        failureLabel: "WebGPU LaMa outpaint failed",
        sessionCreateTimeoutMs,
        onEngineResolved,
        skipOnCancelOrTimeout: true
      },
      async (activeSess, activeEng) => {
        throwIfCancelled(requestId);
        const inputName = activeSess.inputNames.includes("input") ? "input" : activeSess.inputNames[0];
        return runWithTimeout(
          activeSess.run({ [inputName]: inputTensor }),
          inferenceTimeoutMs,
          `LaMa HQ inference (${activeEng.toUpperCase()})`
        );
      }
    );
    throwIfCancelled(requestId);
    const outputName = activeSession.outputNames.includes("output") ? "output" : activeSession.outputNames[0];
    outTensor = output[outputName];
    if (
      !outTensor ||
      outTensor.type !== "float32" ||
      outTensor.dims.length !== 4 ||
      outTensor.dims[1] !== 3 ||
      outTensor.dims[2] !== LAMA_INPUT_SIZE ||
      outTensor.dims[3] !== LAMA_INPUT_SIZE
    ) {
      throw new Error(
        `Unexpected LaMa output shape: ${outTensor?.type ?? "none"} [${outTensor?.dims?.join(", ") ?? "none"}]`
      );
    }

    const outRgba = lamaOutputToRgba(
      outTensor.data as Float32Array,
      LAMA_INPUT_SIZE,
      LAMA_INPUT_SIZE,
      LAMA_INPUT_SIZE
    );
    throwIfCancelled(requestId);
    self.postMessage(
      { type: "result", requestId, rgba: outRgba.buffer, width: LAMA_INPUT_SIZE, height: LAMA_INPUT_SIZE },
      { transfer: [outRgba.buffer] }
    );
  } finally {
    inputTensor.dispose();
    outTensor?.dispose();
  }
}

async function handleInpaint(msg: InpaintRequest, onEngineResolved?: (engine: Engine) => void) {
  if (msg.modelKey === "lama") {
    return handleLamaInpaint(msg, onEngineResolved);
  }
  const { width: w, height: h, requestId } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;
  throwIfCancelled(requestId);
  const { session: initialSession, effectiveEngine: initialEngine } = await getSession(requestId, msg.ortPath, msg.engine, MIGAN_MODEL, sessionCreateTimeoutMs);
  onEngineResolved?.(initialEngine);
  throwIfCancelled(requestId);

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

  throwIfCancelled(requestId);
  self.postMessage({
    type: "status",
    requestId,
    message: `Running MI-GAN (${initialEngine.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} ROI…`
  });

  const imgTensor = new ort.Tensor("uint8", rgb, [1, 3, h, w]);
  const maskTensor = new ort.Tensor("uint8", mask, [1, 1, h, w]);
  let outTensor: ort.Tensor | undefined;

  try {
    throwIfCancelled(requestId);
    const { output, session: activeSession } = await runWithWasmFallback(
      {
        requestId,
        ortPath: msg.ortPath,
        asset: MIGAN_MODEL,
        session: initialSession,
        effectiveEngine: initialEngine,
        failureLabel: "WebGPU MI-GAN inference failed",
        sessionCreateTimeoutMs,
        onEngineResolved,
        skipOnCancelOrTimeout: true
      },
      async (activeSess, activeEng) => {
        throwIfCancelled(requestId);
        return runWithTimeout(
          activeSess.run({ image: imgTensor, mask: maskTensor }),
          inferenceTimeoutMs,
          `MI-GAN inference (${activeEng.toUpperCase()})`
        );
      }
    );
    throwIfCancelled(requestId);
    const outputName = activeSession.outputNames.includes("result") ? "result" : activeSession.outputNames[0];
    outTensor = output[outputName];
    if (
      !outTensor ||
      outTensor.type !== "uint8" ||
      outTensor.dims.length !== 4 ||
      outTensor.dims[1] !== 3 ||
      outTensor.dims[2] !== h ||
      outTensor.dims[3] !== w
    ) {
      throw new Error(
        `Unexpected MI-GAN output shape: ${outTensor?.type ?? "none"} [${outTensor?.dims?.join(", ") ?? "none"}]`
      );
    }

    const data = outTensor.data as Uint8Array;
    const outRgba = new Uint8ClampedArray(4 * pixels);
    for (let p = 0; p < pixels; p++) {
      outRgba[p * 4] = data[p];
      outRgba[p * 4 + 1] = data[pixels + p];
      outRgba[p * 4 + 2] = data[2 * pixels + p];
      outRgba[p * 4 + 3] = mask[p] === 0 ? 255 : imageData[p * 4 + 3];
    }

    throwIfCancelled(requestId);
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
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;
  const { scale, tile, overlap, padMultiple } = spec;
  const outW = w * scale;
  const outH = h * scale;
  const outPixels = outW * outH;
  if (outPixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Upscaled output (${outW.toLocaleString()} × ${outH.toLocaleString()} = ${(outPixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard. Crop the image first or use 2×.`
    );
  }

  throwIfCancelled(requestId);
  let { session, effectiveEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    spec,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(effectiveEngine);
  throwIfCancelled(requestId);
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
      throwIfCancelled(requestId);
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
        throwIfCancelled(requestId);
        let outMap: Record<string, ort.Tensor>;
        ({ output: outMap, session, effectiveEngine } = await runWithWasmFallback(
          { requestId, ortPath: msg.ortPath, asset: spec, session, effectiveEngine, failureLabel: "WebGPU execution failed", sessionCreateTimeoutMs, onEngineResolved },
          activeSession => {
            inputName = activeSession.inputNames[0];
            outputName = activeSession.outputNames[0];
            return runWithTimeout(activeSession.run({ [inputName]: inTensor }), inferenceTimeoutMs, `${spec.label} tile ${tileIdx}/${totalTiles}`);
          }
        ));
        throwIfCancelled(requestId);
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

  throwIfCancelled(requestId);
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

async function runYuNetFaceDetection(
  requestId: number,
  ortPath: string,
  requestedEngine: Engine,
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  sessionCreateTimeoutMs: number,
  inferenceTimeoutMs: number,
  onEngineResolved?: (engine: Engine) => void,
  onModelKeyChange?: (key: ModelKey) => void
): Promise<{ faces: DetectedFace[]; effectiveEngine: Engine }> {
  onModelKeyChange?.("faceDetect");
  let { session: detectSession, effectiveEngine: detectEngine } = await getSession(
    requestId,
    ortPath,
    requestedEngine,
    FACE_DETECT_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(detectEngine);
  throwIfCancelled(requestId);

  self.postMessage({
    type: "status",
    requestId,
    message: `Detecting faces (${detectEngine.toUpperCase()})…`
  });

  const { data: yunetData, scale: yunetScale } = prepareYuNetInput(srcRgba, w, h, YUNET_INPUT_SIZE);
  const detectInTensor = new ort.Tensor("float32", yunetData, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE]);
  let detectOutputs: Record<string, ort.Tensor> | undefined;

  try {
    const runDetect = async (activeSession: ort.InferenceSession, eng: Engine) => {
      throwIfCancelled(requestId);
      const inName = activeSession.inputNames[0];
      return runWithTimeout(
        activeSession.run({ [inName]: detectInTensor }),
        inferenceTimeoutMs,
        `Face detection inference (${eng.toUpperCase()})`
      );
    };

    try {
      detectOutputs = await runDetect(detectSession, detectEngine);
    } catch (err) {
      if (err instanceof WorkerCancelledError || err instanceof WorkerTimeoutError || isCancelled(requestId)) {
        throw err;
      }
      if (detectEngine === "webgpu") {
        const reason = err instanceof Error ? err.message : String(err);
        self.postMessage({
          type: "status",
          requestId,
          message: `WebGPU face detection failed (${reason}); falling back to WASM…`
        });
        const fallback = await getSession(
          requestId,
          ortPath,
          "wasm",
          FACE_DETECT_MODEL,
          sessionCreateTimeoutMs
        );
        detectSession = fallback.session;
        detectEngine = fallback.effectiveEngine;
        onEngineResolved?.(detectEngine);
        throwIfCancelled(requestId);
        detectOutputs = await runDetect(detectSession, detectEngine);
      } else {
        throw err;
      }
    }

    throwIfCancelled(requestId);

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

    const faces = decodeYuNetDetections(rawHeads as YuNetRawOutputs, w, h, yunetScale);
    return { faces, effectiveEngine: detectEngine };
  } finally {
    detectInTensor.dispose();
    if (detectOutputs) {
      for (const tensor of Object.values(detectOutputs)) {
        tensor?.dispose();
      }
    }
  }
}

async function handleFaceDetect(
  msg: FaceDetectRequest,
  onEngineResolved?: (engine: Engine) => void,
  onModelKeyChange?: (key: ModelKey) => void
) {
  const { width: w, height: h, requestId } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  throwIfCancelled(requestId);
  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const { faces, effectiveEngine } = await runYuNetFaceDetection(
    requestId,
    msg.ortPath,
    msg.engine,
    srcRgba,
    w,
    h,
    sessionCreateTimeoutMs,
    inferenceTimeoutMs,
    onEngineResolved,
    onModelKeyChange
  );

  throwIfCancelled(requestId);
  self.postMessage({
    type: "faceDetected",
    requestId,
    faces,
    width: w,
    height: h,
    engine: effectiveEngine
  });
}

async function handleFaceRestore(
  msg: FaceRestoreRequest,
  onEngineResolved?: (engine: Engine) => void,
  onModelKeyChange?: (key: ModelKey) => void
) {
  const { width: w, height: h, requestId, fidelityPct, blendPct } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  throwIfCancelled(requestId);
  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const maskRgba = msg.maskRgba ? new Uint8ClampedArray(msg.maskRgba) : undefined;

  let preferredRestoreEngine: Engine = msg.engine;
  let targets: FaceRestoreTarget[];

  if (Array.isArray(msg.faces)) {
    targets = msg.faces.map(target => ({
      face: target.face,
      fidelityPct: Number.isFinite(target.fidelityPct) ? target.fidelityPct : fidelityPct,
      blendPct: Number.isFinite(target.blendPct) ? target.blendPct : blendPct
    }));
  } else {
    // Stage 1: Local ONNX face detection (YuNet) when caller did not provide pre-detected faces
    const detected = await runYuNetFaceDetection(
      requestId,
      msg.ortPath,
      msg.engine,
      srcRgba,
      w,
      h,
      sessionCreateTimeoutMs,
      inferenceTimeoutMs,
      onEngineResolved,
      onModelKeyChange
    );
    preferredRestoreEngine = detected.effectiveEngine;
    targets = detected.faces.map(face => ({
      face,
      fidelityPct,
      blendPct
    }));
  }

  throwIfCancelled(requestId);
  if (targets.length === 0) {
    const unchanged = new Uint8ClampedArray(srcRgba);
    self.postMessage(
      {
        type: "result",
        requestId,
        rgba: unchanged.buffer,
        width: w,
        height: h,
        facesDetected: 0,
        facesRestored: 0,
        facesSkippedByMask: 0
      },
      { transfer: [unchanged.buffer] }
    );
    return;
  }

  // Pre-compute alignment and skip faces with zero masked pixels BEFORE loading CodeFormer
  const activeWork: Array<{
    target: FaceRestoreTarget;
    srcToAligned: ReturnType<typeof estimateSimilarityTransform>;
  }> = [];
  let facesSkippedByMask = 0;

  for (const target of targets) {
    const srcToAligned = estimateSimilarityTransform(
      target.face.landmarks,
      FFHQ_TEMPLATE_512,
      target.face,
      FACE_RESTORE_INPUT_SIZE
    );
    if (maskRgba && !doesAlignedFaceOverlapMask(srcToAligned, maskRgba, w, h, FACE_RESTORE_INPUT_SIZE)) {
      facesSkippedByMask += 1;
      continue;
    }
    activeWork.push({ target, srcToAligned });
  }

  throwIfCancelled(requestId);
  if (activeWork.length === 0) {
    const unchanged = new Uint8ClampedArray(srcRgba);
    self.postMessage(
      {
        type: "result",
        requestId,
        rgba: unchanged.buffer,
        width: w,
        height: h,
        facesDetected: targets.length,
        facesRestored: 0,
        facesSkippedByMask
      },
      { transfer: [unchanged.buffer] }
    );
    return;
  }

  // Stage 2: Local ONNX 512x512 face restoration (CodeFormer)
  onModelKeyChange?.("faceRestore");
  let { session: restoreSession, effectiveEngine: restoreEngine } = await getSession(
    requestId,
    msg.ortPath,
    preferredRestoreEngine,
    FACE_RESTORE_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(restoreEngine);
  throwIfCancelled(requestId);

  const outRgba = new Uint8ClampedArray(srcRgba);

  for (let i = 0; i < activeWork.length; i++) {
    throwIfCancelled(requestId);
    const { target, srcToAligned } = activeWork[i];
    const clampedFidelity = Math.max(0, Math.min(1, target.fidelityPct / 100));
    const faceBlendPct = Math.max(0, Math.min(100, target.blendPct));
    self.postMessage({
      type: "tileProgress",
      requestId,
      current: i + 1,
      total: activeWork.length,
      message: `Restoring face ${i + 1} / ${activeWork.length} (${restoreEngine.toUpperCase()})…`
    });

    const cropTensorData = extractAlignedFaceTensor(srcRgba, w, h, srcToAligned, FACE_RESTORE_INPUT_SIZE);

    const xTensor = new ort.Tensor("float32", cropTensorData, [1, 3, FACE_RESTORE_INPUT_SIZE, FACE_RESTORE_INPUT_SIZE]);
    let wTensor: ort.Tensor | undefined;
    let restoreOutputs: Record<string, ort.Tensor> | undefined;

    try {
      throwIfCancelled(requestId);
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

      const runRestore = async (activeSession: ort.InferenceSession, eng: Engine) => {
        throwIfCancelled(requestId);
        return runWithTimeout(
          activeSession.run(buildFeeds(activeSession)),
          inferenceTimeoutMs,
          `Face restoration inference ${i + 1}/${activeWork.length} (${eng.toUpperCase()})`
        );
      };

      try {
        restoreOutputs = await runRestore(restoreSession, restoreEngine);
      } catch (err) {
        if (err instanceof WorkerCancelledError || err instanceof WorkerTimeoutError || isCancelled(requestId)) {
          throw err;
        }
        if (restoreEngine === "webgpu") {
          const reason = err instanceof Error ? err.message : String(err);
          self.postMessage({
            type: "status",
            requestId,
            message: `WebGPU face restoration failed (${reason}); falling back to WASM…`
          });
          const fallback = await getSession(
            requestId,
            msg.ortPath,
            "wasm",
            FACE_RESTORE_MODEL,
            sessionCreateTimeoutMs
          );
          restoreSession = fallback.session;
          restoreEngine = fallback.effectiveEngine;
          onEngineResolved?.(restoreEngine);
          throwIfCancelled(requestId);
          restoreOutputs = await runRestore(restoreSession, restoreEngine);
        } else {
          throw err;
        }
      }

      throwIfCancelled(requestId);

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
        faceBlendPct,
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

  throwIfCancelled(requestId);
  self.postMessage(
    {
      type: "result",
      requestId,
      rgba: outRgba.buffer,
      width: w,
      height: h,
      facesDetected: targets.length,
      facesRestored: activeWork.length,
      facesSkippedByMask
    },
    { transfer: [outRgba.buffer] }
  );
}

async function handleColorize(msg: ColorizeRequest, onEngineResolved?: (engine: Engine) => void) {
  const { width: w, height: h, requestId } = msg;
  const saturationPct = Number.isFinite(msg.saturationPct) ? msg.saturationPct : 100;
  const blendPct = Number.isFinite(msg.blendPct) ? msg.blendPct : 90;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;

  throwIfCancelled(requestId);
  if (w <= 0 || h <= 0) {
    throw new Error(`Invalid colorize dimensions: ${w} × ${h}`);
  }
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const maskRgba = msg.maskRgba ? new Uint8ClampedArray(msg.maskRgba) : undefined;

  const { session: initialSession, effectiveEngine: initialEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    COLORIZE_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(initialEngine);
  throwIfCancelled(requestId);

  self.postMessage({
    type: "status",
    requestId,
    message: `Running AI Colorize (${initialEngine.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} image…`
  });

  const inputData = prepareColorizeInput(srcRgba, w, h, COLORIZE_INPUT_SIZE);
  const inputTensor = new ort.Tensor("float32", inputData, [1, 3, COLORIZE_INPUT_SIZE, COLORIZE_INPUT_SIZE]);
  let outputs: Record<string, ort.Tensor> | undefined;

  try {
    throwIfCancelled(requestId);
    const { output, session: activeSession } = await runWithWasmFallback(
      {
        requestId,
        ortPath: msg.ortPath,
        asset: COLORIZE_MODEL,
        session: initialSession,
        effectiveEngine: initialEngine,
        failureLabel: "WebGPU colorization failed",
        sessionCreateTimeoutMs,
        onEngineResolved,
        skipOnCancelOrTimeout: true
      },
      async (activeSess, activeEng) => {
        throwIfCancelled(requestId);
        const inputName = activeSess.inputNames.includes("gray_rgb") ? "gray_rgb" : activeSess.inputNames[0];
        return runWithTimeout(
          activeSess.run({ [inputName]: inputTensor }),
          inferenceTimeoutMs,
          `AI Colorize inference (${activeEng.toUpperCase()})`
        );
      }
    );
    outputs = output;
    throwIfCancelled(requestId);

    const outName = activeSession.outputNames.includes("ab") ? "ab" : activeSession.outputNames[0];
    const abTensor = outputs[outName];
    if (
      !abTensor ||
      abTensor.type !== "float32" ||
      abTensor.dims.length !== 4 ||
      abTensor.dims[1] !== 2 ||
      Number(abTensor.dims[2]) <= 0 ||
      Number(abTensor.dims[3]) <= 0
    ) {
      throw new Error(
        `Unexpected colorize output shape: ${abTensor?.type ?? "none"} [${abTensor?.dims?.join(", ") ?? "none"}]`
      );
    }

    const abH = Number(abTensor.dims[2]);
    const abW = Number(abTensor.dims[3]);
    const outRgba = applyColorizeAbToRgba(
      srcRgba,
      w,
      h,
      abTensor.data as Float32Array,
      abW,
      abH,
      saturationPct,
      blendPct,
      maskRgba
    );

    throwIfCancelled(requestId);
    self.postMessage(
      { type: "result", requestId, rgba: outRgba.buffer, width: w, height: h },
      { transfer: [outRgba.buffer] }
    );
  } finally {
    inputTensor.dispose();
    if (outputs) {
      for (const tensor of Object.values(outputs)) {
        try {
          tensor?.dispose();
        } catch {
          // Ignore disposal errors.
        }
      }
    }
  }
}

async function handleEstimateDepth(msg: EstimateDepthRequest, onEngineResolved?: (engine: Engine) => void) {
  const { width: w, height: h, requestId } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;

  throwIfCancelled(requestId);
  if (w <= 0 || h <= 0) {
    throw new Error(`Invalid depth estimation dimensions: ${w} × ${h}`);
  }
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const { session: initialSession, effectiveEngine: initialEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    DEPTH_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(initialEngine);
  throwIfCancelled(requestId);

  self.postMessage({
    type: "status",
    requestId,
    message: `Estimating scene depth (${initialEngine.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} image…`
  });

  const inputData = prepareDepthInput(srcRgba, w, h, DEPTH_INPUT_SIZE);
  const inputTensor = new ort.Tensor("float32", inputData, [1, 3, DEPTH_INPUT_SIZE, DEPTH_INPUT_SIZE]);
  let outputs: Record<string, ort.Tensor> | undefined;

  try {
    throwIfCancelled(requestId);
    const { output, session: activeSession, effectiveEngine } = await runWithWasmFallback(
      {
        requestId,
        ortPath: msg.ortPath,
        asset: DEPTH_MODEL,
        session: initialSession,
        effectiveEngine: initialEngine,
        failureLabel: "WebGPU depth estimation failed",
        sessionCreateTimeoutMs,
        onEngineResolved,
        skipOnCancelOrTimeout: true
      },
      async (activeSess, activeEng) => {
        throwIfCancelled(requestId);
        const inputName = activeSess.inputNames.includes("pixel_values")
          ? "pixel_values"
          : activeSess.inputNames[0];
        return runWithTimeout(
          activeSess.run({ [inputName]: inputTensor }),
          inferenceTimeoutMs,
          `Depth estimation inference (${activeEng.toUpperCase()})`
        );
      }
    );
    outputs = output;
    throwIfCancelled(requestId);

    const outName = activeSession.outputNames.includes("predicted_depth")
      ? "predicted_depth"
      : activeSession.outputNames[0];
    const depthTensor = outputs[outName];
    if (!depthTensor || depthTensor.type !== "float32" || depthTensor.dims.length < 2) {
      throw new Error(
        `Unexpected depth output shape: ${depthTensor?.type ?? "none"} [${depthTensor?.dims?.join(", ") ?? "none"}]`
      );
    }

    const rawH = Number(depthTensor.dims[depthTensor.dims.length - 2]);
    const rawW = Number(depthTensor.dims[depthTensor.dims.length - 1]);
    if (rawW <= 0 || rawH <= 0) {
      throw new Error(`Invalid depth output dimensions: ${rawW} × ${rawH}`);
    }

    const { width: depthW, height: depthH } = computeDepthMapDimensions(w, h, DEPTH_INPUT_SIZE);
    const normalized = normalizeDepthMap(depthTensor.data as Float32Array, rawW, rawH, depthW, depthH);

    throwIfCancelled(requestId);
    self.postMessage(
      {
        type: "depthResult",
        requestId,
        depth: normalized.buffer,
        width: depthW,
        height: depthH,
        engine: effectiveEngine
      },
      { transfer: [normalized.buffer] }
    );
  } finally {
    inputTensor.dispose();
    if (outputs) {
      for (const tensor of Object.values(outputs)) {
        try {
          tensor?.dispose();
        } catch {
          // Ignore disposal errors.
        }
      }
    }
  }
}

async function handleLensBlur(msg: LensBlurRequest) {
  const {
    requestId,
    width: w,
    height: h,
    depthWidth,
    depthHeight,
    aperturePct,
    focusDepthPct,
    focusRangePct,
    bokehBoostPct,
    rowsPerChunk
  } = msg;
  throwIfCancelled(requestId);
  if (w <= 0 || h <= 0) {
    throw new Error(`Invalid lens blur dimensions: ${w} × ${h}`);
  }
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  self.postMessage({
    type: "status",
    requestId,
    message: `Rendering full-resolution Lens Blur on ${w.toLocaleString()} × ${h.toLocaleString()} image…`
  });

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const depth = new Float32Array(msg.depthMap);
  const refineMask = msg.refineMask ? new Float32Array(msg.refineMask) : undefined;

  try {
    const outRgba = await renderDepthLensBlurChunked(
      srcRgba,
      w,
      h,
      depth,
      depthWidth,
      depthHeight,
      { aperturePct, focusDepthPct, focusRangePct, bokehBoostPct },
      {
        refineMask,
        rowsPerChunk,
        shouldCancel: () => isCancelled(requestId),
        onProgress: (completedRows, totalRows) => {
          if (isCancelled(requestId)) return;
          const pct = totalRows > 0 ? Math.min(100, Math.round((completedRows / totalRows) * 100)) : 100;
          self.postMessage({
            type: "tileProgress",
            requestId,
            current: completedRows,
            total: Math.max(1, totalRows),
            message: `Applying Lens Blur… ${pct}%`
          });
        }
      }
    );
    throwIfCancelled(requestId);
    self.postMessage(
      { type: "result", requestId, rgba: outRgba.buffer, width: w, height: h },
      { transfer: [outRgba.buffer] }
    );
  } catch (err) {
    if (isCancelled(requestId) || (err instanceof Error && err.name === "AbortError")) {
      throw new WorkerCancelledError(requestId);
    }
    throw err;
  }
}

async function handleSharpen(msg: SharpenRequest) {
  const { requestId, width, height, detailPct, grainPct, imageRgba, maskRgba, rowsPerChunk } = msg;
  throwIfCancelled(requestId);
  const srcRgba = new Uint8ClampedArray(imageRgba);
  const mask = maskRgba ? new Uint8ClampedArray(maskRgba) : undefined;
  const label = grainPct > 0 ? "Sharpen + Grain" : "Sharpen";

  try {
    const outRgba = await applySharpenAndGrainChunked(srcRgba, width, height, detailPct, grainPct, {
      maskRgba: mask,
      rowsPerChunk,
      shouldCancel: () => isCancelled(requestId),
      onProgress: (completedRows, totalRows) => {
        if (isCancelled(requestId)) return;
        const pct = totalRows > 0 ? Math.min(100, Math.round((completedRows / totalRows) * 100)) : 100;
        self.postMessage({
          type: "tileProgress",
          requestId,
          current: completedRows,
          total: Math.max(1, totalRows),
          message: `Applying ${label}… ${pct}%`
        });
      }
    });
    throwIfCancelled(requestId);
    self.postMessage(
      { type: "result", requestId, rgba: outRgba.buffer, width, height },
      { transfer: [outRgba.buffer] }
    );
  } catch (err) {
    if (isCancelled(requestId) || (err instanceof Error && err.name === "AbortError")) {
      throw new WorkerCancelledError(requestId);
    }
    throw err;
  }
}

async function handleHeal(msg: HealRequest) {
  const { requestId, width, height, blendMode, targetRgba, sourceRgba, maskAlpha, maxIterations } = msg;
  throwIfCancelled(requestId);

  try {
    const outRgba = await poissonHealRoiChunked({
      targetRgba: new Uint8ClampedArray(targetRgba),
      sourceRgba: new Uint8ClampedArray(sourceRgba),
      maskAlpha: new Uint8Array(maskAlpha),
      width,
      height,
      blendMode,
      maxIterations,
      shouldCancel: () => isCancelled(requestId),
      onProgress: (completed, total) => {
        if (isCancelled(requestId)) return;
        const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 100;
        self.postMessage({
          type: "tileProgress",
          requestId,
          current: completed,
          total: Math.max(1, total),
          message: `Blending healing brush… ${pct}%`
        });
      }
    });
    throwIfCancelled(requestId);
    self.postMessage(
      { type: "result", requestId, rgba: outRgba.buffer, width, height },
      { transfer: [outRgba.buffer] }
    );
  } catch (err) {
    if (isCancelled(requestId) || err instanceof HealCancelledError) {
      throw new WorkerCancelledError(requestId);
    }
    throw err;
  }
}

async function handleCutout(msg: CutoutRequest, onEngineResolved?: (engine: Engine) => void) {
  const { width: w, height: h, requestId } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  throwIfCancelled(requestId);
  let { session, effectiveEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    CUTOUT_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(effectiveEngine);
  throwIfCancelled(requestId);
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
      throwIfCancelled(requestId);
      const inputName = activeSession.inputNames[0];
      const outputName = activeSession.outputNames[0];
      self.postMessage({
        type: "status",
        requestId,
        message: `Removing background (${eng.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} image…`
      });
      const outMap = await runWithTimeout(
        activeSession.run({ [inputName]: inTensor }),
        inferenceTimeoutMs,
        `Cutout inference (${eng.toUpperCase()})`
      );
      throwIfCancelled(requestId);
      return outMap[outputName];
    };

    ({ output: outTensor, session, effectiveEngine } = await runWithWasmFallback(
      { requestId, ortPath: msg.ortPath, asset: CUTOUT_MODEL, session, effectiveEngine, failureLabel: "WebGPU execution failed", sessionCreateTimeoutMs, onEngineResolved, skipOnCancelOrTimeout: true },
      runInference
    ));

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

    if (msg.postProcess) {
      const {
        threshold,
        feather,
        shiftEdge = 0,
        decontaminate = 0,
        outline,
        trimToSubject
      } = msg.postProcess;

      throwIfCancelled(requestId);
      const refinedMatte = refineAlphaMatte(
        fullAlpha,
        w,
        h,
        threshold,
        feather,
        undefined,
        shiftEdge
      );

      throwIfCancelled(requestId);
      const fgRgba =
        decontaminate > 0
          ? decontaminateForegroundRgba(srcRgba, refinedMatte, w, h, decontaminate)
          : srcRgba;

      throwIfCancelled(requestId);
      const outlineActive = Boolean(
        outline && outline.enabled && outline.width > 0 && outline.opacity > 0
      );
      const trimActive = Boolean(trimToSubject && trimToSubject.enabled);

      let outRgba: Uint8ClampedArray;
      let outWidth = w;
      let outHeight = h;

      if (outlineActive || trimActive) {
        const composited = compositeCutoutResult(fgRgba, refinedMatte, w, h, {
          backdrop: { mode: "transparent" },
          outline: outlineActive ? outline : undefined,
          trim: trimActive ? trimToSubject : undefined
        });
        outRgba = composited.rgba;
        outWidth = composited.width;
        outHeight = composited.height;
      } else {
        outRgba = applyAlphaMatteToRgba(fgRgba, refinedMatte);
      }

      throwIfCancelled(requestId);
      self.postMessage(
        {
          type: "cutoutResult",
          requestId,
          rgba: outRgba.buffer,
          width: outWidth,
          height: outHeight,
          engine: effectiveEngine
        },
        { transfer: [outRgba.buffer] }
      );
      return;
    }

    throwIfCancelled(requestId);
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

async function handleSegmentEncode(
  msg: SegmentEncodeRequest,
  onEngineResolved?: (engine: Engine) => void
) {
  const { width: w, height: h, requestId, imageVersion } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;
  const pixels = w * h;
  if (pixels > MAX_OUTPUT_PIXELS) {
    throw new Error(
      `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${(pixels / 1e6).toFixed(1)} MP) exceeds the ${(MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard.`
    );
  }

  throwIfCancelled(requestId);
  if (
    cachedSegmentEmbedding &&
    cachedSegmentEmbedding.imageVersion === imageVersion &&
    cachedSegmentEmbedding.width === w &&
    cachedSegmentEmbedding.height === h
  ) {
    self.postMessage({
      type: "segmentEncoded",
      requestId,
      imageVersion,
      width: w,
      height: h,
      engine: msg.engine,
      cached: true
    });
    return;
  }

  let { session, effectiveEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    SAM_ENCODER_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(effectiveEngine);
  throwIfCancelled(requestId);

  if (session.inputNames.length < 1 || session.outputNames.length < 2) {
    throw new Error(`Invalid ONNX model I/O contract for ${SAM_ENCODER_MODEL.label}`);
  }

  self.postMessage({
    type: "status",
    requestId,
    message: `Preparing ${w.toLocaleString()} × ${h.toLocaleString()} image for object selection…`
  });

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const { pixelValues, resizedW, resizedH } = preprocessRgbaForSam(srcRgba, w, h, SAM_IMAGE_SIZE);
  const inTensor = new ort.Tensor("float32", pixelValues, [1, 3, SAM_IMAGE_SIZE, SAM_IMAGE_SIZE]);
  let outMap: Record<string, ort.Tensor> | undefined;
  let stored = false;

  try {
    const runEncode = async (activeSession: ort.InferenceSession, eng: Engine) => {
      throwIfCancelled(requestId);
      const inputName = activeSession.inputNames[0];
      self.postMessage({
        type: "status",
        requestId,
        message: `Encoding image embedding (${eng.toUpperCase()})…`
      });
      const result = await runWithTimeout(
        activeSession.run({ [inputName]: inTensor }),
        inferenceTimeoutMs,
        `MobileSAM image encoding (${eng.toUpperCase()})`
      );
      return result;
    };

    try {
      outMap = await runEncode(session, effectiveEngine);
    } catch (err) {
      if (err instanceof WorkerCancelledError || err instanceof WorkerTimeoutError || isCancelled(requestId)) {
        throw err;
      }
      if (effectiveEngine === "webgpu") {
        const reason = err instanceof Error ? err.message : String(err);
        self.postMessage({
          type: "status",
          requestId,
          message: `WebGPU execution failed (${reason}); falling back to WASM…`
        });
        const fallback = await getSession(
          requestId,
          msg.ortPath,
          "wasm",
          SAM_ENCODER_MODEL,
          sessionCreateTimeoutMs
        );
        session = fallback.session;
        effectiveEngine = fallback.effectiveEngine;
        onEngineResolved?.(effectiveEngine);
        outMap = await runEncode(session, effectiveEngine);
      } else {
        throw err;
      }
    }

    throwIfCancelled(requestId);

    const embName = session.outputNames.includes("image_embeddings")
      ? "image_embeddings"
      : session.outputNames[0];
    const posName = session.outputNames.includes("image_positional_embeddings")
      ? "image_positional_embeddings"
      : session.outputNames[1];
    const imageEmbeddings = outMap[embName];
    const imagePositionalEmbeddings = outMap[posName];

    if (!imageEmbeddings || !imagePositionalEmbeddings) {
      throw new Error(`MobileSAM encoder returned incomplete embeddings (${Object.keys(outMap).join(", ")})`);
    }

    for (const [k, tensor] of Object.entries(outMap)) {
      if (k !== embName && k !== posName) {
        tensor?.dispose();
      }
    }

    disposeSegmentEmbedding();
    cachedSegmentEmbedding = {
      imageVersion,
      width: w,
      height: h,
      resizedW,
      resizedH,
      imageEmbeddings,
      imagePositionalEmbeddings
    };
    stored = true;

    self.postMessage({
      type: "segmentEncoded",
      requestId,
      imageVersion,
      width: w,
      height: h,
      engine: effectiveEngine,
      cached: false
    });
  } finally {
    inTensor.dispose();
    if (!stored && outMap) {
      for (const tensor of Object.values(outMap)) {
        try {
          tensor?.dispose();
        } catch {
          // Ignore disposal errors.
        }
      }
    }
  }
}

async function handleSegmentDecode(
  msg: SegmentDecodeRequest,
  onEngineResolved?: (engine: Engine) => void
) {
  const { requestId, imageVersion, points } = msg;
  const sessionCreateTimeoutMs = msg.sessionCreateTimeoutMs ?? SESSION_CREATE_TIMEOUT_MS;
  const inferenceTimeoutMs = msg.inferenceTimeoutMs ?? INFERENCE_RUN_TIMEOUT_MS;

  throwIfCancelled(requestId);
  const cached = cachedSegmentEmbedding;
  if (!cached || cached.imageVersion !== imageVersion) {
    throw new Error("Cached SAM image embedding is missing or stale for this image.");
  }

  if (!points || points.length === 0) {
    cachedSegmentLogits = null;
    self.postMessage({
      type: "segmentDecoded",
      requestId,
      imageVersion,
      patch: null,
      destRect: null,
      isPreview: false,
      decodeId: 0,
      iouScore: 0,
      engine: msg.engine
    });
    return;
  }

  let { session, effectiveEngine } = await getSession(
    requestId,
    msg.ortPath,
    msg.engine,
    SAM_DECODER_MODEL,
    sessionCreateTimeoutMs
  );
  onEngineResolved?.(effectiveEngine);
  throwIfCancelled(requestId);

  const { coords, labels } = scalePromptPointsForSam(
    points,
    cached.width,
    cached.height,
    cached.resizedW,
    cached.resizedH
  );
  const n = points.length;
  const pointsTensor = new ort.Tensor("float32", coords, [1, 1, n, 2]);
  const labelsTensor = new ort.Tensor("int64", labels, [1, 1, n]);
  let outMap: Record<string, ort.Tensor> | undefined;

  try {
    const runDecode = async (activeSession: ort.InferenceSession, eng: Engine) => {
      throwIfCancelled(requestId);
      const feeds: Record<string, ort.Tensor> = {
        input_points: pointsTensor,
        input_labels: labelsTensor,
        image_embeddings: cached.imageEmbeddings,
        image_positional_embeddings: cached.imagePositionalEmbeddings
      };
      const result = await runWithTimeout(
        activeSession.run(feeds),
        inferenceTimeoutMs,
        `MobileSAM mask decode (${eng.toUpperCase()})`
      );
      throwIfCancelled(requestId);
      return result;
    };

    try {
      outMap = await runDecode(session, effectiveEngine);
    } catch (err) {
      if (err instanceof WorkerCancelledError || err instanceof WorkerTimeoutError || isCancelled(requestId)) {
        throw err;
      }
      if (effectiveEngine === "webgpu") {
        const reason = err instanceof Error ? err.message : String(err);
        self.postMessage({
          type: "status",
          requestId,
          message: `WebGPU execution failed (${reason}); falling back to WASM…`
        });
        const fallback = await getSession(
          requestId,
          msg.ortPath,
          "wasm",
          SAM_DECODER_MODEL,
          sessionCreateTimeoutMs
        );
        session = fallback.session;
        effectiveEngine = fallback.effectiveEngine;
        onEngineResolved?.(effectiveEngine);
        outMap = await runDecode(session, effectiveEngine);
      } else {
        throw err;
      }
    }

    const iouName = session.outputNames.includes("iou_scores") ? "iou_scores" : session.outputNames[0];
    const maskName = session.outputNames.includes("pred_masks") ? "pred_masks" : session.outputNames[1];
    const iouTensor = outMap[iouName];
    const maskTensor = outMap[maskName];

    if (!iouTensor || !maskTensor || maskTensor.dims.length < 4) {
      throw new Error(
        `Unexpected MobileSAM decoder output shape: ${maskTensor?.type ?? "none"} [${maskTensor?.dims?.join(", ") ?? "none"}]`
      );
    }

    const iouScores = iouTensor.data as Float32Array;
    const dims = maskTensor.dims;
    const maskH = Number(dims[dims.length - 2]);
    const maskW = Number(dims[dims.length - 1]);
    const predMasks = maskTensor.data as Float32Array;
    const samPoints: SegmentPromptPoint[] = points.map((p, idx) => ({
      x: coords[idx * 2] ?? 0,
      y: coords[idx * 2 + 1] ?? 0,
      label: p.label
    }));
    const bestIdx = selectBestSamMaskIndex(
      predMasks,
      iouScores,
      maskW,
      maskH,
      cached.resizedW,
      cached.resizedH,
      samPoints,
      SAM_IMAGE_SIZE
    );
    const iouScore = Number(iouScores[bestIdx] ?? 0);
    const planeLen = maskW * maskH;
    const planeOffset = bestIdx * planeLen;
    const winningLogits =
      planeOffset >= 0 && planeOffset + planeLen <= predMasks.length
        ? predMasks.slice(planeOffset, planeOffset + planeLen)
        : null;

    const decodeId = ++segmentDecodeSeq;
    cachedSegmentLogits = winningLogits
      ? {
          imageVersion,
          decodeId,
          logits: winningLogits,
          maskW,
          maskH,
          resizedW: cached.resizedW,
          resizedH: cached.resizedH,
          width: cached.width,
          height: cached.height,
          iouScore,
          engine: effectiveEngine
        }
      : null;

    const previewMaxDim =
      typeof msg.maxDecodeDim === "number" && msg.maxDecodeDim > 0
        ? msg.maxDecodeDim
        : msg.previewMode
        ? SAM_MASK_SIZE
        : undefined;

    let patch: { rect: { x: number; y: number; w: number; h: number }; data: Uint8Array } | null = null;
    let destRect: { x: number; y: number; w: number; h: number } | null = null;
    let isPreview = false;

    if (winningLogits) {
      if (previewMaxDim !== undefined) {
        const previewDecoded = decodeSamLogitsToPreviewPatch(
          winningLogits,
          0,
          maskW,
          maskH,
          cached.resizedW,
          cached.resizedH,
          cached.width,
          cached.height,
          previewMaxDim,
          0,
          SAM_IMAGE_SIZE
        );
        if (previewDecoded) {
          patch = previewDecoded.patch;
          destRect = previewDecoded.destRect;
          isPreview = previewDecoded.isPreview;
        }
      } else {
        patch = decodeSamLogitsToMaskPatch(
          winningLogits,
          0,
          maskW,
          maskH,
          cached.resizedW,
          cached.resizedH,
          cached.width,
          cached.height,
          0,
          SAM_IMAGE_SIZE
        );
        destRect = patch ? patch.rect : null;
      }
    }

    throwIfCancelled(requestId);
    if (patch) {
      self.postMessage(
        {
          type: "segmentDecoded",
          requestId,
          imageVersion,
          patch: { rect: patch.rect, data: patch.data.buffer },
          destRect: destRect ?? patch.rect,
          isPreview,
          decodeId,
          iouScore,
          engine: effectiveEngine
        },
        { transfer: [patch.data.buffer] }
      );
    } else {
      self.postMessage({
        type: "segmentDecoded",
        requestId,
        imageVersion,
        patch: null,
        destRect: null,
        isPreview: false,
        decodeId,
        iouScore,
        engine: effectiveEngine
      });
    }
  } finally {
    pointsTensor.dispose();
    labelsTensor.dispose();
    if (outMap) {
      for (const tensor of Object.values(outMap)) {
        try {
          tensor?.dispose();
        } catch {
          // Ignore disposal errors.
        }
      }
    }
  }
}

async function handleSegmentMaterialize(msg: SegmentMaterializeRequest) {
  const { requestId, imageVersion, decodeId } = msg;
  throwIfCancelled(requestId);

  const cached = cachedSegmentLogits;
  if (
    !cached ||
    cached.imageVersion !== imageVersion ||
    (decodeId !== undefined && cached.decodeId !== decodeId)
  ) {
    throw new Error("Cached SAM mask logits are missing or stale for this image.");
  }

  const patch = decodeSamLogitsToMaskPatch(
    cached.logits,
    0,
    cached.maskW,
    cached.maskH,
    cached.resizedW,
    cached.resizedH,
    cached.width,
    cached.height,
    0,
    SAM_IMAGE_SIZE
  );

  throwIfCancelled(requestId);
  if (patch) {
    self.postMessage(
      {
        type: "segmentDecoded",
        requestId,
        imageVersion,
        patch: { rect: patch.rect, data: patch.data.buffer },
        destRect: patch.rect,
        isPreview: false,
        decodeId: cached.decodeId,
        iouScore: cached.iouScore,
        engine: cached.engine
      },
      { transfer: [patch.data.buffer] }
    );
  } else {
    self.postMessage({
      type: "segmentDecoded",
      requestId,
      imageVersion,
      patch: null,
      destRect: null,
      isPreview: false,
      decodeId: cached.decodeId,
      iouScore: cached.iouScore,
      engine: cached.engine
    });
  }
}

async function handleClearCache(msg: ClearCacheRequest) {
  if (msg.modelKey) {
    const entry = MODEL_CATALOG[msg.modelKey];
    if (entry) {
      const assetUrls = new Set(entry.assets.map(asset => asset.url));
      for (const url of assetUrls) {
        verifiedCacheEntries.delete(url);
      }
      await sessionCache.deleteByPredicate(key => {
        for (const url of assetUrls) {
          if (key.endsWith(`:${url}`)) return true;
        }
        return false;
      });
      await deleteCachedModel(msg.modelKey);
    }
    if (msg.modelKey === "samEncoder" || msg.modelKey === "samDecoder") {
      disposeSegmentEmbedding();
    }
  } else {
    disposeSegmentEmbedding();
    verifiedCacheEntries.clear();
    await sessionCache.clear();
    await clearAllCachedModels();
  }
  self.postMessage({
    type: "cacheCleared",
    requestId: msg.requestId,
    modelKey: msg.modelKey
  });
}

async function handlePrefetchModel(msg: PrefetchModelRequest) {
  const entry = MODEL_CATALOG[msg.modelKey];
  if (!entry) {
    throw new Error(`Unknown model key: ${String(msg.modelKey)}`);
  }
  throwIfCancelled(msg.requestId);
  const isBundle = entry.assets.length > 1;
  const totalBundleBytes = entry.assets.reduce((sum, asset) => sum + asset.maxBytes, 0);
  let completedBytes = 0;

  for (const asset of entry.assets) {
    throwIfCancelled(msg.requestId);
    const bytes = await fetchModelWithProgress(
      msg.requestId,
      msg.ortPath,
      {
        localFile: asset.localFile,
        url: asset.url,
        sha256: asset.sha256,
        maxBytes: asset.maxBytes,
        label: asset.label,
        remoteOnly: entry.remoteOnly
      },
      isBundle
        ? loaded => {
            const aggregateLoaded = Math.min(totalBundleBytes, completedBytes + loaded);
            self.postMessage({
              type: "progress",
              requestId: msg.requestId,
              loaded: aggregateLoaded,
              total: totalBundleBytes,
              label: entry.displayName
            });
          }
        : undefined
    );
    throwIfCancelled(msg.requestId);
    completedBytes += bytes.byteLength;
    if (isBundle) {
      self.postMessage({
        type: "progress",
        requestId: msg.requestId,
        loaded: Math.min(totalBundleBytes, completedBytes),
        total: totalBundleBytes,
        label: entry.displayName
      });
    }
  }
  throwIfCancelled(msg.requestId);
  self.postMessage({
    type: "modelPrefetched",
    requestId: msg.requestId,
    modelKey: msg.modelKey,
    sizeBytes: completedBytes
  });
}

async function handleWorkerMessage(event: MessageEvent<WorkerRequest>) {
  const msg = event.data;
  if (msg.type === "cancel") {
    if (inFlightRequestIds.has(msg.requestId)) {
      cancelledRequestIds.add(msg.requestId);
      activeDownloadControllers.get(msg.requestId)?.abort();
    } else {
      self.postMessage({ type: "cancelled", requestId: msg.requestId });
    }
    return;
  }

  if (msg.type === "clearSegmentEmbedding") {
    disposeSegmentEmbedding();
    if (msg.requestId > 0) {
      self.postMessage({ type: "segmentEmbeddingCleared", requestId: msg.requestId });
    }
    return;
  }

  let operation: InferenceOperation | undefined;
  let modelKey: ModelKey | undefined;
  let activeEngine: Engine = "wasm";

  if (msg.type === "run") {
    operation = "restore";
    modelKey = msg.modelKey === "lama" ? "lama" : "migan";
    activeEngine = msg.engine;
  } else if (msg.type === "enhance") {
    operation = "enhance";
    modelKey = msg.modelKey;
    activeEngine = msg.engine;
  } else if (msg.type === "faceDetect") {
    operation = "face_detect";
    modelKey = "faceDetect";
    activeEngine = msg.engine;
  } else if (msg.type === "colorize") {
    operation = "enhance";
    modelKey = "colorize";
    activeEngine = msg.engine;
  } else if (msg.type === "estimateDepth") {
    operation = "enhance";
    modelKey = "depth";
    activeEngine = msg.engine;
  } else if (msg.type === "lensBlur") {
    operation = "enhance";
    activeEngine = "wasm";
  } else if (msg.type === "faceRestore") {
    operation = "enhance";
    modelKey = Array.isArray(msg.faces) ? "faceRestore" : "faceDetect";
    activeEngine = msg.engine;
  } else if (msg.type === "sharpen") {
    operation = "enhance";
    activeEngine = "wasm";
  } else if (msg.type === "heal") {
    operation = "restore";
    activeEngine = "wasm";
  } else if (msg.type === "cutout") {
    operation = "cutout";
    modelKey = "cutout";
    activeEngine = msg.engine;
  } else if (msg.type === "prefetchModel") {
    modelKey = msg.modelKey;
  } else if (msg.type === "segmentEncode") {
    operation = "segment";
    modelKey = "samEncoder";
    activeEngine = msg.engine;
  } else if (msg.type === "segmentDecode") {
    operation = "segment";
    modelKey = "samDecoder";
    activeEngine = msg.engine;
  } else if (msg.type === "segmentMaterialize") {
    operation = "segment";
    modelKey = "samDecoder";
    activeEngine = cachedSegmentLogits?.engine ?? "wasm";
  }

  const onEngineResolved = (resolved: Engine) => {
    activeEngine = resolved;
  };
  const onModelKeyChange = (nextKey: ModelKey) => {
    modelKey = nextKey;
  };

  inFlightRequestIds.add(msg.requestId);
  try {
    if (msg.type === "run") {
      await handleInpaint(msg, onEngineResolved);
    } else if (msg.type === "enhance") {
      await handleEnhance(msg, onEngineResolved);
    } else if (msg.type === "faceDetect") {
      await handleFaceDetect(msg, onEngineResolved, onModelKeyChange);
    } else if (msg.type === "faceRestore") {
      await handleFaceRestore(msg, onEngineResolved, onModelKeyChange);
    } else if (msg.type === "colorize") {
      await handleColorize(msg, onEngineResolved);
    } else if (msg.type === "estimateDepth") {
      await handleEstimateDepth(msg, onEngineResolved);
    } else if (msg.type === "lensBlur") {
      await handleLensBlur(msg);
    } else if (msg.type === "sharpen") {
      await handleSharpen(msg);
    } else if (msg.type === "heal") {
      await handleHeal(msg);
    } else if (msg.type === "cutout") {
      await handleCutout(msg, onEngineResolved);
    } else if (msg.type === "segmentEncode") {
      await handleSegmentEncode(msg, onEngineResolved);
    } else if (msg.type === "segmentDecode") {
      await handleSegmentDecode(msg, onEngineResolved);
    } else if (msg.type === "segmentMaterialize") {
      await handleSegmentMaterialize(msg);
    } else if (msg.type === "clearCache") {
      await handleClearCache(msg);
    } else if (msg.type === "prefetchModel") {
      await handlePrefetchModel(msg);
    }
  } catch (err) {
    if (err instanceof WorkerCancelledError || isCancelled(msg.requestId)) {
      self.postMessage({ type: "cancelled", requestId: msg.requestId });
      return;
    }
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
  } finally {
    inFlightRequestIds.delete(msg.requestId);
    cancelledRequestIds.delete(msg.requestId);
    activeDownloadControllers.delete(msg.requestId);
  }
}

if (typeof self !== "undefined") {
  self.onmessage = handleWorkerMessage;
}
