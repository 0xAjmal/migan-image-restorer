export const APP_BRAND_NAME = "Kroma Studio";
export const APP_BRAND_UPPERCASE = "KROMA STUDIO";
export const APP_FOOTER_COPY =
  "Kroma Studio · Local browser processing. Models download once and cache on disk. Canvas export strips EXIF/ICC metadata.";

export type EnhanceModeKey =
  | "sharpen"
  | "sharpen_grain"
  | "lens_blur"
  | "colorize"
  | "denoise"
  | "face_restore"
  | "span2x"
  | "span4x";

export interface EnhanceModeCopyEntry {
  label: string;
  description: string;
}

export const ENHANCE_MODE_ORDER: readonly EnhanceModeKey[] = [
  "sharpen",
  "sharpen_grain",
  "lens_blur",
  "colorize",
  "denoise",
  "face_restore",
  "span2x",
  "span4x"
] as const;

export const ENHANCE_MODE_COPY: Record<EnhanceModeKey, EnhanceModeCopyEntry> = {
  sharpen: {
    label: "Sharpen",
    description: "Crispens fine edges and texture instantly without adding grain."
  },
  sharpen_grain: {
    label: "Sharpen + Film Grain",
    description: "Crispens detail and adds subtle film grain for a natural finish."
  },
  lens_blur: {
    label: "Lens Blur (Depth)",
    description: "Click the photo to set focus and apply progressive depth-of-field bokeh."
  },
  colorize: {
    label: "AI Colorize (1×)",
    description: "Colorizes monochrome photos locally using native luminance."
  },
  denoise: {
    label: "AI Denoise (1×)",
    description: "Removes sensor noise and compression artifacts at original size."
  },
  face_restore: {
    label: "AI Face Restore (1×)",
    description: "Detects and restores blurry faces locally at original size."
  },
  span2x: {
    label: "2× AI Upscale",
    description: "Doubles image resolution with sharp, clean detail."
  },
  span4x: {
    label: "4× AI Upscale",
    description: "Quadruples image resolution for high-detail enlargements."
  }
};

export function getEnhanceModeLabel(mode: EnhanceModeKey): string {
  return ENHANCE_MODE_COPY[mode].label;
}

export function getEnhanceModeDescription(mode: EnhanceModeKey): string {
  return ENHANCE_MODE_COPY[mode].description;
}

export const BATCH_CUTOUT_SUMMARY = "Automatic background removal";

export const RUNTIME_COPY = {
  triggerLabel: "Engine & Models",
  triggerTitle: "Configure processing engine, max processing size, and locally cached AI models",
  sectionTitle: "Runtime settings",
  engineLabel: "Processing engine",
  engineGpu: "GPU (Recommended)",
  engineGpuUnavailable: "GPU (Unavailable)",
  engineCpu: "CPU (Compatibility)",
  maxSizeLabel: "Max processing size",
  maxSizeTitle: "Caps the maximum image dimension processed in a single pass",
  storageFooter: "Stored locally in browser",
  technicalDetailsToggle: "Technical details",
  cacheKeyLabel: "Cache key"
} as const;

export const GENERATE_COPY = {
  canvasHeaderTitle: "GENERATE · 512×512",
  canvasHeaderOnDevice: "On-device",
  emptyStateTitle: "On-device Image Generator",
  emptyStateDescriptionDefault:
    "Describe a scene to generate 512×512 images privately in your browser. Models download once and stay cached locally.",
  emptyStateDescriptionBackup:
    "Describe a scene to generate 512×512 images privately in your browser using the alternate local model. Models download once and stay cached locally.",
  modelDefaultName: "Fast Local Model",
  modelDefaultOption: "Fast Local Model (Default · ~314 MB)",
  modelBackupName: "Alternate Local Model",
  modelBackupOption: "Alternate Local Model (Backup · ~727 MB)",
  firstRunDownloadDefault: "First run downloads ~314 MB and caches locally.",
  firstRunDownloadBackup: "First run downloads ~727 MB and caches locally.",
  unrecognizedWordsPrefix: "Some words are not recognized by this model:",
  runtimePrefix: "Processing locally",
  runtimeGpu: "GPU",
  runtimeCpu: "CPU",
  unloadModelTitle: "Release loaded generator model from memory without clearing history",
  workerErrorFallback: "Image generation encountered an error.",
  progress: {
    preparingModel: "Preparing model...",
    downloadingModel: "Downloading model files...",
    understandingPrompt: "Understanding prompt...",
    generatingImage: "Generating image...",
    finishingImage: "Finishing image...",
    switchingToCpu: "Switching to CPU for compatibility..."
  }
} as const;

export function formatGenerateRuntimeStatus(engine: "webgpu" | "wasm"): string {
  const hardware = engine === "webgpu" ? GENERATE_COPY.runtimeGpu : GENERATE_COPY.runtimeCpu;
  return `${GENERATE_COPY.runtimePrefix} · ${hardware}`;
}

export const ERROR_ACTION_COPY = {
  switchToCpuAndRetry: "Switch to CPU mode & Retry",
  use1024LimitAndRetry: "Use 1024px limit & Retry",
  clearCacheAndRetry: "Clear cache & Retry",
  retry: "Retry",
  technicalDetails: "Technical details"
} as const;

export function formatRestoreFailureMessage(): string {
  return "Processing failed. Try switching to CPU mode if graphics memory ran out, or use a lower max processing size.";
}
