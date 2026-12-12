import { describe, expect, it } from "vitest";
import {
  computeUpscalePlan,
  formatUpscaleLimitError,
  getUpscaleScale,
  MAX_OUTPUT_PIXELS,
  parseCustomUpscaleWidth
} from "./upscaleSizing";

describe("upscaleSizing", () => {
  it("exports the shared 64 MP output cap", () => {
    expect(MAX_OUTPUT_PIXELS).toBe(64_000_000);
  });

  it("maps enhance modes to upscale scales", () => {
    expect(getUpscaleScale("span2x")).toBe(2);
    expect(getUpscaleScale("span4x")).toBe(4);
    expect(getUpscaleScale("sharpen")).toBeNull();
    expect(getUpscaleScale("sharpen_grain")).toBeNull();
    expect(getUpscaleScale("denoise")).toBeNull();
    expect(getUpscaleScale("face_restore")).toBeNull();
  });

  it("parses custom width drafts safely", () => {
    expect(parseCustomUpscaleWidth("")).toBeNull();
    expect(parseCustomUpscaleWidth("   ")).toBeNull();
    expect(parseCustomUpscaleWidth("abc")).toBeNull();
    expect(parseCustomUpscaleWidth("2400")).toBe(2400);
    expect(parseCustomUpscaleWidth(" 1920.4 ")).toBe(1920.4);
  });

  it("computes native 2x and 4x dimension previews and megapixels", () => {
    const plan2x = computeUpscalePlan({ sourceWidth: 1200, sourceHeight: 800, scale: 2 });
    expect(plan2x.modelOutWidth).toBe(2400);
    expect(plan2x.modelOutHeight).toBe(1600);
    expect(plan2x.targetWidth).toBe(2400);
    expect(plan2x.targetHeight).toBe(1600);
    expect(plan2x.modelOutMegapixels).toBeCloseTo(3.84, 5);
    expect(plan2x.targetMegapixels).toBeCloseTo(3.84, 5);
    expect(plan2x.effectiveScale).toBe(2);
    expect(plan2x.isCustomTarget).toBe(false);
    expect(plan2x.needsDownscale).toBe(false);
    expect(plan2x.exceedsLimit).toBe(false);
    expect(plan2x.canFallbackTo2x).toBe(false);

    const plan4x = computeUpscalePlan({ sourceWidth: 1200, sourceHeight: 800, scale: 4 });
    expect(plan4x.modelOutWidth).toBe(4800);
    expect(plan4x.modelOutHeight).toBe(3200);
    expect(plan4x.targetWidth).toBe(4800);
    expect(plan4x.targetHeight).toBe(3200);
    expect(plan4x.modelOutMegapixels).toBeCloseTo(15.36, 5);
    expect(plan4x.effectiveScale).toBe(4);
    expect(plan4x.needsDownscale).toBe(false);
    expect(plan4x.exceedsLimit).toBe(false);
    expect(plan4x.canFallbackTo2x).toBe(true);
  });

  it("locks aspect ratio with rounding and clamps custom target widths", () => {
    // 1920x1080 at 4x -> native 7680x4320, custom width 2500 -> height round(2500 * 1080 / 1920) = 1406
    const downscaled = computeUpscalePlan({
      sourceWidth: 1920,
      sourceHeight: 1080,
      scale: 4,
      customWidth: 2500
    });
    expect(downscaled.modelOutWidth).toBe(7680);
    expect(downscaled.modelOutHeight).toBe(4320);
    expect(downscaled.targetWidth).toBe(2500);
    expect(downscaled.targetHeight).toBe(1406);
    expect(downscaled.isCustomTarget).toBe(true);
    expect(downscaled.needsDownscale).toBe(true);
    expect(downscaled.effectiveScale).toBeCloseTo(2500 / 1920, 5);

    // Custom width above native model output clamps to modelOutWidth
    const clampedHigh = computeUpscalePlan({
      sourceWidth: 1000,
      sourceHeight: 500,
      scale: 2,
      customWidth: 5000
    });
    expect(clampedHigh.targetWidth).toBe(2000);
    expect(clampedHigh.targetHeight).toBe(1000);
    expect(clampedHigh.needsDownscale).toBe(false);

    // Custom width below 1 clamps to 1
    const clampedLow = computeUpscalePlan({
      sourceWidth: 1000,
      sourceHeight: 500,
      scale: 2,
      customWidth: 0
    });
    expect(clampedLow.targetWidth).toBe(1);
    expect(clampedLow.targetHeight).toBe(1);
    expect(clampedLow.needsDownscale).toBe(true);

    // Null or NaN custom width falls back to native model output
    const fallbackNull = computeUpscalePlan({
      sourceWidth: 1000,
      sourceHeight: 500,
      scale: 2,
      customWidth: null
    });
    expect(fallbackNull.targetWidth).toBe(2000);
    expect(fallbackNull.targetHeight).toBe(1000);
    expect(fallbackNull.isCustomTarget).toBe(false);
    expect(fallbackNull.needsDownscale).toBe(false);
  });

  it("enforces the 64 MP boundary accurately", () => {
    // Exact 64.0 MP boundary: 4000x4000 at 2x = 8000x8000 = 64,000,000 pixels
    const exactBoundary = computeUpscalePlan({ sourceWidth: 4000, sourceHeight: 4000, scale: 2 });
    expect(exactBoundary.modelOutPixels).toBe(64_000_000);
    expect(exactBoundary.exceedsLimit).toBe(false);

    // Just over 64 MP: 4001x4000 at 2x = 64,016,000 pixels
    const justOver = computeUpscalePlan({ sourceWidth: 4001, sourceHeight: 4000, scale: 2 });
    expect(justOver.modelOutPixels).toBe(64_016_000);
    expect(justOver.exceedsLimit).toBe(true);
    expect(justOver.canFallbackTo2x).toBe(false);
  });

  it("flags 4000x3000 at 4x (192.0 MP) as exceeding limit with 2x fallback even when custom width is small", () => {
    const plan = computeUpscalePlan({
      sourceWidth: 4000,
      sourceHeight: 3000,
      scale: 4,
      customWidth: 2000
    });
    expect(plan.modelOutWidth).toBe(16000);
    expect(plan.modelOutHeight).toBe(12000);
    expect(plan.modelOutMegapixels).toBeCloseTo(192.0, 5);
    expect(plan.targetWidth).toBe(2000);
    expect(plan.targetHeight).toBe(1500);
    expect(plan.exceedsLimit).toBe(true);
    expect(plan.canFallbackTo2x).toBe(true);

    const errMsg = formatUpscaleLimitError(plan);
    expect(errMsg).toContain("192.0 MP");
    expect(errMsg).toContain("64 MP");
    expect(errMsg).toContain("2×");
  });

  it("sets canFallbackTo2x to false when 2x also exceeds 64 MP", () => {
    const plan = computeUpscalePlan({ sourceWidth: 5000, sourceHeight: 4000, scale: 4 });
    expect(plan.modelOutMegapixels).toBeCloseTo(320.0, 5);
    expect(plan.exceedsLimit).toBe(true);
    expect(plan.canFallbackTo2x).toBe(false);

    const errMsg = formatUpscaleLimitError(plan);
    expect(errMsg).toContain("320.0 MP");
    expect(errMsg).toContain("Crop the image first");
    expect(errMsg).not.toContain("switch to 2×");
  });
});
