import { describe, expect, it } from "vitest";
import type { EditNode } from "../types/document";
import {
  appendEditNode,
  canRedoHistory,
  canUndoHistory,
  createEditHistory,
  currentHistoryEntry,
  deleteEditNode,
  pushHistoryEntry,
  redoHistory,
  reorderEditNode,
  toggleEditNode,
  undoHistory,
  updateEditNode
} from "./editHistory";
import { DEFAULT_ADJUSTMENTS } from "./imageOps";

describe("editHistory", () => {
  it("steps cleanly through more than 20 undo/redo operations without dropping original image state", () => {
    let history = createEditHistory();
    let nodes: EditNode[] = [];

    for (let i = 1; i <= 25; i++) {
      const node: EditNode = {
        id: `n-${i}`,
        kind: "rotate",
        label: `Rotate ${i}°`,
        enabled: true,
        angleDeg: i
      };
      nodes = appendEditNode(nodes, node);
      history = pushHistoryEntry(history, `Add Rotate ${i}°`, nodes, node.id);
    }

    expect(currentHistoryEntry(history).nodes).toHaveLength(25);
    expect(canUndoHistory(history)).toBe(true);
    expect(canRedoHistory(history)).toBe(false);

    // Undo all 25 steps back to the original image state
    for (let i = 25; i >= 1; i--) {
      history = undoHistory(history);
      expect(currentHistoryEntry(history).nodes).toHaveLength(i - 1);
    }

    expect(currentHistoryEntry(history).label).toBe("original image");
    expect(currentHistoryEntry(history).nodes).toEqual([]);
    expect(canUndoHistory(history)).toBe(false);
    expect(canRedoHistory(history)).toBe(true);

    // Redo all 25 steps
    for (let i = 1; i <= 25; i++) {
      history = redoHistory(history);
      expect(currentHistoryEntry(history).nodes).toHaveLength(i);
    }
    expect(canRedoHistory(history)).toBe(false);
  });

  it("records parameter updates, visibility toggles, reorders, and deletions", () => {
    let nodes: EditNode[] = [];
    const adjNode: EditNode = {
      id: "adj-1",
      kind: "adjustments",
      label: "Color & Tone",
      enabled: true,
      values: { ...DEFAULT_ADJUSTMENTS, contrast: 25 },
      maskOnly: false
    };
    const frameNode: EditNode = {
      id: "frame-1",
      kind: "frame",
      label: "Frame (+20px)",
      enabled: true,
      padding: 20,
      radius: 4,
      bgColor: "#111111"
    };

    nodes = appendEditNode(nodes, adjNode);
    nodes = appendEditNode(nodes, frameNode);

    // Toggle visibility
    const toggled = toggleEditNode(nodes, "adj-1");
    expect(toggled[0].enabled).toBe(false);

    // Update in place
    const updated = updateEditNode(toggled, {
      ...adjNode,
      enabled: true,
      values: { ...DEFAULT_ADJUSTMENTS, grayscale: true }
    });
    expect(updated[0].label).toBe("Color & Tone (B&W)");

    // Reorder frame earlier (delta -1)
    const reordered = reorderEditNode(updated, "frame-1", -1);
    expect(reordered.map(n => n.id)).toEqual(["frame-1", "adj-1"]);

    // Delete frame
    const deleted = deleteEditNode(reordered, "frame-1");
    expect(deleted.map(n => n.id)).toEqual(["adj-1"]);
  });

  it("clears redo branch when pushing a new edit after undo", () => {
    let history = createEditHistory();
    const n1: EditNode = { id: "1", kind: "flip", label: "Flip Horizontal", enabled: true, horizontal: true, vertical: false };
    const n2: EditNode = { id: "2", kind: "flip", label: "Flip Vertical", enabled: true, horizontal: false, vertical: true };

    history = pushHistoryEntry(history, "Add n1", [n1], "1");
    history = pushHistoryEntry(history, "Add n2", [n1, n2], "2");
    history = undoHistory(history);
    expect(canRedoHistory(history)).toBe(true);

    const n3: EditNode = { id: "3", kind: "rotate", label: "Rotate 90°", enabled: true, angleDeg: 90 };
    history = pushHistoryEntry(history, "Add n3", [n1, n3], "3");
    expect(canRedoHistory(history)).toBe(false);
    expect(currentHistoryEntry(history).nodes.map(n => n.id)).toEqual(["1", "3"]);
  });
});
