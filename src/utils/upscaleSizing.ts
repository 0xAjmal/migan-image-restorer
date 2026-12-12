export const MAX_OUTPUT_PIXELS = 64_000_000; // ~256 MB RGBA cap for upscaled outputs

export type UpscaleScale = 2 | 4;

export interface UpscalePlanInput {
  sourceWidth: number;
  sourceHeight: number;
  scale: UpscaleScale;
  customWidth?: number | null;
}

export interface UpscalePlan {
  sourceWidth: number;
  sourceHeight: number;
  scale: UpscaleScale;
  modelOutWidth: number;
  modelOutHeight: number;
  modelOutPixels: number;
  modelOutMegapixels: number;
  targetWidth: number;
  targetHeight: number;
  targetPixels: number;
  targetMegapixels: number;
  effectiveScale: number;
  isCustomTarget: boolean;
  needsDownscale: boolean;
  exceedsLimit: boolean;
  canFallbackTo2x: boolean;
}

export function getUpscaleScale(mode: string): UpscaleScale | null {
  if (mode === "span2x") return 2;
  if (mode === "span4x") return 4;
  return null;
}

export function parseCustomUpscaleWidth(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return parsed;
}

export function computeUpscalePlan(input: UpscalePlanInput): UpscalePlan {
  const sourceWidth = Math.max(1, Math.round(input.sourceWidth));
  const sourceHeight = Math.max(1, Math.round(input.sourceHeight));
  const { scale } = input;

  const modelOutWidth = sourceWidth * scale;
  const modelOutHeight = sourceHeight * scale;
  const modelOutPixels = modelOutWidth * modelOutHeight;
  const modelOutMegapixels = modelOutPixels / 1_000_000;

  const hasCustomWidth =
    input.customWidth !== undefined &&
    input.customWidth !== null &&
    Number.isFinite(input.customWidth);

  let targetWidth = modelOutWidth;
  let targetHeight = modelOutHeight;
  if (hasCustomWidth) {
    targetWidth = Math.min(modelOutWidth, Math.max(1, Math.round(input.customWidth!)));
    targetHeight = Math.min(
      modelOutHeight,
      Math.max(1, Math.round((targetWidth * sourceHeight) / sourceWidth))
    );
  }

  const targetPixels = targetWidth * targetHeight;
  const targetMegapixels = targetPixels / 1_000_000;
  const effectiveScale = targetWidth / sourceWidth;
  const needsDownscale = targetWidth < modelOutWidth || targetHeight < modelOutHeight;
  const exceedsLimit = modelOutPixels > MAX_OUTPUT_PIXELS;
  const canFallbackTo2x = scale > 2 && sourceWidth * 2 * (sourceHeight * 2) <= MAX_OUTPUT_PIXELS;

  return {
    sourceWidth,
    sourceHeight,
    scale,
    modelOutWidth,
    modelOutHeight,
    modelOutPixels,
    modelOutMegapixels,
    targetWidth,
    targetHeight,
    targetPixels,
    targetMegapixels,
    effectiveScale,
    isCustomTarget: hasCustomWidth,
    needsDownscale,
    exceedsLimit,
    canFallbackTo2x
  };
}

export function formatUpscaleLimitError(plan: UpscalePlan): string {
  const limitMp = (MAX_OUTPUT_PIXELS / 1_000_000).toFixed(0);
  const hint = plan.canFallbackTo2x
    ? "Crop the image first or switch to 2×."
    : "Crop the image first to reduce its dimensions.";
  return `Upscaled output (${plan.modelOutWidth.toLocaleString()} × ${plan.modelOutHeight.toLocaleString()} = ${plan.modelOutMegapixels.toFixed(1)} MP) exceeds the ${limitMp} MP browser memory guard. ${hint}`;
}
