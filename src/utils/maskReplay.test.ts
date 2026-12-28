import { describe, expect, it } from "vitest";
import { MAX_MASK_COMMANDS, type MaskCommand } from "../types/document";
import type { Rect } from "./maskRoi";
import {
  drawCommand,
  drawStrokePath,
  MAX_STROKE_SEGMENT_STEPS,
  MAX_STROKE_TOTAL_STEPS,
  replayMaskCommands,
  scanMaskBoundsFromCanvas,
  stepMaskCommand
} from "./maskReplay";
import { computeMaskBoundsFromRgba, computeMorphDirtyRect } from "./maskSelection";

interface RecordedCanvas {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  getImageDataCalls: Rect[];
  ctx: CanvasRenderingContext2D;
}

function createMockMaskCanvas(width: number, height: number): RecordedCanvas {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255);
  const getImageDataCalls: Rect[] = [];

  const fillColor = (style: string): number => (style === "black" || style.startsWith("rgba(0,0,0") ? 0 : 255);

  let currentFillStyle = "white";

  const ctx = {
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(val: string) {
      currentFillStyle = val;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const val = fillColor(currentFillStyle);
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const off = (py * width + px) * 4;
          data[off] = val;
          data[off + 1] = val;
          data[off + 2] = val;
          data[off + 3] = 255;
        }
      }
    },
    drawImage(src: { data?: Uint8ClampedArray }, dx: number, dy: number) {
      if (src.data && dx === 0 && dy === 0) {
        data.set(src.data);
      }
    },
    getImageData(x: number, y: number, w: number, h: number) {
      getImageDataCalls.push({ x, y, w, h });
      const out = new Uint8ClampedArray(w * h * 4);
      const rowBytes = w * 4;
      for (let py = 0; py < h; py++) {
        const start = ((y + py) * width + x) * 4;
        out.set(data.subarray(start, start + rowBytes), py * rowBytes);
      }
      return { data: out, width: w, height: h };
    },
    putImageData(
      img: { data: Uint8ClampedArray; width: number; height: number },
      dx: number,
      dy: number,
      dirtyX?: number,
      dirtyY?: number,
      dirtyW?: number,
      dirtyH?: number
    ) {
      const sx = dirtyX ?? 0;
      const sy = dirtyY ?? 0;
      const sw = dirtyW ?? img.width;
      const sh = dirtyH ?? img.height;
      const rowBytes = sw * 4;
      for (let py = 0; py < sh; py++) {
        const srcStart = ((sy + py) * img.width + sx) * 4;
        const dstStart = ((dy + sy + py) * width + (dx + sx)) * 4;
        data.set(img.data.subarray(srcStart, srcStart + rowBytes), dstStart);
      }
    }
  } as unknown as CanvasRenderingContext2D;

  return { width, height, data, getImageDataCalls, ctx };
}

describe("replayMaskCommands and drawCommand bounds tracking", () => {
  it("passes tracked knownBounds into morph commands and avoids full-canvas scans", () => {
    const width = 1024;
    const height = 768;
    const canvas = createMockMaskCanvas(width, height);
    const boxRect: Rect = { x: 300, y: 200, w: 60, h: 50 };

    const commands: MaskCommand[] = [
      { kind: "box", rect: boxRect },
      { kind: "morph", op: "grow", radius: 4 }
    ];

    const replayedBounds = replayMaskCommands(canvas.ctx, width, height, commands);
    const fullScanBounds = computeMaskBoundsFromRgba(canvas.data, width, height);

    expect(replayedBounds).toEqual(fullScanBounds);
    expect(replayedBounds).toEqual({ x: 296, y: 196, w: 68, h: 58 });

    const expectedDirty = computeMorphDirtyRect(boxRect, width, height, "grow", 4)!;
    // Only the morph dirtyRect should have been read — zero full-canvas getImageData calls
    expect(canvas.getImageDataCalls).toEqual([expectedDirty]);
  });

  it("chains multiple morph commands using updated tight nextBounds without full-canvas scans", () => {
    const width = 800;
    const height = 600;
    const canvas = createMockMaskCanvas(width, height);
    const boxRect: Rect = { x: 100, y: 100, w: 40, h: 40 };

    const commands: MaskCommand[] = [
      { kind: "box", rect: boxRect },
      { kind: "morph", op: "grow", radius: 5 },
      { kind: "morph", op: "shrink", radius: 2 }
    ];

    const replayedBounds = replayMaskCommands(canvas.ctx, width, height, commands);
    const fullScanBounds = computeMaskBoundsFromRgba(canvas.data, width, height);

    expect(replayedBounds).toEqual(fullScanBounds);
    expect(canvas.getImageDataCalls).toHaveLength(2);
    for (const call of canvas.getImageDataCalls) {
      expect(call.w).toBeLessThan(width);
      expect(call.h).toBeLessThan(height);
    }
  });

  it("bounds the final scan after destructive subtract patch commands instead of scanning full canvas", () => {
    const width = 1000;
    const height = 800;
    const canvas = createMockMaskCanvas(width, height);
    const boxRect: Rect = { x: 200, y: 150, w: 80, h: 60 };
    const subRect: Rect = { x: 200, y: 150, w: 30, h: 60 };
    const subData = new Uint8Array(subRect.w * subRect.h).fill(1);

    const commands: MaskCommand[] = [
      { kind: "box", rect: boxRect },
      { kind: "patch", rect: subRect, data: subData, mode: "subtract" }
    ];

    const replayedBounds = replayMaskCommands(canvas.ctx, width, height, commands);
    const fullScanBounds = computeMaskBoundsFromRgba(canvas.data, width, height);

    expect(replayedBounds).toEqual(fullScanBounds);
    expect(replayedBounds).toEqual({ x: 230, y: 150, w: 50, h: 60 });
    // First getImageData is from applyMaskPatchToCanvas(subRect); second is bounded final scan(boxRect)
    expect(canvas.getImageDataCalls).toEqual([subRect, boxRect]);
  });

  it("uses checkpointBounds when replaying commands on top of a checkpoint mask", () => {
    const width = 640;
    const height = 480;
    const checkpoint = createMockMaskCanvas(width, height);
    const cpBox: Rect = { x: 120, y: 90, w: 32, h: 32 };
    const cpState = stepMaskCommand(
      checkpoint.ctx,
      { kind: "box", rect: cpBox },
      width,
      height,
      { bounds: null, known: true, needsRescan: false }
    );
    expect(cpState.bounds).toEqual(cpBox);

    const mask = createMockMaskCanvas(width, height);
    const replayedBounds = replayMaskCommands(
      mask.ctx,
      width,
      height,
      [{ kind: "morph", op: "grow", radius: 3 }],
      {
        checkpointMask: checkpoint as unknown as HTMLCanvasElement,
        checkpointBounds: cpState.bounds
      }
    );

    const fullScanBounds = computeMaskBoundsFromRgba(mask.data, width, height);
    expect(replayedBounds).toEqual(fullScanBounds);
    expect(mask.getImageDataCalls).toEqual([computeMorphDirtyRect(cpBox, width, height, "grow", 3)!]);
  });

  it("drawCommand passes knownBounds to morph and returns nextBounds", () => {
    const width = 400;
    const height = 300;
    const canvas = createMockMaskCanvas(width, height);
    const boxRect: Rect = { x: 50, y: 60, w: 20, h: 20 };
    drawCommand(canvas.ctx, { kind: "box", rect: boxRect }, width, height);

    const morphRes = drawCommand(canvas.ctx, { kind: "morph", op: "shrink", radius: 2 }, width, height, boxRect);
    expect(morphRes.nextBounds).toEqual(computeMaskBoundsFromRgba(canvas.data, width, height));
    expect(morphRes.nextBounds).toEqual({ x: 52, y: 62, w: 16, h: 16 });
    expect(canvas.getImageDataCalls).toEqual([computeMorphDirtyRect(boxRect, width, height, "shrink", 2)!]);
  });

  it("scanMaskBoundsFromCanvas skips readback when searchRect is null and clamps when searchRect is provided", () => {
    const width = 500;
    const height = 400;
    const canvas = createMockMaskCanvas(width, height);
    drawCommand(canvas.ctx, { kind: "box", rect: { x: 40, y: 50, w: 20, h: 10 } }, width, height);

    expect(scanMaskBoundsFromCanvas(canvas.ctx, width, height, null)).toBeNull();
    expect(canvas.getImageDataCalls).toHaveLength(0);

    const bounded = scanMaskBoundsFromCanvas(canvas.ctx, width, height, { x: 30, y: 40, w: 50, h: 40 });
    expect(bounded).toEqual({ x: 40, y: 50, w: 20, h: 10 });
    expect(canvas.getImageDataCalls).toEqual([{ x: 30, y: 40, w: 50, h: 40 }]);
  });

  it("caps per-segment and total soft-stroke dab iterations in drawStrokePath", () => {
    let gradientCalls = 0;
    const mockCtx = {
      fillStyle: "",
      createRadialGradient() {
        gradientCalls += 1;
        return { addColorStop() {} };
      },
      beginPath() {},
      arc() {},
      fill() {}
    } as unknown as CanvasRenderingContext2D;

    // Single extreme segment: 1 initial dab + MAX_STROKE_SEGMENT_STEPS interpolated dabs
    drawStrokePath(
      mockCtx,
      [
        { x: 0, y: 0 },
        { x: 200_000, y: 0 }
      ],
      2,
      false,
      50,
      100
    );
    expect(gradientCalls).toBe(1 + MAX_STROKE_SEGMENT_STEPS);

    // Multi-segment extreme stroke: capped at 1 initial dab + MAX_STROKE_TOTAL_STEPS
    gradientCalls = 0;
    const extremePoints = Array.from({ length: 10 }, (_, idx) => ({
      x: idx % 2 === 0 ? 0 : 200_000,
      y: 0
    }));
    drawStrokePath(mockCtx, extremePoints, 2, false, 50, 100);
    expect(gradientCalls).toBe(1 + MAX_STROKE_TOTAL_STEPS);
  });

  it("ignores non-finite coordinates and invalid brush parameters in drawStrokePath", () => {
    let gradientCalls = 0;
    const mockCtx = {
      fillStyle: "",
      createRadialGradient() {
        gradientCalls += 1;
        return { addColorStop() {} };
      },
      beginPath() {},
      arc() {},
      fill() {}
    } as unknown as CanvasRenderingContext2D;

    drawStrokePath(
      mockCtx,
      [
        { x: Number.NaN, y: 0 },
        { x: Number.POSITIVE_INFINITY, y: 0 }
      ],
      2,
      false,
      50,
      100
    );
    expect(gradientCalls).toBe(0);

    drawStrokePath(mockCtx, [{ x: 0, y: 0 }], Number.NaN, false, 50, 100);
    expect(gradientCalls).toBe(0);
  });

  it("caps replayed commands at MAX_MASK_COMMANDS in replayMaskCommands", () => {
    const width = 32;
    const height = 32;
    const canvas = createMockMaskCanvas(width, height);
    const commands: MaskCommand[] = Array.from({ length: MAX_MASK_COMMANDS + 25 }, (_, idx) =>
      idx < MAX_MASK_COMMANDS ? { kind: "clear" } : { kind: "selectAll" }
    );

    const bounds = replayMaskCommands(canvas.ctx, width, height, commands);
    // The trailing selectAll commands beyond MAX_MASK_COMMANDS must not be executed
    expect(bounds).toBeNull();
  });

  it("replays linearGradient, radialGradient, and feather commands with continuous 0..255 values and accurate bounds", () => {
    const width = 80;
    const height = 80;
    const canvas = createMockMaskCanvas(width, height);
    // Attach createImageData to the mock context for gradient rendering
    (canvas.ctx as unknown as { createImageData: (w: number, h: number) => ImageData }).createImageData = (
      w: number,
      h: number
    ) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) as ImageData;

    const linBounds = replayMaskCommands(canvas.ctx, width, height, [
      { kind: "linearGradient", start: { x: 0, y: 10 }, end: { x: 0, y: 50 }, feather: 0 }
    ]);
    expect(linBounds).not.toBeNull();
    expect(canvas.data[(5 * width + 40) * 4]).toBe(0);
    expect(canvas.data[(30 * width + 40) * 4]).toBeGreaterThan(100);
    expect(canvas.data[(30 * width + 40) * 4]).toBeLessThan(155);
    expect(canvas.data[(70 * width + 40) * 4]).toBe(255);

    const radBounds = replayMaskCommands(canvas.ctx, width, height, [
      { kind: "radialGradient", center: { x: 40, y: 40 }, radius: 10, feather: 15 }
    ]);
    expect(radBounds).not.toBeNull();
    expect(canvas.data[(40 * width + 40) * 4]).toBe(0);
    expect(canvas.data[(40 * width + 58) * 4]).toBeGreaterThan(20);
    expect(canvas.data[(40 * width + 58) * 4]).toBeLessThan(235);
    expect(canvas.data[(40 * width + 75) * 4]).toBe(255);

    const featherBounds = replayMaskCommands(canvas.ctx, width, height, [
      { kind: "box", rect: { x: 25, y: 25, w: 30, h: 30 } },
      { kind: "feather", radius: 10 }
    ]);
    expect(featherBounds).not.toBeNull();
    // Edge of feathered box must have continuous intermediate values (not binary 0/255)
    const edgeVal = canvas.data[(40 * width + 25) * 4];
    expect(edgeVal).toBeGreaterThan(0);
    expect(edgeVal).toBeLessThan(255);
  });

  it("replays replaceMask from a compact single-channel Uint8Array with exact bounds and undo recovery", () => {
    const width = 40;
    const height = 30;
    const canvas = createMockMaskCanvas(width, height);
    (canvas.ctx as unknown as { createImageData: (w: number, h: number) => ImageData }).createImageData = (
      w: number,
      h: number
    ) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) as ImageData;

    const copied = new Uint8Array(width * height).fill(255);
    // Mark a 10x8 region at (5, 4) with partial feather values and solid core
    for (let y = 4; y < 12; y++) {
      for (let x = 5; x < 15; x++) {
        copied[y * width + x] = x === 5 ? 128 : 0;
      }
    }

    const commands: MaskCommand[] = [
      { kind: "box", rect: { x: 20, y: 15, w: 10, h: 10 } },
      { kind: "replaceMask", width, height, data: copied }
    ];

    // Full replay applies replaceMask over the prior box without extra getImageData calls
    const replacedBounds = replayMaskCommands(canvas.ctx, width, height, commands);
    expect(replacedBounds).toEqual({ x: 5, y: 4, w: 10, h: 8 });
    expect(replacedBounds).toEqual(computeMaskBoundsFromRgba(canvas.data, width, height));
    expect(canvas.data[(4 * width + 5) * 4]).toBe(128);
    expect(canvas.data[(6 * width + 8) * 4]).toBe(0);
    // Prior box area is overwritten to unselected (255)
    expect(canvas.data[(20 * width + 25) * 4]).toBe(255);
    expect(canvas.getImageDataCalls).toHaveLength(0);

    // Simulating undo (replaying prefix before replaceMask) restores the prior local mask
    const undoneBounds = replayMaskCommands(canvas.ctx, width, height, commands.slice(0, 1));
    expect(undoneBounds).toEqual({ x: 20, y: 15, w: 10, h: 10 });
    expect(canvas.data[(20 * width + 25) * 4]).toBe(0);
    expect(canvas.data[(6 * width + 8) * 4]).toBe(255);
  });

  it("handles empty or mismatched-dimension replaceMask buffers safely", () => {
    const width = 20;
    const height = 20;
    const canvas = createMockMaskCanvas(width, height);
    (canvas.ctx as unknown as { createImageData: (w: number, h: number) => ImageData }).createImageData = (
      w: number,
      h: number
    ) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) as ImageData;

    const emptyBounds = replayMaskCommands(canvas.ctx, width, height, [
      { kind: "replaceMask", width, height, data: new Uint8Array(width * height).fill(255) }
    ]);
    expect(emptyBounds).toBeNull();

    const smaller = new Uint8Array(6 * 6).fill(255);
    smaller[2 * 6 + 3] = 0;
    const clampedBounds = replayMaskCommands(canvas.ctx, width, height, [
      { kind: "replaceMask", width: 6, height: 6, data: smaller }
    ]);
    expect(clampedBounds).toEqual({ x: 3, y: 2, w: 1, h: 1 });
  });

  it("inverts a feathered linearGradient cleanly without extra blur when replayed", () => {
    const width = 60;
    const height = 60;
    const direct = createMockMaskCanvas(width, height);
    const inverted = createMockMaskCanvas(width, height);
    for (const c of [direct, inverted]) {
      (c.ctx as unknown as { createImageData: (w: number, h: number) => ImageData }).createImageData = (
        w: number,
        h: number
      ) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }) as ImageData;
    }

    const gradCmd: MaskCommand = {
      kind: "linearGradient",
      start: { x: 0, y: 15 },
      end: { x: 0, y: 45 },
      feather: 12
    };
    replayMaskCommands(direct.ctx, width, height, [gradCmd]);
    replayMaskCommands(inverted.ctx, width, height, [gradCmd, { kind: "invert" }]);

    // Every pixel in the inverted feathered linear gradient must be exact 255 - direct[i] (no secondary blur)
    for (let i = 0; i < direct.data.length; i += 4) {
      expect(inverted.data[i]).toBe(255 - direct.data[i]);
    }
  });
});
