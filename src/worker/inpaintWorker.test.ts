import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../utils/sha256";
import {
  buildLamaInputTensor,
  classifyWorkerError,
  COLORIZE_MODEL,
  CUTOUT_MODEL,
  ENHANCE_MODELS,
  FACE_DETECT_MODEL,
  FACE_RESTORE_MODEL,
  LAMA_INPUT_SIZE,
  LAMA_MODEL,
  lamaOutputToRgba,
  MIGAN_MODEL,
  PROGRESS_THROTTLE_INTERVAL_MS,
  SAM_DECODER_MODEL,
  SAM_ENCODER_MODEL,
  streamDownload
} from "./inpaintWorker";
import {
  DEFAULT_SESSION_CACHE_CAPACITY,
  DEFAULT_SESSION_CACHE_MAX_BYTES,
  LruSessionCache,
  type ReleasableSession
} from "./sessionCache";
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
  const run = vi.fn(
    async (
      feeds: Record<string, { dims: number[]; type: string }>
    ): Promise<Record<string, { type: string; dims: number[]; data: ArrayBufferView; dispose: ReturnType<typeof vi.fn> }>> => {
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
    if (id.includes("samEncoder")) {
      return {
        image_embeddings: {
          type: "float32",
          dims: [1, 256, 64, 64],
          data: new Float32Array(256 * 64 * 64).fill(0.25),
          dispose: vi.fn()
        },
        image_positional_embeddings: {
          type: "float32",
          dims: [1, 256, 64, 64],
          data: new Float32Array(256 * 64 * 64).fill(0.5),
          dispose: vi.fn()
        }
      };
    }
    if (id.includes("samDecoder")) {
      const maskSize = 256;
      const predMasks = new Float32Array(3 * maskSize * maskSize).fill(-4);
      const bestOffset = 1 * maskSize * maskSize;
      const hasNegative =
        "input_labels" in feeds &&
        Array.from((feeds.input_labels as unknown as { data: BigInt64Array }).data).some(v => v === 0n);
      const yEnd = hasNegative ? 120 : 180;
      for (let y = 64; y < yEnd; y++) {
        for (let x = 64; x < 180; x++) {
          predMasks[bestOffset + y * maskSize + x] = 5;
        }
      }
      return {
        iou_scores: {
          type: "float32",
          dims: [1, 1, 3],
          data: new Float32Array([0.65, 0.94, 0.72]),
          dispose: vi.fn()
        },
        pred_masks: {
          type: "float32",
          dims: [1, 1, 3, maskSize, maskSize],
          data: predMasks,
          dispose: vi.fn()
        }
      };
    }
    if (id.includes("cutout")) {
      return {
        output: {
          type: "float32",
          dims: [1, 1, 8, 8],
          data: new Float32Array(8 * 8).fill(0.5),
          dispose: vi.fn()
        }
      };
    }
    if (id.includes("colorize")) {
      const abSize = 8;
      const plane = abSize * abSize;
      const abData = new Float32Array(2 * plane);
      abData.fill(26, 0, plane); // warm a*
      abData.fill(20, plane, 2 * plane); // warm b*
      return {
        ab: {
          type: "float32",
          dims: [1, 2, abSize, abSize],
          data: abData,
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
      : id.includes("samEncoder")
      ? ["pixel_values"]
      : id.includes("samDecoder")
      ? ["input_points", "input_labels", "image_embeddings", "image_positional_embeddings"]
      : id.includes("colorize")
      ? ["gray_rgb"]
      : ["input"],
    outputNames: id.includes("migan")
      ? ["result"]
      : id.includes("faceRestore")
      ? ["y", "logits"]
      : id.includes("samEncoder")
      ? ["image_embeddings", "image_positional_embeddings"]
      : id.includes("samDecoder")
      ? ["iou_scores", "pred_masks"]
      : id.includes("colorize")
      ? ["ab"]
      : ["output"],
    run,
    release
  };
}

describe("LruSessionCache", () => {
  function createSession(name: string): ReleasableSession & { name: string; release: ReturnType<typeof vi.fn<() => Promise<void>>> } {
    return { name, release: vi.fn<() => Promise<void>>(async () => {}) };
  }

  it("defaults to capacity 4 and 256 MiB budget and evicts the least recently used session on overflow", async () => {
    expect(DEFAULT_SESSION_CACHE_CAPACITY).toBe(4);
    expect(DEFAULT_SESSION_CACHE_MAX_BYTES).toBe(256 * 1024 * 1024);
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

  it("retains 4 sessions within budget and evicts oldest sessions when either slot count or maxBytes is exceeded", async () => {
    const cache = new LruSessionCache<ReturnType<typeof createSession>>(4, 200);
    const s1 = createSession("s1");
    const s2 = createSession("s2");
    const s3 = createSession("s3");
    const s4 = createSession("s4");
    const s5 = createSession("s5");

    await cache.set("webgpu:s1", s1, 40);
    await cache.set("webgpu:s2", s2, 50);
    await cache.set("webgpu:s3", s3, 45);
    await cache.set("webgpu:s4", s4, 60);

    // All 4 sessions fit within 4 slots and 195 <= 200 bytes.
    expect(cache.size).toBe(4);
    expect(cache.totalBytes).toBe(195);
    expect(s1.release).not.toHaveBeenCalled();

    // Refresh s1 so s2 becomes the oldest; inserting s5 (100 bytes) requires evicting s2 (50) and s3 (45) to stay <= 200.
    expect(cache.get("webgpu:s1")).toBe(s1);
    await cache.set("webgpu:s5", s5, 100);

    expect(s2.release).toHaveBeenCalledTimes(1);
    expect(s3.release).toHaveBeenCalledTimes(1);
    expect(s4.release).not.toHaveBeenCalled();
    expect(s1.release).not.toHaveBeenCalled();
    expect(s5.release).not.toHaveBeenCalled();
    expect(cache.keys()).toEqual(["webgpu:s4", "webgpu:s1", "webgpu:s5"]);
    expect(cache.totalBytes).toBe(200);
  });

  it("always keeps at least the newest session even when its byte size exceeds maxBytes", async () => {
    const cache = new LruSessionCache<ReturnType<typeof createSession>>(4, 100);
    const small1 = createSession("small1");
    const small2 = createSession("small2");
    const huge = createSession("huge");

    await cache.set("webgpu:small1", small1, 40);
    await cache.set("webgpu:small2", small2, 50);
    await cache.set("webgpu:huge", huge, 150);

    expect(small1.release).toHaveBeenCalledTimes(1);
    expect(small2.release).toHaveBeenCalledTimes(1);
    expect(huge.release).not.toHaveBeenCalled();
    expect(cache.size).toBe(1);
    expect(cache.totalBytes).toBe(150);
    expect(cache.get("webgpu:huge")).toBe(huge);
  });

  it("tracks totalBytes accurately across replacement, engine eviction, predicate deletion, and clear", async () => {
    const cache = new LruSessionCache<ReturnType<typeof createSession>>(4, 300);
    const a = createSession("a");
    const a2 = createSession("a2");
    const b = createSession("b");

    await cache.set("webgpu:a", a, 80);
    await cache.set("webgpu:b", b, 70);
    expect(cache.totalBytes).toBe(150);

    await cache.set("webgpu:a", a2, 50);
    expect(a.release).toHaveBeenCalledTimes(1);
    expect(cache.totalBytes).toBe(120);

    await cache.deleteByPredicate(k => k === "webgpu:b");
    expect(b.release).toHaveBeenCalledTimes(1);
    expect(cache.totalBytes).toBe(50);

    await cache.evictOtherEngines("wasm");
    expect(a2.release).toHaveBeenCalledTimes(1);
    expect(cache.totalBytes).toBe(0);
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
    "https://huggingface.co/notaneimu/onnx-image-models/resolve/f7bf1c91e94ef516900f68456528fa781e2e7174/4xPurePhoto-Span.onnx";
  const DENOISE_URL =
    "https://huggingface.co/huggingworld/onnx-image-models/resolve/fd3643143948de5f606ff87d5f97372e238ba277/1xDeNoise_realplksr_otf_fp32.onnx";
  const FACE_DETECT_URL =
    "https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx";
  const FACE_RESTORE_URL =
    "https://huggingface.co/Lakes0001/ai-photo-models/resolve/146d56739c00758484d0f76a0c8b779cc6bfc74e/gfpgan_1.4_w8.onnx";
  const SAM_ENCODER_URL = SAM_ENCODER_MODEL.url;
  const SAM_DECODER_URL = SAM_DECODER_MODEL.url;

  const EXPECTED_HASHES: Record<number, string> = {
    1: "6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b",
    2: "7856a5386629b8e46cbf8a75b3446ed1ba20338c91d92d2ec961b0414b8d2d3a",
    3: "9fb885d13aa928ac4d28b6b9bd25d0ffafb3c149c52d64889c49222553b6ccb1",
    4: "fa7a85412634b30e078299aafc9a9d4074358f1a5abcd8f17a8355715a258c51",
    5: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
    6: "96e10f03a7447d005c056dbaad8af3ae5d9a6e4f41e5727609cf30fa0ea90068",
    7: SAM_ENCODER_MODEL.sha256,
    8: SAM_DECODER_MODEL.sha256,
    9: CUTOUT_MODEL.sha256,
    10: COLORIZE_MODEL.sha256
  };

  const MODEL_BYTES: Record<string, Uint8Array> = {
    [MIGAN_URL]: new Uint8Array([1, 0, 1, 2]),
    [SPAN2X_URL]: new Uint8Array([2, 0, 1, 2]),
    [SPAN4X_URL]: new Uint8Array([3, 0, 1, 2]),
    [DENOISE_URL]: new Uint8Array([4, 0, 1, 2]),
    [FACE_DETECT_URL]: new Uint8Array([5, 0, 1, 2]),
    [FACE_RESTORE_URL]: new Uint8Array([6, 0, 1, 2]),
    [SAM_ENCODER_URL]: new Uint8Array([7, 0, 1, 2]),
    [SAM_DECODER_URL]: new Uint8Array([8, 0, 1, 2]),
    [CUTOUT_MODEL.url]: new Uint8Array([9, 0, 1, 2]),
    [COLORIZE_MODEL.url]: new Uint8Array([10, 0, 1, 2])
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
          : tag === 6
          ? "faceRestore"
          : tag === 7
          ? "samEncoder"
          : tag === 8
          ? "samDecoder"
          : tag === 10
          ? "colorize"
          : "cutout";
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

  function makeCutoutMsg(
    requestId: number,
    engine: "webgpu" | "wasm" = "webgpu",
    extras?: {
      width?: number;
      height?: number;
      imageRgba?: ArrayBuffer;
      postProcess?: import("../utils/cutout").CutoutPostProcessOptions;
      inferenceTimeoutMs?: number;
      sessionCreateTimeoutMs?: number;
    }
  ) {
    const w = extras?.width ?? 8;
    const h = extras?.height ?? 8;
    return {
      type: "cutout" as const,
      requestId,
      ortPath: "https://example.test/ort/",
      engine,
      width: w,
      height: h,
      imageRgba: extras?.imageRgba ?? new Uint8ClampedArray(w * h * 4).buffer,
      ...(extras?.postProcess ? { postProcess: extras.postProcess } : {}),
      ...(extras?.inferenceTimeoutMs !== undefined
        ? { inferenceTimeoutMs: extras.inferenceTimeoutMs }
        : {}),
      ...(extras?.sessionCreateTimeoutMs !== undefined
        ? { sessionCreateTimeoutMs: extras.sessionCreateTimeoutMs }
        : {})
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

  it("retains 4 warm sessions within budget and evicts only the least recently used session on a 5th model", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu")); // [migan]
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu")); // [migan, span2x]
    await dispatch(makeInpaintMsg(3, "webgpu")); // hit -> [span2x, migan]
    await dispatch(makeEnhanceMsg(4, "span4x", "webgpu")); // [span2x, migan, span4x]
    await dispatch(makeEnhanceMsg(5, "denoise", "webgpu")); // [span2x, migan, span4x, denoise]

    const [miganSession, span2xSession, span4xSession, denoiseSession] = createdSessions;
    expect(span2xSession.release).not.toHaveBeenCalled();
    expect(miganSession.release).not.toHaveBeenCalled();
    expect(span4xSession.release).not.toHaveBeenCalled();
    expect(denoiseSession.release).not.toHaveBeenCalled();

    // 5th distinct model evicts only the least recently used session (span2x).
    await dispatch(makeCutoutMsg(6, "webgpu")); // evicts span2x -> [migan, span4x, denoise, cutout]
    const cutoutSession = createdSessions[4];
    expect(span2xSession.release).toHaveBeenCalledTimes(1);
    expect(miganSession.release).not.toHaveBeenCalled();
    expect(span4xSession.release).not.toHaveBeenCalled();
    expect(denoiseSession.release).not.toHaveBeenCalled();
    expect(cutoutSession.release).not.toHaveBeenCalled();

    // Returning to Restore (MIGAN) is still a warm hit.
    createMock.mockClear();
    await dispatch(makeInpaintMsg(7, "webgpu"));
    expect(createMock).not.toHaveBeenCalled();
  });

  it("calls caches.keys() at most once per worker lifetime and skips repeat verifyIntegrity on subsequent cache hits until clearCache or byteLength change", async () => {
    await loadWorker({ webgpuAvailable: true });
    const cachesKeysMock = vi.fn(async () => ["migan-model-v1", "migan-model-v2"]);
    const cachesDeleteMock = vi.fn(async () => true);
    const cacheStore = new Map<string, Uint8Array>([
      [MIGAN_URL, MODEL_BYTES[MIGAN_URL].slice()],
      [SPAN2X_URL, MODEL_BYTES[SPAN2X_URL].slice()],
      [SPAN4X_URL, MODEL_BYTES[SPAN4X_URL].slice()],
      [DENOISE_URL, MODEL_BYTES[DENOISE_URL].slice()],
      [CUTOUT_MODEL.url, MODEL_BYTES[CUTOUT_MODEL.url].slice()]
    ]);
    const cacheOpenMock = vi.fn(async () => ({
      match: vi.fn(async (url: string) => {
        const bytes = cacheStore.get(url);
        if (!bytes) return undefined;
        return new Response(bytes.slice(), {
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(bytes.byteLength)
          }
        });
      }),
      put: vi.fn(async () => {}),
      delete: vi.fn(async (url: string) => cacheStore.delete(url))
    }));
    vi.stubGlobal("caches", {
      keys: cachesKeysMock,
      delete: cachesDeleteMock,
      open: cacheOpenMock
    });

    // Load 5 models so migan gets evicted from the 4-slot session cache.
    await dispatch(makeInpaintMsg(1, "webgpu"));
    await dispatch(makeEnhanceMsg(2, "span2x", "webgpu"));
    await dispatch(makeEnhanceMsg(3, "span4x", "webgpu"));
    await dispatch(makeEnhanceMsg(4, "denoise", "webgpu"));
    await dispatch(makeCutoutMsg(5, "webgpu"));

    // Legacy cache cleanup ran exactly once across all 5 model loads.
    expect(cachesKeysMock).toHaveBeenCalledTimes(1);
    expect(cachesDeleteMock).toHaveBeenCalledTimes(1);
    expect(cachesDeleteMock).toHaveBeenCalledWith("migan-model-v1");
    expect(digestSpy).toHaveBeenCalledTimes(5);

    // Reloading evicted migan hits Cache API but skips repeat verifyIntegrity() because it was verified in this worker.
    digestSpy.mockClear();
    await dispatch(makeInpaintMsg(6, "webgpu"));
    expect(cachesKeysMock).toHaveBeenCalledTimes(1);
    expect(digestSpy).not.toHaveBeenCalled();

    // Clearing cache for migan invalidates its verified entry, so the next cache hit re-verifies SHA-256.
    await dispatch({ type: "clearCache", requestId: 7, modelKey: "migan" });
    cacheStore.set(MIGAN_URL, MODEL_BYTES[MIGAN_URL].slice());
    await dispatch(makeInpaintMsg(8, "webgpu"));
    expect(digestSpy).toHaveBeenCalledTimes(1);

    // If the cached entry's byteLength changes, verifyIntegrity() must run again even without clearCache.
    digestSpy.mockClear();
    await dispatch(makeEnhanceMsg(9, "span2x", "webgpu"));
    await dispatch(makeEnhanceMsg(10, "span4x", "webgpu"));
    await dispatch(makeEnhanceMsg(11, "denoise", "webgpu"));
    await dispatch(makeCutoutMsg(12, "webgpu"));
    // migan is evicted again; mutate its cached length (still tag=1 so mock digest returns matching hash).
    cacheStore.set(MIGAN_URL, new Uint8Array([1, 0, 1, 2, 99]));
    await dispatch(makeInpaintMsg(13, "webgpu"));
    expect(digestSpy).toHaveBeenCalledTimes(1);
    expect(cachesKeysMock).toHaveBeenCalledTimes(1);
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

  it("falls back to WASM when MI-GAN session.run fails on WebGPU and reports typed error if fallback also fails", async () => {
    await loadWorker({ webgpuAvailable: true });
    await dispatch(makeInpaintMsg(1, "webgpu"));
    const [gpuMigan] = createdSessions;
    gpuMigan.run.mockRejectedValueOnce(new Error("WebGPU buffer allocation failed: out of memory"));

    await dispatch(makeInpaintMsg(2, "webgpu"));
    const resMsg = postedMessages.find(m => m.requestId === 2 && m.type === "result");
    expect(resMsg).toBeDefined();
    expect(createdSessions[1]?.id).toContain("wasm:migan");

    // If WASM fallback also fails, typed inference_error metadata is reported on wasm
    await loadWorker({ webgpuAvailable: true });
    await dispatch(makeInpaintMsg(3, "webgpu"));
    createdSessions[0].run.mockRejectedValueOnce(new Error("WebGPU buffer allocation failed: out of memory"));
    const origCreate = createMock.getMockImplementation()!;
    createMock.mockImplementationOnce(async (bytes, opts) => {
      const sess = await origCreate(bytes, opts);
      sess.run.mockRejectedValueOnce(new Error("WebGPU buffer allocation failed: out of memory"));
      return sess;
    });
    await workerSelf.onmessage!({ data: makeInpaintMsg(4, "webgpu") } as MessageEvent);
    const errorMsg = postedMessages.find(m => m.requestId === 4 && m.type === "error");
    expect(errorMsg).toMatchObject({
      type: "error",
      requestId: 4,
      code: "inference_error",
      operation: "restore",
      modelKey: "migan",
      engine: "wasm"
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

  it("streams tileProgress during lensBlur and cancels cleanly mid-render", async () => {
    await loadWorker({ webgpuAvailable: false });

    const w = 64;
    const h = 48;
    const src = new Uint8ClampedArray(w * h * 4);
    const depth = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        src[idx] = (x * 4) & 255;
        src[idx + 1] = (y * 5) & 255;
        src[idx + 2] = 180;
        src[idx + 3] = 255;
        depth[y * w + x] = x < 32 ? 0.1 : 0.9;
      }
    }

    // Complete run emits multiple tileProgress events and a final result
    await workerSelf.onmessage!({
      data: {
        type: "lensBlur",
        requestId: 601,
        width: w,
        height: h,
        imageRgba: src.slice().buffer,
        depthMap: depth.slice().buffer,
        depthWidth: w,
        depthHeight: h,
        aperturePct: 80,
        focusDepthPct: 10,
        focusRangePct: 15,
        bokehBoostPct: 40,
        rowsPerChunk: 12
      }
    } as MessageEvent);

    const progressMsgs = postedMessages.filter(m => m.requestId === 601 && m.type === "tileProgress");
    expect(progressMsgs.length).toBeGreaterThanOrEqual(4);
    expect(progressMsgs[progressMsgs.length - 1]).toMatchObject({ current: h, total: h });
    const resultMsg = postedMessages.find(m => m.requestId === 601 && m.type === "result");
    expect(resultMsg).toBeDefined();
    expect(resultMsg?.width).toBe(w);
    expect(resultMsg?.height).toBe(h);

    // Mid-render cancel stops without posting a result
    let cancelledOnce = false;
    workerSelf.postMessage.mockImplementation((msg: Record<string, unknown>) => {
      postedMessages.push(msg);
      if (msg.type === "tileProgress" && msg.requestId === 602 && !cancelledOnce) {
        cancelledOnce = true;
        void workerSelf.onmessage!({ data: { type: "cancel", requestId: 602 } } as MessageEvent);
      }
    });

    await workerSelf.onmessage!({
      data: {
        type: "lensBlur",
        requestId: 602,
        width: w,
        height: h,
        imageRgba: src.slice().buffer,
        depthMap: depth.slice().buffer,
        depthWidth: w,
        depthHeight: h,
        aperturePct: 80,
        focusDepthPct: 10,
        focusRangePct: 15,
        bokehBoostPct: 40,
        rowsPerChunk: 8
      }
    } as MessageEvent);

    expect(postedMessages.some(m => m.requestId === 602 && m.type === "tileProgress")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 602 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 602 && m.type === "result")).toBe(false);
  });

  it("handles heal requests on CPU without loading ONNX sessions", async () => {
    await loadWorker({ webgpuAvailable: true });
    const w = 24;
    const h = 24;
    const target = new Uint8ClampedArray(w * h * 4);
    const source = new Uint8ClampedArray(w * h * 4);
    const maskAlpha = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      target[i * 4] = 200;
      target[i * 4 + 1] = 190;
      target[i * 4 + 2] = 180;
      target[i * 4 + 3] = 255;

      source[i * 4] = 90;
      source[i * 4 + 1] = 90;
      source[i * 4 + 2] = 90;
      source[i * 4 + 3] = 255;
    }
    for (let y = 8; y <= 16; y++) {
      for (let x = 8; x <= 16; x++) {
        const off = (y * w + x) * 4;
        target[off] = 30;
        target[off + 1] = 30;
        target[off + 2] = 30;
        maskAlpha[y * w + x] = 255;
      }
    }

    await workerSelf.onmessage!({
      data: {
        type: "heal",
        requestId: 30,
        width: w,
        height: h,
        blendMode: "normal",
        targetRgba: target.buffer,
        sourceRgba: source.buffer,
        maskAlpha: maskAlpha.buffer,
        maxIterations: 200
      }
    } as MessageEvent);

    const resultMsg = postedMessages.find(m => m.requestId === 30 && m.type === "result");
    expect(resultMsg).toBeDefined();
    expect(createMock).not.toHaveBeenCalled();
    const outRgba = new Uint8ClampedArray(resultMsg!.rgba as ArrayBuffer);
    const centerOff = (12 * w + 12) * 4;
    expect(outRgba[centerOff]).toBeGreaterThan(165);
    expect(outRgba[centerOff + 3]).toBe(255);
  });

  it("cancels chunked handleHeal cooperatively mid-solve and preserves warm sessions", async () => {
    await loadWorker({ webgpuAvailable: true });

    await dispatch(makeInpaintMsg(1, "webgpu"));
    const [miganSession] = createdSessions;
    cacheMatchMock.mockClear();
    digestSpy.mockClear();
    createMock.mockClear();

    const w = 64;
    const h = 64;
    const target = new Uint8ClampedArray(w * h * 4);
    const source = new Uint8ClampedArray(w * h * 4);
    const maskAlpha = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      target[i * 4] = 210;
      target[i * 4 + 1] = 195;
      target[i * 4 + 2] = 180;
      target[i * 4 + 3] = 255;

      source[i * 4] = 75;
      source[i * 4 + 1] = 85;
      source[i * 4 + 2] = 95;
      source[i * 4 + 3] = 255;
    }
    for (let y = 8; y < h - 8; y++) {
      for (let x = 8; x < w - 8; x++) {
        const off = (y * w + x) * 4;
        target[off] = 25;
        target[off + 1] = 25;
        target[off + 2] = 25;
        maskAlpha[y * w + x] = 255;
      }
    }

    let cancelledOnce = false;
    const healPromise = workerSelf.onmessage!({
      data: {
        type: "heal",
        requestId: 31,
        width: w,
        height: h,
        blendMode: "normal",
        targetRgba: target.buffer,
        sourceRgba: source.buffer,
        maskAlpha: maskAlpha.buffer,
        maxIterations: 320
      }
    } as MessageEvent);

    // Queue cancel on the next macrotask turn so it runs between yielded SOR chunks
    await new Promise<void>(resolve => {
      setTimeout(() => {
        if (!cancelledOnce) {
          cancelledOnce = true;
          void workerSelf.onmessage!({ data: { type: "cancel", requestId: 31 } } as MessageEvent);
        }
        resolve();
      }, 0);
    });

    await healPromise;

    expect(postedMessages.some(m => m.requestId === 31 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 31 && m.type === "result")).toBe(false);

    // Warm MIGAN session is still cached.
    await dispatch(makeInpaintMsg(32, "webgpu"));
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

  it("reports modelKey='faceDetect' and resolved engine when YuNet detection fails", async () => {
    await loadWorker({ webgpuAvailable: false, detectFace: true });
    createMock.mockImplementationOnce(async () => {
      throw new Error("HTTP 503");
    });

    await workerSelf.onmessage!({ data: makeFaceRestoreMsg(13, "webgpu") } as MessageEvent);

    const errorMsg = postedMessages.find(m => m.requestId === 13 && m.type === "error");
    expect(errorMsg).toBeDefined();
    expect(errorMsg?.code).toBe("network_error");
    expect(errorMsg?.operation).toBe("enhance");
    expect(errorMsg?.modelKey).toBe("faceDetect");
    expect(errorMsg?.engine).toBe("webgpu");
  });

  it("reports modelKey='faceRestore' and resolved engine='wasm' when CodeFormer fails after WebGPU fallback", async () => {
    await loadWorker({ webgpuAvailable: false, detectFace: true });
    const originalImpl = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, sessionOpts?: { executionProviders?: string[] }) => {
      if (bytes[0] === 6) {
        throw new Error("Integrity check failed for CodeFormer Face Restorer (SHA-256 mismatch)");
      }
      return originalImpl(bytes, sessionOpts);
    });

    await workerSelf.onmessage!({ data: makeFaceRestoreMsg(14, "webgpu") } as MessageEvent);

    const errorMsg = postedMessages.find(m => m.requestId === 14 && m.type === "error");
    expect(errorMsg).toBeDefined();
    expect(errorMsg?.code).toBe("integrity_mismatch");
    expect(errorMsg?.operation).toBe("enhance");
    expect(errorMsg?.modelKey).toBe("faceRestore");
    expect(errorMsg?.engine).toBe("wasm");
  });

  it("caches SlimSAM image embeddings by imageVersion and decodes include/exclude refinements without re-encoding", async () => {
    await loadWorker({ webgpuAvailable: true });
    const w = 128;
    const h = 128;

    await dispatch({
      type: "segmentEncode",
      requestId: 101,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 1,
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer
    });

    const encMsg1 = postedMessages.find(m => m.requestId === 101 && m.type === "segmentEncoded");
    expect(encMsg1).toBeDefined();
    expect(encMsg1!.cached).toBe(false);
    const encSession = createdSessions.find(s => s.id.includes("samEncoder"))!;
    expect(encSession.run).toHaveBeenCalledTimes(1);

    // Repeating segmentEncode for the same imageVersion must reuse cached embedding without running encoder
    await dispatch({
      type: "segmentEncode",
      requestId: 102,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 1,
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer
    });
    const encMsg2 = postedMessages.find(m => m.requestId === 102 && m.type === "segmentEncoded");
    expect(encMsg2!.cached).toBe(true);
    expect(encSession.run).toHaveBeenCalledTimes(1);

    // Decode with a positive include point
    await dispatch({
      type: "segmentDecode",
      requestId: 103,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 1,
      points: [{ x: 64, y: 64, label: 1 }]
    });
    const decMsg1 = postedMessages.find(m => m.requestId === 103 && m.type === "segmentDecoded");
    expect(decMsg1).toBeDefined();
    const patch1 = decMsg1!.patch as { rect: { x: number; y: number; w: number; h: number }; data: ArrayBuffer };
    expect(patch1.rect.h).toBeGreaterThan(40);
    expect(encSession.run).toHaveBeenCalledTimes(1);

    // Refine with a negative exclude point — still uses cached embedding without re-encoding
    await dispatch({
      type: "segmentDecode",
      requestId: 104,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 1,
      points: [
        { x: 64, y: 64, label: 1 },
        { x: 64, y: 100, label: 0 }
      ]
    });
    const decMsg2 = postedMessages.find(m => m.requestId === 104 && m.type === "segmentDecoded");
    const patch2 = decMsg2!.patch as { rect: { x: number; y: number; w: number; h: number }; data: ArrayBuffer };
    expect(patch2.rect.h).toBeLessThan(patch1.rect.h);
    expect(encSession.run).toHaveBeenCalledTimes(1);

    // Clearing embedding invalidates cached tensors and causes stale decode to fail cleanly
    await dispatch({ type: "clearSegmentEmbedding", requestId: 105 });
    expect(postedMessages.some(m => m.requestId === 105 && m.type === "segmentEmbeddingCleared")).toBe(true);

    await workerSelf.onmessage!({
      data: {
        type: "segmentDecode",
        requestId: 106,
        ortPath: "https://example.test/ort/",
        engine: "webgpu",
        imageVersion: 1,
        points: [{ x: 64, y: 64, label: 1 }]
      }
    } as MessageEvent);
    expect(postedMessages.some(m => m.requestId === 106 && m.type === "error")).toBe(true);
  });

  it("decodes hover previews at native mask resolution and materializes exact full-resolution masks from cached logits without re-running ONNX", async () => {
    await loadWorker({ webgpuAvailable: true });
    const w = 1024;
    const h = 512;

    await dispatch({
      type: "segmentEncode",
      requestId: 150,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 7,
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer
    });

    // Hover preview decode capped at 256px longest edge
    await dispatch({
      type: "segmentDecode",
      requestId: 151,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 7,
      points: [{ x: 512, y: 256, label: 1 }],
      previewMode: true,
      maxDecodeDim: 256
    });

    const previewMsg = postedMessages.find(m => m.requestId === 151 && m.type === "segmentDecoded");
    expect(previewMsg).toBeDefined();
    expect(previewMsg!.isPreview).toBe(true);
    const previewPatch = previewMsg!.patch as { rect: { x: number; y: number; w: number; h: number }; data: ArrayBuffer };
    const destRect = previewMsg!.destRect as { x: number; y: number; w: number; h: number };
    expect(previewPatch).not.toBeNull();
    expect(previewPatch.rect.w).toBeLessThanOrEqual(256);
    expect(previewPatch.rect.h).toBeLessThanOrEqual(128);
    expect(destRect.w).toBeGreaterThan(previewPatch.rect.w);

    const decSession = createdSessions.find(s => s.id.includes("samDecoder"))!;
    expect(decSession.run).toHaveBeenCalledTimes(1);

    // Materialize full resolution from cached logit plane — must NOT re-run ONNX decoder
    await dispatch({
      type: "segmentMaterialize",
      requestId: 152,
      imageVersion: 7,
      decodeId: previewMsg!.decodeId
    });
    const matMsg = postedMessages.find(m => m.requestId === 152 && m.type === "segmentDecoded");
    expect(matMsg).toBeDefined();
    expect(matMsg!.isPreview).toBe(false);
    expect(decSession.run).toHaveBeenCalledTimes(1);

    const matPatch = matMsg!.patch as { rect: { x: number; y: number; w: number; h: number }; data: ArrayBuffer };
    expect(matPatch).not.toBeNull();

    // Verify bit-for-bit parity with direct full-resolution segmentDecode
    await dispatch({
      type: "segmentDecode",
      requestId: 153,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 7,
      points: [{ x: 512, y: 256, label: 1 }]
    });
    const fullMsg = postedMessages.find(m => m.requestId === 153 && m.type === "segmentDecoded");
    expect(fullMsg).toBeDefined();
    expect(fullMsg!.isPreview).toBe(false);
    expect(decSession.run).toHaveBeenCalledTimes(2);

    const fullPatch = fullMsg!.patch as { rect: { x: number; y: number; w: number; h: number }; data: ArrayBuffer };
    expect(matPatch.rect).toEqual(fullPatch.rect);
    expect(new Uint8Array(matPatch.data)).toEqual(new Uint8Array(fullPatch.data));

    // Clearing embedding also disposes cached logit plane
    await dispatch({ type: "clearSegmentEmbedding", requestId: 154 });
    await workerSelf.onmessage!({
      data: {
        type: "segmentMaterialize",
        requestId: 155,
        imageVersion: 7,
        decodeId: fullMsg!.decodeId
      }
    } as MessageEvent);
    expect(postedMessages.some(m => m.requestId === 155 && m.type === "error")).toBe(true);
  });

  it("disposes ONNX tensors cleanly when an in-flight segmentEncode is cancelled", async () => {
    await loadWorker({ webgpuAvailable: true });
    const w = 64;
    const h = 64;

    // Warm up encoder session so we can intercept run()
    await dispatch({
      type: "segmentEncode",
      requestId: 200,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      imageVersion: 1,
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer
    });

    const encSession = createdSessions.find(s => s.id.includes("samEncoder"))!;
    const embDispose = vi.fn();
    const posDispose = vi.fn();
    let resolveStarted!: () => void;
    const started = new Promise<void>(r => { resolveStarted = r; });
    let releaseRun!: () => void;
    const gate = new Promise<void>(r => { releaseRun = r; });

    encSession.run.mockImplementationOnce(async () => {
      resolveStarted();
      await gate;
      return {
        image_embeddings: { type: "float32", dims: [1, 256, 64, 64], data: new Float32Array(1), dispose: embDispose },
        image_positional_embeddings: { type: "float32", dims: [1, 256, 64, 64], data: new Float32Array(1), dispose: posDispose }
      };
    });

    const encodePromise = workerSelf.onmessage!({
      data: {
        type: "segmentEncode",
        requestId: 201,
        ortPath: "https://example.test/ort/",
        engine: "webgpu",
        imageVersion: 2,
        width: w,
        height: h,
        imageRgba: new Uint8ClampedArray(w * h * 4).buffer
      }
    } as MessageEvent);

    await started;
    await workerSelf.onmessage!({ data: { type: "cancel", requestId: 201 } } as MessageEvent);
    releaseRun();
    await encodePromise;

    expect(postedMessages.some(m => m.requestId === 201 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 201 && m.type === "segmentEncoded")).toBe(false);
    expect(embDispose).toHaveBeenCalledTimes(1);
    expect(posDispose).toHaveBeenCalledTimes(1);
  });

  it("enforces MAX_OUTPUT_PIXELS memory guard in segmentEncode", async () => {
    await loadWorker({ webgpuAvailable: false });
    await workerSelf.onmessage!({
      data: {
        type: "segmentEncode",
        requestId: 202,
        ortPath: "https://example.test/ort/",
        engine: "wasm",
        imageVersion: 3,
        width: 10000,
        height: 10000,
        imageRgba: new ArrayBuffer(0)
      }
    } as MessageEvent);
    const errMsg = postedMessages.find(m => m.requestId === 202 && m.type === "error");
    expect(errMsg).toBeDefined();
    expect(errMsg!.code).toBe("memory_guard");
  });

  it("falls back from WebGPU to WASM at execution time in handleEnhance, refreshes I/O names, and keeps WASM across remaining tiles", async () => {
    await loadWorker({ webgpuAvailable: true });

    const defaultCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      const session = await defaultCreate(bytes, opts);
      if (session.id.startsWith("webgpu:denoise")) {
        session.run.mockRejectedValueOnce(new Error("WebGPU shader dispatch failed"));
      } else if (session.id.startsWith("wasm:denoise")) {
        session.inputNames = ["wasm_in"];
        session.outputNames = ["wasm_out"];
        session.run.mockImplementation(async (feeds: Record<string, { dims: number[]; type: string }>) => {
          const input = feeds.wasm_in;
          expect(input).toBeDefined();
          const [, , h, w] = input.dims;
          return {
            wasm_out: {
              type: "float32",
              dims: [1, 3, h, w],
              data: new Float32Array(3 * h * w).fill(0.5),
              dispose: vi.fn()
            }
          };
        });
      }
      return session;
    });

    // 400x400 with denoise (tile=384) produces 2x2 = 4 tiles
    const w = 400;
    const h = 400;
    await dispatch({
      type: "enhance",
      requestId: 200,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      modelKey: "denoise",
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer
    });

    const fallbackStatus = postedMessages.find(
      m =>
        m.requestId === 200 &&
        m.type === "status" &&
        m.message === "WebGPU execution failed (WebGPU shader dispatch failed); falling back to WASM…"
    );
    expect(fallbackStatus).toBeDefined();
    expect(createdSessions).toHaveLength(2);
    expect(createdSessions[0].id).toContain("webgpu:denoise");
    expect(createdSessions[1].id).toContain("wasm:denoise");
    expect(createdSessions[0].run).toHaveBeenCalledTimes(1);
    expect(createdSessions[1].run).toHaveBeenCalledTimes(4);

    const tileProgressMsgs = postedMessages.filter(m => m.requestId === 200 && m.type === "tileProgress");
    expect(tileProgressMsgs).toHaveLength(4);
    expect(String(tileProgressMsgs[0].message)).toContain("WEBGPU");
    expect(String(tileProgressMsgs[1].message)).toContain("WASM");
    expect(String(tileProgressMsgs[2].message)).toContain("WASM");
    expect(String(tileProgressMsgs[3].message)).toContain("WASM");

    const result = postedMessages.find(m => m.requestId === 200 && m.type === "result");
    expect(result).toBeDefined();
    expect(result?.width).toBe(w);
    expect(result?.height).toBe(h);
  });

  it("falls back from WebGPU to WASM during handleFaceRestore Stage 1 and propagates wasm engine to Stage 2", async () => {
    await loadWorker({ webgpuAvailable: true, detectFace: true });

    const defaultCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      const session = await defaultCreate(bytes, opts);
      if (session.id.startsWith("webgpu:faceDetect")) {
        session.run.mockRejectedValueOnce(new Error("WebGPU detect kernel failed"));
      }
      return session;
    });

    await dispatch(makeFaceRestoreMsg(201, "webgpu"));

    const fallbackStatus = postedMessages.find(
      m =>
        m.requestId === 201 &&
        m.type === "status" &&
        m.message === "WebGPU face detection failed (WebGPU detect kernel failed); falling back to WASM…"
    );
    expect(fallbackStatus).toBeDefined();
    expect(createdSessions).toHaveLength(3);
    expect(createdSessions[0].id).toContain("webgpu:faceDetect");
    expect(createdSessions[1].id).toContain("wasm:faceDetect");
    expect(createdSessions[2].id).toContain("wasm:faceRestore");

    const result = postedMessages.find(m => m.requestId === 201 && m.type === "result");
    expect(result).toBeDefined();
    expect(result?.facesDetected).toBe(1);
  });

  it("falls back from WebGPU to WASM during handleFaceRestore Stage 2 and completes restoration", async () => {
    await loadWorker({ webgpuAvailable: true, detectFace: true });

    const defaultCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      const session = await defaultCreate(bytes, opts);
      if (session.id.startsWith("webgpu:faceRestore")) {
        session.run.mockRejectedValueOnce(new Error("WebGPU restore kernel failed"));
      }
      return session;
    });

    await dispatch(makeFaceRestoreMsg(202, "webgpu", { fidelityPct: 70, blendPct: 100 }));

    const fallbackStatus = postedMessages.find(
      m =>
        m.requestId === 202 &&
        m.type === "status" &&
        m.message === "WebGPU face restoration failed (WebGPU restore kernel failed); falling back to WASM…"
    );
    expect(fallbackStatus).toBeDefined();
    expect(createdSessions).toHaveLength(3);
    expect(createdSessions[0].id).toContain("webgpu:faceDetect");
    expect(createdSessions[1].id).toContain("webgpu:faceRestore");
    expect(createdSessions[2].id).toContain("wasm:faceRestore");
    expect(createdSessions[2].run).toHaveBeenCalledTimes(1);

    const result = postedMessages.find(m => m.requestId === 202 && m.type === "result");
    expect(result).toBeDefined();
    expect(result?.facesDetected).toBe(1);
    const out = new Uint8ClampedArray(result!.rgba as ArrayBuffer);
    const center = (32 * 64 + 32) * 4;
    expect(out[center]).toBeGreaterThan(40);
  });

  it("falls back from WebGPU to WASM at execution time in handleCutout", async () => {
    await loadWorker({ webgpuAvailable: true });

    const defaultCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      const session = await defaultCreate(bytes, opts);
      if (session.id.startsWith("webgpu:cutout")) {
        session.run.mockRejectedValueOnce(new Error("WebGPU cutout kernel failed"));
      }
      return session;
    });

    await dispatch(makeCutoutMsg(203, "webgpu"));

    const fallbackStatus = postedMessages.find(
      m =>
        m.requestId === 203 &&
        m.type === "status" &&
        m.message === "WebGPU execution failed (WebGPU cutout kernel failed); falling back to WASM…"
    );
    expect(fallbackStatus).toBeDefined();
    expect(createdSessions).toHaveLength(2);
    expect(createdSessions[0].id).toContain("webgpu:cutout");
    expect(createdSessions[1].id).toContain("wasm:cutout");

    const result = postedMessages.find(m => m.requestId === 203 && m.type === "cutoutResult");
    expect(result).toBeDefined();
    expect(result?.engine).toBe("wasm");
    expect(result?.width).toBe(8);
    expect(result?.height).toBe(8);
  });

  it("skips WASM fallback and rethrows timeout error in handleCutout", async () => {
    await loadWorker({ webgpuAvailable: true });

    const defaultCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      const session = await defaultCreate(bytes, opts);
      if (session.id.startsWith("webgpu:cutout")) {
        session.run.mockImplementation(() => new Promise(() => {}));
      }
      return session;
    });

    await workerSelf.onmessage!({
      data: makeCutoutMsg(204, "webgpu", { inferenceTimeoutMs: 30 })
    } as MessageEvent);

    const fallbackStatus = postedMessages.find(
      m => m.requestId === 204 && m.type === "status" && String(m.message).includes("falling back to WASM")
    );
    expect(fallbackStatus).toBeUndefined();
    expect(createdSessions).toHaveLength(1);
    expect(createdSessions[0].id).toContain("webgpu:cutout");

    const errMsg = postedMessages.find(m => m.requestId === 204 && m.type === "error");
    expect(errMsg).toMatchObject({
      type: "error",
      requestId: 204,
      code: "download_timeout",
      operation: "cutout",
      modelKey: "cutout",
      engine: "webgpu"
    });
  });

  it("skips WASM fallback when handleCutout is cancelled in flight", async () => {
    await loadWorker({ webgpuAvailable: true });

    // Case 1: session.run resolves after cancel -> WorkerCancelledError thrown inside runInference
    let resolveStarted1!: () => void;
    const started1 = new Promise<void>(r => {
      resolveStarted1 = r;
    });
    let releaseRun1!: () => void;
    const gate1 = new Promise<void>(r => {
      releaseRun1 = r;
    });

    const defaultCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      const session = await defaultCreate(bytes, opts);
      if (session.id.startsWith("webgpu:cutout")) {
        const defaultRun = session.run.getMockImplementation()!;
        session.run.mockImplementationOnce(async (feeds: Record<string, { dims: number[]; type: string }>) => {
          resolveStarted1();
          await gate1;
          return defaultRun(feeds);
        });
      }
      return session;
    });

    const promise1 = workerSelf.onmessage!({ data: makeCutoutMsg(205, "webgpu") } as MessageEvent);
    await started1;
    await workerSelf.onmessage!({ data: { type: "cancel", requestId: 205 } } as MessageEvent);
    releaseRun1();
    await promise1;

    expect(
      postedMessages.some(
        m => m.requestId === 205 && m.type === "status" && String(m.message).includes("falling back to WASM")
      )
    ).toBe(false);
    expect(createdSessions).toHaveLength(1);
    expect(postedMessages.some(m => m.requestId === 205 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 205 && m.type === "cutoutResult")).toBe(false);
    expect(postedMessages.some(m => m.requestId === 205 && m.type === "error")).toBe(false);

    // Case 2: session.run rejects with a WebGPU error after cancel -> isCancelled(requestId) skips fallback
    let resolveStarted2!: () => void;
    const started2 = new Promise<void>(r => {
      resolveStarted2 = r;
    });
    let releaseRun2!: () => void;
    const gate2 = new Promise<void>(r => {
      releaseRun2 = r;
    });

    createdSessions[0].run.mockImplementationOnce(async () => {
      resolveStarted2();
      await gate2;
      throw new Error("WebGPU device lost after cancel");
    });

    const promise2 = workerSelf.onmessage!({ data: makeCutoutMsg(206, "webgpu") } as MessageEvent);
    await started2;
    await workerSelf.onmessage!({ data: { type: "cancel", requestId: 206 } } as MessageEvent);
    releaseRun2();
    await promise2;

    expect(
      postedMessages.some(
        m => m.requestId === 206 && m.type === "status" && String(m.message).includes("falling back to WASM")
      )
    ).toBe(false);
    expect(createdSessions).toHaveLength(1);
    expect(postedMessages.some(m => m.requestId === 206 && m.type === "cancelled")).toBe(true);
    expect(postedMessages.some(m => m.requestId === 206 && m.type === "cutoutResult")).toBe(false);
    expect(postedMessages.some(m => m.requestId === 206 && m.type === "error")).toBe(false);
  });

  it("keeps handleCutout backward-compatible without postProcess and transfers alpha buffer", async () => {
    await loadWorker({ webgpuAvailable: false });

    await dispatch(makeCutoutMsg(207, "wasm"));

    const resultCall = workerSelf.postMessage.mock.calls.find(
      ([msg]) => msg.requestId === 207 && msg.type === "cutoutResult"
    );
    expect(resultCall).toBeDefined();
    const [resultMsg, transferOpts] = resultCall!;
    expect(resultMsg.alpha).toBeInstanceOf(ArrayBuffer);
    expect(resultMsg.rgba).toBeUndefined();
    expect(resultMsg.width).toBe(8);
    expect(resultMsg.height).toBe(8);
    expect(resultMsg.engine).toBe("wasm");
    expect(transferOpts).toEqual({ transfer: [resultMsg.alpha] });
  });

  it("runs cutout post-processing inside handleCutout with bit-for-bit RGBA parity and transferable output", async () => {
    const cutoutUtils = await import("../utils/cutout");
    await loadWorker({ webgpuAvailable: false });

    const w = 16;
    const h = 16;
    // Build a deterministic 16x16 synthetic image with foreground (warm red) and background (cool blue)
    const srcPixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const inSubject = x >= 5 && x <= 10 && y >= 5 && y <= 10;
        const onEdge = !inSubject && x >= 4 && x <= 11 && y >= 4 && y <= 11;
        srcPixels[idx] = inSubject ? 220 : onEdge ? 140 : 30;
        srcPixels[idx + 1] = inSubject ? 70 : onEdge ? 110 : 80;
        srcPixels[idx + 2] = inSubject ? 50 : onEdge ? 160 : 210;
        srcPixels[idx + 3] = 255;
      }
    }

    // Build a deterministic 16x16 float32 matte with soft transition around the subject
    const rawMatte = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x >= 5 && x <= 10 && y >= 5 && y <= 10) {
          rawMatte[y * w + x] = 0.98;
        } else if (x >= 4 && x <= 11 && y >= 4 && y <= 11) {
          rawMatte[y * w + x] = 0.52;
        } else {
          rawMatte[y * w + x] = 0.04;
        }
      }
    }

    const defaultCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes: Uint8Array, opts?: { executionProviders?: string[] }) => {
      const session = await defaultCreate(bytes, opts);
      if (session.id.includes("cutout")) {
        session.run.mockImplementation(async () => ({
          output: {
            type: "float32",
            dims: [1, 1, h, w],
            data: new Float32Array(rawMatte),
            dispose: vi.fn()
          }
        }));
      }
      return session;
    });

    const recipes: Array<{ name: string; postProcess: import("../utils/cutout").CutoutPostProcessOptions }> = [
      {
        name: "default",
        postProcess: { threshold: 50, feather: 1 }
      },
      {
        name: "edge-shifted",
        postProcess: { threshold: 50, feather: 0, shiftEdge: 2 }
      },
      {
        name: "decontaminated",
        postProcess: { threshold: 50, feather: 1, shiftEdge: 1, decontaminate: 85 }
      },
      {
        name: "outlined",
        postProcess: {
          threshold: 50,
          feather: 0,
          outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
        }
      },
      {
        name: "trimmed",
        postProcess: {
          threshold: 50,
          feather: 0,
          outline: { enabled: true, width: 2, color: "#22aaee", opacity: 100 },
          trimToSubject: { enabled: true, padding: 2 }
        }
      }
    ];

    const fullAlphaRef = cutoutUtils.resizeAlphaFloat32ToUint8(rawMatte, w, h, w, h);

    for (let i = 0; i < recipes.length; i++) {
      const { postProcess } = recipes[i];
      const reqId = 220 + i;

      await dispatch(
        makeCutoutMsg(reqId, "wasm", {
          width: w,
          height: h,
          imageRgba: srcPixels.buffer.slice(0),
          postProcess
        })
      );

      const resultCall = workerSelf.postMessage.mock.calls.find(
        ([msg]) => msg.requestId === reqId && msg.type === "cutoutResult"
      );
      expect(resultCall).toBeDefined();
      const [resultMsg, transferOpts] = resultCall!;
      expect(resultMsg.rgba).toBeInstanceOf(ArrayBuffer);
      expect(resultMsg.alpha).toBeUndefined();
      expect(transferOpts).toEqual({ transfer: [resultMsg.rgba] });

      // Compute reference output via main-thread cutout.ts helpers
      const refined = cutoutUtils.refineAlphaMatte(
        fullAlphaRef,
        w,
        h,
        postProcess.threshold,
        postProcess.feather,
        undefined,
        postProcess.shiftEdge ?? 0
      );
      const fg =
        (postProcess.decontaminate ?? 0) > 0
          ? cutoutUtils.decontaminateForegroundRgba(srcPixels, refined, w, h, postProcess.decontaminate!)
          : srcPixels;
      const outlineActive = Boolean(
        postProcess.outline &&
          postProcess.outline.enabled &&
          postProcess.outline.width > 0 &&
          postProcess.outline.opacity > 0
      );
      const trimActive = Boolean(postProcess.trimToSubject && postProcess.trimToSubject.enabled);

      let expectedRgba: Uint8ClampedArray;
      let expectedW = w;
      let expectedH = h;
      if (outlineActive || trimActive) {
        const composited = cutoutUtils.compositeCutoutResult(fg, refined, w, h, {
          backdrop: { mode: "transparent" },
          outline: outlineActive ? postProcess.outline : undefined,
          trim: trimActive ? postProcess.trimToSubject : undefined
        });
        expectedRgba = composited.rgba;
        expectedW = composited.width;
        expectedH = composited.height;
      } else {
        expectedRgba = cutoutUtils.applyAlphaMatteToRgba(fg, refined);
      }

      expect(resultMsg.width).toBe(expectedW);
      expect(resultMsg.height).toBe(expectedH);
      expect(Array.from(new Uint8ClampedArray(resultMsg.rgba as ArrayBuffer))).toEqual(
        Array.from(expectedRgba)
      );
    }
  });

  it("aborts handleCutout cleanly between post-processing stages when cancelled", async () => {
    const actualCutout = await vi.importActual<typeof import("../utils/cutout")>("../utils/cutout");
    let cancelOnStage: "afterRefine" | "afterDecontaminate" = "afterRefine";
    let activeReqId = 0;

    const refineSpy = vi.fn((...args: Parameters<typeof actualCutout.refineAlphaMatte>) => {
      const res = actualCutout.refineAlphaMatte(...args);
      if (cancelOnStage === "afterRefine") {
        void workerSelf.onmessage!({ data: { type: "cancel", requestId: activeReqId } } as MessageEvent);
      }
      return res;
    });
    const decontaminateSpy = vi.fn(
      (...args: Parameters<typeof actualCutout.decontaminateForegroundRgba>) => {
        const res = actualCutout.decontaminateForegroundRgba(...args);
        if (cancelOnStage === "afterDecontaminate") {
          void workerSelf.onmessage!({ data: { type: "cancel", requestId: activeReqId } } as MessageEvent);
        }
        return res;
      }
    );
    const compositeSpy = vi.fn((...args: Parameters<typeof actualCutout.compositeCutoutResult>) =>
      actualCutout.compositeCutoutResult(...args)
    );
    const applyAlphaSpy = vi.fn((...args: Parameters<typeof actualCutout.applyAlphaMatteToRgba>) =>
      actualCutout.applyAlphaMatteToRgba(...args)
    );

    vi.doMock("../utils/cutout", () => ({
      ...actualCutout,
      refineAlphaMatte: refineSpy,
      decontaminateForegroundRgba: decontaminateSpy,
      compositeCutoutResult: compositeSpy,
      applyAlphaMatteToRgba: applyAlphaSpy
    }));

    try {
      await loadWorker({ webgpuAvailable: false });

      // Stage 1: Cancel immediately after refineAlphaMatte -> skips decontamination and compositing
      activeReqId = 230;
      cancelOnStage = "afterRefine";
      await workerSelf.onmessage!({
        data: makeCutoutMsg(activeReqId, "wasm", {
          postProcess: {
            threshold: 50,
            feather: 1,
            decontaminate: 80,
            outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
          }
        })
      } as MessageEvent);

      expect(refineSpy).toHaveBeenCalledTimes(1);
      expect(decontaminateSpy).not.toHaveBeenCalled();
      expect(compositeSpy).not.toHaveBeenCalled();
      expect(applyAlphaSpy).not.toHaveBeenCalled();
      expect(postedMessages.some(m => m.requestId === 230 && m.type === "cancelled")).toBe(true);
      expect(postedMessages.some(m => m.requestId === 230 && m.type === "cutoutResult")).toBe(false);

      // Stage 2: Cancel immediately after decontaminateForegroundRgba -> skips compositing
      refineSpy.mockClear();
      decontaminateSpy.mockClear();
      compositeSpy.mockClear();
      applyAlphaSpy.mockClear();

      activeReqId = 231;
      cancelOnStage = "afterDecontaminate";
      await workerSelf.onmessage!({
        data: makeCutoutMsg(activeReqId, "wasm", {
          postProcess: {
            threshold: 50,
            feather: 1,
            decontaminate: 80,
            outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
          }
        })
      } as MessageEvent);

      expect(refineSpy).toHaveBeenCalledTimes(1);
      expect(decontaminateSpy).toHaveBeenCalledTimes(1);
      expect(compositeSpy).not.toHaveBeenCalled();
      expect(applyAlphaSpy).not.toHaveBeenCalled();
      expect(postedMessages.some(m => m.requestId === 231 && m.type === "cancelled")).toBe(true);
      expect(postedMessages.some(m => m.requestId === 231 && m.type === "cutoutResult")).toBe(false);
    } finally {
      vi.doUnmock("../utils/cutout");
    }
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

  it("rejects in-flight request before unblocking face task and acknowledges WorkerRequestController cancel with zero worker terminations and 2 warm sessions", async () => {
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

    const events: string[] = [];
    let face1Released = false;
    expect(controller.cancel("User cancelled")).toBe(true);
    await expect(inFlight).rejects.toBeInstanceOf(RequestCancelledError);
    expect(face1Released).toBe(false);
    events.push("inFlight:rejected");

    face1Released = true;
    events.push("releaseFace1:called");
    releaseFace1();
    await cancelAcked;
    events.push("cancel:acked");

    expect(events).toEqual(["inFlight:rejected", "releaseFace1:called", "cancel:acked"]);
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

  function makeColorizeMsg(
    requestId: number,
    engine: "webgpu" | "wasm" = "webgpu",
    extras?: {
      width?: number;
      height?: number;
      saturationPct?: number;
      blendPct?: number;
      maskRgba?: ArrayBuffer;
      inferenceTimeoutMs?: number;
      sessionCreateTimeoutMs?: number;
    }
  ) {
    const w = extras?.width ?? 12;
    const h = extras?.height ?? 8;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 128;
      rgba[i * 4 + 1] = 128;
      rgba[i * 4 + 2] = 128;
      rgba[i * 4 + 3] = 210;
    }
    return {
      type: "colorize" as const,
      requestId,
      ortPath: "https://example.test/ort/",
      engine,
      width: w,
      height: h,
      saturationPct: extras?.saturationPct ?? 100,
      blendPct: extras?.blendPct ?? 100,
      imageRgba: rgba.buffer,
      maskRgba: extras?.maskRgba,
      sessionCreateTimeoutMs: extras?.sessionCreateTimeoutMs,
      inferenceTimeoutMs: extras?.inferenceTimeoutMs
    };
  }

  it("runs handleColorize locally, preserves native dimensions and alpha, honors mask/blend, and disposes tensors", async () => {
    await loadWorker({ webgpuAvailable: true });
    const w = 12;
    const h = 8;
    const mask = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const val = i < w * h / 2 ? 0 : 255; // top half masked in, bottom half preserved
      mask[i * 4] = val;
      mask[i * 4 + 1] = val;
      mask[i * 4 + 2] = val;
      mask[i * 4 + 3] = 255;
    }

    await workerSelf.onmessage!({
      data: makeColorizeMsg(501, "webgpu", { width: w, height: h, saturationPct: 110, blendPct: 100, maskRgba: mask.buffer })
    } as MessageEvent);

    const result = postedMessages.find(m => m.type === "result" && m.requestId === 501);
    expect(result).toBeDefined();
    expect(result?.width).toBe(w);
    expect(result?.height).toBe(h);

    const out = new Uint8ClampedArray(result!.rgba as ArrayBuffer);
    expect(out.length).toBe(w * h * 4);
    // Top half (masked in) has warm chroma (R > B) and preserved alpha 210
    expect(out[0]).toBeGreaterThan(out[2] + 10);
    expect(out[3]).toBe(210);
    // Bottom half (masked out) remains neutral gray 128 with preserved alpha 210
    const bottomIdx = (w * h - 1) * 4;
    expect(out[bottomIdx]).toBe(128);
    expect(out[bottomIdx + 1]).toBe(128);
    expect(out[bottomIdx + 2]).toBe(128);
    expect(out[bottomIdx + 3]).toBe(210);

    // Input tensor was disposed in finally
    expect(createdTensors.length).toBeGreaterThanOrEqual(1);
    for (const tensor of createdTensors) {
      expect(tensor.dispose).toHaveBeenCalledTimes(1);
    }
  });

  it("automatically falls back from WebGPU to WASM during handleColorize via runWithWasmFallback", async () => {
    await loadWorker({ webgpuAvailable: true });
    const origCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes, opts) => {
      const session = await origCreate(bytes, opts);
      if (session.id.startsWith("webgpu:colorize")) {
        session.run.mockRejectedValueOnce(new Error("WebGPU shader compile failed"));
      }
      return session;
    });

    await workerSelf.onmessage!({
      data: makeColorizeMsg(502, "webgpu")
    } as MessageEvent);

    expect(createdSessions.map(s => s.id)).toEqual([
      "webgpu:colorize#1",
      "wasm:colorize#2"
    ]);
    const fallbackStatus = postedMessages.find(
      m => m.type === "status" && m.requestId === 502 && String(m.message).includes("falling back to WASM")
    );
    expect(fallbackStatus).toBeDefined();
    expect(postedMessages.find(m => m.type === "result" && m.requestId === 502)).toBeDefined();
  });

  it("does not fall back to WASM when handleColorize times out and reports modelKey='colorize'", async () => {
    await loadWorker({ webgpuAvailable: true });
    const origCreate = createMock.getMockImplementation()!;
    createMock.mockImplementation(async (bytes, opts) => {
      const session = await origCreate(bytes, opts);
      if (session.id.startsWith("webgpu:colorize")) {
        session.run.mockImplementationOnce(() => new Promise(() => {}));
      }
      return session;
    });

    await workerSelf.onmessage!({
      data: makeColorizeMsg(503, "webgpu", { inferenceTimeoutMs: 25 })
    } as MessageEvent);

    expect(createdSessions).toHaveLength(1);
    expect(createdSessions[0].id).toContain("webgpu:colorize");
    const errMsg = postedMessages.find(m => m.type === "error" && m.requestId === 503);
    expect(errMsg).toBeDefined();
    expect(errMsg?.code).toBe("download_timeout");
    expect(errMsg?.modelKey).toBe("colorize");
    expect(errMsg?.operation).toBe("enhance");
  });

  it("handles standalone faceDetect with YuNet only and never loads CodeFormer", async () => {
    await loadWorker({ webgpuAvailable: true, detectFaces: 3 });

    const w = 64;
    const h = 64;
    await dispatch({
      type: "faceDetect",
      requestId: 501,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      width: w,
      height: h,
      imageRgba: new Uint8ClampedArray(w * h * 4).buffer
    });

    expect(createdSessions).toHaveLength(1);
    expect(createdSessions[0].id).toContain("faceDetect");
    expect(createdSessions.some(s => s.id.includes("faceRestore"))).toBe(false);

    const detectedMsg = postedMessages.find(m => m.requestId === 501 && m.type === "faceDetected");
    expect(detectedMsg).toBeDefined();
    expect(Array.isArray(detectedMsg?.faces)).toBe(true);
    expect((detectedMsg?.faces as unknown[]).length).toBe(3);
    expect(detectedMsg?.width).toBe(w);
    expect(detectedMsg?.height).toBe(h);
    expect(detectedMsg?.engine).toBe("webgpu");
  });

  it("reports operation='face_detect' and modelKey='faceDetect' when faceDetect fails", async () => {
    await loadWorker({ webgpuAvailable: false, detectFace: true });
    createMock.mockImplementationOnce(async () => {
      throw new Error("HTTP 503");
    });

    await workerSelf.onmessage!({
      data: {
        type: "faceDetect",
        requestId: 502,
        ortPath: "https://example.test/ort/",
        engine: "webgpu",
        width: 64,
        height: 64,
        imageRgba: new Uint8ClampedArray(64 * 64 * 4).buffer
      }
    } as MessageEvent);

    const faceDetectErr = postedMessages.find(m => m.requestId === 502 && m.type === "error");
    expect(faceDetectErr).toBeDefined();
    expect(faceDetectErr?.operation).toBe("face_detect");
    expect(faceDetectErr?.modelKey).toBe("faceDetect");
    expect(faceDetectErr?.engine).toBe("webgpu");

    createMock.mockImplementationOnce(async () => {
      throw new Error("HTTP 503");
    });

    await workerSelf.onmessage!({
      data: {
        type: "faceDetect",
        requestId: 503,
        ortPath: "https://example.test/ort/",
        engine: "wasm",
        width: 64,
        height: 64,
        imageRgba: new Uint8ClampedArray(64 * 64 * 4).buffer
      }
    } as MessageEvent);

    const wasmFaceDetectErr = postedMessages.find(m => m.requestId === 503 && m.type === "error");
    expect(wasmFaceDetectErr).toBeDefined();
    expect(wasmFaceDetectErr?.operation).toBe("face_detect");
    expect(wasmFaceDetectErr?.modelKey).toBe("faceDetect");
    expect(wasmFaceDetectErr?.engine).toBe("wasm");
  });

  it("routes per-face fidelityPct and blendPct when faces targets are supplied and skips YuNet", async () => {
    await loadWorker({ webgpuAvailable: true, detectFaces: 3 });

    const w = 128;
    const h = 128;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 40;
      rgba[i * 4 + 1] = 40;
      rgba[i * 4 + 2] = 40;
      rgba[i * 4 + 3] = 255;
    }

    const makeFace = (cx: number, cy: number, half = 16) => ({
      x1: cx - half,
      y1: cy - half,
      x2: cx + half,
      y2: cy + half,
      score: 0.95,
      landmarks: [
        { x: cx - 5, y: cy - 3 },
        { x: cx + 5, y: cy - 3 },
        { x: cx, y: cy + 1 },
        { x: cx - 4, y: cy + 6 },
        { x: cx + 4, y: cy + 6 }
      ]
    });

    const faceLeft = makeFace(32, 64, 16);
    const faceRight = makeFace(96, 64, 16);

    await dispatch({
      type: "faceRestore",
      requestId: 502,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      width: w,
      height: h,
      fidelityPct: 70,
      blendPct: 85,
      imageRgba: rgba.buffer,
      faces: [
        { face: faceLeft, fidelityPct: 25, blendPct: 100 },
        { face: faceRight, fidelityPct: 90, blendPct: 50 }
      ]
    });

    // Only CodeFormer should be loaded; YuNet should be skipped completely.
    expect(createdSessions).toHaveLength(1);
    expect(createdSessions[0].id).toContain("faceRestore");
    const restoreSession = createdSessions[0];
    expect(restoreSession.run).toHaveBeenCalledTimes(2);

    const wCall0 = (restoreSession.run.mock.calls[0][0] as unknown as Record<string, { data: Float64Array }>).w.data[0];
    const wCall1 = (restoreSession.run.mock.calls[1][0] as unknown as Record<string, { data: Float64Array }>).w.data[0];
    expect(wCall0).toBeCloseTo(0.25, 4);
    expect(wCall1).toBeCloseTo(0.9, 4);

    // Tile progress should count only the 2 selected faces.
    const progressMsgs = postedMessages.filter(m => m.requestId === 502 && m.type === "tileProgress");
    expect(progressMsgs).toHaveLength(2);
    expect(progressMsgs[0]).toMatchObject({ current: 1, total: 2 });
    expect(progressMsgs[1]).toMatchObject({ current: 2, total: 2 });

    // Result pixels: left face blended at 100% (~255), right face blended at 50% (~148).
    const resultMsg = postedMessages.find(m => m.requestId === 502 && m.type === "result");
    expect(resultMsg).toBeDefined();
    expect(resultMsg?.facesRestored).toBe(2);
    const outRgba = new Uint8ClampedArray(resultMsg!.rgba as ArrayBuffer);
    const leftCenterR = outRgba[(64 * w + 32) * 4];
    const rightCenterR = outRgba[(64 * w + 96) * 4];
    expect(leftCenterR).toBe(255);
    expect(rightCenterR).toBeGreaterThan(120);
    expect(rightCenterR).toBeLessThan(180);
  });

  it("skips CodeFormer inference for masked-out faces and avoids loading CodeFormer when all faces are outside mask", async () => {
    await loadWorker({ webgpuAvailable: true });

    const w = 128;
    const h = 128;
    const makeFace = (cx: number, cy: number, half = 14) => ({
      x1: cx - half,
      y1: cy - half,
      x2: cx + half,
      y2: cy + half,
      score: 0.95,
      landmarks: [
        { x: cx - 5, y: cy - 3 },
        { x: cx + 5, y: cy - 3 },
        { x: cx, y: cy + 1 },
        { x: cx - 4, y: cy + 6 },
        { x: cx + 4, y: cy + 6 }
      ]
    });

    const faceLeft = makeFace(24, 64, 14);
    const faceRight = makeFace(104, 64, 14);

    // Case 1: Completely unmasked buffer (all R=255) -> 0 faces overlap -> CodeFormer never loaded.
    const emptyMask = new Uint8ClampedArray(w * h * 4).fill(255);
    await dispatch({
      type: "faceRestore",
      requestId: 503,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      width: w,
      height: h,
      fidelityPct: 70,
      blendPct: 85,
      imageRgba: new Uint8ClampedArray(w * h * 4).fill(40).buffer,
      maskRgba: emptyMask.buffer,
      faces: [
        { face: faceLeft, fidelityPct: 70, blendPct: 85 },
        { face: faceRight, fidelityPct: 70, blendPct: 85 }
      ]
    });

    expect(createdSessions).toHaveLength(0);
    const res1 = postedMessages.find(m => m.requestId === 503 && m.type === "result");
    expect(res1).toMatchObject({ facesDetected: 2, facesRestored: 0, facesSkippedByMask: 2 });

    // Case 2: Mask painted only over right face -> CodeFormer runs exactly once (for right face only).
    const rightOnlyMask = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 56; y <= 72; y++) {
      for (let x = 96; x <= 112; x++) {
        const idx = (y * w + x) * 4;
        rightOnlyMask[idx] = 0;
        rightOnlyMask[idx + 1] = 0;
        rightOnlyMask[idx + 2] = 0;
      }
    }

    await dispatch({
      type: "faceRestore",
      requestId: 504,
      ortPath: "https://example.test/ort/",
      engine: "webgpu",
      width: w,
      height: h,
      fidelityPct: 70,
      blendPct: 100,
      imageRgba: new Uint8ClampedArray(w * h * 4).fill(40).buffer,
      maskRgba: rightOnlyMask.buffer,
      faces: [
        { face: faceLeft, fidelityPct: 30, blendPct: 100 },
        { face: faceRight, fidelityPct: 80, blendPct: 100 }
      ]
    });

    expect(createdSessions).toHaveLength(1);
    expect(createdSessions[0].id).toContain("faceRestore");
    expect(createdSessions[0].run).toHaveBeenCalledTimes(1);
    const wUsed = (createdSessions[0].run.mock.calls[0][0] as unknown as Record<string, { data: Float64Array }>).w.data[0];
    expect(wUsed).toBeCloseTo(0.8, 4);

    const progressMsgs = postedMessages.filter(m => m.requestId === 504 && m.type === "tileProgress");
    expect(progressMsgs).toHaveLength(1);
    expect(progressMsgs[0]).toMatchObject({ current: 1, total: 1 });

    const res2 = postedMessages.find(m => m.requestId === 504 && m.type === "result");
    expect(res2).toMatchObject({ facesDetected: 2, facesRestored: 1, facesSkippedByMask: 1 });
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
    expect(ENHANCE_MODELS.span4x.maxBytes).toBe(1_721_421);
    expect(CUTOUT_MODEL.maxBytes).toBe(44_315_205);
    expect(FACE_DETECT_MODEL.maxBytes).toBe(232_589);
    expect(FACE_RESTORE_MODEL.maxBytes).toBe(87_610_198);
    expect(SAM_ENCODER_MODEL.maxBytes).toBe(14_106_884);
    expect(SAM_DECODER_MODEL.maxBytes).toBe(4_675_484);
    expect(COLORIZE_MODEL.maxBytes).toBe(67_144_383);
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

  it("throttles progress messages for 100+ chunk downloads with known Content-Length to at most 101 events including first chunk and final total", async () => {
    const chunkCount = 500;
    const chunkSize = 10;
    const totalBytes = chunkCount * chunkSize;
    vi.spyOn(performance, "now").mockReturnValue(1000);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < chunkCount; i++) {
          controller.enqueue(new Uint8Array(chunkSize).fill(i & 0xff));
        }
        controller.close();
      }
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(totalBytes)
        }
      })
    );

    const bytes = await streamDownload(8, "https://example.test/many-chunks.onnx", "LaMa", totalBytes);
    expect(bytes.byteLength).toBe(totalBytes);
    expect(postedMessages.length).toBeGreaterThanOrEqual(2);
    expect(postedMessages.length).toBeLessThanOrEqual(101);
    expect(postedMessages[0]).toEqual({
      type: "progress",
      requestId: 8,
      loaded: chunkSize,
      total: totalBytes,
      label: "LaMa"
    });
    expect(postedMessages[postedMessages.length - 1]).toEqual({
      type: "progress",
      requestId: 8,
      loaded: totalBytes,
      total: totalBytes,
      label: "LaMa"
    });
  });

  it("throttles progress messages by 100ms interval when Content-Length is unknown and always emits final loaded total", async () => {
    const chunkCount = 120;
    const chunkSize = 16;
    const totalBytes = chunkCount * chunkSize;
    let fakeNow = 0;
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow);

    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= chunkCount) {
          controller.close();
          return;
        }
        // Advance 25ms per chunk -> 4 chunks per 100ms interval.
        fakeNow += 25;
        sent += 1;
        controller.enqueue(new Uint8Array(chunkSize));
      }
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "application/octet-stream" }
      })
    );

    const bytes = await streamDownload(9, "https://example.test/chunked-progress.onnx", "Chunked", totalBytes);
    expect(bytes.byteLength).toBe(totalBytes);
    expect(PROGRESS_THROTTLE_INTERVAL_MS).toBe(100);
    // 120 chunks * 25ms = 3000ms -> ~30-31 throttled emits, far fewer than 120.
    expect(postedMessages.length).toBeLessThanOrEqual(32);
    expect(postedMessages[0]).toEqual({
      type: "progress",
      requestId: 9,
      loaded: chunkSize,
      total: 0,
      label: "Chunked"
    });
    expect(postedMessages[postedMessages.length - 1]).toEqual({
      type: "progress",
      requestId: 9,
      loaded: totalBytes,
      total: 0,
      label: "Chunked"
    });
  });
});

describe("inpaintWorker prefetchModel and catalog metadata", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.doUnmock("onnxruntime-web");
  });

  it("reads denoise, faceDetect, and faceRestore metadata from MODEL_CATALOG", async () => {
    const { MODEL_CATALOG } = await import("../utils/modelCache");
    expect(ENHANCE_MODELS.denoise.url).toBe(MODEL_CATALOG.denoise.url);
    expect(ENHANCE_MODELS.denoise.maxBytes).toBe(MODEL_CATALOG.denoise.maxBytes);
    expect(ENHANCE_MODELS.denoise.label).toBe(MODEL_CATALOG.denoise.label);

    expect(FACE_DETECT_MODEL.url).toBe(MODEL_CATALOG.faceDetect.url);
    expect(FACE_DETECT_MODEL.maxBytes).toBe(MODEL_CATALOG.faceDetect.maxBytes);
    expect(FACE_DETECT_MODEL.label).toBe(MODEL_CATALOG.faceDetect.label);

    expect(FACE_RESTORE_MODEL.url).toBe(MODEL_CATALOG.faceRestore.url);
    expect(FACE_RESTORE_MODEL.maxBytes).toBe(MODEL_CATALOG.faceRestore.maxBytes);
    expect(FACE_RESTORE_MODEL.label).toBe(MODEL_CATALOG.faceRestore.label);

    expect(COLORIZE_MODEL.url).toBe(MODEL_CATALOG.colorize.url);
    expect(COLORIZE_MODEL.maxBytes).toBe(MODEL_CATALOG.colorize.maxBytes);
    expect(COLORIZE_MODEL.label).toBe(MODEL_CATALOG.colorize.label);
  });

  it("prefetches a model with progress and SHA-256 verification into Cache Storage without creating an ONNX session", async () => {
    vi.resetModules();
    const createMock = vi.fn();
    vi.doMock("onnxruntime-web", () => ({
      env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
      InferenceSession: { create: createMock },
      Tensor: class {}
    }));

    const { MODEL_CATALOG } = await import("../utils/modelCache");
    const payload = new Uint8Array([4, 1, 2, 3, 4, 5, 6, 7]);
    const cacheStore = new Map<string, Response>();
    const cachePut = vi.fn(async (url: string, res: Response) => {
      cacheStore.set(url, res);
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => ["migan-model-v2"]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => cacheStore.get(url)),
        put: cachePut,
        delete: vi.fn(async (url: string) => cacheStore.delete(url))
      }))
    });

    vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => {
      return hexToBytes(MODEL_CATALOG.denoise.sha256).buffer;
    });

    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/models/")) {
        return Promise.resolve(new Response("Not found", { status: 404 }));
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload.subarray(0, 4));
          controller.enqueue(payload.subarray(4));
          controller.close();
        }
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(payload.byteLength)
          }
        })
      );
    });

    const posted: Array<Record<string, unknown>> = [];
    const workerSelf: {
      crossOriginIsolated: boolean;
      postMessage: ReturnType<typeof vi.fn>;
      onmessage: ((event: MessageEvent) => Promise<void>) | null;
    } = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
      onmessage: null
    };
    vi.stubGlobal("self", workerSelf);

    await import("./inpaintWorker");
    await workerSelf.onmessage!({
      data: {
        type: "prefetchModel",
        requestId: 101,
        ortPath: "https://example.test/ort/",
        modelKey: "denoise"
      }
    } as MessageEvent);

    expect(createMock).not.toHaveBeenCalled();
    expect(cachePut).toHaveBeenCalledTimes(1);
    expect(cachePut.mock.calls[0][0]).toBe(MODEL_CATALOG.denoise.url);
    expect(cacheStore.has(MODEL_CATALOG.denoise.url)).toBe(true);
    expect(posted.some(m => m.type === "progress" && m.requestId === 101)).toBe(true);
    expect(posted).toContainEqual({
      type: "modelPrefetched",
      requestId: 101,
      modelKey: "denoise",
      sizeBytes: payload.byteLength
    });
  });

  it("skips same-origin /models/ fetch when prefetching a remoteOnly model", async () => {
    vi.resetModules();
    vi.doMock("onnxruntime-web", () => ({
      env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
      InferenceSession: { create: vi.fn() },
      Tensor: class {}
    }));

    const { MODEL_CATALOG } = await import("../utils/modelCache");
    const payload = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]);
    const cacheStore = new Map<string, Response>();
    const cachePut = vi.fn(async (url: string, res: Response) => {
      cacheStore.set(url, res);
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => ["migan-model-v2"]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => cacheStore.get(url)),
        put: cachePut,
        delete: vi.fn(async (url: string) => cacheStore.delete(url))
      }))
    });

    const bundleAssets = MODEL_CATALOG.dreamlite2.assets;
    let assetIndex = 0;
    vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => {
      const asset = bundleAssets[assetIndex++];
      return hexToBytes(asset.sha256).buffer;
    });

    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      requestedUrls.push(url);
      return Promise.resolve(
        new Response(payload, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(payload.byteLength)
          }
        })
      );
    });

    const posted: Array<Record<string, unknown>> = [];
    const workerSelf: {
      crossOriginIsolated: boolean;
      postMessage: ReturnType<typeof vi.fn>;
      onmessage: ((event: MessageEvent) => Promise<void>) | null;
    } = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
      onmessage: null
    };
    vi.stubGlobal("self", workerSelf);

    await import("./inpaintWorker");
    await workerSelf.onmessage!({
      data: {
        type: "prefetchModel",
        requestId: 102,
        ortPath: "https://example.test/ort/",
        modelKey: "dreamlite2"
      }
    } as MessageEvent);

    expect(requestedUrls).toEqual(bundleAssets.map(asset => asset.url));
    expect(cachePut).toHaveBeenCalledTimes(bundleAssets.length);
    expect(cachePut.mock.calls.map(call => call[0])).toEqual(bundleAssets.map(asset => asset.url));
    expect(posted).toContainEqual({
      type: "modelPrefetched",
      requestId: 102,
      modelKey: "dreamlite2",
      sizeBytes: payload.byteLength * bundleAssets.length
    });
  });

  it("aborts an in-flight prefetchModel on cancel and writes no partial entry to Cache Storage", async () => {
    vi.resetModules();
    vi.doMock("onnxruntime-web", () => ({
      env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
      InferenceSession: { create: vi.fn() },
      Tensor: class {}
    }));

    const cacheStore = new Map<string, Response>();
    const cachePut = vi.fn(async (url: string, res: Response) => {
      cacheStore.set(url, res);
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => ["migan-model-v2"]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => cacheStore.get(url)),
        put: cachePut,
        delete: vi.fn(async (url: string) => cacheStore.delete(url))
      }))
    });

    let capturedSignal: AbortSignal | undefined;
    let firstChunkSent!: () => void;
    const firstChunkReady = new Promise<void>(resolve => {
      firstChunkSent = resolve;
    });

    globalThis.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/models/")) {
        return Promise.resolve(new Response("Not found", { status: 404 }));
      }
      capturedSignal = init?.signal ?? undefined;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(64));
          firstChunkSent();
        },
        pull() {
          return new Promise<void>(() => {});
        }
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": "1024"
          }
        })
      );
    });

    const posted: Array<Record<string, unknown>> = [];
    const workerSelf: {
      crossOriginIsolated: boolean;
      postMessage: ReturnType<typeof vi.fn>;
      onmessage: ((event: MessageEvent) => Promise<void>) | null;
    } = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
      onmessage: null
    };
    vi.stubGlobal("self", workerSelf);

    await import("./inpaintWorker");
    const prefetchPromise = workerSelf.onmessage!({
      data: {
        type: "prefetchModel",
        requestId: 202,
        ortPath: "https://example.test/ort/",
        modelKey: "faceRestore"
      }
    } as MessageEvent);

    await firstChunkReady;
    await workerSelf.onmessage!({
      data: { type: "cancel", requestId: 202 }
    } as MessageEvent);
    await prefetchPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(cachePut).not.toHaveBeenCalled();
    expect(cacheStore.size).toBe(0);
    expect(posted).toContainEqual({ type: "cancelled", requestId: 202 });
  });

  it("writes Content-Length alongside Content-Type when caching downloaded models", async () => {
    vi.resetModules();
    vi.doMock("onnxruntime-web", () => ({
      env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
      InferenceSession: { create: vi.fn() },
      Tensor: class {}
    }));

    const payload = new Uint8Array(512).fill(7);
    const cacheStore = new Map<string, Response>();
    const cachePut = vi.fn(async (url: string, res: Response) => {
      cacheStore.set(url, res);
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => ["migan-model-v2"]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => cacheStore.get(url)),
        put: cachePut,
        delete: vi.fn(async (url: string) => cacheStore.delete(url))
      }))
    });

    vi.spyOn(crypto.subtle, "digest").mockResolvedValue(hexToBytes(FACE_DETECT_MODEL.sha256).buffer);

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/models/")) {
        return new Response(payload, {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(payload.byteLength)
          }
        });
      }
      return new Response("Not found", { status: 404 });
    });

    const posted: Array<Record<string, unknown>> = [];
    const workerSelf: {
      crossOriginIsolated: boolean;
      postMessage: ReturnType<typeof vi.fn>;
      onmessage: ((event: MessageEvent) => Promise<void>) | null;
    } = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
      onmessage: null
    };
    vi.stubGlobal("self", workerSelf);

    await import("./inpaintWorker");
    await workerSelf.onmessage!({
      data: {
        type: "prefetchModel",
        requestId: 301,
        ortPath: "https://example.test/ort/",
        modelKey: "faceDetect"
      }
    } as MessageEvent);

    expect(cachePut).toHaveBeenCalledTimes(1);
    const [putUrl, putRes] = cachePut.mock.calls[0];
    expect(putUrl).toBe(FACE_DETECT_MODEL.url);
    expect(putRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(putRes.headers.get("content-length")).toBe(String(payload.byteLength));
    expect(posted).toContainEqual({
      type: "modelPrefetched",
      requestId: 301,
      modelKey: "faceDetect",
      sizeBytes: payload.byteLength
    });
  });

  it("backfills Content-Length on verified legacy cache hits and ignores backfill write errors", async () => {
    vi.resetModules();
    vi.doMock("onnxruntime-web", () => ({
      env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
      InferenceSession: { create: vi.fn() },
      Tensor: class {}
    }));

    const payload = new Uint8Array(256).fill(9);
    const cacheStore = new Map<string, Response>();
    cacheStore.set(
      FACE_DETECT_MODEL.url,
      new Response(payload, { headers: { "Content-Type": "application/octet-stream" } })
    );

    let shouldFailPut = false;
    const cachePut = vi.fn(async (url: string, res: Response) => {
      if (shouldFailPut) {
        throw new Error("QuotaExceededError");
      }
      cacheStore.set(url, res);
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => ["migan-model-v2"]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => cacheStore.get(url)?.clone()),
        put: cachePut,
        delete: vi.fn(async (url: string) => cacheStore.delete(url))
      }))
    });

    vi.spyOn(crypto.subtle, "digest").mockResolvedValue(hexToBytes(FACE_DETECT_MODEL.sha256).buffer);

    const posted: Array<Record<string, unknown>> = [];
    const workerSelf: {
      crossOriginIsolated: boolean;
      postMessage: ReturnType<typeof vi.fn>;
      onmessage: ((event: MessageEvent) => Promise<void>) | null;
    } = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
      onmessage: null
    };
    vi.stubGlobal("self", workerSelf);

    await import("./inpaintWorker");

    // First hit: legacy entry missing Content-Length gets backfilled.
    await workerSelf.onmessage!({
      data: {
        type: "prefetchModel",
        requestId: 302,
        ortPath: "https://example.test/ort/",
        modelKey: "faceDetect"
      }
    } as MessageEvent);

    expect(cachePut).toHaveBeenCalledTimes(1);
    expect(cacheStore.get(FACE_DETECT_MODEL.url)?.headers.get("content-length")).toBe("256");

    // Second hit: entry now has valid Content-Length, so cache.put is NOT called again.
    await workerSelf.onmessage!({
      data: {
        type: "prefetchModel",
        requestId: 303,
        ortPath: "https://example.test/ort/",
        modelKey: "faceDetect"
      }
    } as MessageEvent);
    expect(cachePut).toHaveBeenCalledTimes(1);

    // Third hit: legacy entry with failing cache.put still succeeds without error.
    cacheStore.set(FACE_DETECT_MODEL.url, new Response(payload));
    shouldFailPut = true;
    await workerSelf.onmessage!({
      data: {
        type: "prefetchModel",
        requestId: 304,
        ortPath: "https://example.test/ort/",
        modelKey: "faceDetect"
      }
    } as MessageEvent);
    expect(cachePut).toHaveBeenCalledTimes(2);
    expect(posted).toContainEqual({
      type: "modelPrefetched",
      requestId: 304,
      modelKey: "faceDetect",
      sizeBytes: 256
    });
  });
});

describe("LaMa tensor preparation, output conversion, and native 512x512 worker result", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("buildLamaInputTensor 1:1 fast path at 512x512 matches bilinear reference within 1 LSB and zeroes masked RGB", () => {
    const size = LAMA_INPUT_SIZE;
    const pixels = size * size;
    const img = new Uint8ClampedArray(pixels * 4);
    const mask = new Uint8ClampedArray(pixels * 4);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        const p = idx * 4;
        img[p] = (x * 7 + y * 3) & 255;
        img[p + 1] = (x * 5 + y * 11) & 255;
        img[p + 2] = (x * 13 + y * 17) & 255;
        img[p + 3] = 255;
        const isHole = (x + y) % 9 === 0;
        const mv = isHole ? 0 : 255;
        mask[p] = mv;
        mask[p + 1] = mv;
        mask[p + 2] = mv;
        mask[p + 3] = 255;
      }
    }

    const tensor = buildLamaInputTensor(img, mask, size, size, size);
    expect(tensor.length).toBe(4 * pixels);

    // Compare against bilinear reference formula at scale = 1
    for (let idx = 0; idx < pixels; idx += 37) {
      const p = idx * 4;
      const isHole = mask[p] < 128;
      expect(tensor[3 * pixels + idx]).toBe(isHole ? 1.0 : 0.0);
      if (isHole) {
        expect(tensor[idx]).toBe(0);
        expect(tensor[pixels + idx]).toBe(0);
        expect(tensor[2 * pixels + idx]).toBe(0);
      } else {
        expect(Math.abs(tensor[idx] * 255 - img[p])).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(tensor[pixels + idx] * 255 - img[p + 1])).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(tensor[2 * pixels + idx] * 255 - img[p + 2])).toBeLessThanOrEqual(1e-4);
      }
    }
  });

  it("buildLamaInputTensor bilinear path still resamples non-512 inputs cleanly", () => {
    const srcW = 300;
    const srcH = 512;
    const img = new Uint8ClampedArray(srcW * srcH * 4);
    const mask = new Uint8ClampedArray(srcW * srcH * 4).fill(255);
    for (let i = 0; i < srcW * srcH; i++) {
      img[i * 4] = 102;
      img[i * 4 + 1] = 153;
      img[i * 4 + 2] = 204;
      img[i * 4 + 3] = 255;
    }
    const tensor = buildLamaInputTensor(img, mask, srcW, srcH, LAMA_INPUT_SIZE);
    const plane = LAMA_INPUT_SIZE * LAMA_INPUT_SIZE;
    expect(tensor.length).toBe(4 * plane);
    expect(Math.abs(tensor[0] * 255 - 102)).toBeLessThanOrEqual(1);
    expect(Math.abs(tensor[plane] * 255 - 153)).toBeLessThanOrEqual(1);
    expect(Math.abs(tensor[2 * plane] * 255 - 204)).toBeLessThanOrEqual(1);
    expect(tensor[3 * plane]).toBe(0);
  });

  it("lamaOutputToRgba 1:1 fast path returns exact 512x512 RGBA matching bilinear output within 1 LSB and clamps invalid floats", () => {
    const size = LAMA_INPUT_SIZE;
    const plane = size * size;
    const chw = new Float32Array(3 * plane);
    for (let idx = 0; idx < plane; idx++) {
      chw[idx] = (idx % 256) / 255;
      chw[plane + idx] = ((idx * 3) % 256) / 255;
      chw[2 * plane + idx] = ((idx * 7) % 256) / 255;
    }
    // Inject out-of-range and non-finite edge cases
    chw[0] = -0.5;
    chw[plane] = 1.5;
    chw[2 * plane] = Number.NaN;
    chw[1] = Number.POSITIVE_INFINITY;

    const rgba = lamaOutputToRgba(chw, size, size, size);
    expect(rgba.byteLength).toBe(size * size * 4);

    // Check clamped/non-finite edge cases
    expect(rgba[0]).toBe(0);
    expect(rgba[1]).toBe(255);
    expect(rgba[2]).toBe(0);
    expect(rgba[3]).toBe(255);
    expect(rgba[4]).toBe(0);
    expect(rgba[7]).toBe(255);

    // Verify finite interior pixels match exact expected 8-bit values within 1 LSB
    for (let idx = 2; idx < plane; idx += 53) {
      const dst = idx * 4;
      const expR = Math.round(chw[idx] * 255);
      const expG = Math.round(chw[plane + idx] * 255);
      const expB = Math.round(chw[2 * plane + idx] * 255);
      expect(Math.abs(rgba[dst] - expR)).toBeLessThanOrEqual(1);
      expect(Math.abs(rgba[dst + 1] - expG)).toBeLessThanOrEqual(1);
      expect(Math.abs(rgba[dst + 2] - expB)).toBeLessThanOrEqual(1);
      expect(rgba[dst + 3]).toBe(255);
    }
  });

  it("handleLamaInpaint posts native 512x512 RGBA (512 * 512 * 4 bytes) without upsampling to request dimensions", async () => {
    vi.resetModules();

    const lamaRun = vi.fn(async () => {
      const plane = LAMA_INPUT_SIZE * LAMA_INPUT_SIZE;
      const data = new Float32Array(3 * plane);
      data.fill(0.25, 0, plane);
      data.fill(0.5, plane, 2 * plane);
      data.fill(0.75, 2 * plane, 3 * plane);
      return {
        output: {
          type: "float32",
          dims: [1, 3, LAMA_INPUT_SIZE, LAMA_INPUT_SIZE],
          data,
          dispose: vi.fn()
        }
      };
    });

    const mockSession = {
      inputNames: ["input"],
      outputNames: ["output"],
      run: lamaRun,
      release: vi.fn(async () => {})
    };

    vi.doMock("onnxruntime-web", () => ({
      env: { wasm: { wasmPaths: "", numThreads: 1, proxy: false } },
      InferenceSession: { create: vi.fn(async () => mockSession) },
      Tensor: class {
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

    const payload = new Uint8Array(64).fill(1);
    const cacheStore = new Map<string, Response>([
      [
        LAMA_MODEL.url,
        new Response(payload, {
          headers: {
            "content-type": "application/octet-stream",
            "content-length": String(payload.byteLength)
          }
        })
      ]
    ]);
    vi.stubGlobal("caches", {
      keys: vi.fn(async () => ["migan-model-v2"]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => cacheStore.get(url)?.clone()),
        put: vi.fn(async () => {}),
        delete: vi.fn(async () => true)
      }))
    });
    vi.spyOn(crypto.subtle, "digest").mockResolvedValue(hexToBytes(LAMA_MODEL.sha256).buffer);

    const posted: Array<Record<string, unknown>> = [];
    const workerSelf: {
      crossOriginIsolated: boolean;
      postMessage: ReturnType<typeof vi.fn>;
      onmessage: ((event: MessageEvent) => Promise<void>) | null;
    } = {
      crossOriginIsolated: false,
      postMessage: vi.fn((msg: Record<string, unknown>) => posted.push(msg)),
      onmessage: null
    };
    vi.stubGlobal("self", workerSelf);

    await import("./inpaintWorker");

    // 1) Capped 512x512 request
    const img512 = new Uint8ClampedArray(512 * 512 * 4).fill(200);
    const mask512 = new Uint8ClampedArray(512 * 512 * 4).fill(255);
    await workerSelf.onmessage!({
      data: {
        type: "run",
        requestId: 501,
        ortPath: "https://example.test/ort/",
        engine: "wasm",
        modelKey: "lama",
        width: 512,
        height: 512,
        imageRgba: img512.buffer,
        maskRgba: mask512.buffer
      }
    } as MessageEvent);

    const res501 = posted.find(m => m.type === "result" && m.requestId === 501);
    expect(res501).toBeDefined();
    expect(res501!.width).toBe(LAMA_INPUT_SIZE);
    expect(res501!.height).toBe(LAMA_INPUT_SIZE);
    expect((res501!.rgba as ArrayBuffer).byteLength).toBe(LAMA_INPUT_SIZE * LAMA_INPUT_SIZE * 4);
    const out501 = new Uint8ClampedArray(res501!.rgba as ArrayBuffer);
    expect(Array.from(out501.slice(0, 4))).toEqual([64, 128, 191, 255]);

    // 2) Non-square 300x512 request still returns native 512x512 output
    const img300 = new Uint8ClampedArray(300 * 512 * 4).fill(180);
    const mask300 = new Uint8ClampedArray(300 * 512 * 4).fill(255);
    await workerSelf.onmessage!({
      data: {
        type: "run",
        requestId: 502,
        ortPath: "https://example.test/ort/",
        engine: "wasm",
        modelKey: "lama",
        width: 300,
        height: 512,
        imageRgba: img300.buffer,
        maskRgba: mask300.buffer
      }
    } as MessageEvent);

    const res502 = posted.find(m => m.type === "result" && m.requestId === 502);
    expect(res502).toBeDefined();
    expect(res502!.width).toBe(LAMA_INPUT_SIZE);
    expect(res502!.height).toBe(LAMA_INPUT_SIZE);
    expect((res502!.rgba as ArrayBuffer).byteLength).toBe(LAMA_INPUT_SIZE * LAMA_INPUT_SIZE * 4);
  });
});
