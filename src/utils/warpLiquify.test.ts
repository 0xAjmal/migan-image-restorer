import { describe, expect, it } from "vitest";
import {
  applyLiquifyBrushStamp,
  buildMeshInverseField,
  createDefaultMeshPoints,
  createLiquifyField,
  createPresetMeshPoints,
  evaluateBicubicMesh,
  hitTestMeshHandle,
  isLiquifyFieldModified,
  isMeshModified,
  resampleMeshPoints,
  resetLiquifyField,
  sampleMeshCurvePath,
  warpFieldRgba
} from "./warpLiquify";

function makeGradientRgba(width: number, height: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4;
      buf[off] = Math.round((x / Math.max(1, width - 1)) * 255);
      buf[off + 1] = Math.round((y / Math.max(1, height - 1)) * 255);
      buf[off + 2] = ((x * 7 + y * 13) & 255);
      buf[off + 3] = 255;
    }
  }
  return buf;
}

describe("warpLiquify mesh utilities", () => {
  it("creates identity grids for 3x3, 4x4, and 5x5 and detects modifications", () => {
    for (const gridSize of [3, 4, 5] as const) {
      const pts = createDefaultMeshPoints(gridSize);
      expect(pts).toHaveLength((gridSize + 1) * (gridSize + 1));
      expect(isMeshModified(pts, gridSize)).toBe(false);

      const modified = pts.slice();
      modified[Math.floor(pts.length / 2)] = { x: 0.52, y: 0.44 };
      expect(isMeshModified(modified, gridSize)).toBe(true);
    }
  });

  it("interpolates every control point exactly and produces curved non-linear deformation", () => {
    const gridSize = 4;
    const pts = createDefaultMeshPoints(gridSize);
    const n = gridSize + 1;
    // Pull upper-center interior node upward
    const targetIdx = 1 * n + 2;
    pts[targetIdx] = { x: 0.5, y: 0.12 };

    // Must pass directly through the moved control point
    const atNode = evaluateBicubicMesh(pts, gridSize, 0.5, 0.25);
    expect(atNode.x).toBeCloseTo(0.5, 5);
    expect(atNode.y).toBeCloseTo(0.12, 5);

    // Midpoint between (0.25, 0.25) and (0.5, 0.12) on row 1 should bow smoothly, not form a sharp kink
    const mid = evaluateBicubicMesh(pts, gridSize, 0.375, 0.25);
    expect(mid.y).toBeLessThan(0.25);
    expect(mid.y).toBeGreaterThan(0.12);

    // Arch & Bulge presets produce modified curved grids
    const arch = createPresetMeshPoints(4, "arch");
    expect(isMeshModified(arch, 4)).toBe(true);
    expect(arch[2 * n + 2].y).toBeLessThan(0.5);

    const bulge = createPresetMeshPoints(4, "bulge");
    expect(isMeshModified(bulge, 4)).toBe(true);
    // Interior off-center node moves outward from (0.5, 0.5)
    expect(bulge[1 * n + 1].x).toBeLessThan(0.25);
    expect(bulge[1 * n + 1].y).toBeLessThan(0.25);
  });

  it("resamples curved grids smoothly between 3x3, 4x4, and 5x5", () => {
    const arch4 = createPresetMeshPoints(4, "arch");
    const arch5 = resampleMeshPoints(arch4, 4, 5);
    expect(arch5).toHaveLength(36);
    expect(isMeshModified(arch5, 5)).toBe(true);
    const center4 = evaluateBicubicMesh(arch4, 4, 0.5, 0.5);
    const center5 = evaluateBicubicMesh(arch5, 5, 0.5, 0.5);
    expect(center5.y).toBeCloseTo(center4.y, 2);
  });

  it("hit-tests interior and border mesh handles and samples curve paths", () => {
    const pts = createDefaultMeshPoints(4);
    const hitCenter = hitTestMeshHandle({ x: 200, y: 150 }, pts, 400, 300, 1);
    expect(hitCenter).toBe(12); // row 2, col 2 in 5x5 points
    const hitCorner = hitTestMeshHandle({ x: 1, y: 1 }, pts, 400, 300, 1);
    expect(hitCorner).toBe(0);
    const miss = hitTestMeshHandle({ x: 50, y: 50 }, pts, 400, 300, 1);
    expect(miss).toBe(-1);

    const path = sampleMeshCurvePath(pts, 4, "row", 2, 16);
    expect(path).toHaveLength(17);
    expect(path[0]).toEqual({ x: 0, y: 0.5 });
    expect(path[16]).toEqual({ x: 1, y: 0.5 });
  });

  it("inverts a curved mesh warp accurately via buildMeshInverseField", () => {
    const arch = createPresetMeshPoints(4, "arch");
    const inv = buildMeshInverseField(arch, 4, 64, 64, 48);
    // At destination (0.5, archY), inverse field should map back near source (0.5, 0.5)
    const fwdCenter = evaluateBicubicMesh(arch, 4, 0.5, 0.5);
    const gx = Math.round(fwdCenter.x * (inv.width - 1));
    const gy = Math.round(fwdCenter.y * (inv.height - 1));
    const off = (gy * inv.width + gx) * 2;
    const su = gx / (inv.width - 1) + inv.data[off];
    const sv = gy / (inv.height - 1) + inv.data[off + 1];
    expect(su).toBeCloseTo(0.5, 1);
    expect(sv).toBeCloseTo(0.5, 1);
  });
});

describe("warpLiquify brushes and RGBA resampling", () => {
  it("applies Push, Bloat, Pucker, and restores displaced pixels toward zero with Reconstruct", () => {
    const field = createLiquifyField(200, 200, 64);
    expect(isLiquifyFieldModified(field)).toBe(false);

    // Push rightward at center
    const pushed = applyLiquifyBrushStamp(field, {
      brush: "push",
      centerX: 0.5,
      centerY: 0.5,
      deltaX: 0.08,
      deltaY: 0,
      radiusPx: 45,
      imageWidth: 200,
      imageHeight: 200,
      strength: 80,
      density: 60
    });
    expect(pushed).toBe(true);
    expect(isLiquifyFieldModified(field)).toBe(true);

    const cx = Math.round(0.5 * (field.width - 1));
    const cy = Math.round(0.5 * (field.height - 1));
    const centerOff = (cy * field.width + cx) * 2;
    // Pushing right means inverse offset dx < 0 (samples from left)
    expect(field.data[centerOff]).toBeLessThan(-0.01);

    // Reconstruct pulls displaced pixels back toward zero
    const beforeMag = Math.abs(field.data[centerOff]);
    for (let i = 0; i < 6; i++) {
      applyLiquifyBrushStamp(field, {
        brush: "reconstruct",
        centerX: 0.5,
        centerY: 0.5,
        deltaX: 0,
        deltaY: 0,
        radiusPx: 45,
        imageWidth: 200,
        imageHeight: 200,
        strength: 90,
        density: 80
      });
    }
    expect(Math.abs(field.data[centerOff])).toBeLessThan(beforeMag * 0.25);

    // Bloat vs Pucker move pixels in opposite radial directions
    resetLiquifyField(field);
    applyLiquifyBrushStamp(field, {
      brush: "bloat",
      centerX: 0.5,
      centerY: 0.5,
      deltaX: 0,
      deltaY: 0,
      radiusPx: 50,
      imageWidth: 200,
      imageHeight: 200,
      strength: 80,
      density: 50
    });
    const probeX = Math.round(0.6 * (field.width - 1));
    const probeOff = (cy * field.width + probeX) * 2;
    // Bloat expands outward: point to the right of center samples closer to center (dx < 0)
    expect(field.data[probeOff]).toBeLessThan(0);

    resetLiquifyField(field);
    applyLiquifyBrushStamp(field, {
      brush: "pucker",
      centerX: 0.5,
      centerY: 0.5,
      deltaX: 0,
      deltaY: 0,
      radiusPx: 50,
      imageWidth: 200,
      imageHeight: 200,
      strength: 80,
      density: 50
    });
    // Pucker pinches inward: point to the right of center samples farther right (dx > 0)
    expect(field.data[probeOff]).toBeGreaterThan(0);
  });

  it("resamples combined Mesh Warp + Liquify and cleanly reuses outBuffer", () => {
    const w = 48;
    const h = 36;
    const src = makeGradientRgba(w, h);

    // Identity passthrough
    const identity = warpFieldRgba(src, w, h, w, h, {
      mesh: { gridSize: 4, points: createDefaultMeshPoints(4) },
      liquify: createLiquifyField(w, h, 32)
    });
    expect(identity).toEqual(src);

    // Combined Arch mesh + Bloat liquify
    const arch = createPresetMeshPoints(4, "arch");
    const liq = createLiquifyField(w, h, 32);
    applyLiquifyBrushStamp(liq, {
      brush: "bloat",
      centerX: 0.5,
      centerY: 0.5,
      deltaX: 0,
      deltaY: 0,
      radiusPx: 14,
      imageWidth: w,
      imageHeight: h,
      strength: 75,
      density: 50
    });

    const combined = warpFieldRgba(src, w, h, w, h, {
      mesh: { gridSize: 4, points: arch },
      liquify: liq
    });
    expect(combined).not.toEqual(src);

    // Reusable buffer filled with garbage produces identical output without stale pixels
    const dirty = new Uint8ClampedArray(w * h * 4);
    dirty.fill(222);
    const reused = warpFieldRgba(
      src,
      w,
      h,
      w,
      h,
      {
        mesh: { gridSize: 4, points: arch },
        liquify: liq
      },
      dirty
    );
    expect(reused).toBe(dirty);
    expect(reused).toEqual(combined);
  });
});
