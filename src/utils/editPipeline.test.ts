import { describe, expect, it } from "vitest";
import type { EditNode, RestoreCheckpointNode } from "../types/document";
import { DEFAULT_ADJUSTMENTS } from "./imageOps";
import {
  computeUpstreamSignature,
  evaluateEditPipeline,
  MAX_SOURCE_PIXELS,
  PipelineCache,
  type CanvasLike,
  type PipelineExecutor
} from "./editPipeline";

interface MockCanvas extends CanvasLike {
  ops: string[];
}

function createMockExecutor(): PipelineExecutor<MockCanvas> {
  return {
    clone: src => ({ width: src.width, height: src.height, ops: [...src.ops] }),
    crop: (src, node) => ({
      width: node.crop.w,
      height: node.crop.h,
      ops: [...src.ops, `crop(${node.crop.w}x${node.crop.h})`]
    }),
    resize: (src, node) => ({
      width: node.width,
      height: node.height,
      ops: [...src.ops, `resize(${node.width}x${node.height},${node.mode})`]
    }),
    rotate: (src, node) => {
      const swap = ((node.angleDeg % 360) + 360) % 360 === 90 || ((node.angleDeg % 360) + 360) % 360 === 270;
      return {
        width: swap ? src.height : src.width,
        height: swap ? src.width : src.height,
        ops: [...src.ops, `rotate(${node.angleDeg})`]
      };
    },
    flip: (src, node) => ({
      width: src.width,
      height: src.height,
      ops: [...src.ops, `flip(${node.horizontal ? "h" : ""}${node.vertical ? "v" : ""})`]
    }),
    adjustments: (src, node) => ({
      width: src.width,
      height: src.height,
      ops: [...src.ops, `adj(b=${node.values.brightness},g=${node.values.grayscale ? 1 : 0})`]
    }),
    text: (src, node) => ({
      width: src.width,
      height: src.height,
      ops: [...src.ops, `text(${node.options.text})`]
    }),
    frame: (src, node) => ({
      width: src.width + node.padding * 2,
      height: src.height + node.padding * 2,
      ops: [...src.ops, `frame(${node.padding})`]
    })
  };
}

function makeSampleNodes(): EditNode[] {
  return [
    {
      id: "n1",
      kind: "resize",
      label: "Resize (800×600)",
      enabled: true,
      width: 800,
      height: 600,
      mode: "fit",
      lockAspect: true
    },
    {
      id: "n2",
      kind: "rotate",
      label: "Rotate 90°",
      enabled: true,
      angleDeg: 90
    },
    {
      id: "n3",
      kind: "adjustments",
      label: "Color & Tone",
      enabled: true,
      values: { ...DEFAULT_ADJUSTMENTS, brightness: 20, grayscale: true },
      maskOnly: false
    },
    {
      id: "n4",
      kind: "text",
      label: "Text: Summer 2026",
      enabled: true,
      options: {
        text: "Summer 2026",
        xPct: 50,
        yPct: 50,
        fontSize: 48,
        fontFamily: "Manrope",
        color: "#ffffff",
        strokeColor: "#000000",
        align: "center"
      }
    },
    {
      id: "n5",
      kind: "frame",
      label: "Frame (+24px)",
      enabled: true,
      padding: 24,
      radius: 0,
      bgColor: "#10131a"
    }
  ];
}

describe("evaluateEditPipeline", () => {
  it("replays enabled nodes deterministically in order", () => {
    const original: MockCanvas = { width: 1000, height: 800, ops: ["orig"] };
    const nodes = makeSampleNodes();
    const res = evaluateEditPipeline(original, nodes, { executor: createMockExecutor() });

    expect(res.canvas.ops).toEqual([
      "orig",
      "resize(800x600,fit)",
      "rotate(90)",
      "adj(b=20,g=1)",
      "text(Summer 2026)",
      "frame(24)"
    ]);
    // 800x600 -> rotated 90 => 600x800 -> frame +24 => 648x848
    expect(res.canvas.width).toBe(648);
    expect(res.canvas.height).toBe(848);
    expect(res.nodesExecuted).toBe(5);
  });

  it("skips disabled nodes and preserves downstream steps", () => {
    const original: MockCanvas = { width: 1000, height: 800, ops: ["orig"] };
    const nodes = makeSampleNodes().map(n => (n.id === "n3" ? { ...n, enabled: false } : n));
    const res = evaluateEditPipeline(original, nodes, { executor: createMockExecutor() });

    expect(res.canvas.ops).toEqual([
      "orig",
      "resize(800x600,fit)",
      "rotate(90)",
      "text(Summer 2026)",
      "frame(24)"
    ]);
  });

  it("uses LRU cache checkpoints and only recomputes downstream of modified node", () => {
    const original: MockCanvas = { width: 1000, height: 800, ops: ["orig"] };
    const cache = new PipelineCache<MockCanvas>(10_000_000);
    const executor = createMockExecutor();
    const nodes = makeSampleNodes();

    const first = evaluateEditPipeline(original, nodes, { docKey: "d1", cache, executor });
    expect(first.cacheHits).toBe(0);
    expect(first.nodesExecuted).toBe(5);

    // Edit text node n4 in place -> should hit cache at n3 and execute only n4 & n5
    const edited = nodes.map(n =>
      n.id === "n4" && n.kind === "text" ? { ...n, options: { ...n.options, text: "Winter 2026" } } : n
    );
    const second = evaluateEditPipeline(original, edited, { docKey: "d1", cache, executor });
    expect(second.cacheHits).toBe(1);
    expect(second.nodesExecuted).toBe(2);
    expect(second.canvas.ops).toContain("text(Winter 2026)");
    expect(second.canvas.ops).toContain("frame(24)");
  });

  it("evicts least-recently-used entries when LRU pixel budget is exceeded", () => {
    const cache = new PipelineCache<MockCanvas>(1_000);
    expect(cache.set("a", { width: 20, height: 20, ops: [] })).toBe(true); // 400 px
    expect(cache.set("b", { width: 20, height: 20, ops: [] })).toBe(true); // 400 px -> total 800
    expect(cache.get("a")).toBeDefined(); // refresh "a" so "b" is LRU
    expect(cache.set("c", { width: 20, height: 20, ops: [] })).toBe(true); // evicts "b"
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBeDefined();
    expect(cache.get("c")).toBeDefined();
    expect(cache.usedPixels).toBe(800);
  });

  it("enforces MAX_SOURCE_PIXELS (64 MP) guard during evaluation", () => {
    const original: MockCanvas = { width: 1000, height: 1000, ops: ["orig"] };
    const hugeResize: EditNode[] = [
      {
        id: "huge",
        kind: "resize",
        label: "Huge Resize",
        enabled: true,
        width: 9000,
        height: 9000,
        mode: "stretch",
        lockAspect: false
      }
    ];
    expect(() => evaluateEditPipeline(original, hugeResize, { executor: createMockExecutor() })).toThrow(
      `${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP`
    );
  });

  it("detects stale AI checkpoints when upstream nodes change and replays downstream nodes over checkpoint", () => {
    const original: MockCanvas = { width: 500, height: 500, ops: ["orig"] };
    const upstreamAdj: EditNode = {
      id: "a1",
      kind: "adjustments",
      label: "Color & Tone",
      enabled: true,
      values: { ...DEFAULT_ADJUSTMENTS, brightness: 10 },
      maskOnly: false
    };
    const aiCheckpoint: MockCanvas = { width: 500, height: 500, ops: ["ai_restored"] };
    const restoreNode: RestoreCheckpointNode = {
      id: "ai1",
      kind: "restore",
      label: "AI Restore (Pinned)",
      enabled: true,
      pinned: true,
      regions: 1,
      checkpoint: aiCheckpoint as unknown as HTMLCanvasElement,
      upstreamSignature: computeUpstreamSignature([upstreamAdj], 1)
    };
    const downstreamFrame: EditNode = {
      id: "f1",
      kind: "frame",
      label: "Frame (+10px)",
      enabled: true,
      padding: 10,
      radius: 0,
      bgColor: "#000000"
    };

    const executor = createMockExecutor();
    const clean = evaluateEditPipeline(original, [upstreamAdj, restoreNode, downstreamFrame], { executor });
    expect(clean.staleNodeIds).toEqual([]);
    expect(clean.canvas.ops).toEqual(["ai_restored", "frame(10)"]);

    // Modify upstream adjustment -> AI checkpoint becomes stale, downstream still replays on checkpoint
    const modifiedUpstream: EditNode = {
      ...upstreamAdj,
      values: { ...DEFAULT_ADJUSTMENTS, brightness: 40 }
    };
    const stale = evaluateEditPipeline(original, [modifiedUpstream, restoreNode, downstreamFrame], { executor });
    expect(stale.staleNodeIds).toEqual(["ai1"]);
    expect(stale.canvas.ops).toEqual(["ai_restored", "frame(10)"]);
  });
});
