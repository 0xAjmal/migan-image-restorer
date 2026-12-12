import { describe, expect, it } from "vitest";
import {
  computeOutpaintOverlayBox,
  cursorForOutpaintTarget,
  distributeOutpaintByAnchor,
  hasOutpaintPadding,
  hitTestOutpaint,
  inferOutpaintAnchor,
  moveOutpaintSource,
  resizeOutpaintBorders,
  type OutpaintHandle
} from "./outpaintGeometry";

describe("outpaintGeometry", () => {
  describe("resizeOutpaintBorders", () => {
    const start = { left: 100, right: 200, top: 50, bottom: 80 };

    it("expands and shrinks borders for each of the 8 handles", () => {
      // West: dragging left (negative dx) increases left border
      expect(resizeOutpaintBorders(start, "w", -40, 0, 800, 600, 64_000_000)).toEqual({
        borders: { left: 140, right: 200, top: 50, bottom: 80 },
        clamped: false
      });
      // East: dragging right (positive dx) increases right border
      expect(resizeOutpaintBorders(start, "e", 60, 0, 800, 600, 64_000_000)).toEqual({
        borders: { left: 100, right: 260, top: 50, bottom: 80 },
        clamped: false
      });
      // North: dragging up (negative dy) increases top border
      expect(resizeOutpaintBorders(start, "n", 0, -30, 800, 600, 64_000_000)).toEqual({
        borders: { left: 100, right: 200, top: 80, bottom: 80 },
        clamped: false
      });
      // South: dragging down (positive dy) increases bottom border
      expect(resizeOutpaintBorders(start, "s", 0, 25, 800, 600, 64_000_000)).toEqual({
        borders: { left: 100, right: 200, top: 50, bottom: 105 },
        clamped: false
      });
      // Corners adjust two adjacent sides simultaneously
      expect(resizeOutpaintBorders(start, "nw", -20, -15, 800, 600, 64_000_000).borders).toEqual({
        left: 120,
        right: 200,
        top: 65,
        bottom: 80
      });
      expect(resizeOutpaintBorders(start, "ne", 30, -10, 800, 600, 64_000_000).borders).toEqual({
        left: 100,
        right: 230,
        top: 60,
        bottom: 80
      });
      expect(resizeOutpaintBorders(start, "se", 30, 40, 800, 600, 64_000_000).borders).toEqual({
        left: 100,
        right: 230,
        top: 50,
        bottom: 120
      });
      expect(resizeOutpaintBorders(start, "sw", -20, 40, 800, 600, 64_000_000).borders).toEqual({
        left: 120,
        right: 200,
        top: 50,
        bottom: 120
      });
    });

    it("clamps inward drags to zero so handles cannot crop inside the source image", () => {
      const res = resizeOutpaintBorders(start, "nw", 500, 500, 800, 600, 64_000_000);
      expect(res.borders).toEqual({ left: 0, right: 200, top: 0, bottom: 80 });
      expect(res.clamped).toBe(false);
    });

    it("smoothly clamps edge and corner drags to MAX_SOURCE_PIXELS", () => {
      const maxPixels = 1_000_000; // 1 MP cap
      // Edge drag on 800x600 image (480k px) dragging east by +2000px
      const edgeRes = resizeOutpaintBorders({ left: 0, right: 0, top: 0, bottom: 0 }, "e", 2000, 0, 800, 600, maxPixels);
      expect(edgeRes.clamped).toBe(true);
      expect((800 + edgeRes.borders.right) * 600).toBeLessThanOrEqual(maxPixels);
      expect(edgeRes.borders.right).toBe(Math.floor(maxPixels / 600) - 800);

      // Corner drag on 800x600 image dragging SE by (+1000, +1000)
      const cornerRes = resizeOutpaintBorders({ left: 0, right: 0, top: 0, bottom: 0 }, "se", 1000, 1000, 800, 600, maxPixels);
      expect(cornerRes.clamped).toBe(true);
      expect(cornerRes.borders.right).toBeGreaterThan(0);
      expect(cornerRes.borders.bottom).toBeGreaterThan(0);
      expect((800 + cornerRes.borders.right) * (600 + cornerRes.borders.bottom)).toBeLessThanOrEqual(maxPixels);
    });
  });

  describe("moveOutpaintSource", () => {
    it("repositions source asymmetrically while keeping total width and height unchanged", () => {
      const start = { left: 200, right: 200, top: 100, bottom: 100 };
      const moved = moveOutpaintSource(start, -100, 40);
      expect(moved).toEqual({ left: 100, right: 300, top: 140, bottom: 60 });
      expect(moved.left + moved.right).toBe(start.left + start.right);
      expect(moved.top + moved.bottom).toBe(start.top + start.bottom);
    });

    it("clamps source movement within total padding bounds", () => {
      const start = { left: 50, right: 150, top: 20, bottom: 80 };
      expect(moveOutpaintSource(start, -500, 500)).toEqual({
        left: 0,
        right: 200,
        top: 100,
        bottom: 0
      });
    });
  });

  describe("inferOutpaintAnchor & distributeOutpaintByAnchor", () => {
    it("distributes horizontal and vertical padding for all 9 discrete anchors", () => {
      expect(distributeOutpaintByAnchor(400, 200, 0, 0)).toEqual({ left: 0, right: 400, top: 0, bottom: 200 });
      expect(distributeOutpaintByAnchor(400, 200, 1, 1)).toEqual({ left: 200, right: 200, top: 100, bottom: 100 });
      expect(distributeOutpaintByAnchor(400, 200, 2, 2)).toEqual({ left: 400, right: 0, top: 200, bottom: 0 });
    });

    it("returns null for custom asymmetric offsets so the 3x3 anchor highlight clears", () => {
      expect(inferOutpaintAnchor({ left: 100, right: 300, top: 0, bottom: 0 }, { x: 1, y: 1 })).toBeNull();
      expect(inferOutpaintAnchor({ left: 200, right: 200, top: 10, bottom: 90 }, { x: 1, y: 1 })).toBeNull();
    });

    it("matches discrete anchors and preserves fallback when borders are zero", () => {
      expect(inferOutpaintAnchor({ left: 0, right: 0, top: 0, bottom: 0 }, { x: 2, y: 0 })).toEqual({ x: 2, y: 0 });
      expect(inferOutpaintAnchor({ left: 200, right: 200, top: 0, bottom: 100 }, { x: 1, y: 1 })).toEqual({ x: 1, y: 0 });
      expect(inferOutpaintAnchor({ left: 400, right: 0, top: 50, bottom: 50 }, { x: 0, y: 0 })).toEqual({ x: 2, y: 1 });
    });
  });

  describe("hitTestOutpaint & cursorForOutpaintTarget", () => {
    it("keeps handle hit targets at least 12 screen px wide at low and high zoom", () => {
      const borders = { left: 100, right: 300, top: 50, bottom: 50 };
      // At renderedScale = 0.25, 6 screen px = 24 image px
      expect(hitTestOutpaint({ x: 20, y: 20 }, 1200, 700, 800, 600, borders, 0.25)).toBe("nw");
      expect(hitTestOutpaint({ x: 1200 + 20, y: 350 }, 1200, 700, 800, 600, borders, 0.25)).toBe("e");
      // At renderedScale = 4, 6 screen px = 1.5 image px
      expect(hitTestOutpaint({ x: 1.5, y: 1.5 }, 1200, 700, 800, 600, borders, 4)).toBe("nw");
    });

    it("returns move only inside source image bounds when at least one border > 0", () => {
      const withPadding = { left: 100, right: 300, top: 50, bottom: 50 };
      expect(hitTestOutpaint({ x: 250, y: 200 }, 1200, 700, 800, 600, withPadding, 1)).toBe("move");
      // In transparent right border -> outside
      expect(hitTestOutpaint({ x: 1050, y: 200 }, 1200, 700, 800, 600, withPadding, 1)).toBe("outside");
      // No padding -> interior is not draggable
      const noPadding = { left: 0, right: 0, top: 0, bottom: 0 };
      expect(hitTestOutpaint({ x: 400, y: 300 }, 800, 600, 800, 600, noPadding, 1)).toBe("outside");
    });

    it("maps directional resize and move cursors", () => {
      const expected: Record<OutpaintHandle, string> = {
        nw: "nwse-resize",
        se: "nwse-resize",
        ne: "nesw-resize",
        sw: "nesw-resize",
        n: "ns-resize",
        s: "ns-resize",
        e: "ew-resize",
        w: "ew-resize"
      };
      for (const [handle, cursor] of Object.entries(expected)) {
        expect(cursorForOutpaintTarget(handle as OutpaintHandle)).toBe(cursor);
      }
      expect(cursorForOutpaintTarget("move", false)).toBe("move");
      expect(cursorForOutpaintTarget("move", true)).toBe("grabbing");
      expect(cursorForOutpaintTarget("outside")).toBe("default");
    });
  });

  describe("computeOutpaintOverlayBox & hasOutpaintPadding", () => {
    it("computes outward resize frame percentages relative to current working canvas", () => {
      const base = { left: 0, right: 0, top: 0, bottom: 0 };
      const draft = { left: 200, right: 200, top: 100, bottom: 0 };
      const box = computeOutpaintOverlayBox(base, draft, 800, 400, "resize");
      expect(box.frame.leftPct).toBeCloseTo(-25, 5);
      expect(box.frame.topPct).toBeCloseTo(-25, 5);
      expect(box.frame.widthPct).toBeCloseTo(150, 5);
      expect(box.frame.heightPct).toBeCloseTo(125, 5);
      expect(box.source).toEqual({ leftPct: 0, topPct: 0, widthPct: 100, heightPct: 100 });
    });

    it("keeps outer frame fixed and slides source box during move mode", () => {
      const base = { left: 200, right: 200, top: 0, bottom: 0 };
      const draft = { left: 100, right: 300, top: 0, bottom: 0 };
      const box = computeOutpaintOverlayBox(base, draft, 600, 400, "move");
      expect(box.frame).toEqual({ leftPct: 0, topPct: 0, widthPct: 100, heightPct: 100 });
      expect(box.source.leftPct).toBeCloseTo(10, 5);
      expect(box.source.widthPct).toBeCloseTo(60, 5);
    });

    it("detects padding presence accurately", () => {
      expect(hasOutpaintPadding({ left: 0, right: 0, top: 0, bottom: 0 })).toBe(false);
      expect(hasOutpaintPadding({ left: 1, right: 0, top: 0, bottom: 0 })).toBe(true);
    });
  });
});
