import type { EditOperation, MaskCommand } from "../types/document";
import type { Rect } from "./maskRoi";

export const MAX_DOCUMENT_SNAPSHOTS = 15;
export const MAX_MASK_COMMANDS = 100;

export interface DocumentHistoryEntry {
  kind: "document";
  id: number;
  label: string;
  canvas: HTMLCanvasElement;
  crop?: Rect;
  op?: EditOperation;
  checkpointMask: HTMLCanvasElement | null;
}

export interface MaskHistoryEntry {
  kind: "mask";
  label: string;
  command: MaskCommand;
}

export type HistoryEntry = DocumentHistoryEntry | MaskHistoryEntry;

export interface HistoryTimeline {
  entries: HistoryEntry[];
  index: number;
  nextDocEntryId: number;
  originalCanvas: HTMLCanvasElement | null;
  evictedOriginal: boolean;
}

export interface ActiveHistoryState {
  activeDoc: DocumentHistoryEntry | null;
  activeDocIndex: number;
  activeMaskCommands: MaskCommand[];
  canUndo: boolean;
  canRedo: boolean;
  canReset: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  operations: EditOperation[];
}

export interface HistoryStepResult {
  changed: boolean;
  documentChanged: boolean;
  stepLabel: string | null;
  state: ActiveHistoryState;
}

export function getMaskCommandLabel(cmd: MaskCommand): string {
  switch (cmd.kind) {
    case "stroke":
      return cmd.eraser ? "Eraser stroke" : "Brush stroke";
    case "box":
      return "Box selection";
    case "lasso":
      return "Lasso selection";
    case "invert":
      return "Invert mask";
    case "selectAll":
      return "Select all mask";
    case "clear":
      return "Clear mask";
    case "loadImage":
      return "Load mask PNG";
  }
}

export function createHistoryTimeline(): HistoryTimeline {
  return {
    entries: [],
    index: -1,
    nextDocEntryId: 1,
    originalCanvas: null,
    evictedOriginal: false
  };
}

export function initHistoryTimeline(originalCanvas: HTMLCanvasElement): HistoryTimeline {
  const docEntry: DocumentHistoryEntry = {
    kind: "document",
    id: 1,
    label: "Original image",
    canvas: originalCanvas,
    checkpointMask: null
  };
  return {
    entries: [docEntry],
    index: 0,
    nextDocEntryId: 2,
    originalCanvas,
    evictedOriginal: false
  };
}

function findActiveDocIndex(entries: HistoryEntry[], index: number): number {
  for (let i = Math.min(index, entries.length - 1); i >= 0; i--) {
    if (entries[i].kind === "document") return i;
  }
  return -1;
}

export function getActiveState(timeline: HistoryTimeline): ActiveHistoryState {
  const { entries, index } = timeline;
  if (index < 0 || entries.length === 0) {
    return {
      activeDoc: null,
      activeDocIndex: -1,
      activeMaskCommands: [],
      canUndo: false,
      canRedo: false,
      canReset: false,
      undoLabel: null,
      redoLabel: null,
      operations: []
    };
  }

  const activeDocIndex = findActiveDocIndex(entries, index);
  const activeDoc = activeDocIndex >= 0 ? (entries[activeDocIndex] as DocumentHistoryEntry) : null;

  const activeMaskCommands: MaskCommand[] = [];
  if (activeDocIndex >= 0) {
    for (let i = activeDocIndex + 1; i <= index; i++) {
      const entry = entries[i];
      if (entry.kind === "mask") {
        activeMaskCommands.push(entry.command);
      }
    }
  }

  const operations: EditOperation[] = [];
  for (let i = 0; i <= index; i++) {
    const entry = entries[i];
    if (entry.kind === "document" && entry.op) {
      operations.push(entry.op);
    }
  }

  const canUndo = index > 0;
  const canRedo = index < entries.length - 1;

  const currentEntry = entries[index];
  const isAtUnmodifiedOriginal =
    !timeline.evictedOriginal &&
    index === 0 &&
    activeDoc !== null &&
    activeDoc.checkpointMask === null &&
    activeMaskCommands.length === 0;
  const isAtFreshReset =
    currentEntry.kind === "document" &&
    currentEntry.op?.kind === "reset" &&
    currentEntry.checkpointMask === null &&
    activeMaskCommands.length === 0;

  const canReset = Boolean(timeline.originalCanvas) && !isAtUnmodifiedOriginal && !isAtFreshReset;

  const undoLabel = canUndo ? entries[index].label : null;
  const redoLabel = canRedo ? entries[index + 1].label : null;

  return {
    activeDoc,
    activeDocIndex,
    activeMaskCommands,
    canUndo,
    canRedo,
    canReset,
    undoLabel,
    redoLabel,
    operations
  };
}

export function pushDocumentEntry(
  timeline: HistoryTimeline,
  canvas: HTMLCanvasElement,
  op?: EditOperation,
  crop?: Rect
): ActiveHistoryState {
  const truncated = timeline.entries.slice(0, timeline.index + 1);
  const docEntry: DocumentHistoryEntry = {
    kind: "document",
    id: timeline.nextDocEntryId++,
    label: op?.label ?? "Original image",
    canvas,
    crop,
    op,
    checkpointMask: null
  };
  truncated.push(docEntry);

  // Enforce MAX_DOCUMENT_SNAPSHOTS cap by evicting the oldest document state and its mask entries
  let docIndices: number[] = [];
  for (let i = 0; i < truncated.length; i++) {
    if (truncated[i].kind === "document") docIndices.push(i);
  }
  while (docIndices.length > MAX_DOCUMENT_SNAPSHOTS) {
    const nextDocIdx = docIndices[1];
    truncated.splice(0, nextDocIdx);
    timeline.evictedOriginal = true;
    docIndices = [];
    for (let i = 0; i < truncated.length; i++) {
      if (truncated[i].kind === "document") docIndices.push(i);
    }
  }

  timeline.entries = truncated;
  timeline.index = truncated.length - 1;
  return getActiveState(timeline);
}

export function pushMaskEntry(
  timeline: HistoryTimeline,
  command: MaskCommand,
  bakeOverflow?: (docEntry: DocumentHistoryEntry, overflow: MaskCommand) => void
): ActiveHistoryState {
  if (timeline.index < 0 || timeline.entries.length === 0) {
    return getActiveState(timeline);
  }

  const truncated = timeline.entries.slice(0, timeline.index + 1);
  const maskEntry: MaskHistoryEntry = {
    kind: "mask",
    label: getMaskCommandLabel(command),
    command
  };
  truncated.push(maskEntry);

  const activeDocIndex = findActiveDocIndex(truncated, truncated.length - 1);
  if (activeDocIndex >= 0) {
    const activeDoc = truncated[activeDocIndex] as DocumentHistoryEntry;
    const maskCount = truncated.length - 1 - activeDocIndex;
    if (maskCount > MAX_MASK_COMMANDS) {
      const oldestMaskIndex = activeDocIndex + 1;
      const [removed] = truncated.splice(oldestMaskIndex, 1);
      if (removed && removed.kind === "mask" && bakeOverflow) {
        bakeOverflow(activeDoc, removed.command);
      }
    }
  }

  timeline.entries = truncated;
  timeline.index = truncated.length - 1;
  return getActiveState(timeline);
}

export function stepUndo(timeline: HistoryTimeline): HistoryStepResult {
  if (timeline.index <= 0) {
    return {
      changed: false,
      documentChanged: false,
      stepLabel: null,
      state: getActiveState(timeline)
    };
  }

  const prevDocIndex = findActiveDocIndex(timeline.entries, timeline.index);
  const prevDocId = prevDocIndex >= 0 ? (timeline.entries[prevDocIndex] as DocumentHistoryEntry).id : -1;
  const undoneLabel = timeline.entries[timeline.index].label;

  timeline.index -= 1;

  const nextState = getActiveState(timeline);
  const nextDocId = nextState.activeDoc?.id ?? -1;

  return {
    changed: true,
    documentChanged: prevDocId !== nextDocId,
    stepLabel: undoneLabel,
    state: nextState
  };
}

export function stepRedo(timeline: HistoryTimeline): HistoryStepResult {
  if (timeline.index < 0 || timeline.index >= timeline.entries.length - 1) {
    return {
      changed: false,
      documentChanged: false,
      stepLabel: null,
      state: getActiveState(timeline)
    };
  }

  const prevDocIndex = findActiveDocIndex(timeline.entries, timeline.index);
  const prevDocId = prevDocIndex >= 0 ? (timeline.entries[prevDocIndex] as DocumentHistoryEntry).id : -1;

  timeline.index += 1;
  const redoneLabel = timeline.entries[timeline.index].label;

  const nextState = getActiveState(timeline);
  const nextDocId = nextState.activeDoc?.id ?? -1;

  return {
    changed: true,
    documentChanged: prevDocId !== nextDocId,
    stepLabel: redoneLabel,
    state: nextState
  };
}
