export type ResizeMode = "fit" | "fill" | "stretch";
export type ExpandBgMode = "edge" | "solid";

export interface AdjustmentValues {
  shadows: number; // -100..100
  highlights: number; // -100..100
  whites: number; // -100..100
  blacks: number; // -100..100
  vibrance: number; // -100..100
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  exposure: number; // -100..100
  temperature: number; // -100..100
  tint: number; // -100..100
  grayscale: boolean;
  vignette: number; // 0..100
  blur: number; // 0..20
  pixelate: number; // 1..40
}

export const DEFAULT_ADJUSTMENTS: AdjustmentValues = {
  shadows: 0,
  highlights: 0,
  whites: 0,
  blacks: 0,
  vibrance: 0,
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

function clampAdjustment(
  val: unknown,
  fallback: number,
  min: number,
  max: number,
  round: boolean
): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  const normalized = round ? Math.round(val) : val;
  return Math.max(min, Math.min(max, normalized));
}

export function sanitizeAdjustments(
  raw: unknown,
  options?: { round?: boolean }
): AdjustmentValues {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_ADJUSTMENTS };
  }
  const round = options?.round ?? true;
  const obj = raw as Record<string, unknown>;
  return {
    shadows: clampAdjustment(obj.shadows, DEFAULT_ADJUSTMENTS.shadows, -100, 100, round),
    highlights: clampAdjustment(obj.highlights, DEFAULT_ADJUSTMENTS.highlights, -100, 100, round),
    whites: clampAdjustment(obj.whites, DEFAULT_ADJUSTMENTS.whites, -100, 100, round),
    blacks: clampAdjustment(obj.blacks, DEFAULT_ADJUSTMENTS.blacks, -100, 100, round),
    vibrance: clampAdjustment(obj.vibrance, DEFAULT_ADJUSTMENTS.vibrance, -100, 100, round),
    brightness: clampAdjustment(obj.brightness, DEFAULT_ADJUSTMENTS.brightness, -100, 100, round),
    contrast: clampAdjustment(obj.contrast, DEFAULT_ADJUSTMENTS.contrast, -100, 100, round),
    saturation: clampAdjustment(obj.saturation, DEFAULT_ADJUSTMENTS.saturation, -100, 100, round),
    exposure: clampAdjustment(obj.exposure, DEFAULT_ADJUSTMENTS.exposure, -100, 100, round),
    temperature: clampAdjustment(obj.temperature, DEFAULT_ADJUSTMENTS.temperature, -100, 100, round),
    tint: clampAdjustment(obj.tint, DEFAULT_ADJUSTMENTS.tint, -100, 100, round),
    grayscale: typeof obj.grayscale === "boolean" ? obj.grayscale : DEFAULT_ADJUSTMENTS.grayscale,
    vignette: clampAdjustment(obj.vignette, DEFAULT_ADJUSTMENTS.vignette, 0, 100, round),
    blur: clampAdjustment(obj.blur, DEFAULT_ADJUSTMENTS.blur, 0, 20, round),
    pixelate: clampAdjustment(obj.pixelate, DEFAULT_ADJUSTMENTS.pixelate, 1, 40, round)
  };
}

export function isDefaultAdjustments(a: AdjustmentValues): boolean {
  return (
    a.shadows === 0 &&
    a.highlights === 0 &&
    a.whites === 0 &&
    a.blacks === 0 &&
    a.vibrance === 0 &&
    a.brightness === 0 &&
    a.contrast === 0 &&
    a.saturation === 0 &&
    a.exposure === 0 &&
    a.temperature === 0 &&
    a.tint === 0 &&
    !a.grayscale &&
    a.vignette === 0 &&
    a.blur === 0 &&
    a.pixelate === 1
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

export function rotateCanvas(src: HTMLCanvasElement, angleDeg: number): HTMLCanvasElement {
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
  return {
    ...adj,
    blur: adj.blur > 0 ? adj.blur * safeScale : 0,
    pixelate: adj.pixelate > 1 ? Math.max(1, adj.pixelate * safeScale) : 1
  };
}

// Reusable 256-entry tonal recovery lookup table to avoid per-tick allocations
const tonalDeltaLut = new Float32Array(256);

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

function applyPixelAdjustmentsInto<T extends Uint8ClampedArray>(
  srcRgba: Uint8ClampedArray,
  out: T,
  w: number,
  h: number,
  adj: AdjustmentValues,
  maskRgba?: Uint8ClampedArray
): T {
  const bright = (adj.brightness / 100) * 255;
  const expGain = Math.pow(2, adj.exposure / 50);
  const contrastFactor = adj.contrast === 0 ? 1 : (259 * (adj.contrast * 2.55 + 255)) / (255 * (259 - adj.contrast * 2.55));
  const satFactor = 1 + adj.saturation / 100;
  const vibNorm = adj.vibrance / 100;
  const tempShift = adj.temperature * 0.7;
  const tintShift = adj.tint * 0.6;
  const vigStrength = adj.vignette / 100;
  const block = Math.max(1, Math.round(adj.pixelate));
  const hasTonalRecovery =
    adj.shadows !== 0 || adj.highlights !== 0 || adj.whites !== 0 || adj.blacks !== 0;
  if (hasTonalRecovery) {
    populateTonalDeltaLut(adj.shadows, adj.highlights, adj.whites, adj.blacks);
  }
  const cx = w / 2;
  const cy = h / 2;
  const maxDist = Math.hypot(cx, cy) || 1;

  for (let y = 0; y < h; y++) {
    const sy = block > 1 ? Math.min(h - 1, Math.floor(y / block) * block + Math.floor(block / 2)) : y;
    for (let x = 0; x < w; x++) {
      const sx = block > 1 ? Math.min(w - 1, Math.floor(x / block) * block + Math.floor(block / 2)) : x;
      const idx = (y * w + x) * 4;
      const sIdx = (sy * w + sx) * 4;
      const maskAlpha = maskRgba ? 1 - maskRgba[idx] / 255 : 1;

      if (maskAlpha <= 0) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = srcRgba[idx + 3];
        continue;
      }

      let r = srcRgba[sIdx] * expGain + bright + tempShift;
      let g = srcRgba[sIdx + 1] * expGain + bright - tintShift;
      let b = srcRgba[sIdx + 2] * expGain + bright - tempShift;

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
      }

      if (vigStrength > 0) {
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
        out[idx] = Math.round(srcRgba[idx] * (1 - maskAlpha) + nr * maskAlpha);
        out[idx + 1] = Math.round(srcRgba[idx + 1] * (1 - maskAlpha) + ng * maskAlpha);
        out[idx + 2] = Math.round(srcRgba[idx + 2] * (1 - maskAlpha) + nb * maskAlpha);
      }
      out[idx + 3] = srcRgba[idx + 3];
    }
  }
  return out;
}

export function applyPixelAdjustments(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  adj: AdjustmentValues,
  maskRgba?: Uint8ClampedArray
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(srcRgba.length);
  return applyPixelAdjustmentsInto(srcRgba, out, w, h, adj, maskRgba);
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
    applyPixelAdjustmentsInto(srcRgba, outputImageData.data, width, height, scaledAdj, activeMask);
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
  const working = document.createElement("canvas");
  working.width = w;
  working.height = h;
  const wctx = working.getContext("2d", { willReadFrequently: true })!;
  if (adj.blur > 0) wctx.filter = `blur(${adj.blur}px)`;
  wctx.drawImage(src, 0, 0);
  wctx.filter = "none";

  const srcData = wctx.getImageData(0, 0, w, h);
  const maskData = maskCanvas ? maskCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data : undefined;
  const adjusted = applyPixelAdjustments(srcData.data, w, h, adj, maskData);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.putImageData(new ImageData(adjusted, w, h), 0, 0);
  return out;
}

/**
 * Creates a clean transparent-border preview canvas + auto-masked border for Outpaint.
 * The preview and BEFORE comparison stay transparent; `fillCanvasForOutpaint` applies
 * Edge Extend or Solid Color only inside the buffer sent to MI-GAN.
 */
export function expandCanvasForOutpaint(
  src: HTMLCanvasElement,
  targetW: number,
  targetH: number,
  anchorX: 0 | 1 | 2,
  anchorY: 0 | 1 | 2
): { canvas: HTMLCanvasElement; mask: HTMLCanvasElement; offsetX: number; offsetY: number } {
  const w = Math.max(src.width, Math.round(targetW));
  const h = Math.max(src.height, Math.round(targetH));
  const offsetX = Math.round(((w - src.width) * anchorX) / 2);
  const offsetY = Math.round(((h - src.height) * anchorY) / 2);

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
      if (data[i + 3] === 0) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
    }
    return;
  }

  // Horizontal pass: clamp nearest opaque pixel left/right on each row
  for (let y = 0; y < h; y++) {
    let lastR = -1, lastG = 0, lastB = 0;
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      if (data[i + 3] > 0) {
        lastR = data[i]; lastG = data[i + 1]; lastB = data[i + 2];
      } else if (lastR >= 0) {
        data[i] = lastR; data[i + 1] = lastG; data[i + 2] = lastB; data[i + 3] = 1;
      }
    }
    lastR = -1;
    for (let x = w - 1; x >= 0; x--) {
      const i = row + x * 4;
      if (data[i + 3] > 1) {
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
        data[i] = lastR; data[i + 1] = lastG; data[i + 2] = lastB;
      }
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
