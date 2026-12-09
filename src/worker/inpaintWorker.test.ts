import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SESSION_CACHE_CAPACITY, LruSessionCache, sha256Hex, type ReleasableSession } from "./sessionCache";

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function makeMockSession(id: string) {
  const release = vi.fn(async () => {});
  const run = vi.fn(async (feeds: Record<string, { dims: number[]; type: string }>) => {
    if ("image" in feeds && "mask" in feeds) {
      const [, , h, w] = feeds.image.dims;
      return {
        result: {
          type: "uint8",
          dims: [1, 3, h, w],
          data: new Uint8Array(3 * h * w).fill(128),
          dispose: vi.fn()
        }
      };
    }
    const input = Object.values(feeds)[0];
    const [, , h, w] = input.dims;
    const scale = id.includes("span4x") ? 4 : 2;
    const outH = h * scale;
    const outW = w * scale;
    return {
      output: {
        type: "float32",
        dims: [1, 3, outH, outW],
        data: new Float32Array(3 * outH * outW).fill(0.5),
        dispose: vi.fn()
      }
    };
  });

  return {
    id,
    inputNames: id.includes("migan") ? ["image", "mask"] : ["input"],
    outputNames: id.includes("migan") ? ["result"] : ["output"],
    run,
    release
  };
}

describe("LruSessionCache", () => {
  function createSession(name: string): ReleasableSession & { name: string; release: ReturnType<typeof vi.fn<() => Promise<void>>> } {
    return { name, release: vi.fn<() => Promise<void>>(async () => {}) };
  }

  it("defaults to capacity >= 2 and evicts the least recently used session on overflow", async () => {
    expect(DEFAULT_SESSION_CACHE_CAPACITY).toBeGreaterThanOrEqual(2);
    const cache = new LruSessionCache<ReturnType<typeof createSession>>(2);
    const migan = createSession("migan");
    const span2x = createSession("span2x");
    const span4x = createSession("span4x");

    await cache.set("webgpu:migan", migan);
    await cache.set("webgpu:span2x", span2x);
    expect(cache.size).toBe(2);

    // Touch migan so span2x becomes the least recently used entry.
    expect(cache.get("webgpu:migan")).toBe(migan);
    expect(cache.keys()).toEqual(["webgpu:span2x", "webgpu:migan"]);

    // Inserting span4x should evict only span2x and call release() on it.
    await cache.set("webgpu:span4x", span4x);
    expect(cache.size).toBe(2);
    expect(span2x.release).toHaveBeenCalledTimes(1);
    expect(migan.release).not.toHaveBeenCalled();
    expect(span4x.release).not.toHaveBeenCalled();
    expect(cache.has("webgpu:span2x")).toBe(false);
    expect(cache.get("webgpu:migan")).toBe(migan);
    expect(cache.get("webgpu:span4x")).toBe(span4x);
  });

  it("evicts only sessions from other execution providers", async () => {
    const cache = new LruSessionCache<ReturnType<typeof createSession>>(2);
    const gpuMigan = createSession("gpu-migan");
    const gpuSpan = createSession("gpu-span");

    await cache.set("webgpu:migan", gpuMigan);
    await cache.set("webgpu:span2x", gpuSpan);

    await cache.evictOtherEngines("webgpu");
    expect(cache.size).toBe(2);
    expect(gpuMigan.release).not.toHaveBeenCalled();

    await cache.evictOtherEngines("wasm");
    expect(cache.size).toBe(0);
    expect(gpuMigan.release).toHaveBeenCalledTimes(1);
    expect(gpuSpan.release).toHaveBeenCalledTimes(1);
  });

  it("releases all cached sessions on clear", async () => {
    const cache = new LruSessionCache<ReturnType<typeof createSession>>(2);
    const a = createSession("a");
    const b = createSession("b");

    await cache.set("wasm:a", a);
    await cache.set("wasm:b", b);
    await cache.clear();

    expect(cache.size).toBe(0);
    expect(a.release).toHaveBeenCalledTimes(1);
    expect(b.release).toHaveBeenCalledTimes(1);
  });
});

describe("sha256Hex", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes the underlying ArrayBuffer directly without copying when the view spans the full buffer", async () => {
    const bytes = new TextEncoder().encode("migan-zero-copy-check");
    const digestSpy = vi.spyOn(crypto.subtle, "digest");

    const hex = await sha256Hex(bytes);

    expect(digestSpy).toHaveBeenCalledTimes(1);
    expect(digestSpy.mock.calls[0][0]).toBe("SHA-256");
    expect(digestSpy.mock.calls[0][1]).toBe(bytes.buffer);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
  });

  it("hashes only the requested slice when given a subarray view", async () => {
    const full = new TextEncoder().encode("prefix-hello-world-suffix");
    const slice = full.subarray(7, 18); // "hello-world"
    const standalone = new TextEncoder().encode("hello-world");

    const [sliceHex, standaloneHex] = await Promise.all([sha256Hex(slice), sha256Hex(standalone)]);
    expect(sliceHex).toBe(standaloneHex);
  });
});

describe("inpaintWorker LRU session cache integration", () => {
  const MIGAN_URL =
    "https://huggingface.co/edgetools/migan/resolve/9d6739f43236827151267aa44b71b930de5edf19/migan_pipeline_v2.onnx";
  const SPAN2X_URL =
    "https://huggingface.co/huggingworld/onnx-image-models/resolve/fd3643143948de5f606ff87d5f97372e238ba277/2x-spanx2-ch48.onnx";
  const SPAN4X_URL =
    "https://huggingface.co/huggingworld/onnx-image-models/resolve/fd3643143948de5f606ff87d5f97372e238ba277/4x-ClearRealityV1-fp32-opset17.onnx";

  const EXPECTED_HASHES: Record<number, string> = {
    1: "6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b",
    2: "7856a5386629b8e46cbf8a75b3446ed1ba20338c91d92d2ec961b0414b8d2d3a",
    3: "bbce9d5a653281cfae07788d620bd4ec45712709bdf6349a06a893159efd97ce"
  };

  const MODEL_BYTES: Record<string, Uint8Array> = {
    [MIGAN_URL]: new Uint8Array([1, 0, 1, 2]),
    [SPAN2X_URL]: new Uint8Array([2, 0, 1, 2]),
    [SPAN4X_URL]: new Uint8Array([3, 0, 1, 2])
  };

  type CreateSessionFn = (
    bytes: Uint8Array,
    sessionOpts?: { executionProviders?: string[] }
  ) => Promise<ReturnType<typeof makeMockSession>>;

  let createdSessions: ReturnType<typeof makeMockSession>[];
  let createMock: ReturnType<typeof vi.fn<CreateSessionFn>>;
  let cacheMatchMock: ReturnType<typeof vi.fn>;
  let digestSpy: ReturnType<typeof vi.spyOn>;
  let postedMessages: Array<Record<string, unknown>>;
  let workerSelf: {
    crossOriginIsolated: boolean;
    postMessage: ReturnType<typeof vi.fn>;
    onmessage: ((event: MessageEvent) => Promise<void>) | null;
  };

  async function loadWorker(options?: { webgpuAvailable?: boolean }) {
    vi.resetModules();
    createdSessions = [];
    postedMessages = [];

    createMock = vi.fn(async (bytes: Uint8Array, sessionOpts?: { executionProviders?: string[] }) => {
      const tag = bytes[0];
      const modelName = tag === 1 ? "migan" : tag === 2 ? "span2x" : "span4x";
      const provider = sessionOpts?.executionProviders?.[0] ?? "wasm";
      const session = makeMockSession(`${provider}:${modelName}#${createdSessions.length + 1}`);
      createdSessions.push(session);
      return session;
    });

    vi.doMock("onnxruntime-web", () => ({
      env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
      InferenceSession: { create: createMock },
      Tensor: class MockTensor {
        type: string;
        data: ArrayBufferView;
        dims: number[];
        dispose = vi.fn();
        constructor(type: string, data: ArrayBufferView, dims: number[]) {
          this.type = type;
          this.data = data;
          this.dims = dims;
        }
      }
    }));

    cacheMatchMock = vi.fn(async (url: string) => {
      const bytes = MODEL_BYTES[url];
      if (!bytes) return undefined;
      return {
        arrayBuffer: async () => bytes.slice().buffer
      };
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => ["migan-model-v2"]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: cacheMatchMock,
        put: vi.fn(async () => {}),
        delete: vi.fn(async () => true)
      }))
    });

    const webgpuAvailable = options?.webgpuAvailable ?? true;
    vi.stubGlobal("navigator", {
      hardwareConcurrency: 4,
      gpu: webgpuAvailable
        ? { requestAdapter: vi.fn(async () => ({ info: { description: "Mock GPU" } })) }
        : undefined
    });

    workerSelf = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>) => {
        postedMessages.push(msg);
      }),
      onmessage: null
    };
    vi.stubGlobal("self", workerSelf);

    digestSpy = vi.spyOn(crypto.subtle, "digest").mockImplementation(async (_algo, data) => {
      const view =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const expected = EXPECTED_HASHES[view[0]];
      if (!expected) {
        throw new Error(`Unexpected test model tag: ${view[0]}`);
      }
      return hexToBytes(expected).buffer;
    });

    await import("./inpaintWorker");
    expect(workerSelf.onmessage).toBeTypeOf("function");
  }

  function makeInpaintMsg(requestId: number, engine: "webgpu" | "wasm" = "webgpu") {
    const w = 8;
    const h = 8;
    return {
      type: "run" as const,
      requestId,
      ortPath: "https://example.test/ort/",
      engine,
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer,
      maskRgba: new Uint8ClampedArray(w * h * 4).buffer
    };
  }

  function makeEnhanceMsg(requestId: number, modelKey: "span2x" | "span4x", engine: "webgpu" | "wasm" = "webgpu") {
    const w = 8;
    const h = 8;
    return {
      type: "enhance" as const,
      requestId,
      ortPath: "https://example.test/ort/",
      engine,
      modelKey,
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer
    };
  }

  async function dispatch(msg: Record<string, unknown>) {
    await workerSelf.onmessage!({ data: msg } as MessageEvent);
    const errorMsg = postedMessages.find(m => m.requestId === msg.requestId && m.type === "error");
    if (errorMsg) {
      throw new Error(`Worker posted error for request ${String(msg.requestId)}: ${String(errorMsg.message)}`);
    }
  }

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reuses warm sessions across Restore -> span2x -> Restore with zero Cache API reads, zero verifyIntegrity calls, and zero session creates", async () => {
    await loadWorker({ webgpuAvailable: true });

    // Initial warmup: Restore (MIGAN) then Enhance (span2x)
    await dispatch(makeInpaintMsg(1, "webgpu"));
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu"));

    expect(cacheMatchMock).toHaveBeenCalledTimes(2);
    expect(digestSpy).toHaveBeenCalledTimes(2);
    expect(createMock).toHaveBeenCalledTimes(2);

    // Reset counters and switch back to Restore, then back to span2x
    cacheMatchMock.mockClear();
    digestSpy.mockClear();
    createMock.mockClear();

    await dispatch(makeInpaintMsg(3, "webgpu"));
    await dispatch(makeEnhanceMsg(4, "span2x", "webgpu"));

    expect(cacheMatchMock).not.toHaveBeenCalled();
    expect(digestSpy).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(createdSessions[0].release).not.toHaveBeenCalled();
    expect(createdSessions[1].release).not.toHaveBeenCalled();
  });

  it("evicts only the least recently used session when switching across MIGAN, span2x, and span4x", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu")); // [migan]
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu")); // [migan, span2x]
    await dispatch(makeInpaintMsg(3, "webgpu")); // hit -> [span2x, migan]
    await dispatch(makeEnhanceMsg(4, "span4x", "webgpu")); // evicts span2x -> [migan, span4x]

    const [miganSession, span2xSession, span4xSession] = createdSessions;
    expect(span2xSession.release).toHaveBeenCalledTimes(1);
    expect(miganSession.release).not.toHaveBeenCalled();
    expect(span4xSession.release).not.toHaveBeenCalled();

    // Returning to Restore (MIGAN) is still a warm hit.
    createMock.mockClear();
    await dispatch(makeInpaintMsg(5, "webgpu"));
    expect(createMock).not.toHaveBeenCalled();
  });

  it("evicts sessions from a previous execution provider on engine switch", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu"));
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu"));

    const [gpuMigan, gpuSpan2x] = createdSessions;
    expect(gpuMigan.release).not.toHaveBeenCalled();
    expect(gpuSpan2x.release).not.toHaveBeenCalled();

    // Switch to WASM
    await dispatch(makeInpaintMsg(3, "wasm"));
    expect(gpuMigan.release).toHaveBeenCalledTimes(1);
    expect(gpuSpan2x.release).toHaveBeenCalledTimes(1);
    expect(createdSessions[2].id).toContain("wasm:migan");
  });

  it("evicts idle cached sessions and retries once on InferenceSession.create failure without falling back prematurely", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu"));
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu"));
    const [gpuMigan, gpuSpan2x] = createdSessions;

    // Simulate OOM on first attempt to create span4x on WebGPU, then succeed on retry.
    const defaultImpl = createMock.getMockImplementation()!;
    let failedOnce = false;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      if (!failedOnce && bytes[0] === 3) {
        failedOnce = true;
        throw new Error("WebGPU buffer allocation failed (OOM)");
      }
      return defaultImpl(bytes, opts);
    });

    await dispatch(makeEnhanceMsg(3, "span4x", "webgpu"));

    // Both idle sessions should have been released before the retry.
    expect(gpuMigan.release).toHaveBeenCalledTimes(1);
    expect(gpuSpan2x.release).toHaveBeenCalledTimes(1);

    // Retry should have succeeded on WebGPU without posting a fallback status message.
    const fallbackStatus = postedMessages.find(
      m => m.requestId === 3 && m.type === "status" && String(m.message).includes("falling back to WASM")
    );
    expect(fallbackStatus).toBeUndefined();
    expect(createdSessions[2].id).toContain("webgpu:span4x");
  });

  it("falls back from WebGPU to WASM if InferenceSession.create fails both initially and after evicting idle sessions", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu"));
    const [gpuMigan] = createdSessions;

    const defaultImpl = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      if (opts?.executionProviders?.[0] === "webgpu") {
        throw new Error("WebGPU shader compilation error");
      }
      return defaultImpl(bytes, opts);
    });

    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu"));

    expect(gpuMigan.release).toHaveBeenCalledTimes(1);
    const fallbackStatus = postedMessages.find(
      m => m.requestId === 2 && m.type === "status" && String(m.message).includes("falling back to WASM")
    );
    expect(fallbackStatus).toBeDefined();
    expect(createdSessions[1].id).toContain("wasm:span2x");
  });

  it("releases every cached session and empties the cache on dispose", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu"));
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu"));
    const [gpuMigan, gpuSpan2x] = createdSessions;

    await dispatch({ type: "dispose", requestId: 3 });

    expect(gpuMigan.release).toHaveBeenCalledTimes(1);
    expect(gpuSpan2x.release).toHaveBeenCalledTimes(1);
    expect(postedMessages).toContainEqual({ type: "disposed", requestId: 3 });

    // Next Restore call must recreate the session since cache was emptied.
    createMock.mockClear();
    await dispatch(makeInpaintMsg(4, "webgpu"));
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});
