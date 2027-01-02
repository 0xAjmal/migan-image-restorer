import { describe, expect, it } from "vitest";
import {
  classifyStatusToastTone,
  DEFAULT_STATUS_TOAST_DURATION_MS,
  DEFAULT_STATUS_TOAST_TIMING_MODE,
  EXTENDED_STATUS_TOAST_DURATION_MS,
  getStatusToastTimingModeAnnouncement,
  INITIAL_STATUS_MESSAGE,
  loadStatusToastTimingMode,
  resolveStatusToastDurationMs,
  sanitizeStatusToastTimingMode,
  saveStatusToastTimingMode,
  shouldShowStatusToast,
  STATUS_TOAST_TIMING_MODE_STORAGE_KEY,
  type StatusToastStorageLike
} from "./statusToast";

describe("shouldShowStatusToast", () => {
  it("hides toast when status line is visible", () => {
    expect(shouldShowStatusToast("Copied image to clipboard as PNG.", true)).toBe(false);
    expect(shouldShowStatusToast("Encoding local SAM image embedding…", true)).toBe(false);
  });

  it("hides toast for the initial idle placeholder or blank text", () => {
    expect(shouldShowStatusToast(INITIAL_STATUS_MESSAGE, false)).toBe(false);
    expect(shouldShowStatusToast("", false)).toBe(false);
    expect(shouldShowStatusToast("   ", false)).toBe(false);
  });

  it("shows toast for idle status updates when status line is hidden", () => {
    expect(shouldShowStatusToast("Copied image to clipboard as PNG.", false)).toBe(true);
    expect(
      shouldShowStatusToast(
        "Set a source point first: Alt+click on the canvas or click Pick source.",
        false
      )
    ).toBe(true);
  });

  it("suppresses floating toast when showToast is explicitly false", () => {
    expect(shouldShowStatusToast("Image loaded.", false, false)).toBe(false);
    expect(
      shouldShowStatusToast(
        "Batch ready. Add images and configure a recipe to process.",
        false,
        false
      )
    ).toBe(false);
    expect(shouldShowStatusToast("Copied image to clipboard as PNG.", false, true)).toBe(true);
  });
});

describe("classifyStatusToastTone", () => {
  it("classifies cautionary tool prerequisites and limits as warning", () => {
    expect(
      classifyStatusToastTone(
        "Set a source point first: Alt+click on the canvas or click Pick source."
      )
    ).toBe("warning");
    expect(
      classifyStatusToastTone(
        "No more mask steps to undo. Use Undo edit (Ctrl+Alt+Z) to revert image edits."
      )
    ).toBe("warning");
    expect(
      classifyStatusToastTone("Paint a repair mask over the area you want to restore first.")
    ).toBe("warning");
    expect(
      classifyStatusToastTone("Select a mask region first before refining.")
    ).toBe("warning");
    expect(
      classifyStatusToastTone("No faces detected in this image. Image was left unchanged.")
    ).toBe("warning");
    expect(
      classifyStatusToastTone(
        "Recipe changed since the last run. Re-run outdated items before downloading ZIP."
      )
    ).toBe("warning");
  });

  it("classifies positive completions as success", () => {
    expect(classifyStatusToastTone("Copied image to clipboard as PNG.")).toBe("success");
    expect(classifyStatusToastTone("Result copied to clipboard as PNG.")).toBe("success");
    expect(classifyStatusToastTone("Cropped to 800 × 600 px.")).toBe("success");
    expect(classifyStatusToastTone("Adjustments applied to working image.")).toBe("success");
    expect(classifyStatusToastTone("Committed Clone Stamp stroke to Edit History.")).toBe("success");
    expect(classifyStatusToastTone("Saved preset \"Warm Film\".")).toBe("success");
    expect(classifyStatusToastTone("Batch complete: 3 images processed locally.")).toBe("success");
  });

  it("classifies neutral guidance and routine actions as info", () => {
    expect(
      classifyStatusToastTone(
        "Crop active: drag handles to resize, drag inside to move, or choose an aspect preset."
      )
    ).toBe("info");
    expect(
      classifyStatusToastTone(
        "White balance eyedropper active: click a neutral gray or white area on the canvas (Esc to cancel)."
      )
    ).toBe("info");
    expect(classifyStatusToastTone("Undid mask step.")).toBe("info");
    expect(classifyStatusToastTone("Mask cleared.")).toBe("info");
    expect(classifyStatusToastTone("Eyedropper cancelled.")).toBe("info");
  });
});

function createMemoryStorage(initial: Record<string, string> = {}): StatusToastStorageLike & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key: string): string | null {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    }
  };
}

describe("statusToast timing preference", () => {
  it("defaults to off (Stay open) and resolves null, 50000ms (10x), and 5000ms durations", () => {
    expect(DEFAULT_STATUS_TOAST_TIMING_MODE).toBe("off");
    expect(EXTENDED_STATUS_TOAST_DURATION_MS).toBe(DEFAULT_STATUS_TOAST_DURATION_MS * 10);
    expect(resolveStatusToastDurationMs("off")).toBeNull();
    expect(resolveStatusToastDurationMs("extended")).toBe(50000);
    expect(resolveStatusToastDurationMs("auto")).toBe(5000);
  });

  it("sanitizes unknown values back to the off default", () => {
    expect(sanitizeStatusToastTimingMode("off")).toBe("off");
    expect(sanitizeStatusToastTimingMode("extended")).toBe("extended");
    expect(sanitizeStatusToastTimingMode("auto")).toBe("auto");
    expect(sanitizeStatusToastTimingMode("fast")).toBe("off");
    expect(sanitizeStatusToastTimingMode(null)).toBe("off");
    expect(sanitizeStatusToastTimingMode(undefined)).toBe("off");
    expect(sanitizeStatusToastTimingMode(5000)).toBe("off");
  });

  it("persists and loads notification timing preferences safely with storage fallbacks", () => {
    const store = createMemoryStorage();
    expect(loadStatusToastTimingMode(store)).toBe("off");

    saveStatusToastTimingMode("extended", store);
    expect(store.data.get(STATUS_TOAST_TIMING_MODE_STORAGE_KEY)).toBe("extended");
    expect(loadStatusToastTimingMode(store)).toBe("extended");

    saveStatusToastTimingMode("auto", store);
    expect(loadStatusToastTimingMode(store)).toBe("auto");

    const invalidStore = createMemoryStorage({
      [STATUS_TOAST_TIMING_MODE_STORAGE_KEY]: "invalid-value"
    });
    expect(loadStatusToastTimingMode(invalidStore)).toBe("off");

    expect(loadStatusToastTimingMode(null)).toBe("off");
    expect(() => saveStatusToastTimingMode("extended", null)).not.toThrow();

    const throwingStorage: StatusToastStorageLike = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      }
    };
    expect(loadStatusToastTimingMode(throwingStorage)).toBe("off");
    expect(() => saveStatusToastTimingMode("auto", throwingStorage)).not.toThrow();
  });

  it("provides clear polite live-region announcements for each timing mode", () => {
    expect(getStatusToastTimingModeAnnouncement("off")).toContain("stay open");
    expect(getStatusToastTimingModeAnnouncement("extended")).toContain("50 seconds");
    expect(getStatusToastTimingModeAnnouncement("auto")).toContain("5 seconds");
  });
});
