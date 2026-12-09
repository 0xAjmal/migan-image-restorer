import type { Point } from "../types/document";
import type { Rect } from "./maskRoi";

export type SelectionPreviewState =
  | { kind: "box"; rect: Rect }
  | { kind: "lasso"; points: readonly Point[] }
  | { kind: "crop"; rect: Rect };

export interface SvgAttrElement {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

export interface SelectionPreviewElements {
  svg: SvgAttrElement | null;
  boxRect: SvgAttrElement | null;
  lassoPolygon: SvgAttrElement | null;
  cropBackdrop: SvgAttrElement | null;
  cropBorder: SvgAttrElement | null;
}

export interface SelectionPreviewController {
  schedule(preview: SelectionPreviewState, cw: number, ch: number): void;
  renderNow(preview: SelectionPreviewState, cw: number, ch: number): void;
  clear(): void;
  dispose(): void;
}

export const LASSO_MIN_DIST_SQ = 4;

export function shouldAppendLassoPoint(points: readonly Point[], next: Point): boolean {
  const last = points[points.length - 1];
  if (!last) return true;
  const dx = next.x - last.x;
  const dy = next.y - last.y;
  return dx * dx + dy * dy >= LASSO_MIN_DIST_SQ;
}

export function getSelectionStrokeWidth(cw: number): number {
  return Math.max(2, cw / 500);
}

export function getCropStrokeWidth(cw: number): number {
  return Math.max(2, cw / 450);
}

export function buildCropBackdropPath(cw: number, ch: number, r: Rect): string {
  return `M0 0 H${cw} V${ch} H0 Z M${r.x} ${r.y} H${r.x + r.w} V${r.y + r.h} H${r.x} Z`;
}

export function formatLassoPoints(points: readonly Point[]): string {
  let out = "";
  for (let i = 0; i < points.length; i++) {
    if (i > 0) out += " ";
    out += `${points[i].x},${points[i].y}`;
  }
  return out;
}

export function syncPreviewViewBox(svg: SvgAttrElement | null, width: number, height: number): void {
  if (!svg) return;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
}

function hideElement(el: SvgAttrElement | null): void {
  el?.setAttribute("display", "none");
}

function showElement(el: SvgAttrElement | null): void {
  el?.removeAttribute("display");
}

export function applySelectionPreview(
  elements: SelectionPreviewElements,
  preview: SelectionPreviewState | null,
  cw: number,
  ch: number
): void {
  if (!preview) {
    hideElement(elements.boxRect);
    hideElement(elements.lassoPolygon);
    hideElement(elements.cropBackdrop);
    hideElement(elements.cropBorder);
    return;
  }

  if (preview.kind === "box") {
    hideElement(elements.lassoPolygon);
    hideElement(elements.cropBackdrop);
    hideElement(elements.cropBorder);
    const el = elements.boxRect;
    if (el) {
      el.setAttribute("x", String(preview.rect.x));
      el.setAttribute("y", String(preview.rect.y));
      el.setAttribute("width", String(preview.rect.w));
      el.setAttribute("height", String(preview.rect.h));
      el.setAttribute("stroke-width", String(getSelectionStrokeWidth(cw)));
      showElement(el);
    }
    return;
  }

  if (preview.kind === "lasso") {
    hideElement(elements.boxRect);
    hideElement(elements.cropBackdrop);
    hideElement(elements.cropBorder);
    const el = elements.lassoPolygon;
    if (el) {
      if (preview.points.length < 2) {
        hideElement(el);
      } else {
        el.setAttribute("points", formatLassoPoints(preview.points));
        el.setAttribute("stroke-width", String(getSelectionStrokeWidth(cw)));
        showElement(el);
      }
    }
    return;
  }

  hideElement(elements.boxRect);
  hideElement(elements.lassoPolygon);
  const { rect } = preview;
  if (elements.cropBackdrop) {
    elements.cropBackdrop.setAttribute("d", buildCropBackdropPath(cw, ch, rect));
    showElement(elements.cropBackdrop);
  }
  if (elements.cropBorder) {
    elements.cropBorder.setAttribute("x", String(rect.x));
    elements.cropBorder.setAttribute("y", String(rect.y));
    elements.cropBorder.setAttribute("width", String(rect.w));
    elements.cropBorder.setAttribute("height", String(rect.h));
    elements.cropBorder.setAttribute("stroke-width", String(getCropStrokeWidth(cw)));
    showElement(elements.cropBorder);
  }
}

export function createSelectionPreviewController(
  getElements: () => SelectionPreviewElements,
  scheduleFrame: (cb: FrameRequestCallback) => number = cb => requestAnimationFrame(cb),
  cancelFrame: (id: number) => void = id => cancelAnimationFrame(id)
): SelectionPreviewController {
  let rafId: number | null = null;
  let pending: { preview: SelectionPreviewState; cw: number; ch: number } | null = null;

  function cancelPending(): void {
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
    pending = null;
  }

  return {
    schedule(preview, cw, ch) {
      pending = { preview, cw, ch };
      if (rafId !== null) return;
      rafId = scheduleFrame(() => {
        rafId = null;
        const next = pending;
        pending = null;
        if (!next) return;
        applySelectionPreview(getElements(), next.preview, next.cw, next.ch);
      });
    },
    renderNow(preview, cw, ch) {
      cancelPending();
      applySelectionPreview(getElements(), preview, cw, ch);
    },
    clear() {
      cancelPending();
      applySelectionPreview(getElements(), null, 0, 0);
    },
    dispose() {
      cancelPending();
    }
  };
}
