import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkerInferenceError } from "../types/inference";
import {
  isAbortError,
  RequestCancelledError,
  WorkerRequestController,
  type WorkerLike
} from "./requestController";

class MockWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  posted: Array<{ message: Record<string, unknown>; transfer?: Transferable[] }> = [];
  terminated = false;

  postMessage = vi.fn((message: unknown, transfer?: Transferable[]) => {
    this.posted.push({ message: message as Record<string, unknown>, transfer });
  });

  terminate = vi.fn(() => {
    this.terminated = true;
  });

  emitMessage(data: Record<string, unknown>) {
    this.onmessage?.({ data } as MessageEvent);
  }

  emitError(message: string) {
    this.onerror?.({ message } as ErrorEvent);
  }

  emitMessageError() {
    this.onmessageerror?.({} as MessageEvent);
  }
}

describe("WorkerRequestController", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("rejects the pending Promise immediately on cooperative cancel and preserves the worker when acknowledged within grace window", async () => {
    vi.useFakeTimers();
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
      cancelGraceMs: 500
    });

    const promise = controller.run<{ ok: boolean }>(
      { type: "enhance" },
      [],
      {
        onMessage: msg => (msg.type === "result" ? { ok: true } : undefined)
      }
    );

    expect(workers).toHaveLength(1);
    expect(controller.hasActiveRequest).toBe(true);
    const reqId = workers[0].posted[0].message.requestId as number;

    const didCancel = controller.cancel("Cancelled by user.");
    expect(didCancel).toBe(true);
    expect(controller.hasActiveRequest).toBe(false);

    await expect(promise).rejects.toThrow(/cancelled/i);
    await promise.catch(err => {
      expect(err).toBeInstanceOf(RequestCancelledError);
      expect(isAbortError(err)).toBe(true);
    });

    expect(workers[0].posted[1].message).toEqual({ type: "cancel", requestId: reqId });
    expect(workers[0].terminated).toBe(false);

    // Worker acknowledges cancellation before grace timer expires.
    workers[0].emitMessage({ type: "cancelled", requestId: reqId });
    vi.advanceTimersByTime(1000);

    expect(workers[0].terminated).toBe(false);
    expect(controller.hasWorker).toBe(true);

    // Next request reuses the same warm worker instance.
    const nextPromise = controller.run<{ ok: boolean }>(
      { type: "enhance" },
      [],
      {
        onMessage: msg => (msg.type === "result" ? { ok: true } : undefined)
      }
    );
    expect(workers).toHaveLength(1);
    const nextReqId = workers[0].posted[2].message.requestId as number;
    workers[0].emitMessage({ type: "result", requestId: nextReqId });
    await expect(nextPromise).resolves.toEqual({ ok: true });
  });

  it("terminates and recreates the worker if cooperative cancel is not acknowledged before grace timeout", async () => {
    vi.useFakeTimers();
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
      cancelGraceMs: 250
    });

    const promise = controller.run<{ ok: boolean }>(
      { type: "run" },
      [],
      {
        onMessage: msg => (msg.type === "result" ? { ok: true } : undefined)
      }
    );

    controller.cancel("Cancelled by user.");
    await expect(promise).rejects.toThrow(/cancelled/i);
    expect(workers[0].terminated).toBe(false);

    // Worker never responds; grace timer expires and terminates the wedged worker.
    vi.advanceTimersByTime(250);
    expect(workers[0].terminated).toBe(true);
    expect(controller.hasWorker).toBe(false);

    // Next run spawns a fresh worker.
    const nextPromise = controller.run<{ ok: boolean }>(
      { type: "run" },
      [],
      {
        onMessage: msg => (msg.type === "result" ? { ok: true } : undefined)
      }
    );
    expect(workers).toHaveLength(2);
    const nextReqId = workers[1].posted[0].message.requestId as number;
    workers[1].emitMessage({ type: "result", requestId: nextReqId });
    await expect(nextPromise).resolves.toEqual({ ok: true });
  });

  it("terminates worker and settles Promise on worker onmessageerror", async () => {
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      }
    });

    const promise = controller.run<{ ok: boolean }>({ type: "run" }, [], {});
    workers[0].emitMessageError();

    await expect(promise).rejects.toThrow(/deserialize/i);
    expect(workers[0].terminated).toBe(true);
    expect(controller.hasActiveRequest).toBe(false);
    expect(controller.hasWorker).toBe(false);
  });

  it("terminates worker and settles Promise on worker onerror", async () => {
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      }
    });

    const promise = controller.run<{ ok: boolean }>({ type: "run" }, [], {});
    workers[0].emitError("Simulated worker crash");

    await expect(promise).rejects.toThrow(/Simulated worker crash/);
    expect(workers[0].terminated).toBe(true);
    expect(controller.hasActiveRequest).toBe(false);
  });

  it("terminates worker and settles Promise when worker reports a timeout error", async () => {
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      }
    });

    const promise = controller.run<{ ok: boolean }>({ type: "run" }, [], {});
    const reqId = workers[0].posted[0].message.requestId as number;
    workers[0].emitMessage({
      type: "error",
      requestId: reqId,
      code: "timeout",
      message: "MI-GAN inference timed out after 120s."
    });

    await expect(promise).rejects.toThrow(/timed out/i);
    expect(workers[0].terminated).toBe(true);
    expect(controller.hasWorker).toBe(false);
  });

  it("rejects with WorkerInferenceError preserving structured metadata and terminates worker on download_timeout", async () => {
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      }
    });

    const promise = controller.run<{ ok: boolean }>({ type: "faceRestore" }, [], {});
    const reqId = workers[0].posted[0].message.requestId as number;
    workers[0].emitMessage({
      type: "error",
      requestId: reqId,
      code: "download_timeout",
      operation: "enhance",
      modelKey: "faceRestore",
      engine: "webgpu",
      message: "Download timed out for CodeFormer Face Restorer (~180 MB) after 120s."
    });

    const caught = await promise.catch(err => err);
    expect(caught).toBeInstanceOf(WorkerInferenceError);
    expect(caught.message).toMatch(/CodeFormer Face Restorer/);
    expect(caught.code).toBe("download_timeout");
    expect(caught.operation).toBe("enhance");
    expect(caught.modelKey).toBe("faceRestore");
    expect(caught.engine).toBe("webgpu");
    expect(workers[0].terminated).toBe(true);
    expect(controller.hasWorker).toBe(false);
  });

  it("preserves WorkerInferenceError metadata without terminating worker for non-timeout errors", async () => {
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      }
    });

    const promise = controller.run<{ ok: boolean }>({ type: "enhance" }, [], {});
    const reqId = workers[0].posted[0].message.requestId as number;
    workers[0].emitMessage({
      type: "error",
      requestId: reqId,
      code: "webgpu_oom",
      operation: "enhance",
      modelKey: "denoise",
      engine: "webgpu",
      message: "GPUDevice lost: out of memory"
    });

    const caught = await promise.catch(err => err);
    expect(caught).toBeInstanceOf(WorkerInferenceError);
    expect(caught.code).toBe("webgpu_oom");
    expect(caught.operation).toBe("enhance");
    expect(caught.modelKey).toBe("denoise");
    expect(caught.engine).toBe("webgpu");
    expect(workers[0].terminated).toBe(false);
    expect(controller.hasWorker).toBe(true);

    const facePromise = controller.run<{ ok: boolean }>({ type: "detectFaces" }, [], {});
    const faceReqId = workers[0].posted[workers[0].posted.length - 1].message.requestId as number;
    workers[0].emitMessage({
      type: "error",
      requestId: faceReqId,
      code: "network_error",
      operation: "face_detect",
      modelKey: "faceDetect",
      engine: "wasm",
      message: "HTTP 503"
    });
    const faceErr = await facePromise.catch(err => err);
    expect(faceErr).toBeInstanceOf(WorkerInferenceError);
    expect(faceErr.operation).toBe("face_detect");
    expect(faceErr.modelKey).toBe("faceDetect");
  });

  it("preserves face_detect and segment operations on WorkerInferenceError", async () => {
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      }
    });

    const faceDetectPromise = controller.run<{ ok: boolean }>({ type: "faceDetect" }, [], {});
    const faceDetectReqId = workers[0].posted[0].message.requestId as number;
    workers[0].emitMessage({
      type: "error",
      requestId: faceDetectReqId,
      code: "network_error",
      operation: "face_detect",
      modelKey: "faceDetect",
      engine: "webgpu",
      message: "HTTP 503"
    });
    const faceDetectErr = await faceDetectPromise.catch(err => err);
    expect(faceDetectErr).toBeInstanceOf(WorkerInferenceError);
    expect(faceDetectErr.operation).toBe("face_detect");
    expect(faceDetectErr.modelKey).toBe("faceDetect");

    const segmentPromise = controller.run<{ ok: boolean }>({ type: "segmentEncode" }, [], {});
    const segmentReqId = workers[0].posted[1].message.requestId as number;
    workers[0].emitMessage({
      type: "error",
      requestId: segmentReqId,
      code: "inference_error",
      operation: "segment",
      modelKey: "samEncoder",
      engine: "wasm",
      message: "SAM encoder failed"
    });
    const segmentErr = await segmentPromise.catch(err => err);
    expect(segmentErr).toBeInstanceOf(WorkerInferenceError);
    expect(segmentErr.operation).toBe("segment");
    expect(segmentErr.modelKey).toBe("samEncoder");
  });

  it("uses cooperative cancel for external AbortSignal and rejects with custom error", async () => {
    vi.useFakeTimers();
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
      cancelGraceMs: 500
    });

    const externalAbort = new AbortController();
    class CustomCancelError extends Error {
      constructor() {
        super("Batch cancelled.");
        this.name = "BatchCancelledError";
      }
    }

    const promise = controller.run<{ ok: boolean }>(
      { type: "enhance" },
      [],
      {
        signal: externalAbort.signal,
        createAbortError: () => new CustomCancelError()
      }
    );
    const reqId = workers[0].posted[0].message.requestId as number;

    externalAbort.abort();
    await expect(promise).rejects.toBeInstanceOf(CustomCancelError);
    expect(workers[0].posted[1].message).toEqual({ type: "cancel", requestId: reqId });
    workers[0].emitMessage({ type: "cancelled", requestId: reqId });
    vi.advanceTimersByTime(1000);
    expect(workers[0].terminated).toBe(false);
  });

  it("aborts active request, clears timers, and terminates worker on dispose()", async () => {
    vi.useFakeTimers();
    const workers: MockWorker[] = [];
    const controller = new WorkerRequestController({
      createWorker: () => {
        const w = new MockWorker();
        workers.push(w);
        return w;
      },
      cancelGraceMs: 500
    });

    const promise = controller.run<{ ok: boolean }>({ type: "run" }, [], {});
    controller.dispose();

    await expect(promise).rejects.toThrow(/unmounted/i);
    expect(workers[0].terminated).toBe(true);
    expect(controller.hasActiveRequest).toBe(false);
    expect(controller.hasWorker).toBe(false);
  });
});
