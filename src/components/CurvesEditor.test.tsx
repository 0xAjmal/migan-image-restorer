import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildCurveLut,
  createDefaultCurves,
  type CurvePoint,
  type CurvesAdjustment
} from "../utils/imageOps";
import { CurvesEditor, findCurveInsertPoint } from "./CurvesEditor";

describe("findCurveInsertPoint", () => {
  it("inserts at the midpoint of the default linear curve", () => {
    const points: CurvePoint[] = [
      { x: 0, y: 0 },
      { x: 255, y: 255 }
    ];
    expect(findCurveInsertPoint(points, 0)).toEqual({ x: 128, y: 128 });
    expect(findCurveInsertPoint(points, 1)).toEqual({ x: 128, y: 128 });
  });

  it("preserves the existing spline by sampling buildCurveLut at midX", () => {
    const points: CurvePoint[] = [
      { x: 0, y: 0 },
      { x: 64, y: 110 },
      { x: 255, y: 255 }
    ];
    const inserted = findCurveInsertPoint(points, 1);
    const lut = buildCurveLut(points);
    const expectedX = Math.round((64 + 255) / 2);
    expect(inserted).toEqual({ x: expectedX, y: lut[expectedX] });
  });

  it("prefers the segment after selectedIdx, then before, then the widest remaining segment", () => {
    const points: CurvePoint[] = [
      { x: 0, y: 0 },
      { x: 20, y: 20 },
      { x: 23, y: 23 },
      { x: 26, y: 26 },
      { x: 100, y: 100 },
      { x: 255, y: 255 }
    ];

    // Segment after idx 0 (0..20) has gap 20 >= 4 -> chosen first
    expect(findCurveInsertPoint(points, 0)).toEqual({ x: 10, y: 10 });

    // At idx 1, segment after (20..23, gap 3) is too narrow -> falls back to segment before (0..20)
    expect(findCurveInsertPoint(points, 1)).toEqual({ x: 10, y: 10 });

    // At idx 2, both adjacent segments (20..23 and 23..26) have gap 3 -> falls back to widest remaining (100..255)
    expect(findCurveInsertPoint(points, 2)).toEqual({ x: 178, y: 178 });

    // At the last knot (idx 5), there is no segment after -> falls back to segment before (100..255)
    expect(findCurveInsertPoint(points, 5)).toEqual({ x: 178, y: 178 });
  });

  it("returns null when the curve already has 16 points", () => {
    const points: CurvePoint[] = Array.from({ length: 16 }, (_, i) => ({
      x: i * 17,
      y: i * 17
    }));
    expect(findCurveInsertPoint(points, 0)).toBeNull();
  });

  it("returns null when no segment has a gap of at least 4 units", () => {
    const points: CurvePoint[] = [
      { x: 10, y: 10 },
      { x: 13, y: 13 },
      { x: 15, y: 15 },
      { x: 18, y: 18 }
    ];
    expect(findCurveInsertPoint(points, 0)).toBeNull();
    expect(findCurveInsertPoint(points, 1)).toBeNull();
  });
});

describe("CurvesEditor markup and accessibility", () => {
  it("renders an enabled Add point button before the SVG, updated aria-label, and focusable slider knots", () => {
    const html = renderToStaticMarkup(
      <CurvesEditor
        data={null}
        curves={createDefaultCurves()}
        activeChannel="rgb"
        onChannelChange={() => {}}
        onCurvesChange={() => {}}
      />
    );

    const addButtonMatch = html.match(/<button\b[^>]*>Add point<\/button>/);
    expect(addButtonMatch).not.toBeNull();
    expect(addButtonMatch![0]).toContain('type="button"');
    expect(addButtonMatch![0]).toContain('class="link-btn"');
    expect(addButtonMatch![0]).not.toContain("disabled");

    const addButtonIndex = html.indexOf(addButtonMatch![0]);
    const svgIndex = html.indexOf("<svg");
    expect(addButtonIndex).toBeGreaterThan(-1);
    expect(svgIndex).toBeGreaterThan(addButtonIndex);

    const svgTagMatch = html.match(/<svg\b[^>]*>/);
    expect(svgTagMatch).not.toBeNull();
    expect(svgTagMatch![0]).toContain("Add point");
    expect(svgTagMatch![0]).toContain("Enter");
    expect(svgTagMatch![0]).toContain("arrow keys");
    expect(svgTagMatch![0]).toContain("Delete");

    const knotMatches = html.match(/<g\b[^>]*data-curve-knot="true"[^>]*>/g) ?? [];
    expect(knotMatches).toHaveLength(2);
    for (const knot of knotMatches) {
      expect(knot).toContain('tabindex="0"');
      expect(knot).toContain('role="slider"');
    }
  });

  it("disables the Add point button when 16 points are present", () => {
    const maxPoints: CurvePoint[] = Array.from({ length: 16 }, (_, i) => ({
      x: i * 17,
      y: i * 17
    }));
    const curves: CurvesAdjustment = {
      ...createDefaultCurves(),
      rgb: maxPoints
    };

    const html = renderToStaticMarkup(
      <CurvesEditor
        data={null}
        curves={curves}
        activeChannel="rgb"
        onChannelChange={() => {}}
        onCurvesChange={() => {}}
      />
    );

    const addButtonMatch = html.match(/<button\b[^>]*>Add point<\/button>/);
    expect(addButtonMatch).not.toBeNull();
    expect(addButtonMatch![0]).toContain("disabled");
  });
});
