import * as ort from "onnxruntime-web";
import type { InferenceEngine } from "../types/inference";
import { MODEL_CACHE_NAME } from "../utils/modelCache";
import {
  buildFlowMatchSchedule,
  NITRO_ASSETS,
  NITRO_HIDDEN_DIM,
  NITRO_LATENT_SHAPE,
  NITRO_RESOLUTION,
  NITRO_SCHEDULER,
  NITRO_SEQ_LEN,
  type NitroBinaryAsset
} from "../utils/nitroConfig";
import {
  encodePromptFromLut,
  extractTokenizerVocab,
  findUnmatchedPromptWords,
  parseNel1Lut,
  type NitroLutData,
  type NitroLutVocab
} from "../utils/nitroLut";
import {
  applyFlowMatchEulerStep,
  chwToRgba,
  generateGaussianLatents
} from "../utils/nitroSampler";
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
import { T5Tokenizer, type T5VocabEntry } from "../utils/t5Tokenizer";
import { verifyIntegrity } from "../utils/sha256";

type NitroRequest =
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

type NitroStage = "downloading" | "loading" | "encoding" | "sampling" | "decoding";

const ORT_BASE = new URL("../ort/", import.meta.url).toString();
let ortConfigured = false;

function configureOrt(): void {
  if (ortConfigured) return;
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = 1;
  ortConfigured = true;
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
  cachedLut = null;
  cachedVocab = null;
  cachedTokVocab = null;
  minit2iTokenizer = null;
  minit2iWebGpuFailed = false;
  ditWebGpuFailed = false;
  await releaseNitroSessions();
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

export function createSerialCommandQueue() {
  let tail: Promise<void> = Promise.resolve();
  return function enqueue(task: () => Promise<void>): Promise<void> {
    const next = tail.then(task, task);
    tail = next.catch(() => undefined);
    return next;
  };
}

const enqueueCommand = createSerialCommandQueue();

let cachedLut: NitroLutData | null = null;
let cachedVocab: NitroLutVocab | null = null;
let cachedTokVocab: Record<string, number> | null = null;

let ditSession: ort.InferenceSession | null = null;
let ditEngine: InferenceEngine | null = null;
let vaeSession: ort.InferenceSession | null = null;
let vaeEngine: InferenceEngine | null = null;
let minit2iSession: ort.InferenceSession | null = null;
let minit2iEngine: InferenceEngine | null = null;
let minit2iTokenizer: T5Tokenizer | null = null;
let minit2iWebGpuFailed = false;

function isCancelled(requestId: number): boolean {
  return cancelledRequestIds.has(requestId) || latestGenerateRequestId !== requestId;
}

function clearCancelledId(requestId: number): void {
  cancelledRequestIds.delete(requestId);
  activeBatchControllers.delete(requestId);
}

function postProgress(
  requestId: number,
  stage: NitroStage,
  message: string,
  pct: number | null,
  step?: number,
  totalSteps?: number,
  variationIndex?: number,
  variationTotal?: number
): void {
  if (isCancelled(requestId)) return;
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
 * minimizing transient peak memory.
 *
 * When Content-Length is known and reasonable (<= maxPreallocBytes), chunks are
 * copied directly into a single preallocated buffer instead of holding both
 * `chunks[]` and a concatenated copy simultaneously.
 */
export async function readStreamedResponseBytes(
  res: Response,
  expectedLength: number,
  maxPreallocBytes: number,
  shouldAbort: () => boolean,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
  const isAborted = (): boolean => shouldAbort() || Boolean(signal?.aborted);

  if (!res.body) {
    if (isAborted()) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (isAborted()) {
      throw new DOMException("Generation cancelled", "AbortError");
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
    expectedLength <= maxPreallocBytes;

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

      if (prealloc && loaded + value.byteLength <= prealloc.byteLength) {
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

      loaded += value.byteLength;
      onProgress?.(loaded, expectedLength);
    }
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onSignalAbort);
    }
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
}

export async function fetchAndCacheAsset(
  asset: NitroBinaryAsset,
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
  const res = await fetch(asset.url, {
    mode: "cors",
    credentials: "omit",
    signal: options?.signal
  });
  if (!res.ok) {
    throw new Error(`Failed to download ${asset.label} (HTTP ${res.status})`);
  }

  const contentLenHeader = res.headers.get("Content-Length");
  const parsedLen = contentLenHeader ? Number.parseInt(contentLenHeader, 10) : 0;
  const totalBytes = Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : asset.maxBytes;
  tracker.updateAssetTotal(asset.url, totalBytes);
  const maxPreallocBytes = Math.max(asset.maxBytes * 2, 16 * 1024 * 1024);

  const bytes = await readStreamedResponseBytes(
    res,
    Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : 0,
    maxPreallocBytes,
    checkAbort,
    (loaded) => {
      tracker.updateAssetLoaded(asset.url, loaded);
    },
    options?.signal
  );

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

async function loadCachedVocabsOnly(): Promise<boolean> {
  if (cachedVocab && cachedTokVocab) return true;
  if (typeof caches === "undefined") return Boolean(cachedVocab);

  const decoder = new TextDecoder("utf-8");
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    if (!cachedVocab) {
      const vocabHit = await cache.match(NITRO_ASSETS.lutVocab.url);
      if (vocabHit) {
        const buf = await vocabHit.arrayBuffer();
        try {
          await verifyIntegrity(new Uint8Array(buf), NITRO_ASSETS.lutVocab.sha256, NITRO_ASSETS.lutVocab.label);
          verifiedUrlsInSession.set(NITRO_ASSETS.lutVocab.url, {
            sha256: NITRO_ASSETS.lutVocab.sha256.toLowerCase(),
            byteLength: buf.byteLength
          });
          cachedVocab = JSON.parse(decoder.decode(buf)) as NitroLutVocab;
        } catch {
          verifiedUrlsInSession.delete(NITRO_ASSETS.lutVocab.url);
          await cache.delete(NITRO_ASSETS.lutVocab.url);
        }
      }
    }
    if (!cachedTokVocab) {
      const tokHit = await cache.match(NITRO_ASSETS.tokenizer.url);
      if (tokHit) {
        const buf = await tokHit.arrayBuffer();
        try {
          await verifyIntegrity(new Uint8Array(buf), NITRO_ASSETS.tokenizer.sha256, NITRO_ASSETS.tokenizer.label);
          verifiedUrlsInSession.set(NITRO_ASSETS.tokenizer.url, {
            sha256: NITRO_ASSETS.tokenizer.sha256.toLowerCase(),
            byteLength: buf.byteLength
          });
          cachedTokVocab = extractTokenizerVocab(JSON.parse(decoder.decode(buf)));
        } catch {
          verifiedUrlsInSession.delete(NITRO_ASSETS.tokenizer.url);
          await cache.delete(NITRO_ASSETS.tokenizer.url);
        }
      }
    }
  } catch {
    // CacheStorage unavailable; skip pre-run OOV check silently
  }
  return Boolean(cachedVocab);
}

export async function ensureLutAssets(
  requestId: number,
  options?: {
    progressTracker?: DownloadProgressTracker;
    signal?: AbortSignal;
  }
): Promise<void> {
  const decoder = new TextDecoder("utf-8");
  const needVocab = !cachedVocab;
  const needTok = !cachedTokVocab;
  const needLut = !cachedLut;
  if (!needVocab && !needTok && !needLut) return;

  const progressTracker =
    options?.progressTracker ??
    createDownloadProgressTracker({
      emit: (message, pct) => postProgress(requestId, "downloading", message, pct)
    });

  const loadAll = async (signal: AbortSignal): Promise<void> => {
    const [vocabBuf, tokBuf, lutBuf] = await Promise.all([
      needVocab
        ? fetchAndCacheAsset(NITRO_ASSETS.lutVocab, requestId, {
            allowSessionVerifiedSkip: true,
            progressTracker,
            signal
          })
        : Promise.resolve<ArrayBuffer | null>(null),
      needTok
        ? fetchAndCacheAsset(NITRO_ASSETS.tokenizer, requestId, {
            allowSessionVerifiedSkip: true,
            progressTracker,
            signal
          })
        : Promise.resolve<ArrayBuffer | null>(null),
      needLut
        ? fetchAndCacheAsset(NITRO_ASSETS.lutBin, requestId, {
            allowSessionVerifiedSkip: true,
            progressTracker,
            signal
          })
        : Promise.resolve<ArrayBuffer | null>(null)
    ]);

    if (vocabBuf) {
      cachedVocab = JSON.parse(decoder.decode(vocabBuf)) as NitroLutVocab;
    }
    if (tokBuf) {
      cachedTokVocab = extractTokenizerVocab(JSON.parse(decoder.decode(tokBuf)));
    }
    if (lutBuf) {
      cachedLut = parseNel1Lut(lutBuf);
    }
  };

  if (options?.signal) {
    await loadAll(options.signal);
  } else {
    await runConcurrentBatch(requestId, (signal) => [loadAll(signal)]);
  }
}

async function createSessionWithFallback(
  bytes: ArrayBuffer,
  preferredEngine: InferenceEngine,
  label: string
): Promise<{ session: ort.InferenceSession; actualEngine: InferenceEngine }> {
  configureOrt();
  const attempts: InferenceEngine[] =
    preferredEngine === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];

  let lastErr: unknown;
  for (const ep of attempts) {
    try {
      const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
        executionProviders: [ep],
        graphOptimizationLevel: "all"
      });
      return { session, actualEngine: ep };
    } catch (err) {
      lastErr = err;
      if (ep === "webgpu") {
        // Retry cleanly on WASM
        continue;
      }
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Failed to initialize ${label}: ${msg}`);
}

let ditWebGpuFailed = false;

async function releaseNitroSessions(): Promise<void> {
  await ditSession?.release().catch(() => undefined);
  await vaeSession?.release().catch(() => undefined);
  ditSession = null;
  ditEngine = null;
  vaeSession = null;
  vaeEngine = null;
}

async function releaseMiniT2iSession(): Promise<void> {
  await minit2iSession?.release().catch(() => undefined);
  minit2iSession = null;
  minit2iEngine = null;
}

export async function ensureMiniT2iSession(
  requestId: number,
  preferredEngine: InferenceEngine
): Promise<InferenceEngine> {
  const targetEngine: InferenceEngine =
    preferredEngine === "webgpu" && minit2iWebGpuFailed ? "wasm" : preferredEngine;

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

  await releaseNitroSessions();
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

  configureOrt();
  const attempts: InferenceEngine[] =
    targetEngine === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
  let lastErr: unknown;
  for (const ep of attempts) {
    try {
      const session = await ort.InferenceSession.create(new Uint8Array(graphBuf), {
        executionProviders: [ep],
        externalData: [{ path: "minit2i.onnx.data", data: new Uint8Array(weightsBuf) }],
        graphOptimizationLevel: "all"
      });
      if (targetEngine === "webgpu" && ep === "wasm") {
        minit2iWebGpuFailed = true;
      }
      minit2iSession = session;
      minit2iEngine = ep;
      return ep;
    } catch (err) {
      lastErr = err;
      if (ep === "webgpu") {
        minit2iWebGpuFailed = true;
        continue;
      }
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Failed to initialize MiniT2I-B-16-MF: ${msg}`);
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

export async function ensureSessions(
  requestId: number,
  preferredEngine: InferenceEngine,
  prefetchedDitBuf?: ArrayBuffer | null
): Promise<InferenceEngine> {
  await releaseMiniT2iSession();
  const targetEngine: InferenceEngine =
    preferredEngine === "webgpu" && ditWebGpuFailed ? "wasm" : preferredEngine;
  let effectiveEngine: InferenceEngine = targetEngine;
  let prefetchedVaeBuf: ArrayBuffer | null = null;

  if (!ditSession || ditEngine !== targetEngine) {
    if (ditSession) {
      await ditSession.release().catch(() => undefined);
      ditSession = null;
      ditEngine = null;
    }
    const ditBuf =
      prefetchedDitBuf ??
      (await fetchAndCacheAsset(NITRO_ASSETS.dit, requestId, {
        allowSessionVerifiedSkip: true
      }));
    postProgress(requestId, "loading", `Loading Nitro-E DiT (${targetEngine.toUpperCase()})...`, null);

    const shouldPrefetchVae = !vaeSession || vaeEngine !== targetEngine;
    if (shouldPrefetchVae) {
      const vaeProgressTracker = createDownloadProgressTracker({
        emit: (message, pct) => postProgress(requestId, "downloading", message, pct)
      });
      let createdDit: { session: ort.InferenceSession; actualEngine: InferenceEngine } | null = null;
      let vaeBuf: ArrayBuffer;
      try {
        const [created, fetchedVaeBuf] = await runConcurrentBatch(
          requestId,
          (signal) =>
            [
              createSessionWithFallback(ditBuf, targetEngine, "Nitro-E DiT").then((res) => {
                createdDit = res;
                return res;
              }),
              fetchAndCacheAsset(NITRO_ASSETS.vae, requestId, {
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
              ditWebGpuFailed = true;
            }
            ditSession = orphan.session;
            ditEngine = orphan.actualEngine;
          }
        }
        throw err;
      }
      if (targetEngine === "webgpu" && createdDit.actualEngine === "wasm") {
        ditWebGpuFailed = true;
      }
      ditSession = createdDit.session;
      ditEngine = createdDit.actualEngine;
      effectiveEngine = createdDit.actualEngine;
      prefetchedVaeBuf = vaeBuf;
    } else {
      const created = await createSessionWithFallback(ditBuf, targetEngine, "Nitro-E DiT");
      if (targetEngine === "webgpu" && created.actualEngine === "wasm") {
        ditWebGpuFailed = true;
      }
      ditSession = created.session;
      ditEngine = created.actualEngine;
      effectiveEngine = created.actualEngine;
    }
  } else if (ditEngine) {
    effectiveEngine = ditEngine;
  }

  if (!vaeSession || vaeEngine !== effectiveEngine) {
    if (vaeSession) {
      await vaeSession.release().catch(() => undefined);
      vaeSession = null;
      vaeEngine = null;
    }
    const vaeBuf =
      prefetchedVaeBuf ??
      (await fetchAndCacheAsset(NITRO_ASSETS.vae, requestId, {
        allowSessionVerifiedSkip: true
      }));
    postProgress(
      requestId,
      "loading",
      `Loading DC-AE MP16 Decoder (${effectiveEngine.toUpperCase()})...`,
      null
    );
    const created = await createSessionWithFallback(vaeBuf, effectiveEngine, "DC-AE MP16 Decoder");
    vaeSession = created.session;
    vaeEngine = created.actualEngine;
  }

  return effectiveEngine;
}

async function handleGenerate(
  requestId: number,
  prompt: string,
  seed: number,
  engine: InferenceEngine,
  variations: VariationCount = 1,
  steps: number = NITRO_SCHEDULER.steps
): Promise<void> {
  const batchStartedAt = performance.now();
  const variationTotal = sanitizeVariationCount(variations);
  const variationSeeds = computeVariationSeeds(seed, variationTotal);

  await releaseMiniT2iSession();
  const targetEngine: InferenceEngine =
    engine === "webgpu" && ditWebGpuFailed ? "wasm" : engine;
  const needsDit = !ditSession || ditEngine !== targetEngine;
  if (needsDit && ditSession) {
    await ditSession.release().catch(() => undefined);
    ditSession = null;
    ditEngine = null;
  }

  const phase1ProgressTracker = createDownloadProgressTracker({
    emit: (message, pct) => postProgress(requestId, "downloading", message, pct)
  });

  const [, prefetchedDitBuf] = await runConcurrentBatch(
    requestId,
    (signal) =>
      [
        ensureLutAssets(requestId, { progressTracker: phase1ProgressTracker, signal }),
        needsDit
          ? fetchAndCacheAsset(NITRO_ASSETS.dit, requestId, {
              allowSessionVerifiedSkip: true,
              progressTracker: phase1ProgressTracker,
              signal
            })
          : Promise.resolve<ArrayBuffer | null>(null)
      ] as const
  );
  if (isCancelled(requestId)) return;

  postProgress(requestId, "encoding", "Encoding prompt with compact LUT...", null);
  const encoded = encodePromptFromLut(
    prompt,
    cachedLut!,
    cachedVocab!,
    cachedTokVocab!,
    NITRO_SEQ_LEN
  );

  const activeEngine = await ensureSessions(requestId, engine, prefetchedDitBuf);
  if (isCancelled(requestId)) return;

  const [b, c, h, w] = NITRO_LATENT_SHAPE;
  const schedule =
    steps === NITRO_SCHEDULER.steps
      ? { timesteps: NITRO_SCHEDULER.timesteps, sigmas: NITRO_SCHEDULER.sigmas }
      : buildFlowMatchSchedule(steps);
  const totalSteps = schedule.timesteps.length;
  const embedTensor = new ort.Tensor("float32", encoded.embeddings, [
    1,
    NITRO_SEQ_LEN,
    NITRO_HIDDEN_DIM
  ]);

  const isDegenerateImage = (data: Float32Array): boolean => {
    let min = Infinity;
    let max = -Infinity;
    const step = Math.max(1, Math.floor(data.length / 4096));
    for (let i = 0; i < data.length; i += step) {
      const v = data[i];
      if (!Number.isFinite(v)) return true;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return max - min < 0.02;
  };

  try {
    for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++) {
      if (isCancelled(requestId)) return;

      const variationStartedAt = performance.now();
      const variationSeed = variationSeeds[variationIndex];
      const latents = generateGaussianLatents(b * c * h * w, variationSeed);

      const ditStartedAt = performance.now();
      for (let step = 0; step < totalSteps; step++) {
        if (isCancelled(requestId)) return;
        const tVal = schedule.timesteps[step];
        const sigma = schedule.sigmas[step];
        const sigmaNext = schedule.sigmas[step + 1];

        postProgress(
          requestId,
          "sampling",
          formatVariationProgressMessage({
            variationIndex,
            variationTotal,
            stage: "sampling",
            step: step + 1,
            totalSteps,
            engineLabel: activeEngine.toUpperCase()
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

        const latentTensor = new ort.Tensor("float32", latents, [b, c, h, w]);
        const timestepTensor = new ort.Tensor("float32", new Float32Array([tVal]), [1]);
        let outTensor: ort.Tensor | undefined;
        try {
          const outputs = await ditSession!.run({
            hidden_states: latentTensor,
            timestep: timestepTensor,
            encoder_hidden_states: embedTensor
          });
          outTensor = outputs[ditSession!.outputNames[0]];
          const velocity = (await outTensor.getData()) as Float32Array;
          applyFlowMatchEulerStep(latents, velocity, sigma, sigmaNext);
        } finally {
          latentTensor.dispose();
          timestepTensor.dispose();
          outTensor?.dispose();
        }
      }
      const ditMs = Math.round(performance.now() - ditStartedAt);

      if (isCancelled(requestId)) return;
      let decodeEngine = vaeEngine ?? activeEngine;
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
      const decodeInput = new ort.Tensor("float32", latents, [b, c, h, w]);
      let decodedTensor: ort.Tensor | undefined;
      let rgba: Uint8ClampedArray;
      try {
        const outputs = await vaeSession!.run({ latents: decodeInput });
        decodedTensor = outputs[vaeSession!.outputNames[0]];
        let rawImage = (await decodedTensor.getData()) as Float32Array;

        // Guard against WebGPU FP16 driver bugs (e.g., all-zero or NaN shader output):
        // automatically retry the decode pass on WASM.
        if (decodeEngine === "webgpu" && isDegenerateImage(rawImage)) {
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
          decodedTensor.dispose();
          decodedTensor = undefined;
          await vaeSession?.release().catch(() => undefined);
          vaeSession = null;
          vaeEngine = null;
          const vaeBuf = await fetchAndCacheAsset(NITRO_ASSETS.vae, requestId, {
            allowSessionVerifiedSkip: true
          });
          const created = await createSessionWithFallback(vaeBuf, "wasm", "DC-AE MP16 Decoder");
          vaeSession = created.session;
          vaeEngine = created.actualEngine;
          decodeEngine = created.actualEngine;

          const retryOut = await vaeSession.run({ latents: decodeInput });
          decodedTensor = retryOut[vaeSession.outputNames[0]];
          rawImage = (await decodedTensor.getData()) as Float32Array;
        }

        rgba = chwToRgba(rawImage, NITRO_RESOLUTION, NITRO_RESOLUTION);
      } finally {
        decodeInput.dispose();
        decodedTensor?.dispose();
      }
      const decodeMs = Math.round(performance.now() - decodeStartedAt);

      if (isCancelled(requestId)) return;
      const elapsedMs = Math.round(performance.now() - variationStartedAt);
      const batchElapsedMs = Math.round(performance.now() - batchStartedAt);
      self.postMessage(
        {
          type: "result",
          requestId,
          modelUsed: "nitro-e",
          variationIndex,
          variationTotal,
          seed: variationSeed,
          width: NITRO_RESOLUTION,
          height: NITRO_RESOLUTION,
          rgba,
          engineUsed: activeEngine,
          vaeEngineUsed: decodeEngine,
          ditMs,
          decodeMs,
          elapsedMs,
          batchElapsedMs,
          matchedTokens: encoded.matchedTokens,
          matchedWholeWords: encoded.matchedWholeWords,
          unmatchedWords: encoded.unmatchedWords
        },
        { transfer: [rgba.buffer] }
      );
    }
  } finally {
    embedTensor.dispose();
  }

  if (isCancelled(requestId)) return;
  self.postMessage({
    type: "done",
    requestId,
    variationTotal,
    elapsedMs: Math.round(performance.now() - batchStartedAt)
  });
}

export interface NitroWorkerRuntime {
  enqueue: (task: () => Promise<void>) => Promise<void>;
  cancel: (requestId: number) => void;
  markLatestGenerate: (requestId: number) => void;
  clearSessions: () => Promise<void>;
  validatePrompt: (requestId: number, prompt: string, model?: GenerateModelId) => Promise<void>;
  generate: (msg: Extract<NitroRequest, { type: "generate" }>) => Promise<void>;
}

export function createNitroWorkerMessageHandler(runtime: NitroWorkerRuntime) {
  return (event: MessageEvent<NitroRequest>): void => {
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

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = createNitroWorkerMessageHandler({
    enqueue: (task) => {
      commandQueue = enqueueCommand(task);
      return commandQueue;
    },
    cancel: (requestId) => {
      cancelledRequestIds.add(requestId);
      abortActiveBatches(requestId);
      if (latestGenerateRequestId === requestId) {
        latestGenerateRequestId = 0;
      }
    },
    markLatestGenerate: (requestId) => {
      if (latestGenerateRequestId !== 0 && latestGenerateRequestId !== requestId) {
        abortActiveBatches(latestGenerateRequestId);
      }
      latestGenerateRequestId = requestId;
    },
    clearSessions: async () => {
      await releaseNitroSessions();
      await releaseMiniT2iSession();
    },
    validatePrompt: async (requestId, prompt, model = DEFAULT_GENERATE_MODEL) => {
      if (model === "minit2i") {
        self.postMessage({
          type: "promptValidation",
          requestId,
          available: false,
          unmatchedWords: [],
          tokenCount: 0
        });
        return;
      }
      try {
        const hasVocab = await loadCachedVocabsOnly();
        if (!hasVocab || !cachedVocab) {
          self.postMessage({
            type: "promptValidation",
            requestId,
            available: false,
            unmatchedWords: [],
            tokenCount: 0
          });
          return;
        }
        const validation = findUnmatchedPromptWords(
          prompt,
          cachedVocab,
          cachedTokVocab ?? undefined,
          NITRO_SEQ_LEN
        );
        self.postMessage({
          type: "promptValidation",
          requestId,
          available: true,
          unmatchedWords: validation.unmatchedWords,
          tokenCount: validation.tokenCount
        });
      } catch {
        self.postMessage({
          type: "promptValidation",
          requestId,
          available: false,
          unmatchedWords: [],
          tokenCount: 0
        });
      }
    },
    generate: async (msg) => {
      if (isCancelled(msg.requestId)) {
        clearCancelledId(msg.requestId);
        return;
      }
      try {
        const model = msg.model ?? DEFAULT_GENERATE_MODEL;
        if (model === "minit2i") {
          await handleMiniT2iGenerate(
            msg.requestId,
            msg.prompt,
            msg.seed,
            msg.engine,
            sanitizeVariationCount(msg.variations)
          );
        } else {
          await handleGenerate(
            msg.requestId,
            msg.prompt,
            msg.seed,
            msg.engine,
            sanitizeVariationCount(msg.variations),
            msg.steps
          );
        }
      } catch (err) {
        if (isCancelled(msg.requestId)) return;
        const message = err instanceof Error ? err.message : String(err);
        self.postMessage({
          type: "error",
          requestId: msg.requestId,
          message
        });
      } finally {
        clearCancelledId(msg.requestId);
      }
    }
  });
}
