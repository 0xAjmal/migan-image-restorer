import { describe, expect, it } from "vitest";
import {
  clampZoom,
  computePinchTransform,
  getTouchMetrics,
  MAX_ZOOM,
  MIN_ZOOM,
  PINCH_CANCEL_MAX_POINTS,
  PINCH_CANCEL_THRESHOLD_MS,
  shouldCancelAccidentalStroke
} from "./touchGestures";

describe("touchGestures", () => {
  it("computes distance and stage-centered midpoint between two touch points", () => {
    const metrics = getTouchMetrics(
      { x: 100, y: 200 },
      { x: 200, y: 200 },
      { x: 150, y: 150 }
    );
    expect(metrics.distance).toBe(100);
    expect(metrics.midpoint).toEqual({ x: 0, y: 50 });
  });

  it("clamps zoom between 25% and 600%", () => {
    expect(clampZoom(0.05)).toBe(MIN_ZOOM);
    expect(clampZoom(12)).toBe(MAX_ZOOM);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it("zooms around a stationary pinch midpoint", () => {
    const result = computePinchTransform(
      {
        distance: 100,
        midpoint: { x: 40, y: -20 },
        zoom: 1,
        pan: { x: 0, y: 0 }
      },
      200,
      { x: 40, y: -20 }
    );

    expect(result.zoom).toBe(2);
    // Point at (40, -20) stays pinned under the midpoint when zoom doubles
    expect(result.pan).toEqual({ x: -40, y: 20 });
  });

  it("pans smoothly with two fingers when pinch distance is unchanged", () => {
    const result = computePinchTransform(
      {
        distance: 120,
        midpoint: { x: 10, y: 10 },
        zoom: 2,
        pan: { x: 30, y: -15 }
      },
      120,
      { x: 45, y: -10 }
    );

    expect(result.zoom).toBe(2);
    expect(result.pan).toEqual({ x: 65, y: -35 });
  });

  it("handles simultaneous pinch zoom and two-finger pan without drift", () => {
    const result = computePinchTransform(
      {
        distance: 100,
        midpoint: { x: 20, y: 10 },
        zoom: 1,
        pan: { x: 0, y: 0 }
      },
      150,
      { x: 50, y: 25 }
    );

    expect(result.zoom).toBe(1.5);
    // x: 50 - (20 - 0) * 1.5 = 20, y: 25 - (10 - 0) * 1.5 = 10
    expect(result.pan).toEqual({ x: 20, y: 10 });
  });

  it("guards against zero initial distance without dividing by zero", () => {
    const result = computePinchTransform(
      {
        distance: 0,
        midpoint: { x: 0, y: 0 },
        zoom: 1.5,
        pan: { x: 10, y: 20 }
      },
      100,
      { x: 15, y: 25 }
    );

    expect(result.zoom).toBe(1.5);
    expect(result.pan).toEqual({ x: 25, y: 45 });
  });

  it("cancels accidental strokes only within the time and point threshold", () => {
    expect(shouldCancelAccidentalStroke(50, 1)).toBe(true);
    expect(shouldCancelAccidentalStroke(PINCH_CANCEL_THRESHOLD_MS, PINCH_CANCEL_MAX_POINTS)).toBe(true);
    expect(shouldCancelAccidentalStroke(PINCH_CANCEL_THRESHOLD_MS + 1, 1)).toBe(false);
    expect(shouldCancelAccidentalStroke(100, PINCH_CANCEL_MAX_POINTS + 1)).toBe(false);
  });
});
