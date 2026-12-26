import { describe, expect, it } from "vitest";
import {
  MAX_DIMENSION,
  MIN_DIMENSION,
  clampDimension,
  computeAspectLockedDimensions,
  isTargetSizeSupported,
  isTransparencySupported,
  matchPresetSelection,
  normalizeExportOptionsForFormat,
  parseDimensionDraft
} from "./exportValidation";

describe("clampDimension", () => {
  it("clamps values to [1, 8192] and rounds decimals", () => {
    expect(clampDimension(0)).toBe(MIN_DIMENSION);
    expect(clampDimension(-120)).toBe(MIN_DIMENSION);
    expect(clampDimension(99999)).toBe(MAX_DIMENSION);
    expect(clampDimension(800.6)).toBe(801);
    expect(clampDimension(Number.NaN)).toBe(MIN_DIMENSION);
  });
});

describe("parseDimensionDraft", () => {
  it("falls back to the previous valid dimension when draft is empty or non-numeric", () => {
    expect(parseDimensionDraft("", 640)).toBe(640);
    expect(parseDimensionDraft("   ", 400)).toBe(400);
    expect(parseDimensionDraft("abc", 1080)).toBe(1080);
  });

  it("clamps parsed numeric drafts within valid bounds", () => {
    expect(parseDimensionDraft("800", 640)).toBe(800);
    expect(parseDimensionDraft("0", 640)).toBe(1);
    expect(parseDimensionDraft("-50", 640)).toBe(1);
    expect(parseDimensionDraft("12000", 640)).toBe(8192);
    expect(parseDimensionDraft("512.4", 640)).toBe(512);
  });
});

describe("computeAspectLockedDimensions", () => {
  it("updates the paired dimension proportionally when aspect lock is enabled", () => {
    const aspect = 640 / 400;
    expect(computeAspectLockedDimensions("width", 800, aspect, true, 640, 400)).toEqual({
      width: 800,
      height: 500
    });
    expect(computeAspectLockedDimensions("height", 200, aspect, true, 640, 400)).toEqual({
      width: 320,
      height: 200
    });
  });

  it("keeps the paired dimension unchanged when aspect lock is disabled", () => {
    const aspect = 640 / 400;
    expect(computeAspectLockedDimensions("width", 800, aspect, false, 640, 400)).toEqual({
      width: 800,
      height: 400
    });
  });

  it("clamps computed aspect-locked dimensions to MAX_DIMENSION", () => {
    expect(computeAspectLockedDimensions("width", 8192, 0.25, true, 100, 400)).toEqual({
      width: 8192,
      height: 8192
    });
  });
});

describe("matchPresetSelection", () => {
  const presets = [
    { },
    { w: 1080, h: 1080 },
    { w: 1920, h: 1080 }
  ];

  it("matches current working size, named presets, or custom", () => {
    expect(matchPresetSelection(640, 400, 640, 400, presets)).toBe("0");
    expect(matchPresetSelection(1080, 1080, 640, 400, presets)).toBe("1");
    expect(matchPresetSelection(1920, 1080, 640, 400, presets)).toBe("2");
    expect(matchPresetSelection(800, 500, 640, 400, presets)).toBe("custom");
  });
});

describe("format option normalization", () => {
  it("reports format capabilities accurately", () => {
    expect(isTargetSizeSupported("image/png")).toBe(false);
    expect(isTargetSizeSupported("image/jpeg")).toBe(true);
    expect(isTargetSizeSupported("image/webp")).toBe(true);
    expect(isTargetSizeSupported("image/avif")).toBe(true);

    expect(isTransparencySupported("image/png")).toBe(true);
    expect(isTransparencySupported("image/jpeg")).toBe(false);
    expect(isTransparencySupported("image/webp")).toBe(true);
    expect(isTransparencySupported("image/avif")).toBe(true);
  });

  it("preserves both targetKb and transparent background when switching to AVIF", () => {
    expect(
      normalizeExportOptionsForFormat("image/avif", { targetKb: "500", bgMode: "transparent" })
    ).toEqual({ targetKb: "500", bgMode: "transparent" });
  });

  it("clears targetKb when switching to PNG while preserving background", () => {
    expect(
      normalizeExportOptionsForFormat("image/png", { targetKb: "500", bgMode: "transparent" })
    ).toEqual({ targetKb: "", bgMode: "transparent" });
  });

  it("switches transparent background to white when switching to JPEG", () => {
    expect(
      normalizeExportOptionsForFormat("image/jpeg", { targetKb: "500", bgMode: "transparent" })
    ).toEqual({ targetKb: "500", bgMode: "white" });
  });

  it("keeps chosen solid backgrounds when switching to JPEG or back to PNG/WebP", () => {
    expect(
      normalizeExportOptionsForFormat("image/jpeg", { targetKb: "1024", bgMode: "black" })
    ).toEqual({ targetKb: "1024", bgMode: "black" });

    expect(
      normalizeExportOptionsForFormat("image/png", { targetKb: "1024", bgMode: "white" })
    ).toEqual({ targetKb: "", bgMode: "white" });

    expect(
      normalizeExportOptionsForFormat("image/webp", { targetKb: "1024", bgMode: "white" })
    ).toEqual({ targetKb: "1024", bgMode: "white" });
  });
});
