import { describe, expect, it } from "vitest";
import {
  applyHomographyPoint,
  clampStraightenDeg,
  commitStraightenDraft,
  composeGeometryHomography,
  computeHorizonAngleDeg,
  computeInscribedRect,
  createDefaultDewarpQuad,
  hitTestPerspectiveHandle,
  invertMatrix3x3,
  isDewarpQuadModified,
  multiplyMatrix3x3,
  parseStraightenDraft,
  solveHomography,
  validateQuad,
  warpPerspectiveRgba,
  type Quad
} from "./perspective";

describe("perspective geometry engine", () => {
  describe("computeInscribedRect", () => {
    it("returns full dimensions for 0 degrees", () => {
      expect(computeInscribedRect(1000, 800, 0)).toEqual({ x: 0, y: 0, w: 1000, h: 800 });
    });

    it("returns centered square for 90 degrees on non-square image", () => {
      const r = computeInscribedRect(1000, 600, 90);
      expect(r.w).toBe(600);
      expect(r.h).toBe(600);
      expect(r.x).toBe(200);
      expect(r.y).toBe(0);
    });

    it("computes a valid inscribed rectangle whose rotated corners stay inside source bounds", () => {
      for (const [w, h] of [
        [1000, 800],
        [800, 1200],
        [1600, 400],
        [500, 500]
      ]) {
        for (const deg of [-45, -18.5, -5.2, 3.4, 12, 30, 45]) {
          const r = computeInscribedRect(w, h, deg);
          expect(r.w).toBeGreaterThan(0);
          expect(r.h).toBeGreaterThan(0);
          expect(r.w).toBeLessThanOrEqual(w);
          expect(r.h).toBeLessThanOrEqual(h);

          // Check all 4 corners rotated back by -deg lie inside [-w/2, w/2] x [-h/2, h/2]
          const rad = (Math.abs(deg) * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const maxSrcX = (r.w / 2) * cos + (r.h / 2) * sin;
          const maxSrcY = (r.w / 2) * sin + (r.h / 2) * cos;
          expect(maxSrcX).toBeLessThanOrEqual(w / 2 + 1e-3);
          expect(maxSrcY).toBeLessThanOrEqual(h / 2 + 1e-3);
        }
      }
    });

    it("is symmetric for positive and negative angles", () => {
      const pos = computeInscribedRect(1200, 900, 7.5);
      const neg = computeInscribedRect(1200, 900, -7.5);
      expect(pos).toEqual(neg);
    });
  });

  describe("validateQuad", () => {
    it("accepts a convex clockwise or counter-clockwise quad", () => {
      const cw: Quad = [
        { x: 10, y: 10 },
        { x: 200, y: 20 },
        { x: 190, y: 180 },
        { x: 15, y: 170 }
      ];
      expect(validateQuad(cw).valid).toBe(true);
    });

    it("rejects self-intersecting (bowtie) quads", () => {
      const bowtie: Quad = [
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
        { x: 0, y: 100 }
      ];
      const res = validateQuad(bowtie);
      expect(res.valid).toBe(false);
      expect(res.reason).toBeTruthy();
    });

    it("rejects concave (chevron) quads", () => {
      const concave: Quad = [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
        { x: 80, y: 60 },
        { x: 0, y: 200 }
      ];
      const res = validateQuad(concave);
      expect(res.valid).toBe(false);
      expect(res.reason).toContain("convex");
    });

    it("rejects collinear or coincident corners", () => {
      const collinear: Quad = [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
        { x: 0, y: 100 }
      ];
      expect(validateQuad(collinear).valid).toBe(false);

      const coincident: Quad = [
        { x: 10, y: 10 },
        { x: 10, y: 10 },
        { x: 100, y: 100 },
        { x: 10, y: 100 }
      ];
      expect(validateQuad(coincident).valid).toBe(false);
    });
  });

  describe("solveHomography", () => {
    it("solves the identity homography accurately", () => {
      const rect: Quad = [
        { x: 0, y: 0 },
        { x: 400, y: 0 },
        { x: 400, y: 300 },
        { x: 0, y: 300 }
      ];
      const H = solveHomography(rect, rect);
      expect(H).not.toBeNull();
      expect(H![0]).toBeCloseTo(1, 6);
      expect(H![1]).toBeCloseTo(0, 6);
      expect(H![2]).toBeCloseTo(0, 6);
      expect(H![3]).toBeCloseTo(0, 6);
      expect(H![4]).toBeCloseTo(1, 6);
      expect(H![5]).toBeCloseTo(0, 6);
      expect(H![6]).toBeCloseTo(0, 6);
      expect(H![7]).toBeCloseTo(0, 6);
      expect(H![8]).toBeCloseTo(1, 6);
    });

    it("maps arbitrary projective quads accurately and inverts cleanly", () => {
      const src: Quad = [
        { x: 40, y: 25 },
        { x: 350, y: 50 },
        { x: 390, y: 280 },
        { x: 15, y: 260 }
      ];
      const dst: Quad = [
        { x: 0, y: 0 },
        { x: 400, y: 0 },
        { x: 400, y: 300 },
        { x: 0, y: 300 }
      ];

      const H = solveHomography(src, dst);
      expect(H).not.toBeNull();

      for (let i = 0; i < 4; i++) {
        const mapped = applyHomographyPoint(H!, src[i]);
        expect(mapped).not.toBeNull();
        expect(mapped!.x).toBeCloseTo(dst[i].x, 4);
        expect(mapped!.y).toBeCloseTo(dst[i].y, 4);
      }

      const Hinv = invertMatrix3x3(H!);
      expect(Hinv).not.toBeNull();
      const prod = multiplyMatrix3x3(H!, Hinv!);
      expect(prod[0]).toBeCloseTo(1, 5);
      expect(prod[4]).toBeCloseTo(1, 5);
      expect(prod[8]).toBeCloseTo(1, 5);
      expect(prod[1]).toBeCloseTo(0, 5);
      expect(prod[3]).toBeCloseTo(0, 5);

      for (let i = 0; i < 4; i++) {
        const roundTrip = applyHomographyPoint(Hinv!, dst[i]);
        expect(roundTrip!.x).toBeCloseTo(src[i].x, 4);
        expect(roundTrip!.y).toBeCloseTo(src[i].y, 4);
      }
    });

    it("returns null for degenerate quads without throwing", () => {
      const bad: Quad = [
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
        { x: 0, y: 100 }
      ];
      const dst = createDefaultDewarpQuad(100, 100);
      expect(solveHomography(bad, dst)).toBeNull();
    });
  });

  describe("computeHorizonAngleDeg", () => {
    it("computes negative leveling angle for a downward-sloping horizon", () => {
      // Slope +10 deg -> level by -10 deg
      const p1 = { x: 0, y: 0 };
      const p2 = { x: 100, y: 100 * Math.tan((10 * Math.PI) / 180) };
      expect(computeHorizonAngleDeg(p1, p2)).toBeCloseTo(-10, 1);
    });

    it("handles reversed drag direction identically", () => {
      const a = computeHorizonAngleDeg({ x: 20, y: 50 }, { x: 220, y: 70 });
      const b = computeHorizonAngleDeg({ x: 220, y: 70 }, { x: 20, y: 50 });
      expect(a).toBe(b);
    });

    it("levels near-vertical lines to vertical", () => {
      // Line tilted 5 deg clockwise from vertical (dx=sin5, dy=cos5) -> rawDeg = 85 -> levelDeg = +5
      const rad = (5 * Math.PI) / 180;
      const angle = computeHorizonAngleDeg(
        { x: 100, y: 0 },
        { x: 100 + 200 * Math.sin(rad), y: 200 * Math.cos(rad) }
      );
      expect(angle).toBeCloseTo(5, 1);
    });
  });

  describe("composeGeometryHomography & warpPerspectiveRgba", () => {
    function makeOpaqueImage(w: number, h: number): Uint8ClampedArray {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          buf[i] = Math.round((x / Math.max(1, w - 1)) * 255);
          buf[i + 1] = Math.round((y / Math.max(1, h - 1)) * 255);
          buf[i + 2] = 180;
          buf[i + 3] = 255;
        }
      }
      return buf;
    }

    it("produces zero transparent corner pixels for non-cardinal rotation with Auto-crop", () => {
      const w = 160;
      const h = 120;
      const src = makeOpaqueImage(w, h);
      const composed = composeGeometryHomography(w, h, {
        straightenDeg: 11.4,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "auto-crop"
      });
      expect(composed.valid).toBe(true);
      expect(composed.outWidth).toBeLessThan(w);
      expect(composed.outHeight).toBeLessThan(h);

      const warped = warpPerspectiveRgba(
        src,
        w,
        h,
        composed.dstToSrc,
        composed.outWidth,
        composed.outHeight
      );
      let transparentPixels = 0;
      for (let i = 3; i < warped.length; i += 4) {
        if (warped[i] < 255) transparentPixels++;
      }
      expect(transparentPixels).toBe(0);
    });

    it("expands canvas with transparent corners when edgeFill is transparent or ai-fill", () => {
      const w = 120;
      const h = 80;
      const src = makeOpaqueImage(w, h);
      const composed = composeGeometryHomography(w, h, {
        straightenDeg: 15,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent"
      });
      expect(composed.valid).toBe(true);
      expect(composed.outWidth).toBeGreaterThan(w);
      expect(composed.outHeight).toBeGreaterThan(h);

      const warped = warpPerspectiveRgba(
        src,
        w,
        h,
        composed.dstToSrc,
        composed.outWidth,
        composed.outHeight
      );
      // Top-left corner (0, 0) must be transparent
      expect(warped[3]).toBe(0);
      // Center pixel must be opaque
      const cx = Math.floor(composed.outWidth / 2);
      const cy = Math.floor(composed.outHeight / 2);
      expect(warped[(cy * composed.outWidth + cx) * 4 + 3]).toBe(255);
    });

    it("composes rotation and keystone with Auto-crop into an opaque output", () => {
      const w = 140;
      const h = 100;
      const src = makeOpaqueImage(w, h);
      const composed = composeGeometryHomography(w, h, {
        straightenDeg: -6.5,
        verticalKeystone: 18,
        horizontalKeystone: -10,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "auto-crop"
      });
      expect(composed.valid).toBe(true);
      const warped = warpPerspectiveRgba(
        src,
        w,
        h,
        composed.dstToSrc,
        composed.outWidth,
        composed.outHeight
      );
      for (let i = 3; i < warped.length; i += 4) {
        expect(warped[i]).toBe(255);
      }
    });

    it("rejects self-intersecting 4-corner dewarp quad gracefully", () => {
      const composed = composeGeometryHomography(200, 150, {
        straightenDeg: 0,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: true,
        dewarpQuad: [
          { x: 10, y: 10 },
          { x: 190, y: 140 },
          { x: 190, y: 10 },
          { x: 10, y: 140 }
        ],
        edgeFill: "auto-crop"
      });
      expect(composed.valid).toBe(false);
      expect(composed.error).toBeTruthy();
    });
  });

  describe("hitTestPerspectiveHandle & isDewarpQuadModified", () => {
    it("maintains at least 12 screen px hit target at low zoom scales", () => {
      const quad = createDefaultDewarpQuad(1000, 800);
      // At 0.25x zoom, 12 screen px = 48 image px => radius >= 24 image px
      expect(hitTestPerspectiveHandle({ x: 20, y: 20 }, quad, 0.25)).toBe("nw");
      expect(hitTestPerspectiveHandle({ x: 982, y: 785 }, quad, 0.25)).toBe("se");
      expect(hitTestPerspectiveHandle({ x: 500, y: 400 }, quad, 0.25)).toBeNull();
    });

    it("detects whether a dewarp quad has been modified from default corners", () => {
      const def = createDefaultDewarpQuad(500, 400);
      expect(isDewarpQuadModified(def, 500, 400)).toBe(false);
      const moved: Quad = [{ x: 12, y: 5 }, def[1], def[2], def[3]];
      expect(isDewarpQuadModified(moved, 500, 400)).toBe(true);
    });
  });

  describe("straighten draft parsing and commit", () => {
    it("returns null for empty and partial numeric drafts so typing never snaps to 0", () => {
      expect(parseStraightenDraft("")).toBeNull();
      expect(parseStraightenDraft("   ")).toBeNull();
      expect(parseStraightenDraft("-")).toBeNull();
      expect(parseStraightenDraft("-.")).toBeNull();
      expect(parseStraightenDraft(".")).toBeNull();
      expect(parseStraightenDraft("+")).toBeNull();
      expect(parseStraightenDraft("abc")).toBeNull();
    });

    it("parses negative and decimal values and clamps to [-45, 45]", () => {
      expect(parseStraightenDraft("-3")).toBe(-3);
      expect(parseStraightenDraft("-3.")).toBe(-3);
      expect(parseStraightenDraft("-3.5")).toBe(-3.5);
      expect(parseStraightenDraft("-.5")).toBe(-0.5);
      expect(parseStraightenDraft("-90")).toBe(-45);
      expect(parseStraightenDraft("62.46")).toBe(45);
      expect(parseStraightenDraft("-0")).toBe(0);
      expect(Object.is(parseStraightenDraft("-0"), -0)).toBe(false);
    });

    it("commits valid drafts normalized and falls back to clamped previous value on partial/empty", () => {
      expect(commitStraightenDraft("-3.5", 0)).toEqual({ value: -3.5, draft: "-3.5" });
      expect(commitStraightenDraft("-3.", 0)).toEqual({ value: -3, draft: "-3" });
      expect(commitStraightenDraft("-80", 2)).toEqual({ value: -45, draft: "-45" });
      expect(commitStraightenDraft("80", 2)).toEqual({ value: 45, draft: "45" });
      expect(commitStraightenDraft("-", 4.2)).toEqual({ value: 4.2, draft: "4.2" });
      expect(commitStraightenDraft("", -6.5)).toEqual({ value: -6.5, draft: "-6.5" });
      expect(clampStraightenDeg(Number.NaN)).toBe(0);
    });
  });
});
