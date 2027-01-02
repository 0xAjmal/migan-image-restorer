import type { Point } from "../types/document";
import type { Rect } from "./maskRoi";
import {
  applyFeatherToCanvas,
  applyLinearGradientToCanvas,
  applyRadialGradientToCanvas,
  type RadialGradientEllipseOptions
} from "./maskSelection";

/**
 * Maximum edge length for interactive Edit local mask proxy previews and overlay tinting.
 * Smooth grayscale masks and gradients upscale cleanly via bilinear drawImage while keeping
 * combined per-frame linear/radial gradient, 3-pass feathering, and overlay tint compute well under 16.67 ms at 4K.
 */
export const EDIT_MASK_PROXY_MAX_EDGE = 512;

/**
 * Scales a document-space point into proxy canvas coordinates.
 */
export function scalePointToProxy(
  pt: Point,
  nativeW: number,
  nativeH: number,
  proxyW: number,
  proxyH: number
): Point {
  if (nativeW <= 0 || nativeH <= 0) return { x: pt.x, y: pt.y };
  return {
    x: (pt.x * proxyW) / nativeW,
    y: (pt.y * proxyH) / nativeH
  };
}

/**
 * Scales a scalar radius or feather span proportionally from document space to proxy space.
 */
export function scaleRadiusToProxy(
  radius: number,
  nativeW: number,
  nativeH: number,
  proxyW: number,
  proxyH: number
): number {
  if (radius <= 0 || nativeW <= 0 || nativeH <= 0) return 0;
  const sx = proxyW / nativeW;
  const sy = proxyH / nativeH;
  return radius * ((sx + sy) * 0.5);
}

/**
 * Scales a full-resolution mask bounding rect into proxy canvas coordinates (conservatively rounded outward).
 */
export function scaleRectToProxy(
  rect: Rect | null | undefined,
  nativeW: number,
  nativeH: number,
  proxyW: number,
  proxyH: number
): Rect | null {
  if (!rect || nativeW <= 0 || nativeH <= 0 || proxyW <= 0 || proxyH <= 0) return null;
  const sx = proxyW / nativeW;
  const sy = proxyH / nativeH;
  const x = Math.max(0, Math.floor(rect.x * sx));
  const y = Math.max(0, Math.floor(rect.y * sy));
  const x2 = Math.min(proxyW, Math.ceil((rect.x + rect.w) * sx));
  const y2 = Math.min(proxyH, Math.ceil((rect.y + rect.h) * sy));
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

/**
 * Scales a proxy-space mask bounding rect back into full-resolution document coordinates.
 */
export function scaleRectToNative(
  rect: Rect | null | undefined,
  nativeW: number,
  nativeH: number,
  proxyW: number,
  proxyH: number
): Rect | null {
  if (!rect || nativeW <= 0 || nativeH <= 0 || proxyW <= 0 || proxyH <= 0) return null;
  const ix = nativeW / proxyW;
  const iy = nativeH / proxyH;
  const x = Math.max(0, Math.floor(rect.x * ix));
  const y = Math.max(0, Math.floor(rect.y * iy));
  const x2 = Math.min(nativeW, Math.ceil((rect.x + rect.w) * ix));
  const y2 = Math.min(nativeH, Math.ceil((rect.y + rect.h) * iy));
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

/**
 * Tints a grayscale mask RGBA buffer (0 = selected, 255 = unmasked) into a reusable
 * red overlay RGBA buffer (`rgba(255, 65, 75, round((strength / 255) * 125))`).
 * Clears unselected pixels to transparent black so `dstOverlayRgba` can be reused across frames.
 */
export function tintMaskRgbaToOverlay(
  srcMaskRgba: Uint8ClampedArray,
  dstOverlayRgba: Uint8ClampedArray
): void {
  const len = Math.min(srcMaskRgba.length, dstOverlayRgba.length);
  for (let i = 0; i < len; i += 4) {
    const strength = 255 - srcMaskRgba[i];
    if (strength > 1) {
      dstOverlayRgba[i] = 255;
      dstOverlayRgba[i + 1] = 65;
      dstOverlayRgba[i + 2] = 75;
      dstOverlayRgba[i + 3] = Math.round((strength / 255) * 125);
    } else {
      dstOverlayRgba[i] = 0;
      dstOverlayRgba[i + 1] = 0;
      dstOverlayRgba[i + 2] = 0;
      dstOverlayRgba[i + 3] = 0;
    }
  }
}

/**
 * Renders a linear gradient mask preview onto a proxy canvas with proportionally scaled
 * endpoints and feather radius, returning both proxy-space and mapped native-space bounds.
 */
export function renderLinearGradientMaskProxy(
  proxyCtx: CanvasRenderingContext2D,
  nativeW: number,
  nativeH: number,
  proxyW: number,
  proxyH: number,
  start: Point,
  end: Point,
  feather: number,
  inverted: boolean
): { proxyBounds: Rect | null; nativeBounds: Rect | null } {
  const pStart = scalePointToProxy(start, nativeW, nativeH, proxyW, proxyH);
  const pEnd = scalePointToProxy(end, nativeW, nativeH, proxyW, proxyH);
  const pFeather = scaleRadiusToProxy(feather, nativeW, nativeH, proxyW, proxyH);
  const res = applyLinearGradientToCanvas(
    proxyCtx,
    proxyW,
    proxyH,
    pStart,
    pEnd,
    pFeather,
    inverted
  );
  return {
    proxyBounds: res.nextBounds,
    nativeBounds: scaleRectToNative(res.nextBounds, nativeW, nativeH, proxyW, proxyH)
  };
}

/**
 * Renders a radial gradient mask preview onto a proxy canvas with proportionally scaled
 * center, radius, and feather span, returning both proxy-space and mapped native-space bounds.
 */
export function renderRadialGradientMaskProxy(
  proxyCtx: CanvasRenderingContext2D,
  nativeW: number,
  nativeH: number,
  proxyW: number,
  proxyH: number,
  center: Point,
  radius: number,
  feather: number,
  inverted: boolean,
  ellipse?: RadialGradientEllipseOptions
): { proxyBounds: Rect | null; nativeBounds: Rect | null } {
  const pCenter = scalePointToProxy(center, nativeW, nativeH, proxyW, proxyH);
  const pRadius = scaleRadiusToProxy(radius, nativeW, nativeH, proxyW, proxyH);
  const pFeather = scaleRadiusToProxy(feather, nativeW, nativeH, proxyW, proxyH);
  const pEllipse: RadialGradientEllipseOptions | undefined = ellipse
    ? {
        radiusX:
          ellipse.radiusX !== undefined
            ? scaleRadiusToProxy(ellipse.radiusX, nativeW, nativeH, proxyW, proxyH)
            : undefined,
        radiusY:
          ellipse.radiusY !== undefined
            ? scaleRadiusToProxy(ellipse.radiusY, nativeW, nativeH, proxyW, proxyH)
            : undefined,
        rotationDeg: ellipse.rotationDeg
      }
    : undefined;
  const res = applyRadialGradientToCanvas(
    proxyCtx,
    proxyW,
    proxyH,
    pCenter,
    pRadius,
    pFeather,
    inverted,
    pEllipse
  );
  return {
    proxyBounds: res.nextBounds,
    nativeBounds: scaleRectToNative(res.nextBounds, nativeW, nativeH, proxyW, proxyH)
  };
}

/**
 * Copies a proxy base mask into a proxy output canvas and applies proportionally scaled
 * continuous feathering using scaled cached base bounds.
 */
export function renderFeatheredMaskProxy(
  proxyBaseCanvas: HTMLCanvasElement,
  proxyOutCtx: CanvasRenderingContext2D,
  nativeW: number,
  nativeH: number,
  proxyW: number,
  proxyH: number,
  featherRadius: number,
  nativeBaseBounds?: Rect | null
): { proxyBounds: Rect | null; nativeBounds: Rect | null } {
  proxyOutCtx.drawImage(proxyBaseCanvas, 0, 0, proxyW, proxyH);
  const proxyBaseBounds =
    nativeBaseBounds === undefined
      ? undefined
      : scaleRectToProxy(nativeBaseBounds, nativeW, nativeH, proxyW, proxyH);

  if (featherRadius <= 0) {
    return {
      proxyBounds: proxyBaseBounds ?? null,
      nativeBounds: nativeBaseBounds ?? null
    };
  }

  if (proxyBaseBounds === null) {
    return { proxyBounds: null, nativeBounds: null };
  }

  const scaledRadius = scaleRadiusToProxy(featherRadius, nativeW, nativeH, proxyW, proxyH);
  const effectiveRadius = scaledRadius > 0 ? Math.max(1, Math.round(scaledRadius)) : 0;
  if (effectiveRadius <= 0) {
    return {
      proxyBounds: proxyBaseBounds ?? null,
      nativeBounds: nativeBaseBounds ?? null
    };
  }

  const res = applyFeatherToCanvas(
    proxyOutCtx,
    proxyW,
    proxyH,
    effectiveRadius,
    proxyBaseBounds
  );
  return {
    proxyBounds: res.nextBounds,
    nativeBounds: scaleRectToNative(res.nextBounds, nativeW, nativeH, proxyW, proxyH)
  };
}
