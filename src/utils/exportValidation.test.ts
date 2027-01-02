import { describe, expect, it } from "vitest";
import {
  EXPORT_FORMAT_CAPABILITIES,
  MAX_DIMENSION,
  MAX_DPI,
  MIN_DIMENSION,
  MIN_DPI,
  clampDimension,
  clampDpi,
  computeAspectLockedDimensions,
  computeEffectivePrintDpi,
  evaluatePrintQualityWarning,
  formatDimensionValue,
  formatPhysicalDimensions,
  formatTargetSizeSupportedFormatsList,
  getExportFormatCapabilities,
  getPrintDpiHint,
  getTargetSizeSupportedFormats,
  isEmbeddedMetadataSupported,
  isTargetSizeSupported,
  isTransparencySupported,
  matchPresetSelection,
  normalizeExportOptionsForFormat,
  parseDimensionDraft,
  parseDpiDraft,
  parsePhysicalDimensionDraft,
  physicalToPixels,
  pixelsToPhysical,
  resolveEffectiveBgColor,
  resolveEffectiveBgMode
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

    expect(isEmbeddedMetadataSupported("image/png")).toBe(true);
    expect(isEmbeddedMetadataSupported("image/jpeg")).toBe(true);
    expect(isEmbeddedMetadataSupported("image/webp")).toBe(true);
    expect(isEmbeddedMetadataSupported("image/avif")).toBe(false);

    expect(getExportFormatCapabilities("image/png")).toBe(EXPORT_FORMAT_CAPABILITIES["image/png"]);
    expect(getExportFormatCapabilities("image/png").printDpiHeader).toBe("phys");
    expect(getExportFormatCapabilities("image/jpeg").printDpiHeader).toBe("jfif");
    expect(getExportFormatCapabilities("image/webp").printDpiHeader).toBe("exif_optional");
    expect(getExportFormatCapabilities("image/avif").printDpiHeader).toBe("none");

    expect(getTargetSizeSupportedFormats()).toEqual(["image/jpeg", "image/webp", "image/avif"]);
    expect(formatTargetSizeSupportedFormatsList()).toBe("JPEG, WebP, or AVIF");
  });

  it("provides capability-driven print-lab DPI hints for WebP and AVIF only", () => {
    expect(getPrintDpiHint("image/jpeg")).toBeNull();
    expect(getPrintDpiHint("image/png")).toBeNull();
    expect(getPrintDpiHint("image/webp")).toContain("WebP");
    expect(getPrintDpiHint("image/webp")).toContain("JPEG or PNG");
    expect(getPrintDpiHint("image/avif")).toContain("AVIF");
    expect(getPrintDpiHint("image/avif")).toContain("JPEG or PNG");
  });

  it("derives effective white fill for JPEG while preserving transparent intent across format round-trips", () => {
    const userIntentBg = "transparent" as const;
    expect(resolveEffectiveBgMode("image/png", userIntentBg)).toBe("transparent");
    expect(resolveEffectiveBgColor("image/png", userIntentBg, "#112233")).toBe("transparent");

    expect(resolveEffectiveBgMode("image/jpeg", userIntentBg)).toBe("white");
    expect(resolveEffectiveBgColor("image/jpeg", userIntentBg, "#112233")).toBe("#ffffff");

    expect(resolveEffectiveBgMode("image/webp", userIntentBg)).toBe("transparent");
    expect(resolveEffectiveBgColor("image/webp", userIntentBg, "#112233")).toBe("transparent");
    expect(resolveEffectiveBgMode("image/avif", userIntentBg)).toBe("transparent");
    expect(resolveEffectiveBgColor("image/avif", userIntentBg, "#112233")).toBe("transparent");

    expect(resolveEffectiveBgMode("image/jpeg", "black")).toBe("black");
    expect(resolveEffectiveBgColor("image/jpeg", "black", "#112233")).toBe("#000000");
    expect(resolveEffectiveBgColor("image/jpeg", "custom", "#112233")).toBe("#112233");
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

describe("physical units, DPI clamping, and print sharpness warnings", () => {
  it("clamps DPI values and parses custom DPI drafts within [36, 1200]", () => {
    expect(clampDpi(10)).toBe(MIN_DPI);
    expect(clampDpi(2400)).toBe(MAX_DPI);
    expect(clampDpi(300.4)).toBe(300);
    expect(parseDpiDraft("", 300)).toBe(300);
    expect(parseDpiDraft("abc", 150)).toBe(150);
    expect(parseDpiDraft("20", 300)).toBe(MIN_DPI);
    expect(parseDpiDraft("1800", 300)).toBe(MAX_DPI);
    expect(parseDpiDraft("450", 300)).toBe(450);
  });

  it("converts between px, in, cm, and mm using Math.round(inches * dpi) and clamps to [1, 8192]", () => {
    expect(physicalToPixels(4, "in", 300)).toBe(1200);
    expect(physicalToPixels(6, "in", 300)).toBe(1800);
    expect(physicalToPixels(210, "mm", 300)).toBe(2480);
    expect(physicalToPixels(297, "mm", 300)).toBe(3508);
    expect(physicalToPixels(35, "mm", 300)).toBe(413);
    expect(physicalToPixels(45, "mm", 300)).toBe(531);
    expect(physicalToPixels(10.16, "cm", 300)).toBe(1200);
    expect(physicalToPixels(100, "in", 300)).toBe(MAX_DIMENSION);
    expect(physicalToPixels(0.0001, "in", 300)).toBe(MIN_DIMENSION);

    expect(pixelsToPhysical(1200, "in", 300)).toBeCloseTo(4, 5);
    expect(pixelsToPhysical(1200, "cm", 300)).toBeCloseTo(10.16, 2);
    expect(pixelsToPhysical(2480, "mm", 300)).toBeCloseTo(210, 0);
  });

  it("formats physical dimension values and parses physical drafts cleanly", () => {
    expect(formatDimensionValue(4, "in")).toBe("4.00");
    expect(formatDimensionValue(10.16, "cm")).toBe("10.16");
    expect(formatDimensionValue(35, "mm")).toBe("35.0");
    expect(formatPhysicalDimensions(1200, 1800, "in", 300)).toBe("4.00 × 6.00 in");
    expect(formatPhysicalDimensions(1200, 1800, "px", 300)).toBe("4.00 × 6.00 in");

    expect(parsePhysicalDimensionDraft("4.00", 600, "in", 300)).toBe(1200);
    expect(parsePhysicalDimensionDraft("", 600, "in", 300)).toBe(600);
    expect(parsePhysicalDimensionDraft("-5", 600, "in", 300)).toBe(600);
  });

  it("warns below 150 DPI for photo prints and below 300 DPI for ID presets", () => {
    expect(computeEffectivePrintDpi(800, 600, 1200, 1800, 300, "fill")).toBe(100);

    const photoWarn = evaluatePrintQualityWarning({
      sourceWidth: 800,
      sourceHeight: 600,
      targetWidthPx: 1200,
      targetHeightPx: 1800,
      targetDpi: 300,
      unit: "in",
      resizeMode: "fill",
      isIdPreset: false
    });
    expect(photoWarn).not.toBeNull();
    expect(photoWarn?.effectiveDpi).toBe(100);
    expect(photoWarn?.message).toContain("100 DPI");
    expect(photoWarn?.message).toContain("4.00 × 6.00 in");

    // 200 DPI source on a photo print passes the 150 DPI threshold
    const photoOk = evaluatePrintQualityWarning({
      sourceWidth: 800,
      sourceHeight: 1200,
      targetWidthPx: 1200,
      targetHeightPx: 1800,
      targetDpi: 300,
      unit: "in",
      resizeMode: "fill",
      isIdPreset: false
    });
    expect(photoOk).toBeNull();

    // 200 DPI source on a 2x2 in US Passport ID preset triggers the 300 DPI ID warning
    const idWarn = evaluatePrintQualityWarning({
      sourceWidth: 400,
      sourceHeight: 400,
      targetWidthPx: 600,
      targetHeightPx: 600,
      targetDpi: 300,
      unit: "in",
      resizeMode: "fill",
      isIdPreset: true
    });
    expect(idWarn).not.toBeNull();
    expect(idWarn?.effectiveDpi).toBe(200);
    expect(idWarn?.thresholdDpi).toBe(300);
  });
});
