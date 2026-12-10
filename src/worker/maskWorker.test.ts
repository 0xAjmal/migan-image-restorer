import { describe, expect, it } from "vitest";
import { computeColorRangeMask, computeFloodFillMask } from "../utils/maskSelection";
import {
  createMaskWorkerHandler,
  type MaskWorkerRequest,
  type MaskWorkerResponse
} from "./maskWorker";

function makeGradientRgba(width: number, height: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      const dist = Math.hypot(x - width / 2, y - height / 2);
      const v = Math.min(255, Math.round(dist * 3));
      buf[off] = v;
      buf[off + 1] = Math.min(255, Math.round(v * 0.8 + 20));
      buf[off + 2] = Math.max(0, 220 - v);
      buf[off + 3] = 255;
    }
  }
  return buf;
}

function dispatchMessage(
  handler: (event: MessageEvent<MaskWorkerRequest>) => void,
  msg: MaskWorkerRequest
) {
  handler({ data: msg } as MessageEvent<MaskWorkerRequest>);
}

describe("maskWorker cached source image protocol", () => {
  it("computes floodFill and colorRange patches from cached image matching direct helpers exactly", () => {
    const responses: MaskWorkerResponse[] = [];
    const handler = createMaskWorkerHandler(msg => responses.push(msg));

    const width = 48;
    const height = 40;
    const rgba = makeGradientRgba(width, height);
    const copy = rgba.slice();

    dispatchMessage(handler, {
      type: "setSourceImage",
      imageVersion: 1,
      imageRgba: copy.buffer,
      width,
      height
    });

    dispatchMessage(handler, {
      type: "floodFill",
      requestId: 10,
      imageVersion: 1,
      seedX: 24,
      seedY: 20,
      tolerance: 25
    });

    dispatchMessage(handler, {
      type: "colorRange",
      requestId: 11,
      imageVersion: 1,
      seedX: 24,
      seedY: 20,
      tolerance: 35
    });

    expect(responses).toHaveLength(2);

    const floodExpected = computeFloodFillMask(rgba, width, height, 24, 20, 25);
    const floodRes = responses[0];
    expect(floodRes.type).toBe("patchResult");
    if (floodRes.type === "patchResult") {
      expect(floodRes.requestId).toBe(10);
      expect(floodRes.rect).toEqual(floodExpected!.rect);
      expect(new Uint8Array(floodRes.data!)).toEqual(floodExpected!.data);
    }

    const rangeExpected = computeColorRangeMask(rgba, width, height, 24, 20, 35);
    const rangeRes = responses[1];
    expect(rangeRes.type).toBe("patchResult");
    if (rangeRes.type === "patchResult") {
      expect(rangeRes.requestId).toBe(11);
      expect(rangeRes.rect).toEqual(rangeExpected!.rect);
      expect(new Uint8Array(rangeRes.data!)).toEqual(rangeExpected!.data);
    }
  });

  it("returns structured IMAGE_VERSION_MISMATCH errors before setSourceImage, on version mismatch, and after clearSourceImage", () => {
    const responses: MaskWorkerResponse[] = [];
    const handler = createMaskWorkerHandler(msg => responses.push(msg));

    // Before setSourceImage
    dispatchMessage(handler, {
      type: "floodFill",
      requestId: 1,
      imageVersion: 1,
      seedX: 5,
      seedY: 5,
      tolerance: 20
    });

    const rgba = makeGradientRgba(16, 16);
    dispatchMessage(handler, {
      type: "setSourceImage",
      imageVersion: 2,
      imageRgba: rgba.slice().buffer,
      width: 16,
      height: 16
    });

    // Wrong imageVersion
    dispatchMessage(handler, {
      type: "colorRange",
      requestId: 2,
      imageVersion: 1,
      seedX: 5,
      seedY: 5,
      tolerance: 20
    });

    // Clear cache and request again
    dispatchMessage(handler, { type: "clearSourceImage" });
    dispatchMessage(handler, {
      type: "floodFill",
      requestId: 3,
      imageVersion: 2,
      seedX: 5,
      seedY: 5,
      tolerance: 20
    });

    expect(responses).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const res = responses[i];
      expect(res.type).toBe("error");
      if (res.type === "error") {
        expect(res.requestId).toBe(i + 1);
        expect(res.code).toBe("IMAGE_VERSION_MISMATCH");
      }
    }
  });

  it("coalesces 30 rapid tolerance ticks into single-flight worker jobs and settles on the latest tolerance", async () => {
    const width = 64;
    const height = 64;
    const rgba = makeGradientRgba(width, height);

    let setSourceCount = 0;
    let workerJobCount = 0;
    let pendingResponses: Array<() => void> = [];
    const listeners = new Set<(res: MaskWorkerResponse) => void>();

    const workerHandler = createMaskWorkerHandler(res => {
      pendingResponses.push(() => {
        for (const fn of listeners) fn(res);
      });
    });

    const postToWorker = (msg: MaskWorkerRequest) => {
      if (msg.type === "setSourceImage") setSourceCount += 1;
      if (msg.type === "floodFill" || msg.type === "colorRange") workerJobCount += 1;
      dispatchMessage(workerHandler, msg);
    };

    // Single-flight coalescer matching App.tsx's handleToleranceChange / flushPendingTolerance
    const sourceImageVersion = 1;
    let workerImageVersion = -1;
    let reqId = 0;
    let inFlight = false;
    let pendingTol: number | null = null;
    let settledPatch: { rect: { x: number; y: number; w: number; h: number }; data: Uint8Array } | null = null;

    const runWorkerJob = (tol: number): Promise<void> => {
      const requestId = ++reqId;
      if (workerImageVersion !== sourceImageVersion) {
        postToWorker({
          type: "setSourceImage",
          imageVersion: sourceImageVersion,
          imageRgba: rgba.slice().buffer,
          width,
          height
        });
        workerImageVersion = sourceImageVersion;
      }
      return new Promise(resolve => {
        const onMsg = (msg: MaskWorkerResponse) => {
          if (msg.requestId !== requestId) return;
          listeners.delete(onMsg);
          if (msg.type === "patchResult" && msg.rect && msg.data) {
            settledPatch = { rect: msg.rect, data: new Uint8Array(msg.data) };
          }
          resolve();
        };
        listeners.add(onMsg);
        postToWorker({
          type: "floodFill",
          requestId,
          imageVersion: sourceImageVersion,
          seedX: 32,
          seedY: 32,
          tolerance: tol
        });
      });
    };

    const flush = async () => {
      if (inFlight || pendingTol === null) return;
      const nextTol = pendingTol;
      pendingTol = null;
      inFlight = true;
      try {
        await runWorkerJob(nextTol);
      } finally {
        inFlight = false;
        if (pendingTol !== null) {
          void flush();
        }
      }
    };

    const onToleranceTick = (tol: number) => {
      pendingTol = tol;
      if (!inFlight) {
        void flush();
      }
    };

    // Fire 30 rapid ticks: tolerance 10, 12, ..., 68
    for (let i = 0; i < 30; i++) {
      onToleranceTick(10 + i * 2);
    }

    // Drain simulated async worker responses
    while (pendingResponses.length > 0) {
      const next = pendingResponses.shift()!;
      next();
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(setSourceCount).toBe(1);
    expect(workerJobCount).toBeLessThanOrEqual(2);
    const expectedFinal = computeFloodFillMask(rgba, width, height, 32, 32, 68);
    expect(settledPatch).not.toBeNull();
    expect(settledPatch!.rect).toEqual(expectedFinal!.rect);
    expect(settledPatch!.data).toEqual(expectedFinal!.data);
  });
});
