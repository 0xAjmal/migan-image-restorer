import { describe, expect, it, vi } from "vitest";
import {
  applyHomographyPoint,
  applyRadialDistortionPoint,
  clampStraightenDeg,
  commitStraightenDraft,
  composeGeometryHomography,
  computeHorizonAngleDeg,
  computeInscribedRect,
  createDefaultDewarpQuad,
  hasLensCorrection,
  hitTestPerspectiveHandle,
  IDENTITY_MATRIX_3X3,
  invertMatrix3x3,
  isAffineHomography,
  isDewarpQuadModified,
  multiplyMatrix3x3,
  parseStraightenDraft,
  solveHomography,
  validateQuad,
  warpPerspectiveCanvas,
  warpPerspectiveRgba,
  type LensCorrectionParams,
  type Matrix3x3,
  type Quad,
  type WarpCanvasScratch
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

  describe("affine fast path & buffer reuse", () => {
    it("detects pure affine homographies vs projective keystone and 4-corner dewarp", () => {
      const rotAuto = composeGeometryHomography(400, 300, {
        straightenDeg: 14.5,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "auto-crop"
      });
      expect(isAffineHomography(rotAuto.srcToDst)).toBe(true);
      expect(isAffineHomography(rotAuto.dstToSrc)).toBe(true);

      const rotTransparent = composeGeometryHomography(400, 300, {
        straightenDeg: -45,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent"
      });
      expect(isAffineHomography(rotTransparent.srcToDst)).toBe(true);
      expect(isAffineHomography(rotTransparent.dstToSrc)).toBe(true);

      const keystone = composeGeometryHomography(400, 300, {
        straightenDeg: 0,
        verticalKeystone: 15,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "auto-crop"
      });
      expect(isAffineHomography(keystone.srcToDst)).toBe(false);
      expect(isAffineHomography(keystone.dstToSrc)).toBe(false);

      const dewarp = composeGeometryHomography(400, 300, {
        straightenDeg: 0,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: true,
        dewarpQuad: [
          { x: 20, y: 15 },
          { x: 370, y: 30 },
          { x: 390, y: 280 },
          { x: 10, y: 270 }
        ],
        edgeFill: "transparent"
      });
      expect(isAffineHomography(dewarp.srcToDst)).toBe(false);
      expect(isAffineHomography(dewarp.dstToSrc)).toBe(false);
    });

    it("routes pure Straighten through Canvas 2D setTransform + drawImage without calling getImageData", () => {
      const composed = composeGeometryHomography(200, 120, {
        straightenDeg: 12,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent"
      });

      const getImageDataSpy = vi.fn();
      const mockSrc = {
        width: 200,
        height: 120,
        getContext: () => ({ getImageData: getImageDataSpy })
      } as unknown as HTMLCanvasElement;

      const setTransformSpy = vi.fn();
      const clearRectSpy = vi.fn();
      const drawImageSpy = vi.fn();
      const putImageDataSpy = vi.fn();

      const scratchCanvas = {
        width: 0,
        height: 0,
        getContext: () => ({
          imageSmoothingEnabled: false,
          imageSmoothingQuality: "low",
          setTransform: setTransformSpy,
          clearRect: clearRectSpy,
          drawImage: drawImageSpy,
          putImageData: putImageDataSpy
        })
      } as unknown as HTMLCanvasElement;

      const scratch: WarpCanvasScratch = { canvas: scratchCanvas, imageData: null };
      const out = warpPerspectiveCanvas(
        mockSrc,
        composed.dstToSrc,
        composed.outWidth,
        composed.outHeight,
        { srcToDst: composed.srcToDst, scratch }
      );

      expect(out).toBe(scratchCanvas);
      expect(out.width).toBe(composed.outWidth);
      expect(out.height).toBe(composed.outHeight);
      expect(getImageDataSpy).not.toHaveBeenCalled();
      expect(putImageDataSpy).not.toHaveBeenCalled();
      expect(clearRectSpy).toHaveBeenCalledWith(0, 0, composed.outWidth, composed.outHeight);
      expect(drawImageSpy).toHaveBeenCalledWith(mockSrc, 0, 0);

      // Verify setTransform sequence: identity clear -> affine srcToDst -> identity reset
      expect(setTransformSpy).toHaveBeenCalledTimes(3);
      expect(setTransformSpy.mock.calls[0]).toEqual([1, 0, 0, 1, 0, 0]);
      const invH8 = 1 / composed.srcToDst[8];
      expect(setTransformSpy.mock.calls[1]).toEqual([
        composed.srcToDst[0] * invH8,
        composed.srcToDst[3] * invH8,
        composed.srcToDst[1] * invH8,
        composed.srcToDst[4] * invH8,
        composed.srcToDst[2] * invH8,
        composed.srcToDst[5] * invH8
      ]);
      expect(setTransformSpy.mock.calls[2]).toEqual([1, 0, 0, 1, 0, 0]);
    });

    it("reuses scratch canvas and ImageData across repeated projective warpPerspectiveCanvas calls", () => {
      const w = 40;
      const h = 30;
      const srcPixels = new Uint8ClampedArray(w * h * 4);
      srcPixels.fill(180);

      const mockSrc = {
        width: w,
        height: h,
        getContext: () => ({
          getImageData: () => ({ width: w, height: h, data: srcPixels })
        })
      } as unknown as HTMLCanvasElement;

      let createImageDataCount = 0;
      const putImageDataSpy = vi.fn();
      const scratchCanvas = {
        width: 0,
        height: 0,
        getContext: () => ({
          createImageData: (cw: number, ch: number) => {
            createImageDataCount += 1;
            return { width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) } as ImageData;
          },
          putImageData: putImageDataSpy
        })
      } as unknown as HTMLCanvasElement;

      const scratch: WarpCanvasScratch = { canvas: scratchCanvas, imageData: null };
      const c1 = composeGeometryHomography(w, h, {
        straightenDeg: 0,
        verticalKeystone: 15,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent"
      });
      const c2 = composeGeometryHomography(w, h, {
        straightenDeg: 0,
        verticalKeystone: -20,
        horizontalKeystone: 10,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent"
      });

      const out1 = warpPerspectiveCanvas(mockSrc, c1.dstToSrc, c1.outWidth, c1.outHeight, {
        srcToDst: c1.srcToDst,
        scratch
      });
      const firstImgData = scratch.imageData;
      const out2 = warpPerspectiveCanvas(mockSrc, c2.dstToSrc, c2.outWidth, c2.outHeight, {
        srcToDst: c2.srcToDst,
        scratch
      });

      expect(out1).toBe(scratchCanvas);
      expect(out2).toBe(scratchCanvas);
      expect(createImageDataCount).toBe(1);
      expect(scratch.imageData).toBe(firstImgData);
      expect(putImageDataSpy).toHaveBeenCalledTimes(2);
    });

    it("reuses outBuffer in warpPerspectiveRgba with zero stale pixels on transparent corners", () => {
      const w = 64;
      const h = 48;
      const src = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < src.length; i += 4) {
        src[i] = (i * 5) & 255;
        src[i + 1] = (i * 9) & 255;
        src[i + 2] = (i * 17) & 255;
        src[i + 3] = 255;
      }

      // Test both affine and projective transforms with pre-polluted outBuffer
      const cases: Array<{ label: string; dstToSrc: Matrix3x3; outW: number; outH: number }> = [];
      const affine = composeGeometryHomography(w, h, {
        straightenDeg: 22,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent"
      });
      cases.push({ label: "affine", dstToSrc: affine.dstToSrc, outW: affine.outWidth, outH: affine.outHeight });

      const projective = composeGeometryHomography(w, h, {
        straightenDeg: 18,
        verticalKeystone: 25,
        horizontalKeystone: -15,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent"
      });
      cases.push({
        label: "projective",
        dstToSrc: projective.dstToSrc,
        outW: projective.outWidth,
        outH: projective.outHeight
      });

      for (const tc of cases) {
        const fresh = warpPerspectiveRgba(src, w, h, tc.dstToSrc, tc.outW, tc.outH);
        const dirtyBuf = new Uint8ClampedArray(tc.outW * tc.outH * 4);
        dirtyBuf.fill(255);
        const reused = warpPerspectiveRgba(src, w, h, tc.dstToSrc, tc.outW, tc.outH, dirtyBuf);
        expect(reused).toBe(dirtyBuf);
        expect(reused).toEqual(fresh);
        let transparentCount = 0;
        for (let i = 0; i < reused.length; i += 4) {
          if (reused[i + 3] === 0) {
            transparentCount += 1;
            expect(reused[i]).toBe(0);
            expect(reused[i + 1]).toBe(0);
            expect(reused[i + 2]).toBe(0);
          }
        }
        expect(transparentCount).toBeGreaterThan(0);
      }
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

  describe("optical lens correction (radial distortion, chromatic aberration, optical vignette)", () => {
    const ZERO_LENS_CORRECTION: LensCorrectionParams = {
      distortion: 0,
      edgeCurvature: 0,
      caRedCyan: 0,
      caBlueYellow: 0,
      vignette: 0
    };

    it("detects active lens correction parameters and preserves identity when all zero", () => {
      expect(hasLensCorrection(undefined)).toBe(false);
      expect(hasLensCorrection(ZERO_LENS_CORRECTION)).toBe(false);
      expect(hasLensCorrection({ ...ZERO_LENS_CORRECTION, distortion: -10 })).toBe(true);
      expect(hasLensCorrection({ ...ZERO_LENS_CORRECTION, edgeCurvature: 5 })).toBe(true);
      expect(hasLensCorrection({ ...ZERO_LENS_CORRECTION, caRedCyan: 4 })).toBe(true);
      expect(hasLensCorrection({ ...ZERO_LENS_CORRECTION, caBlueYellow: -3 })).toBe(true);
      expect(hasLensCorrection({ ...ZERO_LENS_CORRECTION, vignette: 20 })).toBe(true);
    });

    it("curves straight horizontal lines in opposite directions for negative vs positive Distortion", () => {
      const w = 100;
      const h = 100;
      const cornerPt = { x: 90, y: 10 };
      const topMidPt = { x: 50, y: 10 };

      const negCorner = applyRadialDistortionPoint(cornerPt, w, h, {
        ...ZERO_LENS_CORRECTION,
        distortion: -60
      });
      const negTopMid = applyRadialDistortionPoint(topMidPt, w, h, {
        ...ZERO_LENS_CORRECTION,
        distortion: -60
      });
      // Negative distortion pulls corners closer to center (larger y at top) than top midpoint
      expect(negCorner.y).toBeGreaterThan(negTopMid.y);

      const posCorner = applyRadialDistortionPoint(cornerPt, w, h, {
        ...ZERO_LENS_CORRECTION,
        distortion: 60
      });
      const posTopMid = applyRadialDistortionPoint(topMidPt, w, h, {
        ...ZERO_LENS_CORRECTION,
        distortion: 60
      });
      // Positive distortion pushes corners further from center (smaller y at top) than top midpoint
      expect(posCorner.y).toBeLessThan(posTopMid.y);
    });

    it("shifts only red for Red/Cyan and only blue for Blue/Yellow without moving the green channel", () => {
      const w = 64;
      const h = 64;
      const src = new Uint8ClampedArray(w * h * 4);
      // Horizontal smooth ramp across x so radial shifts produce clear channel deltas
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const v = Math.round((x / (w - 1)) * 255);
          src[i] = v;
          src[i + 1] = v;
          src[i + 2] = v;
          src[i + 3] = 255;
        }
      }

      const redOnly = warpPerspectiveRgba(src, w, h, IDENTITY_MATRIX_3X3, w, h, undefined, {
        ...ZERO_LENS_CORRECTION,
        caRedCyan: 80
      });
      const blueOnly = warpPerspectiveRgba(src, w, h, IDENTITY_MATRIX_3X3, w, h, undefined, {
        ...ZERO_LENS_CORRECTION,
        caBlueYellow: -80
      });

      // Sample near right edge (x=58, y=32): radial scale shifts x outward/inward
      const probeIdx = (32 * w + 58) * 4;
      expect(redOnly[probeIdx]).not.toBe(src[probeIdx]);
      expect(redOnly[probeIdx + 1]).toBe(src[probeIdx + 1]);
      expect(redOnly[probeIdx + 2]).toBe(src[probeIdx + 2]);

      expect(blueOnly[probeIdx]).toBe(src[probeIdx]);
      expect(blueOnly[probeIdx + 1]).toBe(src[probeIdx + 1]);
      expect(blueOnly[probeIdx + 2]).not.toBe(src[probeIdx + 2]);
    });

    it("brightens corners for positive Optical Vignette, darkens for negative, clamps RGB to [0,255], and preserves alpha", () => {
      const w = 32;
      const h = 32;
      const src = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        src[i * 4] = 180;
        src[i * 4 + 1] = 150;
        src[i * 4 + 2] = 120;
        src[i * 4 + 3] = 210;
      }

      const brightened = warpPerspectiveRgba(src, w, h, IDENTITY_MATRIX_3X3, w, h, undefined, {
        ...ZERO_LENS_CORRECTION,
        vignette: 80
      });
      const darkened = warpPerspectiveRgba(src, w, h, IDENTITY_MATRIX_3X3, w, h, undefined, {
        ...ZERO_LENS_CORRECTION,
        vignette: -80
      });

      const cornerIdx = 0;
      const centerIdx = (16 * w + 16) * 4;

      expect(brightened[cornerIdx]).toBe(255); // clamped
      expect(brightened[cornerIdx + 1]).toBeGreaterThan(150);
      expect(brightened[cornerIdx + 2]).toBeGreaterThan(120);
      expect(brightened[centerIdx]).toBe(180);
      expect(brightened[cornerIdx + 3]).toBe(210);

      expect(darkened[cornerIdx]).toBeLessThan(180);
      expect(darkened[centerIdx]).toBe(180);
      expect(darkened[cornerIdx + 3]).toBe(210);
    });

    it("auto-crops curved pincushion/barrel boundaries with zero transparent corner or edge wedges", () => {
      const w = 80;
      const h = 60;
      const src = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        src[i * 4] = 120;
        src[i * 4 + 1] = 180;
        src[i * 4 + 2] = 220;
        src[i * 4 + 3] = 255;
      }

      const lensCases = [
        { ...ZERO_LENS_CORRECTION, distortion: 75 },
        { ...ZERO_LENS_CORRECTION, distortion: 45, edgeCurvature: 60 },
        { ...ZERO_LENS_CORRECTION, distortion: -40, edgeCurvature: 90 }
      ];

      for (const lens of lensCases) {
        const composed = composeGeometryHomography(w, h, {
          straightenDeg: 0,
          verticalKeystone: 0,
          horizontalKeystone: 0,
          dewarpEnabled: false,
          dewarpQuad: null,
          edgeFill: "auto-crop",
          lens
        });
        expect(composed.valid).toBe(true);
        const out = warpPerspectiveRgba(
          src,
          w,
          h,
          composed.dstToSrc,
          composed.outWidth,
          composed.outHeight,
          undefined,
          lens
        );

        let transparentPixels = 0;
        for (let i = 3; i < out.length; i += 4) {
          if (out[i] < 250) transparentPixels += 1;
        }
        expect(transparentPixels).toBe(0);
      }

      // Transparent mode leaves curved exposed corners transparent for positive distortion
      const transparentComposed = composeGeometryHomography(w, h, {
        straightenDeg: 0,
        verticalKeystone: 0,
        horizontalKeystone: 0,
        dewarpEnabled: false,
        dewarpQuad: null,
        edgeFill: "transparent",
        lens: { ...ZERO_LENS_CORRECTION, distortion: 80 }
      });
      const transparentOut = warpPerspectiveRgba(
        src,
        w,
        h,
        transparentComposed.dstToSrc,
        transparentComposed.outWidth,
        transparentComposed.outHeight,
        undefined,
        { ...ZERO_LENS_CORRECTION, distortion: 80 }
      );
      expect(transparentOut[3]).toBe(0);
    });
  });
});
