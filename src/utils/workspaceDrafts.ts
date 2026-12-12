import type { WorkspaceTab } from "../types/document";

export type WorkspaceDraftKind = "comparison" | "cutout" | "outpaint" | "crop" | "text" | "adjustments";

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
  textActive: boolean;
  changedAdjustmentCount?: number;
}

export const WORKSPACE_TAB_LABELS: Record<WorkspaceTab, string> = {
  restore: "Restore",
  edit: "Edit",
  expand: "Outpaint",
  enhance: "Enhance",
  cutout: "Cutout",
  batch: "Batch"
};

export function getWorkspaceTabLabel(tab: WorkspaceTab): string {
  return WORKSPACE_TAB_LABELS[tab];
}

export function inspectWorkspaceDraft(
  input: WorkspaceDraftInspectionInput
): ActiveWorkspaceDraft | null {
  if (!input.hasImage || input.workspace === "batch") {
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
      description: `You have an uncommitted ${sourceLabel.toLowerCase()} comparison preview. Commit it to document history or discard the preview before switching tabs.`,
      canApply: true
    };
  }

  if (input.workspace === "cutout" && input.cutoutActive) {
    return {
      kind: "cutout",
      title: "Uncommitted cutout matte",
      description:
        "Switching tabs will clear your active background cutout matte and touch-up strokes unless you commit it first.",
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
        "Your expanded canvas borders have not been generated yet. Switching tabs will reset the borders and restore the committed image.",
      canApply: false
    };
  }

  if (input.hasCropSelection) {
    return {
      kind: "crop",
      title: "Unapplied crop selection",
      description:
        "You have an active crop selection on the canvas. Apply the crop or discard it before switching tabs.",
      canApply: true
    };
  }

  if (input.textActive) {
    return {
      kind: "text",
      title: "Unapplied text overlay",
      description:
        "Your text overlay has not been committed to the image yet. Apply the text or discard it before switching tabs.",
      canApply: true
    };
  }

  const changedAdjustments = input.changedAdjustmentCount ?? 0;
  if (input.workspace === "edit" && changedAdjustments > 0) {
    const adjustmentLabel =
      changedAdjustments === 1
        ? "1 uncommitted Color & Tone adjustment"
        : `${changedAdjustments} uncommitted Color & Tone adjustments`;
    return {
      kind: "adjustments",
      title: "Uncommitted Color & Tone edits",
      description: `You have ${adjustmentLabel}. Apply your edits or discard them before switching tabs.`,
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
