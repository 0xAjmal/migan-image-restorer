import type { MaskWorkerRequest, MaskWorkerResponse } from "./maskWorker";

export type MaskWorkerRpcRequest = Extract<MaskWorkerRequest, { requestId: number }>;
export type MaskWorkerSourceRequest = Extract<MaskWorkerRpcRequest, { imageVersion: number }>;
export type MaskWorkerPatchResult = Extract<MaskWorkerResponse, { type: "patchResult" }>;
export type MaskWorkerMorphResult = Extract<MaskWorkerResponse, { type: "morphResult" }>;

export type MaskWorkerSuccessResponse<TRequest extends MaskWorkerRpcRequest> =
  TRequest extends { type: "morph" } ? MaskWorkerMorphResult : MaskWorkerPatchResult;

export interface MaskWorkerTarget {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  postMessage(message: MaskWorkerRequest, transfer: Transferable[]): void;
  postMessage(message: MaskWorkerRequest): void;
}

export class MaskWorkerRequestError extends Error {
  readonly code?: "IMAGE_VERSION_MISMATCH";

  constructor(message: string, code?: "IMAGE_VERSION_MISMATCH") {
    super(message);
    this.name = "MaskWorkerRequestError";
    this.code = code;
  }
}

export interface SendMaskWorkerRequestOptions {
  transfer?: Transferable[];
  onWorkerError?: () => void;
}

export function sendMaskWorkerRequest<TRequest extends MaskWorkerRpcRequest>(
  worker: MaskWorkerTarget,
  request: TRequest,
  options?: SendMaskWorkerRequestOptions
): Promise<MaskWorkerSuccessResponse<TRequest>> {
  const expectedType = request.type === "morph" ? "morphResult" : "patchResult";

  return new Promise<MaskWorkerSuccessResponse<TRequest>>((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    };

    const onMessage = (event: MessageEvent) => {
      const msg = event.data as MaskWorkerResponse | null | undefined;
      if (!msg || msg.requestId !== request.requestId) return;
      cleanup();
      if (msg.type === expectedType) {
        resolve(msg as MaskWorkerSuccessResponse<TRequest>);
      } else if (msg.type === "error") {
        reject(new MaskWorkerRequestError(msg.message, msg.code));
      } else {
        reject(new Error(`Unexpected mask worker response type: ${String((msg as { type?: unknown }).type)}`));
      }
    };

    const onError = (err: ErrorEvent) => {
      cleanup();
      options?.onWorkerError?.();
      reject(new Error(err.message || "Mask worker failed."));
    };

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);

    try {
      if (options?.transfer !== undefined) {
        worker.postMessage(request, options.transfer);
      } else {
        worker.postMessage(request);
      }
    } catch (err) {
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export interface SendMaskWorkerSourceRequestOptions<TRequest extends MaskWorkerSourceRequest> {
  worker: MaskWorkerTarget;
  getCurrentImageVersion: () => number;
  syncSourceImage: (worker: MaskWorkerTarget, imageVersion: number) => void;
  onResetWorkerImageVersion: () => void;
  buildRequest: (imageVersion: number) => TRequest;
}

export async function sendMaskWorkerSourceRequest<TRequest extends MaskWorkerSourceRequest>(
  options: SendMaskWorkerSourceRequestOptions<TRequest>
): Promise<MaskWorkerPatchResult> {
  const { worker, getCurrentImageVersion, syncSourceImage, onResetWorkerImageVersion, buildRequest } = options;
  const imageVersion = getCurrentImageVersion();

  for (let attempt = 0; attempt < 2; attempt++) {
    syncSourceImage(worker, imageVersion);
    try {
      return await sendMaskWorkerRequest(worker, buildRequest(imageVersion), {
        onWorkerError: onResetWorkerImageVersion
      });
    } catch (err) {
      if (err instanceof MaskWorkerRequestError && err.code === "IMAGE_VERSION_MISMATCH") {
        onResetWorkerImageVersion();
        if (attempt === 0 && getCurrentImageVersion() === imageVersion) {
          continue;
        }
      }
      throw err;
    }
  }

  throw new Error("Mask worker failed.");
}
