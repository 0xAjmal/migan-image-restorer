import {
  WorkerInferenceError,
  type InferenceEngine,
  type InferenceErrorCode,
  type InferenceOperation
} from "../types/inference";
import { MODEL_CATALOG, type ModelKey } from "../utils/modelCache";

export const DEFAULT_CANCEL_GRACE_MS = 1500;

const VALID_ERROR_CODES = new Set<InferenceErrorCode>([
  "download_timeout",
  "network_error",
  "integrity_mismatch",
  "webgpu_oom",
  "memory_guard",
  "inference_error"
]);

const VALID_OPERATIONS = new Set<InferenceOperation>(["restore", "enhance", "cutout", "segment", "face_detect"]);

function parseErrorCode(rawCode: string): InferenceErrorCode {
  if (rawCode === "timeout") return "download_timeout";
  if (VALID_ERROR_CODES.has(rawCode as InferenceErrorCode)) {
    return rawCode as InferenceErrorCode;
  }
  return "inference_error";
}

function parseOperation(value: unknown): InferenceOperation | undefined {
  if (typeof value === "string" && VALID_OPERATIONS.has(value as InferenceOperation)) {
    return value as InferenceOperation;
  }
  return undefined;
}

function parseModelKey(value: unknown): ModelKey | undefined {
  if (typeof value === "string" && Object.prototype.hasOwnProperty.call(MODEL_CATALOG, value)) {
    return value as ModelKey;
  }
  return undefined;
}

function parseEngine(value: unknown): InferenceEngine | undefined {
  if (value === "webgpu" || value === "wasm") {
    return value;
  }
  return undefined;
}

export class RequestCancelledError extends Error {
  constructor(message = "Request cancelled.") {
    super(message);
    this.name = "AbortError";
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError" || name === "BatchCancelledError";
}

export interface WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
}

export interface WorkerRequestCallbacks<TResult> {
  signal?: AbortSignal;
  createAbortError?: (reason?: string) => Error;
  onMessage?: (msg: Record<string, unknown>) => TResult | undefined;
}

interface ActiveRequest {
  requestId: number;
  controller: AbortController;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  createAbortError: (reason?: string) => Error;
  onMessage: (msg: Record<string, unknown>) => unknown;
  cleanupExternalSignal: () => void;
}

export interface WorkerRequestControllerOptions {
  createWorker: () => WorkerLike;
  cancelGraceMs?: number;
}

/**
 * Explicit request lifecycle controller for the single AI inference worker.
 *
 * Tracks the active requestId, AbortController, and pending reject callback so every
 * cancelled, failed, deserialization-errored, or timed-out request settles its Promise.
 * Sends cooperative `{ type: "cancel", requestId }` messages and only terminates the
 * worker if it fails to acknowledge within the grace window or encounters a fatal error.
 */
export class WorkerRequestController {
  private readonly createWorker: () => WorkerLike;
  private readonly cancelGraceMs: number;
  private worker: WorkerLike | null = null;
  private nextRequestId = 0;
  private activeRequest: ActiveRequest | null = null;
  private readonly pendingCancelIds = new Set<number>();
  private cancelGraceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: WorkerRequestControllerOptions) {
    this.createWorker = options.createWorker;
    this.cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
  }

  get hasActiveRequest(): boolean {
    return this.activeRequest !== null;
  }

  get hasWorker(): boolean {
    return this.worker !== null;
  }

  get currentRequestId(): number | null {
    return this.activeRequest?.requestId ?? null;
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.onmessage = (event: MessageEvent) => {
      this.handleWorkerMessage(event);
    };
    worker.onerror = (event: ErrorEvent) => {
      this.handleWorkerFatalError(event.message || "Worker execution failed.");
    };
    worker.onmessageerror = () => {
      this.handleWorkerFatalError("Failed to deserialize response from inference worker.");
    };
    this.worker = worker;
    return worker;
  }

  private clearCancelGraceTimer(): void {
    if (this.cancelGraceTimer !== null) {
      clearTimeout(this.cancelGraceTimer);
      this.cancelGraceTimer = null;
    }
  }

  private terminateWorker(): void {
    this.clearCancelGraceTimer();
    this.pendingCancelIds.clear();
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.onmessageerror = null;
      try {
        this.worker.terminate();
      } catch {
        // Ignore terminate errors on already-closed workers.
      }
      this.worker = null;
    }
  }

  private handleWorkerFatalError(detail: string): void {
    this.terminateWorker();
    const active = this.activeRequest;
    if (!active) return;
    this.activeRequest = null;
    active.cleanupExternalSignal();
    active.reject(new Error(detail));
  }

  private acknowledgeCancelledRequest(requestId: number): void {
    if (!this.pendingCancelIds.has(requestId)) return;
    this.pendingCancelIds.delete(requestId);
    if (this.pendingCancelIds.size === 0) {
      this.clearCancelGraceTimer();
    }
  }

  private handleWorkerMessage(event: MessageEvent): void {
    const msg = event.data as Record<string, unknown> | null | undefined;
    if (!msg || typeof msg !== "object") return;
    const requestId = typeof msg.requestId === "number" ? msg.requestId : -1;
    const type = typeof msg.type === "string" ? msg.type : "";

    if (
      type === "cancelled" ||
      type === "result" ||
      type === "cutoutResult" ||
      type === "modelPrefetched" ||
      type === "cacheCleared" ||
      type === "segmentEncoded" ||
      type === "segmentDecoded" ||
      type === "segmentEmbeddingCleared" ||
      type === "error"
    ) {
      if (this.pendingCancelIds.has(requestId)) {
        this.acknowledgeCancelledRequest(requestId);
        return;
      }
    }

    const active = this.activeRequest;
    if (!active || requestId !== active.requestId) return;

    if (type === "cancelled") {
      this.activeRequest = null;
      active.cleanupExternalSignal();
      active.reject(active.createAbortError("Request cancelled."));
      return;
    }

    if (type === "error") {
      const detail = typeof msg.message === "string" ? msg.message : "Worker execution failed.";
      const rawCode = typeof msg.code === "string" ? msg.code : "";
      this.activeRequest = null;
      active.cleanupExternalSignal();
      if (rawCode === "download_timeout" || rawCode === "timeout") {
        // A timed-out download or ONNX session.create/run may still be wedged in the worker.
        this.terminateWorker();
      }
      active.reject(
        new WorkerInferenceError({
          message: detail,
          code: parseErrorCode(rawCode),
          operation: parseOperation(msg.operation),
          modelKey: parseModelKey(msg.modelKey),
          engine: parseEngine(msg.engine)
        })
      );
      return;
    }

    const terminalResult = active.onMessage(msg);
    if (terminalResult !== undefined) {
      this.activeRequest = null;
      active.cleanupExternalSignal();
      active.resolve(terminalResult);
    }
  }

  private sendCooperativeCancel(requestId: number): void {
    if (!this.worker) return;
    this.pendingCancelIds.add(requestId);
    try {
      this.worker.postMessage({ type: "cancel", requestId });
    } catch {
      this.terminateWorker();
      return;
    }

    this.clearCancelGraceTimer();
    this.cancelGraceTimer = setTimeout(() => {
      this.cancelGraceTimer = null;
      if (this.pendingCancelIds.size === 0) return;
      this.handleWorkerFatalError("Worker did not acknowledge cancellation in time and was reset.");
    }, this.cancelGraceMs);
  }

  /**
   * Cancels the currently active request, immediately aborting its AbortController
   * and rejecting its Promise, then requesting cooperative cancellation from the worker.
   */
  cancel(reason?: string): boolean {
    const active = this.activeRequest;
    if (!active) return false;
    this.activeRequest = null;
    active.cleanupExternalSignal();
    active.controller.abort();
    active.reject(active.createAbortError(reason));
    this.sendCooperativeCancel(active.requestId);
    return true;
  }

  /**
   * Runs a request against the worker. If another request is already active,
   * it is cooperatively cancelled and rejected before posting the new request.
   */
  run<TResult>(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    callbacks: WorkerRequestCallbacks<TResult>
  ): Promise<TResult> {
    const createAbortError = callbacks.createAbortError ?? ((reason?: string) => new RequestCancelledError(reason));

    if (callbacks.signal?.aborted) {
      return Promise.reject(createAbortError("Request cancelled."));
    }

    if (this.activeRequest) {
      this.cancel("Superseded by a new request.");
    }

    return new Promise<TResult>((resolve, reject) => {
      const requestId = ++this.nextRequestId;
      const controller = new AbortController();

      const onExternalAbort = () => {
        if (this.activeRequest?.requestId !== requestId) return;
        this.cancel("Request cancelled.");
      };

      const cleanupExternalSignal = () => {
        callbacks.signal?.removeEventListener("abort", onExternalAbort);
      };

      callbacks.signal?.addEventListener("abort", onExternalAbort, { once: true });

      const active: ActiveRequest = {
        requestId,
        controller,
        resolve: resolve as (value: unknown) => void,
        reject,
        createAbortError,
        onMessage: callbacks.onMessage ?? (() => undefined),
        cleanupExternalSignal
      };

      this.activeRequest = active;

      try {
        const worker = this.ensureWorker();
        worker.postMessage({ ...payload, requestId }, transfer);
      } catch (err) {
        if (this.activeRequest?.requestId === requestId) {
          this.activeRequest = null;
          cleanupExternalSignal();
        }
        this.terminateWorker();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * Sends a fire-and-forget notification to an already-running worker without
   * spawning a new worker or interrupting an active request.
   */
  postNotification(payload: Record<string, unknown>): void {
    if (!this.worker) return;
    try {
      this.worker.postMessage({ ...payload, requestId: 0 });
    } catch {
      // Ignore notification errors on closed workers.
    }
  }

  /**
   * Aborts any active request, clears all timers, and terminates the worker.
   * Intended for component unmount cleanup.
   */
  dispose(): void {
    const active = this.activeRequest;
    if (active) {
      this.activeRequest = null;
      active.cleanupExternalSignal();
      active.controller.abort();
      active.reject(active.createAbortError("Component unmounted."));
    }
    this.terminateWorker();
  }
}
