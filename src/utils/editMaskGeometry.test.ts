import { describe, expect, it } from "vitest";
import {
  getRadialFeatherHandlePoint,
  getRadialRadiusHandlePoint,
  hitTestLinearGradientHandle,
  hitTestRadialGradientHandle,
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

  it("hitTestRadialGradientHandle identifies center, radius pin/ring, feather pin/ring, and miss", () => {
    const grad: RadialGradientSpec = {
      center: { x: 300, y: 250 },
      radius: 80,
      feather: 40
    };

    expect(hitTestRadialGradientHandle({ x: 302, y: 249 }, grad, 1)).toBe("center");

    const radiusPin = getRadialRadiusHandlePoint(grad);
    expect(hitTestRadialGradientHandle(radiusPin, grad, 1)).toBe("radius");
    // Anywhere on the inner radius ring (left side)
    expect(hitTestRadialGradientHandle({ x: 220, y: 250 }, grad, 1)).toBe("radius");

    const featherPin = getRadialFeatherHandlePoint(grad);
    expect(hitTestRadialGradientHandle(featherPin, grad, 1)).toBe("feather");
    // Anywhere on the outer feather ring (top side)
    expect(hitTestRadialGradientHandle({ x: 300, y: 130 }, grad, 1)).toBe("feather");

    expect(hitTestRadialGradientHandle({ x: 500, y: 500 }, grad, 1)).toBeNull();
  });
});
