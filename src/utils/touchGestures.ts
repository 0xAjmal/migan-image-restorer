import type { Point } from "../types/document";

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 6;
export const PINCH_CANCEL_THRESHOLD_MS = 300;
export const PINCH_CANCEL_MAX_POINTS = 6;

export interface PinchStartState {
  distance: number;
  midpoint: Point;
  zoom: number;
  pan: Point;
}

export interface TouchMetrics {
  distance: number;
  midpoint: Point;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(zoom.toFixed(3))));
}

/**
 * Computes the Euclidean distance between two touch points and their midpoint
 * relative to the stage center.
 */
export function getTouchMetrics(p1: Point, p2: Point, stageCenter: Point): TouchMetrics {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const distance = Math.hypot(dx, dy);
  const midpoint: Point = {
    x: (p1.x + p2.x) / 2 - stageCenter.x,
    y: (p1.y + p2.y) / 2 - stageCenter.y
  };
  return { distance, midpoint };
}

/**
 * Computes the next zoom and pan from a two-finger pinch/pan gesture so that
 * zooming stays anchored to the pinch midpoint while simultaneous midpoint
 * translation pans the canvas smoothly.
 */
export function computePinchTransform(
  start: PinchStartState,
  currentDistance: number,
  currentMidpoint: Point
): { zoom: number; pan: Point } {
  const scaleFactor = start.distance > 1 ? currentDistance / start.distance : 1;
  const nextZoom = clampZoom(start.zoom * scaleFactor);
  const ratio = nextZoom / start.zoom;

  return {
    zoom: nextZoom,
    pan: {
      x: Math.round(currentMidpoint.x - (start.midpoint.x - start.pan.x) * ratio),
      y: Math.round(currentMidpoint.y - (start.midpoint.y - start.pan.y) * ratio)
    }
  };
}

/**
 * Returns true if an in-progress single-finger stroke started recently enough
 * to be treated as an accidental stroke when a second touch pointer arrives.
 */
export function shouldCancelAccidentalStroke(elapsedMs: number, pointCount: number): boolean {
  return elapsedMs <= PINCH_CANCEL_THRESHOLD_MS && pointCount <= PINCH_CANCEL_MAX_POINTS;
}
