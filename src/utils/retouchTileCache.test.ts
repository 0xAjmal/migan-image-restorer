import { describe, expect, it } from "vitest";
import {
  applyCloneDab,
  applyCloneDabToTileCache,
  applyCloneStrokeSegment,
  applyCloneStrokeSegmentToTileCache
} from "./compositing";
import {
  computeHealRoi,
  extractHealRoiBuffers,
  extractHealRoiBuffersFromTileCache,
  HEAL_BOUNDARY_RING_PX,
  poissonHealRoi
} from "./healing";
import {
  applyDabToTileCache,
  applyStrokeSegmentToTileCache,
  createBufferTileReader,
  RETOUCH_TILE_SIZE,
  RetouchTileCache,
  type TilePixelReader
} from "./retouchTileCache";

function makeDeterministicRgba(w: number, h: number, seed = 17): Uint8ClampedArray<ArrayBuffer> {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      buf[off] = (x * 7 + y * 13 + seed) & 255;
      buf[off + 1] = (x * 11 + y * 5 + seed * 3) & 255;
      buf[off + 2] = (x * 3 + y * 17 + seed * 7) & 255;
      // Include a mix of opaque, semi-transparent, and fully transparent pixels
      const mod = (x * 19 + y * 23 + seed) % 29;
      buf[off + 3] = mod === 0 ? 0 : mod === 1 ? 128 : 255;
    }
  }
  return buf;
}

describe("RetouchTileCache", () => {
  it("initializes with zero upfront pixel allocations and reads each pre-stroke tile at most once", () => {
    const w = 300;
    const h = 270;
    const base = makeDeterministicRgba(w, h, 42);
    const baseReader = createBufferTileReader(base, w, h);
    const readCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const trackingReader: TilePixelReader = {
      readRect(x, y, rw, rh) {
        readCalls.push({ x, y, w: rw, h: rh });
        return baseReader.readRect(x, y, rw, rh);
      }
    };

    const cache = new RetouchTileCache(w, h, trackingReader);
    expect(cache.preStrokeTileCount).toBe(0);
    expect(cache.workingTileCount).toBe(0);
    expect(cache.maskTileCount).toBe(0);
    expect(cache.allocatedBytes).toBe(0);
    expect(readCalls).toHaveLength(0);

    // Paint multiple overlapping dabs across the same tile seam
    for (let i = 0; i < 4; i++) {
      applyCloneDabToTileCache(cache, {
        dstX: 128 + i * 2,
        dstY: 128 + i * 2,
        srcX: 40 + i * 2,
        srcY: 40 + i * 2,
        radius: 16,
        hardness: 50,
        opacity: 75
      });
    }

    // Every readRect call must be bounded to <= 128x128 (never full canvas)
    expect(readCalls.length).toBeGreaterThan(0);
    const seenKeys = new Set<string>();
    for (const call of readCalls) {
      expect(call.w).toBeLessThanOrEqual(RETOUCH_TILE_SIZE);
      expect(call.h).toBeLessThanOrEqual(RETOUCH_TILE_SIZE);
      expect(call.w < w || call.h < h).toBe(true);
      const key = `${call.x},${call.y},${call.w},${call.h}`;
      // Each pre-stroke tile is populated at most once
      expect(seenKeys.has(key)).toBe(false);
      seenKeys.add(key);
    }
    expect(readCalls.length).toBe(cache.preStrokeTileCount);
  });

  it("matches full-canvas applyCloneDab and applyCloneStrokeSegment bit-for-bit across tile seams, edges, transparency, and overlapping semi-transparent strokes", () => {
    // Non-multiple-of-128 dimensions to exercise partial edge tiles
    const w = 310;
    const h = 275;
    const preStroke = makeDeterministicRgba(w, h, 99);

    // Reference full-canvas buffers
    const refWorking = new Uint8ClampedArray(preStroke);
    const refMask = new Uint8Array(w * h);

    // Sparse tile-backed cache
    const cache = new RetouchTileCache(w, h, createBufferTileReader(preStroke, w, h));

    // 1. Initial dab straddling the (128, 128) tile intersection with semi-transparent opacity
    const offsetX = -63;
    const offsetY = -47;
    const refDirty1 = applyCloneDab(preStroke, refWorking, {
      width: w,
      height: h,
      dstX: 127.4,
      dstY: 128.6,
      srcX: 127.4 + offsetX,
      srcY: 128.6 + offsetY,
      radius: 18,
      hardness: 40,
      opacity: 65,
      maskAlpha: refMask,
      baseRgba: preStroke
    });
    const tileDirty1 = applyCloneDabToTileCache(cache, {
      dstX: 127.4,
      dstY: 128.6,
      srcX: 127.4 + offsetX,
      srcY: 128.6 + offsetY,
      radius: 18,
      hardness: 40,
      opacity: 65
    });
    expect(tileDirty1).toEqual(refDirty1);

    // 2. Overlapping semi-transparent stroke crossing multiple tile seams to the right/bottom edge
    const refDirty2 = applyCloneStrokeSegment(
      preStroke,
      refWorking,
      w,
      h,
      127.4,
      128.6,
      305.2,
      271.8,
      offsetX,
      offsetY,
      36,
      40,
      65,
      refMask,
      preStroke
    );
    const tileDirty2 = applyCloneStrokeSegmentToTileCache(
      cache,
      127.4,
      128.6,
      305.2,
      271.8,
      offsetX,
      offsetY,
      36,
      40,
      65
    );
    expect(tileDirty2).toEqual(refDirty2);

    // 3. Backtrack over already-painted pixels with higher opacity to verify monotonic maskAlpha capping
    //    and strict pre-stroke source sampling (source overlaps previously painted destination).
    const refDirty3 = applyCloneStrokeSegment(
      preStroke,
      refWorking,
      w,
      h,
      200,
      180,
      120,
      120,
      offsetX,
      offsetY,
      28,
      70,
      85,
      refMask,
      preStroke
    );
    const tileDirty3 = applyCloneStrokeSegmentToTileCache(
      cache,
      200,
      180,
      120,
      120,
      offsetX,
      offsetY,
      28,
      70,
      85
    );
    expect(tileDirty3).toEqual(refDirty3);

    // 4. Stroke near top-left edge where shifted source goes out of bounds
    const refDirty4 = applyCloneDab(preStroke, refWorking, {
      width: w,
      height: h,
      dstX: 40,
      dstY: 30,
      srcX: 40 + offsetX,
      srcY: 30 + offsetY,
      radius: 25,
      hardness: 80,
      opacity: 100,
      maskAlpha: refMask,
      baseRgba: preStroke
    });
    const tileDirty4 = applyCloneDabToTileCache(cache, {
      dstX: 40,
      dstY: 30,
      srcX: 40 + offsetX,
      srcY: 30 + offsetY,
      radius: 25,
      hardness: 80,
      opacity: 100
    });
    expect(tileDirty4).toEqual(refDirty4);

    // Verify full image readWorkingRect matches refWorking bit-for-bit
    const actualFull = cache.readWorkingRect({ x: 0, y: 0, w, h });
    expect(actualFull).toEqual(refWorking);
  });

  it("matches full-canvas extractHealRoiBuffers and poissonHealRoi bit-for-bit including untouched boundary-ring tiles", () => {
    const w = 300;
    const h = 280;
    const preStroke = makeDeterministicRgba(w, h, 123);

    // Paint a dab right next to a tile boundary (x=124, y=124, r=10) so the 16 px boundary ring
    // expands into untouched neighboring tiles.
    const offsetX = -50;
    const offsetY = 35;

    const refWorking = new Uint8ClampedArray(preStroke);
    const refMask = new Uint8Array(w * h);
    const refDirty = applyCloneDab(preStroke, refWorking, {
      width: w,
      height: h,
      dstX: 124,
      dstY: 124,
      srcX: 124 + offsetX,
      srcY: 124 + offsetY,
      radius: 10,
      hardness: 60,
      opacity: 90,
      maskAlpha: refMask,
      baseRgba: preStroke
    });

    const cache = new RetouchTileCache(w, h, createBufferTileReader(preStroke, w, h));
    const tileDirty = applyCloneDabToTileCache(cache, {
      dstX: 124,
      dstY: 124,
      srcX: 124 + offsetX,
      srcY: 124 + offsetY,
      radius: 10,
      hardness: 60,
      opacity: 90
    });
    expect(tileDirty).toEqual(refDirty);
    expect(tileDirty).not.toBeNull();

    const roi = computeHealRoi(tileDirty!, w, h, HEAL_BOUNDARY_RING_PX);
    expect(roi).not.toBeNull();

    const refBuffers = extractHealRoiBuffers(preStroke, w, h, refMask, roi!, offsetX, offsetY);
    const tileBuffers = extractHealRoiBuffersFromTileCache(cache, roi!, offsetX, offsetY);

    expect(tileBuffers.targetRgba).toEqual(refBuffers.targetRgba);
    expect(tileBuffers.sourceRgba).toEqual(refBuffers.sourceRgba);
    expect(tileBuffers.maskAlpha).toEqual(refBuffers.maskAlpha);

    // Verify end-to-end Poisson healing output is bit-for-bit identical
    const refHealed = poissonHealRoi({
      targetRgba: refBuffers.targetRgba,
      sourceRgba: refBuffers.sourceRgba,
      maskAlpha: refBuffers.maskAlpha,
      width: roi!.w,
      height: roi!.h,
      blendMode: "normal",
      maxIterations: 120
    });
    const tileHealed = poissonHealRoi({
      targetRgba: tileBuffers.targetRgba,
      sourceRgba: tileBuffers.sourceRgba,
      maskAlpha: tileBuffers.maskAlpha,
      width: roi!.w,
      height: roi!.h,
      blendMode: "normal",
      maxIterations: 120
    });
    expect(tileHealed).toEqual(refHealed);
  });

  it("allocates only tiles intersecting a long diagonal stroke and its source offset rather than the full bounding box", () => {
    // 4K canvas: 3840x2160 -> 30 x 17 = 510 total tiles
    const w = 3840;
    const h = 2160;
    const totalTiles = Math.ceil(w / RETOUCH_TILE_SIZE) * Math.ceil(h / RETOUCH_TILE_SIZE);

    let readCount = 0;
    let maxReadW = 0;
    let maxReadH = 0;
    const syntheticReader: TilePixelReader = {
      readRect(_x, _y, rw, rh) {
        readCount += 1;
        if (rw > maxReadW) maxReadW = rw;
        if (rh > maxReadH) maxReadH = rh;
        const buf = new Uint8ClampedArray(rw * rh * 4);
        buf.fill(200);
        return buf;
      }
    };

    const cache = new RetouchTileCache(w, h, syntheticReader);

    // Long diagonal stroke across the 4K canvas from (100, 100) to (3700, 2000) with offset (-80, 60)
    const dirty = applyCloneStrokeSegmentToTileCache(
      cache,
      100,
      100,
      3700,
      2000,
      -80,
      60,
      24,
      50,
      100
    );

    expect(dirty).not.toBeNull();
    // Bounding box covers almost the entire 4K canvas (~3625 x 1925 px -> >430 tiles)
    expect(dirty!.w).toBeGreaterThan(3500);
    expect(dirty!.h).toBeGreaterThan(1800);

    // Never performed a full-canvas read
    expect(maxReadW).toBeLessThanOrEqual(RETOUCH_TILE_SIZE);
    expect(maxReadH).toBeLessThanOrEqual(RETOUCH_TILE_SIZE);
    expect(readCount).toBe(cache.preStrokeTileCount);

    // Only tiles along the diagonal stroke and its shifted source path are allocated:
    // ~30-60 working tiles and ~60-110 pre-stroke tiles, far below the 510-tile bounding box!
    expect(cache.workingTileCount).toBeLessThan(totalTiles * 0.2);
    expect(cache.maskTileCount).toBe(cache.workingTileCount);
    expect(cache.preStrokeTileCount).toBeLessThan(totalTiles * 0.35);

    // Total allocated memory is a small fraction of full-canvas 13 bytes/px (~108 MB)
    const fullCanvasStrokeBytes = w * h * 13;
    expect(cache.allocatedBytes).toBeLessThan(fullCanvasStrokeBytes * 0.15);
  });
});

describe("applyDabToTileCache", () => {
  it("returns null without reading or allocating tiles for invalid or out-of-bounds inputs", () => {
    const w = 128;
    const h = 128;
    const base = makeDeterministicRgba(w, h, 7);
    const cache = new RetouchTileCache(w, h, createBufferTileReader(base, w, h));
    const noopBlend = () => {};

    expect(
      applyDabToTileCache(cache, {
        dstX: 32,
        dstY: 32,
        radius: 0,
        hardness: 50,
        strength: 100,
        blendPixel: noopBlend
      })
    ).toBeNull();

    expect(
      applyDabToTileCache(cache, {
        dstX: 32,
        dstY: 32,
        radius: 10,
        hardness: 50,
        strength: 0,
        blendPixel: noopBlend
      })
    ).toBeNull();

    expect(
      applyDabToTileCache(cache, {
        dstX: -50,
        dstY: -50,
        radius: 10,
        hardness: 50,
        strength: 100,
        blendPixel: noopBlend
      })
    ).toBeNull();

    // Custom bounds that do not overlap the dab circle
    expect(
      applyDabToTileCache(cache, {
        dstX: 32,
        dstY: 32,
        radius: 10,
        hardness: 50,
        strength: 100,
        minX: 80,
        maxX: 120,
        blendPixel: noopBlend
      })
    ).toBeNull();

    // Empty cache
    const emptyCache = new RetouchTileCache(0, 0, createBufferTileReader(new Uint8ClampedArray(0), 0, 0));
    expect(
      applyDabToTileCache(emptyCache, {
        dstX: 0,
        dstY: 0,
        radius: 10,
        hardness: 50,
        strength: 100,
        blendPixel: noopBlend
      })
    ).toBeNull();

    expect(cache.preStrokeTileCount).toBe(0);
    expect(cache.workingTileCount).toBe(0);
    expect(cache.maskTileCount).toBe(0);
  });

  it("culls corner tiles outside the dab circle and preserves alpha, smoothstep falloff, and monotonic mask capping", () => {
    const w = 256;
    const h = 256;
    const base = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      base[i * 4] = 100;
      base[i * 4 + 1] = 100;
      base[i * 4 + 2] = 100;
      base[i * 4 + 3] = 255;
    }
    // Make one pixel inside the dab transparent and one semi-transparent
    base[(120 * w + 121) * 4 + 3] = 0;
    base[(120 * w + 122) * 4 + 3] = 140;

    const cache = new RetouchTileCache(w, h, createBufferTileReader(base, w, h));

    // Circle centered at (120, 120) with radius 10:
    // Intersects tiles (0,0), (1,0), and (0,1), but nearest point of tile (1,1) is (128,128)
    // whose squared distance is 8^2 + 8^2 = 128 > 100, so tile (1,1) must be culled.
    const dirty1 = applyDabToTileCache(cache, {
      dstX: 120,
      dstY: 120,
      radius: 10,
      hardness: 0,
      strength: 50,
      blendPixel(baseTile, workingTile, dstOff, effectiveW) {
        workingTile[dstOff] = Math.round(baseTile[dstOff] + 100 * effectiveW);
        workingTile[dstOff + 1] = baseTile[dstOff + 1];
        workingTile[dstOff + 2] = baseTile[dstOff + 2];
        // Deliberately write wrong alpha to verify helper restores dstA
        workingTile[dstOff + 3] = 1;
      }
    });

    expect(dirty1).toEqual({ x: 111, y: 111, w: 19, h: 19 });
    expect(cache.preStrokeTileCount).toBe(3);
    expect(cache.workingTileCount).toBe(3);
    expect(cache.maskTileCount).toBe(3);

    // Center pixel has full falloff (1.0 * 0.5 -> nextMask = 128 -> effectiveW = 128/255)
    const center = cache.readWorkingRect({ x: 120, y: 120, w: 1, h: 1 });
    expect(center[0]).toBe(Math.round(100 + 100 * (128 / 255)));
    expect(center[3]).toBe(255);

    // Transparent pixel skipped
    const transparent = cache.readWorkingRect({ x: 121, y: 120, w: 1, h: 1 });
    expect(transparent[0]).toBe(100);
    expect(transparent[3]).toBe(0);

    // Semi-transparent pixel blended and its alpha preserved
    const semi = cache.readWorkingRect({ x: 122, y: 120, w: 1, h: 1 });
    expect(semi[0]).toBeGreaterThan(100);
    expect(semi[3]).toBe(140);

    // Edge pixel has lower smoothstep weight than center
    const edge = cache.readWorkingRect({ x: 128, y: 120, w: 1, h: 1 });
    expect(edge[0]).toBeGreaterThan(100);
    expect(edge[0]).toBeLessThan(center[0]);

    // Repeating with equal or lower strength does nothing (monotonic mask capping)
    const dirtyRepeat = applyDabToTileCache(cache, {
      dstX: 120,
      dstY: 120,
      radius: 10,
      hardness: 0,
      strength: 50,
      blendPixel(_baseTile, workingTile, dstOff) {
        workingTile[dstOff] = 255;
      }
    });
    expect(dirtyRepeat).toBeNull();
    expect(cache.readWorkingRect({ x: 120, y: 120, w: 1, h: 1 })[0]).toBe(center[0]);

    // Painting with higher strength updates pixels monotonically
    const dirtyHigher = applyDabToTileCache(cache, {
      dstX: 120,
      dstY: 120,
      radius: 10,
      hardness: 0,
      strength: 100,
      blendPixel(baseTile, workingTile, dstOff, effectiveW) {
        workingTile[dstOff] = Math.round(baseTile[dstOff] + 100 * effectiveW);
        workingTile[dstOff + 1] = baseTile[dstOff + 1];
        workingTile[dstOff + 2] = baseTile[dstOff + 2];
      }
    });
    expect(dirtyHigher).toEqual(dirty1);
    expect(cache.readWorkingRect({ x: 120, y: 120, w: 1, h: 1 })[0]).toBe(200);
  });

  it("applies custom bounds, onRowStart hooks, and getWeightScale filtering/scaling", () => {
    const w = 64;
    const h = 64;
    const base = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      base[i * 4] = 20;
      base[i * 4 + 1] = 20;
      base[i * 4 + 2] = 20;
      base[i * 4 + 3] = 255;
    }

    const cache = new RetouchTileCache(w, h, createBufferTileReader(base, w, h));
    const visitedRows: number[] = [];

    const dirty = applyDabToTileCache(cache, {
      dstX: 32,
      dstY: 32,
      radius: 6,
      hardness: 100,
      strength: 100,
      minX: 30,
      maxX: 34,
      minY: 31,
      maxY: 33,
      onRowStart(y) {
        visitedRows.push(y);
      },
      getWeightScale(x) {
        if (x === 31) return 0; // skip x=31
        if (x === 32) return 0.5; // half weight at x=32
        return 1;
      },
      blendPixel(baseTile, workingTile, dstOff, effectiveW) {
        workingTile[dstOff] = Math.round(baseTile[dstOff] + 200 * effectiveW);
        workingTile[dstOff + 1] = baseTile[dstOff + 1];
        workingTile[dstOff + 2] = baseTile[dstOff + 2];
      }
    });

    expect(visitedRows).toEqual([31, 32, 33]);
    expect(dirty).toEqual({ x: 30, y: 31, w: 5, h: 3 });

    // x=31 skipped by getWeightScale === 0
    expect(cache.readWorkingRect({ x: 31, y: 32, w: 1, h: 1 })[0]).toBe(20);
    // x=32 scaled by 0.5 -> nextMask = 128
    expect(cache.readWorkingRect({ x: 32, y: 32, w: 1, h: 1 })[0]).toBe(
      Math.round(20 + 200 * (128 / 255))
    );
    // x=33 full weight -> nextMask = 255
    expect(cache.readWorkingRect({ x: 33, y: 32, w: 1, h: 1 })[0]).toBe(220);
  });
});

describe("applyStrokeSegmentToTileCache", () => {
  it("interpolates dab centers using Math.max(1, radius * 0.28) spacing and unions non-null dirty rects", () => {
    const cache = new RetouchTileCache(200, 200, createBufferTileReader(new Uint8ClampedArray(200 * 200 * 4), 200, 200));
    const centers: Array<{ cx: number; cy: number; radius: number }> = [];

    const union = applyStrokeSegmentToTileCache(cache, {
      x0: 10,
      y0: 20,
      x1: 30,
      y1: 20,
      brushDiameter: 20, // radius = 10, step = 2.8, dist = 20 -> steps = ceil(20 / 2.8) = 8
      applyDab(cx, cy, radius) {
        centers.push({ cx, cy, radius });
        if (cx < 15) return null;
        return { x: Math.floor(cx), y: Math.floor(cy) - 2, w: 3, h: 5 };
      }
    });

    expect(centers).toHaveLength(9); // i = 0..8
    expect(centers[0]).toEqual({ cx: 10, cy: 20, radius: 10 });
    expect(centers[8]).toEqual({ cx: 30, cy: 20, radius: 10 });
    expect(union).toEqual({ x: 15, y: 18, w: 18, h: 5 });
  });

  it("handles zero-length segments and returns null when no dab produces a dirty rect", () => {
    const cache = new RetouchTileCache(64, 64, createBufferTileReader(new Uint8ClampedArray(64 * 64 * 4), 64, 64));
    let calls = 0;

    const union = applyStrokeSegmentToTileCache(cache, {
      x0: 12,
      y0: 12,
      x1: 12,
      y1: 12,
      brushDiameter: 0.2, // radius clamped to 0.5
      applyDab(_cx, _cy, radius) {
        calls += 1;
        expect(radius).toBe(0.5);
        return null;
      }
    });

    expect(calls).toBe(2); // steps = 1 -> i = 0, 1
    expect(union).toBeNull();
  });
});
