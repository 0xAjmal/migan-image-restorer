import { describe, expect, it, vi } from "vitest";
import {
  checkTensorHealth,
  createGenerateWorkerMessageHandler,
  createSerialCommandQueue,
  isDegenerateImage,
  readStreamedResponseBytes,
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
