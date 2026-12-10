import { describe, expect, it, vi } from "vitest";
import { applyCanvasAdjustments, applyPixelAdjustments, DEFAULT_ADJUSTMENTS } from "./imageOps";

describe("applyPixelAdjustments", () => {
  it("converts to grayscale while preserving alpha", () => {
    const src = new Uint8ClampedArray([200, 100, 50, 140]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, grayscale: true });
    expect(out[0]).toBe(out[1]);
    expect(out[1]).toBe(out[2]);
    expect(out[3]).toBe(140);
  });

  it("applies selective adjustments only to masked pixels", () => {
    const src = new Uint8ClampedArray([
      100, 100, 100, 255,
      100, 100, 100, 255
    ]);
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255, // untouched
      0, 0, 0, 255 // adjusted
    ]);
    const out = applyPixelAdjustments(src, 2, 1, { ...DEFAULT_ADJUSTMENTS, brightness: 50 }, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 100, 100, 255]);
    expect(out[4]).toBeGreaterThan(200);
  });

  it("pixelates blocks cleanly", () => {
    const src = new Uint8ClampedArray([
      10, 10, 10, 255, 200, 200, 200, 255,
      10, 10, 10, 255, 200, 200, 200, 255
    ]);
    const out = applyPixelAdjustments(src, 2, 2, { ...DEFAULT_ADJUSTMENTS, pixelate: 2 });
    // Center sample (1,1) is 200 across the whole 2x2 block
    expect(out[0]).toBe(200);
    expect(out[4]).toBe(200);
  });

  it("returns an exclusively owned ArrayBuffer-backed array with byteOffset 0", () => {
    const src = new Uint8ClampedArray([120, 80, 40, 255]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, brightness: 10 });
    expect(out.buffer).toBeInstanceOf(ArrayBuffer);
    expect(out.byteOffset).toBe(0);
    expect(out.byteLength).toBe(out.buffer.byteLength);
    expect(out.buffer).not.toBe(src.buffer);
  });
});

describe("applyCanvasAdjustments", () => {
  it("preserves pixel output and wraps adjusted buffer in ImageData without extra cloning", () => {
    const srcPixels = new Uint8ClampedArray([200, 100, 50, 140, 20, 40, 60, 255]);
    const adj = { ...DEFAULT_ADJUSTMENTS, grayscale: true };
    const expected = applyPixelAdjustments(srcPixels, 2, 1, adj);

    const OriginalUint8ClampedArray = globalThis.Uint8ClampedArray;
    const allocated: Uint8ClampedArray[] = [];
    const TrackingUint8ClampedArray = new Proxy(OriginalUint8ClampedArray, {
      construct(target, args, newTarget) {
        const instance = Reflect.construct(target, args, newTarget) as Uint8ClampedArray;
        allocated.push(instance);
        return instance;
      }
    });

    let putData: { data: Uint8ClampedArray; width: number; height: number } | null = null;
    class FakeImageData {
      data: Uint8ClampedArray<ArrayBuffer>;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }

    const createFakeCanvas = () => {
      const ctx = {
        filter: "none",
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: srcPixels, width: 2, height: 1 })),
        putImageData: vi.fn((imgData: FakeImageData) => {
          putData = imgData;
        })
      };
      return {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ctx)
      };
    };

    vi.stubGlobal("Uint8ClampedArray", TrackingUint8ClampedArray);
    vi.stubGlobal("ImageData", FakeImageData);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => createFakeCanvas())
    });

    try {
      const srcCanvas = { width: 2, height: 1 } as unknown as HTMLCanvasElement;
      applyCanvasAdjustments(srcCanvas, adj);

      expect(allocated).toHaveLength(1);
      expect(putData).not.toBeNull();
      expect(putData!.data).toBe(allocated[0]);
      expect(putData!.data.buffer).toBeInstanceOf(ArrayBuffer);
      expect(putData!.data.byteOffset).toBe(0);
      expect(Array.from(putData!.data)).toEqual(Array.from(expected));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
