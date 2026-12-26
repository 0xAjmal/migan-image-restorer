import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GenerateHistoryItem } from "../utils/generateHistory";
import { GenerateWorkspace } from "./GenerateWorkspace";

function makeBatchHistory(count: 1 | 2 | 4, batchId = "batch-1", baseSeed = 42): GenerateHistoryItem[] {
  const items: GenerateHistoryItem[] = [];
  for (let i = 0; i < count; i++) {
    items.unshift({
      id: `${batchId}-${i}-${baseSeed + i}`,
      batchId,
      variationIndex: i,
      variationTotal: count,
      prompt: "a futuristic greenhouse inside a misty pine forest, photorealistic",
      seed: baseSeed + i,
      width: 512,
      height: 512,
      engineUsed: "wasm",
      vaeEngineUsed: "wasm",
      ditMs: 1100,
      decodeMs: 420,
      elapsedMs: 1520,
      matchedTokens: 11,
      matchedWholeWords: 9,
      unmatchedWords: [],
      blob: new Blob(["img"], { type: "image/png" }),
      objectUrl: `blob:seed-${baseSeed + i}`,
      createdAt: 1_700_000_000_000 + i
    });
  }
  return items;
}

describe("GenerateWorkspace", () => {
  it("renders Variations (1, 2, 4) selector in Generation Settings and hides empty history strip", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace defaultEngine="wasm" onOpenInEditor={() => {}} />
    );

    expect(html).toContain("GENERATION SETTINGS");
    expect(html).toContain('aria-label="Variations count"');
    expect(html).toContain(">1</button>");
    expect(html).toContain(">2</button>");
    expect(html).toContain(">4</button>");
    expect(html).not.toContain('data-testid="generate-history-strip"');
    expect(html).not.toContain('aria-label="Canvas view mode"');
  });

  it("renders 2x2 variation grid, view toggle, and docked session history strip for a 4-variation batch", () => {
    const history = makeBatchHistory(4, "batch-4", 42);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onOpenInEditor={() => {}}
        initialHistory={history}
        initialVariations={4}
      />
    );

    expect(html).toContain('aria-label="Canvas view mode"');
    expect(html).toContain(">2x2 Grid</button>");
    expect(html).toContain(">Focus</button>");
    expect(html).toContain('data-testid="generate-variation-grid"');
    expect(html).toContain("Seed 42");
    expect(html).toContain("Seed 43");
    expect(html).toContain("Seed 44");
    expect(html).toContain("Seed 45");
    expect(html).toContain("SESSION HISTORY (4)");
    expect(html).toContain("Reuse Prompt &amp; Seed");
    expect(html).toContain("Download PNG");
    expect(html).toContain("Open in Editor");
    expect(html).toContain('aria-label="Remove Seed 42 from history"');
  });

  it("renders Focus view without 2x2 Grid toggle for a single-variation output while showing history strip", () => {
    const history = makeBatchHistory(1, "batch-1", 77);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onOpenInEditor={() => {}}
        initialHistory={history}
        initialVariations={1}
      />
    );

    expect(html).not.toContain('aria-label="Canvas view mode"');
    expect(html).not.toContain('data-testid="generate-variation-grid"');
    expect(html).toContain("SESSION HISTORY (1)");
    expect(html).toContain("Active: Seed 77");
  });

  it("encodes prompt embeddings once outside the variation loop in nitroWorker.ts", () => {
    const workerSrc = readFileSync(
      resolve(__dirname, "../worker/nitroWorker.ts"),
      "utf8"
    );
    const encodeIdx = workerSrc.indexOf("encodePromptFromLut(");
    const loopIdx = workerSrc.indexOf("for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++)");
    const embedIdx = workerSrc.indexOf("const embedTensor = new ort.Tensor(");

    expect(encodeIdx).toBeGreaterThan(-1);
    expect(embedIdx).toBeGreaterThan(encodeIdx);
    expect(loopIdx).toBeGreaterThan(embedIdx);
  });
});
