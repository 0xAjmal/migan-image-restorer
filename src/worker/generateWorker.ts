import * as ort from "onnxruntime-web";
import type { InferenceEngine, InferenceErrorCode } from "../types/inference";
import { MODEL_CACHE_NAME } from "../utils/modelCache";
import {
  DL2_ASSETS,
  DL2_DIT_SEQ_LEN,
  DL2_DROP_INDEX,
  DL2_HIDDEN_DIM,
  DL2_LATENT_SHAPE,
  DL2_PAD_TOKEN_ID,
  DL2_RESOLUTION,
  DL2_SCHEDULER,
  DL2_T2I_TEMPLATE,
  DL2_TE_SEQ_LEN,
  sliceAndPadDl2Embeddings,
  type BinaryAsset
} from "../utils/dreamlite2Config";
import {
  applyFlowMatchEulerStep,
  chwToRgba,
  generateGaussianLatents
} from "../utils/generateSampler";
import {
  computeVariationProgressPct,
  computeVariationSeeds,
  formatVariationProgressMessage,
  sanitizeVariationCount,
  type VariationCount
} from "../utils/generateHistory";
import {
  DEFAULT_GENERATE_MODEL,
  MINIT2I_ASSETS,
  MINIT2I_PROMPT_LENGTH,
  MINIT2I_RESOLUTION,
  generateMiniT2iNoise,
  type GenerateModelId
} from "../utils/minit2iConfig";
import { QwenBpeTokenizer, type QwenTokenizerJson } from "../utils/qwenBpeTokenizer";
import { T5Tokenizer, type T5VocabEntry } from "../utils/t5Tokenizer";
import { verifyIntegrity } from "../utils/sha256";

type GenerateRequest =
  | {
      type: "generate";
      requestId: number;
      prompt: string;
      seed: number;
      steps?: number;
      engine: InferenceEngine;
      model?: GenerateModelId;
      variations?: VariationCount;
    }
  | { type: "validatePrompt"; requestId: number; prompt: string; model?: GenerateModelId }
  | { type: "cancel"; requestId: number }
  | { type: "clearSessions" };

type GenerateStage = "downloading" | "loading" | "encoding" | "sampling" | "decoding";

const ORT_BASE = new URL("../ort/", import.meta.url).toString();
export const GENERATE_DOWNLOAD_TIMEOUT_MS = 120_000;
let ortConfigured = false;

function configureOrt(): void {
  if (ortConfigured) return;
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = 1;
  ortConfigured = true;
}

export function classifyGenerateWorkerError(err: unknown, engine: InferenceEngine): InferenceErrorCode {
  const detail = err instanceof Error ? err.message : String(err);
  if (/timed out|timeout/i.test(detail)) {
    return "download_timeout";
  }
  if (/integrity check failed|sha-256 mismatch|exceeds maximum allowed size|received html instead of/i.test(detail)) {
    return "integrity_mismatch";
  }
  if (/failed to download .*\(http \d+\)|^http \d+|failed to fetch|networkerror|network error|load failed|err_network|fetch failed/i.test(detail)) {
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

function isAbortLikeError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export interface VerifiedAssetEntry {
  sha256: string;
  byteLength: number;
}

let latestGenerateRequestId = 0;
const cancelledRequestIds = new Set<number>();
const activeBatchControllers = new Map<number, Set<AbortController>>();
const verifiedUrlsInSession = new Map<string, VerifiedAssetEntry>();
let commandQueue: Promise<void> = Promise.resolve();

export function clearVerifiedSessionCacheForTesting(): void {
  verifiedUrlsInSession.clear();
}

export function getVerifiedSessionEntryForTesting(url: string): VerifiedAssetEntry | undefined {
  return verifiedUrlsInSession.get(url);
}

export async function resetWorkerStateForTesting(activeRequestId = 1): Promise<void> {
  verifiedUrlsInSession.clear();
  cancelledRequestIds.clear();
  activeBatchControllers.clear();
  latestGenerateRequestId = activeRequestId;
  minit2iTokenizer = null;
  minit2iWebGpuFailed = false;
  dl2Tokenizer = null;
  dl2TeWebGpuFailed = false;
  dl2DitWebGpuFailed = false;
  dl2VaeWebGpuFailed = false;
  await releaseDl2Sessions();
  await releaseMiniT2iSession();
}

function registerBatchController(requestId: number, controller: AbortController): void {
  let set = activeBatchControllers.get(requestId);
  if (!set) {
    set = new Set<AbortController>();
    activeBatchControllers.set(requestId, set);
  }
  set.add(controller);
}

function unregisterBatchController(requestId: number, controller: AbortController): void {
  const set = activeBatchControllers.get(requestId);
  if (!set) return;
  set.delete(controller);
  if (set.size === 0) {
    activeBatchControllers.delete(requestId);
  }
}

function abortActiveBatches(requestId: number): void {
  const set = activeBatchControllers.get(requestId);
  if (!set) return;
  for (const controller of set) {
    controller.abort();
  }
}

export function abortActiveDownload(requestId: number): void {
  abortActiveBatches(requestId);
  activeBatchControllers.delete(requestId);
}

export function cancelGenerateRequest(requestId: number): void {
  cancelledRequestIds.add(requestId);
  abortActiveBatches(requestId);
  if (latestGenerateRequestId === requestId) {
    latestGenerateRequestId = 0;
  }
}

export function markLatestGenerateRequest(requestId: number): void {
  const previousId = latestGenerateRequestId;
  latestGenerateRequestId = requestId;
  if (previousId !== 0 && previousId !== requestId) {
    abortActiveBatches(previousId);
  }
}
export function createSerialCommandQueue() {
  let tail: Promise<void> = Promise.resolve();
  return function enqueue(task: () => Promise<void>): Promise<void> {
    const next = tail.then(task, task);
    tail = next.catch(() => undefined);
    return next;
  };
}

const enqueueCommand = createSerialCommandQueue();

let minit2iSession: ort.InferenceSession | null = null;
let minit2iEngine: InferenceEngine | null = null;
let minit2iTokenizer: T5Tokenizer | null = null;
let minit2iWebGpuFailed = false;

let dl2Tokenizer: QwenBpeTokenizer | null = null;
let dl2TeSession: ort.InferenceSession | null = null;
let dl2TeEngine: InferenceEngine | null = null;
let dl2DitSession: ort.InferenceSession | null = null;
let dl2DitEngine: InferenceEngine | null = null;
let dl2VaeSession: ort.InferenceSession | null = null;
let dl2VaeEngine: InferenceEngine | null = null;
let dl2TeWebGpuFailed = false;
let dl2DitWebGpuFailed = false;
let dl2VaeWebGpuFailed = false;

/**
 * Runs a stage operation on the active engine; if it fails at runtime on WebGPU
 * (and is not cancelled), rebuilds only that stage on WASM and retries once.
 */
export async function runWithWebGpuFallback<T>(params: {
  activeEngine: InferenceEngine;
  shouldAbort: () => boolean;
  runPrimary: () => Promise<T>;
  onFallback: (err: unknown) => Promise<void>;
  runWasmRetry: () => Promise<T>;
}): Promise<{ result: T; engineUsed: InferenceEngine }> {
  try {
    return { result: await params.runPrimary(), engineUsed: params.activeEngine };
  } catch (err) {
    if (params.activeEngine !== "webgpu" || params.shouldAbort()) {
      throw err;
    }
    await params.onFallback(err);
    if (params.shouldAbort()) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    return { result: await params.runWasmRetry(), engineUsed: "wasm" };
  }
}

function isCancelled(requestId: number): boolean {
  return cancelledRequestIds.has(requestId) || latestGenerateRequestId !== requestId;
}

function clearCancelledId(requestId: number): void {
  cancelledRequestIds.delete(requestId);
  activeBatchControllers.delete(requestId);
}

function postProgress(
  requestId: number,
  stage: GenerateStage,
  message: string,
  pct: number | null,
  step?: number,
  totalSteps?: number,
  variationIndex?: number,
  variationTotal?: number
): void {
  if (isCancelled(requestId)) return;
  if (typeof self === "undefined" || typeof self.postMessage !== "function") return;
  self.postMessage({
    type: "progress",
    requestId,
    stage,
    message,
    pct,
    step,
    totalSteps,
    variationIndex,
    variationTotal
  });
}

function postFallbackNotice(
  requestId: number,
  model: GenerateModelId,
  reason: string,
  message: string
): void {
  if (isCancelled(requestId)) return;
  if (typeof self === "undefined" || typeof self.postMessage !== "function") return;
  self.postMessage({
    type: "fallback",
    requestId,
    fromEngine: "webgpu",
    toEngine: "wasm",
    model,
    reason,
    message
  });
}

export type TensorHealth = "ok" | "non_finite" | "flat";

/**
 * Checks every element of a tensor for NaN/Infinity and verifies standard deviation
 * exceeds minStd so silent all-zero or constant WebGPU outputs trigger WASM fallback.
 */
export function checkTensorHealth(data: Float32Array, minStd: number): TensorHealth {
  if (data.length === 0) return "flat";
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (!Number.isFinite(v)) return "non_finite";
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / data.length;
  const variance = Math.max(0, sumSq / data.length - mean * mean);
  return Math.sqrt(variance) < minStd ? "flat" : "ok";
}

/**
 * Detects NaN/Inf or flat CHW images (including TAEF2 zero-latent outputs whose
 * convolution zero-padding creates a faint border ring around a flat interior).
 */
export function isDegenerateImage(
  data: Float32Array,
  width?: number,
  height?: number
): boolean {
  if (data.length === 0) return true;
  for (let i = 0; i < data.length; i++) {
    if (!Number.isFinite(data[i])) return true;
  }
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  if (width && height && width >= 20 && height >= 20 && data.length >= width * height * 3) {
    const plane = width * height;
    const x0 = Math.floor(width * 0.1);
    const x1 = Math.ceil(width * 0.9);
    const y0 = Math.floor(height * 0.1);
    const y1 = Math.ceil(height * 0.9);
    for (let c = 0; c < 3; c++) {
      const cOff = c * plane;
      for (let y = y0; y < y1; y += 2) {
        const rowOff = cOff + y * width;
        for (let x = x0; x < x1; x += 2) {
          const v = data[rowOff + x];
          if (v < min) min = v;
          if (v > max) max = v;
          sum += v;
          sumSq += v * v;
          count += 1;
        }
      }
    }
  } else {
    const step = Math.max(1, Math.floor(data.length / 4096));
    for (let i = 0; i < data.length; i += step) {
      const v = data[i];
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      sumSq += v * v;
      count += 1;
    }
  }

  if (count === 0) return true;
  const mean = sum / count;
  const std = Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  return max - min < 0.08 || std < 0.025;
}

export interface DownloadProgressTracker {
  registerAsset(assetKey: string, label: string, expectedBytes: number): void;
  updateAssetTotal(assetKey: string, expectedBytes: number): void;
  updateAssetLoaded(assetKey: string, loadedBytes: number): void;
  completeAsset(assetKey: string, finalBytes: number): void;
}

export interface DownloadProgressTrackerOptions {
  emit: (message: string, pct: number | null) => void;
  now?: () => number;
  unknownLengthThrottleMs?: number;
}

const DEFAULT_UNKNOWN_LENGTH_THROTTLE_MS = 100;

/**
 * Aggregates download progress across concurrent asset streams for a load phase
 * and throttles progress notifications to at most one emission per integer
 * percentage step (<= 101 messages for 0..100%), or once per 100 ms when total
 * byte length is unknown.
 */
export function createDownloadProgressTracker(
  options: DownloadProgressTrackerOptions
): DownloadProgressTracker {
  const now = options.now ?? (() => performance.now());
  const throttleMs = options.unknownLengthThrottleMs ?? DEFAULT_UNKNOWN_LENGTH_THROTTLE_MS;

  const assets = new Map<string, { label: string; loaded: number; expected: number }>();
  let lastEmittedPct: number | null = null;
  let lastUnknownEmitAt: number | null = null;

  const formatMessage = (activeLabel: string, pct: number | null): string => {
    const base =
      assets.size <= 1 ? `Downloading ${activeLabel}` : `Downloading model assets`;
    if (pct === null) {
      return `${base}...`;
    }
    return `${base} (${pct}%)`;
  };

  const maybeEmit = (activeLabel: string, forceInitial = false): void => {
    let totalLoaded = 0;
    let totalExpected = 0;
    let allTotalsKnown = assets.size > 0;

    for (const entry of assets.values()) {
      totalLoaded += entry.loaded;
      if (entry.expected > 0) {
        totalExpected += entry.expected;
      } else {
        allTotalsKnown = false;
      }
    }

    if (allTotalsKnown && totalExpected > 0) {
      const pct = Math.min(100, Math.max(0, Math.round((totalLoaded / totalExpected) * 100)));
      if (lastEmittedPct === null) {
        lastEmittedPct = pct;
        options.emit(formatMessage(activeLabel, pct), pct);
      } else if (pct > lastEmittedPct) {
        lastEmittedPct = pct;
        options.emit(formatMessage(activeLabel, pct), pct);
      }
      return;
    }

    const currentTime = now();
    if (
      forceInitial ||
      lastUnknownEmitAt === null ||
      currentTime - lastUnknownEmitAt >= throttleMs
    ) {
      lastUnknownEmitAt = currentTime;
      options.emit(formatMessage(activeLabel, null), null);
    }
  };

  return {
    registerAsset(assetKey: string, label: string, expectedBytes: number): void {
      const safeExpected =
        Number.isFinite(expectedBytes) && expectedBytes > 0 ? expectedBytes : 0;
      const wasEmpty = assets.size === 0;
      assets.set(assetKey, { label, loaded: 0, expected: safeExpected });
      if (wasEmpty) {
        maybeEmit(label, true);
      }
    },

    updateAssetTotal(assetKey: string, expectedBytes: number): void {
      const entry = assets.get(assetKey);
      if (!entry) return;
      if (Number.isFinite(expectedBytes) && expectedBytes > 0) {
        entry.expected = expectedBytes;
      }
    },

    updateAssetLoaded(assetKey: string, loadedBytes: number): void {
      const entry = assets.get(assetKey);
      if (!entry) return;
      if (loadedBytes > entry.loaded) {
        entry.loaded = loadedBytes;
      }
      maybeEmit(entry.label);
    },

    completeAsset(assetKey: string, finalBytes: number): void {
      const entry = assets.get(assetKey);
      if (!entry) return;
      if (finalBytes > 0) {
        entry.loaded = finalBytes;
        entry.expected = finalBytes;
      }
      maybeEmit(entry.label);
    }
  };
}

/**
 * Runs a batch of concurrent async tasks with a shared AbortController so that
 * an AbortError, cancellation, or failure in any task cancels all sibling tasks
 * cleanly before rethrowing.
 */
export async function runConcurrentBatch<T extends readonly unknown[]>(
  requestId: number | null,
  runTasks: (signal: AbortSignal) => { [K in keyof T]: Promise<T[K]> }
): Promise<T> {
  const controller = new AbortController();
  if (requestId !== null) {
    registerBatchController(requestId, controller);
  }
  try {
    const rawPromises = runTasks(controller.signal);
    const wrappedPromises = rawPromises.map((promise) =>
      promise.catch((err) => {
        if (!controller.signal.aborted) {
          controller.abort();
        }
        throw err;
      })
    );
    try {
      return (await Promise.all(wrappedPromises)) as unknown as T;
    } catch (firstErr) {
      if (!controller.signal.aborted) {
        controller.abort();
      }
      await Promise.allSettled(wrappedPromises);
      throw firstErr;
    }
  } finally {
    if (requestId !== null) {
      unregisterBatchController(requestId, controller);
    }
  }
}

/**
 * Reads a streaming Fetch Response into a single contiguous Uint8Array while
 * minimizing transient peak memory and enforcing a hard byte cap.
 *
 * When Content-Length is known and reasonable (<= maxBytes), chunks are
 * copied directly into a single preallocated buffer instead of holding both
 * `chunks[]` and a concatenated copy simultaneously.
 */
export async function readStreamedResponseBytes(
  res: Response,
  expectedLength: number,
  maxBytes: number,
  shouldAbort: () => boolean,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  const hasByteCap = Number.isFinite(maxBytes);
  const isAborted = (): boolean => shouldAbort() || Boolean(signal?.aborted);

  if (!res.body) {
    if (isAborted()) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (isAborted()) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    if (hasByteCap && bytes.byteLength > maxBytes) {
      throw new Error(`Download exceeds maximum allowed size (${bytes.byteLength} > ${maxBytes} bytes)`);
    }
    onProgress?.(bytes.byteLength, expectedLength);
    return bytes;
  }

  const reader = res.body.getReader();
  const onSignalAbort = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => undefined);
      throw new DOMException("Generation cancelled", "AbortError");
    }
    signal.addEventListener("abort", onSignalAbort, { once: true });
  }

  const canPrealloc =
    Number.isFinite(expectedLength) &&
    expectedLength > 0 &&
    (!hasByteCap || expectedLength <= maxBytes);

  let prealloc: Uint8Array<ArrayBuffer> | null = canPrealloc
    ? new Uint8Array(new ArrayBuffer(expectedLength))
    : null;
  const overflowChunks: Uint8Array[] = [];
  let loaded = 0;

  try {
    while (true) {
      if (isAborted()) {
        await reader.cancel().catch(() => undefined);
        prealloc = null;
        overflowChunks.length = 0;
        throw new DOMException("Generation cancelled", "AbortError");
      }
      const { done, value } = await reader.read();
      if (isAborted()) {
        await reader.cancel().catch(() => undefined);
        prealloc = null;
        overflowChunks.length = 0;
        throw new DOMException("Generation cancelled", "AbortError");
      }
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const nextLoaded = loaded + value.byteLength;
      if (hasByteCap && nextLoaded > maxBytes) {
        await reader.cancel().catch(() => undefined);
        prealloc = null;
        overflowChunks.length = 0;
        throw new Error(`Download exceeds maximum allowed size (> ${maxBytes} bytes)`);
      }

      if (prealloc && nextLoaded <= prealloc.byteLength) {
        prealloc.set(value, loaded);
      } else {
        if (prealloc) {
          if (loaded > 0) {
            overflowChunks.push(prealloc.subarray(0, loaded));
          }
          prealloc = null;
        }
        overflowChunks.push(value);
      }

      loaded = nextLoaded;
      onProgress?.(loaded, expectedLength);
    }
  } finally {
    signal?.removeEventListener("abort", onSignalAbort);
  }

  if (prealloc) {
    return loaded === prealloc.byteLength
      ? prealloc
      : new Uint8Array(prealloc.buffer, 0, loaded);
  }

  const out = new Uint8Array(new ArrayBuffer(loaded));
  let offset = 0;
  for (const chunk of overflowChunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  overflowChunks.length = 0;
  return out;
}

export interface FetchAndCacheAssetOptions {
  allowSessionVerifiedSkip?: boolean;
  progressTracker?: DownloadProgressTracker;
  signal?: AbortSignal;
  shouldAbort?: () => boolean;
  timeoutMs?: number;
}

export async function fetchAndCacheAsset(
  asset: BinaryAsset,
  requestId: number,
  options?: FetchAndCacheAssetOptions
): Promise<ArrayBuffer> {
  const expectedSha256 = asset.sha256.toLowerCase();
  const checkAbort = (): boolean =>
    Boolean(options?.signal?.aborted) ||
    (options?.shouldAbort ? options.shouldAbort() : isCancelled(requestId));

  if (checkAbort()) {
    throw new DOMException("Generation cancelled", "AbortError");
  }

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(asset.url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        const verified = verifiedUrlsInSession.get(asset.url);
        if (
          options?.allowSessionVerifiedSkip &&
          verified &&
          verified.sha256 === expectedSha256 &&
          verified.byteLength === buf.byteLength
        ) {
          return buf;
        }
        if (
          verified &&
          (verified.sha256 !== expectedSha256 || verified.byteLength !== buf.byteLength)
        ) {
          verifiedUrlsInSession.delete(asset.url);
        }
        try {
          await verifyIntegrity(new Uint8Array(buf), asset.sha256, asset.label);
          verifiedUrlsInSession.set(asset.url, {
            sha256: expectedSha256,
            byteLength: buf.byteLength
          });
          return buf;
        } catch {
          verifiedUrlsInSession.delete(asset.url);
          await cache.delete(asset.url);
        }
      } else {
        verifiedUrlsInSession.delete(asset.url);
      }
    } catch {
      // CacheStorage unavailable or corrupted; fall through to network
    }
  }

  if (checkAbort()) {
    throw new DOMException("Generation cancelled", "AbortError");
  }

  const tracker =
    options?.progressTracker ??
    createDownloadProgressTracker({
      emit: (message, pct) => {
        if (!checkAbort()) {
          postProgress(requestId, "downloading", message, pct);
        }
      }
    });

  tracker.registerAsset(asset.url, asset.label, asset.maxBytes);
  const timeoutMs = options?.timeoutMs ?? GENERATE_DOWNLOAD_TIMEOUT_MS;
  const controller = new AbortController();
  registerBatchController(requestId, controller);
  const externalSignal = options?.signal;
  const onExternalAbort = (): void => {
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  let timedOut = false;
  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const res = await fetch(asset.url, {
      mode: "cors",
      credentials: "omit",
      signal: controller.signal
    });
    if (checkAbort()) {
      controller.abort();
      void res.body?.cancel().catch(() => undefined);
      throw new DOMException("Generation cancelled", "AbortError");
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => undefined);
      throw new Error(`Failed to download ${asset.label} (HTTP ${res.status})`);
    }

    const rawEncoding = res.headers.get("Content-Encoding");
    const hasContentEncoding = Boolean(
      rawEncoding && rawEncoding.trim() !== "" && rawEncoding.trim().toLowerCase() !== "identity"
    );
    const contentLenHeader = res.headers.get("Content-Length");
    const parsedLen =
      contentLenHeader !== null && contentLenHeader.trim() !== ""
        ? Number(contentLenHeader)
        : NaN;

    if (!hasContentEncoding && Number.isFinite(parsedLen) && parsedLen > asset.maxBytes) {
      controller.abort();
      void res.body?.cancel().catch(() => undefined);
      throw new Error(
        `${asset.label} exceeds maximum allowed size (${parsedLen} > ${asset.maxBytes} bytes)`
      );
    }

    const expectedLength =
      !hasContentEncoding && Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : 0;
    const totalBytes = expectedLength > 0 ? expectedLength : asset.maxBytes;
    tracker.updateAssetTotal(asset.url, totalBytes);

    bytes = await readStreamedResponseBytes(
      res,
      expectedLength,
      asset.maxBytes,
      () => checkAbort() || timedOut,
      (loaded) => {
        tracker.updateAssetLoaded(asset.url, loaded);
      },
      controller.signal
    );
    if (checkAbort()) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    if (timedOut) {
      throw new Error(`Download timed out for ${asset.label} after ${timeoutMs}ms`);
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      controller.abort();
    }
    if (checkAbort()) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    if (timedOut) {
      throw new Error(`Download timed out for ${asset.label} after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    externalSignal?.removeEventListener("abort", onExternalAbort);
    unregisterBatchController(requestId, controller);
  }

  tracker.completeAsset(asset.url, bytes.byteLength);

  await verifyIntegrity(bytes, asset.sha256, asset.label);
  verifiedUrlsInSession.set(asset.url, {
    sha256: expectedSha256,
    byteLength: bytes.byteLength
  });

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cacheBody =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      await cache.put(
        asset.url,
        new Response(cacheBody, {
          headers: {
            "Content-Type": asset.localFile.endsWith(".json")
              ? "application/json"
              : "application/octet-stream",
            "Content-Length": String(cacheBody.byteLength)
          }
        })
      );
    } catch {
      // Non-fatal if CacheStorage quota is full
    }
  }

  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer;
  }
  return bytes.slice().buffer;
}

async function createSessionWithFallback(
  graphBytes: ArrayBuffer,
  preferredEngine: InferenceEngine,
  label: string,
  options?: {
    externalData?: { path: string; data: ArrayBuffer };
    graphOptimizationLevel?: ort.InferenceSession.SessionOptions["graphOptimizationLevel"];
  }
): Promise<{ session: ort.InferenceSession; actualEngine: InferenceEngine; fallbackReason?: string }> {
  configureOrt();
  const attempts: InferenceEngine[] =
    preferredEngine === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
  const optLevel = options?.graphOptimizationLevel ?? "all";

  let lastErr: unknown;
  let webGpuErrorReason: string | undefined;
  for (const ep of attempts) {
    try {
      const sessionOpts: ort.InferenceSession.SessionOptions = {
        executionProviders: [ep],
        graphOptimizationLevel: optLevel
      };
      if (options?.externalData) {
        sessionOpts.externalData = [
          {
            path: options.externalData.path,
            data: new Uint8Array(options.externalData.data)
          }
        ];
      }
      const session = await ort.InferenceSession.create(new Uint8Array(graphBytes), sessionOpts);
      return {
        session,
        actualEngine: ep,
        ...(preferredEngine === "webgpu" && ep === "wasm" && webGpuErrorReason
          ? { fallbackReason: webGpuErrorReason }
          : {})
      };
    } catch (err) {
      lastErr = err;
      if (ep === "webgpu") {
        webGpuErrorReason = err instanceof Error ? err.message : String(err);
        continue;
      }
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Failed to initialize ${label}: ${msg}`);
}

export function resetWebGpuFallbackFlags(): void {
  minit2iWebGpuFailed = false;
  dl2TeWebGpuFailed = false;
  dl2DitWebGpuFailed = false;
  dl2VaeWebGpuFailed = false;
}

export function getWebGpuFallbackFlags(): {
  minit2i: boolean;
  dl2Te: boolean;
  dl2Dit: boolean;
  dl2Vae: boolean;
} {
  return {
    minit2i: minit2iWebGpuFailed,
    dl2Te: dl2TeWebGpuFailed,
    dl2Dit: dl2DitWebGpuFailed,
    dl2Vae: dl2VaeWebGpuFailed
  };
}

export async function releaseMiniT2iSession(): Promise<void> {
  await minit2iSession?.release().catch(() => undefined);
  minit2iSession = null;
  minit2iEngine = null;
  minit2iWebGpuFailed = false;
}

export async function releaseDl2Sessions(): Promise<void> {
  await dl2TeSession?.release().catch(() => undefined);
  await dl2DitSession?.release().catch(() => undefined);
  await dl2VaeSession?.release().catch(() => undefined);
  dl2TeSession = null;
  dl2TeEngine = null;
  dl2DitSession = null;
  dl2DitEngine = null;
  dl2VaeSession = null;
  dl2VaeEngine = null;
  dl2TeWebGpuFailed = false;
  dl2DitWebGpuFailed = false;
  dl2VaeWebGpuFailed = false;
}

export async function ensureMiniT2iSession(
  requestId: number,
  preferredEngine: InferenceEngine
): Promise<InferenceEngine> {
  // Do not silently latch WebGPU failure across later runs when the user chooses WebGPU again.
  if (preferredEngine === "webgpu") {
    minit2iWebGpuFailed = false;
  }
  const targetEngine: InferenceEngine = preferredEngine;

  if (minit2iSession && minit2iEngine === targetEngine) {
    if (!minit2iTokenizer) {
      const vocabBuf = await fetchAndCacheAsset(MINIT2I_ASSETS.vocab, requestId, {
        allowSessionVerifiedSkip: true
      });
      const vocab = JSON.parse(new TextDecoder("utf-8").decode(vocabBuf)) as T5VocabEntry[];
      minit2iTokenizer = new T5Tokenizer(vocab);
    }
    return minit2iEngine;
  }

  await releaseDl2Sessions();
  await releaseMiniT2iSession();

  const progressTracker = createDownloadProgressTracker({
    emit: (message, pct) => postProgress(requestId, "downloading", message, pct)
  });

  const [vocabBuf, graphBuf, weightsBuf] = await runConcurrentBatch(
    requestId,
    (signal) =>
      [
        !minit2iTokenizer
          ? fetchAndCacheAsset(MINIT2I_ASSETS.vocab, requestId, {
              allowSessionVerifiedSkip: true,
              progressTracker,
              signal
            })
          : Promise.resolve<ArrayBuffer | null>(null),
        fetchAndCacheAsset(MINIT2I_ASSETS.graph, requestId, {
          allowSessionVerifiedSkip: true,
          progressTracker,
          signal
        }),
        fetchAndCacheAsset(MINIT2I_ASSETS.weights, requestId, {
          allowSessionVerifiedSkip: true,
          progressTracker,
          signal
        })
      ] as const
  );

  if (vocabBuf) {
    const vocab = JSON.parse(new TextDecoder("utf-8").decode(vocabBuf)) as T5VocabEntry[];
    minit2iTokenizer = new T5Tokenizer(vocab);
  }

  if (isCancelled(requestId)) {
    throw new DOMException("Generation cancelled", "AbortError");
  }

  postProgress(
    requestId,
    "loading",
    `Loading MiniT2I-B-16-MF (${targetEngine.toUpperCase()})...`,
    null
  );

  const created = await createSessionWithFallback(
    graphBuf,
    targetEngine,
    "MiniT2I-B-16-MF",
    {
      externalData: { path: "minit2i.onnx.data", data: weightsBuf },
      graphOptimizationLevel: "all"
    }
  );
  if (targetEngine === "webgpu" && created.actualEngine === "wasm") {
    minit2iWebGpuFailed = true;
    postFallbackNotice(
      requestId,
      "minit2i",
      created.fallbackReason ?? "WebGPU session initialization failed",
      "WebGPU initialization failed for MiniT2I; switched to CPU (WASM) mode for this run."
    );
  }
  minit2iSession = created.session;
  minit2iEngine = created.actualEngine;
  return created.actualEngine;
}

async function handleMiniT2iGenerate(
  requestId: number,
  prompt: string,
  seed: number,
  engine: InferenceEngine,
  variations: VariationCount = 1
): Promise<void> {
  const batchStartedAt = performance.now();
  const variationTotal = sanitizeVariationCount(variations);
  const variationSeeds = computeVariationSeeds(seed, variationTotal);

  const activeEngine = await ensureMiniT2iSession(requestId, engine);
  if (isCancelled(requestId)) return;

  postProgress(requestId, "encoding", "Tokenizing prompt with FLAN-T5...", null);
  const encoded = minit2iTokenizer!.encodePadded(prompt, MINIT2I_PROMPT_LENGTH);

  for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++) {
    if (isCancelled(requestId)) return;

    const variationStartedAt = performance.now();
    const variationSeed = variationSeeds[variationIndex];
    const pct = Math.min(95, Math.max(5, Math.round(((variationIndex + 0.15) / variationTotal) * 100)));
    const prefix = variationTotal > 1 ? `Variation ${variationIndex + 1} of ${variationTotal} · ` : "";
    postProgress(
      requestId,
      "sampling",
      `${prefix}Generating 512×512 (4-step MeanFlow, ${activeEngine.toUpperCase()})...`,
      pct,
      1,
      1,
      variationIndex,
      variationTotal
    );

    const idsTensor = new ort.Tensor("int64", encoded.ids, [1, MINIT2I_PROMPT_LENGTH]);
    const maskTensor = new ort.Tensor("int64", encoded.mask, [1, MINIT2I_PROMPT_LENGTH]);
    const noiseTensor = new ort.Tensor("float32", generateMiniT2iNoise(variationSeed), [
      1,
      3,
      MINIT2I_RESOLUTION,
      MINIT2I_RESOLUTION
    ]);
    let outTensor: ort.Tensor | undefined;
    let rgba: Uint8ClampedArray;
    try {
      const outputs = await minit2iSession!.run({
        input_ids: idsTensor,
        attention_mask: maskTensor,
        noise: noiseTensor
      });
      outTensor = outputs.image ?? outputs[minit2iSession!.outputNames[0]];
      const rawImage = (await outTensor.getData()) as Float32Array;
      rgba = chwToRgba(rawImage, MINIT2I_RESOLUTION, MINIT2I_RESOLUTION);
    } finally {
      idsTensor.dispose();
      maskTensor.dispose();
      noiseTensor.dispose();
      outTensor?.dispose();
    }

    if (isCancelled(requestId)) return;
    const elapsedMs = Math.round(performance.now() - variationStartedAt);
    const batchElapsedMs = Math.round(performance.now() - batchStartedAt);
    self.postMessage(
      {
        type: "result",
        requestId,
        modelUsed: "minit2i",
        variationIndex,
        variationTotal,
        seed: variationSeed,
        width: MINIT2I_RESOLUTION,
        height: MINIT2I_RESOLUTION,
        rgba,
        engineUsed: activeEngine,
        vaeEngineUsed: activeEngine,
        ditMs: elapsedMs,
        decodeMs: 0,
        elapsedMs,
        batchElapsedMs,
        matchedTokens: encoded.tokenCount,
        matchedWholeWords: encoded.tokenCount,
        unmatchedWords: []
      },
      { transfer: [rgba.buffer] }
    );
  }

  if (isCancelled(requestId)) return;
  self.postMessage({
    type: "done",
    requestId,
    variationTotal,
    elapsedMs: Math.round(performance.now() - batchStartedAt)
  });
}

async function loadDl2TeSession(
  requestId: number,
  targetEngine: InferenceEngine,
  options?: { loadTokenizer?: boolean }
): Promise<InferenceEngine> {
  if (dl2TeSession) {
    await dl2TeSession.release().catch(() => undefined);
    dl2TeSession = null;
    dl2TeEngine = null;
  }

  const teProgressTracker = createDownloadProgressTracker({
    emit: (message, pct) => postProgress(requestId, "downloading", message, pct)
  });

  const [tokBuf, teGraph, teWeights] = await runConcurrentBatch(
    requestId,
    (signal) =>
      [
        options?.loadTokenizer && !dl2Tokenizer
          ? fetchAndCacheAsset(DL2_ASSETS.tokenizer, requestId, {
              allowSessionVerifiedSkip: true,
              progressTracker: teProgressTracker,
              signal
            })
          : Promise.resolve<ArrayBuffer | null>(null),
        fetchAndCacheAsset(DL2_ASSETS.textEncoderGraph, requestId, {
          allowSessionVerifiedSkip: true,
          progressTracker: teProgressTracker,
          signal
        }),
        fetchAndCacheAsset(DL2_ASSETS.textEncoderWeights, requestId, {
          allowSessionVerifiedSkip: true,
          progressTracker: teProgressTracker,
          signal
        })
      ] as const
  );

  if (tokBuf) {
    const tokJson = JSON.parse(new TextDecoder("utf-8").decode(tokBuf)) as QwenTokenizerJson;
    dl2Tokenizer = new QwenBpeTokenizer(tokJson);
  }

  if (isCancelled(requestId)) {
    throw new DOMException("Generation cancelled", "AbortError");
  }

  postProgress(
    requestId,
    "loading",
    `Loading Qwen3.5-0.8B text encoder (${targetEngine.toUpperCase()})...`,
    null
  );
  const created = await createSessionWithFallback(
    teGraph,
    targetEngine,
    "DreamLite2 Text Encoder",
    {
      externalData: { path: "text_encoder.onnx.data", data: teWeights },
      graphOptimizationLevel: "all"
    }
  );
  if (targetEngine === "webgpu" && created.actualEngine === "wasm") {
    dl2TeWebGpuFailed = true;
    postFallbackNotice(
      requestId,
      "dreamlite2",
      created.fallbackReason ?? "WebGPU text encoder initialization failed",
      "WebGPU initialization failed for DreamLite2 text encoder; switched to CPU (WASM) mode for this run."
    );
  }
  dl2TeSession = created.session;
  dl2TeEngine = created.actualEngine;
  return created.actualEngine;
}

async function loadDl2DitSession(
  requestId: number,
  targetEngine: InferenceEngine,
  options?: { prefetchVae?: boolean }
): Promise<{ actualEngine: InferenceEngine; prefetchedVaeBuf: ArrayBuffer | null }> {
  if (dl2DitSession) {
    await dl2DitSession.release().catch(() => undefined);
    dl2DitSession = null;
    dl2DitEngine = null;
  }

  const ditProgressTracker = createDownloadProgressTracker({
    emit: (message, pct) => postProgress(requestId, "downloading", message, pct)
  });

  const [ditGraph, ditWeights] = await runConcurrentBatch(
    requestId,
    (signal) =>
      [
        fetchAndCacheAsset(DL2_ASSETS.transformerGraph, requestId, {
          allowSessionVerifiedSkip: true,
          progressTracker: ditProgressTracker,
          signal
        }),
        fetchAndCacheAsset(DL2_ASSETS.transformerWeights, requestId, {
          allowSessionVerifiedSkip: true,
          progressTracker: ditProgressTracker,
          signal
        })
      ] as const
  );

  if (isCancelled(requestId)) {
    throw new DOMException("Generation cancelled", "AbortError");
  }

  postProgress(
    requestId,
    "loading",
    `Loading DreamLite2 DiT (${targetEngine.toUpperCase()})...`,
    null
  );

  if (options?.prefetchVae) {
    const vaeProgressTracker = createDownloadProgressTracker({
      emit: (message, pct) => postProgress(requestId, "downloading", message, pct)
    });
    let createdDit: { session: ort.InferenceSession; actualEngine: InferenceEngine } | null = null;
    let vaeBuf: ArrayBuffer;
    try {
      // Use "basic" optimization level to avoid ORT SimplifiedLayerNormFusion bug on this graph.
      const [created, fetchedVaeBuf] = await runConcurrentBatch(
        requestId,
        (signal) =>
          [
            createSessionWithFallback(ditGraph, targetEngine, "DreamLite2 DiT", {
              externalData: { path: "transformer.onnx.data", data: ditWeights },
              graphOptimizationLevel: "basic"
            }).then((res) => {
              createdDit = res;
              return res;
            }),
            fetchAndCacheAsset(DL2_ASSETS.vaeDecoder, requestId, {
              allowSessionVerifiedSkip: true,
              progressTracker: vaeProgressTracker,
              signal
            })
          ] as const
      );
      createdDit = created;
      vaeBuf = fetchedVaeBuf;
    } catch (err) {
      if (createdDit) {
        const orphan = createdDit as {
          session: ort.InferenceSession;
          actualEngine: InferenceEngine;
        };
        if (isCancelled(requestId)) {
          await orphan.session.release().catch(() => undefined);
        } else {
          if (targetEngine === "webgpu" && orphan.actualEngine === "wasm") {
            dl2DitWebGpuFailed = true;
          }
          dl2DitSession = orphan.session;
          dl2DitEngine = orphan.actualEngine;
        }
      }
      throw err;
    }
    if (targetEngine === "webgpu" && createdDit.actualEngine === "wasm") {
      dl2DitWebGpuFailed = true;
    }
    dl2DitSession = createdDit.session;
    dl2DitEngine = createdDit.actualEngine;
    return { actualEngine: createdDit.actualEngine, prefetchedVaeBuf: vaeBuf };
  }

  // Use "basic" optimization level to avoid ORT SimplifiedLayerNormFusion bug on this graph.
  const created = await createSessionWithFallback(ditGraph, targetEngine, "DreamLite2 DiT", {
    externalData: { path: "transformer.onnx.data", data: ditWeights },
    graphOptimizationLevel: "basic"
  });
  if (targetEngine === "webgpu" && created.actualEngine === "wasm") {
    dl2DitWebGpuFailed = true;
    postFallbackNotice(
      requestId,
      "dreamlite2",
      created.fallbackReason ?? "WebGPU DiT initialization failed",
      "WebGPU initialization failed for DreamLite2 DiT; switched to CPU (WASM) mode for this run."
    );
  }
  dl2DitSession = created.session;
  dl2DitEngine = created.actualEngine;
  return { actualEngine: created.actualEngine, prefetchedVaeBuf: null };
}

async function loadDl2VaeSession(
  requestId: number,
  targetEngine: InferenceEngine,
  allowSessionVerifiedSkip = true,
  prefetchedVaeBuf: ArrayBuffer | null = null
): Promise<InferenceEngine> {
  if (dl2VaeSession) {
    await dl2VaeSession.release().catch(() => undefined);
    dl2VaeSession = null;
    dl2VaeEngine = null;
  }
  const vaeBuf =
    prefetchedVaeBuf ??
    (await fetchAndCacheAsset(DL2_ASSETS.vaeDecoder, requestId, {
      allowSessionVerifiedSkip
    }));
  postProgress(
    requestId,
    "loading",
    `Loading TAEF2 FP16 decoder (${targetEngine.toUpperCase()})...`,
    null
  );
  const created = await createSessionWithFallback(
    vaeBuf,
    targetEngine,
    "TAEF2 FP16 Decoder",
    { graphOptimizationLevel: "all" }
  );
  if (targetEngine === "webgpu" && created.actualEngine === "wasm") {
    dl2VaeWebGpuFailed = true;
    postFallbackNotice(
      requestId,
      "dreamlite2",
      created.fallbackReason ?? "WebGPU decoder initialization failed",
      "WebGPU initialization failed for DreamLite2 decoder; switched to CPU (WASM) mode for this run."
    );
  }
  dl2VaeSession = created.session;
  dl2VaeEngine = created.actualEngine;
  return created.actualEngine;
}

export async function ensureDl2Sessions(
  requestId: number,
  preferredEngine: InferenceEngine
): Promise<InferenceEngine> {
  await releaseMiniT2iSession();

  // Do not silently latch WebGPU failure across later runs when the user chooses WebGPU again.
  if (preferredEngine === "webgpu") {
    dl2TeWebGpuFailed = false;
    dl2DitWebGpuFailed = false;
    dl2VaeWebGpuFailed = false;
  }

  const teTarget: InferenceEngine = preferredEngine;
  if (!dl2TeSession || dl2TeEngine !== teTarget) {
    await loadDl2TeSession(requestId, teTarget, { loadTokenizer: true });
  } else if (!dl2Tokenizer) {
    const tokBuf = await fetchAndCacheAsset(DL2_ASSETS.tokenizer, requestId, {
      allowSessionVerifiedSkip: true
    });
    const tokJson = JSON.parse(new TextDecoder("utf-8").decode(tokBuf)) as QwenTokenizerJson;
    dl2Tokenizer = new QwenBpeTokenizer(tokJson);
  }

  const ditTarget: InferenceEngine = preferredEngine;
  const vaeTarget: InferenceEngine = preferredEngine;

  let prefetchedVaeBuf: ArrayBuffer | null = null;
  if (!dl2DitSession || dl2DitEngine !== ditTarget) {
    const shouldPrefetchVae = !dl2VaeSession || dl2VaeEngine !== vaeTarget;
    const ditResult = await loadDl2DitSession(requestId, ditTarget, {
      prefetchVae: shouldPrefetchVae
    });
    prefetchedVaeBuf = ditResult.prefetchedVaeBuf;
  }
  if (!dl2VaeSession || dl2VaeEngine !== vaeTarget) {
    await loadDl2VaeSession(requestId, vaeTarget, true, prefetchedVaeBuf);
  }

  return dl2DitEngine ?? ditTarget;
}

async function runDl2TextEncoder(
  encoded: { ids: BigInt64Array; mask: BigInt64Array; tokenCount: number }
): Promise<ReturnType<typeof sliceAndPadDl2Embeddings>> {
  const idsTensor = new ort.Tensor("int64", encoded.ids, [1, DL2_TE_SEQ_LEN]);
  const maskTensor = new ort.Tensor("int64", encoded.mask, [1, DL2_TE_SEQ_LEN]);
  let hsTensor: ort.Tensor | undefined;
  try {
    const teOut = await dl2TeSession!.run({
      input_ids: idsTensor,
      attention_mask: maskTensor
    });
    hsTensor = teOut.last_hidden_state ?? teOut[dl2TeSession!.outputNames[0]];
    const hsData = (await hsTensor.getData()) as Float32Array;
    return sliceAndPadDl2Embeddings(
      hsData,
      encoded.tokenCount,
      DL2_TE_SEQ_LEN,
      DL2_DIT_SEQ_LEN,
      DL2_HIDDEN_DIM,
      DL2_DROP_INDEX
    );
  } finally {
    idsTensor.dispose();
    maskTensor.dispose();
    hsTensor?.dispose();
  }
}

async function runDl2DitStep(
  latents: Float32Array,
  tVal: number,
  encHiddenTensor: ort.Tensor,
  encMaskTensor: ort.Tensor
): Promise<Float32Array> {
  const [b, c, h, w] = DL2_LATENT_SHAPE;
  const latentTensor = new ort.Tensor("float32", latents, [b, c, h, w]);
  const timestepTensor = new ort.Tensor("float32", new Float32Array([tVal]), [1]);
  let outTensor: ort.Tensor | undefined;
  try {
    const outputs = await dl2DitSession!.run({
      hidden_states: latentTensor,
      encoder_hidden_states: encHiddenTensor,
      timestep: timestepTensor,
      encoder_attention_mask: encMaskTensor
    });
    outTensor = outputs.velocity ?? outputs[dl2DitSession!.outputNames[0]];
    const velocity = (await outTensor.getData()) as Float32Array;
    return velocity.slice();
  } finally {
    latentTensor.dispose();
    timestepTensor.dispose();
    outTensor?.dispose();
  }
}

async function runDl2VaeDecode(latents: Float32Array): Promise<Float32Array> {
  const [b, c, h, w] = DL2_LATENT_SHAPE;
  const decodeInput = new ort.Tensor("float32", latents, [b, c, h, w]);
  let decodedTensor: ort.Tensor | undefined;
  try {
    const outputs = await dl2VaeSession!.run({ latents: decodeInput });
    decodedTensor = outputs.image ?? outputs[dl2VaeSession!.outputNames[0]];
    const rawImage = (await decodedTensor.getData()) as Float32Array;
    return rawImage.slice();
  } finally {
    decodeInput.dispose();
    decodedTensor?.dispose();
  }
}

async function handleDreamLite2Generate(
  requestId: number,
  prompt: string,
  seed: number,
  engine: InferenceEngine,
  variations: VariationCount = 1
): Promise<void> {
  const batchStartedAt = performance.now();
  const variationTotal = sanitizeVariationCount(variations);
  const variationSeeds = computeVariationSeeds(seed, variationTotal);

  const activeEngine = await ensureDl2Sessions(requestId, engine);
  if (isCancelled(requestId)) return;

  postProgress(
    requestId,
    "encoding",
    `Encoding prompt with Qwen3.5-0.8B (${(dl2TeEngine ?? activeEngine).toUpperCase()})...`,
    null
  );

  const rendered = DL2_T2I_TEMPLATE.replace("{}", prompt);
  const encoded = dl2Tokenizer!.encodePadded(rendered, DL2_TE_SEQ_LEN, DL2_PAD_TOKEN_ID);
  const { result: sliced } = await runWithWebGpuFallback({
    activeEngine: dl2TeEngine ?? activeEngine,
    shouldAbort: () => isCancelled(requestId),
    runPrimary: async () => {
      const out = await runDl2TextEncoder(encoded);
      if ((dl2TeEngine ?? activeEngine) === "webgpu") {
        const validEmb = out.embeddings.subarray(0, out.promptTokenCount * DL2_HIDDEN_DIM);
        const health = checkTensorHealth(validEmb, 1e-3);
        if (health !== "ok") {
          throw new Error(`WebGPU returned ${health} embeddings in Qwen3.5 text encoder`);
        }
      }
      return out;
    },
    onFallback: async (err) => {
      dl2TeWebGpuFailed = true;
      console.warn("[DreamLite2] Text encoder WebGPU fallback to WASM:", err);
      postFallbackNotice(
        requestId,
        "dreamlite2",
        "WebGPU runtime error in text encoder",
        "WebGPU failed in DreamLite2 text encoder; switched to CPU (WASM) mode for this run."
      );
      postProgress(
        requestId,
        "encoding",
        "WebGPU failed in text encoder — retrying on WASM...",
        null
      );
      await loadDl2TeSession(requestId, "wasm");
    },
    runWasmRetry: () => runDl2TextEncoder(encoded)
  });

  if (isCancelled(requestId)) return;

  const [b, c, h, w] = DL2_LATENT_SHAPE;
  const totalSteps = DL2_SCHEDULER.timesteps.length;
  const encHiddenTensor = new ort.Tensor("float32", sliced.embeddings, [
    1,
    DL2_DIT_SEQ_LEN,
    DL2_HIDDEN_DIM
  ]);
  const encMaskTensor = new ort.Tensor("int64", sliced.mask, [1, DL2_DIT_SEQ_LEN]);

  try {
    for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++) {
      if (isCancelled(requestId)) return;

      const variationStartedAt = performance.now();
      const variationSeed = variationSeeds[variationIndex];
      const latents = generateGaussianLatents(b * c * h * w, variationSeed);

      const ditStartedAt = performance.now();
      for (let step = 0; step < totalSteps; step++) {
        if (isCancelled(requestId)) return;
        const tVal = DL2_SCHEDULER.timesteps[step];
        const sigma = DL2_SCHEDULER.sigmas[step];
        const sigmaNext = DL2_SCHEDULER.sigmas[step + 1];

        postProgress(
          requestId,
          "sampling",
          formatVariationProgressMessage({
            variationIndex,
            variationTotal,
            stage: "sampling",
            step: step + 1,
            totalSteps,
            engineLabel: (dl2DitEngine ?? activeEngine).toUpperCase()
          }),
          computeVariationProgressPct({
            variationIndex,
            variationTotal,
            stage: "sampling",
            step,
            totalSteps
          }),
          step + 1,
          totalSteps,
          variationIndex,
          variationTotal
        );

        const { result: velocity } = await runWithWebGpuFallback({
          activeEngine: dl2DitEngine ?? activeEngine,
          shouldAbort: () => isCancelled(requestId),
          runPrimary: async () => {
            const vel = await runDl2DitStep(latents, tVal, encHiddenTensor, encMaskTensor);
            if ((dl2DitEngine ?? activeEngine) === "webgpu") {
              const health = checkTensorHealth(vel, 1e-3);
              if (health !== "ok") {
                throw new Error(`WebGPU returned ${health} velocity in DiT step ${step + 1}`);
              }
            }
            return vel;
          },
          onFallback: async (err) => {
            dl2DitWebGpuFailed = true;
            console.warn("[DreamLite2] DiT WebGPU fallback to WASM:", err);
            postFallbackNotice(
              requestId,
              "dreamlite2",
              "WebGPU runtime error in DiT",
              "WebGPU failed in DreamLite2 DiT; switched to CPU (WASM) mode for this run."
            );
            postProgress(
              requestId,
              "sampling",
              "WebGPU failed in DiT — retrying step on WASM...",
              computeVariationProgressPct({
                variationIndex,
                variationTotal,
                stage: "sampling",
                step,
                totalSteps
              }),
              step + 1,
              totalSteps,
              variationIndex,
              variationTotal
            );
            await loadDl2DitSession(requestId, "wasm");
          },
          runWasmRetry: () => runDl2DitStep(latents, tVal, encHiddenTensor, encMaskTensor)
        });
        applyFlowMatchEulerStep(latents, velocity, sigma, sigmaNext);
      }
      const ditMs = Math.round(performance.now() - ditStartedAt);

      if (isCancelled(requestId)) return;
      let decodeEngine = dl2VaeEngine ?? activeEngine;
      postProgress(
        requestId,
        "decoding",
        formatVariationProgressMessage({
          variationIndex,
          variationTotal,
          stage: "decoding",
          engineLabel: decodeEngine.toUpperCase()
        }),
        computeVariationProgressPct({
          variationIndex,
          variationTotal,
          stage: "decoding",
          totalSteps
        }),
        totalSteps,
        totalSteps,
        variationIndex,
        variationTotal
      );

      const decodeStartedAt = performance.now();
      const vaeRun = await runWithWebGpuFallback({
        activeEngine: decodeEngine,
        shouldAbort: () => isCancelled(requestId),
        runPrimary: async () => {
          const img = await runDl2VaeDecode(latents);
          if (decodeEngine === "webgpu" && isDegenerateImage(img, DL2_RESOLUTION, DL2_RESOLUTION)) {
            throw new Error("WebGPU returned flat/NaN output in TAEF2 decoder");
          }
          return img;
        },
        onFallback: async (err) => {
          dl2VaeWebGpuFailed = true;
          console.warn("[DreamLite2] TAEF2 decoder WebGPU fallback to WASM:", err);
          postFallbackNotice(
            requestId,
            "dreamlite2",
            "WebGPU runtime error in TAEF2 decoder",
            "WebGPU failed in DreamLite2 decoder; switched to CPU (WASM) mode for this run."
          );
          postProgress(
            requestId,
            "decoding",
            formatVariationProgressMessage({
              variationIndex,
              variationTotal,
              stage: "decoding-retry",
              engineLabel: "WASM"
            }),
            computeVariationProgressPct({
              variationIndex,
              variationTotal,
              stage: "decoding",
              totalSteps
            }),
            totalSteps,
            totalSteps,
            variationIndex,
            variationTotal
          );
          await loadDl2VaeSession(requestId, "wasm", true);
        },
        runWasmRetry: () => runDl2VaeDecode(latents)
      });
      const rawImage = vaeRun.result;
      decodeEngine = vaeRun.engineUsed;

      const rgba = chwToRgba(rawImage, DL2_RESOLUTION, DL2_RESOLUTION);
      const decodeMs = Math.round(performance.now() - decodeStartedAt);

      if (isCancelled(requestId)) return;
      const elapsedMs = Math.round(performance.now() - variationStartedAt);
      const batchElapsedMs = Math.round(performance.now() - batchStartedAt);
      self.postMessage(
        {
          type: "result",
          requestId,
          modelUsed: "dreamlite2",
          variationIndex,
          variationTotal,
          seed: variationSeed,
          width: DL2_RESOLUTION,
          height: DL2_RESOLUTION,
          rgba,
          engineUsed: dl2DitEngine ?? activeEngine,
          vaeEngineUsed: decodeEngine,
          ditMs,
          decodeMs,
          elapsedMs,
          batchElapsedMs,
          matchedTokens: sliced.promptTokenCount,
          matchedWholeWords: sliced.promptTokenCount,
          unmatchedWords: []
        },
        { transfer: [rgba.buffer] }
      );
    }
  } finally {
    encHiddenTensor.dispose();
    encMaskTensor.dispose();
  }

  if (isCancelled(requestId)) return;
  self.postMessage({
    type: "done",
    requestId,
    variationTotal,
    elapsedMs: Math.round(performance.now() - batchStartedAt)
  });
}

export interface GenerateWorkerRuntime {
  enqueue: (task: () => Promise<void>) => Promise<void>;
  cancel: (requestId: number) => void;
  markLatestGenerate: (requestId: number) => void;
  clearSessions: () => Promise<void>;
  validatePrompt: (requestId: number, prompt: string, model?: GenerateModelId) => Promise<void>;
  generate: (msg: Extract<GenerateRequest, { type: "generate" }>) => Promise<void>;
}

export function createGenerateWorkerMessageHandler(runtime: GenerateWorkerRuntime) {
  return (event: MessageEvent<GenerateRequest>): void => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "cancel") {
      runtime.cancel(msg.requestId);
      return;
    }

    if (msg.type === "clearSessions") {
      void runtime.enqueue(() => runtime.clearSessions());
      return;
    }

    if (msg.type === "validatePrompt") {
      void runtime.enqueue(() => runtime.validatePrompt(msg.requestId, msg.prompt, msg.model));
      return;
    }

    if (msg.type === "generate") {
      runtime.markLatestGenerate(msg.requestId);
      void runtime.enqueue(() => runtime.generate(msg));
    }
  };
}

export function resetGenerateWorkerStateForTests(): void {
  for (const set of activeBatchControllers.values()) {
    for (const controller of set) {
      controller.abort();
    }
  }
  activeBatchControllers.clear();
  cancelledRequestIds.clear();
  verifiedUrlsInSession.clear();
  latestGenerateRequestId = 0;
  dl2Tokenizer = null;
  dl2TeSession = null;
  dl2TeEngine = null;
  dl2DitSession = null;
  dl2DitEngine = null;
  dl2VaeSession = null;
  dl2VaeEngine = null;
  dl2TeWebGpuFailed = false;
  dl2DitWebGpuFailed = false;
  dl2VaeWebGpuFailed = false;
  minit2iSession = null;
  minit2iEngine = null;
  minit2iTokenizer = null;
  minit2iWebGpuFailed = false;
}

export function createDefaultGenerateWorkerRuntime(): GenerateWorkerRuntime {
  return {
    enqueue: (task) => {
      commandQueue = enqueueCommand(task);
      return commandQueue;
    },
    cancel: (requestId) => {
      cancelGenerateRequest(requestId);
    },
    markLatestGenerate: (requestId) => {
      markLatestGenerateRequest(requestId);
    },
    clearSessions: async () => {
      await releaseMiniT2iSession();
      await releaseDl2Sessions();
      resetWebGpuFallbackFlags();
      self.postMessage({ type: "sessionsCleared" });
    },
    validatePrompt: async (requestId) => {
      self.postMessage({
        type: "promptValidation",
        requestId,
        available: false,
        unmatchedWords: [],
        tokenCount: 0
      });
    },
    generate: async (msg) => {
      if (isCancelled(msg.requestId)) {
        clearCancelledId(msg.requestId);
        return;
      }
      const model = msg.model ?? DEFAULT_GENERATE_MODEL;
      try {
        if (model === "dreamlite2") {
          await handleDreamLite2Generate(
            msg.requestId,
            msg.prompt,
            msg.seed,
            msg.engine,
            sanitizeVariationCount(msg.variations)
          );
        } else {
          await handleMiniT2iGenerate(
            msg.requestId,
            msg.prompt,
            msg.seed,
            msg.engine,
            sanitizeVariationCount(msg.variations)
          );
        }
      } catch (err) {
        if (isCancelled(msg.requestId) || isAbortLikeError(err)) {
          return;
        }
        const code = classifyGenerateWorkerError(err, msg.engine);
        const message = err instanceof Error ? err.message : String(err);
        if (typeof self !== "undefined" && typeof self.postMessage === "function") {
          self.postMessage({
            type: "error",
            requestId: msg.requestId,
            code,
            engine: msg.engine,
            model,
            message
          });
        }
      } finally {
        activeBatchControllers.delete(msg.requestId);
        clearCancelledId(msg.requestId);
      }
    }
  };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = createGenerateWorkerMessageHandler(createDefaultGenerateWorkerRuntime());
}
