import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_SPLIT_PCT,
  MIN_SPLIT_PCT,
  clampSplitPercent,
  composeComparisonCanvas,
  computeAspectSafeRect,
  computeComparisonDimensions,
  releaseCanvas,
  renderSplitComparisonFrame
} from "./comparisonExport";
import { MAX_DIMENSION } from "./exportValidation";

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  return { width, height } as HTMLCanvasElement;
}

describe("clampSplitPercent", () => {
  it("clamps split percentages to [5, 95] and handles non-finite inputs", () => {
    expect(clampSplitPercent(0)).toBe(MIN_SPLIT_PCT);
    expect(clampSplitPercent(-20)).toBe(MIN_SPLIT_PCT);
    expect(clampSplitPercent(100)).toBe(MAX_SPLIT_PCT);
    expect(clampSplitPercent(40.4)).toBe(40);
    expect(clampSplitPercent(Number.NaN)).toBe(50);
  });
});

describe("computeComparisonDimensions", () => {
  it("computes side-by-side dimensions with gap", () => {
    const dims = computeComparisonDimensions(1000, 800, 1000, 800, "side-by-side", 12);
    expect(dims).toEqual({
      width: 2012,
      height: 800,
      panelWidth: 1000,
      panelHeight: 800,
      gap: 12
    });
  });

  it("computes stacked dimensions with gap", () => {
    const dims = computeComparisonDimensions(1000, 800, 1000, 800, "stacked", 10);
    expect(dims).toEqual({
      width: 1000,
      height: 1610,
      panelWidth: 1000,
      panelHeight: 800,
      gap: 10
    });
  });

  it("computes split dimensions with zero gap", () => {
    const dims = computeComparisonDimensions(1200, 900, 1000, 800, "split", 12);
    expect(dims).toEqual({
      width: 1000,
      height: 800,
      panelWidth: 1000,
      panelHeight: 800,
      gap: 0
    });
  });

  it("clamps large side-by-side outputs within MAX_DIMENSION proportionally", () => {
    const dims = computeComparisonDimensions(6000, 4000, 6000, 4000, "side-by-side", 20);
    expect(dims.width).toBeLessThanOrEqual(MAX_DIMENSION);
    expect(dims.height).toBeLessThanOrEqual(MAX_DIMENSION);
    expect(dims.panelWidth * 2 + dims.gap).toBe(dims.width);
    expect(dims.panelHeight).toBeGreaterThan(2000);
  });

  it("clamps large stacked outputs within MAX_DIMENSION proportionally", () => {
    const dims = computeComparisonDimensions(4000, 6000, 4000, 6000, "stacked", 20);
    expect(dims.width).toBeLessThanOrEqual(MAX_DIMENSION);
    expect(dims.height).toBeLessThanOrEqual(MAX_DIMENSION);
    expect(dims.panelHeight * 2 + dims.gap).toBe(dims.height);
  });
});

describe("computeAspectSafeRect", () => {
  it("fits mismatched source aspect ratio inside destination without stretching in contain mode", () => {
    // Original 1600x800 (2:1) drawn into cropped 400x400 (1:1) panel
    const rect = computeAspectSafeRect(1600, 800, 0, 0, 400, 400, "contain");
    expect(rect).toEqual({
      sx: 0,
      sy: 0,
      sw: 1600,
      sh: 800,
      dx: 0,
      dy: 100,
      dw: 400,
      dh: 200
    });
    expect(rect.dw / rect.dh).toBeCloseTo(1600 / 800);
  });

  it("crops mismatched source aspect ratio cleanly without stretching in cover mode", () => {
    // Original 1600x800 (2:1) covering 400x400 (1:1) panel
    const rect = computeAspectSafeRect(1600, 800, 10, 20, 400, 400, "cover");
    expect(rect).toEqual({
      sx: 400,
      sy: 0,
      sw: 800,
      sh: 800,
      dx: 10,
      dy: 20,
      dw: 400,
      dh: 400
    });
    expect(rect.sw / rect.sh).toBeCloseTo(rect.dw / rect.dh);
  });
});

describe("composeComparisonCanvas", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupMockCanvas() {
    const calls = {
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      fillText: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      measureText: vi.fn((t: string) => ({ width: t.length * 8 }))
    };
    const ctx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "",
      textAlign: "",
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "",
      ...calls
    };
    const createdCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ctx)
    };
    vi.stubGlobal("document", {
      createElement: vi.fn(() => createdCanvas)
    });
    return { ctx, calls, createdCanvas };
  }

  it("renders side-by-side layout with BEFORE and AFTER badges and aspect-safe framing", () => {
    const { calls } = setupMockCanvas();
    // Original is 800x400 (2:1), cropped result is 400x400 (1:1)
    const before = makeCanvas(800, 400);
    const after = makeCanvas(400, 400);

    const out = composeComparisonCanvas(before, after, {
      layout: "side-by-side",
      gap: 10,
      showLabels: true,
      bgColor: "#0f1419"
    });

    expect(out.width).toBe(810);
    expect(out.height).toBe(400);
    expect(calls.fillRect).toHaveBeenCalledWith(0, 0, 810, 400);
    // Before panel (0..400, 0..400): 800x400 contained -> 400x200 centered at y=100
    expect(calls.drawImage).toHaveBeenNthCalledWith(1, before, 0, 0, 800, 400, 0, 100, 400, 200);
    // After panel (410..810, 0..400): 400x400 exact fit at x=410
    expect(calls.drawImage).toHaveBeenNthCalledWith(2, after, 0, 0, 400, 400, 410, 0, 400, 400);
    expect(calls.fillText).toHaveBeenCalledTimes(2);
    expect(calls.fillText.mock.calls[0][0]).toBe("BEFORE");
    expect(calls.fillText.mock.calls[1][0]).toBe("AFTER");
  });

  it("renders stacked layout without badges when showLabels is false", () => {
    const { calls } = setupMockCanvas();
    const before = makeCanvas(600, 400);
    const after = makeCanvas(600, 400);

    const out = composeComparisonCanvas(before, after, {
      layout: "stacked",
      gap: 8,
      showLabels: false,
      bgColor: "transparent"
    });

    expect(out.width).toBe(600);
    expect(out.height).toBe(808);
    expect(calls.fillRect).not.toHaveBeenCalled();
    expect(calls.drawImage).toHaveBeenNthCalledWith(1, before, 0, 0, 600, 400, 0, 0, 600, 400);
    expect(calls.drawImage).toHaveBeenNthCalledWith(2, after, 0, 0, 600, 400, 0, 408, 600, 400);
    expect(calls.fillText).not.toHaveBeenCalled();
  });

  it("renders split layout clipped at splitPct with divider line and optional labels", () => {
    const { calls } = setupMockCanvas();
    const before = makeCanvas(1000, 500);
    const after = makeCanvas(1000, 500);

    const out = composeComparisonCanvas(before, after, {
      layout: "split",
      splitPct: 40,
      showLabels: true,
      bgColor: "#000000"
    });

    expect(out.width).toBe(1000);
    expect(out.height).toBe(500);
    expect(calls.rect).toHaveBeenCalledWith(0, 0, 400, 500);
    expect(calls.rect).toHaveBeenCalledWith(400, 0, 600, 500);
    expect(calls.clip).toHaveBeenCalledTimes(2);
    expect(calls.drawImage).toHaveBeenCalledTimes(2);
    expect(calls.fillText).toHaveBeenCalledTimes(2);
    // Background fill + 2 divider strokes (shadow + crisp line)
    expect(calls.fillRect.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("renders animated split frames at 0% and 100% without a divider line", () => {
    const { ctx, calls } = setupMockCanvas();
    const before = makeCanvas(800, 600);
    const after = makeCanvas(800, 600);

    renderSplitComparisonFrame(ctx as unknown as CanvasRenderingContext2D, before, after, 800, 600, {
      splitPct: 0,
      showLabels: false,
      bgColor: "#0f1419"
    });
    expect(calls.drawImage).toHaveBeenCalledTimes(1);
    expect(calls.drawImage).toHaveBeenCalledWith(after, 0, 0, 800, 600, 0, 0, 800, 600);
    // Only background fillRect (no divider)
    expect(calls.fillRect).toHaveBeenCalledTimes(1);

    calls.drawImage.mockClear();
    calls.fillRect.mockClear();

    renderSplitComparisonFrame(ctx as unknown as CanvasRenderingContext2D, before, after, 800, 600, {
      splitPct: 100,
      showLabels: true,
      bgColor: "#0f1419"
    });
    expect(calls.drawImage).toHaveBeenCalledTimes(1);
    expect(calls.drawImage).toHaveBeenCalledWith(before, 0, 0, 800, 600, 0, 0, 800, 600);
    expect(calls.fillRect).toHaveBeenCalledTimes(1);
    expect(calls.fillText).toHaveBeenCalledTimes(2);
  });
});

describe("releaseCanvas", () => {
  it("zeroes width and height safely", () => {
    const c = makeCanvas(1280, 720);
    releaseCanvas(c);
    expect(c.width).toBe(0);
    expect(c.height).toBe(0);
    expect(() => releaseCanvas(null)).not.toThrow();
  });
});
