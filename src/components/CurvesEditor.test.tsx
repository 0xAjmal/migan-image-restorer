import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  buildCurveLut,
  createDefaultCurves,
  type CurvePoint,
  type CurvesAdjustment
} from "../utils/imageOps";
import {
  clampCurveCoordinate,
  CurvesEditor,
  findCurveInsertPoint,
  getCurvePointBounds,
  parseCurveCoordinateInput,
  resolveCurveCoordinateCommit
} from "./CurvesEditor";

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

  it("renders labeled Input and Output number inputs with dynamic min, max, and value attributes", () => {
    const html = renderToStaticMarkup(
      <CurvesEditor
        data={null}
        curves={{
          ...createDefaultCurves(),
          rgb: [
            { x: 0, y: 12 },
            { x: 64, y: 50 },
            { x: 255, y: 255 }
          ]
        }}
        activeChannel="rgb"
        onChannelChange={() => {}}
        onCurvesChange={() => {}}
      />
    );

    const inputLabelMatch = html.match(
      /<label\b[^>]*class="curves-num-field"[^>]*><span>Input<\/span>(<input\b[^>]*>)<\/label>/
    );
    expect(inputLabelMatch).not.toBeNull();
    expect(inputLabelMatch![1]).toContain('type="number"');
    expect(inputLabelMatch![1]).toContain('min="0"');
    expect(inputLabelMatch![1]).toContain('max="62"');
    expect(inputLabelMatch![1]).toContain('value="0"');

    const outputLabelMatch = html.match(
      /<label\b[^>]*class="curves-num-field"[^>]*><span>Output<\/span>(<input\b[^>]*>)<\/label>/
    );
    expect(outputLabelMatch).not.toBeNull();
    expect(outputLabelMatch![1]).toContain('type="number"');
    expect(outputLabelMatch![1]).toContain('min="0"');
    expect(outputLabelMatch![1]).toContain('max="255"');
    expect(outputLabelMatch![1]).toContain('value="12"');
  });
});

describe("Curves coordinate bounds and numeric parsing helpers", () => {
  it("computes neighbor-clamped Input bounds and fixed 0-255 Output bounds", () => {
    const points: CurvePoint[] = [
      { x: 0, y: 0 },
      { x: 64, y: 50 },
      { x: 192, y: 206 },
      { x: 255, y: 255 }
    ];

    expect(getCurvePointBounds(points, 0)).toEqual({
      minX: 0,
      maxX: 62,
      minY: 0,
      maxY: 255
    });
    expect(getCurvePointBounds(points, 1)).toEqual({
      minX: 2,
      maxX: 190,
      minY: 0,
      maxY: 255
    });
    expect(getCurvePointBounds(points, 2)).toEqual({
      minX: 66,
      maxX: 253,
      minY: 0,
      maxY: 255
    });
    expect(getCurvePointBounds(points, 3)).toEqual({
      minX: 194,
      maxX: 255,
      minY: 0,
      maxY: 255
    });
  });

  it("handles tightly spaced endpoints without inverting minX/maxX", () => {
    const points: CurvePoint[] = [
      { x: 0, y: 0 },
      { x: 1, y: 10 },
      { x: 255, y: 255 }
    ];
    expect(getCurvePointBounds(points, 0)).toEqual({
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 255
    });
  });

  it("parses valid numeric inputs and rejects empty or non-numeric strings", () => {
    expect(parseCurveCoordinateInput("0")).toBe(0);
    expect(parseCurveCoordinateInput(" 128 ")).toBe(128);
    expect(parseCurveCoordinateInput("64.4")).toBe(64.4);
    expect(parseCurveCoordinateInput("-10")).toBe(-10);
    expect(parseCurveCoordinateInput("")).toBeNull();
    expect(parseCurveCoordinateInput("   ")).toBeNull();
    expect(parseCurveCoordinateInput("abc")).toBeNull();
    expect(parseCurveCoordinateInput("12px")).toBeNull();
    expect(parseCurveCoordinateInput("1e2")).toBeNull();
  });

  it("clamps and rounds coordinates within bounds", () => {
    expect(clampCurveCoordinate(127.6, 0, 255)).toBe(128);
    expect(clampCurveCoordinate(-5, 2, 190)).toBe(2);
    expect(clampCurveCoordinate(300, 2, 190)).toBe(190);
  });

  it("resolves commits by clamping out-of-range values and reverting invalid input", () => {
    expect(resolveCurveCoordinateCommit("100", 2, 190, 64)).toEqual({
      value: 100,
      changed: true
    });
    expect(resolveCurveCoordinateCommit("1", 2, 190, 64)).toEqual({
      value: 2,
      changed: true
    });
    expect(resolveCurveCoordinateCommit("250", 2, 190, 64)).toEqual({
      value: 190,
      changed: true
    });
    expect(resolveCurveCoordinateCommit("64", 2, 190, 64)).toEqual({
      value: 64,
      changed: false
    });
    expect(resolveCurveCoordinateCommit("", 2, 190, 64)).toEqual({
      value: 64,
      changed: false
    });
    expect(resolveCurveCoordinateCommit("not-a-number", 2, 190, 64)).toEqual({
      value: 64,
      changed: false
    });
  });
});
