import type { EditOperation, SessionSaveStatus } from "../types/document";
import type { Rect } from "./maskRoi";

export type ActiveDraftKind =
  | "edit"
  | "editMask"
  | "crop"
  | "geometry"
  | "text"
  | "annotate"
  | "redact"
  | "overlay"
  | "outpaint"
  | "cutout"
  | "lensBlur";

export interface DraftStateInput {
  hasDocument: boolean;
  hasEditAdjustments: boolean;
  hasEditMask?: boolean;
  hasCropDraft: boolean;
  hasGeometryDraft?: boolean;
  hasTextDraft: boolean;
  hasAnnotateDraft?: boolean;
  hasRedactDraft?: boolean;
  hasOverlayDraft?: boolean;
  hasOutpaintDraft: boolean;
  hasCutoutDraft: boolean;
  hasLensBlurDraft?: boolean;
}

export interface UnsavedChangesInput extends DraftStateInput {
  busy: boolean;
  batchRunning: boolean;
  importingArchive: boolean;
  pendingAutosave: boolean;
  saveStatus: SessionSaveStatus;
}

export interface DocHistoryEntryLike {
  op?: EditOperation;
  crop?: Rect;
}

const DRAFT_LABELS: Record<ActiveDraftKind, string> = {
  edit: "Edit",
  editMask: "Local Mask",
  crop: "Crop",
  geometry: "Rotate & Perspective",
  text: "Text",
  annotate: "Annotate",
  redact: "Redact",
  overlay: "Image Overlay",
  outpaint: "Outpaint",
  cutout: "Cutout",
  lensBlur: "Lens Blur"
};

export function getActiveDraftKinds(input: DraftStateInput): ActiveDraftKind[] {
  if (!input.hasDocument) return [];
  const drafts: ActiveDraftKind[] = [];
  if (input.hasEditAdjustments) drafts.push("edit");
  if (input.hasEditMask) drafts.push("editMask");
  if (input.hasCropDraft) drafts.push("crop");
  if (input.hasGeometryDraft) drafts.push("geometry");
  if (input.hasTextDraft) drafts.push("text");
  if (input.hasAnnotateDraft) drafts.push("annotate");
  if (input.hasRedactDraft) drafts.push("redact");
  if (input.hasOverlayDraft) drafts.push("overlay");
  if (input.hasOutpaintDraft) drafts.push("outpaint");
  if (input.hasCutoutDraft) drafts.push("cutout");
  if (input.hasLensBlurDraft) drafts.push("lensBlur");
  return drafts;
}

export function formatDraftList(drafts: ActiveDraftKind[]): string {
  const labels = drafts.map(d => DRAFT_LABELS[d]);
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

export function hasCommittableDrafts(drafts: ActiveDraftKind[]): boolean {
  return drafts.some(d => d !== "outpaint" && d !== "editMask");
}

export function computeHasUnsavedChanges(input: UnsavedChangesInput): boolean {
  if (input.busy || input.batchRunning || input.importingArchive) {
    return true;
  }
  if (
    input.pendingAutosave ||
    input.saveStatus === "saving" ||
    input.saveStatus === "quota" ||
    input.saveStatus === "unavailable"
  ) {
    return true;
  }
  return getActiveDraftKinds(input).length > 0;
}

function isCropOperation(entry: DocHistoryEntryLike): boolean {
  if (!entry.op || entry.op.kind !== "crop") return false;
  if (entry.op.label === "Reset crop") return false;
  return Boolean(entry.crop) || /^Crop\b/i.test(entry.op.label);
}

/**
 * Finds the history index immediately before the latest crop operation at or before `currentIdx`.
 * Returns -1 if no crop operation exists in `1..currentIdx`.
 */
export function findPreCropStateIndex(
  states: readonly DocHistoryEntryLike[],
  currentIdx: number
): number {
  if (states.length <= 1) return -1;
  const start = Math.min(currentIdx, states.length - 1);
  for (let i = start; i >= 1; i -= 1) {
    if (isCropOperation(states[i])) {
      return i - 1;
    }
  }
  return -1;
}

export function formatClearProjectsLabel(count: number): string {
  if (count === 1) return "Clear 1 project";
  return `Clear all ${count} projects`;
}
