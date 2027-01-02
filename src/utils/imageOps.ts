import { computeInscribedRect } from "./perspective";
import { sampleLut3DTetrahedral, type LutReference } from "./lut3d";
import { getCachedLut3D } from "./lutStorage";

export type { LutReference };

export type ResizeMode = "fit" | "fill" | "stretch";
export type ExpandBgMode = "edge" | "solid";

export type ChannelKey = "rgb" | "r" | "g" | "b";

export interface ChannelLevels {
  inBlack: number; // 0..253
  gamma: number; // 0.1..9.99
  inWhite: number; // 2..255
  outBlack: number; // 0..255
  outWhite: number; // 0..255
}

export interface LevelsAdjustment {
  rgb: ChannelLevels;
  r: ChannelLevels;
  g: ChannelLevels;
  b: ChannelLevels;
}

export interface CurvePoint {
  x: number; // 0..255
  y: number; // 0..255
}

export interface CurvesAdjustment {
  rgb: CurvePoint[];
  r: CurvePoint[];
  g: CurvePoint[];
  b: CurvePoint[];
}

export type HslBandKey =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "aqua"
  | "blue"
  | "purple"
  | "magenta";

export const HSL_BAND_KEYS: readonly HslBandKey[] = [
  "red",
  "orange",
  "yellow",
  "green",
  "aqua",
  "blue",
  "purple",
  "magenta"
] as const;

export const HSL_BAND_CENTERS: Readonly<Record<HslBandKey, number>> = {
  red: 0,
  orange: 30,
  yellow: 60,
  green: 120,
  aqua: 180,
  blue: 240,
  purple: 280,
  magenta: 320
};

export interface HslBandAdjustment {
  h: number; // -100..100
  s: number; // -100..100
  l: number; // -100..100
}

export type HslAdjustment = Record<HslBandKey, HslBandAdjustment>;

export const DEFAULT_CHANNEL_LEVELS: Readonly<ChannelLevels> = {
  inBlack: 0,
  gamma: 1,
  inWhite: 255,
  outBlack: 0,
  outWhite: 255
};

export function createDefaultLevels(): LevelsAdjustment {
  return {
    rgb: { ...DEFAULT_CHANNEL_LEVELS },
    r: { ...DEFAULT_CHANNEL_LEVELS },
    g: { ...DEFAULT_CHANNEL_LEVELS },
    b: { ...DEFAULT_CHANNEL_LEVELS }
  };
}

export const DEFAULT_LEVELS: LevelsAdjustment = createDefaultLevels();

export function createDefaultCurvePoints(): CurvePoint[] {
  return [
    { x: 0, y: 0 },
    { x: 255, y: 255 }
  ];
}

export function createDefaultCurves(): CurvesAdjustment {
  return {
    rgb: createDefaultCurvePoints(),
    r: createDefaultCurvePoints(),
    g: createDefaultCurvePoints(),
    b: createDefaultCurvePoints()
  };
}

export const DEFAULT_CURVES: CurvesAdjustment = createDefaultCurves();

export const DEFAULT_HSL_BAND: Readonly<HslBandAdjustment> = { h: 0, s: 0, l: 0 };

export function createDefaultHsl(): HslAdjustment {
  return {
    red: { ...DEFAULT_HSL_BAND },
    orange: { ...DEFAULT_HSL_BAND },
    yellow: { ...DEFAULT_HSL_BAND },
    green: { ...DEFAULT_HSL_BAND },
    aqua: { ...DEFAULT_HSL_BAND },
    blue: { ...DEFAULT_HSL_BAND },
    purple: { ...DEFAULT_HSL_BAND },
    magenta: { ...DEFAULT_HSL_BAND }
  };
}

export const DEFAULT_HSL: HslAdjustment = createDefaultHsl();

export function isDefaultChannelLevels(ch?: ChannelLevels | null): boolean {
  if (!ch) return true;
  return (
    ch.inBlack === 0 &&
    Math.abs(ch.gamma - 1) < 1e-4 &&
    ch.inWhite === 255 &&
    ch.outBlack === 0 &&
    ch.outWhite === 255
  );
}

export function isDefaultLevels(levels?: LevelsAdjustment | null): boolean {
  if (!levels) return true;
  return (
    isDefaultChannelLevels(levels.rgb) &&
    isDefaultChannelLevels(levels.r) &&
    isDefaultChannelLevels(levels.g) &&
    isDefaultChannelLevels(levels.b)
  );
}

export function isDefaultCurvePoints(points?: CurvePoint[] | null): boolean {
  if (!points || points.length === 0) return true;
  if (points.length === 2) {
    return (
      points[0].x === 0 &&
      points[0].y === 0 &&
      points[1].x === 255 &&
      points[1].y === 255
    );
  }
  for (let i = 0; i < points.length; i++) {
    if (Math.abs(points[i].x - points[i].y) > 1e-4) return false;
  }
  return points[0].x === 0 && points[points.length - 1].x === 255;
}

export function isDefaultCurves(curves?: CurvesAdjustment | null): boolean {
  if (!curves) return true;
  return (
    isDefaultCurvePoints(curves.rgb) &&
    isDefaultCurvePoints(curves.r) &&
    isDefaultCurvePoints(curves.g) &&
    isDefaultCurvePoints(curves.b)
  );
}

export function isDefaultHsl(hsl?: HslAdjustment | null): boolean {
  if (!hsl) return true;
  for (const key of HSL_BAND_KEYS) {
    const band = hsl[key];
    if (band && (band.h !== 0 || band.s !== 0 || band.l !== 0)) {
      return false;
    }
  }
  return true;
}

export function isDefaultLut(lut?: LutReference): boolean {
  return !lut || !lut.id || lut.intensity <= 0;
}

export const DEFAULT_CLARITY_RADIUS = 16;
export const DEFAULT_DEHAZE_RADIUS = 12;

export interface AdjustmentValues {
  shadows: number; // -100..100
  highlights: number; // -100..100
  whites: number; // -100..100
  blacks: number; // -100..100
  vibrance: number; // -100..100
  clarity: number; // -100..100
  dehaze: number; // -100..100
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  exposure: number; // -100..100
  temperature: number; // -100..100
  tint: number; // -100..100
  grayscale: boolean;
  vignette: number; // -100..100
  blur: number; // 0..20
  pixelate: number; // 1..40
  clarityRadius?: number; // optional proxy-scaled spatial radius (px)
  dehazeRadius?: number; // optional proxy-scaled spatial radius (px)
  levels?: LevelsAdjustment;
  curves?: CurvesAdjustment;
  hsl?: HslAdjustment;
  lut?: LutReference;
}

export const DEFAULT_ADJUSTMENTS: AdjustmentValues = {
  shadows: 0,
  highlights: 0,
  whites: 0,
  blacks: 0,
  vibrance: 0,
  clarity: 0,
  dehaze: 0,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  exposure: 0,
  temperature: 0,
  tint: 0,
  grayscale: false,
  vignette: 0,
  blur: 0,
  pixelate: 1
};

export type NumericAdjustmentKey =
  | "shadows"
  | "highlights"
  | "whites"
  | "blacks"
  | "vibrance"
  | "clarity"
  | "dehaze"
  | "brightness"
  | "contrast"
  | "saturation"
  | "exposure"
  | "temperature"
  | "tint"
  | "vignette"
  | "blur"
  | "pixelate";

export const NUMERIC_ADJUSTMENT_KEYS: readonly NumericAdjustmentKey[] = [
  "shadows",
  "highlights",
  "whites",
  "blacks",
  "vibrance",
  "clarity",
  "dehaze",
  "brightness",
  "contrast",
  "saturation",
  "exposure",
  "temperature",
  "tint",
  "vignette",
  "blur",
  "pixelate"
] as const;

export function getDefaultAdjustmentValue(key: NumericAdjustmentKey): number {
  return DEFAULT_ADJUSTMENTS[key];
}

export function countModifiedAdjustments(a: AdjustmentValues): number {
  let count = 0;
  if (a.shadows !== 0) count += 1;
  if (a.highlights !== 0) count += 1;
  if (a.whites !== 0) count += 1;
  if (a.blacks !== 0) count += 1;
  if (a.vibrance !== 0) count += 1;
  if (a.clarity !== 0) count += 1;
  if (a.dehaze !== 0) count += 1;
  if (a.brightness !== 0) count += 1;
  if (a.contrast !== 0) count += 1;
  if (a.saturation !== 0) count += 1;
  if (a.exposure !== 0) count += 1;
  if (a.temperature !== 0) count += 1;
  if (a.tint !== 0) count += 1;
  if (a.grayscale) count += 1;
  if (a.vignette !== 0) count += 1;
  if (a.blur !== 0) count += 1;
  if (a.pixelate !== 1) count += 1;
  if (!isDefaultLut(a.lut)) count += 1;
  return count;
}

export function isDefaultAdjustments(a: AdjustmentValues): boolean {
  return (
    a.shadows === 0 &&
    a.highlights === 0 &&
    a.whites === 0 &&
    a.blacks === 0 &&
    a.vibrance === 0 &&
    a.clarity === 0 &&
    a.dehaze === 0 &&
    a.brightness === 0 &&
    a.contrast === 0 &&
    a.saturation === 0 &&
    a.exposure === 0 &&
    a.temperature === 0 &&
    a.tint === 0 &&
    !a.grayscale &&
    a.vignette === 0 &&
    a.blur === 0 &&
    a.pixelate === 1 &&
    isDefaultLevels(a.levels) &&
    isDefaultCurves(a.curves) &&
    isDefaultHsl(a.hsl) &&
    isDefaultLut(a.lut)
  );
}

export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  totalPixels: number;
  maxCount: number;
  shadowClipped: boolean;
  highlightClipped: boolean;
  shadowClipPct: number;
  highlightClipPct: number;
}

export function computeHistogram(rgba: Uint8ClampedArray): HistogramData {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);

  let totalPixels = 0;
  let shadowClipCount = 0;
  let highlightClipCount = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    const rv = rgba[i];
    const gv = rgba[i + 1];
    const bv = rgba[i + 2];
    const lv = Math.min(255, Math.max(0, Math.round(0.299 * rv + 0.587 * gv + 0.114 * bv)));
    r[rv] += 1;
    g[gv] += 1;
    b[bv] += 1;
    luma[lv] += 1;
    totalPixels += 1;
    if (rv === 0 || gv === 0 || bv === 0) shadowClipCount += 1;
    if (rv === 255 || gv === 255 || bv === 255) highlightClipCount += 1;
  }

  let maxCount = 0;
  for (let i = 0; i < 256; i++) {
    if (r[i] > maxCount) maxCount = r[i];
    if (g[i] > maxCount) maxCount = g[i];
    if (b[i] > maxCount) maxCount = b[i];
    if (luma[i] > maxCount) maxCount = luma[i];
  }

  const shadowClipPct = totalPixels > 0 ? (shadowClipCount / totalPixels) * 100 : 0;
  const highlightClipPct = totalPixels > 0 ? (highlightClipCount / totalPixels) * 100 : 0;

  return {
    r,
    g,
    b,
    luma,
    totalPixels,
    maxCount,
    shadowClipped: shadowClipPct >= 0.5,
    highlightClipped: highlightClipPct >= 0.5,
    shadowClipPct,
    highlightClipPct
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const hex = (v: number) => clampByte(v).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function computeWhiteBalanceFromSample(
  r: number,
  g: number,
  b: number
): { temperature: number; tint: number } {
  const clampSlider = (v: number) => Math.max(-100, Math.min(100, Math.round(v)));
  const temperature = clampSlider((b - r) / 1.4);
  const tint = clampSlider((g - (r + b) / 2) / 0.6);
  return { temperature, tint };
}

function histogramPercentile(bins: Uint32Array, total: number, pct: number): number {
  if (total <= 0) return 0;
  const target = total * Math.max(0, Math.min(1, pct));
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += bins[i];
    if (acc >= target) return i;
  }
  return 255;
}

function trimmedChannelMean(bins: Uint32Array, total: number, lowPct = 0.01, highPct = 0.99): number {
  if (total <= 0) return 128;
  const lo = histogramPercentile(bins, total, lowPct);
  const hi = histogramPercentile(bins, total, highPct);
  let sum = 0;
  let count = 0;
  for (let i = lo; i <= hi; i++) {
    sum += i * bins[i];
    count += bins[i];
  }
  return count > 0 ? sum / count : 128;
}

export function computeAutoWhiteBalance(hist: HistogramData): { temperature: number; tint: number } {
  if (!hist || hist.totalPixels === 0) {
    return { temperature: 0, tint: 0 };
  }
  const meanR = trimmedChannelMean(hist.r, hist.totalPixels, 0.02, 0.98);
  const meanG = trimmedChannelMean(hist.g, hist.totalPixels, 0.02, 0.98);
  const meanB = trimmedChannelMean(hist.b, hist.totalPixels, 0.02, 0.98);
  const raw = computeWhiteBalanceFromSample(meanR, meanG, meanB);
  const clamp = (v: number) => Math.max(-55, Math.min(55, Math.round(v)));
  return {
    temperature: clamp(raw.temperature),
    tint: clamp(raw.tint)
  };
}

export function computeAutoTone(hist: HistogramData): {
  levels: LevelsAdjustment;
  temperature: number;
  tint: number;
} {
  const levels = createDefaultLevels();
  if (!hist || hist.totalPixels === 0) {
    return { levels, temperature: 0, tint: 0 };
  }

  const low = histogramPercentile(hist.luma, hist.totalPixels, 0.005);
  const high = histogramPercentile(hist.luma, hist.totalPixels, 0.995);
  const median = histogramPercentile(hist.luma, hist.totalPixels, 0.5);

  const inBlack = Math.max(0, Math.min(250, low));
  const inWhite = Math.max(inBlack + 2, Math.min(255, high));

  // Compute gentle midtone gamma toward neutral 0.5 if tonal range is non-degenerate
  const span = Math.max(1, inWhite - inBlack);
  const normMedian = Math.max(0.08, Math.min(0.92, (median - inBlack) / span));
  // Solve normMedian^(1/gamma) = 0.5  =>  gamma = ln(normMedian) / ln(0.5), damped 50%
  const rawGamma = Math.log(normMedian) / Math.log(0.5);
  const dampedGamma = 1 + (rawGamma - 1) * 0.5;
  const gamma = Math.max(0.75, Math.min(1.35, Math.round(dampedGamma * 100) / 100));

  levels.rgb = {
    inBlack,
    gamma,
    inWhite,
    outBlack: 0,
    outWhite: 255
  };

  const wb = computeAutoWhiteBalance(hist);
  return {
    levels,
    temperature: wb.temperature,
    tint: wb.tint
  };
}

export interface TextOverlayOptions {
  text: string;
  xPct: number;
  yPct: number;
  fontSize: number;
  fontFamily: string;
  color: string;
  strokeColor: string;
  align: CanvasTextAlign;
  opacity?: number;
}

export function resizeCanvas(
  src: HTMLCanvasElement,
  targetW: number,
  targetH: number,
  mode: ResizeMode,
  bgColor = "transparent"
): HTMLCanvasElement {
  const w = Math.max(1, Math.round(targetW));
  const h = Math.max(1, Math.round(targetH));
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d")!;

  if (bgColor !== "transparent") {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, w, h);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (mode === "stretch") {
    ctx.drawImage(src, 0, 0, w, h);
    return out;
  }

  const scale = mode === "fit" ? Math.min(w / src.width, h / src.height) : Math.max(w / src.width, h / src.height);
  const drawW = src.width * scale;
  const drawH = src.height * scale;
  const dx = (w - drawW) / 2;
  const dy = (h - drawH) / 2;
  ctx.drawImage(src, dx, dy, drawW, drawH);
  return out;
}

export interface RotateCanvasOptions {
  autoCrop?: boolean;
}

export function rotateCanvas(
  src: HTMLCanvasElement,
  angleDeg: number,
  options?: RotateCanvasOptions
): HTMLCanvasElement {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const norm = ((angleDeg % 360) + 360) % 360;

  let w: number;
  let h: number;
  if (norm === 90 || norm === 270) {
    w = src.height;
    h = src.width;
  } else if (norm === 0 || norm === 180) {
    w = src.width;
    h = src.height;
  } else if (options?.autoCrop) {
    const inscribed = computeInscribedRect(src.width, src.height, angleDeg);
    w = inscribed.w;
    h = inscribed.h;
  } else {
    w = Math.max(1, Math.round(src.width * cos + src.height * sin));
    h = Math.max(1, Math.round(src.width * sin + src.height * cos));
  }

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(w / 2, h / 2);
  ctx.rotate(rad);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

export function flipCanvas(src: HTMLCanvasElement, horizontal: boolean, vertical: boolean): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext("2d")!;
  ctx.translate(horizontal ? src.width : 0, vertical ? src.height : 0);
  ctx.scale(horizontal ? -1 : 1, vertical ? -1 : 1);
  ctx.drawImage(src, 0, 0);
  return out;
}

export const MAX_PREVIEW_PROXY_EDGE = 1280;

export interface ProxyDimensions {
  width: number;
  height: number;
  scale: number;
}

export interface PreviewAdjustmentContextOptions {
  createCanvas?: () => HTMLCanvasElement;
}

export interface PreviewAdjustmentContext {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly outputCanvas: HTMLCanvasElement | null;
  readonly outputBuffer: Uint8ClampedArray | null;
  readonly baseBuffer: Uint8ClampedArray | null;
  syncSource(src: HTMLCanvasElement, targetWidth: number, targetHeight: number): void;
  invalidateMask(): void;
  render(adj: AdjustmentValues, maskCanvas?: HTMLCanvasElement | null): HTMLCanvasElement | null;
  dispose(): void;
}

export function computePreviewProxyDimensions(
  nativeWidth: number,
  nativeHeight: number,
  viewportWidth?: number,
  viewportHeight?: number,
  devicePixelRatio = 1,
  maxEdge = MAX_PREVIEW_PROXY_EDGE
): ProxyDimensions {
  const nw = Math.max(1, Math.round(nativeWidth));
  const nh = Math.max(1, Math.round(nativeHeight));
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const cap = Math.max(1, Math.round(maxEdge));

  let scale = Math.min(1, cap / Math.max(nw, nh));
  if (
    viewportWidth !== undefined &&
    viewportHeight !== undefined &&
    Number.isFinite(viewportWidth) &&
    Number.isFinite(viewportHeight) &&
    viewportWidth > 0 &&
    viewportHeight > 0
  ) {
    const targetW = viewportWidth * dpr;
    const targetH = viewportHeight * dpr;
    scale = Math.min(scale, targetW / nw, targetH / nh);
  }

  const width = Math.max(1, Math.round(nw * scale));
  const height = Math.max(1, Math.round(nh * scale));
  return {
    width,
    height,
    scale: width / nw
  };
}

export function scaleAdjustmentsForProxy(adj: AdjustmentValues, scale: number): AdjustmentValues {
  const safeScale = Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : 1;
  if (safeScale >= 1) return adj;
  const scaled: AdjustmentValues = {
    ...adj,
    blur: adj.blur > 0 ? adj.blur * safeScale : 0,
    pixelate: adj.pixelate > 1 ? Math.max(1, adj.pixelate * safeScale) : 1
  };
  if (adj.clarity !== 0 || adj.clarityRadius !== undefined) {
    scaled.clarityRadius = Math.max(1, (adj.clarityRadius ?? DEFAULT_CLARITY_RADIUS) * safeScale);
  }
  if (adj.dehaze !== 0 || adj.dehazeRadius !== undefined) {
    scaled.dehazeRadius = Math.max(1, (adj.dehazeRadius ?? DEFAULT_DEHAZE_RADIUS) * safeScale);
  }
  return scaled;
}

// Reusable 256-entry tonal recovery lookup table to avoid per-tick allocations
const tonalDeltaLut = new Float32Array(256);

// Reusable 1D channel LUTs for Levels & Curves composition
const channelLutR = new Uint8Array(256);
const channelLutG = new Uint8Array(256);
const channelLutB = new Uint8Array(256);
const scratchLutA = new Uint8Array(256);
const scratchLutB = new Uint8Array(256);

// Reusable 360-entry 1-degree HSL hue-band delta tables
const hslHueDeltaLut = new Float32Array(360);
const hslSatDeltaLut = new Float32Array(360);
const hslLumDeltaLut = new Float32Array(360);

export function buildLevelsLut(ch: ChannelLevels, out?: Uint8Array): Uint8Array {
  const lut = out ?? new Uint8Array(256);
  const inBlack = Math.max(0, Math.min(253, ch.inBlack));
  const inWhite = Math.max(inBlack + 1, Math.min(255, ch.inWhite));
  const span = Math.max(1, inWhite - inBlack);
  const gamma = Math.max(0.1, Math.min(9.99, Number.isFinite(ch.gamma) ? ch.gamma : 1));
  const invGamma = 1 / gamma;
  const outBlack = Math.max(0, Math.min(255, ch.outBlack));
  const outWhite = Math.max(0, Math.min(255, ch.outWhite));
  const outSpan = outWhite - outBlack;

  for (let i = 0; i < 256; i++) {
    const t = i <= inBlack ? 0 : i >= inWhite ? 1 : (i - inBlack) / span;
    const curved = t === 0 ? 0 : t === 1 ? 1 : Math.pow(t, invGamma);
    const mapped = outBlack + curved * outSpan;
    lut[i] = mapped <= 0 ? 0 : mapped >= 255 ? 255 : Math.round(mapped);
  }
  return lut;
}

export function normalizeCurvePoints(points?: CurvePoint[] | null): CurvePoint[] {
  if (!points || points.length < 2) {
    return createDefaultCurvePoints();
  }
  const sorted = points
    .filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map(p => ({
      x: Math.max(0, Math.min(255, Math.round(p.x))),
      y: Math.max(0, Math.min(255, Math.round(p.y)))
    }))
    .sort((a, b) => a.x - b.x);

  const deduped: CurvePoint[] = [];
  for (const pt of sorted) {
    if (deduped.length > 0 && deduped[deduped.length - 1].x === pt.x) {
      deduped[deduped.length - 1] = pt;
    } else {
      deduped.push(pt);
    }
  }
  if (deduped.length < 2) {
    return createDefaultCurvePoints();
  }
  return deduped;
}

interface MonotoneSpline {
  xs: number[];
  ys: number[];
  ms: number[];
}

function buildMonotoneSpline(points: CurvePoint[]): MonotoneSpline {
  const pts = normalizeCurvePoints(points);
  const n = pts.length;
  const xs = new Array<number>(n);
  const ys = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    xs[i] = pts[i].x;
    ys[i] = pts[i].y;
  }

  const h = new Array<number>(n - 1);
  const delta = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-6, xs[i + 1] - xs[i]);
    delta[i] = (ys[i + 1] - ys[i]) / h[i];
  }

  // Fritsch-Carlson monotone cubic Hermite tangents
  const ms = new Array<number>(n);
  ms[0] = delta[0];
  ms[n - 1] = delta[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) {
      ms[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      ms[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }

  // Enforce monotonicity constraint (alpha^2 + beta^2 <= 9)
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(delta[i]) < 1e-8) {
      ms[i] = 0;
      ms[i + 1] = 0;
    } else {
      const alpha = ms[i] / delta[i];
      const beta = ms[i + 1] / delta[i];
      const sq = alpha * alpha + beta * beta;
      if (sq > 9) {
        const tau = 3 / Math.sqrt(sq);
        ms[i] = tau * alpha * delta[i];
        ms[i + 1] = tau * beta * delta[i];
      }
    }
  }

  return { xs, ys, ms };
}

function evalSpline(spline: MonotoneSpline, x: number): number {
  const { xs, ys, ms } = spline;
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }

  const dx = xs[lo + 1] - xs[lo];
  const t = (x - xs[lo]) / dx;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const y = h00 * ys[lo] + h10 * dx * ms[lo] + h01 * ys[lo + 1] + h11 * dx * ms[lo + 1];
  return Math.max(0, Math.min(255, y));
}

export function evaluateMonotoneCurve(points: CurvePoint[], x: number): number {
  const spline = buildMonotoneSpline(points);
  return evalSpline(spline, Math.max(0, Math.min(255, x)));
}

export function buildCurveLut(points: CurvePoint[], out?: Uint8Array): Uint8Array {
  const lut = out ?? new Uint8Array(256);
  if (isDefaultCurvePoints(points)) {
    for (let i = 0; i < 256; i++) lut[i] = i;
    return lut;
  }
  const spline = buildMonotoneSpline(points);
  for (let i = 0; i < 256; i++) {
    lut[i] = Math.round(evalSpline(spline, i));
  }
  return lut;
}

function composeChannelLut(
  target: Uint8Array,
  chKey: "r" | "g" | "b",
  levels?: LevelsAdjustment,
  curves?: CurvesAdjustment
): void {
  for (let i = 0; i < 256; i++) target[i] = i;

  if (levels) {
    const chLev = levels[chKey];
    if (!isDefaultChannelLevels(chLev)) {
      buildLevelsLut(chLev, scratchLutA);
      for (let i = 0; i < 256; i++) target[i] = scratchLutA[target[i]];
    }
    if (!isDefaultChannelLevels(levels.rgb)) {
      buildLevelsLut(levels.rgb, scratchLutB);
      for (let i = 0; i < 256; i++) target[i] = scratchLutB[target[i]];
    }
  }

  if (curves) {
    const chCurve = curves[chKey];
    if (!isDefaultCurvePoints(chCurve)) {
      buildCurveLut(chCurve, scratchLutA);
      for (let i = 0; i < 256; i++) target[i] = scratchLutA[target[i]];
    }
    if (!isDefaultCurvePoints(curves.rgb)) {
      buildCurveLut(curves.rgb, scratchLutB);
      for (let i = 0; i < 256; i++) target[i] = scratchLutB[target[i]];
    }
  }
}

const HSL_RING_CENTERS = HSL_BAND_KEYS.map(k => HSL_BAND_CENTERS[k]);

function populateHslDeltaLuts(hsl: HslAdjustment): void {
  const n = HSL_BAND_KEYS.length;
  for (let deg = 0; deg < 360; deg++) {
    // Find bracketing band centers around the 360° circle
    let prevIdx = n - 1;
    let nextIdx = 0;
    let prevCenter = HSL_RING_CENTERS[n - 1] - 360; // -40° for magenta
    let nextCenter = HSL_RING_CENTERS[0]; // 0° for red

    for (let i = 0; i < n; i++) {
      const c0 = HSL_RING_CENTERS[i];
      const c1 = i + 1 < n ? HSL_RING_CENTERS[i + 1] : HSL_RING_CENTERS[0] + 360;
      if (deg >= c0 && deg < c1) {
        prevIdx = i;
        nextIdx = (i + 1) % n;
        prevCenter = c0;
        nextCenter = c1;
        break;
      }
    }

    const span = Math.max(1, nextCenter - prevCenter);
    const t = (deg - prevCenter) / span;
    // Smooth raised-cosine weight eliminates hard hue banding
    const wNext = 0.5 - 0.5 * Math.cos(Math.PI * t);
    const wPrev = 1 - wNext;

    const prevBand = hsl[HSL_BAND_KEYS[prevIdx]] ?? DEFAULT_HSL_BAND;
    const nextBand = hsl[HSL_BAND_KEYS[nextIdx]] ?? DEFAULT_HSL_BAND;

    hslHueDeltaLut[deg] = (prevBand.h * wPrev + nextBand.h * wNext) * 0.3;
    hslSatDeltaLut[deg] = (prevBand.s * wPrev + nextBand.s * wNext) / 100;
    hslLumDeltaLut[deg] = (prevBand.l * wPrev + nextBand.l * wNext) / 100;
  }
}

function hueToRgbChannel(p: number, q: number, tIn: number): number {
  let t = tIn;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function populateTonalDeltaLut(
  shadows: number,
  highlights: number,
  whites: number,
  blacks: number
): void {
  const sAmt = (shadows / 100) * 85;
  const hAmt = (highlights / 100) * 85;
  const wAmt = (whites / 100) * 65;
  const bAmt = (blacks / 100) * 65;

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const inv = 1 - t;
    const inv2 = inv * inv;
    const wBlacks = inv2 * inv2; // smooth weight concentrated in deep blacks
    const wShadows = inv2 * (1 - 0.35 * wBlacks); // smooth weight across lower midtones & shadows
    const t2 = t * t;
    const wWhites = t2 * t2; // smooth weight concentrated in upper highlights / white point
    const wHighlights = t2 * (1 - 0.35 * wWhites); // smooth weight across upper midtones & highlights
    tonalDeltaLut[i] = sAmt * wShadows + bAmt * wBlacks + hAmt * wHighlights + wAmt * wWhites;
  }
}

interface ClaritySpatialMap {
  luma: Float32Array;
  blurredLuma: Float32Array;
}

interface DehazeSpatialMap {
  darkSmooth: Float32Array;
  atmR: number;
  atmG: number;
  atmB: number;
}

interface SpatialMapsInput {
  clarity?: ClaritySpatialMap | null;
  dehaze?: DehazeSpatialMap | null;
}

function boxBlurPassFloat32(
  src: Float32Array,
  dst: Float32Array,
  tmp: Float32Array,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(1, Math.round(radius));
  const invWin = 1 / (2 * r + 1);

  // Horizontal pass: src -> tmp
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let sum = src[rowOff] * (r + 1);
    for (let k = 1; k <= r; k++) {
      sum += src[rowOff + (k < w ? k : w - 1)];
    }
    for (let x = 0; x < w; x++) {
      tmp[rowOff + x] = sum * invWin;
      const removeX = x - r < 0 ? 0 : x - r;
      const addX = x + r + 1 >= w ? w - 1 : x + r + 1;
      sum += src[rowOff + addX] - src[rowOff + removeX];
    }
  }

  // Vertical pass: tmp -> dst
  for (let x = 0; x < w; x++) {
    let sum = tmp[x] * (r + 1);
    for (let k = 1; k <= r; k++) {
      const sy = k < h ? k : h - 1;
      sum += tmp[sy * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum * invWin;
      const removeY = y - r < 0 ? 0 : y - r;
      const addY = y + r + 1 >= h ? h - 1 : y + r + 1;
      sum += tmp[addY * w + x] - tmp[removeY * w + x];
    }
  }
}

function separableLowPassFloat32(
  src: Float32Array,
  dst: Float32Array,
  tmp: Float32Array,
  w: number,
  h: number,
  radius: number
): void {
  // Two-pass box blur approximates a smooth Gaussian low-pass filter in O(w * h)
  const passRadius = Math.max(1, Math.round(radius * 0.7));
  boxBlurPassFloat32(src, dst, tmp, w, h, passRadius);
  boxBlurPassFloat32(dst, dst, tmp, w, h, passRadius);
}

function minFilterFloat32(
  src: Float32Array,
  dst: Float32Array,
  tmp: Float32Array,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(1, Math.round(radius));
  const maxDim = Math.max(w, h) + 2 * r + 2;
  const idxDeque = new Int32Array(maxDim);
  const valDeque = new Float32Array(maxDim);

  // Horizontal sliding minimum: src -> tmp
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let head = 0;
    let tail = 0;
    const end = w - 1 + r;
    for (let j = -r; j <= end; j++) {
      const cx = j < 0 ? 0 : j >= w ? w - 1 : j;
      const val = src[rowOff + cx];
      while (tail > head && valDeque[tail - 1] >= val) {
        tail--;
      }
      idxDeque[tail] = j;
      valDeque[tail] = val;
      tail++;
      const outX = j - r;
      if (outX >= 0) {
        while (idxDeque[head] < outX - r) {
          head++;
        }
        tmp[rowOff + outX] = valDeque[head];
      }
    }
  }

  // Vertical sliding minimum: tmp -> dst
  for (let x = 0; x < w; x++) {
    let head = 0;
    let tail = 0;
    const end = h - 1 + r;
    for (let j = -r; j <= end; j++) {
      const cy = j < 0 ? 0 : j >= h ? h - 1 : j;
      const val = tmp[cy * w + x];
      while (tail > head && valDeque[tail - 1] >= val) {
        tail--;
      }
      idxDeque[tail] = j;
      valDeque[tail] = val;
      tail++;
      const outY = j - r;
      if (outY >= 0) {
        while (idxDeque[head] < outY - r) {
          head++;
        }
        dst[outY * w + x] = valDeque[head];
      }
    }
  }
}

function computeClaritySpatialMap(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
  block: number,
  reuseLuma?: Float32Array | null,
  reuseBlur?: Float32Array | null,
  reuseTmp?: Float32Array | null
): ClaritySpatialMap {
  const n = w * h;
  const luma = reuseLuma && reuseLuma.length === n ? reuseLuma : new Float32Array(n);
  const blurredLuma = reuseBlur && reuseBlur.length === n ? reuseBlur : new Float32Array(n);
  const tmp = reuseTmp && reuseTmp.length === n ? reuseTmp : new Float32Array(n);

  if (block > 1) {
    const halfBlock = Math.floor(block / 2);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(h - 1, Math.floor(y / block) * block + halfBlock);
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const sx = Math.min(w - 1, Math.floor(x / block) * block + halfBlock);
        const sIdx = (sy * w + sx) * 4;
        luma[rowOff + x] = 0.299 * srcRgba[sIdx] + 0.587 * srcRgba[sIdx + 1] + 0.114 * srcRgba[sIdx + 2];
      }
    }
  } else {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      luma[i] = 0.299 * srcRgba[p] + 0.587 * srcRgba[p + 1] + 0.114 * srcRgba[p + 2];
    }
  }

  separableLowPassFloat32(luma, blurredLuma, tmp, w, h, radius);
  return { luma, blurredLuma };
}

function computeDehazeSpatialMap(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
  block: number,
  reuseDarkSmooth?: Float32Array | null,
  reuseWorkA?: Float32Array | null,
  reuseWorkB?: Float32Array | null
): DehazeSpatialMap {
  const n = w * h;
  const minRgb = reuseWorkA && reuseWorkA.length === n ? reuseWorkA : new Float32Array(n);
  const darkRaw = reuseWorkB && reuseWorkB.length === n ? reuseWorkB : new Float32Array(n);
  const darkSmooth = reuseDarkSmooth && reuseDarkSmooth.length === n ? reuseDarkSmooth : new Float32Array(n);

  // Step 1: per-pixel min(R, G, B) normalized to [0, 1]
  if (block > 1) {
    const halfBlock = Math.floor(block / 2);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(h - 1, Math.floor(y / block) * block + halfBlock);
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const sx = Math.min(w - 1, Math.floor(x / block) * block + halfBlock);
        const sIdx = (sy * w + sx) * 4;
        const r = srcRgba[sIdx];
        const g = srcRgba[sIdx + 1];
        const b = srcRgba[sIdx + 2];
        minRgb[rowOff + x] = (r < g ? (r < b ? r : b) : g < b ? g : b) / 255;
      }
    }
  } else {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = srcRgba[p];
      const g = srcRgba[p + 1];
      const b = srcRgba[p + 2];
      minRgb[i] = (r < g ? (r < b ? r : b) : g < b ? g : b) / 255;
    }
  }

  // Step 2: dark channel via separable sliding-window minimum
  const patchRadius = Math.max(1, Math.round(radius * 0.5));
  minFilterFloat32(minRgb, darkRaw, darkSmooth, w, h, patchRadius);

  // Step 3: O(N) histogram-based atmospheric light estimation from top 0.1% dark-channel pixels
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const bin = Math.min(255, Math.max(0, (darkRaw[i] * 255 + 0.5) | 0));
    hist[bin]++;
  }
  const targetTopCount = Math.max(1, Math.ceil(n * 0.001));
  let accum = 0;
  let threshBin = 255;
  for (let b = 255; b >= 0; b--) {
    accum += hist[b];
    if (accum >= targetTopCount) {
      threshBin = b;
      break;
    }
  }
  const threshVal = threshBin / 255 - 1e-4;

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let topCount = 0;
  if (block > 1) {
    const halfBlock = Math.floor(block / 2);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(h - 1, Math.floor(y / block) * block + halfBlock);
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        if (darkRaw[rowOff + x] >= threshVal) {
          const sx = Math.min(w - 1, Math.floor(x / block) * block + halfBlock);
          const sIdx = (sy * w + sx) * 4;
          sumR += srcRgba[sIdx];
          sumG += srcRgba[sIdx + 1];
          sumB += srcRgba[sIdx + 2];
          topCount++;
        }
      }
    }
  } else {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (darkRaw[i] >= threshVal) {
        sumR += srcRgba[p];
        sumG += srcRgba[p + 1];
        sumB += srcRgba[p + 2];
        topCount++;
      }
    }
  }

  const atmR = topCount > 0 ? Math.max(1, sumR / topCount) : 255;
  const atmG = topCount > 0 ? Math.max(1, sumG / topCount) : 255;
  const atmB = topCount > 0 ? Math.max(1, sumB / topCount) : 255;

  // Step 4: normalized dark channel min_c(I_c / A_c) -> sliding min -> separable low-pass smoothing
  const invAtmR = 1 / atmR;
  const invAtmG = 1 / atmG;
  const invAtmB = 1 / atmB;
  if (block > 1) {
    const halfBlock = Math.floor(block / 2);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(h - 1, Math.floor(y / block) * block + halfBlock);
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const sx = Math.min(w - 1, Math.floor(x / block) * block + halfBlock);
        const sIdx = (sy * w + sx) * 4;
        const nr = srcRgba[sIdx] * invAtmR;
        const ng = srcRgba[sIdx + 1] * invAtmG;
        const nb = srcRgba[sIdx + 2] * invAtmB;
        const mn = nr < ng ? (nr < nb ? nr : nb) : ng < nb ? ng : nb;
        minRgb[rowOff + x] = mn > 1 ? 1 : mn;
      }
    }
  } else {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const nr = srcRgba[p] * invAtmR;
      const ng = srcRgba[p + 1] * invAtmG;
      const nb = srcRgba[p + 2] * invAtmB;
      const mn = nr < ng ? (nr < nb ? nr : nb) : ng < nb ? ng : nb;
      minRgb[i] = mn > 1 ? 1 : mn;
    }
  }

  minFilterFloat32(minRgb, darkRaw, darkSmooth, w, h, patchRadius);
  separableLowPassFloat32(darkRaw, darkSmooth, minRgb, w, h, radius);

  return { darkSmooth, atmR, atmG, atmB };
}

function applyPixelAdjustmentsInto<T extends Uint8ClampedArray>(
  srcRgba: Uint8ClampedArray,
  out: T,
  w: number,
  h: number,
  adj: AdjustmentValues,
  maskRgba?: Uint8ClampedArray,
  unadjustedRgba?: Uint8ClampedArray,
  spatialMaps?: SpatialMapsInput
): T {
  const origRgba = unadjustedRgba ?? srcRgba;
  const bright = (adj.brightness / 100) * 255;
  const expGain = Math.pow(2, adj.exposure / 50);
  const contrastFactor = adj.contrast === 0 ? 1 : (259 * (adj.contrast * 2.55 + 255)) / (255 * (259 - adj.contrast * 2.55));
  const satFactor = 1 + adj.saturation / 100;
  const vibNorm = adj.vibrance / 100;
  const clarityNorm = adj.clarity / 100;
  const dehazeNorm = adj.dehaze / 100;
  const tempShift = adj.temperature * 0.7;
  const tintShift = adj.tint * 0.6;
  const vigStrength = adj.vignette / 100;
  const block = Math.max(1, Math.round(adj.pixelate));
  const clarityMap = clarityNorm !== 0 ? (spatialMaps?.clarity ?? null) : null;
  const dehazeMap = dehazeNorm !== 0 ? (spatialMaps?.dehaze ?? null) : null;
  const clarityScale = clarityNorm > 0 ? clarityNorm * 1.25 : clarityNorm * 0.85;
  const dehazeOmega = dehazeNorm > 0 ? dehazeNorm * 0.85 : 0;
  const dehazeVeil = dehazeNorm < 0 ? -dehazeNorm * 0.65 : 0;
  const hasTonalRecovery =
    adj.shadows !== 0 || adj.highlights !== 0 || adj.whites !== 0 || adj.blacks !== 0;
  if (hasTonalRecovery) {
    populateTonalDeltaLut(adj.shadows, adj.highlights, adj.whites, adj.blacks);
  }

  const hasLevels = !isDefaultLevels(adj.levels);
  const hasCurves = !isDefaultCurves(adj.curves);
  const hasLut = hasLevels || hasCurves;
  if (hasLut) {
    composeChannelLut(channelLutR, "r", hasLevels ? adj.levels : undefined, hasCurves ? adj.curves : undefined);
    composeChannelLut(channelLutG, "g", hasLevels ? adj.levels : undefined, hasCurves ? adj.curves : undefined);
    composeChannelLut(channelLutB, "b", hasLevels ? adj.levels : undefined, hasCurves ? adj.curves : undefined);
  }

  const hasHsl = !adj.grayscale && !isDefaultHsl(adj.hsl);
  if (hasHsl && adj.hsl) {
    populateHslDeltaLuts(adj.hsl);
  }

  const lutRef = adj.lut;
  const activeLut3D = lutRef && lutRef.id && lutRef.intensity > 0 ? getCachedLut3D(lutRef.id) : null;
  const lutIntensity = activeLut3D && lutRef ? Math.max(0, Math.min(100, lutRef.intensity)) / 100 : 0;
  const lutSampleOut: [number, number, number] = [0, 0, 0];

  const cx = w / 2;
  const cy = h / 2;
  const maxDist = Math.hypot(cx, cy) || 1;

  for (let y = 0; y < h; y++) {
    const sy = block > 1 ? Math.min(h - 1, Math.floor(y / block) * block + Math.floor(block / 2)) : y;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const sx = block > 1 ? Math.min(w - 1, Math.floor(x / block) * block + Math.floor(block / 2)) : x;
      const pIdx = rowOff + x;
      const idx = pIdx * 4;
      const sIdx = (sy * w + sx) * 4;
      const maskAlpha = maskRgba ? 1 - maskRgba[idx] / 255 : 1;

      if (maskAlpha <= 0) {
        out[idx] = origRgba[idx];
        out[idx + 1] = origRgba[idx + 1];
        out[idx + 2] = origRgba[idx + 2];
        out[idx + 3] = origRgba[idx + 3];
        continue;
      }

      let sr = srcRgba[sIdx];
      let sg = srcRgba[sIdx + 1];
      let sb = srcRgba[sIdx + 2];

      if (dehazeMap) {
        const dSmooth = dehazeMap.darkSmooth[pIdx];
        if (dehazeOmega > 0) {
          const t = Math.max(0.2, 1 - dehazeOmega * dSmooth);
          const invT = 1 / t;
          sr = (sr - dehazeMap.atmR) * invT + dehazeMap.atmR;
          sg = (sg - dehazeMap.atmG) * invT + dehazeMap.atmG;
          sb = (sb - dehazeMap.atmB) * invT + dehazeMap.atmB;
        } else if (dehazeVeil > 0) {
          const alpha = dehazeVeil * (0.35 + 0.65 * dSmooth);
          const invAlpha = 1 - alpha;
          sr = sr * invAlpha + dehazeMap.atmR * alpha;
          sg = sg * invAlpha + dehazeMap.atmG * alpha;
          sb = sb * invAlpha + dehazeMap.atmB * alpha;
        }
      }

      let r = sr * expGain + bright + tempShift;
      let g = sg * expGain + bright - tintShift;
      let b = sb * expGain + bright - tempShift;

      if (hasTonalRecovery) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const lutIdx = lum <= 0 ? 0 : lum >= 255 ? 255 : (lum + 0.5) | 0;
        const delta = tonalDeltaLut[lutIdx];
        r += delta;
        g += delta;
        b += delta;
      }

      r = contrastFactor * (r - 128) + 128;
      g = contrastFactor * (g - 128) + 128;
      b = contrastFactor * (b - 128) + 128;

      if (clarityMap) {
        const lVal = clarityMap.luma[pIdx];
        const hp = lVal - clarityMap.blurredLuma[pIdx];
        const ln = lVal <= 0 ? 0 : lVal >= 255 ? 1 : lVal / 255;
        const bell = 4 * ln * (1 - ln);
        const midWeight = bell * (0.25 + 0.75 * bell);
        const deltaL = clarityScale * midWeight * hp;
        r += deltaL;
        g += deltaL;
        b += deltaL;
      }

      if (hasLut) {
        const ri = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
        const gi = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
        const bi = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;
        r = channelLutR[ri];
        g = channelLutG[gi];
        b = channelLutB[bi];
      }

      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      if (adj.grayscale) {
        r = g = b = gray;
      } else {
        if (adj.saturation !== 0) {
          r = gray + (r - gray) * satFactor;
          g = gray + (g - gray) * satFactor;
          b = gray + (b - gray) * satFactor;
        }
        if (vibNorm !== 0) {
          const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
          const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
          const denom = maxC > 255 ? maxC : 255;
          const sat = maxC > 0 ? Math.min(1, (maxC - minC) / denom) : 0;
          const vibFactor = 1 + vibNorm * (1 - sat);
          const vGray = 0.299 * r + 0.587 * g + 0.114 * b;
          r = vGray + (r - vGray) * vibFactor;
          g = vGray + (g - vGray) * vibFactor;
          b = vGray + (b - vGray) * vibFactor;
        }
        if (hasHsl) {
          const rn = r <= 0 ? 0 : r >= 255 ? 1 : r / 255;
          const gn = g <= 0 ? 0 : g >= 255 ? 1 : g / 255;
          const bn = b <= 0 ? 0 : b >= 255 ? 1 : b / 255;
          const maxN = rn > gn ? (rn > bn ? rn : bn) : gn > bn ? gn : bn;
          const minN = rn < gn ? (rn < bn ? rn : bn) : gn < bn ? gn : bn;
          const d = maxN - minN;
          if (d > 0.002) {
            const l = (maxN + minN) * 0.5;
            const s = l > 0.5 ? d / (2 - maxN - minN) : d / (maxN + minN);
            let hDeg = 0;
            if (maxN === rn) {
              hDeg = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
            } else if (maxN === gn) {
              hDeg = ((bn - rn) / d + 2) * 60;
            } else {
              hDeg = ((rn - gn) / d + 4) * 60;
            }
            const degIdx = ((Math.round(hDeg) % 360) + 360) % 360;
            const dh = hslHueDeltaLut[degIdx];
            const ds = hslSatDeltaLut[degIdx];
            const dl = hslLumDeltaLut[degIdx];
            if (dh !== 0 || ds !== 0 || dl !== 0) {
              const chromaMask = s < 0.2 ? s * 5 : 1;
              const hNext = (((hDeg + dh) % 360) + 360) % 360;
              const sNext = Math.max(
                0,
                Math.min(1, ds >= 0 ? s + (1 - s) * ds * 0.85 : s * (1 + ds))
              );
              const lWeight = 1 - Math.abs(2 * l - 1) * 0.5;
              const lNext = Math.max(0, Math.min(1, l + dl * 0.35 * chromaMask * lWeight));

              if (sNext <= 0.0001) {
                r = g = b = lNext * 255;
              } else {
                const q = lNext < 0.5 ? lNext * (1 + sNext) : lNext + sNext - lNext * sNext;
                const p = 2 * lNext - q;
                const hk = hNext / 360;
                r = hueToRgbChannel(p, q, hk + 1 / 3) * 255;
                g = hueToRgbChannel(p, q, hk) * 255;
                b = hueToRgbChannel(p, q, hk - 1 / 3) * 255;
              }
            }
          }
        }
      }

      if (activeLut3D && lutIntensity > 0) {
        const rn = r <= 0 ? 0 : r >= 255 ? 1 : r / 255;
        const gn = g <= 0 ? 0 : g >= 255 ? 1 : g / 255;
        const bn = b <= 0 ? 0 : b >= 255 ? 1 : b / 255;
        sampleLut3DTetrahedral(activeLut3D, rn, gn, bn, lutSampleOut);
        const lr = lutSampleOut[0] * 255;
        const lg = lutSampleOut[1] * 255;
        const lb = lutSampleOut[2] * 255;
        if (lutIntensity >= 1) {
          r = lr;
          g = lg;
          b = lb;
        } else {
          const inv = 1 - lutIntensity;
          r = r * inv + lr * lutIntensity;
          g = g * inv + lg * lutIntensity;
          b = b * inv + lb * lutIntensity;
        }
      }

      if (vigStrength !== 0) {
        const d = Math.hypot(x - cx, y - cy) / maxDist;
        const factor = Math.max(0, 1 - vigStrength * d * d * 0.9);
        r *= factor;
        g *= factor;
        b *= factor;
      }

      const nr = Math.max(0, Math.min(255, Math.round(r)));
      const ng = Math.max(0, Math.min(255, Math.round(g)));
      const nb = Math.max(0, Math.min(255, Math.round(b)));

      if (maskAlpha >= 1) {
        out[idx] = nr;
        out[idx + 1] = ng;
        out[idx + 2] = nb;
      } else {
        out[idx] = Math.round(origRgba[idx] * (1 - maskAlpha) + nr * maskAlpha);
        out[idx + 1] = Math.round(origRgba[idx + 1] * (1 - maskAlpha) + ng * maskAlpha);
        out[idx + 2] = Math.round(origRgba[idx + 2] * (1 - maskAlpha) + nb * maskAlpha);
      }
      out[idx + 3] = origRgba[idx + 3];
    }
  }
  return out;
}

export function applyPixelAdjustments(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  adj: AdjustmentValues,
  maskRgba?: Uint8ClampedArray,
  unadjustedRgba?: Uint8ClampedArray
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(srcRgba.length);
  let spatialMaps: SpatialMapsInput | undefined;
  if (adj.clarity !== 0 || adj.dehaze !== 0) {
    const block = Math.max(1, Math.round(adj.pixelate));
    const clarity =
      adj.clarity !== 0
        ? computeClaritySpatialMap(
            srcRgba,
            w,
            h,
            Math.max(1, Math.round(adj.clarityRadius ?? DEFAULT_CLARITY_RADIUS)),
            block
          )
        : null;
    const dehaze =
      adj.dehaze !== 0
        ? computeDehazeSpatialMap(
            srcRgba,
            w,
            h,
            Math.max(1, Math.round(adj.dehazeRadius ?? DEFAULT_DEHAZE_RADIUS)),
            block
          )
        : null;
    spatialMaps = { clarity, dehaze };
  }
  return applyPixelAdjustmentsInto(srcRgba, out, w, h, adj, maskRgba, unadjustedRgba, spatialMaps);
}

export function createPreviewAdjustmentContext(
  options: PreviewAdjustmentContextOptions = {}
): PreviewAdjustmentContext {
  const makeCanvas = options.createCanvas ?? (() => document.createElement("canvas"));

  let width = 0;
  let height = 0;
  let scale = 1;
  let lastSource: HTMLCanvasElement | null = null;

  let proxyCanvas: HTMLCanvasElement | null = null;
  let proxyCtx: CanvasRenderingContext2D | null = null;
  let workingCanvas: HTMLCanvasElement | null = null;
  let workingCtx: CanvasRenderingContext2D | null = null;
  let outputCanvas: HTMLCanvasElement | null = null;
  let outputCtx: CanvasRenderingContext2D | null = null;
  let maskProxyCanvas: HTMLCanvasElement | null = null;
  let maskProxyCtx: CanvasRenderingContext2D | null = null;

  let baseSrcData: ImageData | null = null;
  let blurredSrcData: ImageData | null = null;
  let cachedBlur = 0;
  let outputImageData: ImageData | null = null;
  let maskRgba: Uint8ClampedArray | null = null;
  let maskValid = false;
  let lastMaskCanvas: HTMLCanvasElement | null = null;

  // Cached spatial maps for Clarity and Dehaze per source image
  let cachedClarityMap: ClaritySpatialMap | null = null;
  let cachedClaritySrc: Uint8ClampedArray | null = null;
  let cachedClarityRadius = 0;
  let cachedClarityBlock = 0;
  let cachedDehazeMap: DehazeSpatialMap | null = null;
  let cachedDehazeSrc: Uint8ClampedArray | null = null;
  let cachedDehazeRadius = 0;
  let cachedDehazeBlock = 0;
  let spatialScratchA: Float32Array | null = null;
  let spatialScratchB: Float32Array | null = null;

  function invalidateSpatialMaps() {
    cachedClaritySrc = null;
    cachedClarityRadius = 0;
    cachedClarityBlock = 0;
    cachedDehazeSrc = null;
    cachedDehazeRadius = 0;
    cachedDehazeBlock = 0;
  }

  function ensureBuffers(nextW: number, nextH: number) {
    if (
      width === nextW &&
      height === nextH &&
      proxyCanvas &&
      proxyCtx &&
      workingCanvas &&
      workingCtx &&
      outputCanvas &&
      outputCtx &&
      outputImageData
    ) {
      return;
    }

    width = nextW;
    height = nextH;

    if (!proxyCanvas) proxyCanvas = makeCanvas();
    proxyCanvas.width = nextW;
    proxyCanvas.height = nextH;
    proxyCtx = proxyCanvas.getContext("2d", { willReadFrequently: true })!;

    if (!workingCanvas) workingCanvas = makeCanvas();
    workingCanvas.width = nextW;
    workingCanvas.height = nextH;
    workingCtx = workingCanvas.getContext("2d", { willReadFrequently: true })!;

    if (!outputCanvas) outputCanvas = makeCanvas();
    outputCanvas.width = nextW;
    outputCanvas.height = nextH;
    outputCtx = outputCanvas.getContext("2d")!;
    outputImageData = outputCtx.createImageData(nextW, nextH);

    if (maskProxyCanvas) {
      maskProxyCanvas.width = nextW;
      maskProxyCanvas.height = nextH;
      maskProxyCtx = maskProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    blurredSrcData = null;
    cachedBlur = 0;
    maskRgba = null;
    maskValid = false;
    lastMaskCanvas = null;
    cachedClarityMap = null;
    cachedDehazeMap = null;
    spatialScratchA = null;
    spatialScratchB = null;
    invalidateSpatialMaps();
  }

  function syncSource(src: HTMLCanvasElement, targetWidth: number, targetHeight: number) {
    const nextW = Math.max(1, Math.round(targetWidth));
    const nextH = Math.max(1, Math.round(targetHeight));
    const nextScale = src.width > 0 ? nextW / src.width : 1;

    if (lastSource === src && width === nextW && height === nextH && baseSrcData) {
      scale = nextScale;
      return;
    }

    ensureBuffers(nextW, nextH);
    scale = nextScale;
    lastSource = src;

    proxyCtx!.clearRect(0, 0, nextW, nextH);
    proxyCtx!.imageSmoothingEnabled = true;
    proxyCtx!.imageSmoothingQuality = "high";
    proxyCtx!.drawImage(src, 0, 0, src.width, src.height, 0, 0, nextW, nextH);

    baseSrcData = proxyCtx!.getImageData(0, 0, nextW, nextH);
    blurredSrcData = null;
    cachedBlur = 0;
    invalidateSpatialMaps();
  }

  function ensureMask(maskCanvas: HTMLCanvasElement): Uint8ClampedArray {
    if (maskValid && lastMaskCanvas === maskCanvas && maskRgba) {
      return maskRgba;
    }

    if (!maskProxyCanvas) {
      maskProxyCanvas = makeCanvas();
    }
    if (maskProxyCanvas.width !== width || maskProxyCanvas.height !== height) {
      maskProxyCanvas.width = width;
      maskProxyCanvas.height = height;
    }
    if (!maskProxyCtx) {
      maskProxyCtx = maskProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    maskProxyCtx.fillStyle = "white";
    maskProxyCtx.fillRect(0, 0, width, height);
    maskProxyCtx.imageSmoothingEnabled = true;
    maskProxyCtx.imageSmoothingQuality = "high";
    maskProxyCtx.drawImage(maskCanvas, 0, 0, maskCanvas.width, maskCanvas.height, 0, 0, width, height);

    maskRgba = maskProxyCtx.getImageData(0, 0, width, height).data;
    maskValid = true;
    lastMaskCanvas = maskCanvas;
    return maskRgba;
  }

  function invalidateMask() {
    maskValid = false;
  }

  function render(adj: AdjustmentValues, maskCanvas?: HTMLCanvasElement | null): HTMLCanvasElement | null {
    if (!baseSrcData || !outputCanvas || !outputCtx || !outputImageData || !proxyCanvas || !workingCtx) {
      return null;
    }

    const scaledAdj = scaleAdjustmentsForProxy(adj, scale);
    let srcRgba = baseSrcData.data;

    if (scaledAdj.blur > 0) {
      if (!blurredSrcData || cachedBlur !== scaledAdj.blur) {
        workingCtx.clearRect(0, 0, width, height);
        workingCtx.filter = `blur(${scaledAdj.blur}px)`;
        workingCtx.drawImage(proxyCanvas, 0, 0);
        workingCtx.filter = "none";
        blurredSrcData = workingCtx.getImageData(0, 0, width, height);
        cachedBlur = scaledAdj.blur;
      }
      srcRgba = blurredSrcData.data;
    }

    const activeMask = maskCanvas ? ensureMask(maskCanvas) : undefined;
    let spatialMaps: SpatialMapsInput | undefined;
    if (scaledAdj.clarity !== 0 || scaledAdj.dehaze !== 0) {
      const n = width * height;
      const block = Math.max(1, Math.round(scaledAdj.pixelate));
      let clarity: ClaritySpatialMap | null = null;
      let dehaze: DehazeSpatialMap | null = null;

      if (scaledAdj.clarity !== 0) {
        const radius = Math.max(1, Math.round(scaledAdj.clarityRadius ?? DEFAULT_CLARITY_RADIUS));
        if (!cachedClarityMap || cachedClaritySrc !== srcRgba || cachedClarityRadius !== radius || cachedClarityBlock !== block) {
          if (!spatialScratchA || spatialScratchA.length !== n) spatialScratchA = new Float32Array(n);
          cachedClarityMap = computeClaritySpatialMap(
            srcRgba,
            width,
            height,
            radius,
            block,
            cachedClarityMap?.luma,
            cachedClarityMap?.blurredLuma,
            spatialScratchA
          );
          cachedClaritySrc = srcRgba;
          cachedClarityRadius = radius;
          cachedClarityBlock = block;
        }
        clarity = cachedClarityMap;
      }

      if (scaledAdj.dehaze !== 0) {
        const radius = Math.max(1, Math.round(scaledAdj.dehazeRadius ?? DEFAULT_DEHAZE_RADIUS));
        if (!cachedDehazeMap || cachedDehazeSrc !== srcRgba || cachedDehazeRadius !== radius || cachedDehazeBlock !== block) {
          if (!spatialScratchA || spatialScratchA.length !== n) spatialScratchA = new Float32Array(n);
          if (!spatialScratchB || spatialScratchB.length !== n) spatialScratchB = new Float32Array(n);
          cachedDehazeMap = computeDehazeSpatialMap(
            srcRgba,
            width,
            height,
            radius,
            block,
            cachedDehazeMap?.darkSmooth,
            spatialScratchA,
            spatialScratchB
          );
          cachedDehazeSrc = srcRgba;
          cachedDehazeRadius = radius;
          cachedDehazeBlock = block;
        }
        dehaze = cachedDehazeMap;
      }

      spatialMaps = { clarity, dehaze };
    }

    applyPixelAdjustmentsInto(srcRgba, outputImageData.data, width, height, scaledAdj, activeMask, baseSrcData.data, spatialMaps);
    outputCtx.putImageData(outputImageData, 0, 0);
    return outputCanvas;
  }

  function releaseCanvas(canvas: HTMLCanvasElement | null) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  function dispose() {
    releaseCanvas(proxyCanvas);
    releaseCanvas(workingCanvas);
    releaseCanvas(outputCanvas);
    releaseCanvas(maskProxyCanvas);
    proxyCanvas = null;
    proxyCtx = null;
    workingCanvas = null;
    workingCtx = null;
    outputCanvas = null;
    outputCtx = null;
    maskProxyCanvas = null;
    maskProxyCtx = null;
    baseSrcData = null;
    blurredSrcData = null;
    cachedBlur = 0;
    outputImageData = null;
    maskRgba = null;
    maskValid = false;
    lastMaskCanvas = null;
    cachedClarityMap = null;
    cachedDehazeMap = null;
    spatialScratchA = null;
    spatialScratchB = null;
    invalidateSpatialMaps();
    lastSource = null;
    width = 0;
    height = 0;
    scale = 1;
  }

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get scale() {
      return scale;
    },
    get outputCanvas() {
      return outputCanvas;
    },
    get outputBuffer() {
      return outputImageData ? outputImageData.data : null;
    },
    get baseBuffer() {
      return baseSrcData ? baseSrcData.data : null;
    },
    syncSource,
    invalidateMask,
    render,
    dispose
  };
}

export function applyCanvasAdjustments(
  src: HTMLCanvasElement,
  adj: AdjustmentValues,
  maskCanvas?: HTMLCanvasElement | null
): HTMLCanvasElement {
  const w = src.width;
  const h = src.height;
  const origRgba =
    maskCanvas && adj.blur > 0
      ? src.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data
      : undefined;

  const working = document.createElement("canvas");
  working.width = w;
  working.height = h;
  const wctx = working.getContext("2d", { willReadFrequently: true })!;
  if (adj.blur > 0) wctx.filter = `blur(${adj.blur}px)`;
  wctx.drawImage(src, 0, 0);
  wctx.filter = "none";

  const srcData = wctx.getImageData(0, 0, w, h);
  const maskData = maskCanvas ? maskCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data : undefined;
  const adjusted = applyPixelAdjustments(srcData.data, w, h, adj, maskData, origRgba);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.putImageData(new ImageData(adjusted, w, h), 0, 0);
  return out;
}

export interface OutpaintBorders {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Creates a clean transparent-border preview canvas + auto-masked border for Outpaint.
 * Preserves exact non-negative pixel offsets on each side.
 * The preview and BEFORE comparison stay transparent; `fillTransparentForInpaint` applies
 * Edge Extend or Solid Color only inside the buffer sent to MI-GAN.
 */
export function expandCanvasForOutpaint(
  src: HTMLCanvasElement,
  borders: OutpaintBorders
): { canvas: HTMLCanvasElement; mask: HTMLCanvasElement; offsetX: number; offsetY: number } {
  const left = Math.max(0, Math.round(Number.isFinite(borders.left) ? borders.left : 0));
  const right = Math.max(0, Math.round(Number.isFinite(borders.right) ? borders.right : 0));
  const top = Math.max(0, Math.round(Number.isFinite(borders.top) ? borders.top : 0));
  const bottom = Math.max(0, Math.round(Number.isFinite(borders.bottom) ? borders.bottom : 0));

  const w = src.width + left + right;
  const h = src.height + top + bottom;
  const offsetX = left;
  const offsetY = top;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(src, offsetX, offsetY);

  // Inset the preserved white mask by 6px on expanded edges so feathering blends strictly inside real pixels
  const insetL = offsetX > 0 ? Math.min(6, Math.floor(src.width / 4)) : 0;
  const insetR = offsetX + src.width < w ? Math.min(6, Math.floor(src.width / 4)) : 0;
  const insetT = offsetY > 0 ? Math.min(6, Math.floor(src.height / 4)) : 0;
  const insetB = offsetY + src.height < h ? Math.min(6, Math.floor(src.height / 4)) : 0;

  const mask = document.createElement("canvas");
  mask.width = w;
  mask.height = h;
  const mctx = mask.getContext("2d", { willReadFrequently: true })!;
  mctx.fillStyle = "black";
  mctx.fillRect(0, 0, w, h);
  mctx.fillStyle = "white";
  mctx.fillRect(
    offsetX + insetL,
    offsetY + insetT,
    Math.max(1, src.width - insetL - insetR),
    Math.max(1, src.height - insetT - insetB)
  );

  return { canvas, mask, offsetX, offsetY };
}

/**
 * Fills transparent pixels (`alpha === 0`) in an ROI canvas using clamped nearest opaque
 * edge colors (for `edge` mode) or `solidColor` (for `solid` mode) before MI-GAN inference.
 */
export function fillTransparentForInpaint(
  imgData: ImageData,
  bgMode: ExpandBgMode,
  solidColor = "#000000"
): void {
  const { width: w, height: h, data } = imgData;
  if (bgMode === "solid") {
    const hex = solidColor.replace("#", "");
    const r = parseInt(hex.slice(0, 2), 16) || 0;
    const g = parseInt(hex.slice(2, 4), 16) || 0;
    const b = parseInt(hex.slice(4, 6), 16) || 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
    }
    return;
  }

  // Only treat solid opaque pixels (alpha >= 128) as true edge seeds so
  // downscaled/anti-aliased transparent borders never streak dark fringes.
  const SEED_ALPHA = 128;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let opaqueCount = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] >= SEED_ALPHA) {
      sumR += data[i];
      sumG += data[i + 1];
      sumB += data[i + 2];
      opaqueCount += 1;
    } else {
      data[i + 3] = 0;
    }
  }

  // If a tile/buffer has zero opaque pixels, fill with neutral mid-gray instead of (0,0,0,0) black.
  if (opaqueCount === 0) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 128;
      data[i + 1] = 128;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
    return;
  }

  const avgR = Math.round(sumR / opaqueCount);
  const avgG = Math.round(sumG / opaqueCount);
  const avgB = Math.round(sumB / opaqueCount);

  // Horizontal pass: clamp nearest opaque pixel left/right on each row (sentinel alpha = 1)
  for (let y = 0; y < h; y++) {
    let lastR = -1, lastG = 0, lastB = 0;
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      if (data[i + 3] >= SEED_ALPHA) {
        lastR = data[i]; lastG = data[i + 1]; lastB = data[i + 2];
      } else if (lastR >= 0) {
        data[i] = lastR; data[i + 1] = lastG; data[i + 2] = lastB; data[i + 3] = 1;
      }
    }
    lastR = -1;
    for (let x = w - 1; x >= 0; x--) {
      const i = row + x * 4;
      if (data[i + 3] >= SEED_ALPHA) {
        lastR = data[i]; lastG = data[i + 1]; lastB = data[i + 2];
      } else if (data[i + 3] === 0 && lastR >= 0) {
        data[i] = lastR; data[i + 1] = lastG; data[i + 2] = lastB; data[i + 3] = 1;
      }
    }
  }
  // Vertical pass: fill any remaining empty rows (top/bottom corners)
  for (let x = 0; x < w; x++) {
    let lastR = -1, lastG = 0, lastB = 0;
    for (let y = 0; y < h; y++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] > 0) {
        lastR = data[i]; lastG = data[i + 1]; lastB = data[i + 2];
      } else if (lastR >= 0) {
        data[i] = lastR; data[i + 1] = lastG; data[i + 2] = lastB; data[i + 3] = 1;
      }
    }
    lastR = -1;
    for (let y = h - 1; y >= 0; y--) {
      const i = (y * w + x) * 4;
      if (data[i + 3] > 0) {
        lastR = data[i]; lastG = data[i + 1]; lastB = data[i + 2];
      } else if (data[i + 3] === 0 && lastR >= 0) {
        data[i] = lastR; data[i + 1] = lastG; data[i + 2] = lastB; data[i + 3] = 1;
      }
    }
  }
  // Normalize sentinel alphas and fill any stragglers with image average color
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      data[i] = avgR;
      data[i + 1] = avgG;
      data[i + 2] = avgB;
    }
    if (data[i + 3] < SEED_ALPHA) {
      data[i + 3] = 255;
    }
  }
}

export interface PositionedTextLine {
  text: string;
  y: number;
}

export const TEXT_LINE_HEIGHT_MULTIPLIER = 1.15;

export function computeTextLinePositions(
  text: string,
  centerY: number,
  fontSize: number,
  lineHeightMultiplier = TEXT_LINE_HEIGHT_MULTIPLIER
): PositionedTextLine[] {
  const lines = text.split(/\r?\n/);
  const lineHeight = fontSize * lineHeightMultiplier;
  const firstLineY = centerY - ((lines.length - 1) * lineHeight) / 2;
  return lines.map((line, index) => ({
    text: line,
    y: firstLineY + index * lineHeight
  }));
}

export function drawTextOnCanvas(src: HTMLCanvasElement, opts: TextOverlayOptions): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext("2d")!;
  ctx.drawImage(src, 0, 0);

  if (!opts.text.trim()) return out;
  const x = (opts.xPct / 100) * src.width;
  const y = (opts.yPct / 100) * src.height;
  const positionedLines = computeTextLinePositions(opts.text, y, opts.fontSize);

  if (opts.opacity !== undefined) {
    ctx.save?.();
    ctx.globalAlpha = Math.max(0, Math.min(1, opts.opacity));
  }
  ctx.font = `700 ${opts.fontSize}px "${opts.fontFamily}", 'DM Sans', sans-serif`;
  ctx.textAlign = opts.align;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  const hasStroke = opts.strokeColor !== "none";
  if (hasStroke) {
    ctx.strokeStyle = opts.strokeColor;
    ctx.lineWidth = Math.max(2, opts.fontSize * 0.12);
  }
  ctx.fillStyle = opts.color;
  for (const line of positionedLines) {
    if (hasStroke) {
      ctx.strokeText(line.text, x, line.y);
    }
    ctx.fillText(line.text, x, line.y);
  }
  if (opts.opacity !== undefined) {
    ctx.restore?.();
  }
  return out;
}

export function applyFrameToCanvas(src: HTMLCanvasElement, padding: number, radius: number, bgColor: string): HTMLCanvasElement {
  const pad = Math.max(0, Math.round(padding));
  const w = src.width + pad * 2;
  const h = src.height + pad * 2;
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d")!;
  if (bgColor !== "transparent") {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, w, h);
  }
  if (radius > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(pad, pad, src.width, src.height, radius);
    ctx.clip();
    ctx.drawImage(src, pad, pad);
    ctx.restore();
  } else {
    ctx.drawImage(src, pad, pad);
  }
  return out;
}
