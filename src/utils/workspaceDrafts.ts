import type { WorkspaceTab } from "../types/document";

export type WorkspaceDraftKind =
  | "comparison"
  | "segment"
  | "lensBlur"
  | "cutout"
  | "outpaint"
  | "crop"
  | "geometry"
  | "text"
  | "annotate"
  | "redact"
  | "overlay"
  | "color"
  | "editMask";

export type DraftComparisonSource = "restore" | "expand" | "enhance" | "cutout" | null;

export type DraftGuardContext = "switch" | "compare" | "restore";

export type PendingDraftAction =
  | { kind: "switch-tab"; targetTab: WorkspaceTab }
  | { kind: "snapshot-compare"; beforeId: string; afterTarget: "current" | string; snapshotName: string }
  | { kind: "snapshot-restore"; snapshotId: string; snapshotName: string };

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
  hasAnnotateDraft?: boolean;
  hasRedactDraft?: boolean;
  canApplyRedactDraft?: boolean;
  overlayCount?: number;
  hasSegmentDraft?: boolean;
  canApplySegmentDraft?: boolean;
  hasLensBlurDraft?: boolean;
  hasColorAdjustments?: boolean;
  modifiedAdjustmentCount?: number;
  hasEditMask?: boolean;
  context?: DraftGuardContext;
}

export interface ComparisonExportTargetInput {
  showResult: boolean;
  comparisonSource: DraftComparisonSource | "snapshot";
  snapshotAfterTarget?: "current" | string | null;
  hasResultCanvas: boolean;
  hasSnapshotAfterCanvas: boolean;
}

export type ComparisonExportTarget = "result" | "snapshot-after" | "working";

export function resolveComparisonExportTarget(
  input: ComparisonExportTargetInput
): ComparisonExportTarget {
  if (input.showResult) {
    if (input.comparisonSource === "snapshot") {
      if (
        input.snapshotAfterTarget &&
        input.snapshotAfterTarget !== "current" &&
        input.hasSnapshotAfterCanvas
      ) {
        return "snapshot-after";
      }
      return "working";
    }
    if (input.hasResultCanvas) {
      return "result";
    }
  }
  return "working";
}

export const WORKSPACE_TAB_LABELS: Record<WorkspaceTab, string> = {
  restore: "Restore",
  edit: "Edit",
  expand: "Outpaint",
  enhance: "Enhance",
  cutout: "Cutout",
  generate: "Generate",
  batch: "Batch",
  collage: "Collage"
};

export function getWorkspaceTabLabel(tab: WorkspaceTab): string {
  return WORKSPACE_TAB_LABELS[tab];
}

function getDraftActionPhrase(context: DraftGuardContext): string {
  if (context === "compare") return "before comparing checkpoints";
  if (context === "restore") return "before restoring this checkpoint";
  return "before switching tabs";
}

export function inspectWorkspaceDraft(
  input: WorkspaceDraftInspectionInput
): ActiveWorkspaceDraft | null {
  if (!input.hasImage || input.workspace === "batch" || input.workspace === "collage" || input.workspace === "generate") {
    return null;
  }

  const context = input.context ?? "switch";
  const actionPhrase = getDraftActionPhrase(context);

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
      description: `You have an uncommitted ${sourceLabel.toLowerCase()} comparison preview. Commit it to document history or discard the preview ${actionPhrase}.`,
      canApply: true
    };
  }

  if (input.workspace === "restore" && input.hasSegmentDraft) {
    const canApply = Boolean(input.canApplySegmentDraft);
    return {
      kind: "segment",
      title: "Unapplied object selection",
      description: canApply
        ? `You have an unapplied object selection draft on the canvas. Apply it to the mask or discard it ${actionPhrase}.`
        : `Your object selection is still encoding. Wait for the preview to finish or discard it ${actionPhrase}.`,
      canApply
    };
  }

  if (input.workspace === "enhance" && input.hasLensBlurDraft) {
    return {
      kind: "lensBlur",
      title: "Uncommitted Lens Blur preview",
      description: `You have an active Lens Blur depth session on the canvas. Apply Lens Blur or discard the depth map ${actionPhrase}.`,
      canApply: true
    };
  }

  if (input.workspace === "cutout" && input.cutoutActive) {
    return {
      kind: "cutout",
      title: "Uncommitted cutout matte",
      description:
        context === "restore"
          ? "Restoring this checkpoint will clear your active background cutout matte and touch-up strokes unless you commit it first."
          : "Switching tabs will clear your active background cutout matte and touch-up strokes unless you commit it first.",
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
        context === "restore"
          ? "Your expanded canvas borders have not been generated yet. Restoring this checkpoint will reset the borders."
          : "Your expanded canvas borders have not been generated yet. Switching tabs will reset the borders and restore the committed image.",
      canApply: false
    };
  }

  if (input.hasCropSelection) {
    return {
      kind: "crop",
      title: "Unapplied crop selection",
      description: `You have an active crop selection on the canvas. Apply the crop or discard it ${actionPhrase}.`,
      canApply: true
    };
  }

  if (input.hasGeometryDraft) {
    return {
      kind: "geometry",
      title: "Unapplied geometry transform",
      description: `You have unapplied straighten or perspective changes. Apply the transform or discard it ${actionPhrase}.`,
      canApply: true
    };
  }

  if (input.textActive) {
    return {
      kind: "text",
      title: "Unapplied text overlay",
      description: `Your text overlay has not been committed to the image yet. Apply the text or discard it ${actionPhrase}.`,
      canApply: true
    };
  }

  if (input.hasAnnotateDraft) {
    return {
      kind: "annotate",
      title: "Unapplied annotations",
      description: `You have unapplied annotations on the canvas. Apply them or discard them ${actionPhrase}.`,
      canApply: true
    };
  }

  if (input.hasRedactDraft) {
    const canApply = input.canApplyRedactDraft ?? true;
    return {
      kind: "redact",
      title: "Unapplied redactions",
      description: canApply
        ? `You have unapplied redaction regions on the canvas. Apply them permanently or discard them ${actionPhrase}.`
        : `You have unapplied redaction regions on the canvas, but none are currently enabled. Enable a region to apply or discard them ${actionPhrase}.`,
      canApply
    };
  }

  if ((input.overlayCount ?? 0) > 0) {
    return {
      kind: "overlay",
      title: "Unapplied image overlays",
      description: `You have staged foreground image overlays on the canvas. Apply them to the image or discard them ${actionPhrase}.`,
      canApply: true
    };
  }

  const modifiedAdjustmentCount = input.modifiedAdjustmentCount ?? 0;
  const hasColorAdjustments = Boolean(input.hasColorAdjustments) || modifiedAdjustmentCount > 0;
  if ((input.workspace === "edit" || context === "restore") && hasColorAdjustments) {
    const summary =
      modifiedAdjustmentCount === 1
        ? "You have 1 uncommitted color adjustment."
        : modifiedAdjustmentCount > 1
        ? `You have ${modifiedAdjustmentCount} uncommitted color adjustments.`
        : "You have uncommitted Color & Tone adjustments.";
    return {
      kind: "color",
      title: "Uncommitted Color & Tone edits",
      description: `${summary} Apply or discard ${actionPhrase}.`,
      canApply: true
    };
  }

  if ((input.workspace === "edit" || context === "restore") && input.hasEditMask) {
    return {
      kind: "editMask",
      title: "Unapplied Edit local mask",
      description: `You have an active local adjustment mask in Edit. Discard the mask ${actionPhrase} or cancel to keep editing with it.`,
      canApply: false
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
  if (tab === "collage") {
    return "Collage ready. Add 2 to 16 images and choose a grid or contact sheet layout.";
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

export interface EditDraftDiscardHandlers {
  hasAnnotate: boolean;
  resetAnnotate: () => void;
  hasRedact: boolean;
  resetRedact: () => void;
  hasOverlay: boolean;
  cancelOverlay: () => void;
  hasEditMask?: boolean;
  clearEditMask?: () => void;
}

/**
 * Shared Edit draft discard helper invoked on workspace switch when draft
 * cleanup is not skipped, ensuring Annotate, Redact, Overlay, and local Edit
 * mask stages all release their state and resources consistently.
 */
export function discardEditDraftStages(handlers: EditDraftDiscardHandlers): void {
  if (handlers.hasAnnotate) {
    handlers.resetAnnotate();
  }
  if (handlers.hasRedact) {
    handlers.resetRedact();
  }
  if (handlers.hasOverlay) {
    handlers.cancelOverlay();
  }
  if (handlers.hasEditMask && handlers.clearEditMask) {
    handlers.clearEditMask();
  }
}

export interface ApplyDraftHandlers {
  applyComparisonOrCutout: () => void | boolean | Promise<void | boolean>;
  applyLensBlur: () => boolean | Promise<boolean>;
  applyCrop: () => void | boolean | Promise<void | boolean>;
  applyGeometry: () => boolean | Promise<boolean>;
  applyText: () => void | boolean | Promise<void | boolean>;
  applyAnnotate: () => void | boolean | Promise<void | boolean>;
  applyRedact: () => void | boolean | Promise<void | boolean>;
  applyOverlay: () => boolean | Promise<boolean>;
  applySegment: () => void | boolean | Promise<void | boolean>;
  applyColor: () => boolean | Promise<boolean>;
}

/**
 * Awaits the active draft commit before invoking `onSwitch`. Aborts the
 * workspace switch and returns `false` if an async commit returns `false` or throws.
 */
export async function executeApplyAndSwitch(
  draftKind: WorkspaceDraftKind,
  handlers: ApplyDraftHandlers,
  onSwitch: () => void
): Promise<boolean> {
  let applied: void | boolean = true;
  try {
    if (draftKind === "comparison" || draftKind === "cutout") {
      applied = await handlers.applyComparisonOrCutout();
    } else if (draftKind === "lensBlur") {
      applied = await handlers.applyLensBlur();
    } else if (draftKind === "crop") {
      applied = await handlers.applyCrop();
    } else if (draftKind === "geometry") {
      applied = await handlers.applyGeometry();
    } else if (draftKind === "text") {
      applied = await handlers.applyText();
    } else if (draftKind === "annotate") {
      applied = await handlers.applyAnnotate();
    } else if (draftKind === "redact") {
      applied = await handlers.applyRedact();
    } else if (draftKind === "overlay") {
      applied = await handlers.applyOverlay();
    } else if (draftKind === "segment") {
      applied = await handlers.applySegment();
    } else if (draftKind === "color") {
      applied = await handlers.applyColor();
    }
  } catch {
    return false;
  }
  if (applied === false) {
    return false;
  }
  onSwitch();
  return true;
}
