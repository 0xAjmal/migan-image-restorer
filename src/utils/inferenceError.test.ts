import { describe, expect, it } from "vitest";
import { WorkerInferenceError } from "../types/inference";
import { RequestCancelledError } from "../worker/requestController";
import { resolveInferenceError } from "./inferenceError";

describe("resolveInferenceError", () => {
  it("classifies RequestCancelledError and AbortError as aborted by default", () => {
    const cancelled = resolveInferenceError(new RequestCancelledError("User cancelled."), {
      operation: "restore",
      defaultEngine: "webgpu",
      defaultModelKey: "migan",
      procRes: "2048",
      formatFailureMessage: detail => `Inference failed: ${detail}`
    });

    expect(cancelled).toEqual({
      kind: "aborted",
      status: "ready",
      progress: null,
      message: "Cancelled.",
      inferenceError: null
    });

    const batchCancelled = resolveInferenceError(
      { name: "BatchCancelledError", message: "Stopped" },
      {
        operation: "cutout",
        defaultEngine: "wasm",
        defaultModelKey: "cutout",
        formatFailureMessage: detail => `Cutout failed: ${detail}`
      }
    );

    expect(batchCancelled).toEqual({
      kind: "aborted",
      status: "ready",
      progress: null,
      message: "Cancelled.",
      inferenceError: null
    });
  });

  it("unwraps WorkerInferenceError fields and overrides defaults", () => {
    const err = new WorkerInferenceError({
      message: "WebGPU buffer allocation failed",
      code: "webgpu_oom",
      operation: "enhance",
      modelKey: "span4x",
      engine: "webgpu"
    });

    const resolved = resolveInferenceError(err, {
      operation: "restore",
      defaultEngine: "wasm",
      defaultModelKey: "migan",
      procRes: "4096",
      formatFailureMessage: detail =>
        `Inference failed: ${detail}. Try WASM if WebGPU ran out of memory, or lower ROI budget.`
    });

    expect(resolved).toEqual({
      kind: "failed",
      status: "error",
      progress: null,
      message:
        "Inference failed: WebGPU buffer allocation failed. Try WASM if WebGPU ran out of memory, or lower ROI budget.",
      inferenceError: {
        code: "webgpu_oom",
        operation: "restore",
        modelKey: "span4x",
        engine: "webgpu",
        procRes: "4096",
        rawMessage: "WebGPU buffer allocation failed"
      }
    });
  });

  it("falls back to defaultEngine and defaultModelKey when WorkerInferenceError omits them", () => {
    const err = new WorkerInferenceError({
      message: "SHA-256 mismatch",
      code: "integrity_mismatch"
    });

    const resolved = resolveInferenceError(err, {
      operation: "cutout",
      defaultEngine: "webgpu",
      defaultModelKey: "cutout",
      formatFailureMessage: detail => `Cutout failed: ${detail}`
    });

    expect(resolved).toEqual({
      kind: "failed",
      status: "error",
      progress: null,
      message: "Cutout failed: SHA-256 mismatch",
      inferenceError: {
        code: "integrity_mismatch",
        operation: "cutout",
        modelKey: "cutout",
        engine: "webgpu",
        rawMessage: "SHA-256 mismatch"
      }
    });
    expect("procRes" in resolved.inferenceError!).toBe(false);
  });

  it("handles generic Error instances with fallback inference_error code", () => {
    const resolved = resolveInferenceError(new Error("Worker crashed"), {
      operation: "enhance",
      defaultEngine: "webgpu",
      defaultModelKey: "span2x",
      formatFailureMessage: detail => `Enhancement failed: ${detail}`
    });

    expect(resolved).toEqual({
      kind: "failed",
      status: "error",
      progress: null,
      message: "Enhancement failed: Worker crashed",
      inferenceError: {
        code: "inference_error",
        operation: "enhance",
        modelKey: "span2x",
        engine: "webgpu",
        rawMessage: "Worker crashed"
      }
    });
  });

  it("stringifies non-Error thrown values", () => {
    const resolvedString = resolveInferenceError("unexpected failure", {
      operation: "cutout",
      defaultEngine: "wasm",
      defaultModelKey: "cutout",
      formatFailureMessage: detail => `Cutout failed: ${detail}`
    });

    expect(resolvedString).toEqual({
      kind: "failed",
      status: "error",
      progress: null,
      message: "Cutout failed: unexpected failure",
      inferenceError: {
        code: "inference_error",
        operation: "cutout",
        modelKey: "cutout",
        engine: "wasm",
        rawMessage: "unexpected failure"
      }
    });

    const resolvedNumber = resolveInferenceError(500, {
      operation: "restore",
      defaultEngine: "wasm",
      defaultModelKey: "migan",
      procRes: "1024",
      formatFailureMessage: detail => `Inference failed: ${detail}`
    });

    expect(resolvedNumber.message).toBe("Inference failed: 500");
    expect(resolvedNumber.inferenceError?.rawMessage).toBe("500");
  });

  it("preserves sharpen CPU fallback contract when unwrapWorkerError is false", () => {
    const err = new WorkerInferenceError({
      message: "Unexpected worker error",
      code: "webgpu_oom",
      modelKey: "span2x",
      engine: "webgpu"
    });

    const resolved = resolveInferenceError(err, {
      operation: "enhance",
      defaultEngine: "wasm",
      unwrapWorkerError: false,
      formatFailureMessage: detail => `Enhancement failed: ${detail}`
    });

    expect(resolved).toEqual({
      kind: "failed",
      status: "error",
      progress: null,
      message: "Enhancement failed: Unexpected worker error",
      inferenceError: {
        code: "inference_error",
        operation: "enhance",
        engine: "wasm",
        rawMessage: "Unexpected worker error"
      }
    });
    expect("modelKey" in resolved.inferenceError!).toBe(false);
    expect("procRes" in resolved.inferenceError!).toBe(false);
  });

  it("preserves denoise and face_restore drift behavior when handleAbort and reportBannerError are false", () => {
    const abortResult = resolveInferenceError(new RequestCancelledError("Request cancelled."), {
      operation: "enhance",
      defaultEngine: "webgpu",
      handleAbort: false,
      reportBannerError: false,
      formatFailureMessage: detail => `Enhancement failed: ${detail}`
    });

    expect(abortResult).toEqual({
      kind: "failed",
      status: "error",
      progress: null,
      message: "Enhancement failed: Request cancelled.",
      inferenceError: null
    });

    const workerResult = resolveInferenceError(
      new WorkerInferenceError({
        message: "ONNX session failed",
        code: "webgpu_oom",
        engine: "webgpu"
      }),
      {
        operation: "enhance",
        defaultEngine: "webgpu",
        handleAbort: false,
        reportBannerError: false,
        formatFailureMessage: detail => `Enhancement failed: ${detail}`
      }
    );

    expect(workerResult).toEqual({
      kind: "failed",
      status: "error",
      progress: null,
      message: "Enhancement failed: ONNX session failed",
      inferenceError: null
    });
  });
});
