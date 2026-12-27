import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { InferenceErrorState } from "../types/inference";
import { InferenceErrorBanner } from "./InferenceErrorBanner";

function renderBanner(error: InferenceErrorState): string {
  return renderToStaticMarkup(
    <InferenceErrorBanner
      error={error}
      busy={false}
      onRetry={() => {}}
      onSwitchToWasmAndRetry={() => {}}
      onLowerRoiAndRetry={() => {}}
      onClearCacheAndRetry={() => {}}
      onDismiss={() => {}}
    />
  );
}

describe("InferenceErrorBanner plain-language recovery copy", () => {
  it("renders plain-language GPU memory recovery actions and hides raw diagnostics by default", () => {
    const html = renderBanner({
      code: "webgpu_oom",
      operation: "restore",
      modelKey: "migan",
      engine: "webgpu",
      procRes: "2048",
      rawMessage: "WebGPU buffer allocation failed: OOM at 2048px ROI"
    });

    expect(html).toContain("Graphics memory limit reached");
    expect(html).toContain("Object Removal &amp; Fill (~28 MB)");
    expect(html).toContain("Switch to CPU mode &amp; Retry");
    expect(html).toContain("Use 1024px limit &amp; Retry");
    expect(html).toContain("Technical details");
    expect(html).toContain('aria-expanded="false"');

    // Jargon and raw diagnostics must not leak into default visible state
    expect(html).not.toContain("Switch to WASM");
    expect(html).not.toContain("Lower ROI");
    expect(html).not.toContain("MI-GAN");
    expect(html).not.toContain("WebGPU buffer allocation failed");
  });

  it("hides SHA-256 verification text behind Technical details for integrity errors", () => {
    const html = renderBanner({
      code: "integrity_mismatch",
      operation: "enhance",
      modelKey: "span4x",
      engine: "wasm",
      rawMessage: "Integrity check failed for 4x ClearReality SPAN (SHA-256 mismatch)"
    });

    expect(html).toContain("Downloaded model file could not be verified");
    expect(html).toContain("4× AI Upscaler (~1.6 MB)");
    expect(html).toContain("Clear cache &amp; Retry");
    expect(html).toContain("Technical details");

    expect(html).not.toContain("SHA-256");
    expect(html).not.toContain("ClearReality");
    expect(html).not.toContain("SPAN");
  });

  it("hides raw network and runtime errors from default banner text", () => {
    const html = renderBanner({
      code: "network_error",
      operation: "cutout",
      modelKey: "cutout",
      engine: "wasm",
      rawMessage: "TypeError: Failed to fetch ORMBG model"
    });

    expect(html).toContain("Could not download AI model");
    expect(html).toContain("Background Cutout (~42 MB)");
    expect(html).not.toContain("ORMBG");
    expect(html).not.toContain("Failed to fetch");
  });

  it("labels face_detect errors as Face detection instead of Enhance", () => {
    const html = renderBanner({
      code: "inference_error",
      operation: "face_detect",
      modelKey: "faceDetect",
      engine: "webgpu",
      rawMessage: "YuNet runtime failure"
    });

    expect(html).toContain("Face detection could not complete");
    expect(html).toContain("Something went wrong while running face detection.");
    expect(html).toContain("Switch to CPU mode &amp; Retry");
    expect(html).not.toContain("Enhance could not complete");
  });

  it("uses prompt-and-settings preservation copy for Generate errors without ROI limit actions", () => {
    const oomHtml = renderBanner({
      code: "webgpu_oom",
      operation: "generate",
      modelKey: "nitroDit",
      engine: "webgpu",
      rawMessage: "GPUDevice lost: out of memory"
    });

    expect(oomHtml).toContain("Graphics memory limit reached");
    expect(oomHtml).toContain("Your prompt and settings are preserved.");
    expect(oomHtml).toContain("Switch to CPU mode &amp; Retry");
    expect(oomHtml).toContain("Retry");
    expect(oomHtml).not.toContain("Your image and mask are preserved.");
    expect(oomHtml).not.toContain("Use 1024px limit &amp; Retry");

    const genericHtml = renderBanner({
      code: "inference_error",
      operation: "generate",
      engine: "wasm",
      rawMessage: "Unexpected ONNX runtime error"
    });

    expect(genericHtml).toContain("Generate could not complete");
    expect(genericHtml).toContain("Something went wrong while running generate.");
    expect(genericHtml).toContain("Your prompt and settings are preserved.");
    expect(genericHtml).not.toContain("Your image and mask are preserved.");
  });
});
