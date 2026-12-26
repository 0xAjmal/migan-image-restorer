import type { WorkspaceTab } from "../types/document";

export type NavigationTarget = WorkspaceTab | "home";

export type WorkspaceDraftKind =
  | "comparison"
  | "segment"
  | "cutout"
  | "outpaint"
  | "crop"
  | "geometry"
  | "text"
  | "color"
  | "annotate"
  | "redact";

export type DraftComparisonSource = "restore" | "expand" | "enhance" | "cutout" | null;

export interface ActiveWorkspaceDraft {
  kind: WorkspaceDraftKind;
  title: string;
  description: string;
  canApply: boolean;
}

export interface WorkspaceDraftInspectionInput {
  workspace: WorkspaceTab;
  hasImage: boolean;
  showResult: boolean;
  comparisonSource: DraftComparisonSource;
  expandLeft: number;
  expandRight: number;
  expandTop: number;
  expandBottom: number;
  outpaintCanvasModified?: boolean;
  cutoutActive: boolean;
  hasCropSelection: boolean;
  hasGeometryDraft?: boolean;
  textActive: boolean;
  hasSegmentDraft?: boolean;
  canApplySegmentDraft?: boolean;
  hasColorAdjustments?: boolean;
  changedColorAdjustmentCount?: number;
  annotateItemCount?: number;
  redactRegionCount?: number;
  activeRedactRegionCount?: number;
}

export const WORKSPACE_TAB_LABELS: Record<WorkspaceTab, string> = {
  restore: "Restore",
  edit: "Edit",
  expand: "Outpaint",
  enhance: "Enhance",
  cutout: "Cutout",
  generate: "Generate",
  batch: "Batch"
};

export function getWorkspaceTabLabel(tab: WorkspaceTab): string {
  return WORKSPACE_TAB_LABELS[tab];
}

export function getNavigationTargetLabel(target: NavigationTarget): string {
  return target === "home" ? "Homepage" : getWorkspaceTabLabel(target);
}

export function inspectWorkspaceDraft(
  input: WorkspaceDraftInspectionInput
): ActiveWorkspaceDraft | null {
  if (!input.hasImage || input.workspace === "batch" || input.workspace === "generate") {
    return null;
  }

  if (input.showResult) {
    const sourceLabel =
      input.comparisonSource === "enhance"
        ? "Enhance"
        : input.comparisonSource === "expand"
        ? "Outpaint"
        : input.comparisonSource === "restore"
        ? "Restore"
        : input.comparisonSource === "cutout"
        ? "Cutout"
        : getWorkspaceTabLabel(input.workspace);
    return {
      kind: "comparison",
      title: `Uncommitted ${sourceLabel} result`,
      description: `You have an uncommitted ${sourceLabel.toLowerCase()} comparison preview. Commit it to document history or discard the preview before leaving.`,
      canApply: true
    };
  }

  if (input.workspace === "restore" && input.hasSegmentDraft) {
    const canApply = Boolean(input.canApplySegmentDraft);
    return {
      kind: "segment",
      title: "Unapplied object selection",
      description: canApply
        ? "You have an unapplied object selection draft on the canvas. Apply it to the mask or discard it before leaving."
        : "Your object selection is still encoding. Wait for the preview to finish or discard it before leaving.",
      canApply
    };
  }

  if (input.workspace === "cutout" && input.cutoutActive) {
    return {
      kind: "cutout",
      title: "Uncommitted cutout matte",
      description:
        "Leaving will clear your active background cutout matte and touch-up strokes unless you commit it first.",
      canApply: true
    };
  }

  const outpaintBorderTotal =
    input.expandLeft + input.expandRight + input.expandTop + input.expandBottom;
  if (input.workspace === "expand" && (outpaintBorderTotal > 0 || Boolean(input.outpaintCanvasModified))) {
    return {
      kind: "outpaint",
      title: "Unsaved Outpaint borders",
      description:
        "Your expanded canvas borders have not been generated yet. Leaving will reset the borders and restore the committed image.",
      canApply: false
    };
  }

  if (input.hasCropSelection) {
    return {
      kind: "crop",
      title: "Unapplied crop selection",
      description:
        "You have an active crop selection on the canvas. Apply the crop or discard it before leaving.",
      canApply: true
    };
  }

  if (input.hasGeometryDraft) {
    return {
      kind: "geometry",
      title: "Unapplied geometry transform",
      description:
        "You have unapplied straighten or perspective changes. Apply the transform or discard it before leaving.",
      canApply: true
    };
  }

  if (input.textActive) {
    return {
      kind: "text",
      title: "Unapplied text overlay",
      description:
        "Your text overlay has not been committed to the image yet. Apply the text or discard it before leaving.",
      canApply: true
    };
  }

  const annotateCount = input.annotateItemCount ?? 0;
  if (annotateCount > 0) {
    return {
      kind: "annotate",
      title: "Unapplied annotations",
      description: `You have ${annotateCount === 1 ? "1 unapplied annotation" : `${annotateCount} unapplied annotations`} on the canvas. Apply or discard before leaving.`,
      canApply: true
    };
  }

  const redactCount = input.redactRegionCount ?? 0;
  if (redactCount > 0) {
    const activeRedactCount = input.activeRedactRegionCount ?? redactCount;
    return {
      kind: "redact",
      title: "Unapplied redactions",
      description:
        activeRedactCount > 0
          ? `You have ${activeRedactCount === 1 ? "1 active redaction region" : `${activeRedactCount} active redaction regions`} on the canvas. Apply or discard before leaving.`
          : "You have staged redaction regions on the canvas that are currently inactive. Discard them or stay to enable and apply.",
      canApply: activeRedactCount > 0
    };
  }

  if (input.hasColorAdjustments) {
    const count = input.changedColorAdjustmentCount;
    const summary =
      typeof count === "number" && count > 0
        ? count === 1
          ? "1 unapplied Color & Tone adjustment"
          : `${count} unapplied Color & Tone adjustments`
        : "unapplied Color & Tone adjustments";
    return {
      kind: "color",
      title: "Unapplied Color & Tone edits",
      description: `You have ${summary}. Apply or discard before leaving.`,
      canApply: true
    };
  }

  return null;
}

export function getWorkspaceReadyMessage(
  tab: WorkspaceTab,
  hasImage: boolean,
  hasPendingEditAdjustments = false
): string {
  if (tab === "batch") {
    return "Batch ready. Add images and configure a recipe to process.";
  }
  if (tab === "generate") {
    return "Generate ready. Enter a prompt to create a 512×512 image locally.";
  }
  if (!hasImage) {
    switch (tab) {
      case "restore":
        return "Open an image to begin restoring.";
      case "edit":
        return "Open an image to begin editing.";
      case "expand":
        return "Open an image to expand its canvas.";
      case "enhance":
        return "Open an image to enhance or upscale.";
      case "cutout":
        return "Open an image to remove its background.";
    }
  }
  switch (tab) {
    case "restore":
      return "Restore ready. Paint a mask over areas to remove or repair.";
    case "edit":
      return hasPendingEditAdjustments
        ? "Edit ready. Unapplied Color & Tone adjustments are active."
        : "Edit ready. Resize, crop, adjust color, or add text.";
    case "expand":
      return "Outpaint ready. Add border expansion and generate fill.";
    case "enhance":
      return "Enhance ready. Choose sharpening or AI upscaling.";
    case "cutout":
      return "Cutout ready. Run Remove background to extract the subject.";
  }
}
