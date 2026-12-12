export const MAX_COMPARISON_CANVAS_EDGE = 8192;
export const MAX_COMPARISON_CANVAS_PIXELS = 33_554_432; // ~32 MP (fits 8K 7680x4320 at 1:1)

export interface ComparisonCanvasDimensions {
  width: number;
  height: number;
}

export function computeComparisonCanvasDimensions(
  sourceWidth: number,
  sourceHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  devicePixelRatio = 1,
  zoom = 1,
  maxEdge = MAX_COMPARISON_CANVAS_EDGE,
  maxPixels = MAX_COMPARISON_CANVAS_PIXELS
): ComparisonCanvasDimensions {
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    return { width: 0, height: 0 };
  }

  const sw = Math.round(sourceWidth);
  const sh = Math.round(sourceHeight);
  if (sw <= 0 || sh <= 0) {
    return { width: 0, height: 0 };
  }

  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  // Never scale backing dimensions below zoom=1; CSS transform handles zoom < 1
  // so width:auto/height:auto keeps identical unzoomed layout geometry.
  const effectiveZoom = Number.isFinite(zoom) && zoom > 0 ? Math.max(1, zoom) : 1;

  let scale = 1;
  if (
    Number.isFinite(viewportWidth) &&
    Number.isFinite(viewportHeight) &&
    viewportWidth > 0 &&
    viewportHeight > 0
  ) {
    const targetW = viewportWidth * dpr * effectiveZoom;
    const targetH = viewportHeight * dpr * effectiveZoom;
    scale = Math.min(scale, targetW / sw, targetH / sh);
  }

  const safeMaxEdge = Math.max(1, Math.round(maxEdge));
  scale = Math.min(scale, safeMaxEdge / Math.max(sw, sh));

  const safeMaxPixels = Math.max(1, Math.round(maxPixels));
  const scaledPixels = sw * scale * (sh * scale);
  if (scaledPixels > safeMaxPixels) {
    scale *= Math.sqrt(safeMaxPixels / scaledPixels);
  }

  let width = Math.max(1, Math.min(sw, safeMaxEdge, Math.round(sw * scale)));
  let height = Math.max(1, Math.min(sh, safeMaxEdge, Math.round(sh * scale)));
  if (width * height > safeMaxPixels) {
    width = Math.max(1, Math.min(sw, safeMaxEdge, Math.floor(sw * scale)));
    height = Math.max(1, Math.min(sh, safeMaxEdge, Math.floor(sh * scale)));
  }
  return { width, height };
}

export function drawComparisonCanvas(
  source: HTMLCanvasElement | null,
  target: HTMLCanvasElement | null,
  viewportWidth: number,
  viewportHeight: number,
  devicePixelRatio = 1,
  zoom = 1
): boolean {
  if (!source || !target) return false;
  if (source.width <= 0 || source.height <= 0) return false;

  const { width, height } = computeComparisonCanvasDimensions(
    source.width,
    source.height,
    viewportWidth,
    viewportHeight,
    devicePixelRatio,
    zoom
  );
  if (width <= 0 || height <= 0) return false;

  if (target.width !== width || target.height !== height) {
    target.width = width;
    target.height = height;
  }

  const ctx = target.getContext("2d");
  if (!ctx) return false;

  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";
  ctx.drawImage(source, 0, 0, source.width, source.height, 0, 0, width, height);
  return true;
}
