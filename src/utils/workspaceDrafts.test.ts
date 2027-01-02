import { describe, expect, it, vi } from "vitest";
import {
  discardEditDraftStages,
  executeApplyAndSwitch,
  getWorkspaceReadyMessage,
  getWorkspaceTabLabel,
  inspectWorkspaceDraft,
  resolveComparisonExportTarget,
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

  it("detects active Enhance Lens Blur depth session with Apply & switch enabled", () => {
    const draft = inspectWorkspaceDraft(
      baseInput({
        workspace: "enhance",
        hasLensBlurDraft: true
      })
    );
    expect(draft).not.toBeNull();
    expect(draft?.kind).toBe("lensBlur");
    expect(draft?.canApply).toBe(true);

    // Non-enhance workspaces ignore hasLensBlurDraft
    expect(
      inspectWorkspaceDraft(
        baseInput({
          workspace: "edit",
          hasLensBlurDraft: true
        })
      )
    ).toBeNull();

    // Comparison preview takes precedence over Lens Blur draft
    const comparisonDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "enhance",
        showResult: true,
        comparisonSource: "enhance",
        hasLensBlurDraft: true
      })
    );
    expect(comparisonDraft?.kind).toBe("comparison");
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

  it("detects unapplied Annotate and Redact drafts with appropriate canApply state", () => {
    const annotateDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasAnnotateDraft: true
      })
    );
    expect(annotateDraft).not.toBeNull();
    expect(annotateDraft?.kind).toBe("annotate");
    expect(annotateDraft?.canApply).toBe(true);

    const activeRedactDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasRedactDraft: true,
        canApplyRedactDraft: true
      })
    );
    expect(activeRedactDraft).not.toBeNull();
    expect(activeRedactDraft?.kind).toBe("redact");
    expect(activeRedactDraft?.canApply).toBe(true);

    const inactiveRedactDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasRedactDraft: true,
        canApplyRedactDraft: false
      })
    );
    expect(inactiveRedactDraft).not.toBeNull();
    expect(inactiveRedactDraft?.kind).toBe("redact");
    expect(inactiveRedactDraft?.canApply).toBe(false);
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

  it("detects active Edit local mask draft as non-committable (canApply: false) only on Edit workspace", () => {
    const editMaskDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasEditMask: true
      })
    );
    expect(editMaskDraft).not.toBeNull();
    expect(editMaskDraft?.kind).toBe("editMask");
    expect(editMaskDraft?.canApply).toBe(false);

    expect(
      inspectWorkspaceDraft(
        baseInput({
          workspace: "restore",
          hasEditMask: true
        })
      )
    ).toBeNull();
  });

  it("detects uncommitted Color & Tone adjustments in edit workspace with singular and plural counts", () => {
    const singleDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasColorAdjustments: true,
        modifiedAdjustmentCount: 1
      })
    );
    expect(singleDraft).not.toBeNull();
    expect(singleDraft?.kind).toBe("color");
    expect(singleDraft?.title).toBe("Uncommitted Color & Tone edits");
    expect(singleDraft?.description).toContain("1 uncommitted color adjustment.");
    expect(singleDraft?.canApply).toBe(true);

    const multiDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasColorAdjustments: true,
        modifiedAdjustmentCount: 3
      })
    );
    expect(multiDraft).not.toBeNull();
    expect(multiDraft?.kind).toBe("color");
    expect(multiDraft?.description).toContain("3 uncommitted color adjustments.");
    expect(multiDraft?.canApply).toBe(true);

    const fallbackDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasColorAdjustments: true,
        modifiedAdjustmentCount: 0
      })
    );
    expect(fallbackDraft).not.toBeNull();
    expect(fallbackDraft?.kind).toBe("color");
    expect(fallbackDraft?.description).toContain("uncommitted Color & Tone adjustments");
    expect(fallbackDraft?.canApply).toBe(true);

    // When both color adjustments and a local mask are present, Color & Tone (canApply: true) takes priority
    const colorWithMaskDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasColorAdjustments: true,
        modifiedAdjustmentCount: 2,
        hasEditMask: true
      })
    );
    expect(colorWithMaskDraft?.kind).toBe("color");
    expect(colorWithMaskDraft?.canApply).toBe(true);

    expect(
      inspectWorkspaceDraft(
        baseInput({
          workspace: "restore",
          hasColorAdjustments: true,
          modifiedAdjustmentCount: 2
        })
      )
    ).toBeNull();
  });

  it("prioritizes canvas drafts over Color & Tone adjustments", () => {
    const cropDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasCropSelection: true,
        hasColorAdjustments: true,
        modifiedAdjustmentCount: 2
      })
    );
    expect(cropDraft?.kind).toBe("crop");

    const overlayDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        overlayCount: 1,
        hasColorAdjustments: true,
        modifiedAdjustmentCount: 2
      })
    );
    expect(overlayDraft?.kind).toBe("overlay");
  });

  it("detects active Edit local mask with canApply disabled when no adjustments are active", () => {
    const maskOnlyDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasEditMask: true
      })
    );
    expect(maskOnlyDraft).not.toBeNull();
    expect(maskOnlyDraft?.kind).toBe("editMask");
    expect(maskOnlyDraft?.canApply).toBe(false);

    const combinedDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasColorAdjustments: true,
        hasEditMask: true
      })
    );
    expect(combinedDraft?.kind).toBe("color");
    expect(combinedDraft?.canApply).toBe(true);
  });

  it("tailors draft descriptions for checkpoint compare and restore contexts", () => {
    const compareDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "restore",
        showResult: true,
        comparisonSource: "restore",
        context: "compare"
      })
    );
    expect(compareDraft?.description).toContain("before comparing checkpoints");

    const restoreDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "edit",
        hasColorAdjustments: true,
        context: "restore"
      })
    );
    expect(restoreDraft?.description).toContain("before restoring this checkpoint");

    const lensBlurRestoreDraft = inspectWorkspaceDraft(
      baseInput({
        workspace: "enhance",
        hasLensBlurDraft: true,
        context: "restore"
      })
    );
    expect(lensBlurRestoreDraft?.kind).toBe("lensBlur");
    expect(lensBlurRestoreDraft?.canApply).toBe(true);
    expect(lensBlurRestoreDraft?.description).toContain("before restoring this checkpoint");
  });
});

describe("resolveComparisonExportTarget", () => {
  it("routes non-snapshot AI comparisons to result canvas when populated", () => {
    expect(
      resolveComparisonExportTarget({
        showResult: true,
        comparisonSource: "restore",
        snapshotAfterTarget: null,
        hasResultCanvas: true,
        hasSnapshotAfterCanvas: false
      })
    ).toBe("result");
  });

  it("never routes Snapshot Compare to stale result canvas when comparing against current", () => {
    expect(
      resolveComparisonExportTarget({
        showResult: true,
        comparisonSource: "snapshot",
        snapshotAfterTarget: "current",
        hasResultCanvas: true,
        hasSnapshotAfterCanvas: true
      })
    ).toBe("working");
  });

  it("routes Snapshot Compare to snapshot-after canvas when comparing against another checkpoint", () => {
    expect(
      resolveComparisonExportTarget({
        showResult: true,
        comparisonSource: "snapshot",
        snapshotAfterTarget: "snap-2",
        hasResultCanvas: true,
        hasSnapshotAfterCanvas: true
      })
    ).toBe("snapshot-after");
  });

  it("falls back to working canvas when snapshot-after canvas is missing or showResult is false", () => {
    expect(
      resolveComparisonExportTarget({
        showResult: true,
        comparisonSource: "snapshot",
        snapshotAfterTarget: "snap-2",
        hasResultCanvas: true,
        hasSnapshotAfterCanvas: false
      })
    ).toBe("working");

    expect(
      resolveComparisonExportTarget({
        showResult: false,
        comparisonSource: "restore",
        snapshotAfterTarget: null,
        hasResultCanvas: true,
        hasSnapshotAfterCanvas: true
      })
    ).toBe("working");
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
    expect(getWorkspaceTabLabel("collage")).toBe("Collage");
    expect(getWorkspaceTabLabel("generate")).toBe("Generate");
  });

  it("returns tab-scoped ready messages when an image is loaded", () => {
    expect(getWorkspaceReadyMessage("restore", true)).toContain("Restore");
    expect(getWorkspaceReadyMessage("edit", true)).toContain("Edit");
    expect(getWorkspaceReadyMessage("edit", true, true)).toContain("Color & Tone");
    expect(getWorkspaceReadyMessage("expand", true)).toContain("Outpaint");
    expect(getWorkspaceReadyMessage("enhance", true)).toContain("Enhance");
    expect(getWorkspaceReadyMessage("cutout", true)).toContain("Cutout");
    expect(getWorkspaceReadyMessage("batch", false)).toContain("Batch");
    expect(getWorkspaceReadyMessage("collage", false)).toContain("Collage");
    expect(getWorkspaceReadyMessage("generate", false)).toContain("Generate");
  });

  it("returns tab-scoped empty-state messages when no image is loaded", () => {
    expect(getWorkspaceReadyMessage("restore", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("edit", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("expand", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("enhance", false)).toContain("Open an image");
    expect(getWorkspaceReadyMessage("cutout", false)).toContain("Open an image");
  });
});

describe("discardEditDraftStages", () => {
  it("invokes cancelOverlay and clearEditMask alongside annotate and redact cleanup when drafts are active", () => {
    const resetAnnotate = vi.fn();
    const resetRedact = vi.fn();
    const cancelOverlay = vi.fn();
    const clearEditMask = vi.fn();

    discardEditDraftStages({
      hasAnnotate: true,
      resetAnnotate,
      hasRedact: true,
      resetRedact,
      hasOverlay: true,
      cancelOverlay,
      hasEditMask: true,
      clearEditMask
    });

    expect(resetAnnotate).toHaveBeenCalledTimes(1);
    expect(resetRedact).toHaveBeenCalledTimes(1);
    expect(cancelOverlay).toHaveBeenCalledTimes(1);
    expect(clearEditMask).toHaveBeenCalledTimes(1);
  });

  it("skips cleanup callbacks for inactive stages", () => {
    const resetAnnotate = vi.fn();
    const resetRedact = vi.fn();
    const cancelOverlay = vi.fn();

    discardEditDraftStages({
      hasAnnotate: false,
      resetAnnotate,
      hasRedact: false,
      resetRedact,
      hasOverlay: true,
      cancelOverlay
    });

    expect(resetAnnotate).not.toHaveBeenCalled();
    expect(resetRedact).not.toHaveBeenCalled();
    expect(cancelOverlay).toHaveBeenCalledTimes(1);
  });
});

describe("executeApplyAndSwitch", () => {
  function makeHandlers(overrides: Partial<Parameters<typeof executeApplyAndSwitch>[1]> = {}) {
    return {
      applyComparisonOrCutout: vi.fn(),
      applyLensBlur: vi.fn(async () => true),
      applyCrop: vi.fn(),
      applyGeometry: vi.fn(async () => true),
      applyText: vi.fn(),
      applyAnnotate: vi.fn(),
      applyRedact: vi.fn(),
      applyOverlay: vi.fn(async () => true),
      applySegment: vi.fn(),
      applyColor: vi.fn(() => true),
      ...overrides
    };
  }

  it("awaits async applyOverlays commit before switching workspace", async () => {
    const events: string[] = [];
    let resolveApply!: (value: boolean) => void;
    const applyOverlay = vi.fn(
      () =>
        new Promise<boolean>(resolve => {
          events.push("apply:start");
          resolveApply = value => {
            events.push("apply:commit");
            resolve(value);
          };
        })
    );
    const onSwitch = vi.fn(() => {
      events.push("switch");
    });

    const pending = executeApplyAndSwitch("overlay", makeHandlers({ applyOverlay }), onSwitch);
    expect(onSwitch).not.toHaveBeenCalled();

    resolveApply(true);
    const switched = await pending;

    expect(switched).toBe(true);
    expect(events).toEqual(["apply:start", "apply:commit", "switch"]);
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });

  it("aborts workspace switch when applyOverlays returns false or throws", async () => {
    const onSwitchFalse = vi.fn();
    const switchedFalse = await executeApplyAndSwitch(
      "overlay",
      makeHandlers({ applyOverlay: vi.fn(async () => false) }),
      onSwitchFalse
    );
    expect(switchedFalse).toBe(false);
    expect(onSwitchFalse).not.toHaveBeenCalled();

    const onSwitchThrow = vi.fn();
    const switchedThrow = await executeApplyAndSwitch(
      "overlay",
      makeHandlers({
        applyOverlay: vi.fn(async () => {
          throw new Error("Decode failed");
        })
      }),
      onSwitchThrow
    );
    expect(switchedThrow).toBe(false);
    expect(onSwitchThrow).not.toHaveBeenCalled();
  });

  it("awaits async applyGeometry and aborts switch if it returns false", async () => {
    const onSwitch = vi.fn();
    const switched = await executeApplyAndSwitch(
      "geometry",
      makeHandlers({ applyGeometry: vi.fn(async () => false) }),
      onSwitch
    );
    expect(switched).toBe(false);
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("invokes applyColor for color drafts and aborts switch if it returns false", async () => {
    const onSwitchSuccess = vi.fn();
    const applyColorOk = vi.fn(() => true);
    const switchedOk = await executeApplyAndSwitch(
      "color",
      makeHandlers({ applyColor: applyColorOk }),
      onSwitchSuccess
    );
    expect(switchedOk).toBe(true);
    expect(applyColorOk).toHaveBeenCalledTimes(1);
    expect(onSwitchSuccess).toHaveBeenCalledTimes(1);

    const onSwitchFail = vi.fn();
    const switchedFail = await executeApplyAndSwitch(
      "color",
      makeHandlers({ applyColor: vi.fn(() => false) }),
      onSwitchFail
    );
    expect(switchedFail).toBe(false);
    expect(onSwitchFail).not.toHaveBeenCalled();
  });

  it("awaits async applyLensBlur and aborts switch if it returns false", async () => {
    const onSwitchSuccess = vi.fn();
    const applyLensBlurOk = vi.fn(async () => true);
    const switchedOk = await executeApplyAndSwitch(
      "lensBlur",
      makeHandlers({ applyLensBlur: applyLensBlurOk }),
      onSwitchSuccess
    );
    expect(switchedOk).toBe(true);
    expect(applyLensBlurOk).toHaveBeenCalledTimes(1);
    expect(onSwitchSuccess).toHaveBeenCalledTimes(1);

    const onSwitchFail = vi.fn();
    const switchedFail = await executeApplyAndSwitch(
      "lensBlur",
      makeHandlers({ applyLensBlur: vi.fn(async () => false) }),
      onSwitchFail
    );
    expect(switchedFail).toBe(false);
    expect(onSwitchFail).not.toHaveBeenCalled();
  });
});
