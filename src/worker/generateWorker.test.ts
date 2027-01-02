import * as ort from "onnxruntime-web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DL2_ASSETS, type BinaryAsset } from "../utils/dreamlite2Config";
import { MINIT2I_ASSETS } from "../utils/minit2iConfig";
import * as sha256Module from "../utils/sha256";
import { sha256Hex } from "../utils/sha256";
import {
  cancelGenerateRequest,
  checkTensorHealth,
  classifyGenerateWorkerError,
  clearVerifiedSessionCacheForTesting,
  createDefaultGenerateWorkerRuntime,
  createDownloadProgressTracker,
  createGenerateWorkerMessageHandler,
  createSerialCommandQueue,
  ensureDl2Sessions,
  ensureMiniT2iSession,
  fetchAndCacheAsset,
  GENERATE_DOWNLOAD_TIMEOUT_MS,
  getVerifiedSessionEntryForTesting,
  getWebGpuFallbackFlags,
  isDegenerateImage,
  markLatestGenerateRequest,
  readStreamedResponseBytes,
  resetGenerateWorkerStateForTests,
  resetWorkerStateForTesting,
  runConcurrentBatch,
  runWithWebGpuFallback
} from "./generateWorker";

function makeStreamResponse(chunks: Uint8Array[], headers?: Record<string, string>): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    }
  });
  return new Response(stream, { headers });
}

describe("createSerialCommandQueue", () => {
  it("runs tasks strictly sequentially even when earlier tasks reject", async () => {
    const enqueue = createSerialCommandQueue();
    const events: string[] = [];

    const p1 = enqueue(async () => {
      events.push("start-1");
      await Promise.resolve();
      events.push("end-1");
      throw new Error("boom");
    });

    const p2 = enqueue(async () => {
      events.push("start-2");
      await Promise.resolve();
      events.push("end-2");
    });

    await expect(p1).rejects.toThrow("boom");
    await p2;

    expect(events).toEqual(["start-1", "end-1", "start-2", "end-2"]);
  });
});

describe("createGenerateWorkerMessageHandler", () => {
  it("serializes generate, validatePrompt, and clearSessions while handling cancel immediately", async () => {
    const enqueue = createSerialCommandQueue();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    let latestGenerate = 0;
    const cancelled = new Set<number>();

    const handler = createGenerateWorkerMessageHandler({
      enqueue,
      cancel: id => {
        events.push(`cancel:${id}`);
        cancelled.add(id);
        if (latestGenerate === id) latestGenerate = 0;
      },
      markLatestGenerate: id => {
        events.push(`mark:${id}`);
        latestGenerate = id;
      },
      clearSessions: async () => {
        events.push("clear:start");
        events.push("clear:end");
      },
      validatePrompt: async id => {
        events.push(`validate:${id}`);
      },
      generate: async msg => {
        events.push(`gen:${msg.requestId}:start`);
        if (msg.requestId === 1) {
          await firstGate;
        }
        events.push(`gen:${msg.requestId}:end(cancelled=${cancelled.has(msg.requestId) || latestGenerate !== msg.requestId})`);
      }
    });

    handler({
      data: { type: "generate", requestId: 1, prompt: "a", seed: 1, engine: "webgpu", model: "dreamlite2" }
    } as MessageEvent);
    handler({
      data: { type: "clearSessions" }
    } as MessageEvent);
    handler({
      data: { type: "validatePrompt", requestId: 9, prompt: "b" }
    } as MessageEvent);
    handler({
      data: { type: "generate", requestId: 2, prompt: "c", seed: 2, engine: "webgpu", model: "minit2i" }
    } as MessageEvent);
    handler({
      data: { type: "cancel", requestId: 1 }
    } as MessageEvent);

    await Promise.resolve();
    expect(events).toContain("cancel:1");
    expect(events).not.toContain("clear:start");

    releaseFirst();
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(events).toEqual([
      "mark:1",
      "mark:2",
      "cancel:1",
      "gen:1:start",
      "gen:1:end(cancelled=true)",
      "clear:start",
      "clear:end",
      "validate:9",
      "gen:2:start",
      "gen:2:end(cancelled=false)"
    ]);
  });
});

describe("readStreamedResponseBytes", () => {
  it("reads into a single preallocated buffer when Content-Length is known", async () => {
    const c1 = new Uint8Array([1, 2, 3]);
    const c2 = new Uint8Array([4, 5, 6, 7]);
    const res = makeStreamResponse([c1, c2], { "Content-Length": "7" });
    const progress = vi.fn();

    const out = await readStreamedResponseBytes(res, 7, 1024, () => false, progress);
    expect(Array.from(out)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(out.byteLength).toBe(7);
    expect(out.buffer.byteLength).toBe(7);
    expect(progress).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(7, 7);
  });

  it("handles streams that exceed Content-Length cleanly without losing bytes", async () => {
    const c1 = new Uint8Array([10, 20, 30]);
    const c2 = new Uint8Array([40, 50, 60]);
    const res = makeStreamResponse([c1, c2]);

    const out = await readStreamedResponseBytes(res, 4, 1024, () => false);
    expect(Array.from(out)).toEqual([10, 20, 30, 40, 50, 60]);
  });

  it("handles unknown Content-Length (0) and huge bogus Content-Length safely", async () => {
    const c1 = new Uint8Array([7, 8]);
    const c2 = new Uint8Array([9]);
    const res = makeStreamResponse([c1, c2]);

    const out = await readStreamedResponseBytes(res, 999_999_999, 1024, () => false);
    expect(Array.from(out)).toEqual([7, 8, 9]);
  });

  it("cancels reader and throws AbortError when shouldAbort flips true", async () => {
    let reads = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads += 1;
        controller.enqueue(new Uint8Array([reads]));
      }
    });
    const res = new Response(stream);

    await expect(
      readStreamedResponseBytes(res, 0, 1024, () => reads >= 1)
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects and cancels reader when streamed bytes exceed maxBytes", async () => {
    let chunksEmitted = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksEmitted++ >= 10) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(32).fill(0x41));
      },
      cancel() {
        cancelled = true;
      }
    });
    const res = new Response(stream, { headers: { "Content-Length": "32" } });

    await expect(
      readStreamedResponseBytes(res, 32, 64, () => false)
    ).rejects.toThrow(/max|limit|size|exceed|bytes/i);
    expect(cancelled).toBe(true);
    expect(chunksEmitted).toBeLessThanOrEqual(4);
  });

  it("allows streams whose exact byte length matches maxBytes", async () => {
    const c1 = new Uint8Array(32).fill(0x11);
    const c2 = new Uint8Array(32).fill(0x22);
    const res = makeStreamResponse([c1, c2], { "Content-Length": "64" });

    const out = await readStreamedResponseBytes(res, 64, 64, () => false);
    expect(out.byteLength).toBe(64);
    expect(out[0]).toBe(0x11);
    expect(out[63]).toBe(0x22);
  });

  it("enforces maxBytes on the !res.body arrayBuffer fallback path", async () => {
    const oversizedPayload = new Uint8Array(128).fill(0x55).buffer;
    const oversizedRes = {
      body: null,
      arrayBuffer: () => Promise.resolve(oversizedPayload)
    } as unknown as Response;

    await expect(
      readStreamedResponseBytes(oversizedRes, 0, 64, () => false)
    ).rejects.toThrow(/max|limit|size|exceed|bytes/i);

    const exactPayload = new Uint8Array(64).fill(0x77).buffer;
    const exactRes = {
      body: null,
      arrayBuffer: () => Promise.resolve(exactPayload)
    } as unknown as Response;

    const out = await readStreamedResponseBytes(exactRes, 0, 64, () => false);
    expect(out.byteLength).toBe(64);
    expect(out[0]).toBe(0x77);
  });
});

describe("fetchAndCacheAsset", () => {
  const originalFetch = globalThis.fetch;
  const originalSelf = (globalThis as { self?: unknown }).self;
  const originalCaches = (globalThis as { caches?: unknown }).caches;
  let postedMessages: unknown[];

  beforeEach(() => {
    postedMessages = [];
    (globalThis as { self?: unknown }).self = {
      postMessage: (msg: unknown) => {
        postedMessages.push(msg);
      }
    };
    delete (globalThis as { caches?: unknown }).caches;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalSelf === undefined) {
      delete (globalThis as { self?: unknown }).self;
    } else {
      (globalThis as { self?: unknown }).self = originalSelf;
    }
    if (originalCaches === undefined) {
      delete (globalThis as { caches?: unknown }).caches;
    } else {
      (globalThis as { caches?: unknown }).caches = originalCaches;
    }
    vi.restoreAllMocks();
  });

  it("exports a positive default download timeout matching inpaintWorker", () => {
    expect(GENERATE_DOWNLOAD_TIMEOUT_MS).toBe(120_000);
  });

  it("downloads and verifies an asset whose exact size matches asset.maxBytes", async () => {
    const payload = new Uint8Array(64).fill(0x2a);
    const sha256 = await sha256Hex(payload);
    const asset: BinaryAsset = {
      localFile: "exact.bin",
      url: "https://example.test/exact.bin",
      sha256,
      maxBytes: 64,
      label: "Exact Asset"
    };

    globalThis.fetch = vi.fn().mockResolvedValue(
      makeStreamResponse([payload.slice(0, 32), payload.slice(32)], {
        "Content-Length": "64"
      })
    );

    const buf = await fetchAndCacheAsset(asset, 0, { shouldAbort: () => false });
    expect(buf.byteLength).toBe(64);
    expect(new Uint8Array(buf)).toEqual(payload);
  });

  it("rejects immediately when Content-Length exceeds asset.maxBytes without reading body", async () => {
    let capturedSignal: AbortSignal | undefined;
    let pullCalls = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCalls += 1;
        controller.enqueue(new Uint8Array(64));
      },
      cancel() {
        cancelled = true;
      }
    });

    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "Content-Length": "1024" }
        })
      );
    });

    const asset: BinaryAsset = {
      localFile: "oversized.bin",
      url: "https://example.test/oversized.bin",
      sha256: "0".repeat(64),
      maxBytes: 128,
      label: "Oversized Asset"
    };

    await expect(
      fetchAndCacheAsset(asset, 0, { shouldAbort: () => false })
    ).rejects.toThrow(/exceeds maximum allowed size/i);

    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
    expect(pullCalls).toBeLessThanOrEqual(1);
  });

  it("rejects upfront when Content-Encoding is identity and Content-Length exceeds asset.maxBytes", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(32));
      },
      cancel() {
        cancelled = true;
      }
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: {
          "Content-Encoding": "identity",
          "Content-Length": "512"
        }
      })
    );

    const asset: BinaryAsset = {
      localFile: "identity.bin",
      url: "https://example.test/identity.bin",
      sha256: "0".repeat(64),
      maxBytes: 128,
      label: "Identity Asset"
    };

    await expect(
      fetchAndCacheAsset(asset, 0, { shouldAbort: () => false })
    ).rejects.toThrow(/exceeds maximum allowed size/i);
    expect(cancelled).toBe(true);
  });

  it("ignores Content-Length when Content-Encoding is compressed while enforcing maxBytes on streamed chunks", async () => {
    const validPayload = new Uint8Array(48).fill(0x33);
    const validSha = await sha256Hex(validPayload);
    const validAsset: BinaryAsset = {
      localFile: "gzip-ok.bin",
      url: "https://example.test/gzip-ok.bin",
      sha256: validSha,
      maxBytes: 64,
      label: "Compressed OK Asset"
    };

    globalThis.fetch = vi.fn().mockResolvedValue(
      makeStreamResponse([validPayload], {
        "Content-Encoding": "gzip",
        "Content-Length": "9999"
      })
    );

    const okBuf = await fetchAndCacheAsset(validAsset, 0, { shouldAbort: () => false });
    expect(new Uint8Array(okBuf)).toEqual(validPayload);

    let cancelled = false;
    let capturedSignal: AbortSignal | undefined;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(40).fill(0x44));
      },
      cancel() {
        cancelled = true;
      }
    });

    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return Promise.resolve(
        new Response(oversizedStream, {
          status: 200,
          headers: {
            "Content-Encoding": "gzip",
            "Content-Length": "16"
          }
        })
      );
    });

    const oversizedAsset: BinaryAsset = {
      localFile: "gzip-bomb.bin",
      url: "https://example.test/gzip-bomb.bin",
      sha256: "0".repeat(64),
      maxBytes: 64,
      label: "Compressed Oversized Asset"
    };

    await expect(
      fetchAndCacheAsset(oversizedAsset, 0, { shouldAbort: () => false })
    ).rejects.toThrow(/exceeds maximum allowed size/i);
    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("aborts and throws a timeout error when fetch stalls past timeoutMs", async () => {
    let capturedSignal: AbortSignal | undefined;
    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    });

    const asset: BinaryAsset = {
      localFile: "stalled.bin",
      url: "https://example.test/stalled.bin",
      sha256: "0".repeat(64),
      maxBytes: 1024,
      label: "Stalled Asset"
    };

    await expect(
      fetchAndCacheAsset(asset, 0, { timeoutMs: 30, shouldAbort: () => false })
    ).rejects.toThrow(/timed out/i);
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("aborts and cancels reader when chunk reads stall past timeoutMs", async () => {
    let capturedSignal: AbortSignal | undefined;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(16));
      },
      pull() {
        return new Promise<void>(() => {});
      },
      cancel() {
        cancelled = true;
      }
    });

    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" }
        })
      );
    });

    const asset: BinaryAsset = {
      localFile: "stalled-stream.bin",
      url: "https://example.test/stalled-stream.bin",
      sha256: "0".repeat(64),
      maxBytes: 1024,
      label: "Stalled Stream Asset"
    };

    await expect(
      fetchAndCacheAsset(asset, 0, { timeoutMs: 40, shouldAbort: () => false })
    ).rejects.toThrow(/timed out/i);
    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });
});

describe("classifyGenerateWorkerError", () => {
  it("classifies download_timeout, integrity_mismatch, network_error, webgpu_oom, and inference_error", () => {
    expect(
      classifyGenerateWorkerError(new Error("Download timed out for MiniT2I Graph after 120000ms"), "webgpu")
    ).toBe("download_timeout");
    expect(
      classifyGenerateWorkerError(new Error("Integrity check failed for DreamLite2 DiT (SHA-256 mismatch)"), "wasm")
    ).toBe("integrity_mismatch");
    expect(
      classifyGenerateWorkerError(new Error("Failed to download DreamLite2 DiT (HTTP 503)"), "webgpu")
    ).toBe("network_error");
    expect(
      classifyGenerateWorkerError(new Error("TypeError: Failed to fetch"), "wasm")
    ).toBe("network_error");
    expect(
      classifyGenerateWorkerError(new Error("GPUDevice lost: out of memory"), "webgpu")
    ).toBe("webgpu_oom");
    expect(
      classifyGenerateWorkerError(new Error("GPUDevice lost: out of memory"), "wasm")
    ).toBe("inference_error");
    expect(
      classifyGenerateWorkerError(new Error("Unexpected tensor shape"), "webgpu")
    ).toBe("inference_error");
  });
});

describe("fetchAndCacheAsset abort and timeout handling", () => {
  const testAsset: BinaryAsset = {
    localFile: "test.bin",
    url: "https://example.com/test.bin",
    sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    maxBytes: 1024,
    label: "Test Model (~1 KB)"
  };

  afterEach(() => {
    resetGenerateWorkerStateForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("aborts a stalled fetch before response headers arrive when cancelled", async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        });
      })
    );

    markLatestGenerateRequest(101);
    const promise = fetchAndCacheAsset(testAsset, 101, { timeoutMs: 30_000 });
    await Promise.resolve();
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    cancelGenerateRequest(101);
    expect(capturedSignal?.aborted).toBe(true);
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts and classifies a timed-out fetch as download_timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        });
      })
    );

    markLatestGenerateRequest(102);
    const promise = fetchAndCacheAsset(testAsset, 102, { timeoutMs: 500 });
    const caughtPromise = promise.catch(err => err);
    await vi.advanceTimersByTimeAsync(500);

    const err = await caughtPromise;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("Download timed out for Test Model (~1 KB) after 500ms");
    expect(classifyGenerateWorkerError(err, "webgpu")).toBe("download_timeout");
  });
});

describe("generateWorker structured error payloads and WebGPU fallback reset", () => {
  afterEach(() => {
    resetGenerateWorkerStateForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts structured error payload with code, engine, and model and suppresses AbortError on cancel", async () => {
    const posted: unknown[] = [];
    vi.stubGlobal("self", {
      postMessage: (msg: unknown) => {
        posted.push(msg);
      }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Service Unavailable", { status: 503 }))
    );

    const runtime = createDefaultGenerateWorkerRuntime();
    runtime.markLatestGenerate(201);
    await runtime.generate({
      type: "generate",
      requestId: 201,
      prompt: "a pine forest",
      seed: 42,
      engine: "webgpu",
      model: "minit2i"
    });

    const errMsg = posted.find(
      (m): m is Record<string, unknown> =>
        typeof m === "object" && m !== null && (m as Record<string, unknown>).type === "error"
    );
    expect(errMsg).toMatchObject({
      type: "error",
      requestId: 201,
      code: "network_error",
      engine: "webgpu",
      model: "minit2i"
    });

    // Now verify intentional cancel suppresses error posting
    posted.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      })
    );

    runtime.markLatestGenerate(202);
    const genPromise = runtime.generate({
      type: "generate",
      requestId: 202,
      prompt: "a lighthouse",
      seed: 7,
      engine: "webgpu",
      model: "minit2i"
    });
    await Promise.resolve();
    runtime.cancel(202);
    await genPromise;

    expect(
      posted.some(
        m => typeof m === "object" && m !== null && (m as Record<string, unknown>).type === "error"
      )
    ).toBe(false);
  });

  it("posts a fallback notice when WebGPU fails and retries WebGPU on later runs or after clearSessions", async () => {
    const posted: Array<Record<string, unknown>> = [];
    vi.stubGlobal("self", {
      postMessage: (msg: Record<string, unknown>) => {
        posted.push(msg);
      }
    });

    const vocabBytes = new TextEncoder().encode(JSON.stringify([["<pad>", 0], ["</s>", 0], ["<unk>", 0]]));
    const dummyBytes = new Uint8Array([1, 2, 3, 4]);
    const cacheMap = new Map<string, ArrayBuffer>([
      [MINIT2I_ASSETS.vocab.url, vocabBytes.buffer],
      [MINIT2I_ASSETS.graph.url, dummyBytes.buffer],
      [MINIT2I_ASSETS.weights.url, dummyBytes.buffer]
    ]);

    vi.stubGlobal("caches", {
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => {
          const buf = cacheMap.get(url);
          return buf ? { arrayBuffer: async () => buf.slice(0) } : undefined;
        }),
        delete: vi.fn(async () => true),
        put: vi.fn(async () => undefined)
      }))
    });
    vi.spyOn(sha256Module, "verifyIntegrity").mockResolvedValue(true);

    let webGpuCalls = 0;
    const createSpy = vi.spyOn(ort.InferenceSession, "create").mockImplementation(async (_buf, opts) => {
      const ep = opts?.executionProviders?.[0];
      if (ep === "webgpu") {
        webGpuCalls += 1;
        if (webGpuCalls === 1) {
          throw new Error("GPUDevice lost: out of memory");
        }
      }
      return {
        inputNames: [],
        outputNames: ["image"],
        run: vi.fn(),
        release: vi.fn(async () => undefined)
      } as unknown as ort.InferenceSession;
    });

    markLatestGenerateRequest(301);
    const engine1 = await ensureMiniT2iSession(301, "webgpu");
    expect(engine1).toBe("wasm");
    expect(getWebGpuFallbackFlags().minit2i).toBe(true);
    expect(posted.some(m => m.type === "fallback" && m.fromEngine === "webgpu" && m.toEngine === "wasm")).toBe(
      true
    );

    // Choosing WebGPU again on a later run must retry WebGPU instead of staying permanently latched to WASM.
    markLatestGenerateRequest(302);
    const engine2 = await ensureMiniT2iSession(302, "webgpu");
    expect(engine2).toBe("webgpu");
    expect(webGpuCalls).toBe(2);
    expect(getWebGpuFallbackFlags().minit2i).toBe(false);

    // clearSessions also resets fallback flags cleanly.
    const runtime = createDefaultGenerateWorkerRuntime();
    await runtime.clearSessions();
    expect(getWebGpuFallbackFlags()).toEqual({
      minit2i: false,
      dl2Te: false,
      dl2Dit: false,
      dl2Vae: false
    });
    expect(createSpy).toHaveBeenCalled();
  });
});

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createInMemoryCacheStorage() {
  const store = new Map<string, Uint8Array>();
  const cacheObj = {
    match: vi.fn(async (url: string) => {
      const data = store.get(url);
      if (!data) return undefined;
      return new Response(data.slice());
    }),
    put: vi.fn(async (url: string, res: Response) => {
      const buf = new Uint8Array(await res.arrayBuffer());
      store.set(url, buf);
    }),
    delete: vi.fn(async (url: string) => store.delete(url))
  };
  const cacheStorage = {
    open: vi.fn(async () => cacheObj)
  };
  return { store, cacheObj, cacheStorage };
}

const MINIMAL_QWEN_TOKENIZER_JSON = JSON.stringify({
  model: {
    vocab: { a: 0 },
    merges: []
  }
});

describe("createDownloadProgressTracker", () => {
  it("caps progress emissions to at most 101 monotonic steps across a multi-MB 16 KB chunk stream", () => {
    const events: Array<{ message: string; pct: number | null }> = [];
    const tracker = createDownloadProgressTracker({
      emit: (message, pct) => events.push({ message, pct })
    });

    const chunkSize = 16 * 1024;
    const totalChunks = 256; // 4 MB
    const totalBytes = chunkSize * totalChunks;

    tracker.registerAsset("https://example.test/vae.onnx", "TAEF2 Decoder", totalBytes);
    for (let i = 1; i <= totalChunks; i++) {
      tracker.updateAssetLoaded("https://example.test/vae.onnx", i * chunkSize);
    }
    tracker.completeAsset("https://example.test/vae.onnx", totalBytes);

    expect(events.length).toBeLessThanOrEqual(101);
    expect(events[0].pct).toBe(0);
    expect(events[events.length - 1].pct).toBe(100);
    for (let i = 1; i < events.length; i++) {
      expect(events[i].pct!).toBeGreaterThan(events[i - 1].pct!);
    }
  });

  it("aggregates loaded and expected bytes monotonically across concurrent downloads", () => {
    const events: Array<{ message: string; pct: number | null }> = [];
    const tracker = createDownloadProgressTracker({
      emit: (message, pct) => events.push({ message, pct })
    });

    tracker.registerAsset("a", "Asset A", 1000);
    tracker.registerAsset("b", "Asset B", 3000);

    tracker.updateAssetLoaded("a", 500);
    tracker.updateAssetLoaded("b", 500);
    tracker.completeAsset("a", 1000);
    tracker.updateAssetLoaded("b", 2000);
    tracker.completeAsset("b", 3000);

    expect(events.length).toBeLessThanOrEqual(101);
    expect(events[0].pct).toBe(0);
    expect(events[events.length - 1].pct).toBe(100);
    for (let i = 1; i < events.length; i++) {
      expect(events[i].pct!).toBeGreaterThan(events[i - 1].pct!);
    }
  });

  it("throttles progress updates to 100 ms intervals when total byte length is unknown", () => {
    let nowMs = 1000;
    const events: Array<{ message: string; pct: number | null }> = [];
    const tracker = createDownloadProgressTracker({
      emit: (message, pct) => events.push({ message, pct }),
      now: () => nowMs
    });

    tracker.registerAsset("u", "Unknown Size", 0);
    expect(events).toHaveLength(1);
    expect(events[0].pct).toBeNull();

    // Rapid updates within 100 ms should be suppressed
    for (let t = 10; t < 100; t += 10) {
      nowMs = 1000 + t;
      tracker.updateAssetLoaded("u", t * 1024);
    }
    expect(events).toHaveLength(1);

    // At 100 ms elapsed, next update emits
    nowMs = 1100;
    tracker.updateAssetLoaded("u", 200 * 1024);
    expect(events).toHaveLength(2);
    expect(events[1].pct).toBeNull();
  });
});

describe("fetchAndCacheAsset session hash reuse and throttling", () => {
  afterEach(async () => {
    await resetWorkerStateForTesting(1);
    clearVerifiedSessionCacheForTesting();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("verifies SHA-256 once per session and skips re-hashing on subsequent cache hits only when sha256 and byteLength match", async () => {
    await resetWorkerStateForTesting(1);
    const payload = new Uint8Array(64 * 1024);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
    const digest = await sha256Module.sha256Hex(payload);

    const asset: BinaryAsset = {
      localFile: "test.bin",
      url: "https://example.test/model.bin",
      sha256: digest,
      maxBytes: payload.byteLength,
      label: "Test Model"
    };

    const { store, cacheStorage } = createInMemoryCacheStorage();
    vi.stubGlobal("caches", cacheStorage);
    const postMessageMock = vi.fn();
    vi.stubGlobal("self", { postMessage: postMessageMock });
    const fetchMock = vi.fn(async () => {
      const chunks: Uint8Array[] = [];
      for (let off = 0; off < payload.byteLength; off += 16 * 1024) {
        chunks.push(payload.subarray(off, off + 16 * 1024));
      }
      return makeStreamResponse(chunks, { "Content-Length": String(payload.byteLength) });
    });
    vi.stubGlobal("fetch", fetchMock);

    const verifySpy = vi.spyOn(sha256Module, "verifyIntegrity");

    // 1. First load: network download -> verifyIntegrity called once
    const first = await fetchAndCacheAsset(asset, 1, { allowSessionVerifiedSkip: true });
    expect(first.byteLength).toBe(payload.byteLength);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getVerifiedSessionEntryForTesting(asset.url)).toEqual({
      sha256: digest,
      byteLength: payload.byteLength
    });

    // 2. Subsequent cache hit with matching sha256 + byteLength -> skips verifyIntegrity
    const second = await fetchAndCacheAsset(asset, 1, { allowSessionVerifiedSkip: true });
    expect(second.byteLength).toBe(payload.byteLength);
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 3. Mismatched byteLength in CacheStorage -> must NOT skip verifyIntegrity, evicts & re-fetches
    store.set(asset.url, new Uint8Array([1, 2, 3]));
    const third = await fetchAndCacheAsset(asset, 1, { allowSessionVerifiedSkip: true });
    expect(third.byteLength).toBe(payload.byteLength);
    // Called once for corrupted cache entry (throws) + once for re-downloaded payload
    expect(verifySpy).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 4. Mismatched expected sha256 on asset metadata -> must NOT skip verifyIntegrity
    const wrongShaAsset: BinaryAsset = { ...asset, sha256: "0".repeat(64) };
    await expect(
      fetchAndCacheAsset(wrongShaAsset, 1, { allowSessionVerifiedSkip: true })
    ).rejects.toThrow("Integrity check failed");
    expect(getVerifiedSessionEntryForTesting(asset.url)).toBeUndefined();

    // 5. Cache miss clears any previously recorded session entry
    await fetchAndCacheAsset(asset, 1, { allowSessionVerifiedSkip: true });
    expect(getVerifiedSessionEntryForTesting(asset.url)).toBeDefined();
    store.delete(asset.url);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await expect(
      fetchAndCacheAsset(asset, 1, { allowSessionVerifiedSkip: true })
    ).rejects.toThrow("offline");
    expect(getVerifiedSessionEntryForTesting(asset.url)).toBeUndefined();
  });

  it("emits at most 101 progress messages across a multi-megabyte stream with 16 KB chunks", async () => {
    await resetWorkerStateForTesting(1);
    const chunkSize = 16 * 1024;
    const numChunks = 256; // 4 MB
    const payload = new Uint8Array(chunkSize * numChunks);
    const digest = await sha256Module.sha256Hex(payload);

    const asset: BinaryAsset = {
      localFile: "large.onnx",
      url: "https://example.test/large.onnx",
      sha256: digest,
      maxBytes: payload.byteLength,
      label: "Large Model"
    };

    const { cacheStorage } = createInMemoryCacheStorage();
    vi.stubGlobal("caches", cacheStorage);
    const posted: Array<{ type: string; pct: number | null }> = [];
    vi.stubGlobal("self", {
      postMessage: vi.fn((msg: { type: string; pct: number | null }) => {
        posted.push(msg);
      })
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const chunks: Uint8Array[] = [];
        for (let i = 0; i < numChunks; i++) {
          chunks.push(payload.subarray(i * chunkSize, (i + 1) * chunkSize));
        }
        return makeStreamResponse(chunks, { "Content-Length": String(payload.byteLength) });
      })
    );

    await fetchAndCacheAsset(asset, 1, { allowSessionVerifiedSkip: true });

    const progressMsgs = posted.filter((m) => m.type === "progress");
    expect(progressMsgs.length).toBeLessThanOrEqual(101);
    expect(progressMsgs[0].pct).toBe(0);
    expect(progressMsgs[progressMsgs.length - 1].pct).toBe(100);
  });
});

describe("runConcurrentBatch and concurrent asset cancellation", () => {
  it("overlaps concurrent tasks in time", async () => {
    const events: string[] = [];
    const gateA = createDeferred<void>();
    const gateB = createDeferred<void>();

    const batchPromise = runConcurrentBatch(null, () => [
      (async () => {
        events.push("start-A");
        await gateA.promise;
        events.push("end-A");
        gateB.resolve();
        return "A";
      })(),
      (async () => {
        events.push("start-B");
        gateA.resolve();
        await gateB.promise;
        events.push("end-B");
        return "B";
      })()
    ]);

    const [resA, resB] = await batchPromise;
    expect(resA).toBe("A");
    expect(resB).toBe("B");
    expect(events).toEqual(["start-A", "start-B", "end-A", "end-B"]);
  });

  it("cancels sibling stream readers cleanly when shouldAbort flips true", async () => {
    let siblingCancelled = false;
    let shouldAbortFlag = false;
    let siblingReads = 0;

    const siblingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        siblingReads += 1;
        if (siblingReads === 1) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
        }
        // Leave subsequent pull pending until cancelled
      },
      cancel() {
        siblingCancelled = true;
      }
    });

    const failingStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        shouldAbortFlag = true;
        controller.enqueue(new Uint8Array([9]));
      }
    });

    const progressCalls: number[] = [];

    await expect(
      runConcurrentBatch(null, (signal) => [
        readStreamedResponseBytes(
          new Response(failingStream),
          100,
          1024,
          () => shouldAbortFlag,
          (loaded) => progressCalls.push(loaded),
          signal
        ),
        readStreamedResponseBytes(
          new Response(siblingStream),
          100,
          1024,
          () => false,
          (loaded) => progressCalls.push(loaded),
          signal
        )
      ])
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(siblingCancelled).toBe(true);
  });
});

describe("parallel MiniT2I and pipelined DreamLite2 asset loading", () => {
  afterEach(async () => {
    await resetWorkerStateForTesting(1);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("overlaps MiniT2I vocab, graph, and weights loads concurrently in ensureMiniT2iSession", async () => {
    await resetWorkerStateForTesting(1);
    const { cacheStorage } = createInMemoryCacheStorage();
    vi.stubGlobal("caches", cacheStorage);
    vi.stubGlobal("self", { postMessage: vi.fn() });

    const startedUrls: string[] = [];
    const gates = new Map<string, ReturnType<typeof createDeferred<void>>>([
      [MINIT2I_ASSETS.vocab.url, createDeferred<void>()],
      [MINIT2I_ASSETS.graph.url, createDeferred<void>()],
      [MINIT2I_ASSETS.weights.url, createDeferred<void>()]
    ]);

    const payloads = new Map<string, Uint8Array>([
      [MINIT2I_ASSETS.vocab.url, new TextEncoder().encode(JSON.stringify([["▁hello", -1]]))],
      [MINIT2I_ASSETS.graph.url, new Uint8Array([1, 2, 3, 4])],
      [MINIT2I_ASSETS.weights.url, new Uint8Array([5, 6, 7, 8])]
    ]);

    vi.spyOn(sha256Module, "verifyIntegrity").mockResolvedValue(true);
    const fakeSession = {
      release: vi.fn(async () => undefined),
      outputNames: ["image"],
      run: vi.fn()
    } as unknown as ort.InferenceSession;
    vi.spyOn(ort.InferenceSession, "create").mockResolvedValue(fakeSession);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        startedUrls.push(url);
        const gate = gates.get(url);
        if (gate) await gate.promise;
        const body = payloads.get(url) ?? new Uint8Array([0]);
        return makeStreamResponse([body], { "Content-Length": String(body.byteLength) });
      })
    );

    const sessionPromise = ensureMiniT2iSession(1, "wasm");

    // Wait for all 3 fetches to be initiated before any of them completes
    await vi.waitFor(() => {
      expect(startedUrls).toHaveLength(3);
    });
    expect(new Set(startedUrls)).toEqual(
      new Set([MINIT2I_ASSETS.vocab.url, MINIT2I_ASSETS.graph.url, MINIT2I_ASSETS.weights.url])
    );

    for (const gate of gates.values()) gate.resolve();
    const engine = await sessionPromise;
    expect(engine).toBe("wasm");
  });

  it("overlaps DreamLite2 TE assets, DiT assets, and pipelines VAE fetch with DiT compilation in ensureDl2Sessions", async () => {
    await resetWorkerStateForTesting(1);
    const { cacheStorage } = createInMemoryCacheStorage();
    vi.stubGlobal("caches", cacheStorage);
    vi.stubGlobal("self", { postMessage: vi.fn() });

    const teStarted: string[] = [];
    const teGates = new Map<string, ReturnType<typeof createDeferred<void>>>([
      [DL2_ASSETS.tokenizer.url, createDeferred<void>()],
      [DL2_ASSETS.textEncoderGraph.url, createDeferred<void>()],
      [DL2_ASSETS.textEncoderWeights.url, createDeferred<void>()]
    ]);

    const ditStarted: string[] = [];
    const ditGates = new Map<string, ReturnType<typeof createDeferred<void>>>([
      [DL2_ASSETS.transformerGraph.url, createDeferred<void>()],
      [DL2_ASSETS.transformerWeights.url, createDeferred<void>()]
    ]);

    const payloads = new Map<string, Uint8Array>([
      [DL2_ASSETS.tokenizer.url, new TextEncoder().encode(MINIMAL_QWEN_TOKENIZER_JSON)],
      [DL2_ASSETS.textEncoderGraph.url, new Uint8Array([1, 2, 3])],
      [DL2_ASSETS.textEncoderWeights.url, new Uint8Array([4, 5, 6])],
      [DL2_ASSETS.transformerGraph.url, new Uint8Array([10, 20, 30])],
      [DL2_ASSETS.transformerWeights.url, new Uint8Array([31, 32, 33])],
      [DL2_ASSETS.vaeDecoder.url, new Uint8Array([40, 50, 60])]
    ]);

    vi.spyOn(sha256Module, "verifyIntegrity").mockResolvedValue(true);

    const events: string[] = [];
    const ditCompileGate = createDeferred<void>();
    const vaeFetchGate = createDeferred<void>();

    const fakeSession = {
      release: vi.fn(async () => undefined),
      outputNames: ["out"],
      run: vi.fn()
    } as unknown as ort.InferenceSession;

    let ortCreateCount = 0;
    vi.spyOn(ort.InferenceSession, "create").mockImplementation(async () => {
      ortCreateCount += 1;
      if (ortCreateCount === 1) {
        events.push("te-compile");
      } else if (ortCreateCount === 2) {
        events.push("dit-compile-start");
        await ditCompileGate.promise;
        events.push("dit-compile-end");
      } else {
        events.push("vae-compile");
      }
      return fakeSession;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (teGates.has(url)) {
          teStarted.push(url);
          await teGates.get(url)!.promise;
        } else if (ditGates.has(url)) {
          ditStarted.push(url);
          await ditGates.get(url)!.promise;
        } else if (url === DL2_ASSETS.vaeDecoder.url) {
          events.push("vae-fetch-start");
          await vaeFetchGate.promise;
          events.push("vae-fetch-end");
        }
        const body = payloads.get(url) ?? new Uint8Array([0]);
        return makeStreamResponse([body], { "Content-Length": String(body.byteLength) });
      })
    );

    const sessionsPromise = ensureDl2Sessions(1, "wasm");

    // 1. All 3 Text Encoder + Tokenizer assets start concurrently before any resolves
    await vi.waitFor(() => {
      expect(teStarted).toHaveLength(3);
    });
    expect(new Set(teStarted)).toEqual(
      new Set([
        DL2_ASSETS.tokenizer.url,
        DL2_ASSETS.textEncoderGraph.url,
        DL2_ASSETS.textEncoderWeights.url
      ])
    );
    // DiT weights have NOT started yet (bounded peak memory)
    expect(ditStarted).toHaveLength(0);
    for (const gate of teGates.values()) gate.resolve();

    // 2. After TE compiles, both DiT assets start concurrently
    await vi.waitFor(() => {
      expect(ditStarted).toHaveLength(2);
    });
    expect(new Set(ditStarted)).toEqual(
      new Set([DL2_ASSETS.transformerGraph.url, DL2_ASSETS.transformerWeights.url])
    );
    for (const gate of ditGates.values()) gate.resolve();

    // 3. VAE fetch starts AFTER DiT compilation begins and overlaps with it
    await vi.waitFor(() => {
      expect(events).toContain("dit-compile-start");
      expect(events).toContain("vae-fetch-start");
    });

    expect(events.indexOf("te-compile")).toBeLessThan(events.indexOf("dit-compile-start"));
    expect(events.indexOf("dit-compile-start")).toBeLessThan(events.indexOf("vae-fetch-start"));
    expect(events).not.toContain("dit-compile-end");
    expect(events).not.toContain("vae-fetch-end");

    ditCompileGate.resolve();
    vaeFetchGate.resolve();
    const engine = await sessionsPromise;
    expect(engine).toBe("wasm");
    expect(events).toContain("vae-compile");
  });

  it("skips redundant SHA-256 verification when switching between MiniT2I and DreamLite2 in the same session", async () => {
    await resetWorkerStateForTesting(1);
    const { store, cacheStorage } = createInMemoryCacheStorage();
    vi.stubGlobal("caches", cacheStorage);
    vi.stubGlobal("self", { postMessage: vi.fn() });

    // Pre-populate CacheStorage with all MiniT2I and DreamLite2 assets
    store.set(MINIT2I_ASSETS.vocab.url, new TextEncoder().encode(JSON.stringify([["▁hello", -1]])));
    store.set(MINIT2I_ASSETS.graph.url, new Uint8Array([1, 2, 3, 4]));
    store.set(MINIT2I_ASSETS.weights.url, new Uint8Array([5, 6, 7, 8, 9]));

    store.set(DL2_ASSETS.tokenizer.url, new TextEncoder().encode(MINIMAL_QWEN_TOKENIZER_JSON));
    store.set(DL2_ASSETS.textEncoderGraph.url, new Uint8Array([10, 11, 12]));
    store.set(DL2_ASSETS.textEncoderWeights.url, new Uint8Array([13, 14, 15, 16]));
    store.set(DL2_ASSETS.transformerGraph.url, new Uint8Array([17, 18, 19]));
    store.set(DL2_ASSETS.transformerWeights.url, new Uint8Array([20, 21, 22, 23, 24]));
    store.set(DL2_ASSETS.vaeDecoder.url, new Uint8Array([25, 26, 27, 28, 29, 30]));

    const verifySpy = vi.spyOn(sha256Module, "verifyIntegrity").mockResolvedValue(true);
    const fakeSession = {
      release: vi.fn(async () => undefined),
      outputNames: ["out"],
      run: vi.fn()
    } as unknown as ort.InferenceSession;
    vi.spyOn(ort.InferenceSession, "create").mockResolvedValue(fakeSession);

    // 1. First load of MiniT2I: verifies vocab, graph, weights once each (3 calls)
    await ensureMiniT2iSession(1, "wasm");
    expect(verifySpy).toHaveBeenCalledTimes(3);

    // 2. First load of DreamLite2 (releases MiniT2I): verifies 6 DL2 assets once each (total 9 calls)
    await ensureDl2Sessions(1, "wasm");
    expect(verifySpy).toHaveBeenCalledTimes(9);

    // 3. Switch back to MiniT2I (releases DreamLite2, re-reads graph & weights from CacheStorage): 0 new hashes!
    await ensureMiniT2iSession(1, "wasm");
    expect(verifySpy).toHaveBeenCalledTimes(9);

    // 4. Switch back to DreamLite2 (releases MiniT2I, re-reads TE/DiT/VAE from CacheStorage): 0 new hashes!
    await ensureDl2Sessions(1, "wasm");
    expect(verifySpy).toHaveBeenCalledTimes(9);
  });
});

describe("runWithWebGpuFallback", () => {
  it("returns primary WebGPU result without invoking fallback on success", async () => {
    const onFallback = vi.fn(async () => undefined);
    const runWasmRetry = vi.fn(async () => "wasm-val");

    const out = await runWithWebGpuFallback({
      activeEngine: "webgpu",
      shouldAbort: () => false,
      runPrimary: async () => "gpu-val",
      onFallback,
      runWasmRetry
    });

    expect(out).toEqual({ result: "gpu-val", engineUsed: "webgpu" });
    expect(onFallback).not.toHaveBeenCalled();
    expect(runWasmRetry).not.toHaveBeenCalled();
  });

  it("rebuilds and retries once on WASM when WebGPU fails at runtime", async () => {
    const order: string[] = [];
    const out = await runWithWebGpuFallback({
      activeEngine: "webgpu",
      shouldAbort: () => false,
      runPrimary: async () => {
        order.push("primary");
        throw new Error('[WebGPU] Kernel "[MatMulNBits]" failed. Error: cannot convert shape');
      },
      onFallback: async () => {
        order.push("fallback");
      },
      runWasmRetry: async () => {
        order.push("retry");
        return 42;
      }
    });

    expect(out).toEqual({ result: 42, engineUsed: "wasm" });
    expect(order).toEqual(["primary", "fallback", "retry"]);
  });

  it("does not retry when already running on WASM", async () => {
    const onFallback = vi.fn(async () => undefined);
    const runWasmRetry = vi.fn(async () => "never");

    await expect(
      runWithWebGpuFallback({
        activeEngine: "wasm",
        shouldAbort: () => false,
        runPrimary: async () => {
          throw new Error("wasm boom");
        },
        onFallback,
        runWasmRetry
      })
    ).rejects.toThrow("wasm boom");
    expect(onFallback).not.toHaveBeenCalled();
    expect(runWasmRetry).not.toHaveBeenCalled();
  });

  it("rethrows primary error without retrying when cancelled", async () => {
    const onFallback = vi.fn(async () => undefined);
    await expect(
      runWithWebGpuFallback({
        activeEngine: "webgpu",
        shouldAbort: () => true,
        runPrimary: async () => {
          throw new Error("cancelled gpu");
        },
        onFallback,
        runWasmRetry: async () => "never"
      })
    ).rejects.toThrow("cancelled gpu");
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("propagates error when the WASM retry also fails", async () => {
    await expect(
      runWithWebGpuFallback({
        activeEngine: "webgpu",
        shouldAbort: () => false,
        runPrimary: async () => {
          throw new Error("gpu fail");
        },
        onFallback: async () => undefined,
        runWasmRetry: async () => {
          throw new Error("wasm fail");
        }
      })
    ).rejects.toThrow("wasm fail");
  });
});

describe("checkTensorHealth and isDegenerateImage", () => {
  it("flags empty, all-zero, constant, and non-finite tensors", () => {
    expect(checkTensorHealth(new Float32Array(0), 1e-3)).toBe("flat");
    expect(checkTensorHealth(new Float32Array(128), 1e-3)).toBe("flat");
    expect(checkTensorHealth(new Float32Array(128).fill(0.5), 1e-3)).toBe("flat");
    const withNan = new Float32Array([0.1, -0.2, Number.NaN, 0.4]);
    expect(checkTensorHealth(withNan, 1e-3)).toBe("non_finite");
    const healthy = new Float32Array([-1.2, 0.8, -0.3, 1.5]);
    expect(checkTensorHealth(healthy, 1e-3)).toBe("ok");
  });

  it("catches flat interiors even with high-contrast zero-pad border rings", () => {
    const w = 64;
    const h = 64;
    const img = new Float32Array(3 * w * h);
    // Simulate TAEF2 zero-latent decode: flat olive-grey center with strong outer ring
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const isBorder = x < 4 || x >= w - 4 || y < 4 || y >= h - 4;
        const val = isBorder ? -0.35 : -0.02 + ((x + y) % 3) * 0.004;
        img[y * w + x] = val;
        img[w * h + y * w + x] = val;
        img[2 * w * h + y * w + x] = val;
      }
    }
    expect(isDegenerateImage(img, w, h)).toBe(true);
  });

  it("passes normal varied images and catches localized NaNs outside sampled stride", () => {
    const w = 64;
    const h = 64;
    const img = new Float32Array(3 * w * h);
    for (let i = 0; i < img.length; i++) {
      img[i] = Math.sin(i * 0.13) * 0.6;
    }
    expect(isDegenerateImage(img, w, h)).toBe(false);

    img[12_200] = Number.POSITIVE_INFINITY;
    expect(isDegenerateImage(img, w, h)).toBe(true);
  });
});
