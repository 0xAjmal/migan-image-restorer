import { afterEach, describe, expect, it, vi } from "vitest";
import {
  _resetAvifEncoderClientForTests,
  encodeRgbaToAvifInWorker
} from "./avifEncoderClient";
import type { AvifWorkerEncodeRequest, AvifWorkerEncodeResponse } from "./avifEncoderWorker";

class FakeAvifWorker {
  static instances: FakeAvifWorker[] = [];

  onmessage: ((event: MessageEvent<AvifWorkerEncodeResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  readonly posted: Array<{ message: AvifWorkerEncodeRequest; transfer: Transferable[] | undefined }> = [];

  constructor(_url: URL | string, _options?: WorkerOptions) {
    FakeAvifWorker.instances.push(this);
  }

  postMessage(message: AvifWorkerEncodeRequest, transfer?: Transferable[]): void {
    this.posted.push({ message, transfer });
  }

  terminate(): void {
    this.terminated = true;
  }

  emitResponse(data: AvifWorkerEncodeResponse): void {
    this.onmessage?.({ data } as MessageEvent<AvifWorkerEncodeResponse>);
  }

  emitError(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }
}

describe("encodeRgbaToAvifInWorker", () => {
  afterEach(() => {
    _resetAvifEncoderClientForTests();
    FakeAvifWorker.instances = [];
    vi.unstubAllGlobals();
  });

  it("terminates the busy worker on active job abort and dispatches the next queued job on a fresh worker immediately", async () => {
    vi.stubGlobal("Worker", FakeAvifWorker);

    const firstController = new AbortController();
    const firstBuffer = new Uint8Array(16).buffer;
    const secondBuffer = new Uint8Array(16).buffer;

    const firstPromise = encodeRgbaToAvifInWorker({
      width: 2,
      height: 2,
      rgbaBuffer: firstBuffer,
      quality: 80,
      speed: 6,
      signal: firstController.signal
    });

    const secondPromise = encodeRgbaToAvifInWorker({
      width: 2,
      height: 2,
      rgbaBuffer: secondBuffer,
      quality: 70,
      speed: 8
    });

    expect(FakeAvifWorker.instances).toHaveLength(1);
    const firstWorker = FakeAvifWorker.instances[0];
    expect(firstWorker.posted).toHaveLength(1);
    expect(firstWorker.posted[0].message.quality).toBe(80);
    expect(firstWorker.posted[0].transfer).toEqual([firstBuffer]);

    // Abort the active job while the first worker is still busy.
    firstController.abort();

    await expect(firstPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(firstWorker.terminated).toBe(true);

    // Next queued job should immediately spawn a fresh worker without waiting for firstWorker.
    expect(FakeAvifWorker.instances).toHaveLength(2);
    const secondWorker = FakeAvifWorker.instances[1];
    expect(secondWorker.terminated).toBe(false);
    expect(secondWorker.posted).toHaveLength(1);
    expect(secondWorker.posted[0].message.quality).toBe(70);
    expect(secondWorker.posted[0].transfer).toEqual([secondBuffer]);

    // Stale messages or errors from the terminated worker must be ignored.
    firstWorker.emitResponse({
      id: firstWorker.posted[0].message.id,
      avifBuffer: new Uint8Array([1, 2, 3]).buffer
    });
    firstWorker.emitError("stale worker crash");

    const avifOut = new Uint8Array([9, 8, 7, 6]).buffer;
    secondWorker.emitResponse({
      id: secondWorker.posted[0].message.id,
      avifBuffer: avifOut
    });

    const blob = await secondPromise;
    expect(blob.type).toBe("image/avif");
    expect(blob.size).toBe(4);
  });

  it("keeps the worker instance alive across sequential non-aborted jobs", async () => {
    vi.stubGlobal("Worker", FakeAvifWorker);

    const p1 = encodeRgbaToAvifInWorker({
      width: 2,
      height: 2,
      rgbaBuffer: new Uint8Array(16).buffer,
      quality: 85,
      speed: 6
    });

    expect(FakeAvifWorker.instances).toHaveLength(1);
    const worker = FakeAvifWorker.instances[0];
    worker.emitResponse({
      id: worker.posted[0].message.id,
      avifBuffer: new Uint8Array([1, 2]).buffer
    });
    const b1 = await p1;
    expect(b1.size).toBe(2);

    const p2 = encodeRgbaToAvifInWorker({
      width: 2,
      height: 2,
      rgbaBuffer: new Uint8Array(16).buffer,
      quality: 60,
      speed: 6
    });

    expect(FakeAvifWorker.instances).toHaveLength(1);
    expect(worker.terminated).toBe(false);
    expect(worker.posted).toHaveLength(2);
    worker.emitResponse({
      id: worker.posted[1].message.id,
      avifBuffer: new Uint8Array([3, 4, 5]).buffer
    });
    const b2 = await p2;
    expect(b2.size).toBe(3);
  });

  it("aborts a pending queued job without terminating the currently active worker", async () => {
    vi.stubGlobal("Worker", FakeAvifWorker);

    const queuedController = new AbortController();
    const activePromise = encodeRgbaToAvifInWorker({
      width: 2,
      height: 2,
      rgbaBuffer: new Uint8Array(16).buffer,
      quality: 82,
      speed: 6
    });
    const queuedPromise = encodeRgbaToAvifInWorker({
      width: 2,
      height: 2,
      rgbaBuffer: new Uint8Array(16).buffer,
      quality: 50,
      speed: 8,
      signal: queuedController.signal
    });

    expect(FakeAvifWorker.instances).toHaveLength(1);
    const worker = FakeAvifWorker.instances[0];

    queuedController.abort();
    await expect(queuedPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(worker.terminated).toBe(false);
    expect(worker.posted).toHaveLength(1);

    worker.emitResponse({
      id: worker.posted[0].message.id,
      avifBuffer: new Uint8Array([10, 20]).buffer
    });
    const activeBlob = await activePromise;
    expect(activeBlob.size).toBe(2);
    expect(worker.posted).toHaveLength(1);
  });
});
