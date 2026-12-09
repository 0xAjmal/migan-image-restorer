export type ErrorCategory = "network" | "integrity" | "webgpu_oom" | "validation" | "unknown";

export type RetryTask = "restore" | "enhance";

export interface ErrorFeedback {
  category: ErrorCategory;
  title: string;
  detail: string;
  retryTask?: RetryTask;
  highlightBrush?: boolean;
}

export interface CategorizedError extends Error {
  category?: ErrorCategory;
}

const NETWORK_PATTERN =
  /failed to fetch|networkerror|network request failed|err_internet_disconnected|load failed|http \d{3}|received html instead of onnx|timeout|timed out|offline|econnrefused|enotfound/i;

const INTEGRITY_PATTERN = /integrity check failed|sha-?256|checksum|hash mismatch/i;

const VALIDATION_PATTERN =
  /exceeds the \d+ mp|browser memory guard|paint a repair mask|supported image file|could not decode/i;

const WEBGPU_OOM_PATTERN =
  /out of memory|\boom\b|webgpu|gpu\s*device|device lost|createbuffer|maxbuffersize|buffer allocation|allocation failed|vram|rangeerror.*array buffer/i;

export function inferErrorCategory(err: unknown, explicitCategory?: ErrorCategory): ErrorCategory {
  if (explicitCategory) return explicitCategory;

  if (err && typeof err === "object" && "category" in err) {
    const candidate = (err as { category?: unknown }).category;
    if (
      candidate === "network" ||
      candidate === "integrity" ||
      candidate === "webgpu_oom" ||
      candidate === "validation" ||
      candidate === "unknown"
    ) {
      return candidate;
    }
  }

  const raw = err instanceof Error ? err.message : String(err ?? "");

  if (INTEGRITY_PATTERN.test(raw)) return "integrity";
  if (NETWORK_PATTERN.test(raw)) return "network";
  if (VALIDATION_PATTERN.test(raw)) return "validation";
  if (WEBGPU_OOM_PATTERN.test(raw)) return "webgpu_oom";

  return "unknown";
}

export function classifyWorkerError(
  err: unknown,
  retryTask: RetryTask,
  explicitCategory?: ErrorCategory
): ErrorFeedback {
  const category = inferErrorCategory(err, explicitCategory);

  switch (category) {
    case "network":
      return {
        category,
        title: "Model download failed",
        detail: "Check your connection and try again.",
        retryTask
      };
    case "integrity":
      return {
        category,
        title: "Model verification failed",
        detail: "The downloaded AI model file could not be verified. Try downloading it again.",
        retryTask
      };
    case "webgpu_oom":
      return {
        category,
        title: "GPU memory limit reached",
        detail: "Your graphics memory could not fit this task. Switch to WASM (CPU) or lower the ROI budget.",
        retryTask
      };
    case "validation":
      return {
        category,
        title: "Image size limit exceeded",
        detail: "This output is too large for browser memory. Crop the image first or choose a smaller scale.",
        retryTask: undefined
      };
    default:
      return {
        category: "unknown",
        title: retryTask === "enhance" ? "Enhancement failed" : "Restoration failed",
        detail: "Something went wrong while running this task. Try again or switch to WASM (CPU).",
        retryTask
      };
  }
}

export function createValidationFeedback(
  title: string,
  detail: string,
  options?: { highlightBrush?: boolean }
): ErrorFeedback {
  return {
    category: "validation",
    title,
    detail,
    highlightBrush: options?.highlightBrush
  };
}
