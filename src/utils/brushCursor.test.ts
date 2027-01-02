import { describe, expect, it } from "vitest";
import {
  computeBrushCursorDiameter,
  isBrushCursorClamped,
  MIN_BRUSH_CURSOR_DIAMETER,
  shouldShowBrushCursor,
  type BrushCursorVisibilityInput
} from "./brushCursor";

describe("computeBrushCursorDiameter", () => {
  it("scales brush diameter proportionally to rendered width over native canvas width", () => {
    // 1000px image displayed at 500px (0.5x fit scale), 48px brush => 24px ring
    expect(computeBrushCursorDiameter(48, 1000, 500)).toBe(24);
    // 1:1 display scale => exact native brush size
    expect(computeBrushCursorDiameter(32, 800, 800)).toBe(32);
    // 160px max brush on 512px image at 1x fit
    expect(computeBrushCursorDiameter(160, 512, 512)).toBe(160);
  });

  it("tracks zoom levels from 0.25x to 6x accurately", () => {
    const baseFitWidth = 400; // 1600px native image fitted to 400px (0.25 fit ratio)
    const canvasWidth = 1600;
    const brush = 64;

    // 0.25x zoom => renderedWidth = 100 => raw = 64 * (100/1600) = 4 => clamped to 6
    expect(computeBrushCursorDiameter(brush, canvasWidth, baseFitWidth * 0.25)).toBe(MIN_BRUSH_CURSOR_DIAMETER);
    // 1x zoom => renderedWidth = 400 => raw = 16
    expect(computeBrushCursorDiameter(brush, canvasWidth, baseFitWidth * 1)).toBe(16);
    // 2x zoom => renderedWidth = 800 => raw = 32
    expect(computeBrushCursorDiameter(brush, canvasWidth, baseFitWidth * 2)).toBe(32);
    // 6x zoom => renderedWidth = 2400 => raw = 96
    expect(computeBrushCursorDiameter(brush, canvasWidth, baseFitWidth * 6)).toBe(96);
  });

  it("clamps tiny scaled diameters to the 6px minimum and flags clamping", () => {
    // 4px brush on a 4000px image displayed at 500px => raw 0.5px => clamped to 6px
    expect(computeBrushCursorDiameter(4, 4000, 500)).toBe(MIN_BRUSH_CURSOR_DIAMETER);
    expect(isBrushCursorClamped(4, 4000, 500)).toBe(true);

    // Exact boundary: 24px brush on 2000px image displayed at 500px => raw 6px => not clamped
    expect(computeBrushCursorDiameter(24, 2000, 500)).toBe(6);
    expect(isBrushCursorClamped(24, 2000, 500)).toBe(false);

    // Larger than minimum => not clamped
    expect(isBrushCursorClamped(48, 1000, 500)).toBe(false);
  });

  it("guards against zero, negative, and non-finite dimensions or brush sizes", () => {
    expect(computeBrushCursorDiameter(32, 0, 500)).toBe(0);
    expect(computeBrushCursorDiameter(32, 1000, 0)).toBe(0);
    expect(computeBrushCursorDiameter(0, 1000, 500)).toBe(0);
    expect(computeBrushCursorDiameter(-10, 1000, 500)).toBe(0);
    expect(computeBrushCursorDiameter(32, -100, 500)).toBe(0);
    expect(computeBrushCursorDiameter(32, 1000, -50)).toBe(0);
    expect(computeBrushCursorDiameter(Number.NaN, 1000, 500)).toBe(0);
    expect(computeBrushCursorDiameter(32, Number.POSITIVE_INFINITY, 500)).toBe(0);
    expect(computeBrushCursorDiameter(32, 1000, Number.NaN)).toBe(0);

    expect(isBrushCursorClamped(32, 0, 500)).toBe(false);
    expect(isBrushCursorClamped(32, 1000, 0)).toBe(false);
  });
});

describe("shouldShowBrushCursor", () => {
  const baseState: BrushCursorVisibilityInput = {
    workspace: "restore",
    tool: "brush",
    hasImage: true,
    busy: false,
    showResult: false,
    spaceDown: false,
    isPanning: false,
    pointerType: "mouse"
  };

  it("returns true for Restore workspace with brush, eraser, clone, heal, dodge, burn, or sponge and non-touch pointer", () => {
    expect(shouldShowBrushCursor(baseState)).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "eraser" })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "clone" })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "heal" })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "dodge" })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "burn" })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "sponge" })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "dodge", altDown: true })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, tool: "clone", pickingSource: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...baseState, tool: "heal", altDown: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...baseState, pointerType: "pen" })).toBe(true);
    expect(shouldShowBrushCursor({ ...baseState, pointerType: undefined })).toBe(true);
  });

  it("returns false for non-brush tools in Restore workspace", () => {
    for (const tool of ["wand", "box", "lasso", "colorRange"]) {
      expect(shouldShowBrushCursor({ ...baseState, tool })).toBe(false);
    }
  });

  it("returns false outside Restore workspace", () => {
    for (const workspace of ["edit", "expand", "enhance", "cutout", "batch"] as const) {
      expect(shouldShowBrushCursor({ ...baseState, workspace })).toBe(false);
    }
  });

  it("returns false when no image is loaded, busy, showing result, panning, or using touch", () => {
    expect(shouldShowBrushCursor({ ...baseState, hasImage: false })).toBe(false);
    expect(shouldShowBrushCursor({ ...baseState, busy: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...baseState, showResult: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...baseState, spaceDown: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...baseState, isPanning: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...baseState, pointerType: "touch" })).toBe(false);
  });

  it("returns true for Cutout workspace when cutoutActive is true regardless of Restore tool", () => {
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", tool: "wand", cutoutActive: true })
    ).toBe(true);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", tool: "box", cutoutActive: true, pointerType: "pen" })
    ).toBe(true);
  });

  it("returns false for Cutout workspace when cutoutActive is false or blocked by interaction state", () => {
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", cutoutActive: false })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", cutoutActive: true, hasImage: false })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", cutoutActive: true, busy: true })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", cutoutActive: true, showResult: true })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", cutoutActive: true, spaceDown: true })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", cutoutActive: true, isPanning: true })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "cutout", cutoutActive: true, pointerType: "touch" })
    ).toBe(false);
  });

  it("returns true for Edit workspace when editMaskTool is brush or eraser and false for gradient/null tools", () => {
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "edit", editMaskTool: "brush" })
    ).toBe(true);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "edit", editMaskTool: "eraser" })
    ).toBe(true);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "edit", editMaskTool: "linear" })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "edit", editMaskTool: "radial" })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "edit", editMaskTool: null })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "edit", editMaskTool: "brush", spaceDown: true })
    ).toBe(false);
  });

  it("returns true for Enhance workspace when lensBlurBrushActive is true and false when inactive or blocked", () => {
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "enhance", lensBlurBrushActive: true })
    ).toBe(true);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "enhance", lensBlurBrushActive: false })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "enhance", lensBlurBrushActive: true, spaceDown: true })
    ).toBe(false);
    expect(
      shouldShowBrushCursor({ ...baseState, workspace: "enhance", lensBlurBrushActive: true, pointerType: "touch" })
    ).toBe(false);
  });
});
