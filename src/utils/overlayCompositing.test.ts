import { describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  MIN_OVERLAY_SIZE,
  centerOverlayItem,
  computeOverlayMetrics,
  computeOverlayProxyDimensions,
  createInitialOverlayPlacement,
  getOverlayBounds,
  getOverlayScalePercent,
  getOverlayScaleRange,
  hitTestOverlay,
  mapBlendModeToCompositeOp,
  materializeLiveEditExportCanvas,
  moveOverlayItem,
  normalizeRotationDeg,
  renderOverlaySelectionHandles,
  renderOverlaysToContext,
  renderTransformSelectionHandles,
  reorderOverlayItem,
  resetOverlaySize,
  resizeOverlayItem,
  resolveOverlayImportOutcome,
  rotateOverlayItem,
  scaleOverlayItem,
  setOverlayPosition,
  compositeOverlaysSequentially,
  type OverlayItem
} from "./overlayCompositing";

function makeOverlay(overrides: Partial<OverlayItem> = {}): OverlayItem {
  return {
    id: "ov-1",
    name: "kroma-labs-logo.png",
    x: 400,
    y: 300,
    width: 200,
    height: 100,
    naturalWidth: 400,
    naturalHeight: 200,
    rotationDeg: 0,
    opacity: 85,
    blendMode: "normal",
    flipH: false,
    flipV: false,
    ...overrides
  };
}

describe("overlayCompositing", () => {
  it("computes bounded proxy dimensions within maxDim and MAX_SOURCE_PIXELS", () => {
    const small = computeOverlayProxyDimensions(400, 200, 1024);
    expect(small.width).toBe(400);
    expect(small.height).toBe(200);
    expect(small.scale).toBe(1);

    const large = computeOverlayProxyDimensions(4000, 2000, 1024);
    expect(large.width).toBe(1024);
    expect(large.height).toBe(512);

    const huge = computeOverlayProxyDimensions(16000, 12000, 16000, MAX_SOURCE_PIXELS);
    expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
  });

  it("places new overlays centered with aspect ratio preserved and staggers multiples", () => {
    const first = createInitialOverlayPlacement(800, 400, 1000, 800, 0);
    expect(first.width).toBe(420);
    expect(first.height).toBe(210);
    expect(first.x).toBe(500);
    expect(first.y).toBe(400);

    const second = createInitialOverlayPlacement(800, 400, 1000, 800, 1);
    expect(second.x).toBeGreaterThan(first.x);
    expect(second.y).toBeGreaterThan(first.y);
  });

  it("computes rotated corner and rotation-handle metrics and hit-tests handles & body", () => {
    const item = makeOverlay({ x: 500, y: 400, width: 200, height: 100, rotationDeg: 90 });
    const metrics = computeOverlayMetrics(item, 1);

    // At +90 deg clockwise, local top-mid (0, -50) rotates to (+50, 0) => (550, 400)
    expect(metrics.topMid.x).toBeCloseTo(550, 3);
    expect(metrics.topMid.y).toBeCloseTo(400, 3);
    expect(metrics.rotHandle.x).toBeGreaterThan(metrics.topMid.x);
    expect(metrics.rotHandle.y).toBeCloseTo(400, 3);

    // Hit-test rotation handle
    expect(hitTestOverlay(metrics.rotHandle, [item], 1, item.id)).toEqual({
      id: item.id,
      handle: "rotate"
    });
    // Hit-test corners
    expect(hitTestOverlay(metrics.tl, [item], 1, item.id)).toEqual({ id: item.id, handle: "nw" });
    expect(hitTestOverlay(metrics.br, [item], 1, item.id)).toEqual({ id: item.id, handle: "se" });
    // Hit-test body center
    expect(hitTestOverlay({ x: 500, y: 400 }, [item], 1, item.id)).toEqual({
      id: item.id,
      handle: "move"
    });
    // Miss far outside
    expect(hitTestOverlay({ x: 50, y: 50 }, [item], 1, item.id)).toBeNull();
  });

  it("hit-tests top-most overlay first when two overlays overlap", () => {
    const bottom = makeOverlay({ id: "bottom", x: 300, y: 300 });
    const top = makeOverlay({ id: "top", x: 300, y: 300 });
    expect(hitTestOverlay({ x: 300, y: 300 }, [bottom, top], 1, null)).toEqual({
      id: "top",
      handle: "move"
    });
  });

  it("moves, resizes with aspect ratio preservation, and rotates overlays", () => {
    const orig = makeOverlay({ x: 400, y: 300, width: 200, height: 100, rotationDeg: 0 });

    const moved = moveOverlayItem(orig, 50, -30, 1000, 800);
    expect(moved.x).toBe(450);
    expect(moved.y).toBe(270);

    // Drag SE corner outward by +100x, +50y (keeps NW corner at (300, 250) anchored)
    const resized = resizeOverlayItem(orig, "se", { x: 600, y: 400 }, 1000, 800);
    expect(resized.width).toBeCloseTo(300, 1);
    expect(resized.height).toBeCloseTo(150, 1);
    expect(resized.x - resized.width / 2).toBeCloseTo(300, 1);
    expect(resized.y - resized.height / 2).toBeCloseTo(250, 1);

    // Minimum size clamp
    const tiny = resizeOverlayItem(orig, "se", { x: 302, y: 251 }, 1000, 800);
    expect(tiny.width).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);
    expect(tiny.height).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);

    // Rotate 90 degrees clockwise around center (400, 300)
    const rotated = rotateOverlayItem(orig, { x: 400, y: 200 }, { x: 500, y: 300 });
    expect(rotated.rotationDeg).toBeCloseTo(90, 1);
    expect(normalizeRotationDeg(270)).toBe(-90);
  });

  it("snaps rotation to 15-degree increments when Shift snapping is enabled, including across quadrant boundaries", () => {
    const center = { x: 400, y: 300 };
    const startTop = { x: 400, y: 200 }; // -90 deg in screen space
    const pointerAtDelta = (deltaDeg: number) => {
      const rad = ((-90 + deltaDeg) * Math.PI) / 180;
      return { x: center.x + Math.cos(rad) * 100, y: center.y + Math.sin(rad) * 100 };
    };

    const orig = makeOverlay({ x: center.x, y: center.y, rotationDeg: 0 });
    // Small positive rotation rounds to 15 deg (8 deg -> 15 deg) and 0 deg (7 deg -> 0 deg)
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(8), true).rotationDeg).toBe(15);
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(7), true).rotationDeg).toBe(0);
    // Negative rotation rounds to -15 deg (-10 deg -> -15 deg)
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(-10), true).rotationDeg).toBe(-15);
    // Without snap flag, preserves fractional/un-snapped angle
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(8), false).rotationDeg).toBeCloseTo(8, 1);

    // Quadrant boundary wrap-around: 175 deg + 10 deg = 185 deg -> snaps to 180 deg
    const nearPos180 = makeOverlay({ x: center.x, y: center.y, rotationDeg: 175 });
    expect(rotateOverlayItem(nearPos180, startTop, pointerAtDelta(10), true).rotationDeg).toBe(180);
    // 175 deg + 15 deg = 190 deg -> snaps to 195 deg -> normalized to -165 deg
    expect(rotateOverlayItem(nearPos180, startTop, pointerAtDelta(15), true).rotationDeg).toBe(-165);

    // Negative quadrant boundary wrap-around: -175 deg - 15 deg = -190 deg -> snaps to -195 deg -> normalized to 165 deg
    const nearNeg180 = makeOverlay({ x: center.x, y: center.y, rotationDeg: -175 });
    expect(rotateOverlayItem(nearNeg180, startTop, pointerAtDelta(-15), true).rotationDeg).toBe(165);
    // -175 deg - 5 deg = -180 deg -> normalized to 180 deg
    expect(rotateOverlayItem(nearNeg180, startTop, pointerAtDelta(-5), true).rotationDeg).toBe(180);
  });

  it("reorders overlays in z-order cleanly", () => {
    const a = makeOverlay({ id: "a" });
    const b = makeOverlay({ id: "b" });
    const c = makeOverlay({ id: "c" });

    expect(reorderOverlayItem([a, b, c], "a", "up").map(i => i.id)).toEqual(["b", "a", "c"]);
    expect(reorderOverlayItem([a, b, c], "c", "down").map(i => i.id)).toEqual(["a", "c", "b"]);
    expect(reorderOverlayItem([a, b, c], "c", "up").map(i => i.id)).toEqual(["a", "b", "c"]);
    expect(reorderOverlayItem([a, b, c], "a", "down").map(i => i.id)).toEqual(["a", "b", "c"]);
  });

  it("maps blend modes and renders transforms, flips, opacity, and blend mode to 2D context", () => {
    expect(mapBlendModeToCompositeOp("normal")).toBe("source-over");
    expect(mapBlendModeToCompositeOp("multiply")).toBe("multiply");
    expect(mapBlendModeToCompositeOp("screen")).toBe("screen");
    expect(mapBlendModeToCompositeOp("overlay")).toBe("overlay");

    const ops: string[] = [];
    const alphas: number[] = [];
    const ctx = {
      globalAlpha: 1,
      globalCompositeOperation: "source-over" as GlobalCompositeOperation,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(() => {
        ops.push(ctx.globalCompositeOperation);
        alphas.push(ctx.globalAlpha);
      })
    };

    const items = [
      makeOverlay({ id: "1", opacity: 85, blendMode: "screen", rotationDeg: -8, flipH: true, flipV: false }),
      makeOverlay({ id: "2", opacity: 50, blendMode: "multiply", rotationDeg: 0, flipH: false, flipV: true })
    ];
    const fakeSource = {} as CanvasImageSource;
    renderOverlaysToContext(ctx as unknown as CanvasRenderingContext2D, items, () => fakeSource);

    expect(ctx.drawImage).toHaveBeenCalledTimes(2);
    expect(ops).toEqual(["screen", "multiply"]);
    expect(alphas[0]).toBeCloseTo(0.85, 4);
    expect(alphas[1]).toBeCloseTo(0.5, 4);
    expect(ctx.scale).toHaveBeenNthCalledWith(1, -1, 1);
    expect(ctx.scale).toHaveBeenNthCalledWith(2, 1, -1);
    expect(ctx.rotate).toHaveBeenCalledTimes(1);
    expect(ctx.save).toHaveBeenCalledTimes(2);
    expect(ctx.restore).toHaveBeenCalledTimes(2);
  });

  it("materializes unified live Edit export canvas with sequential overlay decoding, proxy fallback, and intermediate cleanup", async () => {
    const drawLog: CanvasImageSource[] = [];
    const createdCanvases: Array<{ width: number; height: number; getContext: () => unknown }> = [];
    const origDocument = globalThis.document;
    const makeFakeCanvas = (width: number, height: number) => {
      const ctx = {
        globalAlpha: 1,
        globalCompositeOperation: "source-over" as GlobalCompositeOperation,
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        scale: vi.fn(),
        drawImage: vi.fn((src: CanvasImageSource) => {
          drawLog.push(src);
        })
      };
      const canvas = {
        width,
        height,
        getContext: vi.fn(() => ctx)
      };
      return canvas;
    };

    (globalThis as unknown as { document: { createElement: (tag: string) => unknown } }).document = {
      createElement: (tag: string) => {
        if (tag !== "canvas") throw new Error(`Unexpected tag: ${tag}`);
        const c = makeFakeCanvas(0, 0);
        createdCanvases.push(c);
        return c;
      }
    };

    try {
      const baseCanvas = makeFakeCanvas(800, 600) as unknown as HTMLCanvasElement;
      const adjustedIntermediate = makeFakeCanvas(800, 600) as unknown as HTMLCanvasElement;
      const fullResTemp1 = makeFakeCanvas(1600, 800) as unknown as HTMLCanvasElement;
      const proxyFallback2 = makeFakeCanvas(512, 256) as unknown as HTMLCanvasElement;

      const items = [
        makeOverlay({ id: "ov-full", opacity: 100, blendMode: "normal" }),
        makeOverlay({ id: "ov-proxy", opacity: 75, blendMode: "multiply" })
      ];

      const loadOrder: string[] = [];
      const result = await materializeLiveEditExportCanvas({
        baseCanvas,
        buildBaseLayer: () => adjustedIntermediate,
        items,
        loadOverlaySource: async item => {
          loadOrder.push(item.id);
          if (item.id === "ov-full") {
            return { source: fullResTemp1, tempCanvas: fullResTemp1 };
          }
          // Simulate proxyCanvas fallback when full-res decode fails
          return { source: proxyFallback2, tempCanvas: null };
        }
      });

      expect(result).not.toBeNull();
      expect(result?.owned).toBe(true);
      expect(result?.canvas).toBe(createdCanvases[0]);
      expect(loadOrder).toEqual(["ov-full", "ov-proxy"]);
      // Base layer drawn first, then overlay 1 (full-res), then overlay 2 (proxy fallback)
      expect(drawLog).toEqual([adjustedIntermediate, fullResTemp1, proxyFallback2]);
      // Sequential temp canvas and intermediate Color & Tone/Geometry/Redact canvas released
      expect(fullResTemp1.width).toBe(0);
      expect(fullResTemp1.height).toBe(0);
      expect(adjustedIntermediate.width).toBe(0);
      expect(adjustedIntermediate.height).toBe(0);
      // Proxy canvas must NOT be released by export
      expect(proxyFallback2.width).toBe(512);
      expect(proxyFallback2.height).toBe(256);
    } finally {
      (globalThis as unknown as { document: typeof origDocument }).document = origDocument;
    }
  });

  it("aborts stale live export materialization on cancellation and releases temporary canvases", async () => {
    const createdCanvases: Array<{ width: number; height: number }> = [];
    const origDocument = globalThis.document;
    const makeFakeCanvas = (width: number, height: number) => ({
      width,
      height,
      getContext: vi.fn(() => ({
        globalAlpha: 1,
        globalCompositeOperation: "source-over" as GlobalCompositeOperation,
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        scale: vi.fn(),
        drawImage: vi.fn()
      }))
    });

    (globalThis as unknown as { document: { createElement: (tag: string) => unknown } }).document = {
      createElement: () => {
        const c = makeFakeCanvas(0, 0);
        createdCanvases.push(c);
        return c;
      }
    };

    try {
      const baseCanvas = makeFakeCanvas(400, 300) as unknown as HTMLCanvasElement;
      const intermediate = makeFakeCanvas(400, 300) as unknown as HTMLCanvasElement;
      const decoded1 = makeFakeCanvas(800, 600) as unknown as HTMLCanvasElement;
      let cancelled = false;
      const loadSpy = vi.fn(async (item: OverlayItem) => {
        if (item.id === "ov-1") {
          cancelled = true; // Simulate modal close / overlay edit mid-decode
          return { source: decoded1, tempCanvas: decoded1 };
        }
        return null;
      });

      const result = await materializeLiveEditExportCanvas({
        baseCanvas,
        buildBaseLayer: () => intermediate,
        items: [makeOverlay({ id: "ov-1" }), makeOverlay({ id: "ov-2" })],
        loadOverlaySource: loadSpy,
        shouldCancel: () => cancelled
      });

      expect(result).toBeNull();
      // Second overlay should never be decoded once cancelled
      expect(loadSpy).toHaveBeenCalledTimes(1);
      // All temporary canvases (decoded layer, output canvas, intermediate) released
      expect(decoded1.width).toBe(0);
      expect(createdCanvases[0].width).toBe(0);
      expect(intermediate.width).toBe(0);
    } finally {
      (globalThis as unknown as { document: typeof origDocument }).document = origDocument;
    }
  });

  it("resolves overlay import outcomes cleanly across full success, partial failure, and total failure", () => {
    const allOk = resolveOverlayImportOutcome(2, []);
    expect(allOk.status).toBe("ready");
    expect(allOk.message).toContain("Added 2 foreground overlays");

    const oneBadOneGood = resolveOverlayImportOutcome(1, ["corrupt.png"], "Decode failed");
    expect(oneBadOneGood.status).toBe("ready");
    expect(oneBadOneGood.message).toContain("Added 1 foreground overlay");
    expect(oneBadOneGood.message).toContain('skipped "corrupt.png"');

    const twoBadOneGood = resolveOverlayImportOutcome(2, ["bad1.png", "bad2.png"]);
    expect(twoBadOneGood.status).toBe("ready");
    expect(twoBadOneGood.message).toContain("Added 2 foreground overlays");
    expect(twoBadOneGood.message).toContain("skipped 2 unreadable files");

    const allBadSingle = resolveOverlayImportOutcome(0, ["broken.png"], "Invalid PNG header");
    expect(allBadSingle.status).toBe("error");
    expect(allBadSingle.message).toBe("Invalid PNG header");

    const allBadMulti = resolveOverlayImportOutcome(0, ["a.png", "b.png"]);
    expect(allBadMulti.status).toBe("error");
    expect(allBadMulti.message).toContain("Could not decode 2 overlay files");
  });

  it("sets position with clamping, scales preserving aspect ratio, centers, and resets size", () => {
    const orig = makeOverlay({
      x: 400,
      y: 300,
      width: 200,
      height: 100,
      naturalWidth: 400,
      naturalHeight: 200
    });

    expect(getOverlayScalePercent(orig)).toBe(50);

    const bounds = getOverlayBounds(orig, 1000, 800);
    expect(bounds.minX).toBeLessThan(0);
    expect(bounds.maxX).toBeGreaterThan(1000);

    const positioned = setOverlayPosition(orig, 120, 90, 1000, 800);
    expect(positioned.x).toBe(120);
    expect(positioned.y).toBe(90);

    const clampedPos = setOverlayPosition(orig, -9999, 9999, 1000, 800);
    expect(clampedPos.x).toBeGreaterThanOrEqual(bounds.minX);
    expect(clampedPos.y).toBeLessThanOrEqual(bounds.maxY);

    const scaledUp = scaleOverlayItem(orig, 100, 1000, 800);
    expect(scaledUp.width).toBe(400);
    expect(scaledUp.height).toBe(200);
    expect(scaledUp.width / scaledUp.height).toBeCloseTo(2, 2);

    const scaledMin = scaleOverlayItem(orig, 1, 1000, 800);
    expect(scaledMin.width).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);
    expect(scaledMin.height).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);
    expect(scaledMin.width / scaledMin.height).toBeCloseTo(2, 2);

    const range = getOverlayScaleRange(orig, 1000, 800);
    expect(range.min).toBeGreaterThanOrEqual(1);
    expect(range.max).toBeGreaterThanOrEqual(range.min);

    const centered = centerOverlayItem(positioned, 1000, 800);
    expect(centered.x).toBe(500);
    expect(centered.y).toBe(400);

    const reset = resetOverlaySize(scaledUp, 1000, 800);
    const initial = createInitialOverlayPlacement(400, 200, 1000, 800, 0);
    expect(reset.width).toBe(initial.width);
    expect(reset.height).toBe(initial.height);
  });

  it("composites full-resolution overlays sequentially with exact RGBA output and releases temporary canvases", async () => {
    const createSoftwareCanvas = (w: number, h: number, fill?: [number, number, number, number]) => {
      let cw = w;
      let ch = h;
      let rgba = new Uint8ClampedArray(cw * ch * 4);
      if (fill) {
        for (let i = 0; i < rgba.length; i += 4) {
          rgba[i] = fill[0];
          rgba[i + 1] = fill[1];
          rgba[i + 2] = fill[2];
          rgba[i + 3] = fill[3];
        }
      }
      const stateStack: Array<{ alpha: number; op: GlobalCompositeOperation; tx: number; ty: number }> = [];
      let tx = 0;
      let ty = 0;
      const ctx = {
        globalAlpha: 1,
        globalCompositeOperation: "source-over" as GlobalCompositeOperation,
        save() {
          stateStack.push({ alpha: ctx.globalAlpha, op: ctx.globalCompositeOperation, tx, ty });
        },
        restore() {
          const prev = stateStack.pop();
          if (prev) {
            ctx.globalAlpha = prev.alpha;
            ctx.globalCompositeOperation = prev.op;
            tx = prev.tx;
            ty = prev.ty;
          }
        },
        translate(dx: number, dy: number) {
          tx += dx;
          ty += dy;
        },
        rotate: vi.fn(),
        scale: vi.fn(),
        drawImage(src: { __rgba: Uint8ClampedArray; width: number; height: number }, dx: number, dy: number, dw?: number, dh?: number) {
          const targetW = Math.round(dw ?? src.width);
          const targetH = Math.round(dh ?? src.height);
          const ox = Math.round(tx + dx);
          const oy = Math.round(ty + dy);
          for (let y = 0; y < targetH; y++) {
            const dstY = oy + y;
            if (dstY < 0 || dstY >= ch) continue;
            const srcY = Math.min(src.height - 1, Math.floor((y * src.height) / Math.max(1, targetH)));
            for (let x = 0; x < targetW; x++) {
              const dstX = ox + x;
              if (dstX < 0 || dstX >= cw) continue;
              const srcX = Math.min(src.width - 1, Math.floor((x * src.width) / Math.max(1, targetW)));
              const sIdx = (srcY * src.width + srcX) * 4;
              const dIdx = (dstY * cw + dstX) * 4;
              const a = (src.__rgba[sIdx + 3] / 255) * ctx.globalAlpha;
              if (ctx.globalCompositeOperation === "multiply") {
                for (let c = 0; c < 3; c++) {
                  const blended = Math.round((rgba[dIdx + c] * src.__rgba[sIdx + c]) / 255);
                  rgba[dIdx + c] = Math.round(rgba[dIdx + c] * (1 - a) + blended * a);
                }
              } else {
                for (let c = 0; c < 3; c++) {
                  rgba[dIdx + c] = Math.round(rgba[dIdx + c] * (1 - a) + src.__rgba[sIdx + c] * a);
                }
              }
              rgba[dIdx + 3] = 255;
            }
          }
        }
      };
      return {
        get width() { return cw; },
        set width(nw: number) { cw = nw; rgba = new Uint8ClampedArray(cw * ch * 4); },
        get height() { return ch; },
        set height(nh: number) { ch = nh; rgba = new Uint8ClampedArray(cw * ch * 4); },
        get __rgba() { return rgba; },
        getContext: () => ctx
      };
    };

    const outCanvas = createSoftwareCanvas(0, 0);
    vi.stubGlobal("document", {
      createElement: (tag: string) => {
        if (tag === "canvas") return outCanvas as unknown as HTMLCanvasElement;
        throw new Error(`Unexpected tag: ${tag}`);
      }
    });

    try {
      const base = createSoftwareCanvas(8, 8, [100, 160, 200, 255]);
      const fg1 = createSoftwareCanvas(4, 4, [200, 100, 50, 255]);
      const fg2 = createSoftwareCanvas(4, 4, [128, 128, 255, 255]);
      const items: OverlayItem[] = [
        makeOverlay({ id: "fg-1", x: 4, y: 4, width: 4, height: 4, naturalWidth: 4, naturalHeight: 4, opacity: 50, blendMode: "normal" }),
        makeOverlay({ id: "fg-2", x: 4, y: 4, width: 4, height: 4, naturalWidth: 4, naturalHeight: 4, opacity: 100, blendMode: "multiply" })
      ];

      // Reference full-res direct composite
      const expected = createSoftwareCanvas(8, 8);
      const ectx = expected.getContext() as unknown as CanvasRenderingContext2D;
      ectx.drawImage(base as unknown as CanvasImageSource, 0, 0);
      renderOverlaysToContext(ectx, items, item => (item.id === "fg-1" ? fg1 : fg2) as unknown as CanvasImageSource);

      const result = await compositeOverlaysSequentially(
        base as unknown as HTMLCanvasElement,
        items,
        async item => {
          const temp = item.id === "fg-1" ? fg1 : fg2;
          return {
            source: temp as unknown as CanvasImageSource,
            tempCanvas: temp as unknown as HTMLCanvasElement
          };
        }
      );

      expect(result.width).toBe(8);
      expect(result.height).toBe(8);
      expect(Array.from((result as unknown as { __rgba: Uint8ClampedArray }).__rgba)).toEqual(
        Array.from(expected.__rgba)
      );
      // Verify sequential decode released each temporary full-res canvas
      expect(fg1.width).toBe(0);
      expect(fg2.width).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders transform selection handles with default colors, exact geometry, and context state restoration", () => {
    const strokeColors: string[] = [];
    const fillColors: string[] = [];
    const lineWidths: number[] = [];
    const ctx = {
      strokeStyle: "#000000",
      fillStyle: "#000000",
      lineWidth: 1,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      stroke: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      }),
      fillRect: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      strokeRect: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      })
    };

    const geometry = {
      corners: [
        { x: 100, y: 50 },
        { x: 300, y: 50 },
        { x: 300, y: 150 },
        { x: 100, y: 150 }
      ] as const,
      topMid: { x: 200, y: 50 },
      rotHandle: { x: 200, y: 24 }
    };

    renderTransformSelectionHandles(ctx as unknown as CanvasRenderingContext2D, geometry, 1);

    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.moveTo).toHaveBeenNthCalledWith(1, 100, 50);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(1, 300, 50);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(2, 300, 150);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(3, 100, 150);
    expect(ctx.closePath).toHaveBeenCalledTimes(1);
    expect(ctx.moveTo).toHaveBeenNthCalledWith(2, 200, 50);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(4, 200, 24);
    expect(ctx.arc).toHaveBeenCalledWith(200, 24, 5.5, 0, Math.PI * 2);
    expect(ctx.fillRect).toHaveBeenCalledTimes(4);
    expect(ctx.strokeRect).toHaveBeenCalledTimes(4);
    expect(ctx.fillRect).toHaveBeenNthCalledWith(1, 100 - 4.5, 50 - 4.5, 9, 9);
    expect(ctx.strokeRect).toHaveBeenNthCalledWith(4, 100 - 4.5, 150 - 4.5, 9, 9);

    // 3 stroke() calls (box, stem, rot knob) + 4 strokeRect() calls (corners)
    expect(strokeColors).toEqual([
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9"
    ]);
    // 1 fill() call (rot knob) + 4 fillRect() calls (corners)
    expect(fillColors).toEqual(["#f4f4f5", "#f4f4f5", "#f4f4f5", "#f4f4f5", "#f4f4f5"]);
    expect(lineWidths).toEqual([1.5, 1.5, 2, 1.5, 1.5, 1.5, 1.5]);
  });

  it("supports custom stroke/fill styles and clamps displayScale to 0.05", () => {
    const strokeColors: string[] = [];
    const fillColors: string[] = [];
    const lineWidths: number[] = [];
    const ctx = {
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 0,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      stroke: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      }),
      fillRect: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      strokeRect: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      })
    };

    const geometry = {
      corners: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 }
      ],
      topMid: { x: 50, y: 0 },
      rotHandle: { x: 50, y: -520 }
    };

    // Scale 0.01 clamps to 0.05 => invScale = 20
    renderTransformSelectionHandles(ctx as unknown as CanvasRenderingContext2D, geometry, 0.01, {
      strokeColor: "#10b981",
      fillColor: "#ffffff"
    });

    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.arc).toHaveBeenCalledWith(50, -520, 5.5 * 20, 0, Math.PI * 2);
    expect(ctx.fillRect).toHaveBeenNthCalledWith(1, -4.5 * 20, -4.5 * 20, 9 * 20, 9 * 20);
    expect(strokeColors.every(c => c === "#10b981")).toBe(true);
    expect(fillColors.every(c => c === "#ffffff")).toBe(true);
    expect(lineWidths).toEqual([30, 30, 40, 30, 30, 30, 30]);
  });

  it("delegates renderOverlaySelectionHandles to renderTransformSelectionHandles and ignores null items", () => {
    const ctx = {
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 0,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn()
    };

    renderOverlaySelectionHandles(ctx as unknown as CanvasRenderingContext2D, null, 1);
    renderOverlaySelectionHandles(ctx as unknown as CanvasRenderingContext2D, undefined, 1);
    expect(ctx.save).not.toHaveBeenCalled();

    const item = makeOverlay({ x: 400, y: 300, width: 200, height: 100, rotationDeg: 0 });
    renderOverlaySelectionHandles(ctx as unknown as CanvasRenderingContext2D, item, 2);

    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.strokeStyle).toBe("#70dfb9");
    expect(ctx.fillStyle).toBe("#f4f4f5");
    // At displayScale = 2, invScale = 0.5 => rotRadius = 2.75, stemPx = 13 => rotHandle = (400, 237)
    expect(ctx.arc).toHaveBeenCalledWith(400, 237, 2.75, 0, Math.PI * 2);
    expect(ctx.fillRect).toHaveBeenCalledTimes(4);
    expect(ctx.strokeRect).toHaveBeenCalledTimes(4);
  });
});
