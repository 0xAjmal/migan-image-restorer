import { describe, expect, it } from "vitest";
import {
  APP_BRAND_NAME,
  APP_BRAND_UPPERCASE,
  APP_FOOTER_COPY,
  BATCH_CUTOUT_SUMMARY,
  ENHANCE_MODE_COPY,
  ENHANCE_MODE_ORDER,
  ERROR_ACTION_COPY,
  GENERATE_COPY,
  formatGenerateRuntimeStatus,
  formatRestoreFailureMessage,
  getEnhanceModeDescription,
  getEnhanceModeLabel,
  RUNTIME_COPY
} from "./uiCopy";

const FORBIDDEN_DEFAULT_JARGON = [
  /MI-GAN/i,
  /\bSPAN\b/,
  /ClearReality/i,
  /\bORMBG\b/i,
  /\bWASM\b/i,
  /\bWebGPU\b/i,
  /ROI budget/i,
  /SHA-256/i,
  /migan-model-v2/i,
  /CPU, No Grain/i,
  /CPU, Non-AI/i,
  /MeanFlow/i,
  /FLAN-T5/i,
  /DiT\s*\(Q4\)/i,
  /\bBoPTW\b/i,
  /CFG-distilled/i,
  /LUT tokens/i,
  /Skipped OOV/i,
  /flat\/NaN/i,
  /MiniT2I/i,
  /Nitro-E/i,
  /DreamLite2/i,
  /Qwen/i,
  /TAEF2/i,
  /CFG-free/i,
  /\bGPTQ\b/i,
  /cfahlgren1\//i,
  /ajmalpy575\//i
];

describe("uiCopy centralized plain-language registry", () => {
  it("defines canonical Kroma Studio branding across brand constants and footer", () => {
    expect(APP_BRAND_NAME).toBe("Kroma Studio");
    expect(APP_BRAND_UPPERCASE).toBe("KROMA STUDIO");
    expect(APP_FOOTER_COPY).toContain("Kroma Studio");
    expect(APP_FOOTER_COPY).not.toMatch(/MI-GAN/i);
  });

  it("provides plain-language labels and one-line descriptions for all six Enhance modes", () => {
    expect(ENHANCE_MODE_ORDER).toEqual([
      "sharpen",
      "sharpen_grain",
      "lens_blur",
      "colorize",
      "denoise",
      "face_restore",
      "span2x",
      "span4x"
    ]);
    for (const mode of ENHANCE_MODE_ORDER) {
      const label = getEnhanceModeLabel(mode);
      const description = getEnhanceModeDescription(mode);
      expect(label.trim().length).toBeGreaterThan(0);
      expect(description.trim().length).toBeGreaterThan(10);
      expect(ENHANCE_MODE_COPY[mode]).toEqual({ label, description });
    }
    expect(getEnhanceModeLabel("span2x")).toBe("2× AI Upscale");
    expect(getEnhanceModeLabel("span4x")).toBe("4× AI Upscale");
  });

  it("uses plain-language runtime, batch cutout, and error recovery copy", () => {
    expect(BATCH_CUTOUT_SUMMARY).toBe("Automatic background removal");
    expect(RUNTIME_COPY.engineLabel).toBe("Processing engine");
    expect(RUNTIME_COPY.engineGpu).toBe("GPU (Recommended)");
    expect(RUNTIME_COPY.engineCpu).toBe("CPU (Compatibility)");
    expect(RUNTIME_COPY.maxSizeLabel).toBe("Max processing size");
    expect(RUNTIME_COPY.storageFooter).toBe("Stored locally in browser");
    expect(ERROR_ACTION_COPY.switchToCpuAndRetry).toBe("Switch to CPU mode & Retry");
    expect(ERROR_ACTION_COPY.use1024LimitAndRetry).toBe("Use 1024px limit & Retry");
  });

  it("uses plain-language Generate workspace copy and runtime status formatting", () => {
    expect(GENERATE_COPY.canvasHeaderTitle).toBe("GENERATE · 512×512");
    expect(GENERATE_COPY.emptyStateTitle).toBe("On-device Image Generator");
    expect(GENERATE_COPY.modelDefaultOption).toBe("Fast Local Model (Default · ~314 MB)");
    expect(GENERATE_COPY.modelBackupOption).toBe("Alternate Local Model (Backup · ~727 MB)");
    expect(GENERATE_COPY.firstRunDownloadBackup).toBe(
      "First run downloads ~727 MB and caches locally."
    );
    expect(GENERATE_COPY.unrecognizedWordsPrefix).toBe(
      "Some words are not recognized by this model:"
    );
    expect(formatGenerateRuntimeStatus("webgpu")).toBe("Processing locally · GPU");
    expect(formatGenerateRuntimeStatus("wasm")).toBe("Processing locally · CPU");
    expect(GENERATE_COPY.progress.preparingModel).toBe("Preparing model...");
    expect(GENERATE_COPY.progress.understandingPrompt).toBe("Understanding prompt...");
    expect(GENERATE_COPY.progress.generatingImage).toBe("Generating image...");
    expect(GENERATE_COPY.progress.finishingImage).toBe("Finishing image...");
    expect(GENERATE_COPY.progress.switchingToCpu).toBe("Switching to CPU for compatibility...");
  });

  it("excludes legacy branding and ML/runtime jargon from all default visible copy", () => {
    const generateVisibleStrings = Object.values(GENERATE_COPY).flatMap(value =>
      typeof value === "string" ? [value] : Object.values(value)
    );
    const visibleStrings: string[] = [
      APP_BRAND_NAME,
      APP_BRAND_UPPERCASE,
      APP_FOOTER_COPY,
      BATCH_CUTOUT_SUMMARY,
      formatRestoreFailureMessage(),
      formatGenerateRuntimeStatus("webgpu"),
      formatGenerateRuntimeStatus("wasm"),
      ...Object.values(RUNTIME_COPY),
      ...Object.values(ERROR_ACTION_COPY),
      ...generateVisibleStrings,
      ...ENHANCE_MODE_ORDER.flatMap(mode => [
        getEnhanceModeLabel(mode),
        getEnhanceModeDescription(mode)
      ])
    ];

    for (const text of visibleStrings) {
      for (const pattern of FORBIDDEN_DEFAULT_JARGON) {
        expect(text).not.toMatch(pattern);
      }
    }
  });
});
