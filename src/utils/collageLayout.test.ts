import { describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  COLLAGE_ASPECT_RATIOS,
  COLLAGE_DEFAULT_HERO_SPLIT,
  COLLAGE_MAX_IMAGES,
  COLLAGE_MIN_TRACK_SHARE,
  COLLAGE_THUMB_MAX_DIM,
  DEFAULT_COLLAGE_OPTIONS,
  applyCollageDividerDrag,
  computeCollageCanvasDimensions,
  computeCollageCellDrawRect,
  computeCollageDividers,
  computeCollageGridCells,
  computeCollageProxyDimensions,
  computeCollageThumbDimensions,
  computeContactSheetGrid,
  findFittingCollagePreset,
  getCollageActiveSlotCapacity,
  hasCustomCollageSplits,
  hitTestCollageCell,
  hitTestCollageDivider,
  normalizeHeroSplit,
  normalizeTrackWeights,
  renderCollageFullResCanvas,
  renderCollagePreviewBaseToCanvas,
  renderCollagePreviewOverlayToCanvas,
  renderCollagePreviewToCanvas,
  resetCollageDivider,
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

    // Vertical social ratios 9:16 and 2:3
    expect(COLLAGE_ASPECT_RATIOS.map(r => r.id)).toEqual(["1:1", "4:5", "16:9", "9:16", "3:2", "2:3", "a4"]);
    expect(computeCollageCanvasDimensions("9:16", 2400)).toEqual({ width: 1350, height: 2400 });
    expect(computeCollageCanvasDimensions("2:3", 2400)).toEqual({ width: 1600, height: 2400 });

    // Exceeds 64 MP -> capped cleanly for 1:1, 9:16, and 2:3
    const huge = computeCollageCanvasDimensions("1:1", 12000, MAX_SOURCE_PIXELS);
    expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
    expect(huge.width).toBe(8000);
    expect(huge.height).toBe(8000);

    const hugeVertical = computeCollageCanvasDimensions("9:16", 20000, MAX_SOURCE_PIXELS);
    expect(hugeVertical.width * hugeVertical.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
    expect(hugeVertical.height).toBeGreaterThan(hugeVertical.width);

    const hugePortrait = computeCollageCanvasDimensions("2:3", 20000, MAX_SOURCE_PIXELS);
    expect(hugePortrait.width * hugePortrait.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
    expect(hugePortrait.height).toBeGreaterThan(hugePortrait.width);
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

  it("applies normalized column/row weights and enforces the 12% minimum track share", () => {
    const normalized = normalizeTrackWeights([0.02, 0.5, 0.48], 3);
    expect(normalized[0]).toBeGreaterThanOrEqual(COLLAGE_MIN_TRACK_SHARE - 1e-6);
    expect(normalized.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);

    const opts: CollageLayoutOptions = {
      ...DEFAULT_COLLAGE_OPTIONS,
      preset: "3x2",
      padding: 20,
      gutter: 10,
      colWeights: [0.5, 0.3, 0.2],
      rowWeights: [0.7, 0.3]
    };
    const cells = computeCollageGridCells(1000, 1000, opts, 6);
    expect(cells).toHaveLength(6);

    // Row 0 columns follow 50% / 30% / 20% proportions and never overlap
    expect(cells[0].w).toBeGreaterThan(cells[1].w);
    expect(cells[1].w).toBeGreaterThan(cells[2].w);
    expect(cells[0].x + cells[0].w).toBeLessThan(cells[1].x);
    expect(cells[1].x + cells[1].w).toBeLessThan(cells[2].x);
    expect(cells[2].x + cells[2].w).toBe(980);

    // Row 0 height > Row 1 height according to 70% / 30% row weights
    expect(cells[0].h).toBeGreaterThan(cells[3].h);
    expect(cells[0].y + cells[0].h).toBeLessThan(cells[3].y);
    expect(cells[3].y + cells[3].h).toBe(980);
  });

  it("supports custom hero-strip splits in landscape and portrait orientations with clamping", () => {
    expect(normalizeHeroSplit(undefined)).toBe(COLLAGE_DEFAULT_HERO_SPLIT);
    expect(normalizeHeroSplit(0.02)).toBe(COLLAGE_MIN_TRACK_SHARE);
    expect(normalizeHeroSplit(0.99)).toBe(1 - COLLAGE_MIN_TRACK_SHARE);

    // Portrait 9:16 Hero Strip at 68% / 32%
    const portraitOpts: CollageLayoutOptions = {
      ...DEFAULT_COLLAGE_OPTIONS,
      preset: "hero-strip",
      aspectRatio: "9:16",
      padding: 20,
      gutter: 10,
      heroSplit: 0.68
    };
    const portraitCells = computeCollageGridCells(1350, 2400, portraitOpts, 3);
    expect(portraitCells).toHaveLength(3);
    const totalInnerH = portraitCells[0].h + portraitCells[1].h;
    expect(portraitCells[0].h / totalInnerH).toBeCloseTo(0.68, 2);
    expect(portraitCells[1].h / totalInnerH).toBeCloseTo(0.32, 2);

    // Landscape 16:9 Hero Strip at 50% / 50%
    const landscapeOpts: CollageLayoutOptions = {
      ...DEFAULT_COLLAGE_OPTIONS,
      preset: "hero-strip",
      aspectRatio: "16:9",
      padding: 20,
      gutter: 10,
      heroSplit: 0.5
    };
    const landscapeCells = computeCollageGridCells(1600, 900, landscapeOpts, 3);
    expect(landscapeCells[0].w).toBeCloseTo(landscapeCells[1].w, -1);
  });

  it("computes divider geometry, hit-tests with 0px gutter, snaps drags, and resets splits", () => {
    const zeroGutterOpts: CollageLayoutOptions = {
      ...DEFAULT_COLLAGE_OPTIONS,
      preset: "hero-strip",
      aspectRatio: "9:16",
      padding: 0,
      gutter: 0
    };
    const dividers = computeCollageDividers(900, 1600, zeroGutterOpts, 3);
    const heroDivider = dividers.find(d => d.kind === "hero");
    expect(heroDivider).toBeDefined();
    expect(heroDivider?.orientation).toBe("horizontal");

    // Hit-test succeeds within 12px hit band even when gutter is 0px
    const hit = hitTestCollageDivider(
      { x: heroDivider!.x, y: heroDivider!.y + 5 },
      dividers,
      12
    );
    expect(hit?.id).toBe("hero");

    // Misses far away from any divider
    expect(hitTestCollageDivider({ x: 100, y: 100 }, dividers, 12)).toBeNull();

    // Drag near center (50.8%) snaps cleanly to 50% center split
    const centerSnapPatch = applyCollageDividerDrag(
      heroDivider!,
      { x: heroDivider!.x, y: heroDivider!.axisOrigin + heroDivider!.axisAvailableSpan * 0.508 },
      [],
      true
    );
    expect(centerSnapPatch.heroSplit).toBeCloseTo(0.5, 4);

    // Drag near 70% (70.5%) snaps cleanly to 70% (5% increment)
    const stepSnapPatch = applyCollageDividerDrag(
      heroDivider!,
      { x: heroDivider!.x, y: heroDivider!.axisOrigin + heroDivider!.axisAvailableSpan * 0.705 },
      [],
      true
    );
    expect(stepSnapPatch.heroSplit).toBeCloseTo(0.7, 4);

    // Dragging extreme top clamps at 12% minimum share
    const clampedPatch = applyCollageDividerDrag(
      heroDivider!,
      { x: heroDivider!.x, y: 0 },
      [],
      true
    );
    expect(clampedPatch.heroSplit).toBe(COLLAGE_MIN_TRACK_SHARE);

    // hasCustomCollageSplits & resetCollageDivider
    expect(hasCustomCollageSplits(zeroGutterOpts)).toBe(false);
    expect(hasCustomCollageSplits({ ...zeroGutterOpts, heroSplit: 0.68 })).toBe(true);
    expect(resetCollageDivider(heroDivider!)).toEqual({ heroSplit: undefined });

    // Grid column divider drag keeps non-adjacent column fixed and enforces 12% min share
    const gridOpts: CollageLayoutOptions = {
      ...DEFAULT_COLLAGE_OPTIONS,
      preset: "3x2",
      padding: 0,
      gutter: 0
    };
    const gridDividers = computeCollageDividers(1200, 800, gridOpts, 6);
    const firstColDivider = gridDividers.find(d => d.id === "col-0")!;
    const gridPatch = applyCollageDividerDrag(
      firstColDivider,
      { x: 600, y: 400 },
      [1 / 3, 1 / 3, 1 / 3],
      true
    );
    expect(gridPatch.colWeights).toHaveLength(3);
    expect(gridPatch.colWeights![0]).toBeCloseTo(0.5, 2);
    expect(gridPatch.colWeights![2]).toBeCloseTo(1 / 3, 2);
    expect(resetCollageDivider(firstColDivider)).toEqual({ colWeights: undefined });
  });

  it("preserves custom 9:16 hero-strip proportions identically between preview and full-res export", async () => {
    const drawCalls: Array<{ dx: number; dy: number; dw: number; dh: number }> = [];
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
      drawImage: vi.fn(
        (
          _src: unknown,
          _sx: number,
          _sy: number,
          _sw: number,
          _sh: number,
          dx: number,
          dy: number,
          dw: number,
          dh: number
        ) => {
          drawCalls.push({ dx, dy, dw, dh });
        }
      ),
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

    const opts: CollageLayoutOptions = {
      ...DEFAULT_COLLAGE_OPTIONS,
      preset: "hero-strip",
      aspectRatio: "9:16",
      heroSplit: 0.68
    };
    const items = [makeItem("hero"), makeItem("left"), makeItem("right")];

    try {
      const out = await renderCollageFullResCanvas(items, opts, 2400, async () => ({
        source: { width: 1000, height: 1000 } as HTMLCanvasElement,
        width: 1000,
        height: 1000
      }));
      expect(out.width).toBe(1350);
      expect(out.height).toBe(2400);
      expect(drawCalls).toHaveLength(3);

      const previewDims = computeCollageCanvasDimensions("9:16", 1400);
      const previewCells = computeCollageGridCells(previewDims.width, previewDims.height, opts, items.length);
      const exportHeroRatio = drawCalls[0].dh / out.height;
      const previewHeroRatio = previewCells[0].h / previewDims.height;
      expect(exportHeroRatio).toBeCloseTo(previewHeroRatio, 2);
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

  it("splits base cell rendering from overlay rendering so hover and selection never redraw cells", () => {
    const makeMockCtx = () => ({
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      shadowColor: "",
      shadowBlur: 0,
      textBaseline: "alphabetic",
      textAlign: "start",
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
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
    });

    const baseCtx = makeMockCtx();
    const overlayCtx = makeMockCtx();
    const baseCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => baseCtx)
    } as unknown as HTMLCanvasElement;
    const overlayCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => overlayCtx)
    } as unknown as HTMLCanvasElement;

    const fakeProxy = { width: 400, height: 300 } as HTMLCanvasElement;
    const items = Array.from({ length: 6 }, (_, i) => makeItem(`p-${i}`));
    const opts: CollageLayoutOptions = { ...DEFAULT_COLLAGE_OPTIONS, preset: "3x2" };

    const { cells, dividers } = renderCollagePreviewBaseToCanvas(
      baseCanvas,
      items,
      opts,
      () => ({ source: fakeProxy, width: 400, height: 300 })
    );

    expect(cells).toHaveLength(6);
    expect(dividers.length).toBeGreaterThan(0);
    expect(baseCtx.drawImage).toHaveBeenCalledTimes(6);
    // Base renderer draws cells only, never selection strokes or divider handles
    expect(baseCtx.stroke).not.toHaveBeenCalled();

    const baseDrawCallsBeforeOverlay = baseCtx.drawImage.mock.calls.length;

    // Paint overlay for selection + swap target + hovered divider
    renderCollagePreviewOverlayToCanvas(
      overlayCanvas,
      baseCanvas.width,
      baseCanvas.height,
      cells,
      dividers,
      opts,
      0,
      2,
      { hoveredId: dividers[0].id, activeId: null }
    );

    expect(overlayCanvas.width).toBe(baseCanvas.width);
    expect(overlayCanvas.height).toBe(baseCanvas.height);
    expect(overlayCtx.clearRect).toHaveBeenCalledWith(0, 0, baseCanvas.width, baseCanvas.height);
    // Overlay never calls drawImage on cells
    expect(overlayCtx.drawImage).not.toHaveBeenCalled();
    expect(baseCtx.drawImage).toHaveBeenCalledTimes(baseDrawCallsBeforeOverlay);
    // 2 cell outlines (selected + dragTarget) + 1 divider pill border stroke = 3 strokes
    expect(overlayCtx.stroke).toHaveBeenCalledTimes(3);
    // Divider handle fills: highlight line + grip pill + readout pill backdrop = 3 fills
    expect(overlayCtx.fill).toHaveBeenCalledTimes(3);
    expect(overlayCtx.fillText).toHaveBeenCalledTimes(1);
  });

  it("caps tray thumbnail dimensions at 128x128 px while preserving aspect ratio and avoiding upscaling", () => {
    expect(COLLAGE_THUMB_MAX_DIM).toBe(128);
    expect(computeCollageThumbDimensions(768, 576)).toEqual({ width: 128, height: 96 });
    expect(computeCollageThumbDimensions(576, 768)).toEqual({ width: 96, height: 128 });
    expect(computeCollageThumbDimensions(768, 768)).toEqual({ width: 128, height: 128 });
    // Small images are not upscaled
    expect(computeCollageThumbDimensions(80, 60)).toEqual({ width: 80, height: 60 });
    // Extreme aspect ratio stays >= 1 px on short edge and <= 128 px on long edge
    const panorama = computeCollageThumbDimensions(4000, 20);
    expect(panorama.width).toBe(128);
    expect(panorama.height).toBe(1);
    // 16 thumbnails decoded as RGBA stay well within 1.05 MB
    const maxBytes16 = 16 * COLLAGE_THUMB_MAX_DIM * COLLAGE_THUMB_MAX_DIM * 4;
    expect(maxBytes16).toBeLessThanOrEqual(1_048_576);
  });
});
