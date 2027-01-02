import type { WorkspaceTab } from "../types/document";

export const MIN_BRUSH_CURSOR_DIAMETER = 6;

export interface BrushCursorVisibilityInput {
  workspace: WorkspaceTab;
  tool: string;
  cutoutActive?: boolean;
  editMaskTool?: string | null;
  lensBlurBrushActive?: boolean;
  hasImage: boolean;
  busy: boolean;
  showResult: boolean;
  spaceDown: boolean;
  isPanning: boolean;
  pointerType?: string | null;
  pickingSource?: boolean;
  altDown?: boolean;
}

/**
 * Computes the on-screen CSS pixel diameter of the brush cursor ring so it
 * matches the painted stroke diameter at the current image fit scale and zoom.
 * Returns 0 when dimensions or brush size are invalid/not yet ready.
 */
export function computeBrushCursorDiameter(
  brushPx: number,
  canvasWidth: number,
  renderedWidth: number,
  minDiameter: number = MIN_BRUSH_CURSOR_DIAMETER
): number {
  if (
    !Number.isFinite(brushPx) ||
    !Number.isFinite(canvasWidth) ||
    !Number.isFinite(renderedWidth) ||
    !Number.isFinite(minDiameter) ||
    brushPx <= 0 ||
    canvasWidth <= 0 ||
    renderedWidth <= 0
  ) {
    return 0;
  }

  const scaledDiameter = brushPx * (renderedWidth / canvasWidth);
  return Math.max(minDiameter, scaledDiameter);
}

/**
 * Returns true when the scaled brush diameter falls below the minimum visible
 * ring diameter and is clamped, indicating a subtle center dot should be shown.
 */
export function isBrushCursorClamped(
  brushPx: number,
  canvasWidth: number,
  renderedWidth: number,
  minDiameter: number = MIN_BRUSH_CURSOR_DIAMETER
): boolean {
  if (
    !Number.isFinite(brushPx) ||
    !Number.isFinite(canvasWidth) ||
    !Number.isFinite(renderedWidth) ||
    !Number.isFinite(minDiameter) ||
    brushPx <= 0 ||
    canvasWidth <= 0 ||
    renderedWidth <= 0
  ) {
    return false;
  }

  return brushPx * (renderedWidth / canvasWidth) < minDiameter;
}

/**
 * Determines whether the scaled brush cursor ring should be shown for the
 * current workspace, tool, interaction, and pointer state.
 */
export function shouldShowBrushCursor(input: BrushCursorVisibilityInput): boolean {
  const isSourceRetouchTool = input.tool === "clone" || input.tool === "heal";
  const isTonalRetouchTool = input.tool === "dodge" || input.tool === "burn" || input.tool === "sponge";
  const isRestoreBrush =
    input.workspace === "restore" &&
    (input.tool === "brush" || input.tool === "eraser" || isSourceRetouchTool || isTonalRetouchTool);
  const isCutoutBrush = input.workspace === "cutout" && Boolean(input.cutoutActive);
  const isEditMaskBrush =
    input.workspace === "edit" &&
    (input.editMaskTool === "brush" || input.editMaskTool === "eraser");
  const isLensBlurBrush = input.workspace === "enhance" && Boolean(input.lensBlurBrushActive);
  if (!isRestoreBrush && !isCutoutBrush && !isEditMaskBrush && !isLensBlurBrush) return false;
  if (isRestoreBrush && isSourceRetouchTool && (input.pickingSource || input.altDown)) return false;
  if (!input.hasImage) return false;
  if (input.busy || input.showResult) return false;
  if (input.spaceDown || input.isPanning) return false;
  if (input.pointerType === "touch") return false;
  return true;
}
