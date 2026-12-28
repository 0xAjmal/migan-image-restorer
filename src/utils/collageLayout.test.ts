import { describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  COLLAGE_MAX_IMAGES,
  DEFAULT_COLLAGE_OPTIONS,
  computeCollageCanvasDimensions,
  computeCollageCellDrawRect,
  computeCollageGridCells,
  computeCollageProxyDimensions,
  computeContactSheetGrid,
  findFittingCollagePreset,
  getCollageActiveSlotCapacity,
  hitTestCollageCell,
  renderCollageFullResCanvas,
  renderCollagePreviewToCanvas,
  swapCollageItems,
  type CollageItemMeta,
  type CollageLayoutOptions,
  type CollagePresetId
} from "./collageLayout";

function makeItem(id: string, overrides: Partial<CollageItemMeta> = {}): CollageItemMeta {
  return {
    id,
    name: `${id}.jpg`,
    naturalWidth: 4000,
    naturalHeight: 3000,
    fit: "cover",
    zoom: 1,
    panX: 0,
    panY: 0,
    ...overrides
  };
}

describe("collageLayout", () => {
  it("computes aspect-ratio canvas dimensions and caps strictly at MAX_SOURCE_PIXELS", () => {
    expect(computeCollageCanvasDimensions("1:1", 2000)).toEqual({ width: 2000, height: 2000 });
    expect(computeCollageCanvasDimensions("16:9", 1920)).toEqual({ width: 1920, height: 1080 });
    expect(computeCollageCanvasDimensions("4:5", 2000)).toEqual({ width: 1600, height: 2000 });
    expect(computeCollageCanvasDimensions("3:2", 3000)).toEqual({ width: 3000, height: 2000 });

    const a4 = computeCollageCanvasDimensions("a4", 2970);
    expect(a4).toEqual({ width: 2100, height: 2970 });

    // Exceeds 64 MP -> capped cleanly
    const huge = computeCollageCanvasDimensions("1:1", 12000, MAX_SOURCE_PIXELS);
    expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
    expect(huge.width).toBe(8000);
    expect(huge.height).toBe(8000);
  });

  it("downscales 16 high-resolution proxies to stay well within the 64 MP memory budget", () => {
    const proxy = computeCollageProxyDimensions(8000, 6000, COLLAGE_MAX_IMAGES, MAX_SOURCE_PIXELS);
    expect(proxy.width).toBeLessThanOrEqual(768);
    expect(proxy.height).toBeLessThanOrEqual(768);
    expect(proxy.width * proxy.height * COLLAGE_MAX_IMAGES).toBeLessThanOrEqual(MAX_SOURCE_PIXELS * 0.5);
  });

  it("generates non-overlapping cells within canvas bounds for all 7 grid presets", () => {
    const presets: Array<{ preset: CollagePresetId; count: number; expectedCells: number }> = [
      { preset: "2x1", count: 2, expectedCells: 2 },
      { preset: "1x2", count: 2, expectedCells: 2 },
      { preset: "2x2", count: 4, expectedCells: 4 },
      { preset: "3x2", count: 6, expectedCells: 6 },
      { preset: "3x3", count: 9, expectedCells: 9 },
      { preset: "hero-strip", count: 4, expectedCells: 4 },
      { preset: "contact-sheet", count: 16, expectedCells: 16 }
    ];

    for (const { preset, count, expectedCells } of presets) {
      const opts: CollageLayoutOptions = {
        ...DEFAULT_COLLAGE_OPTIONS,
        preset,
        padding: 20,
        gutter: 12,
        showCaptions: true
      };
      const cells = computeCollageGridCells(1500, 1000, opts, count);
      expect(cells).toHaveLength(expectedCells);
      for (const cell of cells) {
        expect(cell.x).toBeGreaterThanOrEqual(0);
        expect(cell.y).toBeGreaterThanOrEqual(0);
        expect(cell.x + cell.w).toBeLessThanOrEqual(1500);
        expect(cell.y + cell.h).toBeLessThanOrEqual(1000);
        expect(cell.captionH).toBeGreaterThan(0);
        expect(cell.imageH + cell.captionH).toBe(cell.h);
      }
    }
  });

  it("computes balanced contact-sheet grids across 2 to 16 images", () => {
    expect(computeContactSheetGrid(2, 1200, 800)).toEqual({ cols: 2, rows: 1 });
    expect(computeContactSheetGrid(4, 1200, 800)).toEqual({ cols: 2, rows: 2 });
    expect(computeContactSheetGrid(6, 1200, 800)).toEqual({ cols: 3, rows: 2 });
    expect(computeContactSheetGrid(9, 1200, 800)).toEqual({ cols: 3, rows: 3 });
    expect(computeContactSheetGrid(12, 1200, 800)).toEqual({ cols: 4, rows: 3 });
    expect(computeContactSheetGrid(16, 1200, 800)).toEqual({ cols: 4, rows: 4 });
  });

  it("extends computeAspectSafeRect with per-cell cover/contain, zoom, and clamped pan", () => {
    // Cover mode with 2x zoom and panX = 1 shifts source crop left within [0, srcW - sw]
    const coverBase = computeCollageCellDrawRect(1000, 1000, 0, 0, 500, 500, "cover", 1, 0, 0);
    expect(coverBase).toEqual({ sx: 0, sy: 0, sw: 1000, sh: 1000, dx: 0, dy: 0, dw: 500, dh: 500 });

    const coverZoomed = computeCollageCellDrawRect(1000, 1000, 0, 0, 500, 500, "cover", 2, 1, -1);
    expect(coverZoomed.sw).toBe(500);
    expect(coverZoomed.sh).toBe(500);
    expect(coverZoomed.sx).toBe(0);
    expect(coverZoomed.sy).toBe(500);

    // Contain mode preserves full source and scales destination
    const containZoomed = computeCollageCellDrawRect(1000, 500, 10, 20, 200, 200, "contain", 1.5, 0, 0);
    expect(containZoomed.sw).toBe(1000);
    expect(containZoomed.sh).toBe(500);
    expect(containZoomed.dw).toBeCloseTo(300, 2);
    expect(containZoomed.dh).toBeCloseTo(150, 2);
  });

  it("swaps collage items and hit-tests cells accurately", () => {
    const items = [makeItem("a"), makeItem("b"), makeItem("c")];
    expect(swapCollageItems(items, 0, 2).map(i => i.id)).toEqual(["c", "b", "a"]);
    expect(swapCollageItems(items, 1, 1).map(i => i.id)).toEqual(["a", "b", "c"]);
    expect(swapCollageItems(items, -1, 2).map(i => i.id)).toEqual(["a", "b", "c"]);

    const cells = computeCollageGridCells(1000, 500, { ...DEFAULT_COLLAGE_OPTIONS, preset: "2x1" }, 2);
    expect(hitTestCollageCell({ x: cells[0].x + 10, y: cells[0].y + 10 }, cells)).toBe(0);
    expect(hitTestCollageCell({ x: cells[1].x + 10, y: cells[1].y + 10 }, cells)).toBe(1);
    expect(hitTestCollageCell({ x: -5, y: -5 }, cells)).toBe(-1);
  });

  it("decodes full-res sources sequentially and releases each temporary canvas via releaseCanvas", async () => {
    const mockCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "alphabetic",
      textAlign: "start",
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      drawImage: vi.fn(),
      measureText: vi.fn(() => ({ width: 40 })),
      fillText: vi.fn()
    };

    const fakeOutCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => mockCtx)
    } as unknown as HTMLCanvasElement;

    const origDocument = globalThis.document;
    globalThis.document = {
      createElement: vi.fn(() => fakeOutCanvas)
    } as unknown as Document;

    const releasedCanvases: Array<{ width: number; height: number }> = [];
    const items = [makeItem("one"), makeItem("two"), makeItem("three"), makeItem("four")];
    let activeLoaded = 0;
    let maxConcurrentLoaded = 0;

    try {
      const out = await renderCollageFullResCanvas(
        items,
        { ...DEFAULT_COLLAGE_OPTIONS, preset: "2x2" },
        1200,
        async () => {
          activeLoaded += 1;
          maxConcurrentLoaded = Math.max(maxConcurrentLoaded, activeLoaded);
          const tempCanvas = { width: 1000, height: 800 } as HTMLCanvasElement;
          releasedCanvases.push(tempCanvas);
          // Simulate release check happening after loadFullSource returns
          activeLoaded -= 1;
          return {
            source: tempCanvas,
            width: 1000,
            height: 800,
            tempCanvas
          };
        }
      );

      expect(out).toBe(fakeOutCanvas);
      expect(maxConcurrentLoaded).toBe(1);
      expect(releasedCanvases).toHaveLength(4);
      // Every temporary canvas must have been released (width/height reset to 0)
      for (const c of releasedCanvases) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
      expect(mockCtx.drawImage).toHaveBeenCalledTimes(4);
    } finally {
      globalThis.document = origDocument;
    }
  });

  it("does not draw dashed wireframe strokes or tinted empty-slot fills in renderCollageFullResCanvas when fewer items exist than preset cells", async () => {
    const mockCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "alphabetic",
      textAlign: "start",
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      stroke: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      drawImage: vi.fn(),
      measureText: vi.fn(() => ({ width: 40 })),
      fillText: vi.fn()
    };

    const fakeOutCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => mockCtx)
    } as unknown as HTMLCanvasElement;

    const origDocument = globalThis.document;
    globalThis.document = {
      createElement: vi.fn(() => fakeOutCanvas)
    } as unknown as Document;

    // Default 3x2 preset has 6 slots; provide only 3 photos so 3 slots are empty
    const items = [makeItem("one"), makeItem("two"), makeItem("three")];
    try {
      await renderCollageFullResCanvas(
        items,
        { ...DEFAULT_COLLAGE_OPTIONS, preset: "3x2" },
        1500,
        async () => {
          const tempCanvas = { width: 800, height: 600 } as HTMLCanvasElement;
          return {
            source: tempCanvas,
            width: 800,
            height: 600,
            tempCanvas
          };
        }
      );

      expect(mockCtx.drawImage).toHaveBeenCalledTimes(3);
      // Zero dashed wireframe borders on export
      expect(mockCtx.setLineDash).not.toHaveBeenCalled();
      expect(mockCtx.strokeRect).not.toHaveBeenCalled();
      // 1 full-canvas background fill + 3 populated cell backdrops = 4 fillRect calls (0 for the 3 empty slots)
      expect(mockCtx.fillRect).toHaveBeenCalledTimes(4);
    } finally {
      globalThis.document = origDocument;
    }
  });

  it("still draws empty-slot wireframe guides in renderCollagePreviewToCanvas while preserving selection highlights", () => {
    const mockCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "alphabetic",
      textAlign: "start",
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      stroke: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
      setLineDash: vi.fn(),
      drawImage: vi.fn(),
      measureText: vi.fn(() => ({ width: 40 })),
      fillText: vi.fn()
    };

    const previewCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => mockCtx)
    } as unknown as HTMLCanvasElement;

    const fakeProxy = { width: 400, height: 300 } as HTMLCanvasElement;
    const items = [makeItem("one"), makeItem("two"), makeItem("three")];
    const cells = renderCollagePreviewToCanvas(
      previewCanvas,
      items,
      { ...DEFAULT_COLLAGE_OPTIONS, preset: "3x2" },
      () => ({ source: fakeProxy, width: 400, height: 300 }),
      0,
      -1
    );

    expect(cells).toHaveLength(6);
    expect(mockCtx.drawImage).toHaveBeenCalledTimes(3);
    // 3 empty slots receive dashed wireframe guides in live preview
    expect(mockCtx.strokeRect).toHaveBeenCalledTimes(3);
    expect(mockCtx.setLineDash).toHaveBeenCalledTimes(6); // set + reset per empty slot
    // Selected populated cell receives highlight stroke
    expect(mockCtx.stroke).toHaveBeenCalledTimes(1);
  });

  it("computes active slot capacity and recommends the smallest fitting preset on overflow", () => {
    expect(getCollageActiveSlotCapacity({ ...DEFAULT_COLLAGE_OPTIONS, preset: "2x2" }, 6)).toBe(4);
    expect(getCollageActiveSlotCapacity({ ...DEFAULT_COLLAGE_OPTIONS, preset: "3x2" }, 3)).toBe(6);
    expect(getCollageActiveSlotCapacity({ ...DEFAULT_COLLAGE_OPTIONS, preset: "hero-strip" }, 8)).toBe(6);
    expect(getCollageActiveSlotCapacity({ ...DEFAULT_COLLAGE_OPTIONS, preset: "contact-sheet" }, 12)).toBe(12);

    expect(findFittingCollagePreset(6, "2x2")?.id).toBe("3x2");
    expect(findFittingCollagePreset(8, "3x2")?.id).toBe("3x3");
    expect(findFittingCollagePreset(10, "3x3")?.id).toBe("contact-sheet");
    expect(findFittingCollagePreset(4, "2x2")).toBeNull();
    expect(findFittingCollagePreset(16, "contact-sheet")).toBeNull();
  });
});
