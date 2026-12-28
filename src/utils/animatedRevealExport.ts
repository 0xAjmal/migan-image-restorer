import {
  renderSplitComparisonFrame,
  releaseCanvas,
  type ComparisonAlignMode
} from "./comparisonExport";
import { startGifWorkerSession } from "../worker/gifEncoderClient";

export type AnimatedRevealFormat = "video/webm" | "video/mp4" | "image/gif";
export type SweepDirection = "left-to-right" | "right-to-left" | "back-and-forth";
export type AnimatedDurationSec = 2 | 3 | 5;
export type AnimatedHoldSec = 0 | 0.5 | 1;
export type AnimatedResolutionPreset = "original" | "1080p" | "720p" | "480p";
export type AnimatedFrameRate = 15 | 24 | 30;

export const ANIMATED_DURATIONS: ReadonlyArray<AnimatedDurationSec> = [2, 3, 5];
export const ANIMATED_HOLD_OPTIONS: ReadonlyArray<AnimatedHoldSec> = [0, 0.5, 1];
export const ANIMATED_FRAME_RATES: ReadonlyArray<AnimatedFrameRate> = [15, 24, 30];

export const MAX_VIDEO_DIMENSION = 1920;
export const MAX_GIF_DIMENSION = 720;
export const DEFAULT_GIF_FPS: AnimatedFrameRate = 15;
export const DEFAULT_VIDEO_FPS: AnimatedFrameRate = 30;

export interface AnimatedFormatSupport {
  supported: boolean;
  mimeType: string | null;
  label: string;
  shortLabel: string;
}

export interface AnimatedFormatCapabilities {
  webm: AnimatedFormatSupport;
  mp4: AnimatedFormatSupport;
  gif: AnimatedFormatSupport;
  hasMediaRecorder: boolean;
  hasCaptureStream: boolean;
  videoUnavailableReason: string | null;
}

export interface AnimatedRevealOptions {
  format: AnimatedRevealFormat;
  direction: SweepDirection;
  durationSec: AnimatedDurationSec;
  holdEndSec: AnimatedHoldSec;
  resolution: AnimatedResolutionPreset;
  fps: AnimatedFrameRate;
  showLabels: boolean;
  beforeLabel?: string;
  afterLabel?: string;
  bgColor?: string;
  alignMode?: ComparisonAlignMode;
}

export interface AnimatedRevealProgress {
  phase: "capturing" | "encoding" | "finalizing";
  currentFrame: number;
  totalFrames: number;
  progress: number; // 0..1
}

export interface AnimatedRevealResult {
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
  extension: string;
}

const WEBM_CANDIDATES: ReadonlyArray<{ mimeType: string; label: string }> = [
  { mimeType: "video/webm;codecs=vp9", label: "WebM (VP9)" },
  { mimeType: "video/webm;codecs=vp8", label: "WebM (VP8)" },
  { mimeType: "video/webm", label: "WebM" }
];

const MP4_CANDIDATES: ReadonlyArray<{ mimeType: string; label: string }> = [
  { mimeType: "video/mp4;codecs=avc1.42E01E", label: "MP4 (H.264)" },
  { mimeType: "video/mp4;codecs=h264", label: "MP4 (H.264)" },
  { mimeType: "video/mp4", label: "MP4" }
];

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

export function extensionForAnimatedFormat(format: AnimatedRevealFormat): string {
  if (format === "video/webm") return "webm";
  if (format === "video/mp4") return "mp4";
  return "gif";
}

export function probeAnimatedFormatCapabilities(): AnimatedFormatCapabilities {
  const hasMediaRecorder = typeof MediaRecorder !== "undefined";
  const hasCaptureStream =
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function";

  const canRecord = hasMediaRecorder && hasCaptureStream;
  const isSupported = (mime: string): boolean => {
    if (!canRecord) return false;
    if (typeof MediaRecorder.isTypeSupported !== "function") {
      return mime === "video/webm";
    }
    try {
      return MediaRecorder.isTypeSupported(mime);
    } catch {
      return false;
    }
  };

  let webm: AnimatedFormatSupport = {
    supported: false,
    mimeType: null,
    label: "WebM (VP9)",
    shortLabel: "WebM"
  };
  for (const candidate of WEBM_CANDIDATES) {
    if (isSupported(candidate.mimeType)) {
      webm = {
        supported: true,
        mimeType: candidate.mimeType,
        label: candidate.label,
        shortLabel: "WebM"
      };
      break;
    }
  }

  let mp4: AnimatedFormatSupport = {
    supported: false,
    mimeType: null,
    label: "MP4 (H.264)",
    shortLabel: "MP4"
  };
  for (const candidate of MP4_CANDIDATES) {
    if (isSupported(candidate.mimeType)) {
      mp4 = {
        supported: true,
        mimeType: candidate.mimeType,
        label: candidate.label,
        shortLabel: "MP4"
      };
      break;
    }
  }

  const gif: AnimatedFormatSupport = {
    supported: true,
    mimeType: "image/gif",
    label: "GIF (Animated)",
    shortLabel: "GIF"
  };

  let videoUnavailableReason: string | null = null;
  if (!hasMediaRecorder) {
    videoUnavailableReason =
      "Video export (WebM / MP4) is unavailable because this browser does not support MediaRecorder. Animated GIF export is ready to use.";
  } else if (!hasCaptureStream) {
    videoUnavailableReason =
      "Video export (WebM / MP4) is unavailable because this browser does not support canvas stream capture. Animated GIF export is ready to use.";
  } else if (!webm.supported && !mp4.supported) {
    videoUnavailableReason =
      "No supported WebM or MP4 video codecs were detected in this browser. Animated GIF export is ready to use.";
  }

  return {
    webm,
    mp4,
    gif,
    hasMediaRecorder,
    hasCaptureStream,
    videoUnavailableReason
  };
}

export function getDefaultAnimatedFormat(capabilities: AnimatedFormatCapabilities): AnimatedRevealFormat {
  if (capabilities.webm.supported) return "video/webm";
  if (capabilities.mp4.supported) return "video/mp4";
  return "image/gif";
}

function toEvenDimension(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded % 2 === 0 ? rounded : Math.max(2, rounded - 1);
}

/**
 * Computes aspect-preserving even output dimensions for animated reveal exports.
 * Enforces `MAX_GIF_DIMENSION` (720px longest side) when exporting GIFs to bound memory and encoding time.
 */
export function computeAnimatedDimensions(
  sourceWidth: number,
  sourceHeight: number,
  resolution: AnimatedResolutionPreset,
  format: AnimatedRevealFormat
): { width: number; height: number } {
  const baseW = Math.max(2, Math.round(sourceWidth));
  const baseH = Math.max(2, Math.round(sourceHeight));

  let maxLongSide: number;
  if (resolution === "480p") {
    maxLongSide = 480;
  } else if (resolution === "720p") {
    maxLongSide = 720;
  } else if (resolution === "1080p") {
    maxLongSide = 1080;
  } else {
    maxLongSide = MAX_VIDEO_DIMENSION;
  }

  if (format === "image/gif") {
    maxLongSide = Math.min(maxLongSide, MAX_GIF_DIMENSION);
  }

  const longest = Math.max(baseW, baseH);
  const scale = longest > maxLongSide ? maxLongSide / longest : 1;

  return {
    width: toEvenDimension(baseW * scale),
    height: toEvenDimension(baseH * scale)
  };
}

function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * Computes the split divider percentage in [0, 100] for a normalized timeline progress [0, 1].
 * - `left-to-right`: sweeps 0% -> 100% with end holds (50% at t = 0.5)
 * - `right-to-left`: sweeps 100% -> 0% with end holds (50% at t = 0.5)
 * - `back-and-forth`: sweeps 0% -> 100% -> 0% smoothly with end holds
 */
export function computeRevealSplitPct(
  progress: number,
  direction: SweepDirection,
  durationSec: number,
  holdEndSec: number
): number {
  const p = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0.5;
  const totalSec = Math.max(0.5, durationSec);
  const clampedHold = Math.max(0, Math.min(holdEndSec, totalSec * 0.4));
  const holdFrac = clampedHold / totalSec;

  if (direction === "left-to-right") {
    if (p <= holdFrac) return 0;
    if (p >= 1 - holdFrac) return 100;
    const sweepSpan = Math.max(1e-6, 1 - holdFrac * 2);
    return easeInOutCubic((p - holdFrac) / sweepSpan) * 100;
  }

  if (direction === "right-to-left") {
    if (p <= holdFrac) return 100;
    if (p >= 1 - holdFrac) return 0;
    const sweepSpan = Math.max(1e-6, 1 - holdFrac * 2);
    return (1 - easeInOutCubic((p - holdFrac) / sweepSpan)) * 100;
  }

  // back-and-forth: hold at 0 (half), sweep 0->100, hold at 100, sweep 100->0, hold at 0 (half)
  const edgeHold = holdFrac * 0.5;
  const midHold = holdFrac;
  const activeSpan = Math.max(1e-6, 1 - edgeHold * 2 - midHold);
  const legSpan = activeSpan / 2;

  const t1 = edgeHold;
  const t2 = t1 + legSpan;
  const t3 = t2 + midHold;
  const t4 = t3 + legSpan;

  if (p <= t1) return 0;
  if (p < t2) return easeInOutCubic((p - t1) / legSpan) * 100;
  if (p <= t3) return 100;
  if (p < t4) return (1 - easeInOutCubic((p - t3) / legSpan)) * 100;
  return 0;
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  const wholeSecs = Math.floor(secs);
  const tenths = Math.floor((secs - wholeSecs) * 10 + 1e-6);
  const secStr = String(wholeSecs).padStart(2, "0");
  return `${mins}:${secStr}.${tenths}`;
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function exportAnimatedVideo(
  beforeCanvas: HTMLCanvasElement,
  afterCanvas: HTMLCanvasElement,
  options: AnimatedRevealOptions,
  mimeType: string,
  dims: { width: number; height: number },
  onProgress?: (progress: AnimatedRevealProgress) => void,
  signal?: AbortSignal
): Promise<AnimatedRevealResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const canvas = document.createElement("canvas");
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    releaseCanvas(canvas);
    throw new Error("Could not create 2D canvas context for video export.");
  }

  const totalFrames = Math.max(2, Math.round(options.durationSec * options.fps));
  const frameIntervalMs = 1000 / options.fps;
  const bgColor = options.bgColor ?? "#0f1419";

  // Draw initial frame before starting captureStream
  renderSplitComparisonFrame(ctx, beforeCanvas, afterCanvas, dims.width, dims.height, {
    splitPct: computeRevealSplitPct(0, options.direction, options.durationSec, options.holdEndSec),
    showLabels: options.showLabels,
    beforeLabel: options.beforeLabel,
    afterLabel: options.afterLabel,
    bgColor,
    alignMode: options.alignMode
  });

  const stream = canvas.captureStream(options.fps);
  const chunks: Blob[] = [];
  const videoBitsPerSecond = Math.min(
    12_000_000,
    Math.max(2_500_000, Math.round(dims.width * dims.height * options.fps * 0.14))
  );

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond
    });
  } catch {
    recorder = new MediaRecorder(stream);
  }

  const stopTracks = () => {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  };

  let stopResolve: (() => void) | null = null;
  let stopReject: ((err: unknown) => void) | null = null;
  const stoppedPromise = new Promise<void>((resolve, reject) => {
    stopResolve = resolve;
    stopReject = reject;
  });

  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };
  recorder.onstop = () => {
    stopResolve?.();
  };
  recorder.onerror = () => {
    stopReject?.(new Error("MediaRecorder encountered an encoding error."));
  };

  const onAbort = () => {
    try {
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
    } catch {
      // ignore
    }
    stopTracks();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    recorder.start(Math.max(100, Math.round(frameIntervalMs * 4)));

    const startTime = performance.now();
    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const normalizedProgress = totalFrames > 1 ? frameIdx / (totalFrames - 1) : 1;
      const splitPct = computeRevealSplitPct(
        normalizedProgress,
        options.direction,
        options.durationSec,
        options.holdEndSec
      );
      renderSplitComparisonFrame(ctx, beforeCanvas, afterCanvas, dims.width, dims.height, {
        splitPct,
        showLabels: options.showLabels,
        beforeLabel: options.beforeLabel,
        afterLabel: options.afterLabel,
        bgColor,
        alignMode: options.alignMode
      });

      onProgress?.({
        phase: "capturing",
        currentFrame: frameIdx + 1,
        totalFrames,
        progress: (frameIdx + 1) / totalFrames
      });

      if (frameIdx < totalFrames - 1) {
        const targetTime = startTime + (frameIdx + 1) * frameIntervalMs;
        const delay = targetTime - performance.now();
        await waitMs(Math.max(1, delay), signal);
      }
    }

    if (signal?.aborted) {
      throw createAbortError();
    }

    onProgress?.({
      phase: "finalizing",
      currentFrame: totalFrames,
      totalFrames,
      progress: 1
    });

    if (recorder.state !== "inactive") {
      recorder.stop();
    }
    await stoppedPromise;

    if (signal?.aborted) {
      throw createAbortError();
    }

    const blobType = recorder.mimeType || mimeType;
    const blob = new Blob(chunks, { type: blobType });
    return {
      blob,
      width: dims.width,
      height: dims.height,
      mimeType: blobType,
      extension: extensionForAnimatedFormat(options.format)
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      if (recorder.state !== "inactive") {
        recorder.stop();
      }
    } catch {
      // ignore
    }
    stopTracks();
    releaseCanvas(canvas);
  }
}

async function exportAnimatedGif(
  beforeCanvas: HTMLCanvasElement,
  afterCanvas: HTMLCanvasElement,
  options: AnimatedRevealOptions,
  dims: { width: number; height: number },
  onProgress?: (progress: AnimatedRevealProgress) => void,
  signal?: AbortSignal
): Promise<AnimatedRevealResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const canvas = document.createElement("canvas");
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    releaseCanvas(canvas);
    throw new Error("Could not create 2D canvas context for GIF export.");
  }

  const totalFrames = Math.max(2, Math.round(options.durationSec * options.fps));
  const delayCs = Math.max(2, Math.round(100 / options.fps));
  const bgColor = options.bgColor ?? "#0f1419";

  const captureFrameBuffer = (splitPct: number): ArrayBuffer => {
    renderSplitComparisonFrame(ctx, beforeCanvas, afterCanvas, dims.width, dims.height, {
      splitPct,
      showLabels: options.showLabels,
      beforeLabel: options.beforeLabel,
      afterLabel: options.afterLabel,
      bgColor,
      alignMode: options.alignMode
    });
    const imageData = ctx.getImageData(0, 0, dims.width, dims.height);
    // Copy into a standalone ArrayBuffer safe for transfer
    return imageData.data.buffer.slice(
      imageData.data.byteOffset,
      imageData.data.byteOffset + imageData.data.byteLength
    );
  };

  let session: Awaited<ReturnType<typeof startGifWorkerSession>> | null = null;
  try {
    // Sample before (100%), split (50%), and after (0%) frames to build an optimal shared 256-color palette
    const sampleFrames = [
      captureFrameBuffer(100),
      captureFrameBuffer(50),
      captureFrameBuffer(0)
    ];

    if (signal?.aborted) {
      throw createAbortError();
    }

    session = await startGifWorkerSession({
      width: dims.width,
      height: dims.height,
      sampleFrames,
      loopCount: 0,
      signal
    });

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const normalizedProgress = totalFrames > 1 ? frameIdx / (totalFrames - 1) : 1;
      const splitPct = computeRevealSplitPct(
        normalizedProgress,
        options.direction,
        options.durationSec,
        options.holdEndSec
      );
      const rgbaBuffer = captureFrameBuffer(splitPct);
      await session.addFrame(frameIdx, rgbaBuffer, delayCs);

      onProgress?.({
        phase: "encoding",
        currentFrame: frameIdx + 1,
        totalFrames,
        progress: (frameIdx + 1) / totalFrames
      });
    }

    onProgress?.({
      phase: "finalizing",
      currentFrame: totalFrames,
      totalFrames,
      progress: 1
    });

    const blob = await session.finish();
    session = null;
    return {
      blob,
      width: dims.width,
      height: dims.height,
      mimeType: "image/gif",
      extension: "gif"
    };
  } finally {
    session?.dispose();
    releaseCanvas(canvas);
  }
}

export async function exportAnimatedReveal(params: {
  beforeCanvas: HTMLCanvasElement;
  afterCanvas: HTMLCanvasElement;
  options: AnimatedRevealOptions;
  capabilities?: AnimatedFormatCapabilities;
  onProgress?: (progress: AnimatedRevealProgress) => void;
  signal?: AbortSignal;
}): Promise<AnimatedRevealResult> {
  const { beforeCanvas, afterCanvas, options, onProgress, signal } = params;
  const capabilities = params.capabilities ?? probeAnimatedFormatCapabilities();
  const dims = computeAnimatedDimensions(
    afterCanvas.width,
    afterCanvas.height,
    options.resolution,
    options.format
  );

  if (options.format === "image/gif") {
    return exportAnimatedGif(beforeCanvas, afterCanvas, options, dims, onProgress, signal);
  }

  const support = options.format === "video/webm" ? capabilities.webm : capabilities.mp4;
  if (!support.supported || !support.mimeType) {
    throw new Error(
      capabilities.videoUnavailableReason ??
        `${support.shortLabel} export is not supported in this browser. Try Animated GIF instead.`
    );
  }

  return exportAnimatedVideo(
    beforeCanvas,
    afterCanvas,
    options,
    support.mimeType,
    dims,
    onProgress,
    signal
  );
}
