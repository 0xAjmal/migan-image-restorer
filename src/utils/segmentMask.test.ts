import { describe, expect, it } from "vitest";
import {
  computeSamResizeGeometry,
  decodeSamLogitsToMaskPatch,
  getObjectOptionsHintText,
  getObjectResetStatusMessage,
  preprocessRgbaForSam,
  SAM_IMAGE_MEAN,
  SAM_IMAGE_STD,
  scalePromptPointsForSam,
  selectBestMaskIndex,
  shouldClearSegmentDraftOnToolChange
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
});

describe("shouldClearSegmentDraftOnToolChange", () => {
  it("clears draft when leaving object for clone, heal, or any selection tool", () => {
    expect(shouldClearSegmentDraftOnToolChange("object", "clone", true)).toBe(true);
    expect(shouldClearSegmentDraftOnToolChange("object", "heal", true)).toBe(true);
    expect(shouldClearSegmentDraftOnToolChange("object", "brush", false)).toBe(true);
    expect(shouldClearSegmentDraftOnToolChange("object", "wand", true)).toBe(true);
    expect(shouldClearSegmentDraftOnToolChange("object", "hand", false)).toBe(true);
  });

  it("preserves draft when staying on or switching to object", () => {
    expect(shouldClearSegmentDraftOnToolChange("object", "object", true)).toBe(false);
    expect(shouldClearSegmentDraftOnToolChange("brush", "object", false)).toBe(false);
  });

  it("clears stray draft if switching between non-object tools while a draft exists", () => {
    expect(shouldClearSegmentDraftOnToolChange("brush", "clone", true)).toBe(true);
    expect(shouldClearSegmentDraftOnToolChange("brush", "clone", false)).toBe(false);
  });
});

describe("Object Options plain-language copy", () => {
  const forbiddenTerms = /\b(sam|embedding|encode|left-click|right-click)\b/i;

  it("uses plain, device-agnostic helper copy without ML jargon or mouse-only wording", () => {
    for (const isReady of [false, true]) {
      const hint = getObjectOptionsHintText(isReady);
      expect(hint).not.toMatch(forbiddenTerms);
      expect(hint).toMatch(/Include/);
      expect(hint).toMatch(/Exclude/);
    }
  });

  it("uses plain-language reset status copy without internal ML terms", () => {
    for (const isReady of [false, true]) {
      const msg = getObjectResetStatusMessage(isReady);
      expect(msg).not.toMatch(forbiddenTerms);
      expect(msg).toMatch(/reset/i);
    }
  });
});
