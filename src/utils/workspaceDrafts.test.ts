import { describe, expect, it } from "vitest";
import {
  getNavigationTargetLabel,
  getWorkspaceReadyMessage,
  getWorkspaceTabLabel,
  inspectWorkspaceDraft,
  type WorkspaceDraftInspectionInput
} from "./workspaceDrafts";

function baseInput(
  overrides: Partial<WorkspaceDraftInspectionInput> = {}
): WorkspaceDraftInspectionInput {
  return {
    workspace: "restore",
    hasImage: true,
    showResult: false,
    comparisonSource: null,
    expandLeft: 0,
    expandRight: 0,
    expandTop: 0,
    expandBottom: 0,
    outpaintCanvasModified: false,
    cutoutActive: false,
    hasCropSelection: false,
    textActive: false,
    ...overrides
  };
}

describe("inspectWorkspaceDraft", () => {
  it("returns null when no destructive draft is active", () => {
    expect(inspectWorkspaceDraft(baseInput())).toBeNull();
    expect(inspectWorkspaceDraft(baseInput({ workspace: "edit" }))).toBeNull();
    expect(inspectWorkspaceDraft(baseInput({ workspace: "batch", showResult: true }))).toBeNull();
    expect(inspectWorkspaceDraft(baseInput({ hasImage: false, showResult: true }))).toBeNull();
  });

  it("detects un-generated Outpaint border drafts without Apply & switch", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "expand",
        expandLeft: 128,
        expandRight: 128
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("outpaint");
    expect(draft?.canApply).toBe(false);
  });

  it("detects active Cutout matte with Apply & switch enabled", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "cutout",
        cutoutActive: true
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("cutout");
    expect(draft?.canApply).toBe(true);
  });

  it("detects active Crop selection with Apply & switch enabled", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasCropSelection: true
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("crop");
    expect(draft?.canApply).toBe(true);
  });

  it("detects active Geometry draft with Apply & switch enabled", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasGeometryDraft: true
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("geometry");
    expect(draft?.canApply).toBe(true);
  });

  it("detects active Text overlay with Apply & switch enabled", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        textActive: true
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("text");
    expect(draft?.canApply).toBe(true);
  });

  it("detects active Object Select draft with canApply gated on preview readiness", () => {
    const readyDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "restore",
        hasSegmentDraft: true,
        canApplySegmentDraft: true
      })
    );
    expect(readyDraft).not.toBeNull();
    expect(readyDraft?.kind).toBe("segment");
    expect(readyDraft?.canApply).toBe(true);

    const encodingDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "restore",
        hasSegmentDraft: true,
        canApplySegmentDraft: false
      })
    );
    expect(encodingDraft).not.toBeNull();
    expect(encodingDraft?.kind).toBe("segment");
    expect(encodingDraft?.canApply).toBe(false);

    expect(
      inspectWorkspaceDraft(
        baseInput({
          workspace: "edit",
          hasSegmentDraft: true,
          canApplySegmentDraft: true
        })
      )
    ).toBeNull();
  });

  it("prioritizes comparison preview over Object Select draft", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "restore",
        showResult: true,
        comparisonSource: "restore",
        hasSegmentDraft: true,
        canApplySegmentDraft: true
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("comparison");
    expect(draft?.canApply).toBe(true);
  });

  it("detects uncommitted comparison preview and prioritizes it over Outpaint borders", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "expand",
        showResult: true,
        comparisonSource: "expand",
        expandLeft: 128
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("comparison");
    expect(draft?.canApply).toBe(true);
    expect(draft?.title).toContain("Outpaint");
  });

  it("uses comparison source label for Restore and Enhance comparison drafts", () => {
    const restoreDraft = inspectWorkspaceDraft(
      baseInput({ workspace: "restore", showResult: true, comparisonSource: "restore" })
    );
    expect(restoreDraft?.kind).toBe("comparison");
    expect(restoreDraft?.title).toContain("Restore");

    const enhanceDraft = inspectWorkspaceDraft(
      baseInput({ workspace: "enhance", showResult: true, comparisonSource: "enhance" })
    );
    expect(enhanceDraft?.kind).toBe("comparison");
    expect(enhanceDraft?.title).toContain("Enhance");
  });

  it("detects unapplied Color & Tone adjustments with Apply enabled", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasColorAdjustments: true,
        changedColorAdjustmentCount: 3
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("color");
    expect(draft?.canApply).toBe(true);
    expect(draft?.description).toContain("3 unapplied Color & Tone adjustments");
  });

  it("detects unapplied annotations with Apply enabled", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        annotateItemCount: 2
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("annotate");
    expect(draft?.canApply).toBe(true);
    expect(draft?.description).toContain("2 unapplied annotations");
  });

  it("detects unapplied redaction regions and gates canApply on active regions", () => {
    const activeDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        redactRegionCount: 2,
        activeRedactRegionCount: 1
      })
    );
    expect(activeDraft).not.toBeNull();
    expect(activeDraft?.kind).toBe("redact");
    expect(activeDraft?.canApply).toBe(true);

    const inactiveDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        redactRegionCount: 2,
        activeRedactRegionCount: 0
      })
    );
    expect(inactiveDraft).not.toBeNull();
    expect(inactiveDraft?.kind).toBe("redact");
    expect(inactiveDraft?.canApply).toBe(false);
  });
});

describe("getWorkspaceReadyMessage & getWorkspaceTabLabel", () => {
  it("returns readable labels for all tabs and homepage target", () => {
    expect(getWorkspaceTabLabel("restore")).toBe("Restore");
    expect(getWorkspaceTabLabel("edit")).toBe("Edit");
    expect(getWorkspaceTabLabel("expand")).toBe("Outpaint");
    expect(getWorkspaceTabLabel("enhance")).toBe("Enhance");
    expect(getWorkspaceTabLabel("cutout")).toBe("Cutout");
    expect(getWorkspaceTabLabel("batch")).toBe("Batch");
    expect(getNavigationTargetLabel("home")).toBe("Homepage");
    expect(getNavigationTargetLabel("edit")).toBe("Edit");
  });

  it("returns tab-scoped ready messages when an image is loaded", () => {
    expect(getWorkspaceReadyMessage("restore", true)).toContain("Restore");
    expect(getWorkspaceReadyMessage("edit", true)).toContain("Edit");
    expect(getWorkspaceReadyMessage("edit", true, true)).toContain("Color & Tone");
    expect(getWorkspaceReadyMessage("expand", true)).toContain("Outpaint");
    expect(getWorkspaceReadyMessage("enhance", true)).toContain("Enhance");
    expect(getWorkspaceReadyMessage("cutout", true)).toContain("Cutout");
    expect(getWorkspaceReadyMessage("batch", false)).toContain("Batch");
  });

  it("returns tab-scoped empty-state messages when no image is loaded", () => {
    expect(getWorkspaceReadyMessage("restore", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("edit", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("expand", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("enhance", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("cutout", false)).toContain("Open an image");
  });
});
