import { formatNodeLabel, isAiCheckpointNode, type EditNode } from "../types/document";
import { computeUpstreamSignature } from "./editPipeline";

export const MAX_EDIT_HISTORY = 200;

export interface EditHistoryEntry {
  label: string;
  nodes: EditNode[];
  selectedNodeId: string | null;
}

export interface EditHistoryState {
  entries: EditHistoryEntry[];
  index: number;
  maxEntries: number;
}

export function createEditHistory(maxEntries: number = MAX_EDIT_HISTORY): EditHistoryState {
  return {
    entries: [{ label: "original image", nodes: [], selectedNodeId: null }],
    index: 0,
    maxEntries: Math.max(2, maxEntries)
  };
}

export function currentHistoryEntry(state: EditHistoryState): EditHistoryEntry {
  return state.entries[state.index] ?? state.entries[0];
}

export function canUndoHistory(state: EditHistoryState): boolean {
  return state.index > 0;
}

export function canRedoHistory(state: EditHistoryState): boolean {
  return state.index < state.entries.length - 1;
}

export function pushHistoryEntry(
  state: EditHistoryState,
  label: string,
  nodes: EditNode[],
  selectedNodeId: string | null = null
): EditHistoryState {
  const trimmed = state.entries.slice(0, state.index + 1);
  trimmed.push({ label, nodes: [...nodes], selectedNodeId });

  // Preserve index 0 ("original image") if history ever exceeds maxEntries
  if (trimmed.length > state.maxEntries) {
    const excess = trimmed.length - state.maxEntries;
    trimmed.splice(1, excess);
  }

  return {
    ...state,
    entries: trimmed,
    index: trimmed.length - 1
  };
}

export function undoHistory(state: EditHistoryState): EditHistoryState {
  if (!canUndoHistory(state)) return state;
  return { ...state, index: state.index - 1 };
}

export function redoHistory(state: EditHistoryState): EditHistoryState {
  if (!canRedoHistory(state)) return state;
  return { ...state, index: state.index + 1 };
}

export function appendEditNode(nodes: EditNode[], node: EditNode): EditNode[] {
  return [...nodes, { ...node, label: node.label || formatNodeLabel(node) }];
}

export function updateEditNode(nodes: EditNode[], updated: EditNode): EditNode[] {
  return nodes.map(n => (n.id === updated.id ? { ...updated, label: formatNodeLabel(updated) } : n));
}

export function toggleEditNode(nodes: EditNode[], nodeId: string): EditNode[] {
  return nodes.map(n => (n.id === nodeId ? { ...n, enabled: !n.enabled } : n));
}

/**
 * Moves a node in execution order by `delta` (+1 = later / higher in visual stack, -1 = earlier / lower in visual stack).
 */
export function reorderEditNode(nodes: EditNode[], nodeId: string, delta: -1 | 1): EditNode[] {
  const idx = nodes.findIndex(n => n.id === nodeId);
  if (idx < 0) return nodes;
  const target = idx + delta;
  if (target < 0 || target >= nodes.length) return nodes;
  const next = [...nodes];
  const [moved] = next.splice(idx, 1);
  next.splice(target, 0, moved);
  return next;
}

export function deleteEditNode(nodes: EditNode[], nodeId: string): EditNode[] {
  return nodes.filter(n => n.id !== nodeId);
}

export function acknowledgeAiCheckpoint(nodes: EditNode[], nodeId: string): EditNode[] {
  const idx = nodes.findIndex(n => n.id === nodeId);
  if (idx < 0) return nodes;
  const node = nodes[idx];
  if (!isAiCheckpointNode(node)) return nodes;
  const currentSig = computeUpstreamSignature(nodes, idx);
  return nodes.map(n => (n.id === nodeId && isAiCheckpointNode(n) ? { ...n, upstreamSignature: currentSig } : n));
}
