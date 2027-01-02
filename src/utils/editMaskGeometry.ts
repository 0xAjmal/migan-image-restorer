import type { Point } from "../types/document";

export type EditMaskTool = "brush" | "eraser" | "linear" | "radial";

export interface LinearGradientSpec {
  start: Point;
  end: Point;
  inverted?: boolean;
}

export interface RadialGradientSpec {
  center: Point;
  /** Legacy scalar radius fallback (kept in sync with ellipse size for backward compatibility). */
  radius: number;
  /** Semi-axis along local X (horizontal when rotationDeg is 0). Falls back to `radius` when omitted. */
  radiusX?: number;
  /** Semi-axis along local Y (vertical when rotationDeg is 0). Falls back to `radius` when omitted. */
  radiusY?: number;
  /** Rotation angle in degrees (clockwise in canvas coordinates, normalized to (-180, 180]). */
  rotationDeg?: number;
  feather: number;
  inverted?: boolean;
}

export type LinearHandleTarget = "start" | "end" | "move";
export type RadialHandleTarget =
  | "center"
  | "radius"
  | "axis-top"
  | "axis-right"
  | "axis-bottom"
  | "axis-left"
  | "feather"
  | "rotate";

export const MIN_RADIAL_RADIUS = 4;
const HANDLE_HIT_RADIUS_CSS = 14;
const ROTATE_HANDLE_STEM_CSS = 22;
const ROTATE_BAND_EXTRA_CSS = 18;

/**
 * Normalizes an angle in degrees into the range (-180, 180], avoiding -0.
 */
export function normalizeRotationDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let a = ((deg % 360) + 360) % 360;
  if (a > 180) a -= 360;
  return Object.is(a, -0) ? 0 : a;
}

export interface ResolvedRadialGeometry {
  rx: number;
  ry: number;
  outerRx: number;
  outerRy: number;
  feather: number;
  rotationDeg: number;
  rotationRad: number;
  cos: number;
  sin: number;
}

/**
 * Resolves elliptical radii, outer feather radii, and rotation trig values from a RadialGradientSpec,
 * preserving backward compatibility with legacy scalar-`radius` entries.
 */
export function resolveRadialGeometry(
  grad: Pick<RadialGradientSpec, "radius" | "radiusX" | "radiusY" | "rotationDeg" | "feather">
): ResolvedRadialGeometry {
  const base = Number.isFinite(grad.radius) ? grad.radius : MIN_RADIAL_RADIUS;
  const rx = Math.max(MIN_RADIAL_RADIUS, Number.isFinite(grad.radiusX) ? grad.radiusX! : base);
  const ry = Math.max(MIN_RADIAL_RADIUS, Number.isFinite(grad.radiusY) ? grad.radiusY! : base);
  const feather = Math.max(0, Number.isFinite(grad.feather) ? grad.feather : 0);
  const rotationDeg = normalizeRotationDeg(grad.rotationDeg ?? 0);
  const rotationRad = (rotationDeg * Math.PI) / 180;
  return {
    rx,
    ry,
    outerRx: rx + feather,
    outerRy: ry + feather,
    feather,
    rotationDeg,
    rotationRad,
    cos: Math.cos(rotationRad),
    sin: Math.sin(rotationRad)
  };
}

/**
 * Transforms a point from canvas pixel coordinates into the ellipse's rotated local frame.
 */
export function canvasToRadialLocal(pt: Point, center: Point, rotationRad: number): Point {
  const dx = pt.x - center.x;
  const dy = pt.y - center.y;
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  return {
    x: dx * cos + dy * sin,
    y: -dx * sin + dy * cos
  };
}

/**
 * Transforms a point from the ellipse's rotated local frame back into canvas pixel coordinates.
 */
export function radialLocalToCanvas(lx: number, ly: number, center: Point, rotationRad: number): Point {
  const cos = Math.cos(rotationRad);
  const sin = Math.sin(rotationRad);
  return {
    x: center.x + lx * cos - ly * sin,
    y: center.y + lx * sin + ly * cos
  };
}

/**
 * Returns the four cardinal inner-axis handle points (top, right, bottom, left) in canvas space.
 */
export function getRadialAxisHandlePoints(grad: RadialGradientSpec): {
  top: Point;
  right: Point;
  bottom: Point;
  left: Point;
} {
  const { rx, ry, cos, sin } = resolveRadialGeometry(grad);
  const toCanvas = (lx: number, ly: number): Point => ({
    x: grad.center.x + lx * cos - ly * sin,
    y: grad.center.y + lx * sin + ly * cos
  });
  return {
    top: toCanvas(0, -ry),
    right: toCanvas(rx, 0),
    bottom: toCanvas(0, ry),
    left: toCanvas(-rx, 0)
  };
}

/**
 * Returns the primary radius handle point (on the rotated right edge of the inner ellipse).
 */
export function getRadialRadiusHandlePoint(grad: RadialGradientSpec): Point {
  return getRadialAxisHandlePoints(grad).right;
}

/**
 * Returns the feather handle point (on the rotated bottom edge of the outer feather ellipse).
 */
export function getRadialFeatherHandlePoint(grad: RadialGradientSpec): Point {
  const { outerRy, cos, sin } = resolveRadialGeometry(grad);
  return {
    x: grad.center.x - outerRy * sin,
    y: grad.center.y + outerRy * cos
  };
}

/**
 * Returns the rotation handle point positioned outside the rotated top outer-feather boundary.
 */
export function getRadialRotateHandlePoint(grad: RadialGradientSpec, renderedScale = 1): Point {
  const invScale = 1 / Math.max(0.05, renderedScale);
  const { outerRy, cos, sin } = resolveRadialGeometry(grad);
  const ly = -(outerRy + ROTATE_HANDLE_STEM_CSS * invScale);
  return {
    x: grad.center.x - ly * sin,
    y: grad.center.y + ly * cos
  };
}

/**
 * Computes approximate signed Euclidean distance in pixels from local point (lx, ly)
 * to the ellipse boundary with semi-axes (a, b). Negative inside, 0 on boundary, positive outside.
 */
function signedDistanceToEllipse(lx: number, ly: number, a: number, b: number): number {
  const k = Math.hypot(lx / a, ly / b);
  if (k <= 1e-6) return -Math.min(a, b);
  const gradMag = Math.hypot(lx / (a * a), ly / (b * b));
  if (gradMag <= 1e-9) return -Math.min(a, b);
  return ((k - 1) * k) / gradMag;
}

/**
 * Hit-tests draggable handles for an active Linear Gradient mask.
 * Coordinates are in canvas image pixels; `renderedScale` is CSS pixels per canvas pixel.
 */
export function hitTestLinearGradientHandle(
  pt: Point,
  grad: LinearGradientSpec | null,
  renderedScale: number
): LinearHandleTarget | null {
  if (!grad) return null;
  const invScale = 1 / Math.max(0.05, renderedScale);
  const hitR = HANDLE_HIT_RADIUS_CSS * invScale;

  if (Math.hypot(pt.x - grad.start.x, pt.y - grad.start.y) <= hitR) {
    return "start";
  }
  if (Math.hypot(pt.x - grad.end.x, pt.y - grad.end.y) <= hitR) {
    return "end";
  }

  // Midpoint handle to move both endpoints together
  const midX = (grad.start.x + grad.end.x) * 0.5;
  const midY = (grad.start.y + grad.end.y) * 0.5;
  if (Math.hypot(pt.x - midX, pt.y - midY) <= hitR * 0.85) {
    return "move";
  }

  return null;
}

/**
 * Hit-tests draggable handles for an active Radial Gradient mask in its rotated ellipse frame:
 * center pin, four cardinal inner-axis pins, feather pin, rotation handle,
 * inner ellipse ring, outer feather ring, and exterior rotation band.
 */
export function hitTestRadialGradientHandle(
  pt: Point,
  grad: RadialGradientSpec | null,
  renderedScale: number
): RadialHandleTarget | null {
  if (!grad) return null;
  const invScale = 1 / Math.max(0.05, renderedScale);
  const hitR = HANDLE_HIT_RADIUS_CSS * invScale;
  const { rx, ry, outerRx, outerRy, feather, cos, sin } = resolveRadialGeometry(grad);

  const dx = pt.x - grad.center.x;
  const dy = pt.y - grad.center.y;
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;

  // 1. Center move pin
  if (Math.hypot(lx, ly) <= hitR) {
    return "center";
  }

  // 2. Four cardinal inner-axis pins (choose closest if overlapping on tiny ellipses)
  const axisCandidates: Array<{ target: RadialHandleTarget; dist: number }> = [
    { target: "axis-top", dist: Math.hypot(lx, ly + ry) },
    { target: "axis-right", dist: Math.hypot(lx - rx, ly) },
    { target: "axis-bottom", dist: Math.hypot(lx, ly - ry) },
    { target: "axis-left", dist: Math.hypot(lx + rx, ly) }
  ];
  let bestAxis: { target: RadialHandleTarget; dist: number } | null = null;
  for (const c of axisCandidates) {
    if (c.dist <= hitR && (!bestAxis || c.dist < bestAxis.dist)) {
      bestAxis = c;
    }
  }
  if (bestAxis) {
    return bestAxis.target;
  }

  // 3. Outer feather pin (rotated bottom of outer ellipse)
  if (Math.hypot(lx, ly - outerRy) <= hitR) {
    return "feather";
  }

  // 4. Top rotation handle pin (outside top of outer feather ellipse)
  const rotatePinY = -(outerRy + ROTATE_HANDLE_STEM_CSS * invScale);
  if (Math.hypot(lx, ly - rotatePinY) <= hitR) {
    return "rotate";
  }

  // 5. Inner ellipse ring & outer feather ellipse ring
  const ringTol = 8 * invScale;
  const innerSignedDist = signedDistanceToEllipse(lx, ly, rx, ry);
  if (Math.abs(innerSignedDist) <= ringTol) {
    return "radius";
  }

  const outerSignedDist = signedDistanceToEllipse(lx, ly, outerRx, outerRy);
  if (feather > 0 && Math.abs(outerSignedDist) <= ringTol) {
    return "feather";
  }

  // 6. Exterior rotation band just outside the outer feather ellipse
  if (outerSignedDist > ringTol && outerSignedDist <= ringTol + ROTATE_BAND_EXTRA_CSS * invScale) {
    return "rotate";
  }

  return null;
}

function drawPin(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  fill: string,
  stroke: string,
  lineWidth: number
) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

/**
 * Draws the Linear Gradient on-canvas guide: crisp white axis line,
 * perpendicular dashed feather boundary lines at start/end, and draggable pins.
 */
export function drawLinearGradientOverlay(
  ctx: CanvasRenderingContext2D,
  grad: LinearGradientSpec,
  canvasWidth: number,
  canvasHeight: number,
  renderedScale: number
) {
  const invScale = 1 / Math.max(0.05, renderedScale);
  const dx = grad.end.x - grad.start.x;
  const dy = grad.end.y - grad.start.y;
  const len = Math.hypot(dx, dy);
  const diag = Math.hypot(canvasWidth, canvasHeight);

  ctx.save();

  // Faint dashed perpendicular boundary lines at start and end
  if (len > 1) {
    const px = -dy / len;
    const py = dx / len;
    const halfSpan = Math.max(diag, 100);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    ctx.lineWidth = Math.max(1, 1.25 * invScale);
    ctx.setLineDash([6 * invScale, 5 * invScale]);

    for (const anchor of [grad.start, grad.end]) {
      ctx.beginPath();
      ctx.moveTo(anchor.x - px * halfSpan, anchor.y - py * halfSpan);
      ctx.lineTo(anchor.x + px * halfSpan, anchor.y + py * halfSpan);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // Dark halo + crisp white guide line between start and end
  ctx.beginPath();
  ctx.moveTo(grad.start.x, grad.start.y);
  ctx.lineTo(grad.end.x, grad.end.y);
  ctx.strokeStyle = "rgba(11, 15, 21, 0.72)";
  ctx.lineWidth = Math.max(2.5, 3.2 * invScale);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(grad.start.x, grad.start.y);
  ctx.lineTo(grad.end.x, grad.end.y);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.25, 1.6 * invScale);
  ctx.stroke();

  // Midpoint move handle
  const midX = (grad.start.x + grad.end.x) * 0.5;
  const midY = (grad.start.y + grad.end.y) * 0.5;
  const pinR = Math.max(4.5, 6 * invScale);
  const pinStroke = Math.max(1.25, 1.8 * invScale);

  drawPin(ctx, midX, midY, pinR * 0.65, "rgba(11, 15, 21, 0.85)", "#ffffff", pinStroke * 0.85);
  // Start pin (full mask strength, mint accent fill)
  drawPin(ctx, grad.start.x, grad.start.y, pinR, "#70dfb9", "#0b0f15", pinStroke);
  // End pin (zero mask strength, crisp white fill)
  drawPin(ctx, grad.end.x, grad.end.y, pinR, "#ffffff", "#0b0f15", pinStroke);

  ctx.restore();
}

/**
 * Draws the Radial Gradient on-canvas guide: rotated solid inner ellipse,
 * rotated dashed outer feather ellipse, rotation stem & handle, center pin,
 * four cardinal inner-axis pins, and outer feather pin.
 */
export function drawRadialGradientOverlay(
  ctx: CanvasRenderingContext2D,
  grad: RadialGradientSpec,
  renderedScale: number
) {
  const invScale = 1 / Math.max(0.05, renderedScale);
  const { rx, ry, outerRx, outerRy, rotationRad, cos, sin } = resolveRadialGeometry(grad);
  const pinR = Math.max(4.5, 6 * invScale);
  const pinStroke = Math.max(1.25, 1.8 * invScale);
  const stemLen = ROTATE_HANDLE_STEM_CSS * invScale;

  const toCanvas = (lx: number, ly: number): Point => ({
    x: grad.center.x + lx * cos - ly * sin,
    y: grad.center.y + lx * sin + ly * cos
  });

  ctx.save();

  // Outer dashed feather ellipse
  if (outerRx > rx + 0.5 || outerRy > ry + 0.5) {
    ctx.beginPath();
    ctx.ellipse(grad.center.x, grad.center.y, outerRx, outerRy, rotationRad, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(11, 15, 21, 0.55)";
    ctx.lineWidth = Math.max(2, 2.6 * invScale);
    ctx.setLineDash([6 * invScale, 5 * invScale]);
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(grad.center.x, grad.center.y, outerRx, outerRy, rotationRad, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.78)";
    ctx.lineWidth = Math.max(1, 1.35 * invScale);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Solid inner ellipse
  ctx.beginPath();
  ctx.ellipse(grad.center.x, grad.center.y, rx, ry, rotationRad, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(11, 15, 21, 0.7)";
  ctx.lineWidth = Math.max(2.5, 3 * invScale);
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(grad.center.x, grad.center.y, rx, ry, rotationRad, 0, Math.PI * 2);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.25, 1.5 * invScale);
  ctx.stroke();

  // Rotation handle stem rising from top of outer feather ellipse
  const stemStart = toCanvas(0, -outerRy);
  const rotatePin = toCanvas(0, -(outerRy + stemLen));

  ctx.beginPath();
  ctx.moveTo(stemStart.x, stemStart.y);
  ctx.lineTo(rotatePin.x, rotatePin.y);
  ctx.strokeStyle = "rgba(11, 15, 21, 0.7)";
  ctx.lineWidth = Math.max(2.2, 2.8 * invScale);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(stemStart.x, stemStart.y);
  ctx.lineTo(rotatePin.x, rotatePin.y);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.1, 1.4 * invScale);
  ctx.stroke();

  // Subtle curved rotation arc indicator flanking the rotation handle
  const arcR = pinR * 1.45;
  ctx.beginPath();
  ctx.arc(rotatePin.x, rotatePin.y, arcR, rotationRad - Math.PI * 0.78, rotationRad - Math.PI * 0.22);
  ctx.strokeStyle = "rgba(11, 15, 21, 0.65)";
  ctx.lineWidth = Math.max(2, 2.5 * invScale);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(rotatePin.x, rotatePin.y, arcR, rotationRad - Math.PI * 0.78, rotationRad - Math.PI * 0.22);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.lineWidth = Math.max(1, 1.3 * invScale);
  ctx.stroke();

  // 1. Center move pin (mint accent fill)
  drawPin(ctx, grad.center.x, grad.center.y, pinR, "#70dfb9", "#0b0f15", pinStroke);

  // 2–5. Four cardinal inner-axis pins (top, right, bottom, left — crisp white fill)
  const axisPins = getRadialAxisHandlePoints(grad);
  const axisPinR = pinR * 0.8;
  drawPin(ctx, axisPins.top.x, axisPins.top.y, axisPinR, "#ffffff", "#0b0f15", pinStroke);
  drawPin(ctx, axisPins.right.x, axisPins.right.y, axisPinR, "#ffffff", "#0b0f15", pinStroke);
  drawPin(ctx, axisPins.bottom.x, axisPins.bottom.y, axisPinR, "#ffffff", "#0b0f15", pinStroke);
  drawPin(ctx, axisPins.left.x, axisPins.left.y, axisPinR, "#ffffff", "#0b0f15", pinStroke);

  // 6. Outer feather pin (bottom edge of outer feather ellipse — mint accent fill)
  const featherPin = getRadialFeatherHandlePoint(grad);
  drawPin(ctx, featherPin.x, featherPin.y, pinR * 0.85, "#70dfb9", "#0b0f15", pinStroke);

  // 7. Top rotation handle pin (crisp white fill)
  drawPin(ctx, rotatePin.x, rotatePin.y, pinR * 0.85, "#ffffff", "#0b0f15", pinStroke);

  ctx.restore();
}
