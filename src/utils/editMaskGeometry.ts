import type { Point } from "../types/document";

export type EditMaskTool = "brush" | "eraser" | "linear" | "radial";

export interface LinearGradientSpec {
  start: Point;
  end: Point;
  inverted?: boolean;
}

export interface RadialGradientSpec {
  center: Point;
  radius: number;
  feather: number;
  inverted?: boolean;
}

export type LinearHandleTarget = "start" | "end" | "move";
export type RadialHandleTarget = "center" | "radius" | "feather";

const HANDLE_HIT_RADIUS_CSS = 14;

/**
 * Returns the radius handle point (on the right edge of the inner radius circle).
 */
export function getRadialRadiusHandlePoint(grad: RadialGradientSpec): Point {
  return {
    x: grad.center.x + Math.max(4, grad.radius),
    y: grad.center.y
  };
}

/**
 * Returns the feather handle point (on the bottom edge of the outer feather ring).
 */
export function getRadialFeatherHandlePoint(grad: RadialGradientSpec): Point {
  const outerR = Math.max(4, grad.radius) + Math.max(0, grad.feather);
  return {
    x: grad.center.x,
    y: grad.center.y + outerR
  };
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
 * Hit-tests draggable handles for an active Radial Gradient mask:
 * center pin, inner radius handle/ring, and outer feather ring handle/ring.
 */
export function hitTestRadialGradientHandle(
  pt: Point,
  grad: RadialGradientSpec | null,
  renderedScale: number
): RadialHandleTarget | null {
  if (!grad) return null;
  const invScale = 1 / Math.max(0.05, renderedScale);
  const hitR = HANDLE_HIT_RADIUS_CSS * invScale;

  if (Math.hypot(pt.x - grad.center.x, pt.y - grad.center.y) <= hitR) {
    return "center";
  }

  const radiusPin = getRadialRadiusHandlePoint(grad);
  if (Math.hypot(pt.x - radiusPin.x, pt.y - radiusPin.y) <= hitR) {
    return "radius";
  }

  const featherPin = getRadialFeatherHandlePoint(grad);
  if (Math.hypot(pt.x - featherPin.x, pt.y - featherPin.y) <= hitR) {
    return "feather";
  }

  const dist = Math.hypot(pt.x - grad.center.x, pt.y - grad.center.y);
  const innerR = Math.max(4, grad.radius);
  const outerR = innerR + Math.max(0, grad.feather);
  const ringTol = 8 * invScale;

  if (Math.abs(dist - innerR) <= ringTol) {
    return "radius";
  }
  if (grad.feather > 0 && Math.abs(dist - outerR) <= ringTol) {
    return "feather";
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
 * Draws the Radial Gradient on-canvas guide: center pin, solid inner radius circle,
 * dashed outer feather ring, and draggable radius & feather pins.
 */
export function drawRadialGradientOverlay(
  ctx: CanvasRenderingContext2D,
  grad: RadialGradientSpec,
  renderedScale: number
) {
  const invScale = 1 / Math.max(0.05, renderedScale);
  const innerR = Math.max(4, grad.radius);
  const outerR = innerR + Math.max(0, grad.feather);
  const pinR = Math.max(4.5, 6 * invScale);
  const pinStroke = Math.max(1.25, 1.8 * invScale);

  ctx.save();

  // Outer dashed feather ring
  if (outerR > innerR + 0.5) {
    ctx.beginPath();
    ctx.arc(grad.center.x, grad.center.y, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(11, 15, 21, 0.55)";
    ctx.lineWidth = Math.max(2, 2.6 * invScale);
    ctx.setLineDash([6 * invScale, 5 * invScale]);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(grad.center.x, grad.center.y, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.78)";
    ctx.lineWidth = Math.max(1, 1.35 * invScale);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Solid inner radius circle
  ctx.beginPath();
  ctx.arc(grad.center.x, grad.center.y, innerR, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(11, 15, 21, 0.7)";
  ctx.lineWidth = Math.max(2.5, 3 * invScale);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(grad.center.x, grad.center.y, innerR, 0, Math.PI * 2);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = Math.max(1.25, 1.5 * invScale);
  ctx.stroke();

  // Center pin
  drawPin(ctx, grad.center.x, grad.center.y, pinR, "#70dfb9", "#0b0f15", pinStroke);

  // Inner radius pin (right edge)
  const radiusPin = getRadialRadiusHandlePoint(grad);
  drawPin(ctx, radiusPin.x, radiusPin.y, pinR * 0.85, "#ffffff", "#0b0f15", pinStroke);

  // Outer feather pin (bottom edge)
  const featherPin = getRadialFeatherHandlePoint(grad);
  drawPin(ctx, featherPin.x, featherPin.y, pinR * 0.85, "#70dfb9", "#0b0f15", pinStroke);

  ctx.restore();
}
