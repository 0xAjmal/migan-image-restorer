import { describe, expect, it } from "vitest";
import { CUTOUT_CANVAS_PRESETS, DEFAULT_CUTOUT_TRANSFORM, PASSPORT_CANVAS_PRESETS } from "./cutout";
import { EXPORT_PRESETS } from "./exportPack";
import type { DetectedFace } from "./faceRestore";
import {
  PRINT_SHEET_4X6_DPI,
  PRINT_SHEET_4X6_HEIGHT,
  PRINT_SHEET_4X6_WIDTH,
  computePassportAutoFrameTransform,
  computePrintSheetLayout,
  evaluatePassportCompliance,
  getPassportPresetById,
  isPassportBackdropCompliant,
  isPassportCanvasPresetId
} from "./passportPhoto";

function makeSyntheticFace(overrides?: Partial<DetectedFace>): DetectedFace {
  // Portrait 1000x1200 with face centered around x=500, y=380..680
  return {
    x1: 370,
    y1: 380,
    x2: 630,
    y2: 680,
    score: 0.98,
    landmarks: [
      { x: 440, y: 495 }, // left eye
      { x: 560, y: 495 }, // right eye
      { x: 500, y: 560 }, // nose
      { x: 455, y: 625 }, // left mouth
      { x: 545, y: 625 } // right mouth
    ],
    ...overrides
  };
}

describe("passportPhoto", () => {
  it("defines US, EU/UK, India, and Japan 300 DPI presets aligned with exportPack", () => {
    expect(PASSPORT_CANVAS_PRESETS.map(p => p.id)).toEqual([
      "id-us-passport",
      "id-eu-passport",
      "id-india-passport",
      "id-japan-passport"
    ]);

    for (const preset of PASSPORT_CANVAS_PRESETS) {
      expect(preset.category).toBe("passport");
      expect(preset.dpi).toBe(300);
      expect(CUTOUT_CANVAS_PRESETS.some(c => c.id === preset.id)).toBe(true);
      expect(isPassportCanvasPresetId(preset.id)).toBe(true);
    }

    const usCutout = getPassportPresetById("id-us-passport")!;
    const usExport = EXPORT_PRESETS.find(p => p.id === "id-us-passport")!;
    expect(usCutout.width).toBe(usExport.w);
    expect(usCutout.height).toBe(usExport.h);
    expect(usCutout.physicalWidth).toBe(usExport.physicalWidth);
    expect(usCutout.physicalHeight).toBe(usExport.physicalHeight);
    expect(usCutout.unit).toBe(usExport.unit);
    expect(usCutout.dpi).toBe(usExport.dpi);
    expect(usCutout.slug).toBe(usExport.slug);

    const euCutout = getPassportPresetById("id-eu-passport")!;
    const euExport = EXPORT_PRESETS.find(p => p.id === "id-eu-passport")!;
    expect(euCutout.width).toBe(euExport.w);
    expect(euCutout.height).toBe(euExport.h);
    expect(euCutout.physicalWidth).toBe(euExport.physicalWidth);
    expect(euCutout.physicalHeight).toBe(euExport.physicalHeight);
    expect(euCutout.unit).toBe(euExport.unit);
    expect(euCutout.dpi).toBe(euExport.dpi);
    expect(euCutout.slug).toBe(euExport.slug);

    const india = getPassportPresetById("id-india-passport")!;
    expect(india.width).toBe(600);
    expect(india.height).toBe(600);
    expect(india.physicalWidth).toBe(51);
    expect(india.physicalHeight).toBe(51);
    expect(india.unit).toBe("mm");

    const japan = getPassportPresetById("id-japan-passport")!;
    expect(japan.width).toBe(413);
    expect(japan.height).toBe(531);
    expect(japan.physicalWidth).toBe(35);
    expect(japan.physicalHeight).toBe(45);
    expect(japan.unit).toBe("mm");

    const print4x6 = EXPORT_PRESETS.find(p => p.id === "print-4x6")!;
    expect(PRINT_SHEET_4X6_WIDTH).toBe(print4x6.w);
    expect(PRINT_SHEET_4X6_HEIGHT).toBe(print4x6.h);
    expect(PRINT_SHEET_4X6_DPI).toBe(print4x6.dpi);
  });

  it("auto-frames a detected face inside every country preset's head-height and eye-line bands", () => {
    const face = makeSyntheticFace();
    const matteBounds = { x: 240, y: 290, width: 520, height: 860 };

    for (const rawPreset of PASSPORT_CANVAS_PRESETS) {
      const preset = getPassportPresetById(rawPreset.id)!;
      const transform = computePassportAutoFrameTransform(
        face,
        preset,
        1000,
        1200,
        preset.width,
        preset.height,
        matteBounds
      );

      expect(transform.rotationDeg).toBe(0);
      expect(transform.flipH).toBe(false);
      expect(transform.flipV).toBe(false);

      const report = evaluatePassportCompliance({
        preset,
        face,
        matteBounds,
        srcW: 1000,
        srcH: 1200,
        outW: preset.width,
        outH: preset.height,
        transform,
        backdropMode: "solid",
        backdropSolidColor: preset.biometrics.defaultBackdropColor
      });

      expect(report.allPassed).toBe(true);
      expect(report.checks.every(c => c.status === "pass")).toBe(true);
    }
  });

  it("updates compliance indicators immediately when user scales, offsets, or changes backdrop", () => {
    const us = getPassportPresetById("id-us-passport")!;
    const face = makeSyntheticFace();
    const autoTransform = computePassportAutoFrameTransform(face, us, 1000, 1200, us.width, us.height);

    // Too small
    const tooSmall = evaluatePassportCompliance({
      preset: us,
      face,
      srcW: 1000,
      srcH: 1200,
      outW: us.width,
      outH: us.height,
      transform: { ...autoTransform, scale: autoTransform.scale * 0.5 },
      backdropMode: "solid",
      backdropSolidColor: "#ffffff"
    });
    expect(tooSmall.checks[0].status).toBe("warn");
    expect(tooSmall.allPassed).toBe(false);

    // Eyes shifted too low
    const eyesLow = evaluatePassportCompliance({
      preset: us,
      face,
      srcW: 1000,
      srcH: 1200,
      outW: us.width,
      outH: us.height,
      transform: { ...autoTransform, offsetY: autoTransform.offsetY + 120 },
      backdropMode: "solid",
      backdropSolidColor: "#ffffff"
    });
    expect(eyesLow.checks[1].status).toBe("warn");

    // Non-solid backdrop fails backdrop check
    const transparentBg = evaluatePassportCompliance({
      preset: us,
      face,
      srcW: 1000,
      srcH: 1200,
      outW: us.width,
      outH: us.height,
      transform: autoTransform,
      backdropMode: "transparent",
      backdropSolidColor: "#ffffff"
    });
    expect(transparentBg.checks[2].status).toBe("warn");
    expect(isPassportBackdropCompliant(us, "solid", "#ffffff")).toBe(true);
    expect(isPassportBackdropCompliant(us, "solid", "#111827")).toBe(false);
  });

  it("falls back cleanly to manual status when no single face is detected", () => {
    const eu = getPassportPresetById("id-eu-passport")!;
    const report = evaluatePassportCompliance({
      preset: eu,
      face: null,
      srcW: 1000,
      srcH: 1200,
      outW: eu.width,
      outH: eu.height,
      transform: DEFAULT_CUTOUT_TRANSFORM,
      backdropMode: "solid",
      backdropSolidColor: "#ffffff"
    });
    expect(report.checks[0].status).toBe("manual");
    expect(report.checks[1].status).toBe("manual");
    expect(report.checks[2].status).toBe("pass");
    expect(report.allPassed).toBe(false);
  });

  it("computes exact 1:1 physical-scale 6-copy 4x6 print sheet layouts without overflow", () => {
    // US / India 600x600 on 1200x1800 => 2x3 = 6 copies edge-to-edge
    const usLayout = computePrintSheetLayout(600, 600);
    expect(usLayout.sheetWidth).toBe(1200);
    expect(usLayout.sheetHeight).toBe(1800);
    expect(usLayout.dpi).toBe(300);
    expect(usLayout.cols).toBe(2);
    expect(usLayout.rows).toBe(3);
    expect(usLayout.count).toBe(6);
    for (const tile of usLayout.tiles) {
      expect(tile.width).toBe(600);
      expect(tile.height).toBe(600);
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.x + tile.width).toBeLessThanOrEqual(1200);
      expect(tile.y + tile.height).toBeLessThanOrEqual(1800);
    }

    // EU / Japan 413x531 on 1200x1800 => 2x3 = 6 copies with clean gaps
    const euLayout = computePrintSheetLayout(413, 531);
    expect(euLayout.cols).toBe(2);
    expect(euLayout.rows).toBe(3);
    expect(euLayout.count).toBe(6);
    expect(euLayout.gapX).toBeGreaterThan(0);
    expect(euLayout.gapY).toBeGreaterThan(0);
    for (const tile of euLayout.tiles) {
      expect(tile.width).toBe(413);
      expect(tile.height).toBe(531);
      expect(tile.x).toBeGreaterThanOrEqual(0);
      expect(tile.y).toBeGreaterThanOrEqual(0);
      expect(tile.x + tile.width).toBeLessThanOrEqual(1200);
      expect(tile.y + tile.height).toBeLessThanOrEqual(1800);
    }
  });
});
