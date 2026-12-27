import * as ort from "onnxruntime-web";
import type { InferenceEngine, InferenceErrorCode } from "../types/inference";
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
export const NITRO_DOWNLOAD_TIMEOUT_MS = 120_000;
let ortConfigured = false;

function configureOrt(): void {
  if (ortConfigured) return;
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = 1;
  ortConfigured = true;
}

export function classifyNitroWorkerError(err: unknown, engine: InferenceEngine): InferenceErrorCode {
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

let latestGenerateRequestId = 0;
const cancelledRequestIds = new Set<number>();
const activeDownloadControllers = new Map<number, AbortController>();
const verifiedUrlsInSession = new Set<string>();
let commandQueue: Promise<void> = Promise.resolve();

export function abortActiveDownload(requestId: number): void {
  const controller = activeDownloadControllers.get(requestId);
  if (controller) {
    controller.abort();
    activeDownloadControllers.delete(requestId);
  }
}

export function cancelNitroRequest(requestId: number): void {
  cancelledRequestIds.add(requestId);
  abortActiveDownload(requestId);
  if (latestGenerateRequestId === requestId) {
    latestGenerateRequestId = 0;
  }
}

export function markLatestNitroGenerate(requestId: number): void {
  if (latestGenerateRequestId !== 0 && latestGenerateRequestId !== requestId) {
    abortActiveDownload(latestGenerateRequestId);
  }
  latestGenerateRequestId = requestId;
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
  if (!res.body) {
    if (shouldAbort() || signal?.aborted) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  const reader = res.body.getReader();
  const onSignalAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onSignalAbort, { once: true });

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
      if (shouldAbort() || signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        prealloc = null;
        overflowChunks.length = 0;
        throw new DOMException("Generation cancelled", "AbortError");
      }
      const { done, value } = await reader.read();
      if (shouldAbort() || signal?.aborted) {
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

export async function fetchAndCacheAsset(
  asset: NitroBinaryAsset,
  requestId: number,
  options?: { allowSessionVerifiedSkip?: boolean; timeoutMs?: number }
): Promise<ArrayBuffer> {
  if (isCancelled(requestId)) {
    throw new DOMException("Generation cancelled", "AbortError");
  }

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(asset.url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (options?.allowSessionVerifiedSkip && verifiedUrlsInSession.has(asset.url)) {
          return buf;
        }
        try {
          await verifyIntegrity(new Uint8Array(buf), asset.sha256, asset.label);
          verifiedUrlsInSession.add(asset.url);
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

  if (isCancelled(requestId)) {
    throw new DOMException("Generation cancelled", "AbortError");
  }

  postProgress(requestId, "downloading", `Downloading ${asset.label}...`, 0);

  const timeoutMs = options?.timeoutMs ?? NITRO_DOWNLOAD_TIMEOUT_MS;
  const controller = new AbortController();
  activeDownloadControllers.set(requestId, controller);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const res = await fetch(asset.url, {
      mode: "cors",
      credentials: "omit",
      signal: controller.signal
    });
    if (isCancelled(requestId)) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    if (!res.ok) {
      throw new Error(`Failed to download ${asset.label} (HTTP ${res.status})`);
    }

    const contentLenHeader = res.headers.get("Content-Length");
    const parsedLen = contentLenHeader ? Number.parseInt(contentLenHeader, 10) : 0;
    const totalBytes = Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : asset.maxBytes;
    const maxPreallocBytes = Math.max(asset.maxBytes * 2, 16 * 1024 * 1024);

    bytes = await readStreamedResponseBytes(
      res,
      Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : 0,
      maxPreallocBytes,
      () => isCancelled(requestId) || timedOut,
      (loaded) => {
        const pct = totalBytes > 0 ? Math.min(100, Math.round((loaded / totalBytes) * 100)) : null;
        postProgress(
          requestId,
          "downloading",
          `Downloading ${asset.label}${pct !== null ? ` (${pct}%)` : ""}`,
          pct
        );
      },
      controller.signal
    );

    if (isCancelled(requestId)) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    if (timedOut) {
      throw new Error(`Download timed out for ${asset.label} after ${timeoutMs}ms`);
    }
  } catch (err) {
    if (isCancelled(requestId)) {
      throw new DOMException("Generation cancelled", "AbortError");
    }
    if (timedOut) {
      throw new Error(`Download timed out for ${asset.label} after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (activeDownloadControllers.get(requestId) === controller) {
      activeDownloadControllers.delete(requestId);
    }
  }

  await verifyIntegrity(bytes, asset.sha256, asset.label);
  verifiedUrlsInSession.add(asset.url);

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
          verifiedUrlsInSession.add(NITRO_ASSETS.lutVocab.url);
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
          verifiedUrlsInSession.add(NITRO_ASSETS.tokenizer.url);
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

async function ensureLutAssets(requestId: number): Promise<void> {
  const decoder = new TextDecoder("utf-8");
  if (!cachedVocab) {
    const vocabBuf = await fetchAndCacheAsset(NITRO_ASSETS.lutVocab, requestId);
    cachedVocab = JSON.parse(decoder.decode(vocabBuf)) as NitroLutVocab;
  }
  if (!cachedTokVocab) {
    const tokBuf = await fetchAndCacheAsset(NITRO_ASSETS.tokenizer, requestId);
    cachedTokVocab = extractTokenizerVocab(JSON.parse(decoder.decode(tokBuf)));
  }
  if (!cachedLut) {
    const lutBuf = await fetchAndCacheAsset(NITRO_ASSETS.lutBin, requestId);
    cachedLut = parseNel1Lut(lutBuf);
  }
}

async function createSessionWithFallback(
  bytes: ArrayBuffer,
  preferredEngine: InferenceEngine,
  label: string
): Promise<{ session: ort.InferenceSession; actualEngine: InferenceEngine; fallbackReason?: string }> {
  configureOrt();
  const attempts: InferenceEngine[] =
    preferredEngine === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];

  let lastErr: unknown;
  let webGpuErrorReason: string | undefined;
  for (const ep of attempts) {
    try {
      const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
        executionProviders: [ep],
        graphOptimizationLevel: "all"
      });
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
        // Retry cleanly on WASM
        continue;
      }
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`Failed to initialize ${label}: ${msg}`);
}

let ditWebGpuFailed = false;

export function resetWebGpuFallbackFlags(): void {
  minit2iWebGpuFailed = false;
  ditWebGpuFailed = false;
}

export function getWebGpuFallbackFlags(): { minit2i: boolean; dit: boolean } {
  return { minit2i: minit2iWebGpuFailed, dit: ditWebGpuFailed };
}

export async function releaseNitroSessions(): Promise<void> {
  await ditSession?.release().catch(() => undefined);
  await vaeSession?.release().catch(() => undefined);
  ditSession = null;
  ditEngine = null;
  vaeSession = null;
  vaeEngine = null;
  ditWebGpuFailed = false;
}

export async function releaseMiniT2iSession(): Promise<void> {
  await minit2iSession?.release().catch(() => undefined);
  minit2iSession = null;
  minit2iEngine = null;
  minit2iWebGpuFailed = false;
}

export async function ensureMiniT2iSession(
  requestId: number,
  preferredEngine: InferenceEngine
): Promise<InferenceEngine> {
  if (!minit2iTokenizer) {
    const vocabBuf = await fetchAndCacheAsset(MINIT2I_ASSETS.vocab, requestId);
    const vocab = JSON.parse(new TextDecoder("utf-8").decode(vocabBuf)) as T5VocabEntry[];
    minit2iTokenizer = new T5Tokenizer(vocab);
  }

  // Do not silently latch WebGPU failure across later runs when the user chooses WebGPU again.
  if (preferredEngine === "webgpu") {
    minit2iWebGpuFailed = false;
  }
  const targetEngine: InferenceEngine = preferredEngine;

  if (minit2iSession && minit2iEngine === targetEngine) {
    return minit2iEngine;
  }

  await releaseNitroSessions();
  await releaseMiniT2iSession();

  const graphBuf = await fetchAndCacheAsset(MINIT2I_ASSETS.graph, requestId);
  const weightsBuf = await fetchAndCacheAsset(MINIT2I_ASSETS.weights, requestId);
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
  let webGpuErrorReason = "";
  for (const ep of attempts) {
    try {
      const session = await ort.InferenceSession.create(new Uint8Array(graphBuf), {
        executionProviders: [ep],
        externalData: [{ path: "minit2i.onnx.data", data: new Uint8Array(weightsBuf) }],
        graphOptimizationLevel: "all"
      });
      if (targetEngine === "webgpu" && ep === "wasm") {
        minit2iWebGpuFailed = true;
        postFallbackNotice(
          requestId,
          "minit2i",
          webGpuErrorReason || "WebGPU session initialization failed",
          "WebGPU initialization failed for MiniT2I; switched to CPU (WASM) mode for this run."
        );
      }
      minit2iSession = session;
      minit2iEngine = ep;
      return ep;
    } catch (err) {
      lastErr = err;
      if (ep === "webgpu") {
        minit2iWebGpuFailed = true;
        webGpuErrorReason = err instanceof Error ? err.message : String(err);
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
  preferredEngine: InferenceEngine
): Promise<InferenceEngine> {
  await releaseMiniT2iSession();
  // Do not silently latch WebGPU failure across later runs when the user chooses WebGPU again.
  if (preferredEngine === "webgpu") {
    ditWebGpuFailed = false;
  }
  const targetEngine: InferenceEngine = preferredEngine;
  let effectiveEngine: InferenceEngine = targetEngine;

  if (!ditSession || ditEngine !== targetEngine) {
    if (ditSession) {
      await ditSession.release().catch(() => undefined);
      ditSession = null;
      ditEngine = null;
    }
    const ditBuf = await fetchAndCacheAsset(NITRO_ASSETS.dit, requestId);
    postProgress(requestId, "loading", `Loading Nitro-E DiT (${targetEngine.toUpperCase()})...`, null);
    const created = await createSessionWithFallback(ditBuf, targetEngine, "Nitro-E DiT");
    if (targetEngine === "webgpu" && created.actualEngine === "wasm") {
      ditWebGpuFailed = true;
      postFallbackNotice(
        requestId,
        "nitro-e",
        created.fallbackReason ?? "WebGPU session initialization failed",
        "WebGPU initialization failed for Nitro-E; switched to CPU (WASM) mode for this run."
      );
    }
    ditSession = created.session;
    ditEngine = created.actualEngine;
    effectiveEngine = created.actualEngine;
  } else if (ditEngine) {
    effectiveEngine = ditEngine;
  }

  if (!vaeSession || vaeEngine !== effectiveEngine) {
    if (vaeSession) {
      await vaeSession.release().catch(() => undefined);
      vaeSession = null;
      vaeEngine = null;
    }
    const vaeBuf = await fetchAndCacheAsset(NITRO_ASSETS.vae, requestId);
    postProgress(
      requestId,
      "loading",
      `Loading DC-AE MP16 Decoder (${effectiveEngine.toUpperCase()})...`,
      null
    );
    const created = await createSessionWithFallback(vaeBuf, effectiveEngine, "DC-AE MP16 Decoder");
    if (effectiveEngine === "webgpu" && created.actualEngine === "wasm") {
      postFallbackNotice(
        requestId,
        "nitro-e",
        created.fallbackReason ?? "WebGPU decoder initialization failed",
        "WebGPU decoder failed; switched DC-AE decode to CPU (WASM) mode for this run."
      );
    }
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

  await ensureLutAssets(requestId);
  if (isCancelled(requestId)) return;

  postProgress(requestId, "encoding", "Encoding prompt with compact LUT...", null);
  const encoded = encodePromptFromLut(
    prompt,
    cachedLut!,
    cachedVocab!,
    cachedTokVocab!,
    NITRO_SEQ_LEN
  );

  const activeEngine = await ensureSessions(requestId, engine);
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
          postFallbackNotice(
            requestId,
            "nitro-e",
            "Degenerate WebGPU VAE output detected",
            "WebGPU decoder produced invalid output; switched DC-AE decode to CPU (WASM) mode for this run."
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

export function resetNitroWorkerStateForTests(): void {
  for (const controller of activeDownloadControllers.values()) {
    controller.abort();
  }
  activeDownloadControllers.clear();
  cancelledRequestIds.clear();
  verifiedUrlsInSession.clear();
  latestGenerateRequestId = 0;
  cachedLut = null;
  cachedVocab = null;
  cachedTokVocab = null;
  ditSession = null;
  ditEngine = null;
  vaeSession = null;
  vaeEngine = null;
  minit2iSession = null;
  minit2iEngine = null;
  minit2iTokenizer = null;
  minit2iWebGpuFailed = false;
  ditWebGpuFailed = false;
}

export function createDefaultNitroWorkerRuntime(): NitroWorkerRuntime {
  return {
    enqueue: (task) => {
      commandQueue = enqueueCommand(task);
      return commandQueue;
    },
    cancel: (requestId) => {
      cancelNitroRequest(requestId);
    },
    markLatestGenerate: (requestId) => {
      markLatestNitroGenerate(requestId);
    },
    clearSessions: async () => {
      await releaseNitroSessions();
      await releaseMiniT2iSession();
      resetWebGpuFallbackFlags();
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
      const model = msg.model ?? DEFAULT_GENERATE_MODEL;
      try {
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
        if (isCancelled(msg.requestId) || isAbortLikeError(err)) {
          return;
        }
        const code = classifyNitroWorkerError(err, msg.engine);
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
        activeDownloadControllers.delete(msg.requestId);
        clearCancelledId(msg.requestId);
      }
    }
  };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = createNitroWorkerMessageHandler(createDefaultNitroWorkerRuntime());
}
