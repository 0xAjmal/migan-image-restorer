import { describe, expect, it } from "vitest";
import {
  computeActualPixelsZoom,
  shouldInterceptTabOriginal,
  shouldPreserveViewportOnLoad,
  shouldStartStagePan,
  shouldUpdateCompareSplit
} from "./viewport";

describe("computeActualPixelsZoom", () => {
  it("computes 1:1 zoom from rendered width and intrinsic width", () => {
    // 1920px image rendered at 960px at zoom 1 -> 1:1 is zoom 2
    expect(computeActualPixelsZoom(1, 960, 1920)).toBe(2);
    // Same image already at zoom 2 (rendered 1920px) -> stays 2
    expect(computeActualPixelsZoom(2, 1920, 1920)).toBe(2);
    // Upscaled 2x image (3840px) rendered at 960px at zoom 1 -> 1:1 is zoom 4
    expect(computeActualPixelsZoom(1, 960, 3840)).toBe(4);
  });

  it("clamps zoom within min and max bounds", () => {
    expect(computeActualPixelsZoom(1, 200, 4000)).toBe(6);
    expect(computeActualPixelsZoom(1, 800, 100)).toBe(0.25);
  });

  it("returns currentZoom when dimensions are invalid", () => {
    expect(computeActualPixelsZoom(1.5, 0, 1920)).toBe(1.5);
    expect(computeActualPixelsZoom(1.5, 800, 0)).toBe(1.5);
  });
});

describe("shouldPreserveViewportOnLoad", () => {
  it("preserves viewport only when requested and dimensions are equal and non-zero", () => {
    expect(shouldPreserveViewportOnLoad(true, 1920, 1280, 1920, 1280)).toBe(true);
    expect(shouldPreserveViewportOnLoad(false, 1920, 1280, 1920, 1280)).toBe(false);
    expect(shouldPreserveViewportOnLoad(undefined, 1920, 1280, 1920, 1280)).toBe(false);
  });

  it("resets viewport when dimensions change or previous canvas is empty", () => {
    expect(shouldPreserveViewportOnLoad(true, 1920, 1280, 1280, 1920)).toBe(false);
    expect(shouldPreserveViewportOnLoad(true, 500, 500, 1000, 1000)).toBe(false);
    expect(shouldPreserveViewportOnLoad(true, 0, 0, 1920, 1280)).toBe(false);
  });
});

describe("shouldStartStagePan", () => {
  const base = {
    hasImage: true,
    busy: false,
    button: 0,
    spaceDown: false,
    showResult: false,
    canPaint: true,
    canCrop: false,
    isTextOverlayTarget: false
  };

  it("starts pan on Space + primary click in edit and comparison modes", () => {
    expect(shouldStartStagePan({ ...base, spaceDown: true })).toBe(true);
    expect(shouldStartStagePan({ ...base, spaceDown: true, showResult: true })).toBe(true);
  });

  it("starts pan on middle-click in edit and comparison modes", () => {
    expect(shouldStartStagePan({ ...base, button: 1 })).toBe(true);
    expect(shouldStartStagePan({ ...base, button: 1, showResult: true })).toBe(true);
  });

  it("does not pan on primary click when painting, cropping, outpainting, or comparing without Space", () => {
    expect(shouldStartStagePan(base)).toBe(false);
    expect(shouldStartStagePan({ ...base, canPaint: false, canCrop: true })).toBe(false);
    expect(shouldStartStagePan({ ...base, canPaint: false, canCrop: false, canOutpaint: true })).toBe(false);
    expect(shouldStartStagePan({ ...base, showResult: true, canPaint: false })).toBe(false);
  });

  it("pans on Space + primary click or middle-click while Outpaint is active", () => {
    expect(shouldStartStagePan({ ...base, canPaint: false, canOutpaint: true, spaceDown: true })).toBe(true);
    expect(shouldStartStagePan({ ...base, canPaint: false, canOutpaint: true, button: 1 })).toBe(true);
  });

  it("pans on primary click in non-painting edit preview unless clicking text overlay", () => {
    expect(shouldStartStagePan({ ...base, canPaint: false, canCrop: false })).toBe(true);
    expect(shouldStartStagePan({ ...base, canPaint: false, canCrop: false, isTextOverlayTarget: true })).toBe(false);
  });

  it("pans on primary click when isHandPan is active in Restore or Edit crop pan mode", () => {
    expect(shouldStartStagePan({ ...base, canPaint: true, canCrop: false, isHandPan: true })).toBe(true);
    expect(shouldStartStagePan({ ...base, canPaint: false, canCrop: true, isHandPan: true })).toBe(true);
    expect(shouldStartStagePan({ ...base, canPaint: true, isHandPan: true, showResult: true })).toBe(false);
    expect(shouldStartStagePan({ ...base, canPaint: true, isHandPan: true, isTextOverlayTarget: true })).toBe(false);
    expect(shouldStartStagePan({ ...base, canPaint: true, isHandPan: true, button: 2 })).toBe(false);
    expect(shouldStartStagePan({ ...base, hasImage: false, isHandPan: true })).toBe(false);
    expect(shouldStartStagePan({ ...base, busy: true, isHandPan: true })).toBe(false);
  });

  it("does not pan when no image is loaded or app is busy", () => {
    expect(shouldStartStagePan({ ...base, hasImage: false, spaceDown: true })).toBe(false);
    expect(shouldStartStagePan({ ...base, busy: true, button: 1 })).toBe(false);
  });
});

describe("shouldUpdateCompareSplit", () => {
  it("only updates split on primary button when Space and Hold Original are inactive", () => {
    expect(shouldUpdateCompareSplit({ button: 0, spaceDown: false, holdingOriginal: false })).toBe(true);
    expect(shouldUpdateCompareSplit({ button: 0, spaceDown: true, holdingOriginal: false })).toBe(false);
    expect(shouldUpdateCompareSplit({ button: 1, spaceDown: false, holdingOriginal: false })).toBe(false);
    expect(shouldUpdateCompareSplit({ button: 2, spaceDown: false, holdingOriginal: false })).toBe(false);
    expect(shouldUpdateCompareSplit({ button: 0, spaceDown: false, holdingOriginal: true })).toBe(false);
  });
});

describe("shouldInterceptTabOriginal", () => {
  const base = {
    key: "Tab",
    showResult: true,
    hasImage: true,
    showExport: false,
    isEditable: false,
    hasModifier: false
  };

  it("intercepts Tab only during comparison mode when no modal or editable field is active", () => {
    expect(shouldInterceptTabOriginal(base)).toBe(true);
    expect(shouldInterceptTabOriginal({ ...base, key: "Enter" })).toBe(false);
    expect(shouldInterceptTabOriginal({ ...base, showResult: false })).toBe(false);
    expect(shouldInterceptTabOriginal({ ...base, hasImage: false })).toBe(false);
    expect(shouldInterceptTabOriginal({ ...base, showExport: true })).toBe(false);
    expect(shouldInterceptTabOriginal({ ...base, isEditable: true })).toBe(false);
    expect(shouldInterceptTabOriginal({ ...base, hasModifier: true })).toBe(false);
  });
});
