import { describe, expect, it } from "vitest";
import {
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

  it("detects singular and plural uncommitted Color & Tone adjustment drafts", () => {
    const singularDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        changedAdjustmentCount: 1
      })
    );
    expect(singularDraft).not.toBeNull();
    expect(singularDraft?.kind).toBe("adjustments");
    expect(singularDraft?.title).toBe("Uncommitted Color & Tone edits");
    expect(singularDraft?.description).toContain("1 uncommitted Color & Tone adjustment.");
    expect(singularDraft?.canApply).toBe(true);

    const pluralDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        changedAdjustmentCount: 3
      })
    );
    expect(pluralDraft).not.toBeNull();
    expect(pluralDraft?.kind).toBe("adjustments");
    expect(pluralDraft?.title).toBe("Uncommitted Color & Tone edits");
    expect(pluralDraft?.description).toContain("3 uncommitted Color & Tone adjustments.");
    expect(pluralDraft?.canApply).toBe(true);
  });

  it("returns null for zero adjustments or adjustments outside the Edit workspace", () => {
    expect(
      inspectWorkspaceDraft(baseInput({ workspace: "edit", changedAdjustmentCount: 0 }))
    ).toBeNull();
    expect(
      inspectWorkspaceDraft(baseInput({ workspace: "restore", changedAdjustmentCount: 2 }))
    ).toBeNull();
  });

  it("prioritizes crop and text drafts ahead of Color & Tone adjustments", () => {
    const cropAndAdj = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasCropSelection: true,
        changedAdjustmentCount: 2
      })
    );
    expect(cropAndAdj?.kind).toBe("crop");

    const textAndAdj = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        textActive: true,
        changedAdjustmentCount: 2
      })
    );
    expect(textAndAdj?.kind).toBe("text");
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
});

describe("getWorkspaceReadyMessage & getWorkspaceTabLabel", () => {
  it("returns readable labels for all tabs", () => {
    expect(getWorkspaceTabLabel("restore")).toBe("Restore");
    expect(getWorkspaceTabLabel("edit")).toBe("Edit");
    expect(getWorkspaceTabLabel("expand")).toBe("Outpaint");
    expect(getWorkspaceTabLabel("enhance")).toBe("Enhance");
    expect(getWorkspaceTabLabel("cutout")).toBe("Cutout");
    expect(getWorkspaceTabLabel("batch")).toBe("Batch");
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
