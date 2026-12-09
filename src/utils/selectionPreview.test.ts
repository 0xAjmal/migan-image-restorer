import { describe, expect, it, vi } from "vitest";
import type { Point } from "../types/document";
import type { Rect } from "./maskRoi";
import {
  applySelectionPreview,
  buildCropBackdropPath,
  createSelectionPreviewController,
  formatLassoPoints,
  getCropStrokeWidth,
  getSelectionStrokeWidth,
  shouldAppendLassoPoint,
  syncPreviewViewBox,
  type SelectionPreviewElements,
  type SvgAttrElement
} from "./selectionPreview";

interface MockSvgElement extends SvgAttrElement {
  attrs: Map<string, string>;
  setCount: number;
}

function createMockSvgElement(initialDisplay?: string): MockSvgElement {
  const attrs = new Map<string, string>();
  if (initialDisplay !== undefined) attrs.set("display", initialDisplay);
  const el: MockSvgElement = {
    attrs,
    setCount: 0,
    setAttribute(name: string, value: string) {
      el.setCount += 1;
      attrs.set(name, value);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    }
  };
  return el;
}

function createMockElements(): {
  elements: SelectionPreviewElements;
  svg: MockSvgElement;
  boxRect: MockSvgElement;
  lassoPolygon: MockSvgElement;
  cropBackdrop: MockSvgElement;
  cropBorder: MockSvgElement;
} {
  const svg = createMockSvgElement();
  const boxRect = createMockSvgElement("none");
  const lassoPolygon = createMockSvgElement("none");
  const cropBackdrop = createMockSvgElement("none");
  const cropBorder = createMockSvgElement("none");
  return {
    elements: { svg, boxRect, lassoPolygon, cropBackdrop, cropBorder },
    svg,
    boxRect,
    lassoPolygon,
    cropBackdrop,
    cropBorder
  };
}

describe("selectionPreview geometry helpers", () => {
  it("computes selection and crop stroke widths with 2px floor", () => {
    expect(getSelectionStrokeWidth(800)).toBe(2);
    expect(getSelectionStrokeWidth(3840)).toBeCloseTo(3840 / 500);
    expect(getSelectionStrokeWidth(6000)).toBe(12);

    expect(getCropStrokeWidth(800)).toBe(2);
    expect(getCropStrokeWidth(3840)).toBeCloseTo(3840 / 450);
    expect(getCropStrokeWidth(4500)).toBe(10);
  });

  it("builds an evenodd SVG path dimming outside the crop rect", () => {
    const path = buildCropBackdropPath(3840, 2160, { x: 100, y: 200, w: 640, h: 480 });
    expect(path).toBe("M0 0 H3840 V2160 H0 Z M100 200 H740 V680 H100 Z");
  });

  it("formats lasso polygon points", () => {
    expect(formatLassoPoints([{ x: 10, y: 20 }, { x: 30, y: 40 }, { x: 50, y: 15 }])).toBe("10,20 30,40 50,15");
  });

  it("enforces the 2px minimum distance threshold for lasso points", () => {
    const pts: Point[] = [{ x: 100, y: 100 }];
    expect(shouldAppendLassoPoint([], { x: 100, y: 100 })).toBe(true);
    expect(shouldAppendLassoPoint(pts, { x: 100, y: 100 })).toBe(false);
    expect(shouldAppendLassoPoint(pts, { x: 101.5, y: 101 })).toBe(false); // 2.25 + 1 = 3.25 < 4
    expect(shouldAppendLassoPoint(pts, { x: 101.9, y: 100 })).toBe(false); // 3.61 < 4
    expect(shouldAppendLassoPoint(pts, { x: 102, y: 100 })).toBe(true); // 4 >= 4
    expect(shouldAppendLassoPoint(pts, { x: 100, y: 102 })).toBe(true); // 4 >= 4
    expect(shouldAppendLassoPoint(pts, { x: 101.5, y: 101.5 })).toBe(true); // 4.5 >= 4
  });

  it("synchronizes SVG viewBox to working canvas dimensions", () => {
    const { svg } = createMockElements();
    syncPreviewViewBox(svg, 6000, 4000);
    expect(svg.attrs.get("viewBox")).toBe("0 0 6000 4000");
  });
});

describe("applySelectionPreview", () => {
  it("renders box preview attributes and hides other primitives", () => {
    const { elements, boxRect, lassoPolygon, cropBackdrop, cropBorder } = createMockElements();
    applySelectionPreview(elements, { kind: "box", rect: { x: 12, y: 34, w: 560, h: 420 } }, 3840, 2160);

    expect(boxRect.attrs.get("display")).toBeUndefined();
    expect(boxRect.attrs.get("x")).toBe("12");
    expect(boxRect.attrs.get("y")).toBe("34");
    expect(boxRect.attrs.get("width")).toBe("560");
    expect(boxRect.attrs.get("height")).toBe("420");
    expect(boxRect.attrs.get("stroke-width")).toBe(String(3840 / 500));
    expect(lassoPolygon.attrs.get("display")).toBe("none");
    expect(cropBackdrop.attrs.get("display")).toBe("none");
    expect(cropBorder.attrs.get("display")).toBe("none");
  });

  it("renders lasso polygon when at least 2 points are present and hides when fewer", () => {
    const { elements, boxRect, lassoPolygon, cropBackdrop, cropBorder } = createMockElements();
    applySelectionPreview(elements, { kind: "lasso", points: [{ x: 10, y: 10 }] }, 2000, 1000);
    expect(lassoPolygon.attrs.get("display")).toBe("none");

    applySelectionPreview(
      elements,
      { kind: "lasso", points: [{ x: 10, y: 10 }, { x: 50, y: 20 }, { x: 40, y: 60 }] },
      2000,
      1000
    );
    expect(lassoPolygon.attrs.get("display")).toBeUndefined();
    expect(lassoPolygon.attrs.get("points")).toBe("10,10 50,20 40,60");
    expect(lassoPolygon.attrs.get("stroke-width")).toBe("4");
    expect(boxRect.attrs.get("display")).toBe("none");
    expect(cropBackdrop.attrs.get("display")).toBe("none");
    expect(cropBorder.attrs.get("display")).toBe("none");
  });

  it("renders crop backdrop evenodd path and border rect", () => {
    const { elements, boxRect, lassoPolygon, cropBackdrop, cropBorder } = createMockElements();
    applySelectionPreview(elements, { kind: "crop", rect: { x: 50, y: 60, w: 300, h: 200 } }, 1800, 1200);

    expect(cropBackdrop.attrs.get("display")).toBeUndefined();
    expect(cropBackdrop.attrs.get("d")).toBe("M0 0 H1800 V1200 H0 Z M50 60 H350 V260 H50 Z");
    expect(cropBorder.attrs.get("display")).toBeUndefined();
    expect(cropBorder.attrs.get("x")).toBe("50");
    expect(cropBorder.attrs.get("y")).toBe("60");
    expect(cropBorder.attrs.get("width")).toBe("300");
    expect(cropBorder.attrs.get("height")).toBe("200");
    expect(cropBorder.attrs.get("stroke-width")).toBe("4");
    expect(boxRect.attrs.get("display")).toBe("none");
    expect(lassoPolygon.attrs.get("display")).toBe("none");
  });

  it("hides all primitives when cleared with null", () => {
    const { elements, boxRect, lassoPolygon, cropBackdrop, cropBorder } = createMockElements();
    applySelectionPreview(elements, { kind: "crop", rect: { x: 10, y: 10, w: 100, h: 100 } }, 1000, 1000);
    applySelectionPreview(elements, null, 0, 0);

    expect(boxRect.attrs.get("display")).toBe("none");
    expect(lassoPolygon.attrs.get("display")).toBe("none");
    expect(cropBackdrop.attrs.get("display")).toBe("none");
    expect(cropBorder.attrs.get("display")).toBe("none");
  });
});

describe("createSelectionPreviewController", () => {
  it("coalesces multiple pointermove schedules into a single rAF update", () => {
    const { elements, boxRect } = createMockElements();
    const queue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const raf = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    const cancelRaf = vi.fn((id: number) => {
      queue.delete(id);
    });

    const controller = createSelectionPreviewController(() => elements, raf, cancelRaf);
    controller.schedule({ kind: "box", rect: { x: 0, y: 0, w: 10, h: 10 } }, 3840, 2160);
    controller.schedule({ kind: "box", rect: { x: 0, y: 0, w: 50, h: 60 } }, 3840, 2160);
    controller.schedule({ kind: "box", rect: { x: 5, y: 8, w: 200, h: 300 } }, 3840, 2160);

    expect(raf).toHaveBeenCalledTimes(1);
    expect(boxRect.attrs.get("display")).toBe("none");

    for (const cb of queue.values()) cb(16.7);
    queue.clear();

    expect(boxRect.attrs.get("display")).toBeUndefined();
    expect(boxRect.attrs.get("x")).toBe("5");
    expect(boxRect.attrs.get("y")).toBe("8");
    expect(boxRect.attrs.get("width")).toBe("200");
    expect(boxRect.attrs.get("height")).toBe("300");
  });

  it("cancels pending rAF on clear and dispose", () => {
    const { elements, boxRect } = createMockElements();
    const queue = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const raf = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    const cancelRaf = vi.fn((id: number) => {
      queue.delete(id);
    });

    const controller = createSelectionPreviewController(() => elements, raf, cancelRaf);
    controller.schedule({ kind: "box", rect: { x: 10, y: 10, w: 100, h: 100 } }, 1000, 1000);
    controller.clear();

    expect(cancelRaf).toHaveBeenCalledWith(1);
    expect(queue.size).toBe(0);
    expect(boxRect.attrs.get("display")).toBe("none");

    controller.schedule({ kind: "box", rect: { x: 20, y: 20, w: 100, h: 100 } }, 1000, 1000);
    controller.dispose();
    expect(cancelRaf).toHaveBeenCalledWith(2);
    expect(queue.size).toBe(0);
  });

  it("defers crop React state commits and performs zero full-canvas scans during simulated drags", () => {
    const { elements, cropBackdrop, cropBorder, lassoPolygon } = createMockElements();
    const queue: FrameRequestCallback[] = [];
    const raf = vi.fn((cb: FrameRequestCallback) => {
      queue.push(cb);
      return queue.length;
    });
    const cancelRaf = vi.fn(() => {
      queue.length = 0;
    });
    const flushFrame = () => {
      const cbs = queue.splice(0, queue.length);
      for (const cb of cbs) cb(16.7);
    };

    const paintOverlay = vi.fn((_dirty?: Rect | null) => {});
    const setCropRect = vi.fn((_rect: Rect | null) => {});
    const controller = createSelectionPreviewController(() => elements, raf, cancelRaf);

    const cw = 6000;
    const ch = 4000;

    // 1. Simulated crop drag: 20 pointermove events -> zero paintOverlay calls, zero setCropRect calls
    let cropDragRef: Rect | null = null;
    for (let i = 1; i <= 20; i++) {
      const r: Rect = { x: 100, y: 100, w: i * 40, h: i * 30 };
      cropDragRef = r;
      controller.schedule({ kind: "crop", rect: r }, cw, ch);
      flushFrame();
    }
    expect(paintOverlay).not.toHaveBeenCalled();
    expect(setCropRect).not.toHaveBeenCalled();
    expect(cropDragRef).toEqual({ x: 100, y: 100, w: 800, h: 600 });
    expect(cropBorder.attrs.get("width")).toBe("800");
    expect(cropBackdrop.attrs.get("display")).toBeUndefined();

    // Commit valid crop on pointerup -> setCropRect called once, zero paintOverlay calls
    const finalCrop = cropDragRef!;
    setCropRect(finalCrop);
    controller.renderNow({ kind: "crop", rect: finalCrop }, cw, ch);
    expect(setCropRect).toHaveBeenCalledTimes(1);
    expect(setCropRect).toHaveBeenCalledWith({ x: 100, y: 100, w: 800, h: 600 });
    expect(paintOverlay).not.toHaveBeenCalled();

    // Cancel crop -> clears SVG preview immediately without calling paintOverlay(null)
    setCropRect(null);
    controller.clear();
    expect(cropBackdrop.attrs.get("display")).toBe("none");
    expect(cropBorder.attrs.get("display")).toBe("none");
    expect(paintOverlay).not.toHaveBeenCalled();

    // 2. Simulated lasso drag with sub-2px jitter -> skips point insertion and SVG updates
    const lassoPts: Point[] = [{ x: 200, y: 200 }];
    const rafCallsBefore = raf.mock.calls.length;
    const jitterMoves: Point[] = [
      { x: 200.5, y: 200.5 },
      { x: 201, y: 201 },
      { x: 201.9, y: 200 }
    ];
    for (const pt of jitterMoves) {
      if (!shouldAppendLassoPoint(lassoPts, pt)) continue;
      lassoPts.push(pt);
      controller.schedule({ kind: "lasso", points: lassoPts }, cw, ch);
    }
    expect(lassoPts).toHaveLength(1);
    expect(raf.mock.calls.length).toBe(rafCallsBefore);
    expect(lassoPolygon.attrs.get("display")).toBe("none");

    // Valid lasso moves >= 2px update SVG polygon without calling paintOverlay
    const validMoves: Point[] = [
      { x: 220, y: 200 },
      { x: 220, y: 240 },
      { x: 200, y: 240 }
    ];
    for (const pt of validMoves) {
      if (!shouldAppendLassoPoint(lassoPts, pt)) continue;
      lassoPts.push(pt);
      controller.schedule({ kind: "lasso", points: lassoPts }, cw, ch);
      flushFrame();
    }
    expect(lassoPts).toHaveLength(4);
    expect(lassoPolygon.attrs.get("display")).toBeUndefined();
    expect(paintOverlay).not.toHaveBeenCalled();

    // Commit lasso -> clears SVG preview and calls paintOverlay with bounded rect only
    controller.clear();
    const bounds: Rect = { x: 200, y: 200, w: 21, h: 41 };
    paintOverlay(bounds);
    expect(lassoPolygon.attrs.get("display")).toBe("none");
    expect(paintOverlay).toHaveBeenCalledTimes(1);
    expect(paintOverlay).toHaveBeenCalledWith(bounds);
  });
});
