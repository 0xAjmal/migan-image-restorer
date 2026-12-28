import { describe, expect, it } from "vitest";
import {
  composeGeometryHomography,
  warpPerspectiveRgba,
  type Matrix3x3
} from "../utils/perspective";
import {
  applyLiquifyBrushStamp,
  createLiquifyField,
  createPresetMeshPoints,
  warpFieldRgba
} from "../utils/warpLiquify";
import {
  createGeometryWorkerHandler,
  MAX_GEOMETRY_OUTPUT_DIM,
  MAX_GEOMETRY_OUTPUT_PIXELS,
  type GeometryWorkerRequest,
  type GeometryWorkerResponse
} from "./geometryWorker";

function makeTestRgba(width: number, height: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      buf[off] = (x * 7 + y * 3) & 255;
      buf[off + 1] = (x * 5 + y * 11) & 255;
      buf[off + 2] = (x * 13 + y * 2) & 255;
      buf[off + 3] = 255;
    }
  }
  return buf;
}

function dispatchMessage(
  handler: (event: MessageEvent<GeometryWorkerRequest>) => void,
  msg: GeometryWorkerRequest
) {
  handler({ data: msg } as MessageEvent<GeometryWorkerRequest>);
}

describe("geometryWorker cached source & projective warp protocol", () => {
  it("caches preview and apply slots independently and matches warpPerspectiveRgba exactly", () => {
    const responses: Array<{ msg: GeometryWorkerResponse; transfer?: Transferable[] }> = [];
    const handler = createGeometryWorkerHandler((msg, transfer) => {
      responses.push({ msg, transfer });
    });

    const previewW = 64;
    const previewH = 48;
    const previewRgba = makeTestRgba(previewW, previewH);

    const applyW = 128;
    const applyH = 96;
    const applyRgba = makeTestRgba(applyW, applyH);

    dispatchMessage(handler, {
      type: "setSourceImage",
      slot: "preview",
      sourceKey: "preview:1:64x48",
      imageRgba: previewRgba.slice().buffer,
      width: previewW,
      height: previewH
    });

    dispatchMessage(handler, {
      type: "setSourceImage",
      slot: "apply",
      sourceKey: "apply:1:128x96",
      imageRgba: applyRgba.slice().buffer,
      width: applyW,
      height: applyH
    });

    const previewComposed = composeGeometryHomography(previewW, previewH, {
      straightenDeg: 4.5,
      verticalKeystone: 18,
      horizontalKeystone: -10,
      dewarpEnabled: false,
      dewarpQuad: null,
      edgeFill: "auto-crop"
    });

    const applyComposed = composeGeometryHomography(applyW, applyH, {
      straightenDeg: 0,
      verticalKeystone: -22,
      horizontalKeystone: 14,
      dewarpEnabled: false,
      dewarpQuad: null,
      edgeFill: "transparent"
    });

    dispatchMessage(handler, {
      type: "warp",
      requestId: 101,
      slot: "preview",
      sourceKey: "preview:1:64x48",
      dstToSrc: previewComposed.dstToSrc,
      outWidth: previewComposed.outWidth,
      outHeight: previewComposed.outHeight
    });

    dispatchMessage(handler, {
      type: "warp",
      requestId: 102,
      slot: "apply",
      sourceKey: "apply:1:128x96",
      dstToSrc: applyComposed.dstToSrc,
      outWidth: applyComposed.outWidth,
      outHeight: applyComposed.outHeight
    });

    expect(responses).toHaveLength(2);

    const previewExpected = warpPerspectiveRgba(
      previewRgba,
      previewW,
      previewH,
      previewComposed.dstToSrc,
      previewComposed.outWidth,
      previewComposed.outHeight
    );
    const resPreview = responses[0];
    expect(resPreview.msg.type).toBe("warpResult");
    if (resPreview.msg.type === "warpResult") {
      expect(resPreview.msg.requestId).toBe(101);
      expect(resPreview.msg.width).toBe(previewComposed.outWidth);
      expect(resPreview.msg.height).toBe(previewComposed.outHeight);
      expect(resPreview.transfer).toEqual([resPreview.msg.rgba]);
      expect(new Uint8ClampedArray(resPreview.msg.rgba)).toEqual(previewExpected);
    }

    const applyExpected = warpPerspectiveRgba(
      applyRgba,
      applyW,
      applyH,
      applyComposed.dstToSrc,
      applyComposed.outWidth,
      applyComposed.outHeight
    );
    const resApply = responses[1];
    expect(resApply.msg.type).toBe("warpResult");
    if (resApply.msg.type === "warpResult") {
      expect(resApply.msg.requestId).toBe(102);
      expect(resApply.msg.width).toBe(applyComposed.outWidth);
      expect(resApply.msg.height).toBe(applyComposed.outHeight);
      expect(resApply.transfer).toEqual([resApply.msg.rgba]);
      expect(new Uint8ClampedArray(resApply.msg.rgba)).toEqual(applyExpected);
    }
  });

  it("reuses a matching recycleBuffer without stale pixels and falls back cleanly on size mismatch", () => {
    const responses: Array<{ msg: GeometryWorkerResponse; transfer?: Transferable[] }> = [];
    const handler = createGeometryWorkerHandler((msg, transfer) => {
      responses.push({ msg, transfer });
    });

    const w = 60;
    const h = 45;
    const rgba = makeTestRgba(w, h);
    dispatchMessage(handler, {
      type: "setSourceImage",
      slot: "preview",
      sourceKey: "preview:1:60x45",
      imageRgba: rgba.slice().buffer,
      width: w,
      height: h
    });

    const composed = composeGeometryHomography(w, h, {
      straightenDeg: 0,
      verticalKeystone: 25,
      horizontalKeystone: 0,
      dewarpEnabled: false,
      dewarpQuad: null,
      edgeFill: "transparent"
    });

    const dirtyRecycle = new Uint8ClampedArray(composed.outWidth * composed.outHeight * 4);
    dirtyRecycle.fill(200);
    const recycleRef = dirtyRecycle.buffer;

    dispatchMessage(handler, {
      type: "warp",
      requestId: 1,
      slot: "preview",
      sourceKey: "preview:1:60x45",
      dstToSrc: composed.dstToSrc,
      outWidth: composed.outWidth,
      outHeight: composed.outHeight,
      recycleBuffer: recycleRef
    });

    // Wrong-sized recycleBuffer should be ignored cleanly
    const wrongSized = new ArrayBuffer(16);
    dispatchMessage(handler, {
      type: "warp",
      requestId: 2,
      slot: "preview",
      sourceKey: "preview:1:60x45",
      dstToSrc: composed.dstToSrc,
      outWidth: composed.outWidth,
      outHeight: composed.outHeight,
      recycleBuffer: wrongSized
    });

    expect(responses).toHaveLength(2);
    const expected = warpPerspectiveRgba(
      rgba,
      w,
      h,
      composed.dstToSrc,
      composed.outWidth,
      composed.outHeight
    );

    const r1 = responses[0].msg;
    expect(r1.type).toBe("warpResult");
    if (r1.type === "warpResult") {
      expect(r1.rgba).toBe(recycleRef);
      expect(new Uint8ClampedArray(r1.rgba)).toEqual(expected);
    }

    const r2 = responses[1].msg;
    expect(r2.type).toBe("warpResult");
    if (r2.type === "warpResult") {
      expect(r2.rgba).not.toBe(wrongSized);
      expect(new Uint8ClampedArray(r2.rgba)).toEqual(expected);
    }
  });

  it("returns structured SOURCE_MISMATCH before setSourceImage, on key mismatch, and after clearSourceImage", () => {
    const responses: GeometryWorkerResponse[] = [];
    const handler = createGeometryWorkerHandler(msg => responses.push(msg));
    const identity: Matrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

    // Before setSourceImage
    dispatchMessage(handler, {
      type: "warp",
      requestId: 1,
      slot: "preview",
      sourceKey: "preview:1:16x16",
      dstToSrc: identity,
      outWidth: 16,
      outHeight: 16
    });

    const rgba = makeTestRgba(16, 16);
    dispatchMessage(handler, {
      type: "setSourceImage",
      slot: "preview",
      sourceKey: "preview:2:16x16",
      imageRgba: rgba.slice().buffer,
      width: 16,
      height: 16
    });

    // Stale sourceKey
    dispatchMessage(handler, {
      type: "warp",
      requestId: 2,
      slot: "preview",
      sourceKey: "preview:1:16x16",
      dstToSrc: identity,
      outWidth: 16,
      outHeight: 16
    });

    // Clear and request again
    dispatchMessage(handler, { type: "clearSourceImage" });
    dispatchMessage(handler, {
      type: "warp",
      requestId: 3,
      slot: "preview",
      sourceKey: "preview:2:16x16",
      dstToSrc: identity,
      outWidth: 16,
      outHeight: 16
    });

    expect(responses).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const res = responses[i];
      expect(res.type).toBe("error");
      if (res.type === "error") {
        expect(res.requestId).toBe(i + 1);
        expect(res.code).toBe("SOURCE_MISMATCH");
      }
    }
  });

  it("coalesces 30 rapid keystone updates into single-flight worker jobs and drops stale responses", async () => {
    const width = 64;
    const height = 48;
    const rgba = makeTestRgba(width, height);
    const sourceKey = "preview:1:64x48";

    let setSourceCount = 0;
    let warpJobCount = 0;
    const pendingDeliveries: Array<() => void> = [];
    const listeners = new Set<(res: GeometryWorkerResponse) => void>();

    const workerHandler = createGeometryWorkerHandler(res => {
      pendingDeliveries.push(() => {
        for (const fn of listeners) fn(res);
      });
    });

    const postToWorker = (msg: GeometryWorkerRequest) => {
      if (msg.type === "setSourceImage") setSourceCount += 1;
      if (msg.type === "warp") warpJobCount += 1;
      dispatchMessage(workerHandler, msg);
    };

    let cachedWorkerKey: string | null = null;
    let reqId = 0;
    let epoch = 0;
    let inFlight = false;
    let pendingJob: { dstToSrc: Matrix3x3; outW: number; outH: number; epoch: number } | null = null;
    let settledPixels: Uint8ClampedArray | null = null;
    let paintedCount = 0;

    const runJob = (job: { dstToSrc: Matrix3x3; outW: number; outH: number; epoch: number }) => {
      const requestId = ++reqId;
      if (cachedWorkerKey !== sourceKey) {
        postToWorker({
          type: "setSourceImage",
          slot: "preview",
          sourceKey,
          imageRgba: rgba.slice().buffer,
          width,
          height
        });
        cachedWorkerKey = sourceKey;
      }
      return new Promise<void>(resolve => {
        const onMsg = (msg: GeometryWorkerResponse) => {
          if (msg.requestId !== requestId) return;
          listeners.delete(onMsg);
          if (msg.type === "warpResult" && job.epoch === epoch) {
            settledPixels = new Uint8ClampedArray(msg.rgba);
            paintedCount += 1;
          }
          resolve();
        };
        listeners.add(onMsg);
        postToWorker({
          type: "warp",
          requestId,
          slot: "preview",
          sourceKey,
          dstToSrc: job.dstToSrc,
          outWidth: job.outW,
          outHeight: job.outH
        });
      });
    };

    const flush = async () => {
      if (inFlight || !pendingJob) return;
      const next = pendingJob;
      pendingJob = null;
      inFlight = true;
      try {
        await runJob(next);
      } finally {
        inFlight = false;
        if (pendingJob) {
          void flush();
        }
      }
    };

    // Fire 30 rapid keystone drag ticks (-30 .. +28)
    for (let i = 0; i < 30; i++) {
      const vKey = -30 + i * 2;
      const composed = composeGeometryHomography(width, height, {
        straightenDeg: 0,
        verticalKeystone: vKey,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "auto-crop"
      });
      pendingJob = {
        dstToSrc: composed.dstToSrc,
        outW: composed.outWidth,
        outH: composed.outHeight,
        epoch
      };
      if (!inFlight) {
        void flush();
      }
    }

    // Drain async deliveries
    while (pendingDeliveries.length > 0) {
      pendingDeliveries.shift()!();
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(setSourceCount).toBe(1);
    expect(warpJobCount).toBeLessThanOrEqual(2);
    expect(paintedCount).toBeLessThanOrEqual(2);

    const finalComposed = composeGeometryHomography(width, height, {
      straightenDeg: 0,
      verticalKeystone: -30 + 29 * 2,
      horizontalKeystone: 0,
      dewarpEnabled: false,
      dewarpQuad: null,
      edgeFill: "auto-crop"
    });
    const expectedFinal = warpPerspectiveRgba(
      rgba,
      width,
      height,
      finalComposed.dstToSrc,
      finalComposed.outWidth,
      finalComposed.outHeight
    );
    expect(settledPixels).toEqual(expectedFinal);

    // Also verify stale epoch response is dropped when preview is cancelled mid-flight
    const beforeStaleCount = paintedCount;
    pendingJob = {
      dstToSrc: finalComposed.dstToSrc,
      outW: finalComposed.outWidth,
      outH: finalComposed.outHeight,
      epoch
    };
    void flush();
    // Simulate clearEditPreviewCanvas() bumping epoch before worker responds
    epoch += 1;
    while (pendingDeliveries.length > 0) {
      pendingDeliveries.shift()!();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(paintedCount).toBe(beforeStaleCount);
  });

  it("rejects non-finite, non-positive, and oversized output dimensions before allocating", () => {
    const responses: GeometryWorkerResponse[] = [];
    const handler = createGeometryWorkerHandler(msg => responses.push(msg));
    const identity: Matrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

    const rgba = makeTestRgba(8, 8);
    dispatchMessage(handler, {
      type: "setSourceImage",
      slot: "preview",
      sourceKey: "preview:1:8x8",
      imageRgba: rgba.slice().buffer,
      width: 8,
      height: 8
    });

    const badSizes: Array<[number, number]> = [
      [NaN, 16],
      [16, Infinity],
      [0, 16],
      [-4, 16],
      [MAX_GEOMETRY_OUTPUT_DIM + 1, 16],
      [8192, Math.ceil(MAX_GEOMETRY_OUTPUT_PIXELS / 8192) + 1]
    ];

    badSizes.forEach(([outWidth, outHeight], idx) => {
      dispatchMessage(handler, {
        type: "warp",
        requestId: 500 + idx,
        slot: "preview",
        sourceKey: "preview:1:8x8",
        dstToSrc: identity,
        outWidth,
        outHeight
      });
    });

    expect(responses).toHaveLength(badSizes.length);
    for (const res of responses) {
      expect(res.type).toBe("error");
      if (res.type === "error") {
        expect(res.code).toBe("INVALID_DIMENSIONS");
      }
    }
  });

  it("handles warpField requests on preview and apply slots with buffer recycling and dimension guards", () => {
    const responses: Array<{ msg: GeometryWorkerResponse; transfer?: Transferable[] }> = [];
    const handler = createGeometryWorkerHandler((msg, transfer) => {
      responses.push({ msg, transfer });
    });

    const previewW = 48;
    const previewH = 36;
    const previewRgba = makeTestRgba(previewW, previewH);
    const applyW = 96;
    const applyH = 72;
    const applyRgba = makeTestRgba(applyW, applyH);

    dispatchMessage(handler, {
      type: "setSourceImage",
      slot: "preview",
      sourceKey: "preview:1:48x36",
      imageRgba: previewRgba.slice().buffer,
      width: previewW,
      height: previewH
    });
    dispatchMessage(handler, {
      type: "setSourceImage",
      slot: "apply",
      sourceKey: "apply:1:96x72",
      imageRgba: applyRgba.slice().buffer,
      width: applyW,
      height: applyH
    });

    const mesh = { gridSize: 4 as const, points: createPresetMeshPoints(4, "arch") };
    const liq = createLiquifyField(applyW, applyH, 32);
    applyLiquifyBrushStamp(liq, {
      brush: "push",
      centerX: 0.5,
      centerY: 0.5,
      deltaX: 0.06,
      deltaY: -0.04,
      radiusPx: 20,
      imageWidth: applyW,
      imageHeight: applyH,
      strength: 70,
      density: 60
    });

    const recycle = new Uint8ClampedArray(previewW * previewH * 4);
    recycle.fill(177);
    const recycleRef = recycle.buffer;

    dispatchMessage(handler, {
      type: "warpField",
      requestId: 701,
      slot: "preview",
      sourceKey: "preview:1:48x36",
      outWidth: previewW,
      outHeight: previewH,
      mesh,
      liquify: { width: liq.width, height: liq.height, field: liq.data.slice().buffer },
      recycleBuffer: recycleRef
    });

    dispatchMessage(handler, {
      type: "warpField",
      requestId: 702,
      slot: "apply",
      sourceKey: "apply:1:96x72",
      outWidth: applyW,
      outHeight: applyH,
      mesh,
      liquify: { width: liq.width, height: liq.height, field: liq.data.slice().buffer }
    });

    // Oversized dimension guard
    dispatchMessage(handler, {
      type: "warpField",
      requestId: 703,
      slot: "apply",
      sourceKey: "apply:1:96x72",
      outWidth: MAX_GEOMETRY_OUTPUT_DIM + 1,
      outHeight: 16,
      mesh
    });

    // Source mismatch guard
    dispatchMessage(handler, {
      type: "warpField",
      requestId: 704,
      slot: "preview",
      sourceKey: "preview:stale",
      outWidth: previewW,
      outHeight: previewH,
      mesh
    });

    expect(responses).toHaveLength(4);

    const expectedPreview = warpFieldRgba(previewRgba, previewW, previewH, previewW, previewH, {
      mesh,
      liquify: liq
    });
    const rPreview = responses[0].msg;
    expect(rPreview.type).toBe("warpResult");
    if (rPreview.type === "warpResult") {
      expect(rPreview.rgba).toBe(recycleRef);
      expect(new Uint8ClampedArray(rPreview.rgba)).toEqual(expectedPreview);
    }

    const expectedApply = warpFieldRgba(applyRgba, applyW, applyH, applyW, applyH, {
      mesh,
      liquify: liq
    });
    const rApply = responses[1].msg;
    expect(rApply.type).toBe("warpResult");
    if (rApply.type === "warpResult") {
      expect(new Uint8ClampedArray(rApply.rgba)).toEqual(expectedApply);
    }

    const rInvalid = responses[2].msg;
    expect(rInvalid.type).toBe("error");
    if (rInvalid.type === "error") {
      expect(rInvalid.code).toBe("INVALID_DIMENSIONS");
    }

    const rMismatch = responses[3].msg;
    expect(rMismatch.type).toBe("error");
    if (rMismatch.type === "error") {
      expect(rMismatch.code).toBe("SOURCE_MISMATCH");
    }
  });
});
