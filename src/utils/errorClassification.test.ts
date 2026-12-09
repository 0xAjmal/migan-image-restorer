import { describe, expect, it } from "vitest";
import {
  classifyWorkerError,
  createValidationFeedback,
  inferErrorCategory,
  type CategorizedError
} from "./errorClassification";

describe("errorClassification", () => {
  it("classifies network fetch and HTTP errors without blaming WebGPU", () => {
    const netErr = classifyWorkerError(new TypeError("Failed to fetch"), "restore");
    expect(netErr.category).toBe("network");
    expect(netErr.title).toBe("Model download failed");
    expect(netErr.detail.toLowerCase()).not.toContain("webgpu");
    expect(netErr.retryTask).toBe("restore");

    const httpErr = classifyWorkerError(new Error("HTTP 503"), "enhance");
    expect(httpErr.category).toBe("network");
    expect(httpErr.retryTask).toBe("enhance");

    const htmlErr = classifyWorkerError(new Error("Received HTML instead of ONNX binary"), "restore");
    expect(htmlErr.category).toBe("network");
  });

  it("classifies SHA-256 integrity failures as integrity with Retry", () => {
    const err = classifyWorkerError(
      new Error("Integrity check failed for MI-GAN model (~28 MB) (SHA-256 mismatch)"),
      "restore"
    );
    expect(err.category).toBe("integrity");
    expect(err.title).toBe("Model verification failed");
    expect(err.retryTask).toBe("restore");
  });

  it("classifies WebGPU memory errors as webgpu_oom", () => {
    const err = classifyWorkerError(new Error("WebGPU device lost: out of memory"), "restore");
    expect(err.category).toBe("webgpu_oom");
    expect(err.title).toBe("GPU memory limit reached");
    expect(err.retryTask).toBe("restore");
  });

  it("classifies browser memory guard errors as validation instead of webgpu_oom", () => {
    const err = classifyWorkerError(
      new Error("Upscaled output (12,000 × 8,000 = 96.0 MP) exceeds the 64 MP browser memory guard."),
      "enhance"
    );
    expect(err.category).toBe("validation");
    expect(err.retryTask).toBeUndefined();
  });

  it("respects explicit category attached to error objects", () => {
    const tagged: CategorizedError = new Error("Custom failure");
    tagged.category = "integrity";
    expect(inferErrorCategory(tagged)).toBe("integrity");
    expect(classifyWorkerError(tagged, "enhance").category).toBe("integrity");
  });

  it("falls back to unknown with plain-language guidance for unrecognized errors", () => {
    const err = classifyWorkerError(new Error("Unexpected tensor shape [1, 4, 512, 512]"), "restore");
    expect(err.category).toBe("unknown");
    expect(err.detail).not.toContain("tensor");
    expect(err.retryTask).toBe("restore");
  });

  it("creates validation feedback with optional brush highlight", () => {
    const fb = createValidationFeedback("No mask painted", "Paint a mask first.", { highlightBrush: true });
    expect(fb.category).toBe("validation");
    expect(fb.highlightBrush).toBe(true);
    expect(fb.retryTask).toBeUndefined();
  });
});
