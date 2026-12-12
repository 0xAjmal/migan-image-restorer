import { describe, expect, it } from "vitest";
import {
  classifyStatusToastTone,
  INITIAL_STATUS_MESSAGE,
  shouldShowStatusToast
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
