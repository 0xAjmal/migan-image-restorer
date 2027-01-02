import { describe, expect, it } from "vitest";
import {
  blendRestoredFaceOntoImage,
  blendRestoredRgba,
  computeFaceFeatherWeight,
  decodeYuNetDetections,
  doesAlignedFaceOverlapMask,
  estimateSimilarityTransform,
  extractAlignedFaceTensor,
  FFHQ_TEMPLATE_512,
  hitTestDetectedFace,
  invertAffine2x3,
  prepareYuNetInput,
  type DetectedFace,
  type YuNetRawOutputs
} from "./faceRestore";

describe("blendRestoredRgba", () => {
  it("blends RGB according to blendPct while preserving original alpha", () => {
    const orig = new Uint8ClampedArray([100, 50, 20, 128, 200, 100, 0, 255]);
    const rest = new Uint8ClampedArray([200, 150, 120, 255, 0, 200, 100, 0]);

    const half = blendRestoredRgba(orig, rest, 50);
    expect(Array.from(half)).toEqual([150, 100, 70, 128, 100, 150, 50, 255]);

    const zero = blendRestoredRgba(orig, rest, 0);
    expect(Array.from(zero)).toEqual(Array.from(orig));

    const full = blendRestoredRgba(orig, rest, 100);
    expect(Array.from(full)).toEqual([200, 150, 120, 128, 0, 200, 100, 255]);
  });

  it("respects maskRgba (R=0 applies restoration, R=255 preserves original)", () => {
    const orig = new Uint8ClampedArray([10, 20, 30, 200, 40, 50, 60, 255]);
    const rest = new Uint8ClampedArray([110, 120, 130, 255, 240, 250, 200, 255]);
    // Pixel 0 masked in (R=0), Pixel 1 masked out (R=255)
    const mask = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);

    const blended = blendRestoredRgba(orig, rest, 80, mask);
    expect(blended[0]).toBe(90);
    expect(blended[1]).toBe(100);
    expect(blended[2]).toBe(110);
    expect(blended[3]).toBe(200);
    // Pixel 1 untouched
    expect(Array.from(blended.slice(4, 8))).toEqual([40, 50, 60, 255]);
  });
});

describe("prepareYuNetInput and decodeYuNetDetections", () => {
  it("letterboxes RGBA into BGR [0, 255] NCHW float32 preserving aspect ratio", () => {
    const w = 4;
    const h = 2;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 200; // R
      rgba[i * 4 + 1] = 100; // G
      rgba[i * 4 + 2] = 50; // B
      rgba[i * 4 + 3] = 255;
    }

    const { data, scale, resizedW, resizedH } = prepareYuNetInput(rgba, w, h, 8);
    expect(scale).toBe(2);
    expect(resizedW).toBe(8);
    expect(resizedH).toBe(4);
    const plane = 64;
    // Top-left pixel should be BGR = (50, 100, 200)
    expect(data[0]).toBeCloseTo(50, 1);
    expect(data[plane]).toBeCloseTo(100, 1);
    expect(data[2 * plane]).toBeCloseTo(200, 1);
    // Padded bottom row should be 0
    expect(data[5 * 8]).toBe(0);
    expect(data[plane + 5 * 8]).toBe(0);
    expect(data[2 * plane + 5 * 8]).toBe(0);
  });

  it("decodes YuNet multi-stride boxes & landmarks and applies IoU NMS", () => {
    const makeEmpty = (): YuNetRawOutputs => ({
      cls_8: new Float32Array(80 * 80),
      cls_16: new Float32Array(40 * 40),
      cls_32: new Float32Array(20 * 20),
      obj_8: new Float32Array(80 * 80),
      obj_16: new Float32Array(40 * 40),
      obj_32: new Float32Array(20 * 20),
      bbox_8: new Float32Array(80 * 80 * 4),
      bbox_16: new Float32Array(40 * 40 * 4),
      bbox_32: new Float32Array(20 * 20 * 4),
      kps_8: new Float32Array(80 * 80 * 10),
      kps_16: new Float32Array(40 * 40 * 10),
      kps_32: new Float32Array(20 * 20 * 10)
    });

    const out = makeEmpty();
    // Place two overlapping detections at stride 32 around cell (10, 10) -> (320, 320)
    const idx1 = 10 * 20 + 10;
    out.cls_32[idx1] = 0.9;
    out.obj_32[idx1] = 0.9;
    out.bbox_32[idx1 * 4 + 0] = 0;
    out.bbox_32[idx1 * 4 + 1] = 0;
    out.bbox_32[idx1 * 4 + 2] = Math.log(4); // width = 128
    out.bbox_32[idx1 * 4 + 3] = Math.log(4); // height = 128
    out.kps_32[idx1 * 10 + 0] = -1;
    out.kps_32[idx1 * 10 + 1] = -0.5;

    const idx2 = 10 * 20 + 11; // overlapping neighbor with lower score
    out.cls_32[idx2] = 0.7;
    out.obj_32[idx2] = 0.7;
    out.bbox_32[idx2 * 4 + 0] = -0.8;
    out.bbox_32[idx2 * 4 + 1] = 0;
    out.bbox_32[idx2 * 4 + 2] = Math.log(4);
    out.bbox_32[idx2 * 4 + 3] = Math.log(4);

    // Place a second distinct face at cell (3, 3) -> (96, 96)
    const idx3 = 3 * 20 + 3;
    out.cls_32[idx3] = 0.81;
    out.obj_32[idx3] = 0.81;
    out.bbox_32[idx3 * 4 + 2] = Math.log(3);
    out.bbox_32[idx3 * 4 + 3] = Math.log(3);

    const faces = decodeYuNetDetections(out, 640, 640, 1.0);
    expect(faces).toHaveLength(2);
    expect(faces[0].score).toBeCloseTo(0.9, 3);
    expect(faces[0].x1).toBeCloseTo(256, 1);
    expect(faces[0].x2).toBeCloseTo(384, 1);
    expect(faces[0].landmarks[0].x).toBeCloseTo(288, 1);
    expect(faces[1].score).toBeCloseTo(0.81, 3);
  });
});

describe("similarity transform, crop extraction, and feathered paste-back", () => {
  it("recovers exact 2D similarity transform (scale + rotation + translation) and its inverse", () => {
    const angle = Math.PI / 12;
    const scale = 0.5;
    const tx = 120;
    const ty = 80;
    const cos = Math.cos(angle) * scale;
    const sin = Math.sin(angle) * scale;

    // Generate source landmarks by transforming FFHQ_TEMPLATE_512
    const srcPoints = FFHQ_TEMPLATE_512.map(p => ({
      x: cos * p.x - sin * p.y + tx,
      y: sin * p.x + cos * p.y + ty
    }));

    const m = estimateSimilarityTransform(srcPoints, FFHQ_TEMPLATE_512);
    for (let i = 0; i < srcPoints.length; i++) {
      const mx = m.a * srcPoints[i].x + m.b * srcPoints[i].y + m.tx;
      const my = m.c * srcPoints[i].x + m.d * srcPoints[i].y + m.ty;
      expect(mx).toBeCloseTo(FFHQ_TEMPLATE_512[i].x, 2);
      expect(my).toBeCloseTo(FFHQ_TEMPLATE_512[i].y, 2);
    }

    const inv = invertAffine2x3(m);
    for (let i = 0; i < srcPoints.length; i++) {
      const sx = inv.a * FFHQ_TEMPLATE_512[i].x + inv.b * FFHQ_TEMPLATE_512[i].y + inv.tx;
      const sy = inv.c * FFHQ_TEMPLATE_512[i].x + inv.d * FFHQ_TEMPLATE_512[i].y + inv.ty;
      expect(sx).toBeCloseTo(srcPoints[i].x, 2);
      expect(sy).toBeCloseTo(srcPoints[i].y, 2);
    }
  });

  it("extracts aligned tensor in [-1, 1] and blends restored face back with smooth feathered edges", () => {
    const size = 32;
    const w = 64;
    const h = 64;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = 40;
      src[i * 4 + 1] = 40;
      src[i * 4 + 2] = 40;
      src[i * 4 + 3] = 200;
    }

    // Identity-like crop centered at (16..48, 16..48) -> [0..32, 0..32]
    const srcToAligned = { a: 1, b: 0, tx: -16, c: 0, d: 1, ty: -16 };
    const cropTensor = extractAlignedFaceTensor(src, w, h, srcToAligned, size);
    const expectedNorm = (40 / 255 - 0.5) * 2;
    expect(cropTensor[0]).toBeCloseTo(expectedNorm, 3);

    // Restored face is bright white (+1.0 in [-1, 1] -> 255)
    const restored = new Float32Array(3 * size * size).fill(1.0);
    const dst = new Uint8ClampedArray(src);
    blendRestoredFaceOntoImage(dst, w, h, restored, srcToAligned, 100, undefined, size);

    // Center pixel (32, 32) should be fully restored (255), alpha preserved (200)
    const centerIdx = (32 * w + 32) * 4;
    expect(dst[centerIdx]).toBe(255);
    expect(dst[centerIdx + 3]).toBe(200);

    // Edge pixel (16, 32) -> ux=0 should have feather weight 0 (untouched = 40)
    const edgeIdx = (32 * w + 16) * 4;
    expect(dst[edgeIdx]).toBe(40);

    // Intermediate pixel (18, 32) -> ux=2 should be smoothly between 40 and 255
    const midIdx = (32 * w + 18) * 4;
    expect(dst[midIdx]).toBeGreaterThan(40);
    expect(dst[midIdx]).toBeLessThan(255);

    // Feather weight sanity
    expect(computeFaceFeatherWeight(0, 16, size)).toBe(0);
    expect(computeFaceFeatherWeight(16, 16, size)).toBe(1);
  });
});

describe("mask-overlap pre-filtering", () => {
  function makeUnmaskedBuffer(w: number, h: number): Uint8ClampedArray {
    const mask = new Uint8ClampedArray(w * h * 4);
    mask.fill(255);
    return mask;
  }

  function paintMaskPixel(mask: Uint8ClampedArray, w: number, x: number, y: number, red = 0): void {
    const idx = (y * w + x) * 4;
    mask[idx] = red;
    mask[idx + 1] = red;
    mask[idx + 2] = red;
    mask[idx + 3] = 255;
  }

  function makeFaceAt(cx: number, cy: number, halfSize: number): DetectedFace {
    const scale = (halfSize * 2) / 512;
    const tx = cx - 256 * scale;
    const ty = cy - 256 * scale;
    const landmarks = FFHQ_TEMPLATE_512.map(p => ({
      x: p.x * scale + tx,
      y: p.y * scale + ty
    })) as DetectedFace["landmarks"];
    return {
      x1: cx - halfSize,
      y1: cy - halfSize,
      x2: cx + halfSize,
      y2: cy + halfSize,
      score: 0.95,
      landmarks
    };
  }

  it("returns false when maskRgba is completely unmasked (all R=255)", () => {
    const w = 128;
    const h = 128;
    const mask = makeUnmaskedBuffer(w, h);
    const face = makeFaceAt(64, 64, 24);
    const srcToAligned = estimateSimilarityTransform(face.landmarks, FFHQ_TEMPLATE_512, face);
    expect(doesAlignedFaceOverlapMask(srcToAligned, mask, w, h)).toBe(false);
  });

  it("returns true when a masked pixel (R<255) falls inside the feathered face footprint", () => {
    const w = 128;
    const h = 128;
    const mask = makeUnmaskedBuffer(w, h);
    const face = makeFaceAt(32, 32, 16);
    paintMaskPixel(mask, w, 32, 32, 128);
    const srcToAligned = estimateSimilarityTransform(face.landmarks, FFHQ_TEMPLATE_512, face);
    expect(doesAlignedFaceOverlapMask(srcToAligned, mask, w, h)).toBe(true);
  });

  it("returns false when masked pixels lie outside the face's inverse-warp footprint", () => {
    const w = 128;
    const h = 128;
    const mask = makeUnmaskedBuffer(w, h);
    const leftFace = makeFaceAt(24, 64, 16);
    const rightFace = makeFaceAt(104, 64, 16);
    // Paint mask only on the right face
    for (let y = 56; y <= 72; y++) {
      for (let x = 96; x <= 112; x++) {
        paintMaskPixel(mask, w, x, y, 0);
      }
    }
    const leftAligned = estimateSimilarityTransform(leftFace.landmarks, FFHQ_TEMPLATE_512, leftFace);
    const rightAligned = estimateSimilarityTransform(rightFace.landmarks, FFHQ_TEMPLATE_512, rightFace);
    expect(doesAlignedFaceOverlapMask(leftAligned, mask, w, h)).toBe(false);
    expect(doesAlignedFaceOverlapMask(rightAligned, mask, w, h)).toBe(true);
  });

  it("ignores masked pixels strictly on the zero-feather outer border of the aligned crop", () => {
    const w = 64;
    const h = 64;
    const size = 32;
    const srcToAligned = { a: 1, b: 0, tx: -16, c: 0, d: 1, ty: -16 };
    const mask = makeUnmaskedBuffer(w, h);
    // Pixel (16, 16) maps to aligned (0, 0), where computeFaceFeatherWeight === 0
    paintMaskPixel(mask, w, 16, 16, 0);
    expect(doesAlignedFaceOverlapMask(srcToAligned, mask, w, h, size)).toBe(false);

    // Pixel (32, 32) maps to aligned (16, 16), where feather weight === 1
    paintMaskPixel(mask, w, 32, 32, 0);
    expect(doesAlignedFaceOverlapMask(srcToAligned, mask, w, h, size)).toBe(true);
  });

  it("matches full-canvas results when given cropped mask sub-rectangles with maskOffsetX/Y", () => {
    const w = 128;
    const h = 128;
    const fullMask = makeUnmaskedBuffer(w, h);
    const face = makeFaceAt(80, 72, 20);
    const srcToAligned = estimateSimilarityTransform(face.landmarks, FFHQ_TEMPLATE_512, face, 512);

    const cropMask = (rx: number, ry: number, rw: number, rh: number): Uint8ClampedArray => {
      const sub = new Uint8ClampedArray(rw * rh * 4);
      for (let y = 0; y < rh; y++) {
        const srcOff = ((ry + y) * w + rx) * 4;
        const dstOff = y * rw * 4;
        sub.set(fullMask.subarray(srcOff, srcOff + rw * 4), dstOff);
      }
      return sub;
    };

    // Unmasked sub-rectangle covering the face returns false
    expect(doesAlignedFaceOverlapMask(srcToAligned, cropMask(50, 44, 60, 56), 60, 56, 512, 50, 44)).toBe(false);

    // Paint a single masked pixel inside the face's feathered region at (84, 76)
    paintMaskPixel(fullMask, w, 84, 76, 100);

    // Sub-rectangle containing (84, 76) returns true
    expect(doesAlignedFaceOverlapMask(srcToAligned, cropMask(80, 70, 16, 16), 16, 16, 512, 80, 70)).toBe(true);

    // Sub-rectangle not containing (84, 76) returns false
    expect(doesAlignedFaceOverlapMask(srcToAligned, cropMask(60, 52, 16, 16), 16, 16, 512, 60, 52)).toBe(false);

    // Sub-rectangle completely outside face bounds returns false
    expect(doesAlignedFaceOverlapMask(srcToAligned, cropMask(0, 0, 20, 20), 20, 20, 512, 0, 0)).toBe(false);
  });

  it("ignores masked pixels in the zero-feather corner region (r >= 1.05) with rotated transforms", () => {
    const w = 64;
    const h = 64;
    const size = 32;
    const srcToAligned = { a: 1, b: 0, tx: -16, c: 0, d: 1, ty: -16 };
    const mask = makeUnmaskedBuffer(w, h);
    // Aligned (1, 1) has nx = ny = (1 - 15.5) / 15.5 = -0.9355 -> r^2 = 1.75 >= 1.1025 -> feather === 0
    paintMaskPixel(mask, w, 17, 17, 0);
    expect(computeFaceFeatherWeight(1, 1, size)).toBe(0);
    expect(doesAlignedFaceOverlapMask(srcToAligned, mask, w, h, size)).toBe(false);
    // Sub-rectangle covering (16..20, 16..20) also returns false
    const sub = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    sub[(1 * 4 + 1) * 4] = 0; // maps to image (17, 17)
    expect(doesAlignedFaceOverlapMask(srcToAligned, sub, 4, 4, size, 16, 16)).toBe(false);
  });
});

describe("optimized feather weight and face blending equivalence", () => {
  function referenceFeatherWeight(ux: number, uy: number, size: number): number {
    const margin = size * 0.14;
    const distEdge = Math.min(ux, uy, size - 1 - ux, size - 1 - uy);
    if (distEdge <= 0) return 0;
    const tEdge = Math.max(0, Math.min(1, distEdge / margin));
    const edgeSmooth = tEdge * tEdge * (3 - 2 * tEdge);
    const half = (size - 1) * 0.5;
    const nx = (ux - half) / half;
    const ny = (uy - half) / half;
    const r = Math.hypot(nx, ny);
    const tRad = Math.max(0, Math.min(1, (1.05 - r) / 0.2));
    const radSmooth = tRad * tRad * (3 - 2 * tRad);
    return edgeSmooth * radSmooth;
  }

  function referenceBlendRestoredFaceOntoImage(
    dstRgba: Uint8ClampedArray,
    dstW: number,
    dstH: number,
    restoredNchw: Float32Array,
    srcToAligned: { a: number; b: number; tx: number; c: number; d: number; ty: number },
    blendPct: number,
    maskRgba?: Uint8ClampedArray,
    cropSize = 512
  ): void {
    const blend = Math.max(0, Math.min(1, blendPct / 100));
    if (blend <= 0) return;
    const maxC = cropSize - 1;
    const planeSize = cropSize * cropSize;
    for (let y = 0; y < dstH; y++) {
      for (let x = 0; x < dstW; x++) {
        const ux = srcToAligned.a * x + srcToAligned.b * y + srcToAligned.tx;
        const uy = srcToAligned.c * x + srcToAligned.d * y + srcToAligned.ty;
        if (ux < 0 || uy < 0 || ux > maxC || uy > maxC) continue;
        const feather = referenceFeatherWeight(ux, uy, cropSize);
        if (feather <= 0) continue;
        const dstIdx = (y * dstW + x) * 4;
        const maskAlpha = maskRgba ? 1 - maskRgba[dstIdx] / 255 : 1;
        const weight = feather * blend * maskAlpha;
        if (weight <= 0) continue;
        const cx0 = Math.floor(ux);
        const cy0 = Math.floor(uy);
        const cx1 = Math.min(maxC, cx0 + 1);
        const cy1 = Math.min(maxC, cy0 + 1);
        const fx = ux - cx0;
        const fy = uy - cy0;
        const wx0 = 1 - fx;
        const wy0 = 1 - fy;
        const p00 = cy0 * cropSize + cx0;
        const p10 = cy0 * cropSize + cx1;
        const p01 = cy1 * cropSize + cx0;
        const p11 = cy1 * cropSize + cx1;
        const w00 = wx0 * wy0;
        const w10 = fx * wy0;
        const w01 = wx0 * fy;
        const w11 = fx * fy;
        const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
        const rr = clamp255(((restoredNchw[p00] * w00 + restoredNchw[p10] * w10 + restoredNchw[p01] * w01 + restoredNchw[p11] * w11) * 0.5 + 0.5) * 255);
        const rg = clamp255(((restoredNchw[planeSize + p00] * w00 + restoredNchw[planeSize + p10] * w10 + restoredNchw[planeSize + p01] * w01 + restoredNchw[planeSize + p11] * w11) * 0.5 + 0.5) * 255);
        const rb = clamp255(((restoredNchw[2 * planeSize + p00] * w00 + restoredNchw[2 * planeSize + p10] * w10 + restoredNchw[2 * planeSize + p01] * w01 + restoredNchw[2 * planeSize + p11] * w11) * 0.5 + 0.5) * 255);
        const inv = 1 - weight;
        dstRgba[dstIdx] = Math.round(dstRgba[dstIdx] * inv + rr * weight);
        dstRgba[dstIdx + 1] = Math.round(dstRgba[dstIdx + 1] * inv + rg * weight);
        dstRgba[dstIdx + 2] = Math.round(dstRgba[dstIdx + 2] * inv + rb * weight);
      }
    }
  }

  it("computeFaceFeatherWeight matches reference Math.hypot formula across all radial bands", () => {
    for (const size of [32, 64, 512]) {
      for (let i = 0; i <= 20; i++) {
        for (let j = 0; j <= 20; j++) {
          const ux = (i / 20) * (size - 1);
          const uy = (j / 20) * (size - 1);
          const actual = computeFaceFeatherWeight(ux, uy, size);
          const expected = referenceFeatherWeight(ux, uy, size);
          expect(actual).toBeCloseTo(expected, 10);
        }
      }
    }
  });

  it("blendRestoredFaceOntoImage matches reference scalar math within 1 channel unit across rotated and masked faces", () => {
    const dstW = 140;
    const dstH = 120;
    const baseDst = new Uint8ClampedArray(dstW * dstH * 4);
    for (let y = 0; y < dstH; y++) {
      for (let x = 0; x < dstW; x++) {
        const idx = (y * dstW + x) * 4;
        baseDst[idx] = (x * 3 + y) & 255;
        baseDst[idx + 1] = (y * 5 + 40) & 255;
        baseDst[idx + 2] = ((x + y) * 2) & 255;
        baseDst[idx + 3] = 190 + ((x + y) % 60);
      }
    }

    // Partial gradient mask (some masked-in R=0, some feathered R=128, some unmasked R=255)
    const mask = new Uint8ClampedArray(dstW * dstH * 4).fill(255);
    for (let y = 20; y < 100; y++) {
      for (let x = 35; x < 110; x++) {
        const idx = (y * dstW + x) * 4;
        const m = x < 60 ? 0 : x < 85 ? 128 : 255;
        mask[idx] = m;
        mask[idx + 1] = m;
        mask[idx + 2] = m;
      }
    }

    for (const cropSize of [64, 512]) {
      const restored = new Float32Array(3 * cropSize * cropSize);
      const plane = cropSize * cropSize;
      for (let y = 0; y < cropSize; y++) {
        for (let x = 0; x < cropSize; x++) {
          const i = y * cropSize + x;
          restored[i] = (x / (cropSize - 1)) * 2 - 1;
          restored[plane + i] = (y / (cropSize - 1)) * 2 - 1;
          restored[2 * plane + i] = Math.sin((x + y) * 0.15);
        }
      }

      // Rotated + scaled similarity transform mapping destination center (70, 60) -> crop center
      const angle = 0.37;
      const scale = (cropSize - 1) / 80;
      const cos = Math.cos(angle) * scale;
      const sin = Math.sin(angle) * scale;
      const half = (cropSize - 1) * 0.5;
      const srcToAligned = {
        a: cos,
        b: -sin,
        tx: half - (cos * 70 - sin * 60),
        c: sin,
        d: cos,
        ty: half - (sin * 70 + cos * 60)
      };

      for (const [blendPct, activeMask] of [
        [100, undefined],
        [70, mask],
        [0, undefined]
      ] as const) {
        const actual = new Uint8ClampedArray(baseDst);
        const expected = new Uint8ClampedArray(baseDst);

        blendRestoredFaceOntoImage(actual, dstW, dstH, restored, srcToAligned, blendPct, activeMask, cropSize);
        referenceBlendRestoredFaceOntoImage(expected, dstW, dstH, restored, srcToAligned, blendPct, activeMask, cropSize);

        let maxDiff = 0;
        for (let i = 0; i < actual.length; i += 4) {
          for (let ch = 0; ch < 3; ch++) {
            const diff = Math.abs(actual[i + ch] - expected[i + ch]);
            if (diff > maxDiff) maxDiff = diff;
          }
          // Alpha must be preserved identically
          expect(actual[i + 3]).toBe(baseDst[i + 3]);
        }
        expect(maxDiff).toBeLessThanOrEqual(1);
      }
    }
  });

  it("clamps out-of-range restoredNchw values to [0, 255] and preserves alpha", () => {
    const size = 32;
    const w = 48;
    const h = 48;
    const dst = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      dst[i * 4] = 100;
      dst[i * 4 + 1] = 100;
      dst[i * 4 + 2] = 100;
      dst[i * 4 + 3] = 177;
    }

    const restored = new Float32Array(3 * size * size);
    const plane = size * size;
    restored.fill(2.5, 0, plane); // R > 1 -> clamps to 255
    restored.fill(-2.5, plane, 2 * plane); // G < -1 -> clamps to 0
    restored.fill(0.0, 2 * plane, 3 * plane); // B = 0 -> 128

    const srcToAligned = { a: 1, b: 0, tx: -8, c: 0, d: 1, ty: -8 };
    blendRestoredFaceOntoImage(dst, w, h, restored, srcToAligned, 100, undefined, size);

    const centerIdx = (24 * w + 24) * 4;
    expect(dst[centerIdx]).toBe(255);
    expect(dst[centerIdx + 1]).toBe(0);
    expect(dst[centerIdx + 2]).toBe(128);
    expect(dst[centerIdx + 3]).toBe(177);
  });
});

describe("hitTestDetectedFace", () => {
  const faces = [
    { x1: 20, y1: 40, x2: 120, y2: 140 }, // large box (area 10000)
    { x1: 50, y1: 60, x2: 90, y2: 100 }, // nested smaller box (area 1600)
    { x1: 200, y1: 40, x2: 260, y2: 100 } // separate box
  ];

  it("returns matching face index inside box and prefers smaller box when overlapping", () => {
    expect(hitTestDetectedFace({ x: 30, y: 50 }, faces, 1)).toBe(0);
    expect(hitTestDetectedFace({ x: 70, y: 80 }, faces, 1)).toBe(1);
    expect(hitTestDetectedFace({ x: 230, y: 70 }, faces, 1)).toBe(2);
    expect(hitTestDetectedFace({ x: 160, y: 70 }, faces, 1)).toBe(-1);
  });

  it("hits the top-left numbered badge area above a face box", () => {
    expect(hitTestDetectedFace({ x: 205, y: 28 }, faces, 1)).toBe(2);
  });
});
