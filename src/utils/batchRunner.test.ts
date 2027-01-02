import { describe, expect, it, vi } from "vitest";
vi.mock("./cutout", async importOriginal => {
  const actual = await importOriginal<typeof import("./cutout")>();
  return {
    ...actual,
    refineAlphaMatte: vi.fn(actual.refineAlphaMatte),
    decontaminateForegroundRgba: vi.fn(actual.decontaminateForegroundRgba),
    compositeCutoutResult: vi.fn(actual.compositeCutoutResult),
    applyAlphaMatteToRgba: vi.fn(actual.applyAlphaMatteToRgba)
  };
});
import {
  applyAlphaMatteToRgba,
  compositeCutoutResult,
  decontaminateForegroundRgba,
  refineAlphaMatte,
  type CutoutPostProcessOptions
} from "./cutout";
import {
  ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS,
  ACTIVE_RECIPE_STORAGE_KEY,
  attachActiveBatchRecipeFlushListeners,
  BATCH_RECIPE_BUNDLE_KIND,
  BATCH_RECIPE_BUNDLE_VERSION,
  BUILTIN_BATCH_PRESETS,
  createActiveBatchRecipePersister,
  USER_PRESETS_STORAGE_KEY,
  deleteUserBatchPreset,
  importBatchRecipeBundle,
  loadActiveBatchRecipe,
  loadUserBatchPresets,
  sanitizeBatchRecipe,
  saveActiveBatchRecipe,
  upsertUserBatchPreset,
  VALID_EXPORT_FORMATS
} from "./batchPresets";
import {
  BatchCancelledError,
  BatchQueueRunner,
  BATCH_IMPORT_CONCURRENCY,
  BATCH_OUTPUT_THUMBNAIL_MAX_DIM,
  BATCH_WATERMARK_LOGO_MAX_BYTES,
  computeBatchEtaMs,
  computeBatchProgressPct,
  computeCumulativeUpscaleFactor,
  computeRecipeHash,
  computeWatermarkLogoDigest,
  createBatchEnhanceStep,
  DEFAULT_BATCH_RECIPE,
  defaultApplyWatermark,
  formatBatchEta,
  inspectFileForQueue,
  inspectFilesForQueue,
  isBatchItemOutdated,
  normalizeHexColor,
  resolveBatchOutputNames,
  resolveEffectiveBg,
  type BatchImportEntry,
  type BatchItemUpdate,
  type BatchQueueItem,
  type BatchRecipe
} from "./batchRunner";
import { WorkerInferenceError } from "../types/inference";
import { encodeCanvasWithTargetSize } from "./exportImage";
import {
  BUILT_IN_PRESETS,
  COLOR_PRESETS_STORAGE_KEY,
  createCustomPreset,
  deleteCustomPreset,
  loadCustomPresets,
  renameCustomPreset,
  saveCustomPresets,
  type StorageLike
} from "./colorPresets";
import { DEFAULT_ADJUSTMENTS, isDefaultAdjustments } from "./imageOps";

interface FakeCanvas {
  width: number;
  height: number;
  tag: string;
}

function makeFakeCanvas(width: number, height: number, tag = "decoded"): HTMLCanvasElement {
  return { width, height, tag } as unknown as HTMLCanvasElement;
}

function makeQueueItem(id: string, name: string, width = 800, height = 600): BatchQueueItem {
  const file = new File([new Uint8Array([1, 2, 3, 4])], name, { type: "image/jpeg" });
  return {
    id,
    file,
    name,
    fileSize: file.size,
    width,
    height,
    thumbnailUrl: "",
    included: true,
    status: "queued",
    progress: 0,
    stageLabel: "Queued"
  };
}

describe("BatchQueueRunner", () => {
  it("processes valid items sequentially, releases temporary canvases, and produces deterministic WebP outputs", async () => {
    const items = [
      makeQueueItem("1", "shoe-front.jpg", 1200, 1200),
      makeQueueItem("2", "shoe-side.jpg", 1200, 1200),
      makeQueueItem("3", "shoe-front.jpg", 800, 600)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      color: {
        enabled: true,
        adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, brightness: 10, contrast: 8 }
      },
      transform: {
        enabled: true,
        resizeEnabled: true,
        width: 1080,
        height: 1080,
        mode: "fit",
        rotateDeg: 0,
        flipH: false,
        flipV: false
      },
      export: {
        ...DEFAULT_BATCH_RECIPE.export,
        format: "image/webp",
        quality: 90,
        targetKb: "",
        suffix: "-restored",
        bgMode: "transparent"
      }
    };

    const createdCanvases: FakeCanvas[] = [];
    const activeOrder: string[] = [];
    let inFlight = 0;
    let maxConcurrency = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async file => {
        inFlight += 1;
        maxConcurrency = Math.max(maxConcurrency, inFlight);
        activeOrder.push(file.name);
        const c = makeFakeCanvas(1200, 1200, `decoded:${file.name}`);
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      applyColor: canvas => {
        const c = makeFakeCanvas(canvas.width, canvas.height, "colored");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      applyTransform: (canvas, transform) => {
        const c = makeFakeCanvas(transform.width, transform.height, "resized");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      runEnhanceWorker: async () => {
        throw new Error("should not be called when enhancement is disabled");
      },
      encodeOutput: async canvas => {
        const blob = new Blob([new Uint8Array([9, 8, 7])], { type: "image/webp" });
        inFlight -= 1;
        return { blob, width: canvas.width, height: canvas.height };
      }
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 3, failed: 0, cancelled: false });
    expect(maxConcurrency).toBe(1);
    expect(activeOrder).toEqual(["shoe-front.jpg", "shoe-side.jpg", "shoe-front.jpg"]);
    expect(updates.get("1")?.outputName).toBe("shoe-front-restored.webp");
    expect(updates.get("2")?.outputName).toBe("shoe-side-restored.webp");
    expect(updates.get("3")?.outputName).toBe("shoe-front-restored-2.webp");
    expect(updates.get("1")?.outputWidth).toBe(1080);
    expect(updates.get("1")?.outputHeight).toBe(1080);

    // Every temporary canvas must be released (width=0, height=0)
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it("flags an oversized (>64 MP) image with a clear reason and completes remaining items", async () => {
    const items = [
      makeQueueItem("ok1", "normal-1.jpg", 1000, 1000),
      makeQueueItem("big", "huge-pano.jpg", 5000, 5000), // 2x upscale -> 10000x10000 = 100 MP > 64 MP
      makeQueueItem("ok2", "normal-2.jpg", 1200, 800)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [createBatchEnhanceStep("span2x", { id: "s1", detailAmount: 45, grainAmount: 14 })]
      }
    };

    const upscaledIds: string[] = [];
    const runner = new BatchQueueRunner({
      decodeFile: async file => {
        const it = items.find(i => i.file === file)!;
        return makeFakeCanvas(it.width, it.height);
      },
      extractRgbaBuffer: canvas => new ArrayBuffer(canvas.width * canvas.height * 4),
      runEnhanceWorker: async ({ width, height, onProgress }) => {
        upscaledIds.push(`${width}x${height}`);
        onProgress(50, "Upscaling 2× · 50%");
        onProgress(100, "Upscaling 2× · 100%");
        return { rgba: new ArrayBuffer(16), width: width * 2, height: height * 2 };
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h, "upscaled"),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 2, failed: 1, cancelled: false });
    expect(upscaledIds).toEqual(["1000x1000", "1200x800"]);
    expect(updates.get("ok1")?.status).toBe("done");
    expect(updates.get("ok1")?.outputWidth).toBe(2000);
    expect(updates.get("big")?.status).toBe("error");
    expect(updates.get("big")?.error).toContain("64 MP");
    expect(updates.get("ok2")?.status).toBe("done");
    expect(updates.get("ok2")?.outputWidth).toBe(2400);
  });

  it("stops cleanly on Cancel during active inference while preserving already completed outputs", async () => {
    const items = [
      makeQueueItem("1", "first.jpg", 400, 400),
      makeQueueItem("2", "second.jpg", 400, 400),
      makeQueueItem("3", "third.jpg", 400, 400)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [createBatchEnhanceStep("span2x", { id: "s1", detailAmount: 45, grainAmount: 14 })]
      }
    };

    const controller = new AbortController();
    let workerCallCount = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(400, 400),
      extractRgbaBuffer: () => new ArrayBuffer(16),
      runEnhanceWorker: async ({ width, height, signal }) => {
        workerCallCount += 1;
        if (workerCallCount === 2) {
          controller.abort();
          if (signal.aborted) throw new BatchCancelledError();
        }
        return { rgba: new ArrayBuffer(16), width: width * 2, height: height * 2 };
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([42])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      controller.signal
    );

    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: true });
    expect(workerCallCount).toBe(2);
    expect(updates.get("1")?.status).toBe("done");
    expect(updates.get("1")?.outputBlob).toBeInstanceOf(Blob);
    expect(updates.get("1")?.appliedRecipeHash).toBe(computeRecipeHash(recipe));
    expect(updates.get("2")?.status).toBe("cancelled");
    expect(updates.has("3")).toBe(false);
  });

  it("delegates sharpen and sharpen_grain modes to runSharpenWorker and releases all canvases", async () => {
    for (const mode of ["sharpen", "sharpen_grain"] as const) {
      const items = [makeQueueItem("1", "portrait.jpg", 640, 480)];
      const recipe: BatchRecipe = {
        ...DEFAULT_BATCH_RECIPE,
        enhancement: {
          enabled: true,
          steps: [createBatchEnhanceStep(mode, { id: "s1", detailAmount: 60, grainAmount: 22 })]
        }
      };

      const createdCanvases: FakeCanvas[] = [];
      const workerCalls: Array<{
        width: number;
        height: number;
        detailPct: number;
        grainPct: number;
        byteLength: number;
        aborted: boolean;
      }> = [];
      const stageLabels: string[] = [];

      const runner = new BatchQueueRunner({
        decodeFile: async () => {
          const c = makeFakeCanvas(640, 480, "decoded");
          createdCanvases.push(c as unknown as FakeCanvas);
          return c;
        },
        extractRgbaBuffer: canvas => new ArrayBuffer(canvas.width * canvas.height * 4),
        runEnhanceWorker: async () => {
          throw new Error("runEnhanceWorker should not be called for sharpen modes");
        },
        runSharpenWorker: async ({ width, height, detailPct, grainPct, imageRgba, signal }) => {
          workerCalls.push({
            width,
            height,
            detailPct,
            grainPct,
            byteLength: imageRgba.byteLength,
            aborted: signal.aborted
          });
          return { rgba: new ArrayBuffer(width * height * 4), width, height };
        },
        createCanvasFromRgba: (_rgba, w, h) => {
          const c = makeFakeCanvas(w, h, "sharpened");
          createdCanvases.push(c as unknown as FakeCanvas);
          return c;
        },
        encodeOutput: async canvas => ({
          blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
          width: canvas.width,
          height: canvas.height
        })
      });

      const updates = new Map<string, BatchItemUpdate>();
      const summary = await runner.run(
        items,
        recipe,
        (id, patch) => {
          if (patch.stageLabel) stageLabels.push(patch.stageLabel);
          updates.set(id, { ...(updates.get(id) ?? {}), ...patch });
        },
        new AbortController().signal
      );

      expect(summary).toEqual({ completed: 1, failed: 0, cancelled: false });
      expect(stageLabels).toContain("Sharpening…");
      expect(workerCalls).toEqual([
        {
          width: 640,
          height: 480,
          detailPct: 60,
          grainPct: mode === "sharpen_grain" ? 22 : 0,
          byteLength: 640 * 480 * 4,
          aborted: false
        }
      ]);
      expect(updates.get("1")?.status).toBe("done");
      expect(updates.get("1")?.outputWidth).toBe(640);
      expect(updates.get("1")?.outputHeight).toBe(480);

      for (const c of createdCanvases) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
    }
  });

  it("cancels cleanly mid-sharpen via AbortSignal, releases workingCanvas, and preserves completed outputs", async () => {
    const items = [
      makeQueueItem("1", "one.jpg", 320, 240),
      makeQueueItem("2", "two.jpg", 320, 240),
      makeQueueItem("3", "three.jpg", 320, 240)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [createBatchEnhanceStep("sharpen_grain", { id: "s1", detailAmount: 50, grainAmount: 18 })]
      }
    };

    const controller = new AbortController();
    const createdCanvases: FakeCanvas[] = [];
    let sharpenCalls = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async file => {
        const c = makeFakeCanvas(320, 240, `decoded:${file.name}`);
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      extractRgbaBuffer: () => new ArrayBuffer(16),
      runEnhanceWorker: async () => {
        throw new Error("should not be called");
      },
      runSharpenWorker: async ({ width, height, signal }) => {
        sharpenCalls += 1;
        if (sharpenCalls === 2) {
          controller.abort();
          if (signal.aborted) throw new BatchCancelledError();
        }
        return { rgba: new ArrayBuffer(16), width, height };
      },
      createCanvasFromRgba: (_rgba, w, h) => {
        const c = makeFakeCanvas(w, h, "sharpened");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([7, 7])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      controller.signal
    );

    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: true });
    expect(sharpenCalls).toBe(2);
    expect(updates.get("1")?.status).toBe("done");
    expect(updates.get("1")?.outputBlob).toBeInstanceOf(Blob);
    expect(updates.get("2")?.status).toBe("cancelled");
    expect(updates.has("3")).toBe(false);

    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it("isolates sharpen worker errors to the failing item and continues the queue", async () => {
    const items = [
      makeQueueItem("1", "a.jpg", 200, 200),
      makeQueueItem("2", "b.jpg", 200, 200),
      makeQueueItem("3", "c.jpg", 200, 200)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [createBatchEnhanceStep("sharpen", { id: "s1", detailAmount: 45, grainAmount: 14 })]
      }
    };

    const createdCanvases: FakeCanvas[] = [];
    let sharpenCalls = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async file => {
        const c = makeFakeCanvas(200, 200, `decoded:${file.name}`);
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      extractRgbaBuffer: () => new ArrayBuffer(16),
      runEnhanceWorker: async () => {
        throw new Error("should not be called");
      },
      runSharpenWorker: async ({ width, height }) => {
        sharpenCalls += 1;
        if (sharpenCalls === 2) {
          throw new Error("Sharpen worker crashed");
        }
        return { rgba: new ArrayBuffer(16), width, height };
      },
      createCanvasFromRgba: (_rgba, w, h) => {
        const c = makeFakeCanvas(w, h, "sharpened");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 2, failed: 1, cancelled: false });
    expect(updates.get("1")?.status).toBe("done");
    expect(updates.get("2")?.status).toBe("error");
    expect(updates.get("2")?.error).toBe("Sharpen worker crashed");
    expect(updates.get("3")?.status).toBe("done");

    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it("executes local cutout with alpha matte refinement and releases intermediate canvases", async () => {
    const items = [makeQueueItem("1", "product.png", 2, 2)];
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      cutout: {
        enabled: true,
        threshold: 50,
        feather: 0
      }
    };

    const createdCanvases: FakeCanvas[] = [];
    // 2x2 opaque red image
    const srcPixels = new Uint8ClampedArray([
      255, 0, 0, 255, 255, 0, 0, 255,
      255, 0, 0, 255, 255, 0, 0, 255
    ]);
    // Top row foreground (255), bottom row background (0)
    const workerAlpha = new Uint8ClampedArray([255, 255, 0, 0]);
    let capturedRgba: Uint8ClampedArray | null = null;
    let cutoutCalls = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async () => {
        const c = makeFakeCanvas(2, 2, "decoded");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      extractRgbaBuffer: () => srcPixels.buffer.slice(0),
      runCutoutWorker: async ({ width, height, onProgress }) => {
        cutoutCalls += 1;
        onProgress(50, "Removing background · 50%");
        return { alpha: workerAlpha.buffer.slice(0), width, height };
      },
      runEnhanceWorker: async () => {
        throw new Error("should not call enhance");
      },
      createCanvasFromRgba: (rgba, w, h) => {
        capturedRgba = new Uint8ClampedArray(rgba);
        const c = makeFakeCanvas(w, h, "cutout");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: false });
    expect(cutoutCalls).toBe(1);
    expect(capturedRgba).not.toBeNull();
    // Pixel 0 & 1 keep alpha 255; pixel 2 & 3 become alpha 0 while preserving RGB
    expect(Array.from(capturedRgba!)).toEqual([
      255, 0, 0, 255, 255, 0, 0, 255,
      255, 0, 0, 0, 255, 0, 0, 0
    ]);
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it("applies optional cutout shiftEdge and decontaminate settings in BatchQueueRunner", async () => {
    const items = [makeQueueItem("1", "hair.png", 5, 1)];
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      cutout: { enabled: true, threshold: 50, feather: 0, shiftEdge: 1, decontaminate: 100 },
      enhancement: { enabled: false, steps: [] }
    };

    const srcPixels = new Uint8ClampedArray([
      20, 20, 20, 255,
      20, 20, 20, 255,
      140, 140, 140, 255,
      255, 255, 255, 255,
      255, 255, 255, 255
    ]);
    const workerAlpha = new Uint8ClampedArray([255, 255, 128, 0, 0]);
    let capturedRgba: Uint8ClampedArray | null = null;

    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(5, 1, "decoded"),
      extractRgbaBuffer: () => srcPixels.buffer.slice(0),
      runCutoutWorker: async ({ width, height }) => ({
        alpha: workerAlpha.buffer.slice(0),
        width,
        height
      }),
      runEnhanceWorker: async () => {
        throw new Error("should not call enhance");
      },
      createCanvasFromRgba: (rgba, w, h) => {
        capturedRgba = new Uint8ClampedArray(rgba);
        return makeFakeCanvas(w, h, "cutout");
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const summary = await runner.run(items, recipe, () => {}, new AbortController().signal);
    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: false });
    expect(capturedRgba).not.toBeNull();
    // +1px shiftEdge dilates pixel 2 to 255 and pixel 3 to 128; 100% decontamination pulls pixel 3 RGB toward dark foreground
    expect(capturedRgba![2 * 4 + 3]).toBe(255);
    expect(capturedRgba![3 * 4 + 3]).toBe(128);
    expect(capturedRgba![3 * 4]).toBeLessThan(120);
  });

  it("aborts cleanly during ORMBG cutout inference and preserves already completed items", async () => {
    const items = [
      makeQueueItem("1", "item-1.png", 2, 2),
      makeQueueItem("2", "item-2.png", 2, 2),
      makeQueueItem("3", "item-3.png", 2, 2)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      cutout: { enabled: true, threshold: 50, feather: 1 }
    };

    const controller = new AbortController();
    let cutoutCalls = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(2, 2),
      extractRgbaBuffer: () => new Uint8ClampedArray(16).fill(255).buffer,
      runCutoutWorker: async ({ width, height, signal }) => {
        cutoutCalls += 1;
        if (cutoutCalls === 2) {
          controller.abort();
          if (signal.aborted) throw new BatchCancelledError();
        }
        return { alpha: new Uint8ClampedArray(width * height).fill(255).buffer, width, height };
      },
      runEnhanceWorker: async () => {
        throw new Error("should not call enhance");
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h, "cutout"),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([7, 8])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      controller.signal
    );

    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: true });
    expect(cutoutCalls).toBe(2);
    expect(updates.get("1")?.status).toBe("done");
    expect(updates.get("1")?.outputBlob).toBeInstanceOf(Blob);
    expect(updates.get("2")?.status).toBe("cancelled");
    expect(updates.has("3")).toBe(false);
  });

  it("applies watermark after transform so text scales against final output dimensions", async () => {
    const items = [makeQueueItem("1", "social.jpg", 2000, 1500)];
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      transform: {
        enabled: true,
        resizeEnabled: true,
        width: 1080,
        height: 1080,
        mode: "fit",
        rotateDeg: 0,
        flipH: false,
        flipV: false
      },
      watermark: {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        kind: "text",
        layout: "single",
        text: "KROMA STUDIO",
        position: "bottom-right",
        fontSize: 36,
        opacity: 75,
        color: "#ffffff",
        strokeColor: "#000000"
      }
    };

    const stageOrder: string[] = [];
    let watermarkInputDims: { w: number; h: number } | null = null;
    const createdCanvases: FakeCanvas[] = [];

    const runner = new BatchQueueRunner({
      decodeFile: async () => {
        const c = makeFakeCanvas(2000, 1500, "decoded");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      runEnhanceWorker: async () => {
        throw new Error("should not call enhance");
      },
      applyTransform: (_canvas, transform) => {
        stageOrder.push("transform");
        const c = makeFakeCanvas(transform.width, transform.height, "transformed");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      applyWatermark: (canvas, watermark) => {
        stageOrder.push(`watermark:${watermark.text}`);
        watermarkInputDims = { w: canvas.width, h: canvas.height };
        const c = makeFakeCanvas(canvas.width, canvas.height, "watermarked");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      encodeOutput: async canvas => {
        stageOrder.push("encode");
        return {
          blob: new Blob([new Uint8Array([1, 2])], { type: "image/webp" }),
          width: canvas.width,
          height: canvas.height
        };
      }
    });

    const summary = await runner.run(
      items,
      recipe,
      () => {},
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: false });
    expect(stageOrder).toEqual(["transform", "watermark:KROMA STUDIO", "encode"]);
    expect(watermarkInputDims).toEqual({ w: 1080, h: 1080 });
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it("prefers explicit async applySharpen override over runSharpenWorker and avoids redundant buffer copies in defaultExtractRgbaBuffer", async () => {
    const items = [makeQueueItem("1", "override.jpg", 100, 100)];
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [createBatchEnhanceStep("sharpen_grain", { id: "s1", detailAmount: 35, grainAmount: 10 })]
      }
    };

    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    let workerCalled = false;

    const overrideRunner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(100, 100, "decoded"),
      runEnhanceWorker: async () => {
        throw new Error("should not be called");
      },
      runSharpenWorker: async () => {
        workerCalled = true;
        return { rgba: new ArrayBuffer(16), width: 100, height: 100 };
      },
      applySharpen: async (canvas, _detail, _grain, signal) => {
        receivedSignal = signal;
        return makeFakeCanvas(canvas.width, canvas.height, "override");
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const overrideSummary = await overrideRunner.run(items, recipe, () => {}, controller.signal);
    expect(overrideSummary).toEqual({ completed: 1, failed: 0, cancelled: false });
    expect(workerCalled).toBe(false);
    expect(receivedSignal).toBe(controller.signal);

    // Verify defaultExtractRgbaBuffer returns imgData.data.buffer directly (zero copy)
    const sourceData = new Uint8ClampedArray(4 * 4 * 4);
    let transferredBuffer: ArrayBuffer | null = null;
    const zeroCopyCanvas = {
      width: 4,
      height: 4,
      getContext: () => ({
        getImageData: () => ({ data: sourceData })
      })
    } as unknown as HTMLCanvasElement;

    const zeroCopyRunner = new BatchQueueRunner({
      decodeFile: async () => zeroCopyCanvas,
      runEnhanceWorker: async () => {
        throw new Error("should not be called");
      },
      runSharpenWorker: async ({ imageRgba, width, height }) => {
        transferredBuffer = imageRgba;
        return { rgba: new ArrayBuffer(width * height * 4), width, height };
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h, "sharpened"),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const zeroCopySummary = await zeroCopyRunner.run(items, recipe, () => {}, new AbortController().signal);
    expect(zeroCopySummary).toEqual({ completed: 1, failed: 0, cancelled: false });
    expect(transferredBuffer).toBe(sourceData.buffer);
  });

  it("runs 1x AI denoise and AI face restore in batch preserving dimensions and handling zero-face items cleanly", async () => {
    const items = [
      makeQueueItem("p1", "portrait-1.jpg", 640, 480),
      makeQueueItem("p2", "landscape-2.jpg", 800, 600)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [
          createBatchEnhanceStep("face_restore", {
            id: "s1",
            detailAmount: 45,
            grainAmount: 14,
            blendAmount: 85,
            fidelityAmount: 70
          })
        ]
      }
    };

    const calls: Array<{ modelKey: string; blendPct?: number; fidelityPct?: number }> = [];
    const runner = new BatchQueueRunner({
      decodeFile: async file => {
        const it = items.find(i => i.file === file)!;
        return makeFakeCanvas(it.width, it.height);
      },
      extractRgbaBuffer: canvas => new ArrayBuffer(canvas.width * canvas.height * 4),
      runEnhanceWorker: async ({ modelKey, width, height, blendPct, fidelityPct, onProgress }) => {
        calls.push({ modelKey, blendPct, fidelityPct });
        onProgress(100, "Restoring faces · 100%");
        return {
          rgba: new ArrayBuffer(16),
          width,
          height,
          facesDetected: width === 640 ? 2 : 0
        };
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h, "restored"),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 2, failed: 0, cancelled: false });
    expect(calls).toEqual([
      { modelKey: "face_restore", blendPct: 85, fidelityPct: 70 },
      { modelKey: "face_restore", blendPct: 85, fidelityPct: 70 }
    ]);
    expect(updates.get("p1")?.status).toBe("done");
    expect(updates.get("p1")?.stageLabel).toBe("Done");
    expect(updates.get("p1")?.outputWidth).toBe(640);
    expect(updates.get("p2")?.status).toBe("done");
    expect(updates.get("p2")?.stageLabel).toBe("Done · No faces found");
    expect(updates.get("p2")?.outputWidth).toBe(800);
  });

  it("executes chained enhancement steps (denoise -> face_restore -> span2x) in order, reports per-step progress, and releases intermediate canvases", async () => {
    const items = [makeQueueItem("1", "family-scan.jpg", 600, 400)];
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [
          createBatchEnhanceStep("denoise", { id: "s1", blendAmount: 65 }),
          createBatchEnhanceStep("face_restore", { id: "s2", fidelityAmount: 75, blendAmount: 90 }),
          createBatchEnhanceStep("sharpen", { id: "s-disabled", enabled: false, detailAmount: 80 }),
          createBatchEnhanceStep("span2x", { id: "s3" })
        ]
      }
    };

    const createdCanvases: FakeCanvas[] = [];
    const workerCalls: Array<{ modelKey: string; w: number; h: number; blendPct?: number; fidelityPct?: number }> = [];
    const stageLabels: string[] = [];

    const runner = new BatchQueueRunner({
      decodeFile: async () => {
        const c = makeFakeCanvas(600, 400, "decoded");
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      extractRgbaBuffer: canvas => new ArrayBuffer(canvas.width * canvas.height * 4),
      runEnhanceWorker: async ({ modelKey, width, height, blendPct, fidelityPct, onProgress }) => {
        workerCalls.push({ modelKey, w: width, h: height, blendPct, fidelityPct });
        onProgress(50, modelKey === "face_restore" ? "Restoring faces · 50%" : "");
        const scale = modelKey === "span2x" ? 2 : 1;
        return {
          rgba: new ArrayBuffer(16),
          width: width * scale,
          height: height * scale,
          facesDetected: modelKey === "face_restore" ? 1 : undefined
        };
      },
      createCanvasFromRgba: (_rgba, w, h) => {
        const c = makeFakeCanvas(w, h, `step:${w}x${h}`);
        createdCanvases.push(c as unknown as FakeCanvas);
        return c;
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => {
        if (patch.stageLabel) stageLabels.push(patch.stageLabel);
        updates.set(id, { ...(updates.get(id) ?? {}), ...patch });
      },
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: false });
    expect(workerCalls).toEqual([
      { modelKey: "denoise", w: 600, h: 400, blendPct: 65, fidelityPct: 70 },
      { modelKey: "face_restore", w: 600, h: 400, blendPct: 90, fidelityPct: 75 },
      { modelKey: "span2x", w: 600, h: 400, blendPct: 85, fidelityPct: 70 }
    ]);
    expect(stageLabels.some(l => l.startsWith("Step 1/3 · Denoising"))).toBe(true);
    expect(stageLabels.some(l => l.startsWith("Step 2/3 · Restoring faces"))).toBe(true);
    expect(stageLabels.some(l => l.startsWith("Step 3/3 · Upscaling 2×"))).toBe(true);
    expect(updates.get("1")?.outputWidth).toBe(1200);
    expect(updates.get("1")?.outputHeight).toBe(800);
    // 1 decoded + 3 step outputs = 4 canvases, all released
    expect(createdCanvases).toHaveLength(4);
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it("rejects chained upscalers (2x + 4x = 8x) exceeding 64 MP before decoding", async () => {
    const items = [makeQueueItem("huge", "catalog.jpg", 1200, 1200)]; // 1200*8 = 9600 => 92.16 MP > 64 MP
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [
          createBatchEnhanceStep("span2x", { id: "s1" }),
          createBatchEnhanceStep("span4x", { id: "s2" })
        ]
      }
    };

    expect(computeCumulativeUpscaleFactor(recipe)).toBe(8);

    const decodeFile = vi.fn(async () => makeFakeCanvas(1200, 1200));
    const runEnhanceWorker = vi.fn();

    const runner = new BatchQueueRunner({
      decodeFile,
      runEnhanceWorker
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 0, failed: 1, cancelled: false });
    expect(decodeFile).not.toHaveBeenCalled();
    expect(runEnhanceWorker).not.toHaveBeenCalled();
    expect(updates.get("huge")?.status).toBe("error");
    expect(updates.get("huge")?.error).toContain("64 MP");
    expect(updates.get("huge")?.error).toContain("8×");
  });

  it("caches decoded logo image once per batch run and passes it to applyWatermark for every item", async () => {
    const items = [
      makeQueueItem("1", "prod-1.jpg", 800, 600),
      makeQueueItem("2", "prod-2.jpg", 800, 600),
      makeQueueItem("3", "prod-3.jpg", 800, 600)
    ];
    const sampleLogoDataUrl = "data:image/png;base64,iVBORw0KGgo=";
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      watermark: {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        kind: "logo",
        layout: "tiled",
        logoDataUrl: sampleLogoDataUrl,
        logoName: "brand-mark.png",
        logoScale: 18,
        opacity: 45
      }
    };

    const fakeLogo = { naturalWidth: 128, naturalHeight: 64 } as unknown as CanvasImageSource;
    const decodeWatermarkLogo = vi.fn(async () => fakeLogo);
    const receivedLogos: Array<CanvasImageSource | null | undefined> = [];

    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(800, 600),
      runEnhanceWorker: async () => {
        throw new Error("should not call enhance");
      },
      decodeWatermarkLogo,
      applyWatermark: (canvas, _wm, logoImg) => {
        receivedLogos.push(logoImg);
        return makeFakeCanvas(canvas.width, canvas.height, "watermarked");
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const summary = await runner.run(items, recipe, () => {}, new AbortController().signal);
    expect(summary).toEqual({ completed: 3, failed: 0, cancelled: false });
    expect(decodeWatermarkLogo).toHaveBeenCalledTimes(1);
    expect(decodeWatermarkLogo).toHaveBeenCalledWith(sampleLogoDataUrl);
    expect(receivedLogos).toEqual([fakeLogo, fakeLogo, fakeLogo]);
  });

  it("renders logo single-anchor, logo tiled, and text tiled watermarks in defaultApplyWatermark", () => {
    const drawImageCalls: Array<{ img: unknown; args: number[] }> = [];
    const fillTextCalls: Array<{ text: string; x: number; y: number }> = [];
    const rotateCalls: number[] = [];

    const mockCtx = {
      globalAlpha: 1,
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "low",
      font: "",
      textAlign: "",
      textBaseline: "",
      lineJoin: "",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn((rad: number) => rotateCalls.push(rad)),
      measureText: vi.fn((t: string) => ({ width: t.length * 14 })),
      drawImage: vi.fn((img: unknown, ...args: number[]) => drawImageCalls.push({ img, args })),
      fillText: vi.fn((text: string, x: number, y: number) => fillTextCalls.push({ text, x, y })),
      strokeText: vi.fn()
    };

    const origDocument = globalThis.document;
    globalThis.document = {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: () => mockCtx
      }))
    } as unknown as Document;

    try {
      const src = makeFakeCanvas(1000, 800, "src");
      const logo = { naturalWidth: 200, naturalHeight: 100 } as unknown as CanvasImageSource;

      // 1. Single-anchor logo watermark (bottom-right)
      drawImageCalls.length = 0;
      const singleLogoOut = defaultApplyWatermark(
        src,
        {
          ...DEFAULT_BATCH_RECIPE.watermark,
          enabled: true,
          kind: "logo",
          layout: "single",
          position: "bottom-right",
          logoScale: 20,
          opacity: 60
        },
        logo
      );
      expect(singleLogoOut.width).toBe(1000);
      expect(singleLogoOut.height).toBe(800);
      // 1st drawImage copies src, 2nd draws logo
      expect(drawImageCalls).toHaveLength(2);
      expect(drawImageCalls[1].img).toBe(logo);
      // 20% of min(1000,800)=800 => 160px wide, 80px tall (2:1 aspect)
      expect(drawImageCalls[1].args[2]).toBe(160);
      expect(drawImageCalls[1].args[3]).toBe(80);
      expect(mockCtx.globalAlpha).toBeCloseTo(0.6);

      // 2. Tiled logo watermark
      drawImageCalls.length = 0;
      rotateCalls.length = 0;
      defaultApplyWatermark(
        src,
        {
          ...DEFAULT_BATCH_RECIPE.watermark,
          enabled: true,
          kind: "logo",
          layout: "tiled",
          logoScale: 18,
          opacity: 45,
          tileSpacing: 150,
          tileAngle: -30
        },
        logo
      );
      expect(drawImageCalls.length).toBeGreaterThan(5);
      expect(rotateCalls).toHaveLength(1);
      expect(rotateCalls[0]).toBeCloseTo((-30 * Math.PI) / 180);

      // 3. Tiled text watermark
      fillTextCalls.length = 0;
      rotateCalls.length = 0;
      defaultApplyWatermark(src, {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        kind: "text",
        layout: "tiled",
        text: "PROOF",
        fontSize: 40,
        opacity: 35,
        tileSpacing: 140,
        tileAngle: -25
      });
      expect(fillTextCalls.length).toBeGreaterThan(5);
      expect(fillTextCalls[0].text).toBe("PROOF");
      expect(rotateCalls[0]).toBeCloseTo((-25 * Math.PI) / 180);
    } finally {
      globalThis.document = origDocument;
    }
  });
});

describe("computeRecipeHash & isBatchItemOutdated", () => {
  it("produces deterministic hashes for identical recipes regardless of property insertion order", () => {
    const hashA = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const reordered: BatchRecipe = {
      watermark: DEFAULT_BATCH_RECIPE.watermark,
      cutout: DEFAULT_BATCH_RECIPE.cutout,
      export: {
        customBg: DEFAULT_BATCH_RECIPE.export.customBg,
        bgMode: DEFAULT_BATCH_RECIPE.export.bgMode,
        sequencePad: DEFAULT_BATCH_RECIPE.export.sequencePad,
        sequenceStart: DEFAULT_BATCH_RECIPE.export.sequenceStart,
        namingTemplate: DEFAULT_BATCH_RECIPE.export.namingTemplate,
        suffix: DEFAULT_BATCH_RECIPE.export.suffix,
        targetKb: DEFAULT_BATCH_RECIPE.export.targetKb,
        quality: DEFAULT_BATCH_RECIPE.export.quality,
        format: DEFAULT_BATCH_RECIPE.export.format,
        metadataPolicy: DEFAULT_BATCH_RECIPE.export.metadataPolicy
      },
      transform: {
        flipV: DEFAULT_BATCH_RECIPE.transform.flipV,
        flipH: DEFAULT_BATCH_RECIPE.transform.flipH,
        rotateDeg: DEFAULT_BATCH_RECIPE.transform.rotateDeg,
        mode: DEFAULT_BATCH_RECIPE.transform.mode,
        height: DEFAULT_BATCH_RECIPE.transform.height,
        width: DEFAULT_BATCH_RECIPE.transform.width,
        resizeEnabled: DEFAULT_BATCH_RECIPE.transform.resizeEnabled,
        enabled: DEFAULT_BATCH_RECIPE.transform.enabled
      },
      color: {
        adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments },
        enabled: DEFAULT_BATCH_RECIPE.color.enabled
      },
      enhancement: {
        steps: DEFAULT_BATCH_RECIPE.enhancement.steps.map(s => ({
          saturationAmount: s.saturationAmount,
          fidelityAmount: s.fidelityAmount,
          blendAmount: s.blendAmount,
          grainAmount: s.grainAmount,
          detailAmount: s.detailAmount,
          enabled: s.enabled,
          mode: s.mode,
          id: s.id
        })),
        enabled: DEFAULT_BATCH_RECIPE.enhancement.enabled
      }
    };

    const hashB = computeRecipeHash(reordered);
    expect(hashA).toMatch(/^[0-9a-f]{16}$/);
    expect(hashB).toBe(hashA);
  });

  it("changes hash when any recipe section, enhancement step, watermark, cutout, tone recovery, or customBg field changes", () => {
    const base = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const variants: BatchRecipe[] = [
      // Cutout fields
      { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, enabled: true } },
      { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, threshold: 62 } },
      { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, feather: 5 } },
      // Enhancement chain fields
      { ...DEFAULT_BATCH_RECIPE, enhancement: { ...DEFAULT_BATCH_RECIPE.enhancement, enabled: true } },
      {
        ...DEFAULT_BATCH_RECIPE,
        enhancement: {
          enabled: false,
          steps: [{ ...DEFAULT_BATCH_RECIPE.enhancement.steps[0], blendAmount: 60 }]
        }
      },
      {
        ...DEFAULT_BATCH_RECIPE,
        enhancement: {
          enabled: false,
          steps: [{ ...DEFAULT_BATCH_RECIPE.enhancement.steps[0], fidelityAmount: 55 }]
        }
      },
      {
        ...DEFAULT_BATCH_RECIPE,
        enhancement: {
          enabled: false,
          steps: [
            DEFAULT_BATCH_RECIPE.enhancement.steps[0],
            createBatchEnhanceStep("denoise", { id: "step-2" })
          ]
        }
      },
      // Watermark fields (including logo & tiled settings)
      { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, enabled: true } },
      { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, kind: "logo" } },
      { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, layout: "tiled" } },
      { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, opacity: 45 } },
      { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, logoScale: 24 } },
      { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, tileSpacing: 180 } },
      { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, tileAngle: -15 } },
      {
        ...DEFAULT_BATCH_RECIPE,
        watermark: {
          ...DEFAULT_BATCH_RECIPE.watermark,
          logoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
          logoName: "brand.png"
        }
      },
      // All 5 tone recovery fields + grayscale
      {
        ...DEFAULT_BATCH_RECIPE,
        color: { enabled: true, adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, shadows: 14 } }
      },
      {
        ...DEFAULT_BATCH_RECIPE,
        color: { enabled: true, adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, highlights: -12 } }
      },
      {
        ...DEFAULT_BATCH_RECIPE,
        color: { enabled: true, adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, whites: 8 } }
      },
      {
        ...DEFAULT_BATCH_RECIPE,
        color: { enabled: true, adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, blacks: -6 } }
      },
      {
        ...DEFAULT_BATCH_RECIPE,
        color: { enabled: true, adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, vibrance: 16 } }
      },
      {
        ...DEFAULT_BATCH_RECIPE,
        color: { enabled: true, adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, grayscale: true } }
      },
      // Transform & export.customBg
      { ...DEFAULT_BATCH_RECIPE, transform: { ...DEFAULT_BATCH_RECIPE.transform, enabled: true, rotateDeg: 90 } },
      { ...DEFAULT_BATCH_RECIPE, export: { ...DEFAULT_BATCH_RECIPE.export, suffix: "-v2" } },
      { ...DEFAULT_BATCH_RECIPE, export: { ...DEFAULT_BATCH_RECIPE.export, customBg: "#112233" } }
    ];

    for (const variant of variants) {
      expect(computeRecipeHash(variant)).not.toBe(base);
    }

    // Reordering steps in enhancement chain changes the hash
    const stepA = createBatchEnhanceStep("denoise", { id: "a" });
    const stepB = createBatchEnhanceStep("face_restore", { id: "b" });
    const orderAB = computeRecipeHash({
      ...DEFAULT_BATCH_RECIPE,
      enhancement: { enabled: true, steps: [stepA, stepB] }
    });
    const orderBA = computeRecipeHash({
      ...DEFAULT_BATCH_RECIPE,
      enhancement: { enabled: true, steps: [stepB, stepA] }
    });
    expect(orderAB).not.toBe(orderBA);
  });

  it("flags completed items as outdated only when appliedRecipeHash differs from current hash", () => {
    const originalHash = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const updatedHash = computeRecipeHash({
      ...DEFAULT_BATCH_RECIPE,
      export: { ...DEFAULT_BATCH_RECIPE.export, format: "image/png" }
    });

    const doneItem: BatchQueueItem = {
      ...makeQueueItem("1", "photo.png"),
      status: "done",
      outputBlob: new Blob([new Uint8Array([1])]),
      appliedRecipeHash: originalHash
    };
    const queuedItem = makeQueueItem("2", "next.png");

    expect(isBatchItemOutdated(doneItem, originalHash)).toBe(false);
    expect(isBatchItemOutdated(doneItem, updatedHash)).toBe(true);
    expect(isBatchItemOutdated(queuedItem, updatedHash)).toBe(false);
  });

  it("changes hash and flags completed items outdated when any cutout, watermark, customBg, blend, fidelity, or Tone Recovery field changes", () => {
    const baseHash = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const doneItem: BatchQueueItem = {
      ...makeQueueItem("done-1", "product.png"),
      status: "done",
      outputBlob: new Blob([new Uint8Array([1, 2])]),
      appliedRecipeHash: baseHash
    };

    const mutatedRecipes: Array<[string, BatchRecipe]> = [
      ["cutout.enabled", { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, enabled: true } }],
      ["cutout.threshold", { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, threshold: 62 } }],
      ["cutout.feather", { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, feather: 5 } }],
      ["cutout.shiftEdge", { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, shiftEdge: -3 } }],
      ["cutout.decontaminate", { ...DEFAULT_BATCH_RECIPE, cutout: { ...DEFAULT_BATCH_RECIPE.cutout, decontaminate: 65 } }],
      ["watermark.enabled", { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, enabled: true } }],
      ["watermark.text", { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, text: "ACME STUDIO" } }],
      ["watermark.position", { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, position: "top-left" } }],
      ["watermark.fontSize", { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, fontSize: 44 } }],
      ["watermark.opacity", { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, opacity: 45 } }],
      ["watermark.color", { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, color: "#ff0000" } }],
      ["watermark.strokeColor", { ...DEFAULT_BATCH_RECIPE, watermark: { ...DEFAULT_BATCH_RECIPE.watermark, strokeColor: "#112233" } }],
      ["export.customBg", { ...DEFAULT_BATCH_RECIPE, export: { ...DEFAULT_BATCH_RECIPE.export, customBg: "#123456" } }],
      [
        "enhancement.steps.blendAmount",
        {
          ...DEFAULT_BATCH_RECIPE,
          enhancement: {
            ...DEFAULT_BATCH_RECIPE.enhancement,
            steps: [createBatchEnhanceStep("face_restore", { blendAmount: 50 })]
          }
        }
      ],
      [
        "enhancement.steps.fidelityAmount",
        {
          ...DEFAULT_BATCH_RECIPE,
          enhancement: {
            ...DEFAULT_BATCH_RECIPE.enhancement,
            steps: [createBatchEnhanceStep("face_restore", { fidelityAmount: 35 })]
          }
        }
      ],
      [
        "color.adjustments.shadows",
        {
          ...DEFAULT_BATCH_RECIPE,
          color: { ...DEFAULT_BATCH_RECIPE.color, adjustments: { ...DEFAULT_ADJUSTMENTS, shadows: 18 } }
        }
      ],
      [
        "color.adjustments.highlights",
        {
          ...DEFAULT_BATCH_RECIPE,
          color: { ...DEFAULT_BATCH_RECIPE.color, adjustments: { ...DEFAULT_ADJUSTMENTS, highlights: -22 } }
        }
      ],
      [
        "color.adjustments.whites",
        {
          ...DEFAULT_BATCH_RECIPE,
          color: { ...DEFAULT_BATCH_RECIPE.color, adjustments: { ...DEFAULT_ADJUSTMENTS, whites: 14 } }
        }
      ],
      [
        "color.adjustments.blacks",
        {
          ...DEFAULT_BATCH_RECIPE,
          color: { ...DEFAULT_BATCH_RECIPE.color, adjustments: { ...DEFAULT_ADJUSTMENTS, blacks: -12 } }
        }
      ],
      [
        "color.adjustments.vibrance",
        {
          ...DEFAULT_BATCH_RECIPE,
          color: { ...DEFAULT_BATCH_RECIPE.color, adjustments: { ...DEFAULT_ADJUSTMENTS, vibrance: 25 } }
        }
      ]
    ];

    for (const [label, mutated] of mutatedRecipes) {
      const nextHash = computeRecipeHash(mutated);
      expect(nextHash, `expected ${label} to change recipe hash`).not.toBe(baseHash);
      expect(isBatchItemOutdated(doneItem, nextHash), `expected ${label} to mark item outdated`).toBe(true);
    }
  });
});

describe("Batch telemetry & WorkerInferenceError capture", () => {
  it("computes aggregate batch progress and omits ETA until at least one item completes", () => {
    expect(computeBatchProgressPct(0, 0, 4)).toBe(0);
    expect(computeBatchProgressPct(1, 64, 4)).toBe(41);
    expect(computeBatchProgressPct(4, 0, 4)).toBe(100);
    expect(computeBatchProgressPct(0, 50, 0)).toBe(0);

    // No completed items yet -> ETA must be null to avoid initial spikes
    expect(computeBatchEtaMs([], 0, 50, 4)).toBeNull();
    expect(formatBatchEta(null)).toBeNull();

    // Rolling average over completed items: avg = 10s, remaining work = 4 - 1 - 0.5 = 2.5 -> 25s
    const etaMs = computeBatchEtaMs([8000, 12000], 1, 50, 4);
    expect(etaMs).toBe(25000);
    expect(formatBatchEta(etaMs)).toBe("~25s left");
    expect(formatBatchEta(125000)).toBe("~2m 5s left");
    expect(formatBatchEta(120000)).toBe("~2m left");
  });

  it("captures structured WorkerInferenceError payloads in BatchQueueRunner.run while preserving completed outputs", async () => {
    const items = [
      makeQueueItem("1", "product-01.png", 400, 400),
      makeQueueItem("2", "product-02.png", 400, 400),
      makeQueueItem("3", "product-03.png", 400, 400)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        ...DEFAULT_BATCH_RECIPE.enhancement,
        enabled: true,
        steps: [createBatchEnhanceStep("span2x", { id: "step-span2x" })]
      }
    };

    let calls = 0;
    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(400, 400),
      extractRgbaBuffer: () => new ArrayBuffer(16),
      runEnhanceWorker: async ({ width, height }) => {
        calls += 1;
        if (calls === 2) {
          throw new WorkerInferenceError({
            message: "GPU buffer allocation failed",
            code: "webgpu_oom",
            operation: "enhance",
            modelKey: "span2x",
            engine: "webgpu"
          });
        }
        return { rgba: new ArrayBuffer(16), width: width * 2, height: height * 2 };
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, patch) => updates.set(id, { ...(updates.get(id) ?? {}), ...patch }),
      new AbortController().signal
    );

    expect(summary.completed).toBe(2);
    expect(summary.failed).toBe(1);
    expect(summary.cancelled).toBe(false);
    expect(summary.lastInferenceError).toEqual({
      itemId: "2",
      itemName: "product-02.png",
      error: {
        message: "GPU buffer allocation failed",
        code: "webgpu_oom",
        operation: "enhance",
        modelKey: "span2x",
        engine: "webgpu"
      }
    });
    expect(updates.get("1")?.status).toBe("done");
    expect(updates.get("2")?.status).toBe("error");
    expect(updates.get("2")?.inferenceError?.code).toBe("webgpu_oom");
    expect(updates.get("3")?.status).toBe("done");
  });
});

describe("Custom backdrop flattening without resize", () => {
  it("resolves custom hex, white, black, and JPEG fallback backdrops", () => {
    expect(resolveEffectiveBg("image/webp", "custom", "#F4F4F5")).toBe("#f4f4f5");
    expect(resolveEffectiveBg("image/png", "custom", "#abc")).toBe("#aabbcc");
    expect(resolveEffectiveBg("image/png", "custom", "not-a-color")).toBe("#ffffff");
    expect(resolveEffectiveBg("image/webp", "white")).toBe("#ffffff");
    expect(resolveEffectiveBg("image/webp", "black")).toBe("#000000");
    expect(resolveEffectiveBg("image/webp", "transparent")).toBe("transparent");
    expect(resolveEffectiveBg("image/jpeg", "transparent")).toBe("#ffffff");
    expect(normalizeHexColor("#12Ab34")).toBe("#12ab34");
  });

  it("composites non-transparent effectiveBg onto a flattened canvas before encoding even without resize", async () => {
    const fillCalls: Array<{ fillStyle: string; w: number; h: number }> = [];
    let drawImageCalledWith: unknown = null;
    const createdCanvases: Array<{ width: number; height: number }> = [];

    const mockFlatCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: "",
        fillRect(_x: number, _y: number, w: number, h: number) {
          fillCalls.push({ fillStyle: this.fillStyle, w, h });
        },
        drawImage(src: unknown) {
          drawImageCalledWith = src;
        }
      }),
      toBlob(cb: (b: Blob | null) => void, format?: string) {
        cb(new Blob([new Uint8Array([10, 20, 30])], { type: format || "image/webp" }));
      }
    };

    const origDocument = globalThis.document;
    globalThis.document = {
      createElement: vi.fn(() => {
        createdCanvases.push(mockFlatCanvas);
        return mockFlatCanvas;
      })
    } as unknown as Document;

    try {
      const sourceCanvas = {
        width: 320,
        height: 240,
        toBlob: vi.fn()
      } as unknown as HTMLCanvasElement;

      const res = await encodeCanvasWithTargetSize(
        sourceCanvas,
        "image/webp",
        90,
        0,
        "fit",
        "#f4f4f5"
      );

      expect(res.width).toBe(320);
      expect(res.height).toBe(240);
      expect(res.blob.size).toBe(3);
      expect(fillCalls).toEqual([{ fillStyle: "#f4f4f5", w: 320, h: 240 }]);
      expect(drawImageCalledWith).toBe(sourceCanvas);
      // Source canvas must not be encoded directly when flattening
      expect(sourceCanvas.toBlob).not.toHaveBeenCalled();
      // Flattened canvas must be released after encoding
      expect(createdCanvases[0].width).toBe(0);
      expect(createdCanvases[0].height).toBe(0);
    } finally {
      globalThis.document = origDocument;
    }
  });
});

describe("Batch preset persistence and validation", () => {
  function createMemoryStorage(): Storage {
    const store = new Map<string, string>();
    return {
      get length() {
        return store.size;
      },
      clear() {
        store.clear();
      },
      getItem(key: string) {
        return store.get(key) ?? null;
      },
      key(index: number) {
        return Array.from(store.keys())[index] ?? null;
      },
      removeItem(key: string) {
        store.delete(key);
      },
      setItem(key: string, value: string) {
        store.set(key, value);
      }
    };
  }

  it("ships valid built-in starter presets", () => {
    expect(BUILTIN_BATCH_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const preset of BUILTIN_BATCH_PRESETS) {
      expect(preset.builtIn).toBe(true);
      expect(preset.name.length).toBeGreaterThan(0);
      expect(sanitizeBatchRecipe(preset.recipe)).toEqual(preset.recipe);
    }
  });

  it("persists and restores active recipe and named user presets across reloads", () => {
    const storage = createMemoryStorage();
    const customRecipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      cutout: { ...DEFAULT_BATCH_RECIPE.cutout, enabled: true, threshold: 42, feather: 1.5 },
      watermark: {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        text: "ACME SHOP",
        position: "top-left",
        opacity: 60
      },
      export: {
        ...DEFAULT_BATCH_RECIPE.export,
        bgMode: "custom",
        customBg: "#112233",
        suffix: "-shop"
      }
    };

    saveActiveBatchRecipe(customRecipe, storage);
    const restored = loadActiveBatchRecipe(storage);
    expect(restored).toEqual(customRecipe);

    const { preset } = upsertUserBatchPreset("My Shop Cutout", customRecipe, storage);
    const loadedPresets = loadUserBatchPresets(storage);
    expect(loadedPresets).toHaveLength(1);
    expect(loadedPresets[0].name).toBe("My Shop Cutout");
    expect(loadedPresets[0].recipe).toEqual(customRecipe);

    const afterDelete = deleteUserBatchPreset(preset.id, storage);
    expect(afterDelete).toHaveLength(0);
    expect(loadUserBatchPresets(storage)).toHaveLength(0);
  });

  it("falls back safely on corrupted or out-of-range persisted JSON", () => {
    const storage = createMemoryStorage();
    storage.setItem(ACTIVE_RECIPE_STORAGE_KEY, "{not valid json");
    expect(loadActiveBatchRecipe(storage)).toEqual(DEFAULT_BATCH_RECIPE);

    storage.setItem(
      ACTIVE_RECIPE_STORAGE_KEY,
      JSON.stringify({
        cutout: { enabled: true, threshold: 999, feather: -5, shiftEdge: 99, decontaminate: -10 },
        watermark: { enabled: true, position: "invalid-anchor", opacity: 0, color: "bad" },
        export: { format: "image/gif", bgMode: "custom", customBg: "nope", quality: 200 }
      })
    );
    const sanitized = loadActiveBatchRecipe(storage);
    expect(sanitized.cutout.enabled).toBe(true);
    expect(sanitized.cutout.threshold).toBe(100);
    expect(sanitized.cutout.feather).toBe(0);
    expect(sanitized.cutout.shiftEdge).toBe(10);
    expect(sanitized.cutout.decontaminate).toBe(0);
    expect(sanitized.watermark.position).toBe(DEFAULT_BATCH_RECIPE.watermark.position);
    expect(sanitized.watermark.opacity).toBe(5);
    expect(sanitized.watermark.color).toBe(DEFAULT_BATCH_RECIPE.watermark.color);
    expect(sanitized.export.format).toBe(DEFAULT_BATCH_RECIPE.export.format);
    expect(sanitized.export.customBg).toBe(DEFAULT_BATCH_RECIPE.export.customBg);
    expect(sanitized.export.quality).toBe(100);

    storage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify([null, { id: "", name: "Bad" }, { id: "ok", name: "Valid", recipe: {} }]));
    const presets = loadUserBatchPresets(storage);
    expect(presets).toHaveLength(1);
    expect(presets[0].id).toBe("ok");
    expect(presets[0].recipe).toEqual(DEFAULT_BATCH_RECIPE);
  });

  it("accepts image/avif in VALID_EXPORT_FORMATS and round-trips AVIF batch recipes cleanly", () => {
    expect(VALID_EXPORT_FORMATS.has("image/avif")).toBe(true);
    const storage = createMemoryStorage();
    const avifRecipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      export: {
        ...DEFAULT_BATCH_RECIPE.export,
        format: "image/avif",
        quality: 82,
        targetKb: "500",
        bgMode: "transparent",
        avifSpeed: "fast"
      }
    };

    saveActiveBatchRecipe(avifRecipe, storage);
    const reloaded = loadActiveBatchRecipe(storage);
    expect(reloaded.export.format).toBe("image/avif");
    expect(reloaded.export.quality).toBe(82);
    expect(reloaded.export.targetKb).toBe("500");
    expect(reloaded.export.bgMode).toBe("transparent");
    expect(reloaded.export.avifSpeed).toBe("fast");
  });

  it("migrates legacy enhancement.mode recipes into a one-step list and validates logo data URLs", () => {
    const legacy = sanitizeBatchRecipe({
      enhancement: {
        enabled: true,
        mode: "face_restore",
        detailAmount: 55,
        grainAmount: 10,
        blendAmount: 92,
        fidelityAmount: 64
      },
      watermark: {
        enabled: true,
        kind: "logo",
        layout: "tiled",
        logoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
        logoName: "brand-mark.png",
        logoScale: 22,
        tileSpacing: 160,
        tileAngle: -20
      }
    });

    expect(legacy.enhancement.enabled).toBe(true);
    expect(legacy.enhancement.steps).toEqual([
      {
        id: "step-1",
        mode: "face_restore",
        enabled: true,
        detailAmount: 55,
        grainAmount: 10,
        blendAmount: 92,
        fidelityAmount: 64,
        saturationAmount: 100
      }
    ]);
    expect(legacy.watermark.kind).toBe("logo");
    expect(legacy.watermark.layout).toBe("tiled");
    expect(legacy.watermark.logoDataUrl).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(legacy.watermark.logoName).toBe("brand-mark.png");
    expect(legacy.watermark.logoScale).toBe(22);
    expect(legacy.watermark.tileSpacing).toBe(160);
    expect(legacy.watermark.tileAngle).toBe(-20);

    // Oversized (>256 KB) or non-PNG/WebP data URLs are rejected
    const oversizedLogo = `data:image/png;base64,${"A".repeat(BATCH_WATERMARK_LOGO_MAX_BYTES + 10)}`;
    const rejected = sanitizeBatchRecipe({
      enhancement: {
        enabled: true,
        steps: [
          { mode: "denoise" },
          { mode: "face_restore" },
          { mode: "span2x" },
          { mode: "sharpen" },
          { mode: "span4x" } // 5th step should be dropped (max 4)
        ]
      },
      watermark: {
        enabled: true,
        kind: "logo",
        logoDataUrl: oversizedLogo,
        logoName: "huge.png"
      }
    });
    expect(rejected.enhancement.steps).toHaveLength(4);
    expect(rejected.watermark.logoDataUrl).toBe("");
    expect(rejected.watermark.logoName).toBe("");

    // Logo watermark persists across reloads in active recipe storage
    const storage = createMemoryStorage();
    saveActiveBatchRecipe(legacy, storage);
    expect(loadActiveBatchRecipe(storage)).toEqual(legacy);
  });
});

describe("tonal recovery batch execution & colorPresets serialization", () => {
  it("treats new tonal recovery fields as non-default and invokes applyColor in batch runs", async () => {
    expect(isDefaultAdjustments(DEFAULT_ADJUSTMENTS)).toBe(true);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, shadows: 12 })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, highlights: -18 })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, whites: 4 })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, blacks: -6 })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, vibrance: 8 })).toBe(false);

    let colorCalled = false;
    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(200, 200),
      applyColor: (canvas, adj) => {
        colorCalled = adj.shadows === 15 && adj.highlights === -20;
        return makeFakeCanvas(canvas.width, canvas.height, "colored");
      },
      runEnhanceWorker: async () => {
        throw new Error("unexpected");
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1])], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      color: {
        enabled: true,
        adjustments: { ...DEFAULT_ADJUSTMENTS, shadows: 15, highlights: -20 }
      }
    };

    const summary = await runner.run(
      [makeQueueItem("1", "scan.jpg", 200, 200)],
      recipe,
      () => {},
      new AbortController().signal
    );

    expect(summary).toEqual({ completed: 1, failed: 0, cancelled: false });
    expect(colorCalled).toBe(true);
  });

  function createMemoryColorStorage(): StorageLike & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return {
      data,
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value);
      }
    };
  }

  it("round-trips custom presets through storage and supports rename and delete", () => {
    const storage = createMemoryColorStorage();
    const created = createCustomPreset("Faded Album Fix", {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 18,
      highlights: -14,
      vibrance: 10
    });
    expect(saveCustomPresets([created], storage)).toBe(true);

    const loaded = loadCustomPresets(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe("Faded Album Fix");
    expect(loaded[0].builtIn).toBe(false);
    expect(loaded[0].adjustments.shadows).toBe(18);
    expect(loaded[0].adjustments.highlights).toBe(-14);
    expect(loaded[0].adjustments.vibrance).toBe(10);

    const renamed = renameCustomPreset(loaded, created.id, "Album Restored");
    expect(renamed[0].name).toBe("Album Restored");

    const deleted = deleteCustomPreset(renamed, created.id);
    expect(deleted).toHaveLength(0);
    expect(BUILT_IN_PRESETS.length).toBeGreaterThanOrEqual(4);
  });

  it("sanitizes corrupted or out-of-range JSON and handles unavailable or full storage gracefully", () => {
    const storage = createMemoryColorStorage();
    storage.setItem(COLOR_PRESETS_STORAGE_KEY, "{not valid json");
    expect(loadCustomPresets(storage)).toEqual([]);

    storage.setItem(
      COLOR_PRESETS_STORAGE_KEY,
      JSON.stringify([
        { id: "p1", name: "Clamped", adjustments: { shadows: 999, blur: -5, pixelate: 0, grayscale: "yes" } },
        { id: "", name: "Invalid" }
      ])
    );
    const loaded = loadCustomPresets(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].adjustments.shadows).toBe(100);
    expect(loaded[0].adjustments.blur).toBe(0);
    expect(loaded[0].adjustments.pixelate).toBe(1);
    expect(loaded[0].adjustments.grayscale).toBe(false);

    const throwingStorage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      }
    };
    expect(loadCustomPresets(throwingStorage)).toEqual([]);
    expect(saveCustomPresets([createCustomPreset("Test", DEFAULT_ADJUSTMENTS)], throwingStorage)).toBe(false);
  });

  it("normalizes and persists batch cutout outline and trimToSubject options", () => {
    const sanitized = sanitizeBatchRecipe({
      cutout: {
        enabled: true,
        threshold: 55,
        feather: 2,
        outline: { enabled: true, width: 120, color: "#ff00aa", opacity: -10 },
        trimToSubject: { enabled: true, padding: 999 }
      }
    });
    expect(sanitized.cutout.outline).toEqual({
      enabled: true,
      width: 64,
      color: "#ff00aa",
      opacity: 0
    });
    expect(sanitized.cutout.trimToSubject).toEqual({
      enabled: true,
      padding: 256
    });

    // Legacy recipe without outline/trimToSubject defaults safely to disabled
    const legacy = sanitizeBatchRecipe({
      cutout: { enabled: true, threshold: 50, feather: 1 }
    });
    expect(legacy.cutout.outline?.enabled).toBe(false);
    expect(legacy.cutout.trimToSubject?.enabled).toBe(false);
  });

  it("applies sticker outline and trim-to-subject during batch cutout execution", async () => {
    const item = makeQueueItem("sticker-1", "product.png", 16, 16);
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      cutout: {
        enabled: true,
        threshold: 50,
        feather: 0,
        outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 },
        trimToSubject: { enabled: true, padding: 2 }
      }
    };

    let createdWidth = 0;
    let createdHeight = 0;
    let createdRgba: Uint8ClampedArray | null = null;

    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(16, 16, "decoded"),
      extractRgbaBuffer: () => {
        const rgba = new Uint8ClampedArray(16 * 16 * 4);
        for (let y = 6; y <= 9; y++) {
          for (let x = 6; x <= 9; x++) {
            const idx = (y * 16 + x) * 4;
            rgba[idx] = 240;
            rgba[idx + 1] = 60;
            rgba[idx + 2] = 40;
            rgba[idx + 3] = 255;
          }
        }
        return rgba.buffer;
      },
      runCutoutWorker: async ({ width, height }) => {
        const alpha = new Uint8ClampedArray(width * height);
        for (let y = 6; y <= 9; y++) {
          for (let x = 6; x <= 9; x++) {
            alpha[y * width + x] = 255;
          }
        }
        return { width, height, alpha: alpha.buffer };
      },
      runEnhanceWorker: async () => {
        throw new Error("should not call enhance");
      },
      createCanvasFromRgba: (buf, w, h) => {
        createdWidth = w;
        createdHeight = h;
        createdRgba = new Uint8ClampedArray(buf);
        return makeFakeCanvas(w, h, "cutout-trimmed");
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const summary = await runner.run([item], recipe, () => {}, new AbortController().signal);
    expect(summary.completed).toBe(1);
    // 4x4 subject + 2px outline on each side = 8x8 + 2px trim padding on each side = 12x12
    expect(createdWidth).toBe(12);
    expect(createdHeight).toBe(12);
    expect(createdRgba).not.toBeNull();
    // Center pixel is red subject
    const centerIdx = (6 * 12 + 6) * 4;
    expect(createdRgba![centerIdx]).toBe(240);
    expect(createdRgba![centerIdx + 3]).toBe(255);
    // Pixel 1px outside subject (within 2px outline) is white
    const outlineIdx = (6 * 12 + 3) * 4;
    expect(createdRgba![outlineIdx]).toBe(255);
    expect(createdRgba![outlineIdx + 1]).toBe(255);
    expect(createdRgba![outlineIdx + 2]).toBe(255);
    expect(createdRgba![outlineIdx + 3]).toBe(255);
    // Outer trim padding corner (0,0) is transparent
    expect(createdRgba![3]).toBe(0);
  });
});

describe("Batch AI Colorize (1x) pipeline & preset validation", () => {
  it("runs colorize -> face_restore -> span2x sequentially across multiple items and passes saturationPct/blendPct", async () => {
    const items = [
      makeQueueItem("c1", "vintage-1.jpg", 640, 480),
      makeQueueItem("c2", "vintage-2.jpg", 800, 600)
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [
          createBatchEnhanceStep("colorize", { id: "s1", saturationAmount: 115, blendAmount: 90 }),
          createBatchEnhanceStep("face_restore", { id: "s2", fidelityAmount: 75, blendAmount: 85 }),
          createBatchEnhanceStep("span2x", { id: "s3" })
        ]
      }
    };

    const calls: Array<{
      modelKey: string;
      width: number;
      height: number;
      saturationPct?: number;
      blendPct?: number;
      fidelityPct?: number;
    }> = [];

    const runner = new BatchQueueRunner({
      decodeFile: async file => {
        const it = items.find(i => i.file === file)!;
        return makeFakeCanvas(it.width, it.height);
      },
      extractRgbaBuffer: canvas => new ArrayBuffer(canvas.width * canvas.height * 4),
      runEnhanceWorker: async ({ modelKey, width, height, saturationPct, blendPct, fidelityPct, onProgress }) => {
        calls.push({ modelKey, width, height, saturationPct, blendPct, fidelityPct });
        onProgress(100, `${modelKey} · 100%`);
        const scale = modelKey === "span2x" ? 2 : 1;
        return {
          rgba: new ArrayBuffer(16),
          width: width * scale,
          height: height * scale,
          ...(modelKey === "face_restore" ? { facesDetected: 1 } : {})
        };
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h, "enhanced"),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array(64)], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const updates = new Map<string, BatchItemUpdate>();
    const summary = await runner.run(
      items,
      recipe,
      (id, u) => {
        updates.set(id, { ...(updates.get(id) ?? {}), ...u });
      },
      new AbortController().signal
    );

    expect(summary.completed).toBe(2);
    expect(summary.failed).toBe(0);
    expect(summary.cancelled).toBe(false);
    expect(calls).toEqual([
      { modelKey: "colorize", width: 640, height: 480, saturationPct: 115, blendPct: 90, fidelityPct: 70 },
      { modelKey: "face_restore", width: 640, height: 480, saturationPct: 100, blendPct: 85, fidelityPct: 75 },
      { modelKey: "span2x", width: 640, height: 480, saturationPct: 100, blendPct: 85, fidelityPct: 70 },
      { modelKey: "colorize", width: 800, height: 600, saturationPct: 115, blendPct: 90, fidelityPct: 70 },
      { modelKey: "face_restore", width: 800, height: 600, saturationPct: 100, blendPct: 85, fidelityPct: 75 },
      { modelKey: "span2x", width: 800, height: 600, saturationPct: 100, blendPct: 85, fidelityPct: 70 }
    ]);
    expect(updates.get("c1")?.outputWidth).toBe(1280);
    expect(updates.get("c2")?.outputWidth).toBe(1600);
  });

  it("respects AbortSignal cancellation during a batch colorize run", async () => {
    const items = [
      makeQueueItem("c1", "photo-1.jpg", 320, 240),
      makeQueueItem("c2", "photo-2.jpg", 320, 240)
    ];
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [createBatchEnhanceStep("colorize", { id: "s1", saturationAmount: 105, blendAmount: 90 })]
      }
    };

    const controller = new AbortController();
    let calls = 0;
    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(320, 240),
      extractRgbaBuffer: canvas => new ArrayBuffer(canvas.width * canvas.height * 4),
      runEnhanceWorker: async ({ width, height }) => {
        calls += 1;
        controller.abort();
        return { rgba: new ArrayBuffer(16), width, height };
      },
      createCanvasFromRgba: (_rgba, w, h) => makeFakeCanvas(w, h),
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array(16)], { type: "image/webp" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const summary = await runner.run(items, recipe, () => {}, controller.signal);
    expect(summary.cancelled).toBe(true);
    expect(calls).toBe(1);
  });

  it("persists and sanitizes colorize steps and clamps saturationAmount to [0, 150]", () => {
    const sanitized = sanitizeBatchRecipe({
      enhancement: {
        enabled: true,
        steps: [
          { id: "c-high", mode: "colorize", enabled: true, saturationAmount: 240, blendAmount: 120 },
          { id: "c-low", mode: "colorize", enabled: true, saturationAmount: -25, blendAmount: -10 },
          { id: "c-default", mode: "colorize", enabled: true }
        ]
      }
    });

    expect(sanitized.enhancement.enabled).toBe(true);
    expect(sanitized.enhancement.steps).toHaveLength(3);
    expect(sanitized.enhancement.steps[0].mode).toBe("colorize");
    expect(sanitized.enhancement.steps[0].saturationAmount).toBe(150);
    expect(sanitized.enhancement.steps[0].blendAmount).toBe(100);
    expect(sanitized.enhancement.steps[1].saturationAmount).toBe(0);
    expect(sanitized.enhancement.steps[1].blendAmount).toBe(0);
    expect(sanitized.enhancement.steps[2].saturationAmount).toBe(100);
    expect(sanitized.enhancement.steps[2].blendAmount).toBe(85);
  });
});

describe("batch metadataPolicy hashing and per-item extraction", () => {
  it("changes computeRecipeHash when export.metadataPolicy changes", () => {
    const hStripGps = computeRecipeHash({
      ...DEFAULT_BATCH_RECIPE,
      export: { ...DEFAULT_BATCH_RECIPE.export, metadataPolicy: "strip_gps" }
    });
    const hPreserveAll = computeRecipeHash({
      ...DEFAULT_BATCH_RECIPE,
      export: { ...DEFAULT_BATCH_RECIPE.export, metadataPolicy: "preserve_all" }
    });
    const hStripAll = computeRecipeHash({
      ...DEFAULT_BATCH_RECIPE,
      export: { ...DEFAULT_BATCH_RECIPE.export, metadataPolicy: "strip_all" }
    });

    expect(hStripGps).not.toBe(hPreserveAll);
    expect(hStripGps).not.toBe(hStripAll);
    expect(hPreserveAll).not.toBe(hStripAll);
  });

  it("extracts per-item source metadata from item.file unless metadataPolicy is strip_all", async () => {
    const iccHeader = new TextEncoder().encode("ICC_PROFILE\0");
    const iccBody = new Uint8Array(144);
    iccBody.set(new TextEncoder().encode("acsp"), 36);
    const app2Payload = new Uint8Array(iccHeader.length + 2 + iccBody.length);
    app2Payload.set(iccHeader, 0);
    app2Payload[iccHeader.length] = 1;
    app2Payload[iccHeader.length + 1] = 1;
    app2Payload.set(iccBody, iccHeader.length + 2);
    const segLen = app2Payload.length + 2;
    const jpegBytes = new Uint8Array(2 + 4 + app2Payload.length + 2);
    jpegBytes[0] = 0xff;
    jpegBytes[1] = 0xd8;
    jpegBytes[2] = 0xff;
    jpegBytes[3] = 0xe2;
    jpegBytes[4] = (segLen >>> 8) & 0xff;
    jpegBytes[5] = segLen & 0xff;
    jpegBytes.set(app2Payload, 6);
    jpegBytes[jpegBytes.length - 2] = 0xff;
    jpegBytes[jpegBytes.length - 1] = 0xd9;

    const file = new File([jpegBytes], "studio.jpg", { type: "image/jpeg" });
    const item: BatchQueueItem = {
      id: "meta-item-1",
      file,
      name: file.name,
      fileSize: file.size,
      width: 64,
      height: 64,
      thumbnailUrl: "",
      included: true,
      status: "queued",
      progress: 0,
      stageLabel: "Queued"
    };

    const seenMetadata: Array<unknown> = [];
    const runner = new BatchQueueRunner({
      decodeFile: async () => ({ width: 64, height: 64 } as HTMLCanvasElement),
      runEnhanceWorker: async () => {
        throw new Error("not used");
      },
      encodeOutput: async (_canvas, _recipe, metadata) => {
        seenMetadata.push(metadata);
        return { blob: new Blob([new Uint8Array(32)], { type: "image/jpeg" }), width: 64, height: 64 };
      }
    });

    await runner.run(
      [item],
      {
        ...DEFAULT_BATCH_RECIPE,
        export: { ...DEFAULT_BATCH_RECIPE.export, format: "image/jpeg", metadataPolicy: "strip_gps" }
      },
      () => {},
      new AbortController().signal
    );
    expect(seenMetadata).toHaveLength(1);
    expect(seenMetadata[0]).toMatchObject({
      sourceFormat: "image/jpeg",
      summary: { hasIcc: true }
    });

    await runner.run(
      [item],
      {
        ...DEFAULT_BATCH_RECIPE,
        export: { ...DEFAULT_BATCH_RECIPE.export, format: "image/jpeg", metadataPolicy: "strip_all" }
      },
      () => {},
      new AbortController().signal
    );
    expect(seenMetadata).toHaveLength(2);
    expect(seenMetadata[1]).toBeNull();
  });
});

describe("cached logo digest, cached logo validation, and debounced active recipe persistence", () => {
  const LOGO_PREFIX = "data:image/png;base64,";
  const MAX_LOGO_PAYLOAD_LEN = BATCH_WATERMARK_LOGO_MAX_BYTES - LOGO_PREFIX.length;

  function makeMaxLogo(fillChar = "A"): string {
    return `${LOGO_PREFIX}${fillChar.repeat(MAX_LOGO_PAYLOAD_LEN)}`;
  }

  function makeTrackedStorage(): {
    storage: Storage;
    setItemSpy: ReturnType<typeof vi.fn<(key: string, value: string) => void>>;
    store: Map<string, string>;
  } {
    const store = new Map<string, string>();
    const setItemSpy = vi.fn<(key: string, value: string) => void>((key, value) => {
      store.set(key, value);
    });
    const storage: Storage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: (key: string, value: string) => {
        setItemSpy(key, value);
      }
    };
    return { storage, setItemSpy, store };
  }

  it("caches logo digest sensitively for 256 KB logos and preserves key-order independence", () => {
    const logoA = makeMaxLogo("A");
    expect(logoA.length).toBe(BATCH_WATERMARK_LOGO_MAX_BYTES);

    const digestEmpty = computeWatermarkLogoDigest("");
    expect(digestEmpty).toBe("");

    const digestA1 = computeWatermarkLogoDigest(logoA);
    const digestA2 = computeWatermarkLogoDigest(logoA);
    expect(digestA1).toMatch(/^[0-9a-f]{16}$/);
    expect(digestA2).toBe(digestA1);

    // Single-character mutations at start, middle, and end of payload must miss cache and change digest
    const mutateAt = (src: string, idx: number, ch: string) =>
      `${src.slice(0, idx)}${ch}${src.slice(idx + 1)}`;
    const logoStartMut = mutateAt(logoA, LOGO_PREFIX.length, "B");
    const logoMidMut = mutateAt(logoA, Math.floor(logoA.length / 2), "C");
    const logoEndMut = mutateAt(logoA, logoA.length - 1, "D");

    const recipeBase: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      watermark: {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        kind: "logo",
        logoDataUrl: logoA,
        logoName: "brand.png"
      }
    };
    const hashBase = computeRecipeHash(recipeBase);
    expect(hashBase).toMatch(/^[0-9a-f]{16}$/);

    // Key-reordered recipe with the exact same 256 KB logo must produce the identical hash
    const reorderedRecipe: BatchRecipe = {
      export: { ...recipeBase.export },
      transform: { ...recipeBase.transform },
      color: { ...recipeBase.color },
      enhancement: { ...recipeBase.enhancement },
      cutout: { ...recipeBase.cutout },
      watermark: {
        tileAngle: recipeBase.watermark.tileAngle,
        tileSpacing: recipeBase.watermark.tileSpacing,
        logoScale: recipeBase.watermark.logoScale,
        logoName: recipeBase.watermark.logoName,
        logoDataUrl: logoA,
        strokeColor: recipeBase.watermark.strokeColor,
        color: recipeBase.watermark.color,
        opacity: recipeBase.watermark.opacity,
        fontSize: recipeBase.watermark.fontSize,
        position: recipeBase.watermark.position,
        text: recipeBase.watermark.text,
        layout: recipeBase.watermark.layout,
        kind: recipeBase.watermark.kind,
        enabled: recipeBase.watermark.enabled
      }
    };
    expect(computeRecipeHash(reorderedRecipe)).toBe(hashBase);

    const doneItem: BatchQueueItem = {
      ...makeQueueItem("logo-done", "hero.png"),
      status: "done",
      outputBlob: new Blob([new Uint8Array([1])]),
      appliedRecipeHash: hashBase
    };

    for (const mutatedLogo of [logoStartMut, logoMidMut, logoEndMut, ""]) {
      const nextRecipe: BatchRecipe = {
        ...recipeBase,
        watermark: { ...recipeBase.watermark, logoDataUrl: mutatedLogo }
      };
      const nextHash = computeRecipeHash(nextRecipe);
      expect(nextHash).not.toBe(hashBase);
      expect(isBatchItemOutdated(doneItem, nextHash)).toBe(true);
    }
  });

  it("skips logo regex re-execution on cached logoDataUrl while rejecting oversized or invalid logos immediately", () => {
    const validPng = makeMaxLogo("Q");
    const baseRecipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      watermark: {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        kind: "logo",
        logoDataUrl: validPng,
        logoName: "cached.png"
      }
    };

    const testSpy = vi.spyOn(RegExp.prototype, "test");
    try {
      const first = sanitizeBatchRecipe(baseRecipe);
      expect(first.watermark.logoDataUrl).toBe(validPng);
      const logoRegexCallsFirst = testSpy.mock.calls.filter(call => call[0] === validPng).length;
      expect(logoRegexCallsFirst).toBe(1);

      // Repeated sanitization with the identical cached logo skips the logo regex scan
      testSpy.mockClear();
      for (let i = 0; i < 10; i++) {
        const repeated = sanitizeBatchRecipe({
          ...baseRecipe,
          export: { ...baseRecipe.export, quality: 80 + (i % 10) }
        });
        expect(repeated.watermark.logoDataUrl).toBe(validPng);
      }
      const logoRegexCallsRepeated = testSpy.mock.calls.filter(call => call[0] === validPng).length;
      expect(logoRegexCallsRepeated).toBe(0);

      // Oversized (> 256 KB), malformed base64, and non-PNG/WebP logos are still rejected after a cached hit
      const oversized = `${validPng}A`;
      expect(oversized.length).toBe(BATCH_WATERMARK_LOGO_MAX_BYTES + 1);
      expect(
        sanitizeBatchRecipe({
          ...baseRecipe,
          watermark: { ...baseRecipe.watermark, logoDataUrl: oversized, logoName: "too-big.png" }
        }).watermark.logoDataUrl
      ).toBe("");

      expect(
        sanitizeBatchRecipe({
          ...baseRecipe,
          watermark: { ...baseRecipe.watermark, logoDataUrl: "data:image/png;base64,bad$chars!", logoName: "bad.png" }
        }).watermark.logoDataUrl
      ).toBe("");

      expect(
        sanitizeBatchRecipe({
          ...baseRecipe,
          watermark: { ...baseRecipe.watermark, logoDataUrl: "data:image/svg+xml;base64,PHN2Zz4=", logoName: "bad.svg" }
        }).watermark.logoDataUrl
      ).toBe("");

      // Replacing with a different valid WebP logo succeeds and updates the cache
      const validWebp = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
      const replaced = sanitizeBatchRecipe({
        ...baseRecipe,
        watermark: { ...baseRecipe.watermark, logoDataUrl: validWebp, logoName: "next.webp" }
      });
      expect(replaced.watermark.logoDataUrl).toBe(validWebp);
      expect(replaced.watermark.logoName).toBe("next.webp");
    } finally {
      testSpy.mockRestore();
    }
  });

  it("debounces 60 continuous slider ticks into a single storage write and flushes on lifecycle and discrete boundaries", () => {
    vi.useFakeTimers();
    try {
      const { storage, setItemSpy } = makeTrackedStorage();
      const persister = createActiveBatchRecipePersister({
        delayMs: ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS,
        storage
      });
      const logo = makeMaxLogo("Z");
      let latestRecipe: BatchRecipe = {
        ...DEFAULT_BATCH_RECIPE,
        watermark: {
          ...DEFAULT_BATCH_RECIPE.watermark,
          enabled: true,
          kind: "logo",
          logoDataUrl: logo,
          logoName: "brand.png"
        }
      };

      // Simulate 60 continuous slider ticks (16 ms apart)
      for (let tick = 1; tick <= 60; tick++) {
        latestRecipe = {
          ...latestRecipe,
          export: { ...latestRecipe.export, quality: 40 + (tick % 60) }
        };
        persister.schedule(latestRecipe);
        vi.advanceTimersByTime(16);
      }

      // Zero writes during the active drag
      expect(setItemSpy).toHaveBeenCalledTimes(0);
      expect(persister.hasPending()).toBe(true);

      // Advance past the 250 ms trailing debounce window -> exactly 1 write with the final recipe
      vi.advanceTimersByTime(ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS);
      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(persister.hasPending()).toBe(false);
      expect(loadActiveBatchRecipe(storage)).toEqual(latestRecipe);

      // Flushing when nothing is pending is a no-op
      persister.flush();
      expect(setItemSpy).toHaveBeenCalledTimes(1);

      // saveNow cancels any pending debounced edit and writes immediately
      const pendingEdit: BatchRecipe = {
        ...latestRecipe,
        cutout: { ...latestRecipe.cutout, threshold: 77 }
      };
      const presetRecipe: BatchRecipe = BUILTIN_BATCH_PRESETS[0].recipe;
      persister.schedule(pendingEdit);
      persister.saveNow(presetRecipe);
      expect(setItemSpy).toHaveBeenCalledTimes(2);
      expect(persister.hasPending()).toBe(false);
      expect(loadActiveBatchRecipe(storage)).toEqual(presetRecipe);

      // Advancing past debounce window must NOT overwrite with cancelled pendingEdit
      vi.advanceTimersByTime(ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS * 2);
      expect(setItemSpy).toHaveBeenCalledTimes(2);
      expect(loadActiveBatchRecipe(storage)).toEqual(presetRecipe);

      // Lifecycle flush listeners: pagehide, visibilitychange (hidden), and unmount cleanup
      const windowListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      const docListeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      let visibilityState: DocumentVisibilityState = "visible";

      const fakeWindow = {
        addEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
          const set = windowListeners.get(type) ?? new Set();
          set.add(cb);
          windowListeners.set(type, set);
        },
        removeEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
          windowListeners.get(type)?.delete(cb);
        }
      };
      const fakeDocument = {
        get visibilityState() {
          return visibilityState;
        },
        addEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
          const set = docListeners.get(type) ?? new Set();
          set.add(cb);
          docListeners.set(type, set);
        },
        removeEventListener: (type: string, cb: EventListenerOrEventListenerObject) => {
          docListeners.get(type)?.delete(cb);
        }
      };

      const detach = attachActiveBatchRecipeFlushListeners(persister, fakeWindow, fakeDocument);

      // pagehide flushes immediately
      const beforePageHide: BatchRecipe = {
        ...latestRecipe,
        export: { ...latestRecipe.export, quality: 73 }
      };
      persister.schedule(beforePageHide);
      for (const cb of windowListeners.get("pagehide") ?? []) {
        if (typeof cb === "function") cb({} as Event);
      }
      expect(setItemSpy).toHaveBeenCalledTimes(3);
      expect(loadActiveBatchRecipe(storage)).toEqual(beforePageHide);

      // visibilitychange when visible does NOT flush; when hidden flushes immediately
      const beforeHidden: BatchRecipe = {
        ...latestRecipe,
        export: { ...latestRecipe.export, quality: 61 }
      };
      persister.schedule(beforeHidden);
      visibilityState = "visible";
      for (const cb of docListeners.get("visibilitychange") ?? []) {
        if (typeof cb === "function") cb({} as Event);
      }
      expect(setItemSpy).toHaveBeenCalledTimes(3);

      visibilityState = "hidden";
      for (const cb of docListeners.get("visibilitychange") ?? []) {
        if (typeof cb === "function") cb({} as Event);
      }
      expect(setItemSpy).toHaveBeenCalledTimes(4);
      expect(loadActiveBatchRecipe(storage)).toEqual(beforeHidden);

      // Unmount cleanup flushes any pending recipe and detaches listeners
      const beforeUnmount: BatchRecipe = {
        ...latestRecipe,
        export: { ...latestRecipe.export, quality: 52 }
      };
      persister.schedule(beforeUnmount);
      detach();
      expect(setItemSpy).toHaveBeenCalledTimes(5);
      expect(loadActiveBatchRecipe(storage)).toEqual(beforeUnmount);
      expect(windowListeners.get("pagehide")?.size ?? 0).toBe(0);
      expect(docListeners.get("visibilitychange")?.size ?? 0).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps 60 slider ticks with a 256 KB logo within the O(1) logo-size performance budget", () => {
    vi.useFakeTimers();
    try {
      const { storage, setItemSpy } = makeTrackedStorage();
      const persister = createActiveBatchRecipePersister({
        delayMs: ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS,
        storage
      });
      const logo = makeMaxLogo("P");
      let recipe: BatchRecipe = {
        ...DEFAULT_BATCH_RECIPE,
        watermark: {
          ...DEFAULT_BATCH_RECIPE.watermark,
          enabled: true,
          kind: "logo",
          logoDataUrl: logo,
          logoName: "max-logo.png"
        }
      };

      // Prime caches once as happens when the logo is initially uploaded
      const initialHash = computeRecipeHash(recipe);
      expect(initialHash).toMatch(/^[0-9a-f]{16}$/);

      const hashes = new Set<string>();
      const startMs = performance.now();
      for (let tick = 0; tick < 60; tick++) {
        recipe = {
          ...recipe,
          export: { ...recipe.export, quality: 40 + tick }
        };
        hashes.add(computeRecipeHash(recipe));
        persister.schedule(recipe);
      }
      const elapsedMs = performance.now() - startMs;

      expect(hashes.size).toBe(60);
      expect(setItemSpy).toHaveBeenCalledTimes(0);
      expect(elapsedMs).toBeLessThan(25);

      vi.advanceTimersByTime(ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS);
      expect(setItemSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Dynamic naming template & ZIP subfolder support", () => {
  it("does not change computeRecipeHash when only namingTemplate, sequenceStart, or sequencePad changes", () => {
    const baseHash = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const updated: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      export: {
        ...DEFAULT_BATCH_RECIPE.export,
        namingTemplate: "{date}/{preset}/{name}_{seq}_{w}x{h}",
        sequenceStart: 10,
        sequencePad: 5
      }
    };
    expect(computeRecipeHash(updated)).toBe(baseHash);

    const doneItem: BatchQueueItem = {
      id: "done-1",
      file: new File(["x"], "shot.png", { type: "image/png" }),
      name: "shot.png",
      fileSize: 1,
      width: 100,
      height: 100,
      thumbnailUrl: "blob:1",
      status: "done",
      progress: 100,
      stageLabel: "Done",
      appliedRecipeHash: baseHash,
      included: true
    };
    expect(isBatchItemOutdated(doneItem, computeRecipeHash(updated))).toBe(false);
  });

  it("migrates legacy export.suffix recipes and clamps namingTemplate, sequenceStart, and sequencePad", async () => {
    const migrated = sanitizeBatchRecipe({
      export: {
        suffix: "-cutout"
      }
    });
    expect(migrated.export.namingTemplate).toBe("{name}-cutout");
    expect(migrated.export.sequenceStart).toBe(1);
    expect(migrated.export.sequencePad).toBe(3);

    const longTemplate = "a".repeat(250);
    const clamped = sanitizeBatchRecipe({
      export: {
        namingTemplate: longTemplate,
        sequenceStart: -5,
        sequencePad: 99
      }
    });
    expect(clamped.export.namingTemplate.length).toBe(160);
    expect(clamped.export.sequenceStart).toBe(0);
    expect(clamped.export.sequencePad).toBe(6);

    const imported = await importBatchRecipeBundle(
      JSON.stringify({
        kind: BATCH_RECIPE_BUNDLE_KIND,
        version: BATCH_RECIPE_BUNDLE_VERSION,
        exportedAt: "2026-12-13T00:00:00.000Z",
        name: "Legacy Cutout",
        recipe: { export: { suffix: "-cutout" } },
        luts: []
      })
    );
    expect(imported.recipe.export.namingTemplate).toBe("{name}-cutout");
  });

  it("resolves dynamic output paths after encoding with actual output dimensions and re-resolves on template edit", async () => {
    const fixedDate = new Date(2026, 11, 13);
    const items: BatchQueueItem[] = [
      {
        id: "i1",
        file: new File(["a"], "shoe.jpg", { type: "image/jpeg" }),
        name: "shoe.jpg",
        fileSize: 1,
        width: 500,
        height: 400,
        thumbnailUrl: "blob:1",
        status: "queued",
        progress: 0,
        stageLabel: "Queued",
        included: true
      },
      {
        id: "i2",
        file: new File(["b"], "shoe.jpg", { type: "image/jpeg" }),
        name: "shoe.jpg",
        fileSize: 1,
        width: 500,
        height: 400,
        thumbnailUrl: "blob:2",
        status: "queued",
        progress: 0,
        stageLabel: "Queued",
        included: true
      },
      {
        id: "i3",
        file: new File(["c"], "bag.png", { type: "image/png" }),
        name: "bag.png",
        fileSize: 1,
        width: 600,
        height: 600,
        thumbnailUrl: "blob:3",
        status: "queued",
        progress: 0,
        stageLabel: "Queued",
        included: true
      }
    ];

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      export: {
        ...DEFAULT_BATCH_RECIPE.export,
        format: "image/webp",
        namingTemplate: "{date}/{preset}/{name}_{seq}_{w}x{h}",
        sequenceStart: 1,
        sequencePad: 3
      }
    };

    const patches = new Map<string, BatchItemUpdate>();
    const runner = new BatchQueueRunner({
      decodeFile: async file => ({ width: file.name === "bag.png" ? 600 : 500, height: file.name === "bag.png" ? 600 : 400 } as HTMLCanvasElement),
      runEnhanceWorker: async () => {
        throw new Error("not used");
      },
      encodeOutput: async canvas => ({
        blob: new Blob(["encoded"], { type: "image/webp" }),
        width: canvas.width * 2,
        height: canvas.height * 2
      })
    });

    await runner.run(
      items,
      recipe,
      (id, patch) => {
        patches.set(id, { ...patches.get(id), ...patch });
      },
      new AbortController().signal,
      items,
      { presetName: "E-commerce Cutout", date: fixedDate }
    );

    expect(patches.get("i1")?.outputName).toBe("2026-12-13/e-commerce-cutout/shoe_001_1000x800.webp");
    expect(patches.get("i2")?.outputName).toBe("2026-12-13/e-commerce-cutout/shoe_002_1000x800.webp");
    expect(patches.get("i3")?.outputName).toBe("2026-12-13/e-commerce-cutout/bag_003_1200x1200.webp");

    // Re-resolve after editing template without re-running batch
    const completedItems: BatchQueueItem[] = items.map(it => ({
      ...it,
      ...patches.get(it.id)
    }));
    const editedRecipe: BatchRecipe = {
      ...recipe,
      export: {
        ...recipe.export,
        namingTemplate: "catalog/{name}_{w}x{h}"
      }
    };
    const reResolved = resolveBatchOutputNames(completedItems, completedItems, editedRecipe, {
      presetName: "E-commerce Cutout",
      date: fixedDate
    });
    expect(reResolved.get("i1")).toBe("catalog/shoe_1000x800.webp");
    expect(reResolved.get("i2")).toBe("catalog/shoe_1000x800-2.webp");
    expect(reResolved.get("i3")).toBe("catalog/bag_1200x1200.webp");
  });
});

describe("inspectFileForQueue", () => {
  function setupThumbCanvasMock(options?: { throwOnDraw?: boolean }) {
    const createdCanvases: Array<{
      width: number;
      height: number;
      drawCalls: unknown[][];
      toBlobCalls: Array<{ type?: string; quality?: number }>;
    }> = [];
    const origDocument = globalThis.document;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    let blobUrlCounter = 0;
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];

    URL.createObjectURL = vi.fn(() => {
      const url = `blob:mock-${++blobUrlCounter}`;
      createdUrls.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    (globalThis as unknown as { document: unknown }).document = {
      createElement: vi.fn((tag: string) => {
        if (tag !== "canvas") throw new Error(`Unexpected tag: ${tag}`);
        const record = {
          width: 0,
          height: 0,
          drawCalls: [] as unknown[][],
          toBlobCalls: [] as Array<{ type?: string; quality?: number }>
        };
        createdCanvases.push(record);
        const canvas = {
          get width() {
            return record.width;
          },
          set width(v: number) {
            record.width = v;
          },
          get height() {
            return record.height;
          },
          set height(v: number) {
            record.height = v;
          },
          getContext: vi.fn(() => ({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: "low",
            drawImage: vi.fn((...args: unknown[]) => {
              record.drawCalls.push(args);
              if (options?.throwOnDraw && record.drawCalls.length === 1) {
                throw new Error("drawImage failed");
              }
            })
          })),
          toBlob: vi.fn((cb: BlobCallback, type?: string, quality?: number) => {
            record.toBlobCalls.push({ type, quality });
            cb(new Blob([new Uint8Array([1, 2, 3])], { type: type ?? "image/jpeg" }));
          })
        };
        return canvas;
      })
    };

    return {
      createdCanvases,
      createdUrls,
      revokedUrls,
      restore() {
        (globalThis as unknown as { document: unknown }).document = origDocument;
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
      }
    };
  }

  it("decodes via createImageBitmap, draws a 96px JPEG thumbnail, and closes the bitmap in finally", async () => {
    const env = setupThumbCanvasMock();
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const closeSpy = vi.fn();
    const fakeBitmap = {
      width: 2400,
      height: 1200,
      close: closeSpy
    } as unknown as ImageBitmap;
    const createImageBitmapSpy = vi.fn(async () => fakeBitmap);
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = createImageBitmapSpy;

    try {
      const file = new File([new Uint8Array([1, 2, 3])], "photo.jpg", { type: "image/jpeg" });
      const meta = await inspectFileForQueue(file, 96);

      expect(createImageBitmapSpy).toHaveBeenCalledTimes(1);
      expect(createImageBitmapSpy).toHaveBeenCalledWith(file);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(meta).toEqual({
        width: 2400,
        height: 1200,
        thumbnailUrl: "blob:mock-1"
      });
      expect(env.createdCanvases).toHaveLength(1);
      expect(env.createdCanvases[0].drawCalls[0]).toEqual([fakeBitmap, 0, 0, 96, 48]);
      expect(env.createdCanvases[0].toBlobCalls[0]).toEqual({ type: "image/jpeg", quality: 0.75 });
      // Temporary thumbnail canvas must be released after toBlob
      expect(env.createdCanvases[0].width).toBe(0);
      expect(env.createdCanvases[0].height).toBe(0);
    } finally {
      (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = origCreateImageBitmap;
      env.restore();
    }
  });

  it("falls back to HTMLImageElement when createImageBitmap is unavailable", async () => {
    const env = setupThumbCanvasMock();
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origImage = globalThis.Image;
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = undefined;

    class MockImage {
      naturalWidth = 1600;
      naturalHeight = 800;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = MockImage;

    try {
      const file = new File([new Uint8Array([4, 5, 6])], "fallback.png", { type: "image/png" });
      const meta = await inspectFileForQueue(file, 96);

      expect(meta).toEqual({
        width: 1600,
        height: 800,
        thumbnailUrl: "blob:mock-2"
      });
      // Source object URL is revoked while thumbnail object URL is returned
      expect(env.revokedUrls).toEqual(["blob:mock-1"]);
      expect(env.createdCanvases).toHaveLength(1);
      expect(env.createdCanvases[0].width).toBe(0);
      expect(env.createdCanvases[0].height).toBe(0);
    } finally {
      (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = origCreateImageBitmap;
      (globalThis as unknown as { Image: unknown }).Image = origImage;
      env.restore();
    }
  });

  it("closes bitmap and falls back to HTMLImageElement when createImageBitmap throws or fails", async () => {
    const env = setupThumbCanvasMock();
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origImage = globalThis.Image;
    const createImageBitmapSpy = vi.fn(async () => {
      throw new Error("Unsupported bitmap decode");
    });
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = createImageBitmapSpy;

    class MockImage {
      naturalWidth = 640;
      naturalHeight = 480;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    (globalThis as unknown as { Image: unknown }).Image = MockImage;

    try {
      const file = new File([new Uint8Array([7, 8, 9])], "weird.bmp", { type: "image/bmp" });
      const meta = await inspectFileForQueue(file, 96);

      expect(createImageBitmapSpy).toHaveBeenCalledTimes(1);
      expect(meta).toEqual({
        width: 640,
        height: 480,
        thumbnailUrl: "blob:mock-2"
      });
      expect(env.revokedUrls).toEqual(["blob:mock-1"]);
    } finally {
      (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = origCreateImageBitmap;
      (globalThis as unknown as { Image: unknown }).Image = origImage;
      env.restore();
    }
  });

  it("rejects unsupported file types without attempting decode", async () => {
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const createImageBitmapSpy = vi.fn();
    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = createImageBitmapSpy;

    try {
      const badFile = new File([new Uint8Array([1, 2])], "notes.txt", { type: "text/plain" });
      await expect(inspectFileForQueue(badFile)).rejects.toThrow(
        'Unsupported image file "notes.txt".'
      );
      expect(createImageBitmapSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = origCreateImageBitmap;
    }
  });
});

describe("inspectFilesForQueue", () => {
  function makeEntries(count: number): BatchImportEntry[] {
    return Array.from({ length: count }, (_, idx) => ({
      id: `batch-${idx + 1}`,
      file: new File([new Uint8Array([idx + 1])], `img-${idx + 1}.jpg`, { type: "image/jpeg" })
    }));
  }

  it("enforces bounded concurrency, preserves input order, and emits progressive contiguous flushes", async () => {
    const entries = makeEntries(10);
    let inFlight = 0;
    let maxInFlight = 0;
    const resolvers = new Map<string, () => void>();
    const flushedBatches: string[][] = [];

    const inspectFile = vi.fn((file: File) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<{ width: number; height: number; thumbnailUrl: string }>(resolve => {
        resolvers.set(file.name, () => {
          inFlight -= 1;
          resolve({
            width: 800,
            height: 600,
            thumbnailUrl: `blob:${file.name}`
          });
        });
      });
    });

    const promise = inspectFilesForQueue(entries, {
      concurrency: BATCH_IMPORT_CONCURRENCY,
      inspectFile,
      onBatchReady: batch => {
        flushedBatches.push(batch.map(item => item.id));
      }
    });

    // Only BATCH_IMPORT_CONCURRENCY (4) workers should be active initially
    expect(inFlight).toBe(BATCH_IMPORT_CONCURRENCY);
    expect(maxInFlight).toBe(BATCH_IMPORT_CONCURRENCY);

    // Finish index 1 and 2 before index 0 -> no flush yet because index 0 is still pending
    resolvers.get("img-2.jpg")!();
    resolvers.get("img-3.jpg")!();
    await Promise.resolve();
    await Promise.resolve();
    expect(flushedBatches).toEqual([]);
    expect(maxInFlight).toBe(BATCH_IMPORT_CONCURRENCY);

    // Finish index 0 -> flushes contiguous [batch-1, batch-2, batch-3] in exact input order
    resolvers.get("img-1.jpg")!();
    await Promise.resolve();
    await Promise.resolve();
    expect(flushedBatches).toEqual([["batch-1", "batch-2", "batch-3"]]);

    // Finish remaining files as workers pull them
    while (resolvers.size > 0) {
      const pending = Array.from(resolvers.entries());
      for (const [name, done] of pending) {
        resolvers.delete(name);
        done();
      }
      await Promise.resolve();
      await Promise.resolve();
    }

    const result = await promise;
    expect(maxInFlight).toBe(BATCH_IMPORT_CONCURRENCY);
    expect(result.map(item => item.id)).toEqual(entries.map(entry => entry.id));
    expect(flushedBatches.length).toBeGreaterThan(1);
    expect(flushedBatches.flat()).toEqual(entries.map(entry => entry.id));
  });

  it("isolates per-file decode errors without aborting sibling files", async () => {
    const entries = makeEntries(5);
    const flushed: BatchQueueItem[] = [];

    const result = await inspectFilesForQueue(entries, {
      concurrency: 4,
      inspectFile: async file => {
        if (file.name === "img-2.jpg" || file.name === "img-4.jpg") {
          throw new Error(`Corrupt header in ${file.name}`);
        }
        return { width: 1024, height: 768, thumbnailUrl: `blob:${file.name}` };
      },
      onBatchReady: batch => flushed.push(...batch)
    });

    expect(result.map(item => item.id)).toEqual([
      "batch-1",
      "batch-2",
      "batch-3",
      "batch-4",
      "batch-5"
    ]);
    expect(flushed.map(item => item.id)).toEqual(result.map(item => item.id));
    expect(result[0].status).toBe("queued");
    expect(result[1].status).toBe("error");
    expect(result[1].error).toBe("Corrupt header in img-2.jpg");
    expect(result[1].thumbnailUrl).toBe("");
    expect(result[2].status).toBe("queued");
    expect(result[3].status).toBe("error");
    expect(result[3].error).toBe("Corrupt header in img-4.jpg");
    expect(result[4].status).toBe("queued");
  });

  it("discards cancelled in-flight and buffered results and revokes their thumbnail URLs", async () => {
    const origRevokeObjectURL = URL.revokeObjectURL;
    const revokedUrls: string[] = [];
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const entries = makeEntries(6);
      let cancelled = false;
      const resolvers = new Map<string, () => void>();
      const flushedIds: string[] = [];

      const promise = inspectFilesForQueue(entries, {
        concurrency: 4,
        isCancelled: () => cancelled,
        inspectFile: file =>
          new Promise(resolve => {
            resolvers.set(file.name, () => {
              resolve({ width: 500, height: 500, thumbnailUrl: `blob:${file.name}` });
            });
          }),
        onBatchReady: batch => {
          flushedIds.push(...batch.map(item => item.id));
        }
      });

      // img-2 finishes while img-1 is still pending -> buffered at results[1], not yet flushed.
      // Worker 1 immediately pulls img-5 into flight.
      resolvers.get("img-2.jpg")!();
      await Promise.resolve();
      await Promise.resolve();
      expect(flushedIds).toEqual([]);
      expect(resolvers.has("img-5.jpg")).toBe(true);

      // User clears the batch queue mid-import
      cancelled = true;

      // Remaining in-flight decodes finish after cancellation
      resolvers.get("img-1.jpg")!();
      resolvers.get("img-3.jpg")!();
      resolvers.get("img-4.jpg")!();
      resolvers.get("img-5.jpg")!();

      const result = await promise;
      expect(flushedIds).toEqual([]);
      expect(result).toEqual([]);
      // All five decoded thumbnails (buffered img-2 + in-flight img-1, img-3, img-4, img-5) must be revoked
      expect(revokedUrls.sort()).toEqual([
        "blob:img-1.jpg",
        "blob:img-2.jpg",
        "blob:img-3.jpg",
        "blob:img-4.jpg",
        "blob:img-5.jpg"
      ]);
      // Workers must not have started img-6 after cancellation
      expect(resolvers.has("img-6.jpg")).toBe(false);
    } finally {
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("reduces multi-file import latency and time-to-first-item versus serial execution", async () => {
    vi.useFakeTimers();
    try {
      const entries = makeEntries(12);
      const decodeMs = 50;

      const makeTimedInspect = () => (file: File) =>
        new Promise<{ width: number; height: number; thumbnailUrl: string }>(resolve => {
          setTimeout(() => {
            resolve({ width: 1200, height: 900, thumbnailUrl: `blob:${file.name}` });
          }, decodeMs);
        });

      // Before: serial execution (concurrency = 1, waiting until end for monolithic flush)
      const serialStart = Date.now();
      const serialPromise = inspectFilesForQueue(entries, {
        concurrency: 1,
        inspectFile: makeTimedInspect()
      });
      await vi.advanceTimersByTimeAsync(entries.length * decodeMs);
      const serialItems = await serialPromise;
      const serialElapsedMs = Date.now() - serialStart;

      // After: bounded parallel pool (concurrency = 4) with progressive flushes
      const parallelStart = Date.now();
      let firstFlushElapsedMs = -1;
      let flushCount = 0;
      const parallelPromise = inspectFilesForQueue(entries, {
        concurrency: BATCH_IMPORT_CONCURRENCY,
        inspectFile: makeTimedInspect(),
        onBatchReady: () => {
          flushCount += 1;
          if (firstFlushElapsedMs < 0) {
            firstFlushElapsedMs = Date.now() - parallelStart;
          }
        }
      });
      await vi.advanceTimersByTimeAsync(
        Math.ceil(entries.length / BATCH_IMPORT_CONCURRENCY) * decodeMs
      );
      const parallelItems = await parallelPromise;
      const parallelElapsedMs = Date.now() - parallelStart;

      expect(serialItems.map(i => i.id)).toEqual(parallelItems.map(i => i.id));
      expect(serialElapsedMs).toBe(600);
      expect(parallelElapsedMs).toBe(150);
      expect(parallelElapsedMs).toBeLessThan(serialElapsedMs / 3);
      expect(firstFlushElapsedMs).toBe(50);
      expect(flushCount).toBeGreaterThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offloads cutout post-processing to runCutoutWorker without cloning srcBuf or running main-thread pixel loops", async () => {
    const w = 12;
    const h = 12;
    const srcPixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const inSubject = x >= 4 && x <= 7 && y >= 4 && y <= 7;
        srcPixels[idx] = inSubject ? 230 : 40;
        srcPixels[idx + 1] = inSubject ? 80 : 120;
        srcPixels[idx + 2] = inSubject ? 60 : 210;
        srcPixels[idx + 3] = 255;
      }
    }
    const rawAlpha = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x >= 4 && x <= 7 && y >= 4 && y <= 7) rawAlpha[y * w + x] = 255;
        else if (x >= 3 && x <= 8 && y >= 3 && y <= 8) rawAlpha[y * w + x] = 135;
      }
    }

    const runWorkerPostProcess = (
      srcRgba: Uint8ClampedArray,
      alpha: Uint8ClampedArray,
      width: number,
      height: number,
      postProcess: CutoutPostProcessOptions
    ) => {
      const actualRefine = vi.mocked(refineAlphaMatte).getMockImplementation()!;
      const actualDecontaminate = vi.mocked(decontaminateForegroundRgba).getMockImplementation()!;
      const actualComposite = vi.mocked(compositeCutoutResult).getMockImplementation()!;
      const actualApplyAlpha = vi.mocked(applyAlphaMatteToRgba).getMockImplementation()!;

      const refined = actualRefine(
        alpha,
        width,
        height,
        postProcess.threshold,
        postProcess.feather,
        undefined,
        postProcess.shiftEdge ?? 0
      );
      const fg =
        (postProcess.decontaminate ?? 0) > 0
          ? actualDecontaminate(srcRgba, refined, width, height, postProcess.decontaminate!)
          : srcRgba;
      const outlineActive = Boolean(
        postProcess.outline &&
          postProcess.outline.enabled &&
          postProcess.outline.width > 0 &&
          postProcess.outline.opacity > 0
      );
      const trimActive = Boolean(postProcess.trimToSubject && postProcess.trimToSubject.enabled);
      if (outlineActive || trimActive) {
        const composited = actualComposite(fg, refined, width, height, {
          backdrop: { mode: "transparent" },
          outline: outlineActive ? postProcess.outline : undefined,
          trim: trimActive ? postProcess.trimToSubject : undefined
        });
        return { rgba: composited.rgba.buffer as ArrayBuffer, width: composited.width, height: composited.height };
      }
      const out = actualApplyAlpha(fg, refined);
      return { rgba: out.buffer as ArrayBuffer, width, height };
    };

    const cutoutConfigs: BatchRecipe["cutout"][] = [
      { enabled: true, threshold: 50, feather: 1 },
      { enabled: true, threshold: 50, feather: 0, shiftEdge: 1 },
      { enabled: true, threshold: 50, feather: 1, shiftEdge: 1, decontaminate: 90 },
      {
        enabled: true,
        threshold: 50,
        feather: 0,
        outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
      },
      {
        enabled: true,
        threshold: 50,
        feather: 0,
        outline: { enabled: true, width: 2, color: "#22aaee", opacity: 100 },
        trimToSubject: { enabled: true, padding: 2 }
      }
    ];

    for (const cutout of cutoutConfigs) {
      const recipe: BatchRecipe = { ...DEFAULT_BATCH_RECIPE, cutout };
      const item = makeQueueItem("offload-1", "photo.png", w, h);

      // 1. Run offloaded rgba path
      const extractedBuf = srcPixels.buffer.slice(0);
      let receivedBuf: ArrayBuffer | null = null;
      let receivedPostProcess: CutoutPostProcessOptions | undefined;
      let offloadedRgba: Uint8ClampedArray | null = null;
      let offloadedW = 0;
      let offloadedH = 0;

      // Precompute off-thread result before clearing main-thread spies
      const workerResult = runWorkerPostProcess(srcPixels, rawAlpha, w, h, {
        threshold: cutout.threshold,
        feather: cutout.feather,
        shiftEdge: cutout.shiftEdge,
        decontaminate: cutout.decontaminate,
        outline: cutout.outline,
        trimToSubject: cutout.trimToSubject
      });

      vi.mocked(refineAlphaMatte).mockClear();
      vi.mocked(decontaminateForegroundRgba).mockClear();
      vi.mocked(compositeCutoutResult).mockClear();
      vi.mocked(applyAlphaMatteToRgba).mockClear();

      const offloadedRunner = new BatchQueueRunner({
        decodeFile: async () => makeFakeCanvas(w, h, "decoded"),
        extractRgbaBuffer: () => extractedBuf,
        runCutoutWorker: async ({ imageRgba, postProcess }) => {
          receivedBuf = imageRgba;
          receivedPostProcess = postProcess;
          return workerResult;
        },
        runEnhanceWorker: async () => {
          throw new Error("should not call enhance");
        },
        createCanvasFromRgba: (rgba, cw, ch) => {
          offloadedRgba = new Uint8ClampedArray(rgba);
          offloadedW = cw;
          offloadedH = ch;
          return makeFakeCanvas(cw, ch, "cutout");
        },
        encodeOutput: async canvas => ({
          blob: new Blob([new Uint8Array([1])], { type: "image/png" }),
          width: canvas.width,
          height: canvas.height
        })
      });

      const summary = await offloadedRunner.run([item], recipe, () => {}, new AbortController().signal);
      expect(summary).toEqual({ completed: 1, failed: 0, cancelled: false });

      // Must transfer extractedBuf directly without srcBuf.slice(0)
      expect(receivedBuf).toBe(extractedBuf);
      expect(receivedPostProcess).toEqual({
        threshold: cutout.threshold,
        feather: cutout.feather,
        shiftEdge: cutout.shiftEdge,
        decontaminate: cutout.decontaminate,
        outline: cutout.outline,
        trimToSubject: cutout.trimToSubject
      });

      // Must NOT invoke any cutout post-processing functions on the main thread
      expect(refineAlphaMatte).not.toHaveBeenCalled();
      expect(decontaminateForegroundRgba).not.toHaveBeenCalled();
      expect(compositeCutoutResult).not.toHaveBeenCalled();
      expect(applyAlphaMatteToRgba).not.toHaveBeenCalled();

      // 2. Compare bit-for-bit against legacy alpha-only fallback path
      let fallbackRgba: Uint8ClampedArray | null = null;
      let fallbackW = 0;
      let fallbackH = 0;
      const fallbackRunner = new BatchQueueRunner({
        decodeFile: async () => makeFakeCanvas(w, h, "decoded"),
        extractRgbaBuffer: () => srcPixels.buffer.slice(0),
        runCutoutWorker: async ({ width, height }) => ({
          alpha: rawAlpha.buffer.slice(0),
          width,
          height
        }),
        runEnhanceWorker: async () => {
          throw new Error("should not call enhance");
        },
        createCanvasFromRgba: (rgba, cw, ch) => {
          fallbackRgba = new Uint8ClampedArray(rgba);
          fallbackW = cw;
          fallbackH = ch;
          return makeFakeCanvas(cw, ch, "cutout");
        },
        encodeOutput: async canvas => ({
          blob: new Blob([new Uint8Array([1])], { type: "image/png" }),
          width: canvas.width,
          height: canvas.height
        })
      });

      await fallbackRunner.run([item], recipe, () => {}, new AbortController().signal);
      expect(offloadedW).toBe(fallbackW);
      expect(offloadedH).toBe(fallbackH);
      expect(Array.from(offloadedRgba!)).toEqual(Array.from(fallbackRgba!));
    }
  });
});

describe("BatchQueueRunner 96px output thumbnails", () => {
  it("encodes 96px PNG thumbnails for transparent outputs and 96px JPEG thumbnails with background fill for opaque outputs", async () => {
    const origDocument = globalThis.document;
    const origCreateObjectURL = URL.createObjectURL;

    interface MockThumbCanvasRecord {
      width: number;
      height: number;
      initialWidth: number;
      initialHeight: number;
      fillStyle: string;
      fillRectCalls: Array<[number, number, number, number]>;
      drawImageCalls: Array<[unknown, number, number, number, number]>;
      toBlobMime?: string;
      toBlobQuality?: number;
      released: boolean;
    }

    const createdThumbCanvases: MockThumbCanvasRecord[] = [];
    let urlCounter = 0;

    const mockDocument = {
      createElement: (tag: string) => {
        if (tag !== "canvas") {
          throw new Error(`Unexpected tag: ${tag}`);
        }
        const record: MockThumbCanvasRecord = {
          width: 0,
          height: 0,
          initialWidth: 0,
          initialHeight: 0,
          fillStyle: "",
          fillRectCalls: [],
          drawImageCalls: [],
          released: false
        };
        createdThumbCanvases.push(record);
        const canvas = {
          get width() {
            return record.width;
          },
          set width(v: number) {
            record.width = v;
            if (v > 0 && record.initialWidth === 0) record.initialWidth = v;
            if (v === 0) record.released = true;
          },
          get height() {
            return record.height;
          },
          set height(v: number) {
            record.height = v;
            if (v > 0 && record.initialHeight === 0) record.initialHeight = v;
            if (v === 0) record.released = true;
          },
          getContext: () => ({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: "low",
            set fillStyle(val: string) {
              record.fillStyle = val;
            },
            get fillStyle() {
              return record.fillStyle;
            },
            fillRect: (x: number, y: number, w: number, h: number) => {
              record.fillRectCalls.push([x, y, w, h]);
            },
            drawImage: (src: unknown, x: number, y: number, w: number, h: number) => {
              record.drawImageCalls.push([src, x, y, w, h]);
            }
          }),
          toBlob: (
            cb: (blob: Blob | null) => void,
            mimeType?: string,
            quality?: number
          ) => {
            record.toBlobMime = mimeType;
            record.toBlobQuality = quality;
            cb(new Blob([new Uint8Array([1, 2, 3])], { type: mimeType ?? "image/jpeg" }));
          }
        };
        return canvas;
      }
    };

    try {
      (globalThis as unknown as { document: unknown }).document = mockDocument;
      URL.createObjectURL = () => `blob:thumb-96-${++urlCounter}`;

      const runner = new BatchQueueRunner({
        decodeFile: async () => makeFakeCanvas(3840, 2160, "decoded-4k"),
        runEnhanceWorker: async () => {
          throw new Error("unexpected");
        },
        encodeOutput: async canvas => ({
          blob: new Blob([new Uint8Array([10, 20, 30])], { type: "image/png" }),
          width: canvas.width,
          height: canvas.height
        })
      });

      const transparentPatches: BatchItemUpdate[] = [];
      const transparentRecipe: BatchRecipe = {
        ...DEFAULT_BATCH_RECIPE,
        export: {
          ...DEFAULT_BATCH_RECIPE.export,
          format: "image/png",
          bgMode: "transparent"
        }
      };

      const summary1 = await runner.run(
        [makeQueueItem("t1", "cutout-4k.png", 3840, 2160)],
        transparentRecipe,
        (_id, patch) => transparentPatches.push(patch),
        new AbortController().signal
      );

      expect(summary1.completed).toBe(1);
      const done1 = transparentPatches.find(p => p.status === "done");
      expect(done1?.outputThumbnailUrl).toBe("blob:thumb-96-1");
      expect(createdThumbCanvases).toHaveLength(1);
      expect(createdThumbCanvases[0].initialWidth).toBe(BATCH_OUTPUT_THUMBNAIL_MAX_DIM);
      expect(createdThumbCanvases[0].initialHeight).toBe(54);
      expect(createdThumbCanvases[0].toBlobMime).toBe("image/png");
      expect(createdThumbCanvases[0].toBlobQuality).toBeUndefined();
      expect(createdThumbCanvases[0].fillRectCalls).toHaveLength(0);
      expect(createdThumbCanvases[0].released).toBe(true);

      const opaquePatches: BatchItemUpdate[] = [];
      const opaqueRecipe: BatchRecipe = {
        ...DEFAULT_BATCH_RECIPE,
        export: {
          ...DEFAULT_BATCH_RECIPE.export,
          format: "image/jpeg",
          bgMode: "white"
        }
      };

      const summary2 = await runner.run(
        [makeQueueItem("o1", "photo-4k.jpg", 3840, 2160)],
        opaqueRecipe,
        (_id, patch) => opaquePatches.push(patch),
        new AbortController().signal
      );

      expect(summary2.completed).toBe(1);
      const done2 = opaquePatches.find(p => p.status === "done");
      expect(done2?.outputThumbnailUrl).toBe("blob:thumb-96-2");
      expect(createdThumbCanvases).toHaveLength(2);
      expect(createdThumbCanvases[1].initialWidth).toBe(BATCH_OUTPUT_THUMBNAIL_MAX_DIM);
      expect(createdThumbCanvases[1].initialHeight).toBe(54);
      expect(createdThumbCanvases[1].toBlobMime).toBe("image/jpeg");
      expect(createdThumbCanvases[1].toBlobQuality).toBe(0.75);
      expect(createdThumbCanvases[1].fillStyle).toBe("#ffffff");
      expect(createdThumbCanvases[1].fillRectCalls).toEqual([[0, 0, 96, 54]]);
      expect(createdThumbCanvases[1].released).toBe(true);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      URL.createObjectURL = origCreateObjectURL;
    }
  });

  it("revokes created outputThumbnailUrl when cancelled right after thumbnail encoding", async () => {
    const origRevokeObjectURL = URL.revokeObjectURL;
    const revoked: string[] = [];
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };

    try {
      const controller = new AbortController();
      const patches: BatchItemUpdate[] = [];
      const hookCalls: Array<{ w: number; h: number; bg: string; maxDim: number }> = [];

      const runner = new BatchQueueRunner({
        decodeFile: async () => makeFakeCanvas(3840, 2160, "decoded-4k"),
        runEnhanceWorker: async () => {
          throw new Error("unexpected");
        },
        encodeOutput: async canvas => ({
          blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }),
          width: canvas.width,
          height: canvas.height
        }),
        encodeOutputThumbnail: async (canvas, effectiveBg, maxDim) => {
          hookCalls.push({ w: canvas.width, h: canvas.height, bg: effectiveBg, maxDim });
          controller.abort();
          return "blob:aborted-thumb-96";
        }
      });

      const summary = await runner.run(
        [makeQueueItem("c1", "cancel-4k.png", 3840, 2160)],
        DEFAULT_BATCH_RECIPE,
        (_id, patch) => patches.push(patch),
        controller.signal
      );

      expect(hookCalls).toEqual([
        { w: 3840, h: 2160, bg: "transparent", maxDim: BATCH_OUTPUT_THUMBNAIL_MAX_DIM }
      ]);
      expect(summary.cancelled).toBe(true);
      expect(summary.completed).toBe(0);
      expect(revoked).toEqual(["blob:aborted-thumb-96"]);
      expect(patches.some(p => p.status === "done")).toBe(false);
      expect(patches[patches.length - 1]?.status).toBe("cancelled");
    } finally {
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("completes items with undefined outputThumbnailUrl when thumbnail encoding fails or returns empty", async () => {
    const patchesByItem = new Map<string, BatchItemUpdate[]>();
    let callIdx = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async () => makeFakeCanvas(1920, 1080, "decoded-hd"),
      runEnhanceWorker: async () => {
        throw new Error("unexpected");
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([4, 5, 6])], { type: "image/png" }),
        width: canvas.width,
        height: canvas.height
      }),
      encodeOutputThumbnail: async () => {
        callIdx += 1;
        if (callIdx === 1) throw new Error("Canvas memory limit exceeded");
        return "";
      }
    });

    const summary = await runner.run(
      [
        makeQueueItem("f1", "first.png", 1920, 1080),
        makeQueueItem("f2", "second.png", 1920, 1080)
      ],
      DEFAULT_BATCH_RECIPE,
      (id, patch) => {
        const list = patchesByItem.get(id) ?? [];
        list.push(patch);
        patchesByItem.set(id, list);
      },
      new AbortController().signal
    );

    expect(summary.completed).toBe(2);
    expect(summary.failed).toBe(0);
    const done1 = patchesByItem.get("f1")?.find(p => p.status === "done");
    const done2 = patchesByItem.get("f2")?.find(p => p.status === "done");
    expect(done1?.outputBlob).toBeInstanceOf(Blob);
    expect(done1?.outputThumbnailUrl).toBeUndefined();
    expect(done2?.outputBlob).toBeInstanceOf(Blob);
    expect(done2?.outputThumbnailUrl).toBeUndefined();
  });
});
