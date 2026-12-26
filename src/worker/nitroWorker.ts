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
import { verifyIntegrity } from "../utils/sha256";

type NitroRequest =
  | {
      type: "generate";
      requestId: number;
      prompt: string;
      seed: number;
      steps?: number;
      engine: InferenceEngine;
      variations?: VariationCount;
    }
  | { type: "validatePrompt"; requestId: number; prompt: string }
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

let activeRequestId = 0;
let cancelledRequestId = 0;

let cachedLut: NitroLutData | null = null;
let cachedVocab: NitroLutVocab | null = null;
let cachedTokVocab: Record<string, number> | null = null;

let ditSession: ort.InferenceSession | null = null;
let ditEngine: InferenceEngine | null = null;
let vaeSession: ort.InferenceSession | null = null;
let vaeEngine: InferenceEngine | null = null;

function isCancelled(requestId: number): boolean {
  return cancelledRequestId === requestId || activeRequestId !== requestId;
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

async function fetchAndCacheAsset(
  asset: NitroBinaryAsset,
  requestId: number
): Promise<ArrayBuffer> {
  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(asset.url);
      if (hit) {
        const buf = await hit.arrayBuffer();
        try {
          await verifyIntegrity(new Uint8Array(buf), asset.sha256, asset.label);
          return buf;
        } catch {
          await cache.delete(asset.url);
        }
      }
    } catch {
      // CacheStorage unavailable or corrupted; fall through to network
    }
  }

  postProgress(requestId, "downloading", `Downloading ${asset.label}...`, 0);
  const res = await fetch(asset.url, { mode: "cors", credentials: "omit" });
  if (!res.ok) {
    throw new Error(`Failed to download ${asset.label} (HTTP ${res.status})`);
  }

  const contentLenHeader = res.headers.get("Content-Length");
  const totalBytes = contentLenHeader ? Number.parseInt(contentLenHeader, 10) : asset.maxBytes;

  let bytes: Uint8Array;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    while (true) {
      if (isCancelled(requestId)) {
        await reader.cancel().catch(() => undefined);
        throw new DOMException("Generation cancelled", "AbortError");
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.byteLength;
        const pct = totalBytes > 0 ? Math.min(100, Math.round((loaded / totalBytes) * 100)) : null;
        postProgress(
          requestId,
          "downloading",
          `Downloading ${asset.label}${pct !== null ? ` (${pct}%)` : ""}`,
          pct
        );
      }
    }
    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  await verifyIntegrity(bytes, asset.sha256, asset.label);

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await cache.put(
        asset.url,
        new Response(bytes.buffer.slice(0) as ArrayBuffer, {
          headers: {
            "Content-Type": asset.localFile.endsWith(".json")
              ? "application/json"
              : "application/octet-stream",
            "Content-Length": String(bytes.byteLength)
          }
        })
      );
    } catch {
      // Non-fatal if CacheStorage quota is full
    }
  }

  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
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
          cachedVocab = JSON.parse(decoder.decode(buf)) as NitroLutVocab;
        } catch {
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
          cachedTokVocab = extractTokenizerVocab(JSON.parse(decoder.decode(buf)));
        } catch {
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

async function ensureSessions(
  requestId: number,
  preferredEngine: InferenceEngine
): Promise<InferenceEngine> {
  const targetEngine: InferenceEngine =
    preferredEngine === "webgpu" && ditWebGpuFailed ? "wasm" : preferredEngine;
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
          const vaeBuf = await fetchAndCacheAsset(NITRO_ASSETS.vae, requestId);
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
        { transfer: [rgba.buffer] } as unknown as string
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

self.onmessage = async (event: MessageEvent<NitroRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "cancel") {
    cancelledRequestId = msg.requestId;
    if (activeRequestId === msg.requestId) {
      activeRequestId = 0;
    }
    return;
  }

  if (msg.type === "clearSessions") {
    await ditSession?.release().catch(() => undefined);
    await vaeSession?.release().catch(() => undefined);
    ditSession = null;
    ditEngine = null;
    vaeSession = null;
    vaeEngine = null;
    return;
  }

  if (msg.type === "validatePrompt") {
    try {
      const hasVocab = await loadCachedVocabsOnly();
      if (!hasVocab || !cachedVocab) {
        self.postMessage({
          type: "promptValidation",
          requestId: msg.requestId,
          available: false,
          unmatchedWords: [],
          tokenCount: 0
        });
        return;
      }
      const validation = findUnmatchedPromptWords(
        msg.prompt,
        cachedVocab,
        cachedTokVocab ?? undefined,
        NITRO_SEQ_LEN
      );
      self.postMessage({
        type: "promptValidation",
        requestId: msg.requestId,
        available: true,
        unmatchedWords: validation.unmatchedWords,
        tokenCount: validation.tokenCount
      });
    } catch {
      self.postMessage({
        type: "promptValidation",
        requestId: msg.requestId,
        available: false,
        unmatchedWords: [],
        tokenCount: 0
      });
    }
    return;
  }

  if (msg.type === "generate") {
    activeRequestId = msg.requestId;
    cancelledRequestId = 0;
    try {
      await handleGenerate(
        msg.requestId,
        msg.prompt,
        msg.seed,
        msg.engine,
        sanitizeVariationCount(msg.variations),
        msg.steps
      );
    } catch (err) {
      if (isCancelled(msg.requestId)) return;
      const message = err instanceof Error ? err.message : String(err);
      self.postMessage({
        type: "error",
        requestId: msg.requestId,
        message
      });
    }
  }
};
