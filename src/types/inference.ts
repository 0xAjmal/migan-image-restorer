import type { ModelKey } from "../utils/modelCache";

export type InferenceEngine = "webgpu" | "wasm";

export type InferenceErrorCode =
  | "download_timeout"
  | "network_error"
  | "integrity_mismatch"
  | "webgpu_oom"
  | "memory_guard"
  | "inference_error";

export type InferenceOperation = "restore" | "enhance" | "cutout" | "segment" | "face_detect" | "generate";

export interface WorkerErrorPayload {
  message: string;
  code: InferenceErrorCode;
  operation?: InferenceOperation;
  modelKey?: ModelKey;
  engine?: InferenceEngine;
}

export interface InferenceErrorState {
  code: InferenceErrorCode;
  operation: InferenceOperation;
  modelKey?: ModelKey;
  engine: InferenceEngine;
  procRes?: "2048" | "1024" | "4096";
  rawMessage: string;
  batchItemName?: string;
}

export class WorkerInferenceError extends Error {
  readonly code: InferenceErrorCode;
  readonly operation?: InferenceOperation;
  readonly modelKey?: ModelKey;
  readonly engine?: InferenceEngine;

  constructor(payload: WorkerErrorPayload) {
    super(payload.message);
    this.name = "WorkerInferenceError";
    this.code = payload.code;
    this.operation = payload.operation;
    this.modelKey = payload.modelKey;
    this.engine = payload.engine;
  }
}
