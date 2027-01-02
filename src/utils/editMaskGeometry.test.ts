import { describe, expect, it, vi } from "vitest";
import {
  drawRadialGradientOverlay,
  getRadialAxisHandlePoints,
  getRadialFeatherHandlePoint,
  getRadialRadiusHandlePoint,
  getRadialRotateHandlePoint,
  hitTestLinearGradientHandle,
  hitTestRadialGradientHandle,
  normalizeRotationDeg,
  resolveRadialGeometry,
  type LinearGradientSpec,
  type RadialGradientSpec
} from "./editMaskGeometry";

describe("editMaskGeometry hit testing", () => {
  it("hitTestLinearGradientHandle identifies start, end, midpoint move, and miss across zoom scales", () => {
    const grad: LinearGradientSpec = {
      start: { x: 200, y: 100 },
      end: { x: 200, y: 300 }
    };

    expect(hitTestLinearGradientHandle({ x: 202, y: 103 }, grad, 1)).toBe("start");
    expect(hitTestLinearGradientHandle({ x: 198, y: 297 }, grad, 1)).toBe("end");
    expect(hitTestLinearGradientHandle({ x: 200, y: 200 }, grad, 1)).toBe("move");
    expect(hitTestLinearGradientHandle({ x: 400, y: 200 }, grad, 1)).toBeNull();

    // At 0.5x zoom, hit radius in image pixels doubles (28 px)
    expect(hitTestLinearGradientHandle({ x: 222, y: 100 }, grad, 0.5)).toBe("start");
    expect(hitTestLinearGradientHandle({ x: 222, y: 100 }, grad, 2)).toBeNull();
  });

  it("hitTestRadialGradientHandle identifies center, cardinal axis pins, inner ring, feather pin/ring, rotate handle, and miss", () => {
    const grad: RadialGradientSpec = {
      center: { x: 300, y: 250 },
      radius: 80,
      feather: 40
    };

    expect(hitTestRadialGradientHandle({ x: 302, y: 249 }, grad, 1)).toBe("center");

    const radiusPin = getRadialRadiusHandlePoint(grad);
    expect(hitTestRadialGradientHandle(radiusPin, grad, 1)).toBe("axis-right");
    // Left cardinal axis pin
    expect(hitTestRadialGradientHandle({ x: 220, y: 250 }, grad, 1)).toBe("axis-left");
    // Top and bottom cardinal axis pins
    expect(hitTestRadialGradientHandle({ x: 300, y: 170 }, grad, 1)).toBe("axis-top");
    expect(hitTestRadialGradientHandle({ x: 300, y: 330 }, grad, 1)).toBe("axis-bottom");
    // Diagonal point on the inner ring (between cardinal pins)
    const diag = 80 * Math.SQRT1_2;
    expect(hitTestRadialGradientHandle({ x: 300 + diag, y: 250 + diag }, grad, 1)).toBe("radius");

    const featherPin = getRadialFeatherHandlePoint(grad);
    expect(hitTestRadialGradientHandle(featherPin, grad, 1)).toBe("feather");
    // Anywhere on the outer feather ring (top side)
    expect(hitTestRadialGradientHandle({ x: 300, y: 130 }, grad, 1)).toBe("feather");

    // Top rotation handle & exterior rotation band
    const rotatePin = getRadialRotateHandlePoint(grad, 1);
    expect(hitTestRadialGradientHandle(rotatePin, grad, 1)).toBe("rotate");
    expect(hitTestRadialGradientHandle({ x: 300 + 135, y: 250 }, grad, 1)).toBe("rotate");

    expect(hitTestRadialGradientHandle({ x: 500, y: 500 }, grad, 1)).toBeNull();
  });

  it("hitTestRadialGradientHandle transforms coordinates into the rotated elliptical frame across zoom scales", () => {
    const grad: RadialGradientSpec = {
      center: { x: 200, y: 200 },
      radius: 100,
      radiusX: 100,
      radiusY: 40,
      rotationDeg: 90,
      feather: 20
    };

    const axes = getRadialAxisHandlePoints(grad);
    // At +90 deg clockwise: local right (+100, 0) maps to (200, 300); local top (0, -40) maps to (240, 200)
    expect(axes.right.x).toBeCloseTo(200, 5);
    expect(axes.right.y).toBeCloseTo(300, 5);
    expect(axes.top.x).toBeCloseTo(240, 5);
    expect(axes.top.y).toBeCloseTo(200, 5);

    expect(hitTestRadialGradientHandle(axes.top, grad, 1)).toBe("axis-top");
    expect(hitTestRadialGradientHandle(axes.right, grad, 1)).toBe("axis-right");
    expect(hitTestRadialGradientHandle(axes.bottom, grad, 1)).toBe("axis-bottom");
    expect(hitTestRadialGradientHandle(axes.left, grad, 1)).toBe("axis-left");

    const featherPin = getRadialFeatherHandlePoint(grad);
    // Local bottom outer (0, 60) rotated +90 deg -> (140, 200)
    expect(featherPin.x).toBeCloseTo(140, 5);
    expect(featherPin.y).toBeCloseTo(200, 5);
    expect(hitTestRadialGradientHandle(featherPin, grad, 1)).toBe("feather");

    const rotatePin = getRadialRotateHandlePoint(grad, 1);
    // Local top outer + stem (0, -82) rotated +90 deg -> (282, 200)
    expect(rotatePin.x).toBeCloseTo(282, 5);
    expect(rotatePin.y).toBeCloseTo(200, 5);
    expect(hitTestRadialGradientHandle(rotatePin, grad, 1)).toBe("rotate");

    // At 0.5x zoom, hit tolerance doubles so a point 20px off the axis pin still hits
    expect(hitTestRadialGradientHandle({ x: axes.right.x + 20, y: axes.right.y }, grad, 0.5)).toBe("axis-right");
    expect(hitTestRadialGradientHandle({ x: axes.right.x + 20, y: axes.right.y }, grad, 2)).toBeNull();
  });

  it("normalizeRotationDeg and resolveRadialGeometry enforce (-180, 180] normalization and minimum radius 4", () => {
    expect(normalizeRotationDeg(0)).toBe(0);
    expect(normalizeRotationDeg(-0)).toBe(0);
    expect(normalizeRotationDeg(180)).toBe(180);
    expect(normalizeRotationDeg(-180)).toBe(180);
    expect(normalizeRotationDeg(270)).toBe(-90);
    expect(normalizeRotationDeg(-270)).toBe(90);

    const resolved = resolveRadialGeometry({
      radius: 1,
      radiusX: 2,
      radiusY: 0,
      rotationDeg: -375,
      feather: -5
    });
    expect(resolved.rx).toBe(4);
    expect(resolved.ry).toBe(4);
    expect(resolved.feather).toBe(0);
    expect(resolved.rotationDeg).toBe(-15);
  });

  it("drawRadialGradientOverlay renders rotated inner and outer ellipses and all 7 direct-manipulation pins", () => {
    const ellipseSpy = vi.fn();
    const arcSpy = vi.fn();
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      ellipse: ellipseSpy,
      arc: arcSpy,
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1
    } as unknown as CanvasRenderingContext2D;

    const grad: RadialGradientSpec = {
      center: { x: 150, y: 120 },
      radius: 80,
      radiusX: 80,
      radiusY: 40,
      rotationDeg: -14,
      feather: 32
    };

    drawRadialGradientOverlay(mockCtx, grad, 1);

    // 2 strokes for outer dashed ellipse + 2 strokes for solid inner ellipse = 4 ctx.ellipse calls
    expect(ellipseSpy).toHaveBeenCalledTimes(4);
    const expectedRad = (-14 * Math.PI) / 180;
    expect(ellipseSpy).toHaveBeenCalledWith(150, 120, 112, 72, expectedRad, 0, Math.PI * 2);
    expect(ellipseSpy).toHaveBeenCalledWith(150, 120, 80, 40, expectedRad, 0, Math.PI * 2);

    // 2 curved rotate arc strokes + 7 pin circles (center + 4 cardinal + feather + rotate) = 9 ctx.arc calls
    expect(arcSpy).toHaveBeenCalledTimes(9);
  });
});
