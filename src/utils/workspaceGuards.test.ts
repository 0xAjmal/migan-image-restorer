import { describe, expect, it } from "vitest";
import {
  computeHasUnsavedChanges,
  findPreCropStateIndex,
  formatClearProjectsLabel,
  formatDraftList,
  getActiveDraftKinds,
  hasCommittableDrafts,
  type DocHistoryEntryLike,
  type UnsavedChangesInput
} from "./workspaceGuards";

const BASE_SAVED_INPUT: UnsavedChangesInput = {
  hasDocument: true,
  hasEditAdjustments: false,
  hasCropDraft: false,
  hasTextDraft: false,
  hasOutpaintDraft: false,
  hasCutoutDraft: false,
  busy: false,
  batchRunning: false,
  importingArchive: false,
  pendingAutosave: false,
  saveStatus: "saved"
};

describe("workspaceGuards", () => {
  describe("getActiveDraftKinds & formatDraftList", () => {
    it("returns empty array when no document is loaded even if flags are set", () => {
      expect(
        getActiveDraftKinds({
          hasDocument: false,
          hasEditAdjustments: true,
          hasCropDraft: true,
          hasTextDraft: true,
          hasOutpaintDraft: true,
          hasCutoutDraft: true
        })
      ).toEqual([]);
    });

    it("detects each uncommitted draft kind", () => {
      const drafts = getActiveDraftKinds({
        hasDocument: true,
        hasEditAdjustments: true,
        hasCropDraft: true,
        hasTextDraft: true,
        hasAnnotateDraft: true,
        hasRedactDraft: true,
        hasOutpaintDraft: true,
        hasCutoutDraft: true,
        hasLensBlurDraft: true
      });
      expect(drafts).toEqual(["edit", "crop", "text", "annotate", "redact", "outpaint", "cutout", "lensBlur"]);
      expect(formatDraftList(drafts)).toBe("Edit, Crop, Text, Annotate, Redact, Outpaint, Cutout, and Lens Blur");
    });

    it("identifies whether drafts are synchronously committable", () => {
      expect(hasCommittableDrafts(["outpaint"])).toBe(false);
      expect(hasCommittableDrafts(["editMask"])).toBe(false);
      expect(hasCommittableDrafts(["outpaint", "editMask"])).toBe(false);
      expect(hasCommittableDrafts(["edit"])).toBe(true);
      expect(hasCommittableDrafts(["edit", "editMask"])).toBe(true);
      expect(hasCommittableDrafts(["annotate"])).toBe(true);
      expect(hasCommittableDrafts(["redact"])).toBe(true);
      expect(hasCommittableDrafts(["lensBlur"])).toBe(true);
      expect(hasCommittableDrafts(["outpaint", "crop"])).toBe(true);
    });

    it("detects active local mask even when Color & Tone sliders are at defaults", () => {
      const drafts = getActiveDraftKinds({
        hasDocument: true,
        hasEditAdjustments: false,
        hasEditMask: true,
        hasCropDraft: false,
        hasTextDraft: false,
        hasOutpaintDraft: false,
        hasCutoutDraft: false
      });
      expect(drafts).toEqual(["editMask"]);
      expect(formatDraftList(drafts)).toBe("Local Mask");
    });
  });

  describe("computeHasUnsavedChanges", () => {
    it("returns false when saved with no active jobs or drafts", () => {
      expect(computeHasUnsavedChanges(BASE_SAVED_INPUT)).toBe(false);
    });

    it("returns false when idle with no document", () => {
      expect(
        computeHasUnsavedChanges({
          ...BASE_SAVED_INPUT,
          hasDocument: false,
          saveStatus: "idle"
        })
      ).toBe(false);
    });

    it("returns true when an active job is running", () => {
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, busy: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, batchRunning: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, importingArchive: true })).toBe(true);
    });

    it("returns true when autosave is pending, saving, quota-blocked, or unavailable", () => {
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, pendingAutosave: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, saveStatus: "saving" })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, saveStatus: "quota" })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, saveStatus: "unavailable" })).toBe(true);
    });

    it("returns true when any uncommitted draft is active", () => {
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasEditAdjustments: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasEditMask: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasCropDraft: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasGeometryDraft: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasTextDraft: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasAnnotateDraft: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasRedactDraft: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasOutpaintDraft: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasCutoutDraft: true })).toBe(true);
      expect(computeHasUnsavedChanges({ ...BASE_SAVED_INPUT, hasLensBlurDraft: true })).toBe(true);
    });
  });

  describe("findPreCropStateIndex", () => {
    it("returns the post-Restore state index when resetting a Crop after Restore", () => {
      const states: DocHistoryEntryLike[] = [
        {}, // 0: original upload
        { op: { id: "1", kind: "restore", label: "Applied AI result", regions: 1 } }, // 1: post-Restore
        {
          op: { id: "2", kind: "crop", label: "Crop (400×300)", crop: { x: 10, y: 10, w: 400, h: 300 } },
          crop: { x: 10, y: 10, w: 400, h: 300 }
        } // 2: cropped
      ];
      expect(findPreCropStateIndex(states, 2)).toBe(1);
    });

    it("returns 0 when the crop was the very first edit", () => {
      const states: DocHistoryEntryLike[] = [
        {},
        {
          op: { id: "1", kind: "crop", label: "Crop (200×200)", crop: { x: 0, y: 0, w: 200, h: 200 } },
          crop: { x: 0, y: 0, w: 200, h: 200 }
        }
      ];
      expect(findPreCropStateIndex(states, 1)).toBe(0);
    });

    it("ignores rotate, flip, and frame operations that share kind='crop' without a crop rect", () => {
      const states: DocHistoryEntryLike[] = [
        {},
        { op: { id: "1", kind: "crop", label: "Rotate 90°", crop: { x: 0, y: 0, w: 500, h: 400 } } },
        { op: { id: "2", kind: "crop", label: "Flip horizontal", crop: { x: 0, y: 0, w: 500, h: 400 } } },
        { op: { id: "3", kind: "crop", label: "Frame (+20px)", crop: { x: 0, y: 0, w: 540, h: 440 } } }
      ];
      expect(findPreCropStateIndex(states, 3)).toBe(-1);
    });

    it("returns -1 when no crop operation exists at or before currentIdx", () => {
      const states: DocHistoryEntryLike[] = [
        {},
        { op: { id: "1", kind: "restore", label: "Applied AI result", regions: 1 } },
        {
          op: { id: "2", kind: "crop", label: "Crop (200×200)", crop: { x: 0, y: 0, w: 200, h: 200 } },
          crop: { x: 0, y: 0, w: 200, h: 200 }
        }
      ];
      expect(findPreCropStateIndex(states, 1)).toBe(-1);
      expect(findPreCropStateIndex([{}], 0)).toBe(-1);
    });
  });

  describe("formatClearProjectsLabel", () => {
    it("formats singular and plural project counts accurately", () => {
      expect(formatClearProjectsLabel(0)).toBe("Clear all 0 projects");
      expect(formatClearProjectsLabel(1)).toBe("Clear 1 project");
      expect(formatClearProjectsLabel(4)).toBe("Clear all 4 projects");
    });
  });
});
