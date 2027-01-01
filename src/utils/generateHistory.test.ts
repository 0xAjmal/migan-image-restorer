import { describe, expect, it } from "vitest";
import {
  GENERATE_UPSCALE_FACTORS,
  MAX_GENERATE_HISTORY,
  appendGenerateHistory,
  computeVariationProgressPct,
  computeVariationSeeds,
  formatGenerateDownloadFilename,
  formatResolutionBadge,
  formatVariationProgressMessage,
  getBatchHistoryItems,
  getItemUpscaleFactor,
  getSpanModelKeyForFactor,
  getTargetResolution,
  removeGenerateHistoryItem,
  sanitizeGenerateUpscaleFactor,
  sanitizeVariationCount,
  updateGenerateHistoryItem,
  type GenerateHistoryItem,
  type VariationCount
} from "./generateHistory";

function makeHistoryItem(
  overrides: Partial<GenerateHistoryItem> & { id: string; seed: number }
): GenerateHistoryItem {
  const { id, seed, ...rest } = overrides;
  return {
    id,
    batchId: "batch-1",
    variationIndex: 0,
    variationTotal: 1,
    prompt: "a futuristic greenhouse inside a misty pine forest",
    seed,
    width: 512,
    height: 512,
    engineUsed: "wasm",
    vaeEngineUsed: "wasm",
    ditMs: 1200,
    decodeMs: 400,
    elapsedMs: 1600,
    matchedTokens: 12,
    matchedWholeWords: 8,
    unmatchedWords: [],
    blob: new Blob(["png"], { type: "image/png" }),
    objectUrl: `blob:test-${id}`,
    createdAt: 1_700_000_000_000,
    ...rest
  };
}

describe("generateHistory", () => {
  it("sanitizes variation counts to 1, 2, or 4", () => {
    expect(sanitizeVariationCount(1)).toBe(1);
    expect(sanitizeVariationCount(2)).toBe(2);
    expect(sanitizeVariationCount(4)).toBe(4);
    expect(sanitizeVariationCount(3)).toBe(2);
    expect(sanitizeVariationCount(8)).toBe(4);
    expect(sanitizeVariationCount(0)).toBe(1);
    expect(sanitizeVariationCount(-5)).toBe(1);
    expect(sanitizeVariationCount("4")).toBe(4);
    expect(sanitizeVariationCount(undefined)).toBe(1);
  });

  it("computes sequential seeds from base seed", () => {
    expect(computeVariationSeeds(42, 1)).toEqual([42]);
    expect(computeVariationSeeds(42, 2)).toEqual([42, 43]);
    expect(computeVariationSeeds(42, 4)).toEqual([42, 43, 44, 45]);
    expect(computeVariationSeeds(Number.NaN, 2)).toEqual([42, 43]);
    expect(computeVariationSeeds(10.9, 2)).toEqual([10, 11]);
  });

  it("prepends new items newest-first and evicts oldest beyond the 24-item cap", () => {
    let history: GenerateHistoryItem[] = [];
    const evictedUrls: string[] = [];

    for (let i = 0; i < MAX_GENERATE_HISTORY + 3; i++) {
      const item = makeHistoryItem({ id: `item-${i}`, seed: 100 + i });
      const res = appendGenerateHistory(history, item);
      history = res.nextHistory;
      for (const ev of res.evicted) {
        evictedUrls.push(ev.objectUrl);
      }
    }

    expect(history).toHaveLength(MAX_GENERATE_HISTORY);
    expect(history[0].id).toBe(`item-${MAX_GENERATE_HISTORY + 2}`);
    expect(history[history.length - 1].id).toBe("item-3");
    expect(evictedUrls).toEqual(["blob:test-item-0", "blob:test-item-1", "blob:test-item-2"]);
  });

  it("removes a history item and updates selectedId cleanly", () => {
    const a = makeHistoryItem({ id: "a", seed: 42 });
    const b = makeHistoryItem({ id: "b", seed: 43 });
    const c = makeHistoryItem({ id: "c", seed: 44 });
    const history = [c, b, a];

    // Deleting selected middle item falls back to next item at same index
    const res1 = removeGenerateHistoryItem(history, "b", "b");
    expect(res1.removed?.id).toBe("b");
    expect(res1.nextHistory.map(i => i.id)).toEqual(["c", "a"]);
    expect(res1.nextSelectedId).toBe("a");

    // Deleting unselected item preserves current selection
    const res2 = removeGenerateHistoryItem(res1.nextHistory, "c", "a");
    expect(res2.removed?.id).toBe("c");
    expect(res2.nextSelectedId).toBe("a");

    // Deleting last remaining item clears selection to null
    const res3 = removeGenerateHistoryItem(res2.nextHistory, "a", "a");
    expect(res3.nextHistory).toEqual([]);
    expect(res3.nextSelectedId).toBeNull();

    // Deleting unknown id is a no-op
    const res4 = removeGenerateHistoryItem(history, "missing", "c");
    expect(res4.removed).toBeNull();
    expect(res4.nextHistory).toBe(history);
    expect(res4.nextSelectedId).toBe("c");
  });

  it("returns batch items sorted ascending by variationIndex regardless of history order", () => {
    const items: GenerateHistoryItem[] = [
      makeHistoryItem({ id: "b2-3", batchId: "b2", variationIndex: 3, variationTotal: 4 as VariationCount, seed: 45 }),
      makeHistoryItem({ id: "b2-1", batchId: "b2", variationIndex: 1, variationTotal: 4 as VariationCount, seed: 43 }),
      makeHistoryItem({ id: "b1-0", batchId: "b1", variationIndex: 0, variationTotal: 1 as VariationCount, seed: 10 }),
      makeHistoryItem({ id: "b2-2", batchId: "b2", variationIndex: 2, variationTotal: 4 as VariationCount, seed: 44 }),
      makeHistoryItem({ id: "b2-0", batchId: "b2", variationIndex: 0, variationTotal: 4 as VariationCount, seed: 42 })
    ];

    const batch2 = getBatchHistoryItems(items, "b2");
    expect(batch2.map(i => i.seed)).toEqual([42, 43, 44, 45]);
    expect(getBatchHistoryItems(items, null)).toEqual([]);
  });

  it("formats per-variation progress messages and monotonically increasing percentages", () => {
    expect(
      formatVariationProgressMessage({
        variationIndex: 1,
        variationTotal: 4,
        stage: "sampling",
        step: 3,
        totalSteps: 4,
        engineLabel: "WASM"
      })
    ).toBe("Variation 2 of 4 · Step 3 of 4 (WASM)...");

    expect(
      formatVariationProgressMessage({
        variationIndex: 0,
        variationTotal: 1,
        stage: "sampling",
        step: 2,
        totalSteps: 4,
        engineLabel: "WEBGPU"
      })
    ).toBe("Generating step 2/4 (WEBGPU)...");

    expect(
      formatVariationProgressMessage({
        variationIndex: 2,
        variationTotal: 4,
        stage: "decoding",
        engineLabel: "WASM"
      })
    ).toBe("Variation 3 of 4 · Decoding 512×512 image (WASM)...");

    const p0 = computeVariationProgressPct({
      variationIndex: 0,
      variationTotal: 4,
      stage: "sampling",
      step: 0,
      totalSteps: 4
    });
    const p1 = computeVariationProgressPct({
      variationIndex: 1,
      variationTotal: 4,
      stage: "sampling",
      step: 2,
      totalSteps: 4
    });
    const p2 = computeVariationProgressPct({
      variationIndex: 3,
      variationTotal: 4,
      stage: "decoding",
      totalSteps: 4
    });
    expect(p0).toBeGreaterThan(0);
    expect(p1).toBeGreaterThan(p0);
    expect(p2).toBeGreaterThan(p1);
    expect(p2).toBeLessThanOrEqual(99);
  });

  it("sanitizes upscale factors, maps SPAN models, formats badges and filenames, and updates history items in place", () => {
    expect(GENERATE_UPSCALE_FACTORS).toEqual([1, 2, 4]);
    expect(sanitizeGenerateUpscaleFactor(1)).toBe(1);
    expect(sanitizeGenerateUpscaleFactor(2)).toBe(2);
    expect(sanitizeGenerateUpscaleFactor(4)).toBe(4);
    expect(sanitizeGenerateUpscaleFactor(3)).toBe(2);
    expect(sanitizeGenerateUpscaleFactor(8)).toBe(4);
    expect(sanitizeGenerateUpscaleFactor("2")).toBe(2);
    expect(sanitizeGenerateUpscaleFactor(undefined)).toBe(1);

    expect(getSpanModelKeyForFactor(2)).toBe("span2x");
    expect(getSpanModelKeyForFactor(4)).toBe("span4x");
    expect(getTargetResolution(512, 1)).toBe(512);
    expect(getTargetResolution(512, 2)).toBe(1024);
    expect(getTargetResolution(512, 4)).toBe(2048);

    expect(getItemUpscaleFactor({ width: 512, height: 512 })).toBe(1);
    expect(getItemUpscaleFactor({ width: 1024, height: 1024 })).toBe(2);
    expect(getItemUpscaleFactor({ width: 2048, height: 2048 })).toBe(4);
    expect(getItemUpscaleFactor({ width: 512, height: 512, upscaleFactor: 2 })).toBe(2);

    expect(formatResolutionBadge(512, 512)).toBe("512px");
    expect(formatResolutionBadge(1024, 1024)).toBe("1024px");
    expect(formatResolutionBadge(2048, 2048)).toBe("2048px");

    expect(formatGenerateDownloadFilename("minit2i", 42, 1)).toBe("minit2i-42.png");
    expect(formatGenerateDownloadFilename("minit2i", 42, 2)).toBe("minit2i-42-2x.png");
    expect(formatGenerateDownloadFilename("dreamlite2", 99, 4)).toBe("dreamlite2-99-4x.png");

    const a = makeHistoryItem({ id: "a", seed: 42 });
    const b = makeHistoryItem({ id: "b", seed: 43 });
    const history = [b, a];
    const res = updateGenerateHistoryItem(history, "a", item => ({
      ...item,
      width: 1024,
      height: 1024,
      upscaleFactor: 2,
      objectUrl: "blob:upscaled-a"
    }));
    expect(res.previous?.objectUrl).toBe("blob:test-a");
    expect(res.updated?.width).toBe(1024);
    expect(res.updated?.upscaleFactor).toBe(2);
    expect(res.nextHistory.map(i => i.id)).toEqual(["b", "a"]);
    expect(res.nextHistory[1].objectUrl).toBe("blob:upscaled-a");

    const missing = updateGenerateHistoryItem(history, "missing", item => item);
    expect(missing.previous).toBeNull();
    expect(missing.updated).toBeNull();
    expect(missing.nextHistory).toBe(history);
  });
});
