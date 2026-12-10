import { describe, expect, it } from "vitest";
import {
  BatchCancelledError,
  BatchQueueRunner,
  computeRecipeHash,
  DEFAULT_BATCH_RECIPE,
  isBatchItemOutdated,
  type BatchItemUpdate,
  type BatchQueueItem,
  type BatchRecipe
} from "./batchRunner";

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
        mode: "span2x",
        detailAmount: 45,
        grainAmount: 14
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
        mode: "span2x",
        detailAmount: 45,
        grainAmount: 14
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
          mode,
          detailAmount: 60,
          grainAmount: 22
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
        mode: "sharpen_grain",
        detailAmount: 50,
        grainAmount: 18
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
        mode: "sharpen",
        detailAmount: 45,
        grainAmount: 14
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

  it("prefers explicit async applySharpen override over runSharpenWorker and avoids redundant buffer copies in defaultExtractRgbaBuffer", async () => {
    const items = [makeQueueItem("1", "override.jpg", 100, 100)];
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        mode: "sharpen_grain",
        detailAmount: 35,
        grainAmount: 10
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
});

describe("computeRecipeHash & isBatchItemOutdated", () => {
  it("produces deterministic hashes for identical recipes regardless of property insertion order", () => {
    const hashA = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const reordered: BatchRecipe = {
      export: {
        bgMode: DEFAULT_BATCH_RECIPE.export.bgMode,
        suffix: DEFAULT_BATCH_RECIPE.export.suffix,
        targetKb: DEFAULT_BATCH_RECIPE.export.targetKb,
        quality: DEFAULT_BATCH_RECIPE.export.quality,
        format: DEFAULT_BATCH_RECIPE.export.format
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
        grainAmount: DEFAULT_BATCH_RECIPE.enhancement.grainAmount,
        detailAmount: DEFAULT_BATCH_RECIPE.enhancement.detailAmount,
        mode: DEFAULT_BATCH_RECIPE.enhancement.mode,
        enabled: DEFAULT_BATCH_RECIPE.enhancement.enabled
      }
    };

    const hashB = computeRecipeHash(reordered);
    expect(hashA).toMatch(/^[0-9a-f]{16}$/);
    expect(hashB).toBe(hashA);
  });

  it("changes hash when any recipe section or export setting changes", () => {
    const base = computeRecipeHash(DEFAULT_BATCH_RECIPE);

    expect(
      computeRecipeHash({
        ...DEFAULT_BATCH_RECIPE,
        color: {
          enabled: true,
          adjustments: { ...DEFAULT_BATCH_RECIPE.color.adjustments, grayscale: true }
        }
      })
    ).not.toBe(base);

    expect(
      computeRecipeHash({
        ...DEFAULT_BATCH_RECIPE,
        transform: { ...DEFAULT_BATCH_RECIPE.transform, enabled: true, rotateDeg: 90 }
      })
    ).not.toBe(base);

    expect(
      computeRecipeHash({
        ...DEFAULT_BATCH_RECIPE,
        enhancement: { ...DEFAULT_BATCH_RECIPE.enhancement, enabled: true }
      })
    ).not.toBe(base);

    expect(
      computeRecipeHash({
        ...DEFAULT_BATCH_RECIPE,
        export: { ...DEFAULT_BATCH_RECIPE.export, suffix: "-v2" }
      })
    ).not.toBe(base);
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
});
