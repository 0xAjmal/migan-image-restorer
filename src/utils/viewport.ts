export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 6;

export function computeActualPixelsZoom(
  currentZoom: number,
  renderedWidth: number,
  intrinsicWidth: number,
  minZoom = MIN_ZOOM,
  maxZoom = MAX_ZOOM
): number {
  if (renderedWidth <= 0 || intrinsicWidth <= 0 || currentZoom <= 0) {
    return currentZoom;
  }
  const currentScale = renderedWidth / intrinsicWidth;
  if (currentScale <= 0) return currentZoom;
  return Math.min(maxZoom, Math.max(minZoom, Number((currentZoom / currentScale).toFixed(3))));
}

export function shouldPreserveViewportOnLoad(
  preserveViewport: boolean | undefined,
  prevWidth: number,
  prevHeight: number,
  nextWidth: number,
  nextHeight: number
): boolean {
  if (!preserveViewport) return false;
  if (prevWidth <= 0 || prevHeight <= 0 || nextWidth <= 0 || nextHeight <= 0) return false;
  return prevWidth === nextWidth && prevHeight === nextHeight;
}

export interface StagePanContext {
  hasImage: boolean;
  busy: boolean;
  button: number;
  spaceDown: boolean;
  showResult: boolean;
  canPaint: boolean;
  canCrop: boolean;
  canOutpaint?: boolean;
  isHandPan?: boolean;
  isTextOverlayTarget: boolean;
}

export function shouldStartStagePan(ctx: StagePanContext): boolean {
  if (!ctx.hasImage || ctx.busy) return false;
  if (ctx.button === 1) return true;
  if (ctx.spaceDown && ctx.button === 0) return true;
  if (
    !ctx.showResult &&
    ctx.button === 0 &&
    !ctx.isTextOverlayTarget &&
    (ctx.isHandPan || (!ctx.canPaint && !ctx.canCrop && !ctx.canOutpaint))
  ) {
    return true;
  }
  return false;
}

export interface CompareSplitContext {
  button: number;
  spaceDown: boolean;
  holdingOriginal: boolean;
}

export function shouldUpdateCompareSplit(ctx: CompareSplitContext): boolean {
  return ctx.button === 0 && !ctx.spaceDown && !ctx.holdingOriginal;
}

export interface TabOriginalContext {
  key: string;
  showResult: boolean;
  hasImage: boolean;
  showExport: boolean;
  isEditable: boolean;
  hasModifier: boolean;
}

export function shouldInterceptTabOriginal(ctx: TabOriginalContext): boolean {
  if (ctx.key !== "Tab") return false;
  if (!ctx.showResult || !ctx.hasImage || ctx.showExport) return false;
  if (ctx.isEditable || ctx.hasModifier) return false;
  return true;
}
