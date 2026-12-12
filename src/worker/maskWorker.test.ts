import { describe, expect, it } from "vitest";
import type { MorphOp } from "../types/document";
import {
  applyMorphToMaskRgba,
  computeColorRangeMask,
  computeFloodFillMask,
  computeMaskBoundsFromRgba,
  computeMorphDirtyRect
} from "../utils/maskSelection";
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

  it("produces identical floodFill results across repeated calls, dimension changes, and clearSourceImage with zero stale scratch pixels", () => {
    const responses: MaskWorkerResponse[] = [];
    const handler = createMaskWorkerHandler(msg => responses.push(msg));

    const imgA = makeGradientRgba(64, 48);
    dispatchMessage(handler, {
      type: "setSourceImage",
      imageVersion: 1,
      imageRgba: imgA.slice().buffer,
      width: 64,
      height: 48
    });

    const queriesA = [
      { requestId: 1, seedX: 32, seedY: 24, tolerance: 50 },
      { requestId: 2, seedX: 32, seedY: 24, tolerance: 12 },
      { requestId: 3, seedX: 0, seedY: 0, tolerance: 20 },
      { requestId: 4, seedX: 63, seedY: 47, tolerance: 30 }
    ];

    for (const q of queriesA) {
      dispatchMessage(handler, {
        type: "floodFill",
        imageVersion: 1,
        ...q
      });
    }

    // Reload a smaller image (dimension change reallocates scratch)
    const imgB = makeGradientRgba(24, 20);
    dispatchMessage(handler, {
      type: "setSourceImage",
      imageVersion: 2,
      imageRgba: imgB.slice().buffer,
      width: 24,
      height: 20
    });

    dispatchMessage(handler, {
      type: "floodFill",
      requestId: 5,
      imageVersion: 2,
      seedX: 12,
      seedY: 10,
      tolerance: 25
    });

    // Clear source image (releases scratch) and reload a larger image
    dispatchMessage(handler, { type: "clearSourceImage" });
    const imgC = makeGradientRgba(80, 60);
    dispatchMessage(handler, {
      type: "setSourceImage",
      imageVersion: 3,
      imageRgba: imgC.slice().buffer,
      width: 80,
      height: 60
    });

    dispatchMessage(handler, {
      type: "floodFill",
      requestId: 6,
      imageVersion: 3,
      seedX: 40,
      seedY: 30,
      tolerance: 40
    });

    expect(responses).toHaveLength(6);

    for (let i = 0; i < queriesA.length; i++) {
      const q = queriesA[i];
      const expected = computeFloodFillMask(imgA, 64, 48, q.seedX, q.seedY, q.tolerance)!;
      const res = responses[i];
      expect(res.type).toBe("patchResult");
      if (res.type === "patchResult") {
        expect(res.requestId).toBe(q.requestId);
        expect(res.rect).toEqual(expected.rect);
        expect(new Uint8Array(res.data!)).toEqual(expected.data);
      }
    }

    const expectedB = computeFloodFillMask(imgB, 24, 20, 12, 10, 25)!;
    const resB = responses[4];
    expect(resB.type).toBe("patchResult");
    if (resB.type === "patchResult") {
      expect(resB.requestId).toBe(5);
      expect(resB.rect).toEqual(expectedB.rect);
      expect(new Uint8Array(resB.data!)).toEqual(expectedB.data);
    }

    const expectedC = computeFloodFillMask(imgC, 80, 60, 40, 30, 40)!;
    const resC = responses[5];
    expect(resC.type).toBe("patchResult");
    if (resC.type === "patchResult") {
      expect(resC.requestId).toBe(6);
      expect(resC.rect).toEqual(expectedC.rect);
      expect(new Uint8Array(resC.data!)).toEqual(expectedC.data);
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

describe("maskWorker ROI-cropped morph protocol", () => {
  function extractRoiRgba(
    fullRgba: Uint8ClampedArray,
    width: number,
    rect: { x: number; y: number; w: number; h: number }
  ): Uint8ClampedArray {
    const roi = new Uint8ClampedArray(rect.w * rect.h * 4);
    const rowBytes = rect.w * 4;
    for (let y = 0; y < rect.h; y++) {
      const start = ((rect.y + y) * width + rect.x) * 4;
      roi.set(fullRgba.subarray(start, start + rowBytes), y * rowBytes);
    }
    return roi;
  }

  it("transfers only dirtyRect-sized ArrayBuffers and matches applyMorphToMaskRgba across all MorphOps", () => {
    const width = 640;
    const height = 480;
    const fullMask = new Uint8ClampedArray(width * height * 4);
    fullMask.fill(255);

    // Paint a hollow 48x48 mask near the right/bottom edge to test clamping too
    const boxX = 580;
    const boxY = 420;
    const boxSize = 48;
    for (let y = boxY; y < boxY + boxSize; y++) {
      for (let x = boxX; x < boxX + boxSize; x++) {
        const isHole = x >= boxX + 12 && x < boxX + 36 && y >= boxY + 12 && y < boxY + 36;
        if (!isHole) {
          const off = (y * width + x) * 4;
          fullMask[off] = 0;
          fullMask[off + 1] = 0;
          fullMask[off + 2] = 0;
          fullMask[off + 3] = 255;
        }
      }
    }
    const bounds = computeMaskBoundsFromRgba(fullMask, width, height)!;
    const fullByteLength = width * height * 4;

    const ops: MorphOp[] = ["grow", "shrink", "smooth", "fillHoles"];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      const radius = 4;
      const dirtyRect = computeMorphDirtyRect(bounds, width, height, op, radius)!;
      const roiInput = extractRoiRgba(fullMask, width, dirtyRect);
      const expectedByteLength = dirtyRect.w * dirtyRect.h * 4;
      expect(roiInput.buffer.byteLength).toBe(expectedByteLength);
      expect(expectedByteLength).toBeLessThan(fullByteLength);

      const responses: Array<{ msg: MaskWorkerResponse; transfer?: Transferable[] }> = [];
      const handler = createMaskWorkerHandler((msg, transfer) => {
        responses.push({ msg, transfer });
      });

      dispatchMessage(handler, {
        type: "morph",
        requestId: 100 + i,
        roiRgba: roiInput.buffer,
        dirtyRect,
        op,
        radius
      });

      expect(responses).toHaveLength(1);
      const { msg, transfer } = responses[0];
      expect(msg.type).toBe("morphResult");
      if (msg.type === "morphResult") {
        expect(msg.requestId).toBe(100 + i);
        expect(msg.dirtyRect).toEqual(dirtyRect);
        expect(msg.rgba.byteLength).toBe(expectedByteLength);
        expect(msg.rgba.byteLength).toBeLessThan(fullByteLength);
        expect(transfer).toEqual([msg.rgba]);

        const expectedFull = applyMorphToMaskRgba(fullMask, width, height, op, radius, bounds);
        const expectedRoi = extractRoiRgba(expectedFull.rgba, width, dirtyRect);
        expect(new Uint8ClampedArray(msg.rgba)).toEqual(expectedRoi);
        expect(msg.nextBounds).toEqual(computeMaskBoundsFromRgba(expectedFull.rgba, width, height));
      }
    }
  });
});
