import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_GIF_DIMENSION,
  computeAnimatedDimensions,
  computeRevealSplitPct,
  exportAnimatedReveal,
  extensionForAnimatedFormat,
  formatTimecode,
  getDefaultAnimatedFormat,
  probeAnimatedFormatCapabilities,
  type AnimatedFormatCapabilities
} from "./animatedRevealExport";

describe("probeAnimatedFormatCapabilities", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("falls back to GIF with clear explanation when MediaRecorder is unavailable", () => {
    vi.stubGlobal("MediaRecorder", undefined);
    const caps = probeAnimatedFormatCapabilities();
    expect(caps.hasMediaRecorder).toBe(false);
    expect(caps.webm.supported).toBe(false);
    expect(caps.mp4.supported).toBe(false);
    expect(caps.gif.supported).toBe(true);
    expect(caps.videoUnavailableReason).toContain("MediaRecorder");
    expect(getDefaultAnimatedFormat(caps)).toBe("image/gif");
  });

  it("probes WebM and MP4 codecs via MediaRecorder.isTypeSupported", () => {
    vi.stubGlobal("HTMLCanvasElement", {
      prototype: { captureStream: vi.fn() }
    });
    vi.stubGlobal("MediaRecorder", {
      isTypeSupported: vi.fn((mime: string) => mime === "video/webm;codecs=vp9" || mime === "video/mp4;codecs=h264")
    });

    const caps = probeAnimatedFormatCapabilities();
    expect(caps.hasMediaRecorder).toBe(true);
    expect(caps.hasCaptureStream).toBe(true);
    expect(caps.webm.supported).toBe(true);
    expect(caps.webm.mimeType).toBe("video/webm;codecs=vp9");
    expect(caps.mp4.supported).toBe(true);
    expect(caps.mp4.mimeType).toBe("video/mp4;codecs=h264");
    expect(caps.gif.supported).toBe(true);
    expect(caps.videoUnavailableReason).toBeNull();
    expect(getDefaultAnimatedFormat(caps)).toBe("video/webm");
  });

  it("selects MP4 as default when WebM is unsupported but MP4 is supported", () => {
    vi.stubGlobal("HTMLCanvasElement", {
      prototype: { captureStream: vi.fn() }
    });
    vi.stubGlobal("MediaRecorder", {
      isTypeSupported: vi.fn((mime: string) => mime === "video/mp4")
    });

    const caps = probeAnimatedFormatCapabilities();
    expect(caps.webm.supported).toBe(false);
    expect(caps.mp4.supported).toBe(true);
    expect(getDefaultAnimatedFormat(caps)).toBe("video/mp4");
  });
});

describe("computeAnimatedDimensions", () => {
  it("preserves aspect ratio with even dimensions for video presets", () => {
    const dims = computeAnimatedDimensions(2160, 1885, "1080p", "video/webm");
    expect(dims.width).toBe(1080);
    expect(dims.height % 2).toBe(0);
    expect(dims.height).toBeCloseTo(942, -1);
  });

  it("caps GIF output to MAX_GIF_DIMENSION (720px) even if a larger preset is passed", () => {
    const dims = computeAnimatedDimensions(3840, 2160, "1080p", "image/gif");
    expect(Math.max(dims.width, dims.height)).toBeLessThanOrEqual(MAX_GIF_DIMENSION);
    expect(dims.width).toBe(720);
    expect(dims.height).toBe(404);
  });

  it("does not upscale images smaller than the target preset", () => {
    const dims = computeAnimatedDimensions(500, 300, "1080p", "video/webm");
    expect(dims).toEqual({ width: 500, height: 300 });
  });
});

describe("computeRevealSplitPct", () => {
  it("sweeps left-to-right from 0% to 100% with 50% at midpoint and end holds", () => {
    expect(computeRevealSplitPct(0, "left-to-right", 3, 0.5)).toBe(0);
    expect(computeRevealSplitPct(0.1, "left-to-right", 3, 0.5)).toBe(0);
    expect(computeRevealSplitPct(0.5, "left-to-right", 3, 0.5)).toBeCloseTo(50, 5);
    expect(computeRevealSplitPct(0.9, "left-to-right", 3, 0.5)).toBe(100);
    expect(computeRevealSplitPct(1, "left-to-right", 3, 0.5)).toBe(100);
  });

  it("sweeps right-to-left from 100% to 0% with 50% at midpoint", () => {
    expect(computeRevealSplitPct(0, "right-to-left", 3, 0.5)).toBe(100);
    expect(computeRevealSplitPct(0.5, "right-to-left", 3, 0.5)).toBeCloseTo(50, 5);
    expect(computeRevealSplitPct(1, "right-to-left", 3, 0.5)).toBe(0);
  });

  it("sweeps back-and-forth from 0% to 100% and back to 0%", () => {
    expect(computeRevealSplitPct(0, "back-and-forth", 3, 0.5)).toBe(0);
    expect(computeRevealSplitPct(0.5, "back-and-forth", 3, 0.5)).toBe(100);
    expect(computeRevealSplitPct(1, "back-and-forth", 3, 0.5)).toBe(0);
  });
});

describe("formatTimecode & extensionForAnimatedFormat", () => {
  it("formats seconds as m:ss.t", () => {
    expect(formatTimecode(0)).toBe("0:00.0");
    expect(formatTimecode(1.5)).toBe("0:01.5");
    expect(formatTimecode(3)).toBe("0:03.0");
    expect(formatTimecode(62.4)).toBe("1:02.4");
  });

  it("returns expected extensions", () => {
    expect(extensionForAnimatedFormat("video/webm")).toBe("webm");
    expect(extensionForAnimatedFormat("video/mp4")).toBe("mp4");
    expect(extensionForAnimatedFormat("image/gif")).toBe("gif");
  });
});

describe("exportAnimatedReveal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function makeMockCanvas(width: number, height: number) {
    const ctx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textBaseline: "",
      textAlign: "",
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "",
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      fillText: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      measureText: vi.fn((t: string) => ({ width: t.length * 8 })),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4)
      }))
    };

    const trackStop = vi.fn();
    const canvas = {
      width,
      height,
      getContext: vi.fn(() => ctx),
      captureStream: vi.fn(() => ({
        getTracks: () => [{ stop: trackStop }]
      }))
    };
    return { canvas: canvas as unknown as HTMLCanvasElement, ctx, trackStop };
  }

  it("aborts an in-progress GIF worker export cleanly and releases temporary canvas", async () => {
    const temp = makeMockCanvas(0, 0);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => temp.canvas)
    });

    const terminate = vi.fn();
    const postMessage = vi.fn();
    class MockWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      terminate = terminate;
      postMessage = (msg: { type: string; index?: number }) => {
        postMessage(msg);
        if (msg.type === "init") {
          queueMicrotask(() => this.onmessage?.({ data: { type: "ready" } } as MessageEvent));
        } else if (msg.type === "frame" && msg.index === 0) {
          queueMicrotask(() => this.onmessage?.({ data: { type: "frameAck", index: 0 } } as MessageEvent));
        }
        // Frame 1 intentionally stays pending so abort triggers mid-encode
      };
    }
    vi.stubGlobal("Worker", MockWorker);

    const before = { width: 320, height: 240 } as HTMLCanvasElement;
    const after = { width: 320, height: 240 } as HTMLCanvasElement;
    const controller = new AbortController();

    const progressEvents: number[] = [];
    const promise = exportAnimatedReveal({
      beforeCanvas: before,
      afterCanvas: after,
      options: {
        format: "image/gif",
        direction: "left-to-right",
        durationSec: 2,
        holdEndSec: 0.5,
        resolution: "480p",
        fps: 15,
        showLabels: true
      },
      signal: controller.signal,
      onProgress: p => {
        progressEvents.push(p.currentFrame);
        if (p.currentFrame === 1) {
          controller.abort();
        }
      }
    });

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(progressEvents).toEqual([1]);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(temp.canvas.width).toBe(0);
    expect(temp.canvas.height).toBe(0);
  });

  it("exports WebM video via MediaRecorder and releases temporary canvas and stream tracks", async () => {
    const temp = makeMockCanvas(0, 0);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => temp.canvas)
    });

    class MockMediaRecorder {
      state: "inactive" | "recording" = "inactive";
      mimeType: string;
      ondataavailable: ((e: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(_stream: MediaStream, opts?: { mimeType?: string }) {
        this.mimeType = opts?.mimeType ?? "video/webm";
      }
      start() {
        this.state = "recording";
      }
      stop() {
        if (this.state === "inactive") return;
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType }) } as BlobEvent);
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", MockMediaRecorder);

    const caps: AnimatedFormatCapabilities = {
      webm: { supported: true, mimeType: "video/webm;codecs=vp9", label: "WebM (VP9)", shortLabel: "WebM" },
      mp4: { supported: false, mimeType: null, label: "MP4 (H.264)", shortLabel: "MP4" },
      gif: { supported: true, mimeType: "image/gif", label: "GIF (Animated)", shortLabel: "GIF" },
      hasMediaRecorder: true,
      hasCaptureStream: true,
      videoUnavailableReason: null
    };

    const before = { width: 400, height: 300 } as HTMLCanvasElement;
    const after = { width: 400, height: 300 } as HTMLCanvasElement;

    vi.useFakeTimers();
    const promise = exportAnimatedReveal({
      beforeCanvas: before,
      afterCanvas: after,
      options: {
        format: "video/webm",
        direction: "left-to-right",
        durationSec: 2,
        holdEndSec: 0.5,
        resolution: "480p",
        fps: 15,
        showLabels: true
      },
      capabilities: caps
    });

    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.width).toBe(400);
    expect(result.height).toBe(300);
    expect(result.extension).toBe("webm");
    expect(result.blob.size).toBe(4);
    expect(temp.trackStop).toHaveBeenCalled();
    expect(temp.canvas.width).toBe(0);
    expect(temp.canvas.height).toBe(0);
  });
});
