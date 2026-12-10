import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CUTOUT_MODEL, ENHANCE_MODELS, MIGAN_MODEL, streamDownload } from "./inpaintWorker";

describe("ModelAsset maxBytes definitions", () => {
  it("declares tight upper bounds for all pinned ONNX models", () => {
    expect(MIGAN_MODEL.maxBytes).toBe(28_079_181);
    expect(ENHANCE_MODELS.span2x.maxBytes).toBe(1_659_067);
    expect(ENHANCE_MODELS.span4x.maxBytes).toBe(1_718_947);
    expect(CUTOUT_MODEL.maxBytes).toBe(44_315_205);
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
