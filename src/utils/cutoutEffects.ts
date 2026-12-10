/**
 * Pure coordination helpers for Cutout matte preview, Compare proxy preview,
 * and Compare-mode actual-pixel zoom measurement.
 */

export interface CutoutEffectRafState {
  current: number | null;
}

export interface CutoutDirtyFlag {
  current: boolean;
}

export interface CutoutMatteEffectParams {
  workspace: string;
  cutoutActive: boolean;
  showResult: boolean;
  dirtyFlag: CutoutDirtyFlag;
  rafRef: CutoutEffectRafState;
  scheduleFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  renderMattePreview: () => void;
}

/**
 * Runs the matte-only cutout preview effect.
 * Marks full-res output dirty and only schedules `renderMattePreview` when `showResult` is `false`.
 */
export function runCutoutMatteEffect(params: CutoutMatteEffectParams): (() => void) | undefined {
  const {
    workspace,
    cutoutActive,
    showResult,
    dirtyFlag,
    rafRef,
    scheduleFrame,
    cancelFrame,
    renderMattePreview
  } = params;
  if (workspace !== "cutout" || !cutoutActive) return undefined;
  dirtyFlag.current = true;
  if (showResult) return undefined;

  if (rafRef.current !== null) {
    cancelFrame(rafRef.current);
    rafRef.current = null;
  }
  rafRef.current = scheduleFrame(() => {
    rafRef.current = null;
    renderMattePreview();
  });

  return () => {
    if (rafRef.current !== null) {
      cancelFrame(rafRef.current);
      rafRef.current = null;
    }
  };
}

export interface CutoutCompareEffectParams {
  workspace: string;
  cutoutActive: boolean;
  showResult: boolean;
  dirtyFlag: CutoutDirtyFlag;
  rafRef: CutoutEffectRafState;
  scheduleFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  renderComparePreview: () => void;
}

/**
 * Runs the Compare-mode cutout proxy preview effect.
 * Marks full-res output dirty on every cutout control change, and only schedules
 * `renderComparePreview` when `showResult` is `true`. Never triggers full-resolution
 * materialization or PNG encoding.
 */
export function runCutoutCompareEffect(params: CutoutCompareEffectParams): (() => void) | undefined {
  const {
    workspace,
    cutoutActive,
    showResult,
    dirtyFlag,
    rafRef,
    scheduleFrame,
    cancelFrame,
    renderComparePreview
  } = params;
  if (workspace !== "cutout" || !cutoutActive) return undefined;
  dirtyFlag.current = true;
  if (!showResult) return undefined;

  if (rafRef.current !== null) {
    cancelFrame(rafRef.current);
    rafRef.current = null;
  }
  rafRef.current = scheduleFrame(() => {
    rafRef.current = null;
    renderComparePreview();
  });

  return () => {
    if (rafRef.current !== null) {
      cancelFrame(rafRef.current);
      rafRef.current = null;
    }
  };
}

export interface CompareZoomElementLike {
  getBoundingClientRect(): { width: number; height?: number };
  naturalWidth?: number;
  width?: number;
}

export interface ResolveCompareZoomInput {
  isLiveCutoutCompare: boolean;
  compareLayout: "slider" | "side";
  compareAfterImg: CompareZoomElementLike | null;
  sideAfterImg: CompareZoomElementLike | null;
  compareAfterCanvas: CompareZoomElementLike | null;
  sideAfterCanvas: CompareZoomElementLike | null;
  holdingOriginalImg: CompareZoomElementLike | null;
  resultCanvasWidth?: number;
  cutoutSourceWidth?: number;
}

export function resolveCompareZoomMetrics(
  input: ResolveCompareZoomInput
): { renderedWidth: number; intrinsicWidth: number } | null {
  const preferred = input.isLiveCutoutCompare
    ? input.compareLayout === "side"
      ? input.sideAfterCanvas
      : input.compareAfterCanvas
    : input.compareLayout === "side"
    ? input.sideAfterImg
    : input.compareAfterImg;

  const preferredRect = preferred?.getBoundingClientRect();
  const target =
    preferred && preferredRect && preferredRect.width > 0 ? preferred : input.holdingOriginalImg;
  if (!target) return null;

  const rect = target.getBoundingClientRect();
  const intrinsicWidth = input.isLiveCutoutCompare
    ? input.cutoutSourceWidth || input.resultCanvasWidth || target.naturalWidth || target.width || 0
    : input.resultCanvasWidth || target.naturalWidth || 0;

  if (rect.width <= 0 || intrinsicWidth <= 0) return null;
  return { renderedWidth: rect.width, intrinsicWidth };
}
