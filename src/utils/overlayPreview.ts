import { releaseCanvas } from "./comparisonExport";
import { renderOverlaysToContext, type OverlayItem } from "./overlayCompositing";

export interface OverlayBaseProxyCache {
  docVersion: number;
  width: number;
  height: number;
  canvas: HTMLCanvasElement;
}

export interface OverlayRenderScheduleOptions {
  preview?: boolean;
  handles?: boolean;
}

export interface OverlayRenderScheduler {
  schedule(options: OverlayRenderScheduleOptions): void;
  cancel(): void;
  isPending(): boolean;
}

export function releaseOverlayBaseProxy(cache: OverlayBaseProxyCache | null): null {
  if (cache) {
    releaseCanvas(cache.canvas);
  }
  return null;
}

export function ensureOverlayBaseProxy(
  cached: OverlayBaseProxyCache | null,
  baseCanvas: HTMLCanvasElement,
  docVersion: number,
  proxyWidth: number,
  proxyHeight: number,
  createCanvas: () => HTMLCanvasElement = () => document.createElement("canvas")
): OverlayBaseProxyCache | null {
  if (
    cached &&
    cached.docVersion === docVersion &&
    cached.width === proxyWidth &&
    cached.height === proxyHeight
  ) {
    return cached;
  }

  if (cached) {
    releaseCanvas(cached.canvas);
  }

  const canvas = createCanvas();
  canvas.width = proxyWidth;
  canvas.height = proxyHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    releaseCanvas(canvas);
    return null;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, proxyWidth, proxyHeight);
  ctx.drawImage(baseCanvas, 0, 0, proxyWidth, proxyHeight);

  return {
    docVersion,
    width: proxyWidth,
    height: proxyHeight,
    canvas
  };
}

export function renderOverlayPreviewToCanvas(
  previewCanvas: HTMLCanvasElement,
  baseWidth: number,
  baseHeight: number,
  baseProxyCanvas: HTMLCanvasElement,
  items: readonly OverlayItem[],
  getImageSource: (item: OverlayItem) => CanvasImageSource | null | undefined
): boolean {
  const proxyW = baseProxyCanvas.width;
  const proxyH = baseProxyCanvas.height;
  if (proxyW <= 0 || proxyH <= 0 || baseWidth <= 0 || baseHeight <= 0) {
    return false;
  }

  if (previewCanvas.width !== proxyW || previewCanvas.height !== proxyH) {
    previewCanvas.width = proxyW;
    previewCanvas.height = proxyH;
  }

  const pctx = previewCanvas.getContext("2d");
  if (!pctx) return false;

  pctx.save();
  pctx.imageSmoothingEnabled = true;
  pctx.imageSmoothingQuality = "high";
  pctx.clearRect(0, 0, proxyW, proxyH);
  pctx.drawImage(baseProxyCanvas, 0, 0);
  pctx.scale(proxyW / baseWidth, proxyH / baseHeight);
  renderOverlaysToContext(pctx, items, getImageSource);
  pctx.restore();
  return true;
}

export function createOverlayRenderScheduler(
  onRenderPreview: () => void,
  onRenderHandles: () => void,
  raf: (cb: FrameRequestCallback) => number = cb => requestAnimationFrame(cb),
  cancelRaf: (id: number) => void = id => cancelAnimationFrame(id)
): OverlayRenderScheduler {
  let rafId: number | null = null;
  let pendingPreview = false;
  let pendingHandles = false;

  return {
    schedule(options: OverlayRenderScheduleOptions) {
      if (options.preview) pendingPreview = true;
      if (options.handles) pendingHandles = true;
      if (!pendingPreview && !pendingHandles) return;
      if (rafId !== null) return;
      rafId = raf(() => {
        rafId = null;
        const runPreview = pendingPreview;
        const runHandles = pendingHandles;
        pendingPreview = false;
        pendingHandles = false;
        if (runPreview) onRenderPreview();
        if (runHandles) onRenderHandles();
      });
    },
    cancel() {
      if (rafId !== null) {
        cancelRaf(rafId);
        rafId = null;
      }
      pendingPreview = false;
      pendingHandles = false;
    },
    isPending() {
      return rafId !== null;
    }
  };
}
