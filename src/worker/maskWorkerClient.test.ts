import { describe, expect, it, vi } from "vitest";
import type { MaskWorkerRequest, MaskWorkerResponse } from "./maskWorker";
import {
  MaskWorkerRequestError,
  sendMaskWorkerRequest,
  sendMaskWorkerSourceRequest,
  type MaskWorkerTarget
} from "./maskWorkerClient";

class FakeMaskWorker implements MaskWorkerTarget {
  readonly messageListeners = new Set<(event: MessageEvent) => void>();
  readonly errorListeners = new Set<(event: ErrorEvent) => void>();
  readonly posted: Array<{ message: MaskWorkerRequest; transfer: Transferable[] | undefined; hasTransferArg: boolean }> = [];
  onPostMessage?: (message: MaskWorkerRequest, transfer?: Transferable[]) => void;

  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  addEventListener(type: "message" | "error", listener: ((event: MessageEvent) => void) | ((event: ErrorEvent) => void)): void {
    if (type === "message") {
      this.messageListeners.add(listener as (event: MessageEvent) => void);
    } else {
      this.errorListeners.add(listener as (event: ErrorEvent) => void);
    }
  }

  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  removeEventListener(type: "message" | "error", listener: ((event: MessageEvent) => void) | ((event: ErrorEvent) => void)): void {
    if (type === "message") {
      this.messageListeners.delete(listener as (event: MessageEvent) => void);
    } else {
      this.errorListeners.delete(listener as (event: ErrorEvent) => void);
    }
  }

  postMessage(message: MaskWorkerRequest, transfer?: Transferable[]): void {
    this.posted.push({ message, transfer, hasTransferArg: arguments.length > 1 });
    this.onPostMessage?.(message, transfer);
  }

  emitMessage(data: MaskWorkerResponse): void {
    const event = { data } as MessageEvent<MaskWorkerResponse>;
    for (const listener of [...this.messageListeners]) {
      listener(event);
    }
  }

  emitError(message: string): void {
    const event = { message } as ErrorEvent;
    for (const listener of [...this.errorListeners]) {
      listener(event);
    }
  }
}

describe("sendMaskWorkerRequest", () => {
  it("filters responses by requestId and detaches listeners on resolution", async () => {
    const worker = new FakeMaskWorker();
    const expectedData = new Uint8Array([1, 2, 3, 4]).buffer;

    const promise = sendMaskWorkerRequest(worker, {
      type: "floodFill",
      requestId: 42,
      imageVersion: 3,
      seedX: 10,
      seedY: 12,
      tolerance: 25
    });

    expect(worker.messageListeners.size).toBe(1);
    expect(worker.errorListeners.size).toBe(1);
    expect(worker.posted).toHaveLength(1);
    expect(worker.posted[0].hasTransferArg).toBe(false);

    // Unrelated requestId should be ignored and keep listeners attached
    worker.emitMessage({
      type: "patchResult",
      requestId: 99,
      rect: { x: 0, y: 0, w: 1, h: 1 },
      data: new ArrayBuffer(1)
    });
    expect(worker.messageListeners.size).toBe(1);
    expect(worker.errorListeners.size).toBe(1);

    // Matching requestId resolves and detaches both listeners
    worker.emitMessage({
      type: "patchResult",
      requestId: 42,
      rect: { x: 2, y: 3, w: 2, h: 2 },
      data: expectedData
    });

    const result = await promise;
    expect(result).toEqual({
      type: "patchResult",
      requestId: 42,
      rect: { x: 2, y: 3, w: 2, h: 2 },
      data: expectedData
    });
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });

  it("forwards Transferable[] for morph requests and detaches listeners", async () => {
    const worker = new FakeMaskWorker();
    const roiBuf = new Uint8ClampedArray(16).buffer;
    const outBuf = new Uint8ClampedArray(16).buffer;
    const dirtyRect = { x: 0, y: 0, w: 2, h: 2 };

    const promise = sendMaskWorkerRequest(
      worker,
      {
        type: "morph",
        requestId: 7,
        roiRgba: roiBuf,
        dirtyRect,
        op: "grow",
        radius: 2
      },
      { transfer: [roiBuf] }
    );

    expect(worker.posted).toHaveLength(1);
    expect(worker.posted[0].hasTransferArg).toBe(true);
    expect(worker.posted[0].transfer).toEqual([roiBuf]);

    worker.emitMessage({
      type: "morphResult",
      requestId: 7,
      rgba: outBuf,
      dirtyRect,
      nextBounds: dirtyRect
    });

    const result = await promise;
    expect(result.rgba).toBe(outBuf);
    expect(result.dirtyRect).toEqual(dirtyRect);
    expect(result.nextBounds).toEqual(dirtyRect);
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });

  it("rejects with MaskWorkerRequestError and detaches listeners on worker error response", async () => {
    const worker = new FakeMaskWorker();
    const onWorkerError = vi.fn();

    const promise = sendMaskWorkerRequest(
      worker,
      {
        type: "colorRange",
        requestId: 5,
        imageVersion: 1,
        seedX: 1,
        seedY: 1,
        tolerance: 10
      },
      { onWorkerError }
    );

    worker.emitMessage({
      type: "error",
      requestId: 5,
      message: "Bad mask input"
    });

    await expect(promise).rejects.toThrow(MaskWorkerRequestError);
    await expect(promise).rejects.toThrow("Bad mask input");
    expect(onWorkerError).not.toHaveBeenCalled();
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });

  it("calls onWorkerError, detaches listeners, and falls back to default message when worker error event has empty message", async () => {
    const worker = new FakeMaskWorker();
    const onWorkerError = vi.fn();

    const promiseWithMessage = sendMaskWorkerRequest(
      worker,
      {
        type: "morph",
        requestId: 11,
        roiRgba: new ArrayBuffer(4),
        dirtyRect: { x: 0, y: 0, w: 1, h: 1 },
        op: "shrink",
        radius: 1
      },
      { onWorkerError }
    );

    worker.emitError("Worker crashed");
    await expect(promiseWithMessage).rejects.toThrow("Worker crashed");
    expect(onWorkerError).toHaveBeenCalledTimes(1);
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);

    const promiseEmptyMessage = sendMaskWorkerRequest(
      worker,
      {
        type: "morph",
        requestId: 12,
        roiRgba: new ArrayBuffer(4),
        dirtyRect: { x: 0, y: 0, w: 1, h: 1 },
        op: "smooth",
        radius: 1
      },
      { onWorkerError }
    );

    worker.emitError("");
    await expect(promiseEmptyMessage).rejects.toThrow("Mask worker failed.");
    expect(onWorkerError).toHaveBeenCalledTimes(2);
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });
});

describe("sendMaskWorkerSourceRequest", () => {
  it("retries once on IMAGE_VERSION_MISMATCH when source imageVersion still matches", async () => {
    const worker = new FakeMaskWorker();
    let currentImageVersion = 4;
    let syncedVersion = 4;
    const syncSourceImage = vi.fn((_w: MaskWorkerTarget, version: number) => {
      syncedVersion = version;
    });
    const onResetWorkerImageVersion = vi.fn(() => {
      syncedVersion = -1;
    });

    const expectedData = new Uint8Array([255]).buffer;
    let attempts = 0;
    worker.onPostMessage = msg => {
      if (msg.type !== "detectDefects") return;
      attempts += 1;
      if (attempts === 1) {
        queueMicrotask(() => {
          worker.emitMessage({
            type: "error",
            requestId: msg.requestId,
            message: "Source image version mismatch.",
            code: "IMAGE_VERSION_MISMATCH"
          });
        });
      } else {
        queueMicrotask(() => {
          worker.emitMessage({
            type: "patchResult",
            requestId: msg.requestId,
            rect: { x: 1, y: 1, w: 1, h: 1 },
            data: expectedData,
            regionCount: 1
          });
        });
      }
    };

    const result = await sendMaskWorkerSourceRequest({
      worker,
      getCurrentImageVersion: () => currentImageVersion,
      syncSourceImage,
      onResetWorkerImageVersion,
      buildRequest: imageVersion => ({
        type: "detectDefects",
        requestId: 21,
        imageVersion,
        polarity: "both",
        sensitivity: 60,
        maxSize: 6,
        scratchBoost: true,
        scopeRect: null
      })
    });

    expect(attempts).toBe(2);
    expect(syncSourceImage).toHaveBeenCalledTimes(2);
    expect(syncSourceImage).toHaveBeenNthCalledWith(1, worker, 4);
    expect(syncSourceImage).toHaveBeenNthCalledWith(2, worker, 4);
    expect(onResetWorkerImageVersion).toHaveBeenCalledTimes(1);
    expect(syncedVersion).toBe(4);
    expect(result.regionCount).toBe(1);
    expect(result.data).toBe(expectedData);
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });

  it("does not retry IMAGE_VERSION_MISMATCH more than once", async () => {
    const worker = new FakeMaskWorker();
    const syncSourceImage = vi.fn();
    const onResetWorkerImageVersion = vi.fn();
    let attempts = 0;

    worker.onPostMessage = msg => {
      if (msg.type !== "floodFill") return;
      attempts += 1;
      queueMicrotask(() => {
        worker.emitMessage({
          type: "error",
          requestId: msg.requestId,
          message: "Still mismatched",
          code: "IMAGE_VERSION_MISMATCH"
        });
      });
    };

    await expect(
      sendMaskWorkerSourceRequest({
        worker,
        getCurrentImageVersion: () => 2,
        syncSourceImage,
        onResetWorkerImageVersion,
        buildRequest: imageVersion => ({
          type: "floodFill",
          requestId: 30,
          imageVersion,
          seedX: 4,
          seedY: 5,
          tolerance: 20
        })
      })
    ).rejects.toThrow("Still mismatched");

    expect(attempts).toBe(2);
    expect(syncSourceImage).toHaveBeenCalledTimes(2);
    expect(onResetWorkerImageVersion).toHaveBeenCalledTimes(2);
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });

  it("skips retry when source imageVersion changes during the first request", async () => {
    const worker = new FakeMaskWorker();
    let currentImageVersion = 5;
    const syncSourceImage = vi.fn();
    const onResetWorkerImageVersion = vi.fn();
    let attempts = 0;

    worker.onPostMessage = msg => {
      if (msg.type !== "colorRange") return;
      attempts += 1;
      // Source image changes while request is in flight
      currentImageVersion = 6;
      queueMicrotask(() => {
        worker.emitMessage({
          type: "error",
          requestId: msg.requestId,
          message: "Stale image version",
          code: "IMAGE_VERSION_MISMATCH"
        });
      });
    };

    await expect(
      sendMaskWorkerSourceRequest({
        worker,
        getCurrentImageVersion: () => currentImageVersion,
        syncSourceImage,
        onResetWorkerImageVersion,
        buildRequest: imageVersion => ({
          type: "colorRange",
          requestId: 31,
          imageVersion,
          seedX: 2,
          seedY: 2,
          tolerance: 15
        })
      })
    ).rejects.toThrow("Stale image version");

    expect(attempts).toBe(1);
    expect(syncSourceImage).toHaveBeenCalledTimes(1);
    expect(onResetWorkerImageVersion).toHaveBeenCalledTimes(1);
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });

  it("resets worker image version and rejects without retrying on worker error events", async () => {
    const worker = new FakeMaskWorker();
    const syncSourceImage = vi.fn();
    const onResetWorkerImageVersion = vi.fn();
    let attempts = 0;

    worker.onPostMessage = msg => {
      if (msg.type !== "floodFill") return;
      attempts += 1;
      queueMicrotask(() => {
        worker.emitError("");
      });
    };

    await expect(
      sendMaskWorkerSourceRequest({
        worker,
        getCurrentImageVersion: () => 1,
        syncSourceImage,
        onResetWorkerImageVersion,
        buildRequest: imageVersion => ({
          type: "floodFill",
          requestId: 32,
          imageVersion,
          seedX: 0,
          seedY: 0,
          tolerance: 10
        })
      })
    ).rejects.toThrow("Mask worker failed.");

    expect(attempts).toBe(1);
    expect(syncSourceImage).toHaveBeenCalledTimes(1);
    expect(onResetWorkerImageVersion).toHaveBeenCalledTimes(1);
    expect(worker.messageListeners.size).toBe(0);
    expect(worker.errorListeners.size).toBe(0);
  });
});
