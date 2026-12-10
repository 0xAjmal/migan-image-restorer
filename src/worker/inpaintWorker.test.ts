import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../utils/sha256";
import {
  classifyWorkerError,
  CUTOUT_MODEL,
  ENHANCE_MODELS,
  FACE_DETECT_MODEL,
  FACE_RESTORE_MODEL,
  MIGAN_MODEL,
  streamDownload
} from "./inpaintWorker";
import { DEFAULT_SESSION_CACHE_CAPACITY, LruSessionCache, type ReleasableSession } from "./sessionCache";
import { RequestCancelledError, WorkerRequestController, type WorkerLike } from "./requestController";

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
    if (id.includes("faceDetect")) {
      const makeHead = (len: number, fill = 0) => ({
        type: "float32",
        dims: [1, len],
        data: new Float32Array(len).fill(fill),
        dispose: vi.fn()
      });
      const cls32 = makeHead(20 * 20);
      const obj32 = makeHead(20 * 20);
      const bbox32 = makeHead(20 * 20 * 4);
      const kps32 = makeHead(20 * 20 * 10);
      if (id.includes("withFaces:")) {
        const count = Number(id.split("withFaces:")[1]?.split("#")[0] ?? 1);
        const slots: Array<[number, number]> = [
          [4, 4],
          [15, 4],
          [4, 15],
          [15, 15]
        ];
        for (let f = 0; f < Math.min(count, slots.length); f++) {
          const [gx, gy] = slots[f];
          const idx = gy * 20 + gx;
          cls32.data[idx] = 0.9;
          obj32.data[idx] = 0.9;
          bbox32.data[idx * 4 + 2] = Math.log(6);
          bbox32.data[idx * 4 + 3] = Math.log(6);
        }
      } else if (id.includes("withFace")) {
        const idx = 10 * 20 + 10;
        cls32.data[idx] = 0.9;
        obj32.data[idx] = 0.9;
        bbox32.data[idx * 4 + 2] = Math.log(8);
        bbox32.data[idx * 4 + 3] = Math.log(8);
      }
      return {
        cls_8: makeHead(80 * 80),
        cls_16: makeHead(40 * 40),
        cls_32: cls32,
        obj_8: makeHead(80 * 80),
        obj_16: makeHead(40 * 40),
        obj_32: obj32,
        bbox_8: makeHead(80 * 80 * 4),
        bbox_16: makeHead(40 * 40 * 4),
        bbox_32: bbox32,
        kps_8: makeHead(80 * 80 * 10),
        kps_16: makeHead(40 * 40 * 10),
        kps_32: kps32
      };
    }
    if (id.includes("faceRestore")) {
      return {
        y: {
          type: "float32",
          dims: [1, 3, 512, 512],
          data: new Float32Array(3 * 512 * 512).fill(1.0),
          dispose: vi.fn()
        },
        logits: {
          type: "float32",
          dims: [1, 256, 1024],
          data: new Float32Array(1),
          dispose: vi.fn()
        }
      };
    }
    const scale = id.includes("span4x") ? 4 : id.includes("denoise") ? 1 : 2;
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
    inputNames: id.includes("migan")
      ? ["image", "mask"]
      : id.includes("faceRestore")
      ? ["x", "w"]
      : ["input"],
    outputNames: id.includes("migan")
      ? ["result"]
      : id.includes("faceRestore")
      ? ["y", "logits"]
      : ["output"],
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
    expect(digestSpy.mock.calls[0][1]).toBe(bytes);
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
  const DENOISE_URL =
    "https://huggingface.co/huggingworld/onnx-image-models/resolve/fd3643143948de5f606ff87d5f97372e238ba277/1xDeNoise_realplksr_otf_fp32.onnx";
  const FACE_DETECT_URL =
    "https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx";
  const FACE_RESTORE_URL =
    "https://huggingface.co/Oil3/faster_codeformer_onnx/resolve/bdc482f87050fd09e5ce80f3c12dab6d4057b846/CodeFormerFP16.onnx";

  const EXPECTED_HASHES: Record<number, string> = {
    1: "6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b",
    2: "7856a5386629b8e46cbf8a75b3446ed1ba20338c91d92d2ec961b0414b8d2d3a",
    3: "bbce9d5a653281cfae07788d620bd4ec45712709bdf6349a06a893159efd97ce",
    4: "fa7a85412634b30e078299aafc9a9d4074358f1a5abcd8f17a8355715a258c51",
    5: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    6: "9c3ae2ce2de616815815628f966cdef5d9466722434a1be00c0785ec92e2a94f"
  };

  const MODEL_BYTES: Record<string, Uint8Array> = {
    [MIGAN_URL]: new Uint8Array([1, 0, 1, 2]),
    [SPAN2X_URL]: new Uint8Array([2, 0, 1, 2]),
    [SPAN4X_URL]: new Uint8Array([3, 0, 1, 2]),
    [DENOISE_URL]: new Uint8Array([4, 0, 1, 2]),
    [FACE_DETECT_URL]: new Uint8Array([5, 0, 1, 2]),
    [FACE_RESTORE_URL]: new Uint8Array([6, 0, 1, 2])
  };

  type CreateSessionFn = (
    bytes: Uint8Array,
    sessionOpts?: { executionProviders?: string[] }
  ) => Promise<ReturnType<typeof makeMockSession>>;

  let createdSessions: ReturnType<typeof makeMockSession>[];
  let createdTensors: Array<{ type: string; dims: number[]; dispose: ReturnType<typeof vi.fn> }>;
  let createMock: ReturnType<typeof vi.fn<CreateSessionFn>>;
  let cacheMatchMock: ReturnType<typeof vi.fn>;
  let digestSpy: ReturnType<typeof vi.spyOn>;
  let postedMessages: Array<Record<string, unknown>>;
  let workerSelf: {
    crossOriginIsolated: boolean;
    postMessage: ReturnType<typeof vi.fn>;
    onmessage: ((event: MessageEvent) => Promise<void>) | null;
  };

  async function loadWorker(options?: { webgpuAvailable?: boolean; detectFace?: boolean; detectFaces?: number }) {
    vi.resetModules();
    createdSessions = [];
    createdTensors = [];
    postedMessages = [];

    createMock = vi.fn(async (bytes: Uint8Array, sessionOpts?: { executionProviders?: string[] }) => {
      const tag = bytes[0];
      const modelName =
        tag === 1
          ? "migan"
          : tag === 2
          ? "span2x"
          : tag === 3
          ? "span4x"
          : tag === 4
          ? "denoise"
          : tag === 5
          ? options?.detectFaces && options.detectFaces > 1
            ? `faceDetect:withFaces:${options.detectFaces}`
            : options?.detectFace || options?.detectFaces === 1
            ? "faceDetect:withFace"
            : "faceDetect:noFace"
          : "faceRestore";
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
          createdTensors.push(this);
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

  function makeEnhanceMsg(
    requestId: number,
    modelKey: "denoise" | "span2x" | "span4x",
    engine: "webgpu" | "wasm" = "webgpu",
    extras?: { blendPct?: number; maskRgba?: ArrayBuffer; imageRgba?: ArrayBuffer }
  ) {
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
      imageRgba: extras?.imageRgba ?? new Uint8ClampedArray(w * h * 4).buffer,
      blendPct: extras?.blendPct,
      maskRgba: extras?.maskRgba
    };
  }

  function makeFaceRestoreMsg(
    requestId: number,
    engine: "webgpu" | "wasm" = "webgpu",
    extras?: {
      fidelityPct?: number;
      blendPct?: number;
      sessionCreateTimeoutMs?: number;
      inferenceTimeoutMs?: number;
    }
  ) {
    const w = 64;
    const h = 64;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 40;
      rgba[i * 4 + 1] = 40;
      rgba[i * 4 + 2] = 40;
      rgba[i * 4 + 3] = 255;
    }
    return {
      type: "faceRestore" as const,
      requestId,
      ortPath: "https://example.test/ort/",
      engine,
      width: w,
      height: h,
      fidelityPct: extras?.fidelityPct ?? 70,
      blendPct: extras?.blendPct ?? 85,
      imageRgba: rgba.buffer,
      sessionCreateTimeoutMs: extras?.sessionCreateTimeoutMs,
      inferenceTimeoutMs: extras?.inferenceTimeoutMs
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
    vi.doUnmock("onnxruntime-web");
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

  it("posts typed webgpu_oom error metadata when session.run fails on WebGPU", async () => {
    await loadWorker({ webgpuAvailable: true });
    await dispatch(makeInpaintMsg(1, "webgpu"));
    const [gpuMigan] = createdSessions;
    gpuMigan.run.mockRejectedValueOnce(new Error("WebGPU buffer allocation failed: out of memory"));

    await workerSelf.onmessage!({ data: makeInpaintMsg(2, "webgpu") } as MessageEvent);
    const errorMsg = postedMessages.find(m => m.requestId === 2 && m.type === "error");
    expect(errorMsg).toMatchObject({
      type: "error",
      requestId: 2,
      code: "webgpu_oom",
      operation: "restore",
      modelKey: "migan",
      engine: "webgpu"
    });
  });

  it("posts typed memory_guard error metadata when enhance output exceeds memory guard", async () => {
    await loadWorker({ webgpuAvailable: true });
    const hugeEnhance = {
      type: "enhance" as const,
      requestId: 10,
      ortPath: "https://example.test/ort/",
      engine: "webgpu" as const,
      modelKey: "span4x" as const,
      width: 3000,
      height: 3000,
      imageRgba: new ArrayBuffer(0)
    };

    await workerSelf.onmessage!({ data: hugeEnhance } as MessageEvent);
    const errorMsg = postedMessages.find(m => m.requestId === 10 && m.type === "error");
    expect(errorMsg).toMatchObject({
      type: "error",
      requestId: 10,
      code: "memory_guard",
      operation: "enhance",
      modelKey: "span4x",
      engine: "webgpu"
    });
  });

  it("evicts a single warm session or all warm sessions on clearCache messages", async () => {
    await loadWorker({ webgpuAvailable: true });
    await dispatch(makeInpaintMsg(1, "webgpu"));
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu"));

    const [gpuMigan, gpuSpan2x] = createdSessions;

    // Clear only span2x
    await dispatch({ type: "clearCache", requestId: 3, modelKey: "span2x" });
    expect(gpuSpan2x.release).toHaveBeenCalledTimes(1);
    expect(gpuMigan.release).not.toHaveBeenCalled();
    expect(postedMessages.find(m => m.requestId === 3 && m.type === "cacheCleared")).toEqual({
      type: "cacheCleared",
      requestId: 3,
      modelKey: "span2x"
    });

    // Clear all remaining sessions
    await dispatch({ type: "clearCache", requestId: 4 });
    expect(gpuMigan.release).toHaveBeenCalledTimes(1);
    expect(postedMessages.find(m => m.requestId === 4 && m.type === "cacheCleared")).toEqual({
      type: "cacheCleared",
      requestId: 4,
      modelKey: undefined
    });
  });

  it("stops multi-tile handleEnhance cooperatively before the next tile and retains warm sessionCache", async () => {
    await loadWorker({ webgpuAvailable: true });

    // Warm up span2x on a small 8x8 image first so session is cached.
    await dispatch(makeEnhanceMsg(1, "span2x", "webgpu"));
    const [span2xSession] = createdSessions;
    expect(createMock).toHaveBeenCalledTimes(1);

    cacheMatchMock.mockClear();
    digestSpy.mockClear();
    createMock.mockClear();
    span2xSession.run.mockClear();

    // Create a multi-tile image (600x600 -> 2x2 = 4 tiles since span2x tile=512).
    const multiTileW = 600;
    const multiTileH = 600;
    let resolveFirstTile!: () => void;
    const firstTileStarted = new Promise<void>(resolve => {
      resolveFirstTile = resolve;
    });
    let releaseFirstTile!: () => void;
    const gateFirstTile = new Promise<void>(resolve => {
      releaseFirstTile = resolve;
    });

    const defaultRun = span2xSession.run.getMockImplementation()!;
    let callCount = 0;
    span2xSession.run.mockImplementation(async (feeds: Record<string, { dims: number[]; type: string }>) => {
      callCount += 1;
      if (callCount === 1) {
        resolveFirstTile();
        await gateFirstTile;
      }
      return defaultRun(feeds);
    });

    const enhancePromise = workerSelf.onmessage!({
      data: {
        type: "enhance",
        requestId: 10,
        ortPath: "https://example.test/ort/",
        engine: "webgpu",
        modelKey: "span2x",
        width: multiTileW,
        height: multiTileH,
        imageRgba: new Uint8ClampedArray(multiTileW * multiTileH * 4).buffer
      }
    } as MessageEvent);

    await firstTileStarted;

    // Send cooperative cancel while tile 1 is in progress.
    await workerSelf.onmessage!({ data: { type: "cancel", requestId: 10 } } as MessageEvent);
    releaseFirstTile();
    await enhancePromise;

    // Should have stopped after tile 1 without running tiles 2..4.
    expect(callCount).toBe(1);
    expect(postedMessages.some(m => m.requestId === 10 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 10 && m.type === "result")).toBe(false);
    expect(postedMessages.some(m => m.requestId === 10 && m.type === "error")).toBe(false);

    // Session cache must remain warm for the next run (zero cache reads, zero verifyIntegrity, zero session creates).
    span2xSession.run.mockImplementation(defaultRun);
    await dispatch(makeEnhanceMsg(11, "span2x", "webgpu"));
    expect(cacheMatchMock).not.toHaveBeenCalled();
    expect(digestSpy).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(span2xSession.release).not.toHaveBeenCalled();
  });

  it("cancels chunked handleSharpen cooperatively with progress updates and preserves warm sessions", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu"));
    const [miganSession] = createdSessions;
    cacheMatchMock.mockClear();
    digestSpy.mockClear();
    createMock.mockClear();

    const w = 16;
    const h = 32;
    let cancelledOnce = false;
    workerSelf.postMessage.mockImplementation((msg: Record<string, unknown>) => {
      postedMessages.push(msg);
      if (msg.type === "tileProgress" && msg.requestId === 20 && !cancelledOnce) {
        cancelledOnce = true;
        void workerSelf.onmessage!({ data: { type: "cancel", requestId: 20 } } as MessageEvent);
      }
    });

    await workerSelf.onmessage!({
      data: {
        type: "sharpen",
        requestId: 20,
        width: w,
        height: h,
        detailPct: 60,
        grainPct: 20,
        rowsPerChunk: 4,
        imageRgba: new Uint8ClampedArray(w * h * 4).buffer
      }
    } as MessageEvent);

    expect(postedMessages.some(m => m.requestId === 20 && m.type === "tileProgress")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 20 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 20 && m.type === "result")).toBe(false);

    // Warm MIGAN session is still cached.
    await dispatch(makeInpaintMsg(21, "webgpu"));
    expect(cacheMatchMock).not.toHaveBeenCalled();
    expect(digestSpy).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(miganSession.release).not.toHaveBeenCalled();
  });

  it("reports a timeout error code when InferenceSession.create hangs past sessionCreateTimeoutMs", async () => {
    await loadWorker({ webgpuAvailable: true });

    createMock.mockImplementation(() => new Promise(() => {}));

    await workerSelf.onmessage!({
      data: {
        ...makeInpaintMsg(30, "webgpu"),
        sessionCreateTimeoutMs: 30
      }
    } as MessageEvent);

    const errMsg = postedMessages.find(m => m.requestId === 30 && m.type === "error");
    expect(errMsg).toBeDefined();
    expect(errMsg?.code).toBe("download_timeout");
    expect(String(errMsg?.message)).toMatch(/timed out/i);
  });

  it("reports a timeout error code when session.run hangs past inferenceTimeoutMs", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(31, "webgpu"));
    const [miganSession] = createdSessions;
    miganSession.run.mockImplementation(() => new Promise(() => {}));

    await workerSelf.onmessage!({
      data: {
        ...makeInpaintMsg(32, "webgpu"),
        inferenceTimeoutMs: 30
      }
    } as MessageEvent);

    const errMsg = postedMessages.find(m => m.requestId === 32 && m.type === "error");
    expect(errMsg).toBeDefined();
    expect(errMsg?.code).toBe("download_timeout");
    expect(String(errMsg?.message)).toMatch(/timed out/i);
  });

  it("runs 1x AI denoise preserving dimensions, respecting blendPct, and supporting mask-only application", async () => {
    await loadWorker({ webgpuAvailable: true });

    const src = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < 64; i++) {
      src[i * 4] = 20;
      src[i * 4 + 1] = 20;
      src[i * 4 + 2] = 20;
      src[i * 4 + 3] = 200;
    }
    // Mask: pixel 0 masked in (0), pixel 1 masked out (255)
    const mask = new Uint8ClampedArray(8 * 8 * 4).fill(255);
    mask[0] = 0;
    mask[1] = 0;
    mask[2] = 0;

    await dispatch(
      makeEnhanceMsg(10, "denoise", "webgpu", {
        blendPct: 50,
        imageRgba: src.buffer.slice(0),
        maskRgba: mask.buffer
      })
    );

    const result = postedMessages.find(m => m.requestId === 10 && m.type === "result");
    expect(result).toBeDefined();
    expect(result?.width).toBe(8);
    expect(result?.height).toBe(8);
    const out = new Uint8ClampedArray(result!.rgba as ArrayBuffer);
    // Mock denoise outputs 0.5 -> 128; 50% blend with 20 -> 74, alpha preserved as 200
    expect(out[0]).toBe(74);
    expect(out[3]).toBe(200);
    // Pixel 1 masked out -> remains 20
    expect(out[4]).toBe(20);
    expect(out[7]).toBe(200);
  });

  it("reports facesDetected=0 without altering the image when YuNet finds no faces", async () => {
    await loadWorker({ webgpuAvailable: true, detectFace: false });

    await dispatch(makeFaceRestoreMsg(11, "webgpu"));

    const result = postedMessages.find(m => m.requestId === 11 && m.type === "result");
    expect(result).toBeDefined();
    expect(result?.facesDetected).toBe(0);
    expect(result?.width).toBe(64);
    expect(result?.height).toBe(64);
    // Only faceDetect session should be loaded; faceRestore session should not be created
    expect(createdSessions).toHaveLength(1);
    expect(createdSessions[0].id).toContain("faceDetect");
  });

  it("runs two-stage face detection and restoration within bounded LRU session cache when a face is detected", async () => {
    await loadWorker({ webgpuAvailable: true, detectFace: true });

    await dispatch(makeFaceRestoreMsg(12, "webgpu", { fidelityPct: 70, blendPct: 100 }));

    const result = postedMessages.find(m => m.requestId === 12 && m.type === "result");
    expect(result).toBeDefined();
    expect(result?.facesDetected).toBe(1);
    expect(createdSessions).toHaveLength(2);
    expect(createdSessions[0].id).toContain("faceDetect");
    expect(createdSessions[1].id).toContain("faceRestore");
    // Both fit in LRU cache capacity 2 without premature eviction
    expect(createdSessions[0].release).not.toHaveBeenCalled();
    expect(createdSessions[1].release).not.toHaveBeenCalled();
    // Face center pixel should be brightened by the mock restorer (+1.0 -> 255)
    const out = new Uint8ClampedArray(result!.rgba as ArrayBuffer);
    const center = (32 * 64 + 32) * 4;
    expect(out[center]).toBeGreaterThan(40);
  });

  it("cancels handleFaceRestore cooperatively during YuNet face detection, disposes tensors, and keeps YuNet warm", async () => {
    await loadWorker({ webgpuAvailable: true, detectFace: true });

    // Warm up YuNet by running a no-op? Better: intercept the first faceDetect session on creation.
    let resolveDetectStarted!: () => void;
    const detectStarted = new Promise<void>(resolve => {
      resolveDetectStarted = resolve;
    });
    let releaseDetect!: () => void;
    const gateDetect = new Promise<void>(resolve => {
      releaseDetect = resolve;
    });

    const baseCreate = createMock.getMockImplementation()!;
    let returnedOutputs: Record<string, { dispose: ReturnType<typeof vi.fn> }> | undefined;
    createMock.mockImplementation(async (bytes, opts) => {
      const session = await baseCreate(bytes, opts);
      if (session.id.includes("faceDetect")) {
        const defaultRun = session.run.getMockImplementation()!;
        session.run.mockImplementation(async feeds => {
          resolveDetectStarted();
          await gateDetect;
          const out = await defaultRun(feeds);
          returnedOutputs = out as unknown as Record<string, { dispose: ReturnType<typeof vi.fn> }>;
          return out;
        });
      }
      return session;
    });

    const reqPromise = workerSelf.onmessage!({ data: makeFaceRestoreMsg(101, "webgpu") } as MessageEvent);
    await detectStarted;

    // Cancel while YuNet detection is in flight.
    await workerSelf.onmessage!({ data: { type: "cancel", requestId: 101 } } as MessageEvent);
    releaseDetect();
    await reqPromise;

    expect(postedMessages.some(m => m.requestId === 101 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 101 && m.type === "result")).toBe(false);
    expect(postedMessages.some(m => m.requestId === 101 && m.type === "error")).toBe(false);

    // CodeFormer must never have been created, and no WASM fallback session was created.
    expect(createdSessions).toHaveLength(1);
    expect(createdSessions[0].id).toContain("webgpu:faceDetect");

    // Input and output tensors from YuNet must all be disposed.
    expect(createdTensors.length).toBeGreaterThanOrEqual(1);
    for (const tensor of createdTensors) {
      expect(tensor.dispose).toHaveBeenCalledTimes(1);
    }
    expect(returnedOutputs).toBeDefined();
    for (const tensor of Object.values(returnedOutputs!)) {
      expect(tensor.dispose).toHaveBeenCalledTimes(1);
    }

    // Warm YuNet session should be reused on the next request (only CodeFormer is newly created).
    createMock.mockImplementation(baseCreate);
    const [detectSession] = createdSessions;
    detectSession.run.mockImplementation(
      makeMockSession(detectSession.id).run.getMockImplementation()!
    );
    createMock.mockClear();

    await dispatch(makeFaceRestoreMsg(102, "webgpu"));
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(createdSessions[1].id).toContain("webgpu:faceRestore");
    expect(detectSession.release).not.toHaveBeenCalled();
  });

  it("stops multi-face handleFaceRestore cooperatively between faces, disposes tensors, and preserves warm sessions", async () => {
    await loadWorker({ webgpuAvailable: true, detectFaces: 4 });

    // Warm up both YuNet and CodeFormer sessions.
    await dispatch(makeFaceRestoreMsg(110, "webgpu"));
    const warmResult = postedMessages.find(m => m.requestId === 110 && m.type === "result");
    expect(warmResult?.facesDetected).toBe(4);
    expect(createdSessions).toHaveLength(2);
    const [detectSession, restoreSession] = createdSessions;

    cacheMatchMock.mockClear();
    digestSpy.mockClear();
    createMock.mockClear();
    createdTensors = [];

    let resolveFace1Started!: () => void;
    const face1Started = new Promise<void>(resolve => {
      resolveFace1Started = resolve;
    });
    let releaseFace1!: () => void;
    const gateFace1 = new Promise<void>(resolve => {
      releaseFace1 = resolve;
    });

    const defaultRestoreRun = restoreSession.run.getMockImplementation()!;
    let restoreCalls = 0;
    let face1Outputs: Record<string, { dispose: ReturnType<typeof vi.fn> }> | undefined;
    restoreSession.run.mockImplementation(async feeds => {
      restoreCalls += 1;
      if (restoreCalls === 1) {
        resolveFace1Started();
        await gateFace1;
      }
      const out = await defaultRestoreRun(feeds);
      face1Outputs = out as unknown as Record<string, { dispose: ReturnType<typeof vi.fn> }>;
      return out;
    });

    const reqPromise = workerSelf.onmessage!({ data: makeFaceRestoreMsg(111, "webgpu") } as MessageEvent);
    await face1Started;

    // Cancel while face 1 of 4 is running.
    await workerSelf.onmessage!({ data: { type: "cancel", requestId: 111 } } as MessageEvent);
    releaseFace1();
    await reqPromise;

    // Stopped after face 1 without running faces 2..4.
    expect(restoreCalls).toBe(1);
    expect(postedMessages.some(m => m.requestId === 111 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 111 && m.type === "result")).toBe(false);
    expect(postedMessages.some(m => m.requestId === 111 && m.type === "error")).toBe(false);

    // All input tensors (detectInTensor, xTensor, wTensor) and face 1 output tensors must be disposed.
    expect(createdTensors.length).toBeGreaterThanOrEqual(3);
    for (const tensor of createdTensors) {
      expect(tensor.dispose).toHaveBeenCalledTimes(1);
    }
    expect(face1Outputs).toBeDefined();
    for (const tensor of Object.values(face1Outputs!)) {
      expect(tensor.dispose).toHaveBeenCalledTimes(1);
    }

    // Both cached sessions remain warm for the next request.
    restoreSession.run.mockImplementation(defaultRestoreRun);
    await dispatch(makeFaceRestoreMsg(112, "webgpu"));
    const nextResult = postedMessages.find(m => m.requestId === 112 && m.type === "result");
    expect(nextResult?.facesDetected).toBe(4);
    expect(cacheMatchMock).not.toHaveBeenCalled();
    expect(digestSpy).not.toHaveBeenCalled();
    expect(createMock).not.toHaveBeenCalled();
    expect(detectSession.release).not.toHaveBeenCalled();
    expect(restoreSession.release).not.toHaveBeenCalled();
  });

  it("does not fall back to WASM when WebGPU face detection or restoration is cancelled or times out", async () => {
    await loadWorker({ webgpuAvailable: true, detectFace: true });

    // Warm up both WebGPU sessions.
    await dispatch(makeFaceRestoreMsg(120, "webgpu"));
    const [detectSession, restoreSession] = createdSessions;
    const defaultDetectRun = detectSession.run.getMockImplementation()!;
    const defaultRestoreRun = restoreSession.run.getMockImplementation()!;
    createMock.mockClear();

    // 1. WebGPU face detection times out -> error, zero WASM fallback.
    detectSession.run.mockImplementation(() => new Promise(() => {}));
    await workerSelf.onmessage!({
      data: makeFaceRestoreMsg(121, "webgpu", { inferenceTimeoutMs: 25 })
    } as MessageEvent);

    const detectTimeoutErr = postedMessages.find(m => m.requestId === 121 && m.type === "error");
    expect(detectTimeoutErr).toBeDefined();
    expect(detectTimeoutErr?.code).toBe("download_timeout");
    expect(String(detectTimeoutErr?.message)).toMatch(/timed out/i);
    expect(createMock).not.toHaveBeenCalled();

    // 2. WebGPU face detection rejects after cancellation -> cancelled, zero WASM fallback.
    detectSession.run.mockImplementation(async () => {
      await workerSelf.onmessage!({ data: { type: "cancel", requestId: 122 } } as MessageEvent);
      throw new Error("WebGPU device lost");
    });
    await workerSelf.onmessage!({ data: makeFaceRestoreMsg(122, "webgpu") } as MessageEvent);
    expect(postedMessages.some(m => m.requestId === 122 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 122 && m.type === "error")).toBe(false);
    expect(createMock).not.toHaveBeenCalled();

    // 3. WebGPU face restoration times out -> error, zero WASM fallback.
    detectSession.run.mockImplementation(defaultDetectRun);
    restoreSession.run.mockImplementation(() => new Promise(() => {}));
    await workerSelf.onmessage!({
      data: makeFaceRestoreMsg(123, "webgpu", { inferenceTimeoutMs: 25 })
    } as MessageEvent);

    const restoreTimeoutErr = postedMessages.find(m => m.requestId === 123 && m.type === "error");
    expect(restoreTimeoutErr).toBeDefined();
    expect(restoreTimeoutErr?.code).toBe("download_timeout");
    expect(String(restoreTimeoutErr?.message)).toMatch(/timed out/i);
    expect(createMock).not.toHaveBeenCalled();

    // 4. WebGPU face restoration rejects after cancellation -> cancelled, zero WASM fallback.
    restoreSession.run.mockImplementation(async () => {
      await workerSelf.onmessage!({ data: { type: "cancel", requestId: 124 } } as MessageEvent);
      throw new Error("WebGPU device lost");
    });
    await workerSelf.onmessage!({ data: makeFaceRestoreMsg(124, "webgpu") } as MessageEvent);
    expect(postedMessages.some(m => m.requestId === 124 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 124 && m.type === "error")).toBe(false);
    expect(createMock).not.toHaveBeenCalled();

    restoreSession.run.mockImplementation(defaultRestoreRun);
  });

  it("reports a timeout error code when handleFaceRestore session creation hangs past sessionCreateTimeoutMs", async () => {
    await loadWorker({ webgpuAvailable: true, detectFace: true });

    createMock.mockImplementation(() => new Promise(() => {}));

    await workerSelf.onmessage!({
      data: makeFaceRestoreMsg(130, "webgpu", { sessionCreateTimeoutMs: 30 })
    } as MessageEvent);

    const errMsg = postedMessages.find(m => m.requestId === 130 && m.type === "error");
    expect(errMsg).toBeDefined();
    expect(errMsg?.code).toBe("download_timeout");
    expect(String(errMsg?.message)).toMatch(/timed out/i);
  });

  it("acknowledges WorkerRequestController cancel on multi-face handleFaceRestore under 1500 ms with zero worker terminations and 2 warm sessions", async () => {
    await loadWorker({ webgpuAvailable: true, detectFaces: 4 });

    const terminateSpy = vi.fn();
    let cancelAckResolve: (() => void) | null = null;
    const workerAdapter: WorkerLike = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(message: unknown) {
        queueMicrotask(() => {
          void workerSelf.onmessage!({ data: message } as MessageEvent);
        });
      },
      terminate: terminateSpy
    };

    workerSelf.postMessage.mockImplementation((msg: Record<string, unknown>) => {
      postedMessages.push(msg);
      if (msg.type === "cancelled" && cancelAckResolve) {
        const resolve = cancelAckResolve;
        cancelAckResolve = null;
        resolve();
      }
      workerAdapter.onmessage?.({ data: msg } as MessageEvent);
    });

    const controller = new WorkerRequestController({
      createWorker: () => workerAdapter
    });

    const runFaceRestore = () => {
      const base = makeFaceRestoreMsg(0, "webgpu");
      const { requestId: _ignored, ...payload } = base;
      return controller.run<{ facesDetected: number }>(payload, [base.imageRgba], {
        onMessage: msg =>
          msg.type === "result"
            ? { facesDetected: Number(msg.facesDetected ?? 0) }
            : undefined
      });
    };

    // Warm up both YuNet and CodeFormer sessions (2 warm sessions).
    const warm = await runFaceRestore();
    expect(warm.facesDetected).toBe(4);
    expect(createdSessions).toHaveLength(2);
    const [detectSession, restoreSession] = createdSessions;
    const defaultRestoreRun = restoreSession.run.getMockImplementation()!;
    createMock.mockClear();

    // Gate face 1 so we can cancel mid-flight via WorkerRequestController.
    let resolveFace1!: () => void;
    const face1Started = new Promise<void>(resolve => {
      resolveFace1 = resolve;
    });
    let releaseFace1!: () => void;
    const gateFace1 = new Promise<void>(resolve => {
      releaseFace1 = resolve;
    });
    let restoreCalls = 0;
    restoreSession.run.mockImplementation(async feeds => {
      restoreCalls += 1;
      if (restoreCalls === 1) {
        resolveFace1();
        await gateFace1;
      }
      return defaultRestoreRun(feeds);
    });

    const cancelAcked = new Promise<void>(resolve => {
      cancelAckResolve = resolve;
    });
    const inFlight = runFaceRestore();
    await face1Started;

    const t0 = performance.now();
    expect(controller.cancel("User cancelled")).toBe(true);
    await expect(inFlight).rejects.toBeInstanceOf(RequestCancelledError);
    releaseFace1();
    await cancelAcked;
    const cancelAckMs = performance.now() - t0;

    expect(cancelAckMs).toBeLessThan(1500);
    expect(terminateSpy).not.toHaveBeenCalled();
    expect(restoreCalls).toBe(1);

    // Follow-up request reuses both warm sessions with zero new session creations.
    restoreSession.run.mockImplementation(defaultRestoreRun);
    const followUp = await runFaceRestore();
    expect(followUp.facesDetected).toBe(4);
    expect(createMock).not.toHaveBeenCalled();
    expect(detectSession.release).not.toHaveBeenCalled();
    expect(restoreSession.release).not.toHaveBeenCalled();
  });
});

describe("classifyWorkerError", () => {
  it("classifies download, integrity, memory, WebGPU OOM, and generic inference errors", () => {
    expect(classifyWorkerError(new Error("Download timed out for MI-GAN after 120000ms"), "webgpu")).toBe("download_timeout");
    expect(classifyWorkerError(new Error("HTTP 503"), "wasm")).toBe("network_error");
    expect(classifyWorkerError(new Error("Failed to fetch"), "webgpu")).toBe("network_error");
    expect(classifyWorkerError(new Error("Integrity check failed for MI-GAN (SHA-256 mismatch)"), "webgpu")).toBe("integrity_mismatch");
    expect(classifyWorkerError(new Error("Upscaled output exceeds the 64 MP browser memory guard."), "webgpu")).toBe("memory_guard");
    expect(classifyWorkerError(new Error("GPUDevice lost: out of memory"), "webgpu")).toBe("webgpu_oom");
    expect(classifyWorkerError(new Error("Unexpected MI-GAN output shape"), "wasm")).toBe("inference_error");
  });
});

describe("ModelAsset maxBytes definitions", () => {
  it("declares tight upper bounds for all pinned ONNX models", () => {
    expect(MIGAN_MODEL.maxBytes).toBe(28_079_181);
    expect(ENHANCE_MODELS.denoise.maxBytes).toBe(29_874_321);
    expect(ENHANCE_MODELS.span2x.maxBytes).toBe(1_659_067);
    expect(ENHANCE_MODELS.span4x.maxBytes).toBe(1_718_947);
    expect(CUTOUT_MODEL.maxBytes).toBe(44_315_205);
    expect(FACE_DETECT_MODEL.maxBytes).toBe(232_589);
    expect(FACE_RESTORE_MODEL.maxBytes).toBe(188_577_164);
  });
});

describe("streamDownload", () => {
  const originalFetch = globalThis.fetch;
  const originalSelf = (globalThis as { self?: unknown }).self;
  let postedMessages: unknown[];

  beforeEach(() => {
    postedMessages = [];
    (globalThis as { self?: unknown }).self = {
      postMessage: (msg: unknown) => {
        postedMessages.push(msg);
      }
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalSelf === undefined) {
      delete (globalThis as { self?: unknown }).self;
    } else {
      (globalThis as { self?: unknown }).self = originalSelf;
    }
    vi.restoreAllMocks();
  });

  it("streams and merges chunks within maxBytes and reports progress", async () => {
    const chunk1 = new Uint8Array([1, 2, 3, 4]);
    const chunk2 = new Uint8Array([5, 6, 7, 8]);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk1);
        controller.enqueue(chunk2);
        controller.close();
      }
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-length": "8"
        }
      })
    );

    const bytes = await streamDownload(1, "https://example.test/model.onnx", "Test model", 8);
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(postedMessages).toEqual([
      { type: "progress", requestId: 1, loaded: 4, total: 8, label: "Test model" },
      { type: "progress", requestId: 1, loaded: 8, total: 8, label: "Test model" }
    ]);
  });

  it("rejects immediately when Content-Length exceeds maxBytes without reading body", async () => {
    let capturedSignal: AbortSignal | undefined;
    let pullCalls = 0;
    let cancelled = false;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCalls += 1;
        controller.enqueue(new Uint8Array(1024));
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
          headers: {
            "content-type": "application/octet-stream",
            "content-length": "5242880"
          }
        })
      );
    });

    await expect(
      streamDownload(2, "https://example.test/oversized.onnx", "Test model", 1024)
    ).rejects.toThrow(/exceeds maximum allowed size/i);

    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
    expect(pullCalls).toBeLessThanOrEqual(1);
    expect(postedMessages).toHaveLength(0);
  });

  it("aborts and cancels reader when a chunked stream without Content-Length exceeds maxBytes", async () => {
    let capturedSignal: AbortSignal | undefined;
    let cancelled = false;
    let chunksSent = 0;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent += 1;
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
          headers: { "content-type": "application/octet-stream" }
        })
      );
    });

    await expect(
      streamDownload(3, "https://example.test/chunked.onnx", "Test model", 128)
    ).rejects.toThrow(/exceeds maximum allowed size/i);

    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
    expect(chunksSent).toBeLessThanOrEqual(4);
    const maxReported = postedMessages.reduce<number>((acc, m) => {
      const loaded = (m as { loaded?: number }).loaded ?? 0;
      return Math.max(acc, loaded);
    }, 0);
    expect(maxReported).toBeLessThanOrEqual(128);
  });

  it("aborts when a spoofed small Content-Length header hides an oversized body", async () => {
    let capturedSignal: AbortSignal | undefined;
    let cancelled = false;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(100));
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
          headers: {
            "content-type": "application/octet-stream",
            "content-length": "50"
          }
        })
      );
    });

    await expect(
      streamDownload(4, "https://example.test/spoofed.onnx", "Test model", 150)
    ).rejects.toThrow(/exceeds maximum allowed size/i);

    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("enforces maxBytes on the !reader arrayBuffer fallback path", async () => {
    const oversizedPayload = new Uint8Array(256).buffer;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/octet-stream" }),
      body: null,
      arrayBuffer: () => Promise.resolve(oversizedPayload)
    } as unknown as Response);

    await expect(
      streamDownload(5, "https://example.test/no-reader.onnx", "Test model", 128)
    ).rejects.toThrow(/exceeds maximum allowed size/i);

    const validPayload = new Uint8Array([9, 8, 7]).buffer;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/octet-stream" }),
      body: null,
      arrayBuffer: () => Promise.resolve(validPayload)
    } as unknown as Response);

    const result = await streamDownload(5, "https://example.test/no-reader-ok.onnx", "Test model", 128);
    expect(Array.from(result)).toEqual([9, 8, 7]);
  });

  it("aborts and throws a timeout error when fetch stalls", async () => {
    let capturedSignal: AbortSignal | undefined;

    globalThis.fetch = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    });

    await expect(
      streamDownload(6, "https://example.test/stalled.onnx", "Test model", 1024, 30)
    ).rejects.toThrow(/timed out/i);

    expect(capturedSignal?.aborted).toBe(true);
  });

  it("aborts and cancels reader when chunk reads stall past timeout", async () => {
    let capturedSignal: AbortSignal | undefined;
    let cancelled = false;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(16));
      },
      pull() {
        // Never enqueue more data to simulate a stalled stream.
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
          headers: { "content-type": "application/octet-stream" }
        })
      );
    });

    await expect(
      streamDownload(7, "https://example.test/stalled-chunks.onnx", "Test model", 1024, 40)
    ).rejects.toThrow(/timed out/i);

    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelled).toBe(true);
  });
});
