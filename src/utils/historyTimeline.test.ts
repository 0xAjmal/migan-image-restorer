import { describe, expect, it, vi } from "vitest";
import type { EditOperation, MaskCommand } from "../types/document";
import {
  createHistoryTimeline,
  getActiveState,
  initHistoryTimeline,
  MAX_DOCUMENT_SNAPSHOTS,
  MAX_MASK_COMMANDS,
  pushDocumentEntry,
  pushMaskEntry,
  stepRedo,
  stepUndo
} from "./historyTimeline";

function mockCanvas(tag: string, width = 800, height = 600): HTMLCanvasElement {
  return { tag, width, height } as unknown as HTMLCanvasElement;
}

function strokeCmd(x: number, eraser = false): MaskCommand {
  return { kind: "stroke", eraser, brush: 32, hardness: 90, opacity: 100, points: [{ x, y: 10 }] };
}

describe("historyTimeline", () => {
  it("undoes and redoes chronologically across document edits and mask strokes", () => {
    const orig = mockCanvas("orig");
    const rotated = mockCanvas("rotated", 600, 800);
    const toned = mockCanvas("toned", 600, 800);

    const tl = initHistoryTimeline(orig);
    expect(getActiveState(tl).canUndo).toBe(false);
    expect(getActiveState(tl).canReset).toBe(false);

    pushDocumentEntry(tl, rotated, { id: "1", kind: "transform", label: "Rotate 90°" });
    pushDocumentEntry(tl, toned, { id: "2", kind: "enhance", label: "Color/Tone adjustments", scale: 1 });
    pushMaskEntry(tl, strokeCmd(10));
    pushMaskEntry(tl, strokeCmd(20));

    expect(getActiveState(tl).undoLabel).toBe("Brush stroke");
    expect(getActiveState(tl).activeMaskCommands).toHaveLength(2);

    // 1st Undo: reverts second brush stroke without changing document
    const u1 = stepUndo(tl);
    expect(u1.changed).toBe(true);
    expect(u1.documentChanged).toBe(false);
    expect(u1.stepLabel).toBe("Brush stroke");
    expect(u1.state.activeMaskCommands).toHaveLength(1);
    expect(u1.state.activeDoc?.canvas).toBe(toned);

    // 2nd Undo: reverts first brush stroke without changing document
    const u2 = stepUndo(tl);
    expect(u2.changed).toBe(true);
    expect(u2.documentChanged).toBe(false);
    expect(u2.state.activeMaskCommands).toHaveLength(0);
    expect(u2.state.undoLabel).toBe("Color/Tone adjustments");

    // 3rd Undo: reverts Color/Tone adjustment and switches document canvas back to rotated
    const u3 = stepUndo(tl);
    expect(u3.changed).toBe(true);
    expect(u3.documentChanged).toBe(true);
    expect(u3.stepLabel).toBe("Color/Tone adjustments");
    expect(u3.state.activeDoc?.canvas).toBe(rotated);
    expect(u3.state.undoLabel).toBe("Rotate 90°");
    expect(u3.state.redoLabel).toBe("Color/Tone adjustments");

    // Redo replays in exact order
    const r1 = stepRedo(tl);
    expect(r1.documentChanged).toBe(true);
    expect(r1.state.activeDoc?.canvas).toBe(toned);

    const r2 = stepRedo(tl);
    expect(r2.documentChanged).toBe(false);
    expect(r2.state.activeMaskCommands).toHaveLength(1);

    const r3 = stepRedo(tl);
    expect(r3.documentChanged).toBe(false);
    expect(r3.state.activeMaskCommands).toHaveLength(2);
    expect(r3.state.canRedo).toBe(false);
  });

  it("restores active mask strokes from before a document edit when undoing that edit", () => {
    const orig = mockCanvas("orig");
    const adjusted = mockCanvas("adjusted");

    const tl = initHistoryTimeline(orig);
    pushMaskEntry(tl, strokeCmd(5));
    pushMaskEntry(tl, { kind: "box", rect: { x: 1, y: 2, w: 30, h: 40 } });
    pushDocumentEntry(tl, adjusted, { id: "adj", kind: "enhance", label: "Color/Tone adjustments", scale: 1 });

    expect(getActiveState(tl).activeMaskCommands).toHaveLength(0);
    expect(getActiveState(tl).activeDoc?.canvas).toBe(adjusted);

    // Undo the document edit -> restores orig canvas AND both prior mask commands
    const undone = stepUndo(tl);
    expect(undone.documentChanged).toBe(true);
    expect(undone.state.activeDoc?.canvas).toBe(orig);
    expect(undone.state.activeMaskCommands).toHaveLength(2);
    expect(undone.state.activeMaskCommands[0].kind).toBe("stroke");
    expect(undone.state.activeMaskCommands[1].kind).toBe("box");
  });

  it("records loadImage mask commands and supports undo/redo", () => {
    const orig = mockCanvas("orig");
    const importedMask = mockCanvas("imported-mask");

    const tl = initHistoryTimeline(orig);
    pushMaskEntry(tl, strokeCmd(15));
    pushMaskEntry(tl, { kind: "loadImage", image: importedMask });

    expect(getActiveState(tl).undoLabel).toBe("Load mask PNG");
    expect(getActiveState(tl).activeMaskCommands).toHaveLength(2);

    const undone = stepUndo(tl);
    expect(undone.documentChanged).toBe(false);
    expect(undone.stepLabel).toBe("Load mask PNG");
    expect(undone.state.activeMaskCommands).toHaveLength(1);
    expect(undone.state.activeMaskCommands[0].kind).toBe("stroke");
    expect(undone.state.redoLabel).toBe("Load mask PNG");

    const redone = stepRedo(tl);
    expect(redone.documentChanged).toBe(false);
    expect(redone.state.activeMaskCommands).toHaveLength(2);
    expect(redone.state.activeMaskCommands[1]).toEqual({ kind: "loadImage", image: importedMask });
  });

  it("makes Reset a single reversible history step", () => {
    const orig = mockCanvas("orig");
    const edited = mockCanvas("edited");
    const resetCopy = mockCanvas("orig-copy");

    const tl = initHistoryTimeline(orig);
    pushDocumentEntry(tl, edited, { id: "1", kind: "frame", label: "Frame (+24px)", pad: 24, radius: 0 });
    pushMaskEntry(tl, strokeCmd(42));
    expect(getActiveState(tl).canReset).toBe(true);

    // Push reversible Reset entry
    const resetState = pushDocumentEntry(tl, resetCopy, { id: "2", kind: "reset", label: "Reset to original" });
    expect(resetState.activeDoc?.canvas).toBe(resetCopy);
    expect(resetState.canUndo).toBe(true);
    expect(resetState.undoLabel).toBe("Reset to original");
    expect(resetState.canReset).toBe(false);

    // One Ctrl+Z recovers edited image AND its mask stroke
    const recovered = stepUndo(tl);
    expect(recovered.documentChanged).toBe(true);
    expect(recovered.state.activeDoc?.canvas).toBe(edited);
    expect(recovered.state.activeMaskCommands).toHaveLength(1);
    expect(recovered.state.canReset).toBe(true);
  });

  it("caps stored document snapshots at 15 while keeping originalCanvas for Reset", () => {
    const orig = mockCanvas("orig");
    const tl = initHistoryTimeline(orig);

    for (let i = 1; i <= MAX_DOCUMENT_SNAPSHOTS + 5; i++) {
      pushMaskEntry(tl, strokeCmd(i));
      const op: EditOperation = { id: String(i), kind: "transform", label: `Step ${i}` };
      pushDocumentEntry(tl, mockCanvas(`doc-${i}`), op);
    }

    const docEntries = tl.entries.filter(e => e.kind === "document");
    expect(docEntries).toHaveLength(MAX_DOCUMENT_SNAPSHOTS);
    expect(tl.entries[0].kind).toBe("document");
    expect(tl.originalCanvas).toBe(orig);
    expect(getActiveState(tl).canReset).toBe(true);
  });

  it("caps replayable mask commands per document state at 100 and bakes overflow", () => {
    const orig = mockCanvas("orig");
    const tl = initHistoryTimeline(orig);
    const bakeSpy = vi.fn();

    for (let i = 0; i < MAX_MASK_COMMANDS + 5; i++) {
      pushMaskEntry(tl, strokeCmd(i), bakeSpy);
    }

    expect(bakeSpy).toHaveBeenCalledTimes(5);
    expect(getActiveState(tl).activeMaskCommands).toHaveLength(MAX_MASK_COMMANDS);
  });

  it("handles empty timeline safely", () => {
    const tl = createHistoryTimeline();
    expect(getActiveState(tl).canUndo).toBe(false);
    expect(getActiveState(tl).canRedo).toBe(false);
    expect(getActiveState(tl).canReset).toBe(false);
    expect(stepUndo(tl).changed).toBe(false);
    expect(stepRedo(tl).changed).toBe(false);
  });
});
