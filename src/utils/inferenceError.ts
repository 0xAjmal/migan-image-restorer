import {
  WorkerInferenceError,
  type InferenceEngine,
  type InferenceErrorState,
  type InferenceOperation
} from "../types/inference";
import { isAbortError } from "../worker/requestController";
import type { ModelKey } from "./modelCache";

export interface ResolveInferenceErrorOptions {
  operation: InferenceOperation;
  defaultEngine: InferenceEngine;
  defaultModelKey?: ModelKey;
  procRes?: InferenceErrorState["procRes"];
  unwrapWorkerError?: boolean;
  handleAbort?: boolean;
  reportBannerError?: boolean;
  formatFailureMessage: (detail: string) => string;
}

export type ResolvedInferenceError =
  | {
      kind: "aborted";
      status: "ready";
      progress: null;
      message: "Cancelled.";
      inferenceError: null;
    }
  | {
      kind: "failed";
      status: "error";
      progress: null;
      message: string;
      inferenceError: InferenceErrorState | null;
    };

export function resolveInferenceError(
  err: unknown,
  options: ResolveInferenceErrorOptions
): ResolvedInferenceError {
  const handleAbort = options.handleAbort ?? true;
  if (handleAbort && isAbortError(err)) {
    return {
      kind: "aborted",
      status: "ready",
      progress: null,
      message: "Cancelled.",
      inferenceError: null
    };
  }

  const detail = err instanceof Error ? err.message : String(err);
  const unwrapWorkerError = options.unwrapWorkerError ?? true;
  const reportBannerError = options.reportBannerError ?? true;
  const workerErr = unwrapWorkerError && err instanceof WorkerInferenceError ? err : null;
  const resolvedModelKey = workerErr?.modelKey ?? options.defaultModelKey;

  const inferenceError: InferenceErrorState | null = reportBannerError
    ? {
        code: workerErr?.code ?? "inference_error",
        operation: options.operation,
        ...(resolvedModelKey !== undefined ? { modelKey: resolvedModelKey } : {}),
        engine: workerErr?.engine ?? options.defaultEngine,
        ...(options.procRes !== undefined ? { procRes: options.procRes } : {}),
        rawMessage: detail
      }
    : null;

  return {
    kind: "failed",
    status: "error",
    progress: null,
    message: options.formatFailureMessage(detail),
    inferenceError
  };
}
