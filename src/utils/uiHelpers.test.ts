import { describe, expect, it } from "vitest";
import {
  coerceExportOptionsForFormat,
  computeBrushCursorDiameter,
  DEFAULT_EXPORT_NAME,
  getCanvasHeaderLabel,
  getDefaultExportName,
  getExportFormatCapabilities,
  getOutpaintAnchorLabel,
  getWorkspaceDisplayName,
  resolveDownloadFilename
} from "./uiHelpers";

describe("export format helpers", () => {
  it("reports accurate format capabilities", () => {
    expect(getExportFormatCapabilities("image/png")).toEqual({
      supportsQuality: false,
      supportsTargetSize: false,
      supportsTransparency: true
    });
    expect(getExportFormatCapabilities("image/jpeg")).toEqual({
      supportsQuality: true,
      supportsTargetSize: true,
      supportsTransparency: false
    });
    expect(getExportFormatCapabilities("image/webp")).toEqual({
      supportsQuality: true,
      supportsTargetSize: true,
      supportsTransparency: true
    });
  });

  it("clears target file size when switching to PNG", () => {
    expect(coerceExportOptionsForFormat("image/png", "transparent", "500")).toEqual({
      bgMode: "transparent",
      targetKb: ""
    });
  });

  it("coerces transparent background to white when switching to JPEG", () => {
    expect(coerceExportOptionsForFormat("image/jpeg", "transparent", "1024")).toEqual({
      bgMode: "white",
      targetKb: "1024"
    });
    expect(coerceExportOptionsForFormat("image/jpeg", "black", "1024")).toEqual({
      bgMode: "black",
      targetKb: "1024"
    });
  });

  it("preserves transparency and target size for WebP", () => {
    expect(coerceExportOptionsForFormat("image/webp", "transparent", "500")).toEqual({
      bgMode: "transparent",
      targetKb: "500"
    });
  });

  it("uses kroma-export as default filename fallback", () => {
    expect(DEFAULT_EXPORT_NAME).toBe("kroma-export");
    expect(getDefaultExportName("")).toBe("kroma-export");
    expect(getDefaultExportName("   ")).toBe("kroma-export");
    expect(getDefaultExportName("photo.sample.png")).toBe("photo.sample");
    expect(resolveDownloadFilename("", "image/png")).toBe("kroma-export.png");
    expect(resolveDownloadFilename("  ", "image/jpeg")).toBe("kroma-export.jpg");
    expect(resolveDownloadFilename("portrait", "image/webp")).toBe("portrait.webp");
  });
});

describe("outpaint anchor labels", () => {
  it("maps all 9 anchor positions to human-readable labels", () => {
    expect(getOutpaintAnchorLabel(0, 0)).toBe("Top left");
    expect(getOutpaintAnchorLabel(1, 0)).toBe("Top center");
    expect(getOutpaintAnchorLabel(2, 0)).toBe("Top right");
    expect(getOutpaintAnchorLabel(0, 1)).toBe("Middle left");
    expect(getOutpaintAnchorLabel(1, 1)).toBe("Center");
    expect(getOutpaintAnchorLabel(2, 1)).toBe("Middle right");
    expect(getOutpaintAnchorLabel(0, 2)).toBe("Bottom left");
    expect(getOutpaintAnchorLabel(1, 2)).toBe("Bottom center");
    expect(getOutpaintAnchorLabel(2, 2)).toBe("Bottom right");
  });
});

describe("workspace header labels", () => {
  it("maps workspace tabs to human-readable display names", () => {
    expect(getWorkspaceDisplayName("restore")).toBe("Restore");
    expect(getWorkspaceDisplayName("edit")).toBe("Edit");
    expect(getWorkspaceDisplayName("expand")).toBe("Outpaint");
    expect(getWorkspaceDisplayName("enhance")).toBe("Enhance");
  });

  it("formats canvas header labels consistently", () => {
    expect(getCanvasHeaderLabel("expand", false, false, "brush")).toBe("OUTPAINT · PREVIEW");
    expect(getCanvasHeaderLabel("restore", false, true, "brush")).toBe("RESTORE · BRUSH");
    expect(getCanvasHeaderLabel("restore", false, true, "eraser")).toBe("RESTORE · ERASER");
    expect(getCanvasHeaderLabel("edit", false, false, "brush")).toBe("EDIT · PREVIEW");
    expect(getCanvasHeaderLabel("enhance", false, false, "brush")).toBe("ENHANCE · PREVIEW");
    expect(getCanvasHeaderLabel("expand", true, false, "brush")).toBe("COMPARISON");
  });
});

describe("brush cursor diameter", () => {
  it("scales brush size by rendered-to-canvas ratio with a 4px floor", () => {
    expect(computeBrushCursorDiameter(40, 400, 800)).toBe(20);
    expect(computeBrushCursorDiameter(40, 1600, 800)).toBe(80);
    expect(computeBrushCursorDiameter(4, 100, 1000)).toBe(4);
  });
});
