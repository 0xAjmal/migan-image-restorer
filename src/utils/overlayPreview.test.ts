import { describe, expect, it, vi } from "vitest";
import { computePreviewProxyDimensions, MAX_PREVIEW_PROXY_EDGE } from "./imageOps";
import type { OverlayItem } from "./overlayCompositing";
import {
  createOverlayRenderScheduler,
  ensureOverlayBaseProxy,
  releaseOverlayBaseProxy,
  renderOverlayPreviewToCanvas
} from "./overlayPreview";

function makeOverlay(overrides: Partial<OverlayItem> = {}): OverlayItem {
  return {
    id: "ov-1",
    name: "logo.png",
    x: 1920,
    y: 1080,
    width: 600,
    height: 300,
    naturalWidth: 1200,
    naturalHeight: 600,
    rotationDeg: 15,
    opacity: 80,
    blendMode: "multiply",
    flipH: true,
    flipV: false,
    ...overrides
  };
}

function createMockCanvas(width = 0, height = 0) {
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low" as ImageSmoothingQuality,
    globalAlpha: 1,
    globalCompositeOperation: "source-over" as GlobalCompositeOperation,
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn()
  };
  const canvas = {
    width,
    height,
    getContext: vi.fn(() => ctx)
  };
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ctx
  };
}

describe("overlayPreview", () => {
  it("caps 4K and 24MP preview proxy dimensions at <=1280px with 9.0x and 22.0x pixel reduction", () => {
    const proxy4k = computePreviewProxyDimensions(3840, 2160);
    expect(Math.max(proxy4k.width, proxy4k.height)).toBeLessThanOrEqual(MAX_PREVIEW_PROXY_EDGE);
    expect(proxy4k.width).toBe(1280);
    expect(proxy4k.height).toBe(720);
    const reduction4k = (3840 * 2160) / (proxy4k.width * proxy4k.height);
    expect(reduction4k).toBeCloseTo(9.0, 2);

    const proxy24mp = computePreviewProxyDimensions(6000, 4000);
    expect(Math.max(proxy24mp.width, proxy24mp.height)).toBeLessThanOrEqual(MAX_PREVIEW_PROXY_EDGE);
    expect(proxy24mp.width).toBe(1280);
    expect(proxy24mp.height).toBe(853);
    const reduction24mp = (6000 * 4000) / (proxy24mp.width * proxy24mp.height);
    expect(reduction24mp).toBeGreaterThanOrEqual(21.9);
  });

  it("caches base-image proxy by (docVersion, proxyW, proxyH) and releases old canvases", () => {
    const base = createMockCanvas(3840, 2160);
    const created: ReturnType<typeof createMockCanvas>[] = [];
    const factory = () => {
      const c = createMockCanvas();
      created.push(c);
      return c.canvas;
    };

    const first = ensureOverlayBaseProxy(null, base.canvas, 1, 1280, 720, factory);
    expect(first).not.toBeNull();
    expect(created).toHaveLength(1);
    expect(first!.canvas.width).toBe(1280);
    expect(first!.canvas.height).toBe(720);
    expect(created[0].ctx.drawImage).toHaveBeenCalledWith(base.canvas, 0, 0, 1280, 720);

    // Cache hit for identical docVersion and dimensions
    const hit = ensureOverlayBaseProxy(first, base.canvas, 1, 1280, 720, factory);
    expect(hit).toBe(first);
    expect(created).toHaveLength(1);

    // Cache miss when docVersion changes: releases previous canvas (width/height zeroed)
    const second = ensureOverlayBaseProxy(hit, base.canvas, 2, 1280, 720, factory);
    expect(second).not.toBe(first);
    expect(created).toHaveLength(2);
    expect(created[0].canvas.width).toBe(0);
    expect(created[0].canvas.height).toBe(0);

    // Explicit release zeros out active proxy canvas
    const cleared = releaseOverlayBaseProxy(second);
    expect(cleared).toBeNull();
    expect(created[1].canvas.width).toBe(0);
    expect(created[1].canvas.height).toBe(0);
  });

  it("sizes previewCanvas to proxy dimensions, blits cached base proxy, and scales native overlay transforms", () => {
    const preview = createMockCanvas(3840, 2160);
    const baseProxy = createMockCanvas(1280, 720);
    const fgProxy = createMockCanvas(512, 256);
    const item = makeOverlay();

    const ok = renderOverlayPreviewToCanvas(
      preview.canvas,
      3840,
      2160,
      baseProxy.canvas,
      [item],
      () => fgProxy.canvas
    );

    expect(ok).toBe(true);
    expect(preview.canvas.width).toBe(1280);
    expect(preview.canvas.height).toBe(720);
    expect(preview.ctx.clearRect).toHaveBeenCalledWith(0, 0, 1280, 720);
    expect(preview.ctx.drawImage).toHaveBeenNthCalledWith(1, baseProxy.canvas, 0, 0);
    expect(preview.ctx.scale).toHaveBeenNthCalledWith(1, 1280 / 3840, 720 / 2160);
    expect(preview.ctx.translate).toHaveBeenCalledWith(item.x, item.y);
    expect(preview.ctx.drawImage).toHaveBeenNthCalledWith(
      2,
      fgProxy.canvas,
      -item.width / 2,
      -item.height / 2,
      item.width,
      item.height
    );
    expect(preview.ctx.save).toHaveBeenCalledTimes(2);
    expect(preview.ctx.restore).toHaveBeenCalledTimes(2);
  });

  it("coalesces multiple pointer/key/slider ticks within one frame into a single rAF execution and supports handle-only updates", () => {
    const queue: Map<number, FrameRequestCallback> = new Map();
    let nextId = 1;
    const raf = vi.fn((cb: FrameRequestCallback) => {
      const id = nextId++;
      queue.set(id, cb);
      return id;
    });
    const cancelRaf = vi.fn((id: number) => {
      queue.delete(id);
    });

    const onPreview = vi.fn();
    const onHandles = vi.fn();
    const scheduler = createOverlayRenderScheduler(onPreview, onHandles, raf, cancelRaf);

    // Simulate 5 rapid pointermove / keydown / slider events within a single frame
    for (let i = 0; i < 5; i++) {
      scheduler.schedule({ preview: true, handles: true });
    }
    expect(raf).toHaveBeenCalledTimes(1);
    expect(scheduler.isPending()).toBe(true);
    expect(onPreview).not.toHaveBeenCalled();
    expect(onHandles).not.toHaveBeenCalled();

    // Flush the single animation frame
    for (const cb of [...queue.values()]) {
      queue.clear();
      cb(16.67);
    }
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onHandles).toHaveBeenCalledTimes(1);
    expect(scheduler.isPending()).toBe(false);

    // Handle-only update (selection / zoom) invokes zero preview renders
    scheduler.schedule({ handles: true });
    for (const cb of [...queue.values()]) {
      queue.clear();
      cb(33.33);
    }
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onHandles).toHaveBeenCalledTimes(2);

    // Opacity-only scrub invokes preview without handle redraw
    scheduler.schedule({ preview: true });
    for (const cb of [...queue.values()]) {
      queue.clear();
      cb(50.0);
    }
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(onHandles).toHaveBeenCalledTimes(2);

    // Cancel prevents pending frame from running on unmount / cancel / apply
    scheduler.schedule({ preview: true, handles: true });
    expect(scheduler.isPending()).toBe(true);
    scheduler.cancel();
    expect(cancelRaf).toHaveBeenCalledTimes(1);
    expect(scheduler.isPending()).toBe(false);
    expect(queue.size).toBe(0);
  });
});
