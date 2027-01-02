import { describe, expect, it } from "vitest";
import {
  computeSamResizeGeometry,
  computeSegmentHoverDeadbandPx,
  computeSegmentPreviewDimensions,
  decodeSamLogitsToMaskPatch,
  decodeSamLogitsToPreviewPatch,
  preprocessRgbaForSam,
  preprocessRgbaForSam2,
  SAM_IMAGE_MEAN,
  SAM_IMAGE_STD,
  SAM_MASK_SIZE,
  scalePromptPointsForSam,
  SEGMENT_HOVER_MAX_DEADBAND_PX,
  selectBestMaskIndex,
  selectBestSamMaskIndex,
  shouldTriggerSegmentHoverDecode
} from "./segmentMask";

describe("computeSamResizeGeometry", () => {
  it("scales landscape images so width equals 1024", () => {
    const geom = computeSamResizeGeometry(2048, 1024);
    expect(geom.resizedW).toBe(1024);
    expect(geom.resizedH).toBe(512);
    expect(geom.scale).toBeCloseTo(0.5);
  });

  it("scales portrait images so height equals 1024", () => {
    const geom = computeSamResizeGeometry(500, 1000);
    expect(geom.resizedW).toBe(512);
    expect(geom.resizedH).toBe(1024);
    expect(geom.scale).toBeCloseTo(1.024);
  });
});

describe("preprocessRgbaForSam", () => {
  it("normalizes RGB channels with ImageNet mean/std and zero-pads outside resized bounds", () => {
    // 4x2 solid white image resized into a 16x16 encoder target => resizedW=16, resizedH=8
    const rgba = new Uint8ClampedArray(4 * 2 * 4).fill(255);
    const { pixelValues, resizedW, resizedH } = preprocessRgbaForSam(rgba, 4, 2, 16);

    expect(resizedW).toBe(16);
    expect(resizedH).toBe(8);
    expect(pixelValues.length).toBe(3 * 16 * 16);

    const plane = 16 * 16;
    const expectedR = (1 - SAM_IMAGE_MEAN[0]) / SAM_IMAGE_STD[0];
    const expectedG = (1 - SAM_IMAGE_MEAN[1]) / SAM_IMAGE_STD[1];
    const expectedB = (1 - SAM_IMAGE_MEAN[2]) / SAM_IMAGE_STD[2];

    // Inside valid region (row 0, col 0)
    expect(pixelValues[0]).toBeCloseTo(expectedR, 4);
    expect(pixelValues[plane]).toBeCloseTo(expectedG, 4);
    expect(pixelValues[plane * 2]).toBeCloseTo(expectedB, 4);

    // Padded bottom region (row 12, col 0) must be zero
    expect(pixelValues[12 * 16]).toBe(0);
    expect(pixelValues[plane + 12 * 16]).toBe(0);
    expect(pixelValues[plane * 2 + 12 * 16]).toBe(0);
  });
});

describe("preprocessRgbaForSam2", () => {
  it("stretches image directly to targetSize x targetSize without zero padding", () => {
    const rgba = new Uint8ClampedArray(4 * 2 * 4).fill(255);
    const { pixelValues, resizedW, resizedH } = preprocessRgbaForSam2(rgba, 4, 2, 16);
    expect(resizedW).toBe(16);
    expect(resizedH).toBe(16);
    expect(pixelValues.length).toBe(3 * 16 * 16);
    const expectedR = (1 - SAM_IMAGE_MEAN[0]) / SAM_IMAGE_STD[0];
    expect(pixelValues[15 * 16 + 15]).toBeCloseTo(expectedR, 4);
  });
});

describe("scalePromptPointsForSam", () => {
  it("scales coordinates to resized SAM space and maps include/exclude labels to BigInt64", () => {
    const { coords, labels } = scalePromptPointsForSam(
      [
        { x: 100, y: 50, label: 1 },
        { x: 200, y: 100, label: 0 }
      ],
      400,
      200,
      1024,
      512
    );

    expect(Array.from(coords)).toEqual([256, 128, 512, 256]);
    expect(Array.from(labels)).toEqual([1n, 0n]);
  });
});

describe("selectBestMaskIndex", () => {
  it("picks the index with the highest IoU score", () => {
    expect(selectBestMaskIndex(new Float32Array([0.62, 0.91, 0.74]))).toBe(1);
    expect(selectBestMaskIndex(new Float32Array([0.88, 0.45, 0.87]))).toBe(0);
    expect(selectBestMaskIndex(new Float32Array([0.1, 0.2, 0.95]))).toBe(2);
  });
});

describe("decodeSamLogitsToMaskPatch", () => {
  it("unpads, upsamples, thresholds, and extracts a tightly bounded MaskPatch", () => {
    // Target image: 40x20 (landscape 2:1), encoderSize=16, resizedW=16, resizedH=8, maskW=8, maskH=8.
    // Valid logit region in 8x8 grid is width=8, height=4 (rows 0..3).
    const maskW = 8;
    const maskH = 8;
    const predMasks = new Float32Array(3 * maskW * maskH).fill(-5);

    // Mark mask index 1 at logit cells (2..5, 1..2) as positive (+5)
    const offset = 1 * maskW * maskH;
    for (let y = 1; y <= 2; y++) {
      for (let x = 2; x <= 5; x++) {
        predMasks[offset + y * maskW + x] = 5;
      }
    }
    // Put a spurious positive value in the padded bottom half (row 6) — should be ignored!
    predMasks[offset + 6 * maskW + 3] = 10;

    const patch = decodeSamLogitsToMaskPatch(predMasks, 1, maskW, maskH, 16, 8, 40, 20, 0, 16);
    expect(patch).not.toBeNull();
    expect(patch!.rect.w).toBeGreaterThan(0);
    expect(patch!.rect.h).toBeGreaterThan(0);
    expect(patch!.rect.x).toBeGreaterThanOrEqual(8);
    expect(patch!.rect.x + patch!.rect.w).toBeLessThanOrEqual(32);
    expect(patch!.rect.y).toBeGreaterThanOrEqual(3);
    expect(patch!.rect.y + patch!.rect.h).toBeLessThanOrEqual(17);
    expect(patch!.data.length).toBe(patch!.rect.w * patch!.rect.h);
    // All boundary rows/cols should contain at least one selected pixel (tight bounds)
    let topHas = false;
    let bottomHas = false;
    for (let x = 0; x < patch!.rect.w; x++) {
      if (patch!.data[x] === 1) topHas = true;
      if (patch!.data[(patch!.rect.h - 1) * patch!.rect.w + x] === 1) bottomHas = true;
    }
    expect(topHas).toBe(true);
    expect(bottomHas).toBe(true);
  });

  it("returns null when no logits exceed threshold", () => {
    const predMasks = new Float32Array(3 * 8 * 8).fill(-1);
    expect(decodeSamLogitsToMaskPatch(predMasks, 0, 8, 8, 16, 16, 16, 16, 0, 16)).toBeNull();
  });

  function decodeSamLogitsReference(
    predMasks: Float32Array,
    maskIndex: number,
    maskW: number,
    maskH: number,
    resizedW: number,
    resizedH: number,
    targetW: number,
    targetH: number,
    threshold: number = 0,
    encoderSize: number = 1024
  ) {
    if (targetW <= 0 || targetH <= 0 || maskW <= 0 || maskH <= 0 || encoderSize <= 0) {
      return null;
    }
    const planeLen = maskW * maskH;
    const planeOffset = maskIndex * planeLen;
    if (planeOffset < 0 || planeOffset + planeLen > predMasks.length) {
      return null;
    }

    const validMaskW = (resizedW / encoderSize) * maskW;
    const validMaskH = (resizedH / encoderSize) * maskH;
    const xScale = validMaskW / targetW;
    const yScale = validMaskH / targetH;
    const maxSrcX = Math.max(0, maskW - 1);
    const maxSrcY = Math.max(0, maskH - 1);

    const matched = new Uint8Array(targetW * targetH);
    let minX = targetW;
    let maxX = -1;
    let minY = targetH;
    let maxY = -1;

    for (let y = 0; y < targetH; y++) {
      const srcY = Math.max(0, Math.min(maxSrcY, (y + 0.5) * yScale - 0.5));
      const y0 = Math.floor(srcY);
      const y1 = Math.min(maxSrcY, y0 + 1);
      const fy = srcY - y0;
      const wy0 = 1 - fy;
      const row0 = planeOffset + y0 * maskW;
      const row1 = planeOffset + y1 * maskW;
      const dstRow = y * targetW;

      for (let x = 0; x < targetW; x++) {
        const srcX = Math.max(0, Math.min(maxSrcX, (x + 0.5) * xScale - 0.5));
        const x0 = Math.floor(srcX);
        const x1 = Math.min(maxSrcX, x0 + 1);
        const fx = srcX - x0;
        const wx0 = 1 - fx;

        const logit =
          predMasks[row0 + x0] * wx0 * wy0 +
          predMasks[row0 + x1] * fx * wy0 +
          predMasks[row1 + x0] * wx0 * fy +
          predMasks[row1 + x1] * fx * fy;

        if (logit > threshold) {
          matched[dstRow + x] = 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX || maxY < minY) return null;

    const rw = maxX - minX + 1;
    const rh = maxY - minY + 1;
    const data = new Uint8Array(rw * rh);
    for (let row = 0; row < rh; row++) {
      const srcStart = (minY + row) * targetW + minX;
      data.set(matched.subarray(srcStart, srcStart + rw), row * rw);
    }
    return { rect: { x: minX, y: minY, w: rw, h: rh }, data };
  }

  function expectBitExactParity(
    predMasks: Float32Array,
    maskIndex: number,
    maskW: number,
    maskH: number,
    resizedW: number,
    resizedH: number,
    targetW: number,
    targetH: number,
    threshold: number = 0,
    encoderSize: number = 1024
  ) {
    const actual = decodeSamLogitsToMaskPatch(
      predMasks,
      maskIndex,
      maskW,
      maskH,
      resizedW,
      resizedH,
      targetW,
      targetH,
      threshold,
      encoderSize
    );
    const expected = decodeSamLogitsReference(
      predMasks,
      maskIndex,
      maskW,
      maskH,
      resizedW,
      resizedH,
      targetW,
      targetH,
      threshold,
      encoderSize
    );
    if (expected === null) {
      expect(actual).toBeNull();
      return;
    }
    expect(actual).not.toBeNull();
    expect(actual!.rect).toEqual(expected.rect);
    expect(actual!.data.byteOffset).toBe(0);
    expect(actual!.data.buffer.byteLength).toBe(expected.rect.w * expected.rect.h);
    expect(actual!.data.length).toBe(expected.data.length);
    let firstMismatch = -1;
    for (let i = 0; i < expected.data.length; i++) {
      if (actual!.data[i] !== expected.data[i]) {
        firstMismatch = i;
        break;
      }
    }
    expect(firstMismatch).toBe(-1);
  }

  it("matches full-frame reference bit-for-bit across all 4 image edges and corners", () => {
    const maskW = 32;
    const maskH = 32;
    const targetW = 197;
    const targetH = 131;
    const { resizedW, resizedH } = computeSamResizeGeometry(targetW, targetH, 128);

    const edgeCells: Array<[number, number]> = [
      [0, 0], // top-left corner
      [maskW - 1, 0], // top-right edge
      [0, 20], // left edge near bottom of valid region
      [maskW - 1, 20], // right edge near bottom of valid region
      [15, 0], // top edge
      [15, 21] // bottom valid edge
    ];

    for (const [cx, cy] of edgeCells) {
      const predMasks = new Float32Array(maskW * maskH).fill(-3);
      predMasks[cy * maskW + cx] = 4.5;
      expectBitExactParity(predMasks, 0, maskW, maskH, resizedW, resizedH, targetW, targetH, 0, 128);
    }
  });

  it("excludes positive logits in padded bottom and right regions for landscape and portrait images", () => {
    // Landscape: padded bottom
    const maskW = 16;
    const maskH = 16;
    const landscapeMasks = new Float32Array(maskW * maskH).fill(-2);
    // Valid height is 8 rows (0..7); put positive logits only in padded rows 10..15
    for (let y = 10; y < maskH; y++) {
      for (let x = 0; x < maskW; x++) {
        landscapeMasks[y * maskW + x] = 8;
      }
    }
    expectBitExactParity(landscapeMasks, 0, maskW, maskH, 64, 32, 120, 60, 0, 64);

    // Portrait: padded right
    const portraitMasks = new Float32Array(maskW * maskH).fill(-2);
    // Valid width is 8 cols (0..7); put positive logits only in padded cols 10..15
    for (let y = 0; y < maskH; y++) {
      for (let x = 10; x < maskW; x++) {
        portraitMasks[y * maskW + x] = 8;
      }
    }
    expectBitExactParity(portraitMasks, 0, maskW, maskH, 32, 64, 60, 120, 0, 64);

    // Portrait with active object inside valid region + spurious positive logits in right padding
    portraitMasks[5 * maskW + 3] = 5;
    portraitMasks[6 * maskW + 4] = 3;
    expectBitExactParity(portraitMasks, 0, maskW, maskH, 32, 64, 60, 120, 0, 64);
  });

  it("guards against non-positive resizedW/resizedH and handles full-frame and threshold edge cases", () => {
    const maskW = 16;
    const maskH = 16;

    // Non-positive resizedW / resizedH (zero xScale / yScale) with positive cell at (0, 0)
    const zeroScaleMasks = new Float32Array(maskW * maskH).fill(-1);
    zeroScaleMasks[0] = 2;
    expectBitExactParity(zeroScaleMasks, 0, maskW, maskH, 0, 32, 40, 20, 0, 64);
    expectBitExactParity(zeroScaleMasks, 0, maskW, maskH, 32, 0, 40, 20, 0, 64);
    expectBitExactParity(zeroScaleMasks, 0, maskW, maskH, 0, 0, 40, 20, 0, 64);

    // Full-frame positive mask (exercises direct candidate buffer return path)
    const fullMasks = new Float32Array(maskW * maskH).fill(3);
    expectBitExactParity(fullMasks, 0, maskW, maskH, 64, 48, 80, 60, 0, 64);

    // Values exactly equal to threshold should return null
    const exactThresholdMasks = new Float32Array(maskW * maskH).fill(0);
    expectBitExactParity(exactThresholdMasks, 0, maskW, maskH, 64, 64, 32, 32, 0, 64);

    // Non-zero threshold with subtle positive peak that may be diluted by neighbors
    const subtleMasks = new Float32Array(maskW * maskH).fill(-10);
    subtleMasks[7 * maskW + 7] = 1.5;
    expectBitExactParity(subtleMasks, 0, maskW, maskH, 64, 64, 64, 64, 1.0, 64);
  });

  it("matches full-frame reference bit-for-bit on a 4K image with an 8% object", () => {
    const targetW = 3840;
    const targetH = 2160;
    const maskW = 256;
    const maskH = 256;
    const { resizedW, resizedH } = computeSamResizeGeometry(targetW, targetH, 1024);
    const predMasks = new Float32Array(maskW * maskH).fill(-4);

    // ~8% object centered in the valid 256x144 logit region with varied gradients
    for (let y = 52; y < 92; y++) {
      for (let x = 92; x < 164; x++) {
        const dx = (x - 128) / 36;
        const dy = (y - 72) / 20;
        predMasks[y * maskW + x] = 3.5 - 4 * (dx * dx + dy * dy);
      }
    }

    expectBitExactParity(predMasks, 0, maskW, maskH, resizedW, resizedH, targetW, targetH, 0, 1024);
  });
});

describe("selectBestSamMaskIndex", () => {
  it("skips a degenerate full-frame mask 0 in favor of a tight object mask 1", () => {
    const maskW = 16;
    const maskH = 16;
    const predMasks = new Float32Array(3 * maskW * maskH).fill(-5);

    // Mask 0: full-frame (>95%) positive flood with slightly higher IoU
    predMasks.fill(2, 0, maskW * maskH);
    // Mask 1: tight 4x4 object centered around (8, 8)
    const offset1 = maskW * maskH;
    for (let y = 6; y < 10; y++) {
      for (let x = 6; x < 10; x++) {
        predMasks[offset1 + y * maskW + x] = 4;
      }
    }
    // Mask 2: smaller 2x2 sub-part
    const offset2 = 2 * maskW * maskH;
    predMasks[offset2 + 7 * maskW + 7] = 3;

    const iouScores = new Float32Array([0.997, 0.992, 0.899]);
    const best = selectBestSamMaskIndex(
      predMasks,
      iouScores,
      maskW,
      maskH,
      64,
      64,
      [{ x: 32, y: 32, label: 1 }],
      64
    );
    expect(best).toBe(1);
  });

  it("keeps the highest IoU mask when it is non-degenerate and hits positive points", () => {
    const maskW = 16;
    const maskH = 16;
    const predMasks = new Float32Array(3 * maskW * maskH).fill(-5);
    for (let y = 4; y < 10; y++) {
      for (let x = 4; x < 10; x++) {
        predMasks[y * maskW + x] = 3;
      }
    }
    const iouScores = new Float32Array([0.95, 0.88, 0.7]);
    const best = selectBestSamMaskIndex(
      predMasks,
      iouScores,
      maskW,
      maskH,
      64,
      64,
      [{ x: 24, y: 24, label: 1 }],
      64
    );
    expect(best).toBe(0);
  });

  it("skips a muddy near-zero-logit mask 0 (<=75% coverage) in favor of a crisp object mask 1", () => {
    const maskW = 16;
    const maskH = 16;
    const predMasks = new Float32Array(3 * maskW * maskH).fill(-5);

    // Mask 0: 55% coverage with muddy logits hovering in [-1, +1] (16x16 checkerboard artifact)
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        predMasks[y * maskW + x] = (x + y) % 2 === 0 ? 0.8 : -0.8;
      }
    }
    // Mask 1: crisp 4x4 object with strong logits (-20 outside, +12 inside)
    const offset1 = maskW * maskH;
    predMasks.fill(-20, offset1, offset1 + maskW * maskH);
    for (let y = 6; y < 10; y++) {
      for (let x = 6; x < 10; x++) {
        predMasks[offset1 + y * maskW + x] = 12;
      }
    }

    const iouScores = new Float32Array([1.014, 1.011, 0.9]);
    const best = selectBestSamMaskIndex(
      predMasks,
      iouScores,
      maskW,
      maskH,
      64,
      64,
      [{ x: 32, y: 32, label: 1 }],
      64
    );
    expect(best).toBe(1);
  });
});

describe("decodeSamLogitsToPreviewPatch", () => {
  it("computes aspect-preserving preview dimensions capped at SAM_MASK_SIZE without upscaling", () => {
    expect(computeSegmentPreviewDimensions(3840, 2160)).toEqual({
      width: 256,
      height: 144,
      isDownscaled: true
    });
    expect(computeSegmentPreviewDimensions(6000, 4000)).toEqual({
      width: 256,
      height: 171,
      isDownscaled: true
    });
    expect(computeSegmentPreviewDimensions(1000, 2000)).toEqual({
      width: 128,
      height: 256,
      isDownscaled: true
    });
    expect(computeSegmentPreviewDimensions(192, 128)).toEqual({
      width: 192,
      height: 128,
      isDownscaled: false
    });
    expect(computeSegmentPreviewDimensions(0, 100)).toEqual({
      width: 0,
      height: 0,
      isDownscaled: false
    });
  });

  it("decodes a 4K object at native 256x144 preview resolution and maps destRect to full 4K coordinates", () => {
    const targetW = 3840;
    const targetH = 2160;
    const maskW = SAM_MASK_SIZE;
    const maskH = SAM_MASK_SIZE;
    const { resizedW, resizedH } = computeSamResizeGeometry(targetW, targetH, 1024);
    const predMasks = new Float32Array(maskW * maskH).fill(-4);

    for (let y = 52; y < 92; y++) {
      for (let x = 92; x < 164; x++) {
        predMasks[y * maskW + x] = 3.5;
      }
    }

    const preview = decodeSamLogitsToPreviewPatch(
      predMasks,
      0,
      maskW,
      maskH,
      resizedW,
      resizedH,
      targetW,
      targetH
    );
    expect(preview).not.toBeNull();
    expect(preview!.isPreview).toBe(true);
    expect(preview!.previewWidth).toBe(256);
    expect(preview!.previewHeight).toBe(144);
    expect(preview!.patch.rect.w).toBeLessThanOrEqual(256);
    expect(preview!.patch.rect.h).toBeLessThanOrEqual(144);
    expect(preview!.patch.data.length).toBe(preview!.patch.rect.w * preview!.patch.rect.h);

    // Destination rect should project accurately into full 3840x2160 coordinates
    const full = decodeSamLogitsToMaskPatch(
      predMasks,
      0,
      maskW,
      maskH,
      resizedW,
      resizedH,
      targetW,
      targetH
    );
    expect(full).not.toBeNull();
    expect(Math.abs(preview!.destRect.x - full!.rect.x)).toBeLessThanOrEqual(20);
    expect(Math.abs(preview!.destRect.y - full!.rect.y)).toBeLessThanOrEqual(20);
    expect(Math.abs(preview!.destRect.w - full!.rect.w)).toBeLessThanOrEqual(40);
    expect(Math.abs(preview!.destRect.h - full!.rect.h)).toBeLessThanOrEqual(40);
  });

  it("returns isPreview=false when target dimensions are already within maxDim", () => {
    const maskW = 16;
    const maskH = 16;
    const predMasks = new Float32Array(maskW * maskH).fill(-3);
    predMasks[4 * maskW + 4] = 5;
    predMasks[4 * maskW + 5] = 5;

    const result = decodeSamLogitsToPreviewPatch(predMasks, 0, maskW, maskH, 64, 64, 128, 128, 256, 0, 64);
    expect(result).not.toBeNull();
    expect(result!.isPreview).toBe(false);
    expect(result!.destRect).toEqual(result!.patch.rect);
  });

  it("returns null when no logits exceed threshold", () => {
    const predMasks = new Float32Array(16 * 16).fill(-2);
    expect(
      decodeSamLogitsToPreviewPatch(predMasks, 0, 16, 16, 64, 64, 3840, 2160, 256, 0, 64)
    ).toBeNull();
  });
});

describe("shouldTriggerSegmentHoverDecode", () => {
  it("always triggers on initial hover (lastPt is null) and gates sub-deadband jitter", () => {
    expect(shouldTriggerSegmentHoverDecode({ x: 100, y: 100 }, null, 3840, 2160)).toBe(true);

    const deadband4k = computeSegmentHoverDeadbandPx(3840, 2160);
    expect(deadband4k).toBeGreaterThanOrEqual(2);
    expect(deadband4k).toBeLessThanOrEqual(SEGMENT_HOVER_MAX_DEADBAND_PX);
    // Must remain strictly below the 6px click-to-lock radius
    expect(deadband4k).toBeLessThan(6);

    // Sub-deadband jitter is suppressed
    expect(shouldTriggerSegmentHoverDecode({ x: 101, y: 101 }, { x: 100, y: 100 }, 3840, 2160)).toBe(false);
    expect(
      shouldTriggerSegmentHoverDecode({ x: 100 + deadband4k - 0.1, y: 100 }, { x: 100, y: 100 }, 3840, 2160)
    ).toBe(false);

    // Movement at or above deadband triggers decode
    expect(
      shouldTriggerSegmentHoverDecode({ x: 100 + deadband4k, y: 100 }, { x: 100, y: 100 }, 3840, 2160)
    ).toBe(true);
  });

  it("keeps deadband strictly below 6px across 256px, 1024px, 4K, and 24MP images", () => {
    for (const [w, h] of [
      [256, 256],
      [1024, 768],
      [3840, 2160],
      [6000, 4000]
    ]) {
      const db = computeSegmentHoverDeadbandPx(w, h);
      expect(db).toBeGreaterThanOrEqual(2);
      expect(db).toBeLessThan(6);
    }
  });
});
