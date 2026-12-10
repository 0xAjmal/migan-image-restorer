/**
 * Pure, DOM-free image matting, alpha refinement, and alpha-preserving resize helpers.
 * Safe to import in both the Web Worker and the main UI thread.
 */

export function hasTransparency(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 255) return true;
  }
  return false;
}

/**
 * Bilinearly resizes RGBA uint8 pixels to an NCHW float32 RGB tensor ([1, 3, dstH, dstW])
 * normalized to [0, 1] for ONNX salient-object matting models (e.g. ORMBG 1024x1024).
 */
export function resizeRgbaToRgbNchwFloat32(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array {
  const dstPixels = dstW * dstH;
  const out = new Float32Array(3 * dstPixels);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let dy = 0; dy < dstH; dy++) {
    const sy = Math.max(0, Math.min(maxSrcY, (dy + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = dy * dstW;

    for (let dx = 0; dx < dstW; dx++) {
      const sx = Math.max(0, Math.min(maxSrcX, (dx + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const dstIdx = dstRow + dx;
      out[dstIdx] = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) / 255;
      out[dstPixels + dstIdx] =
        (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) / 255;
      out[2 * dstPixels + dstIdx] =
        (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) / 255;
    }
  }

  return out;
}

/**
 * Bilinearly resizes a single-channel float32 alpha matte ([0, 1]) to full-resolution uint8 [0, 255].
 */
export function resizeAlphaFloat32ToUint8(
  alpha: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let dy = 0; dy < dstH; dy++) {
    const sy = Math.max(0, Math.min(maxSrcY, (dy + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = dy * dstW;

    for (let dx = 0; dx < dstW; dx++) {
      const sx = Math.max(0, Math.min(maxSrcX, (dx + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const v =
        alpha[row0 + x0] * wx0 * wy0 +
        alpha[row0 + x1] * fx * wy0 +
        alpha[row1 + x0] * wx0 * fy +
        alpha[row1 + x1] * fx * fy;

      out[dstRow + dx] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
  }

  return out;
}

/**
 * Center-aligned bilinear alpha sampler for upscaling an RGBA image by an integer scale factor (2x / 4x).
 */
export function sampleUpscaledAlpha(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  outX: number,
  outY: number,
  scale: number
): number {
  const sx = Math.max(0, Math.min(srcW - 1, (outX + 0.5) / scale - 0.5));
  const sy = Math.max(0, Math.min(srcH - 1, (outY + 0.5) / scale - 0.5));
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(srcW - 1, x0 + 1);
  const y1 = Math.min(srcH - 1, y0 + 1);
  const fx = sx - x0;
  const fy = sy - y0;

  const a00 = srcRgba[(y0 * srcW + x0) * 4 + 3];
  const a10 = srcRgba[(y0 * srcW + x1) * 4 + 3];
  const a01 = srcRgba[(y1 * srcW + x0) * 4 + 3];
  const a11 = srcRgba[(y1 * srcW + x1) * 4 + 3];

  const val = a00 * (1 - fx) * (1 - fy) + a10 * fx * (1 - fy) + a01 * (1 - fx) * fy + a11 * fx * fy;
  return Math.max(0, Math.min(255, Math.round(val)));
}

/**
 * Fast O(w*h) separable box blur on a single-channel byte buffer.
 */
function boxBlurAlpha(src: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  if (radius <= 0) return src;
  const r = Math.max(1, Math.round(radius));
  const tmp = new Uint8ClampedArray(w * h);
  const dst = new Uint8ClampedArray(w * h);
  const windowSize = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += src[row + Math.max(0, Math.min(w - 1, k))];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = Math.round(sum / windowSize);
      const removeX = Math.max(0, Math.min(w - 1, x - r));
      const addX = Math.max(0, Math.min(w - 1, x + r + 1));
      sum += src[row + addX] - src[row + removeX];
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = Math.round(sum / windowSize);
      const removeY = Math.max(0, Math.min(h - 1, y - r));
      const addY = Math.max(0, Math.min(h - 1, y + r + 1));
      sum += tmp[addY * w + x] - tmp[removeY * w + x];
    }
  }

  return dst;
}

/**
 * Refines a raw [0..255] alpha matte using:
 * 1. Endpoint-preserving alpha threshold (50% = identity, <50% expands subject, >50% chokes fringe).
 * 2. Separable 2-pass feather blur when `featherPx > 0`.
 * 3. Optional Keep/Remove touch-up RGBA buffer (R channel = target alpha 0|255, A channel = brush strength 0..255).
 */
export function refineAlphaMatte(
  rawAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  thresholdPct: number,
  featherPx: number,
  touchupRgba?: Uint8ClampedArray
): Uint8ClampedArray {
  const total = width * height;
  const t = Math.max(0, Math.min(100, thresholdPct)) / 100;
  let matte = new Uint8ClampedArray(total);

  if (Math.abs(t - 0.5) < 0.001) {
    matte.set(rawAlpha);
  } else if (t > 0.5) {
    const low = Math.min(0.95, (t - 0.5) * 1.9);
    const invRange = 1 / Math.max(0.05, 1 - low);
    for (let i = 0; i < total; i++) {
      const a = rawAlpha[i] / 255;
      if (a <= low) matte[i] = 0;
      else if (a >= 1) matte[i] = 255;
      else matte[i] = Math.round(((a - low) * invRange) * 255);
    }
  } else {
    const high = Math.max(0.05, 1 - (0.5 - t) * 1.9);
    const invRange = 1 / high;
    for (let i = 0; i < total; i++) {
      const a = rawAlpha[i] / 255;
      if (a <= 0) matte[i] = 0;
      else if (a >= high) matte[i] = 255;
      else matte[i] = Math.round((a * invRange) * 255);
    }
  }

  if (featherPx > 0) {
    const passRadius = Math.max(1, Math.round(featherPx * 0.65));
    matte = boxBlurAlpha(boxBlurAlpha(matte, width, height, passRadius), width, height, passRadius);
  }

  if (touchupRgba && touchupRgba.length >= total * 4) {
    for (let i = 0; i < total; i++) {
      const weight = touchupRgba[i * 4 + 3] / 255;
      if (weight > 0) {
        const target = touchupRgba[i * 4];
        matte[i] = Math.max(0, Math.min(255, Math.round(matte[i] * (1 - weight) + target * weight)));
      }
    }
  }

  return matte;
}

/**
 * Applies a refined [0..255] alpha matte to source RGBA pixels without mutating RGB channels.
 */
export function applyAlphaMatteToRgba(srcRgba: Uint8ClampedArray, matte: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba.length);
  const pixels = matte.length;
  for (let p = 0; p < pixels; p++) {
    const idx = p * 4;
    out[idx] = srcRgba[idx];
    out[idx + 1] = srcRgba[idx + 1];
    out[idx + 2] = srcRgba[idx + 2];
    out[idx + 3] = Math.round((srcRgba[idx + 3] * matte[p]) / 255);
  }
  return out;
}

export type CutoutBackdropMode = "transparent" | "solid" | "gradient" | "image" | "blur";
export type CutoutGradientType = "linear" | "radial";
export type MaskHandoffSelection = "subject" | "background";

export interface CutoutDropShadowOptions {
  enabled: boolean;
  opacity: number;
  blur: number;
  offsetX: number;
  offsetY: number;
  color?: string;
}

export interface CutoutBackdropOptions {
  mode: CutoutBackdropMode;
  solidColor?: string;
  gradientType?: CutoutGradientType;
  gradientStart?: string;
  gradientEnd?: string;
  gradientAngle?: number;
  blurRadius?: number;
  backgroundRgba?: Uint8ClampedArray;
}

export interface CutoutCompositeOptions {
  backdrop: CutoutBackdropOptions;
  shadow?: CutoutDropShadowOptions;
}

/**
 * Parses a 3-digit or 6-digit hex color string into [R, G, B] in [0..255].
 */
export function parseHexColor(hex: string, fallback: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16)
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16)
    ];
  }
  return fallback;
}

/**
 * Fast O(w*h) single-pass separable box blur on RGBA pixels.
 */
function boxBlurRgbaPass(src: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  if (radius <= 0 || w <= 0 || h <= 0) return new Uint8ClampedArray(src);
  const r = Math.max(1, Math.round(radius));
  const tmp = new Uint8ClampedArray(w * h * 4);
  const dst = new Uint8ClampedArray(w * h * 4);
  const windowSize = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k++) {
      const idx = (row + Math.max(0, Math.min(w - 1, k))) * 4;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
      sumA += src[idx + 3];
    }
    for (let x = 0; x < w; x++) {
      const outIdx = (row + x) * 4;
      tmp[outIdx] = Math.round(sumR / windowSize);
      tmp[outIdx + 1] = Math.round(sumG / windowSize);
      tmp[outIdx + 2] = Math.round(sumB / windowSize);
      tmp[outIdx + 3] = Math.round(sumA / windowSize);

      const remIdx = (row + Math.max(0, Math.min(w - 1, x - r))) * 4;
      const addIdx = (row + Math.max(0, Math.min(w - 1, x + r + 1))) * 4;
      sumR += src[addIdx] - src[remIdx];
      sumG += src[addIdx + 1] - src[remIdx + 1];
      sumB += src[addIdx + 2] - src[remIdx + 2];
      sumA += src[addIdx + 3] - src[remIdx + 3];
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k++) {
      const idx = (Math.max(0, Math.min(h - 1, k)) * w + x) * 4;
      sumR += tmp[idx];
      sumG += tmp[idx + 1];
      sumB += tmp[idx + 2];
      sumA += tmp[idx + 3];
    }
    for (let y = 0; y < h; y++) {
      const outIdx = (y * w + x) * 4;
      dst[outIdx] = Math.round(sumR / windowSize);
      dst[outIdx + 1] = Math.round(sumG / windowSize);
      dst[outIdx + 2] = Math.round(sumB / windowSize);
      dst[outIdx + 3] = Math.round(sumA / windowSize);

      const remIdx = (Math.max(0, Math.min(h - 1, y - r)) * w + x) * 4;
      const addIdx = (Math.max(0, Math.min(h - 1, y + r + 1)) * w + x) * 4;
      sumR += tmp[addIdx] - tmp[remIdx];
      sumG += tmp[addIdx + 1] - tmp[remIdx + 1];
      sumB += tmp[addIdx + 2] - tmp[remIdx + 2];
      sumA += tmp[addIdx + 3] - tmp[remIdx + 3];
    }
  }

  return dst;
}

/**
 * Pure 2-pass separable box blur approximating a smooth bokeh blur on RGBA pixels.
 */
export function blurRgba(srcRgba: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  if (radius <= 0 || w <= 0 || h <= 0) return new Uint8ClampedArray(srcRgba);
  const passRadius = Math.max(1, Math.round(radius * 0.65));
  return boxBlurRgbaPass(boxBlurRgbaPass(srcRgba, w, h, passRadius), w, h, passRadius);
}

/**
 * Generates an opaque linear or radial gradient backdrop RGBA buffer.
 * Linear angles follow the CSS linear-gradient convention (0deg = bottom-to-top, 90deg = left-to-right, 135deg = top-left to bottom-right).
 */
export function generateGradientBackdrop(
  w: number,
  h: number,
  startColor: string,
  endColor: string,
  type: CutoutGradientType = "linear",
  angleDeg: number = 135
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const [sr, sg, sb] = parseHexColor(startColor, [253, 243, 231]);
  const [er, eg, eb] = parseHexColor(endColor, [224, 145, 109]);
  const dr = er - sr;
  const dg = eg - sg;
  const db = eb - sb;

  if (type === "radial") {
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;
    const maxDist = Math.max(1e-6, Math.hypot(cx, cy));
    for (let y = 0; y < h; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const t = Math.min(1, Math.hypot(x - cx, dy) / maxDist);
        const idx = (row + x) * 4;
        out[idx] = Math.round(sr + dr * t);
        out[idx + 1] = Math.round(sg + dg * t);
        out[idx + 2] = Math.round(sb + db * t);
        out[idx + 3] = 255;
      }
    }
    return out;
  }

  const rad = (angleDeg * Math.PI) / 180;
  const dirX = Math.sin(rad);
  const dirY = -Math.cos(rad);
  const halfExtent = Math.max(1e-6, 0.5 * (Math.abs(dirX) + Math.abs(dirY)));
  const invW = w > 1 ? 1 / (w - 1) : 0;
  const invH = h > 1 ? 1 / (h - 1) : 0;

  for (let y = 0; y < h; y++) {
    const ny = h > 1 ? y * invH - 0.5 : 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const nx = w > 1 ? x * invW - 0.5 : 0;
      const proj = nx * dirX + ny * dirY;
      const t = Math.max(0, Math.min(1, (proj + halfExtent) / (2 * halfExtent)));
      const idx = (row + x) * 4;
      out[idx] = Math.round(sr + dr * t);
      out[idx + 1] = Math.round(sg + dg * t);
      out[idx + 2] = Math.round(sb + db * t);
      out[idx + 3] = 255;
    }
  }

  return out;
}

/**
 * Generates an offset, blurred single-channel [0..255] drop shadow alpha buffer from a refined subject matte.
 */
export function createDropShadowAlpha(
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  shadow: CutoutDropShadowOptions
): Uint8ClampedArray {
  const total = w * h;
  const opacityScale = Math.max(0, Math.min(100, shadow.opacity)) / 100;
  if (!shadow.enabled || opacityScale <= 0 || total <= 0) {
    return new Uint8ClampedArray(total);
  }

  const ox = Math.round(shadow.offsetX);
  const oy = Math.round(shadow.offsetY);
  let alpha = new Uint8ClampedArray(total);

  for (let y = 0; y < h; y++) {
    const sy = y - oy;
    if (sy < 0 || sy >= h) continue;
    const dstRow = y * w;
    const srcRow = sy * w;
    for (let x = 0; x < w; x++) {
      const sx = x - ox;
      if (sx < 0 || sx >= w) continue;
      alpha[dstRow + x] = matte[srcRow + sx];
    }
  }

  const blurPx = Math.max(0, shadow.blur);
  if (blurPx > 0) {
    const passRadius = Math.max(1, Math.round(blurPx * 0.65));
    alpha = boxBlurAlpha(boxBlurAlpha(alpha, w, h, passRadius), w, h, passRadius);
  }

  if (opacityScale < 1) {
    for (let i = 0; i < total; i++) {
      alpha[i] = Math.round(alpha[i] * opacityScale);
    }
  }

  return alpha;
}

/**
 * Composites source RGBA and refined alpha matte over the configured backdrop and optional drop shadow.
 * When backdrop mode is "transparent" and drop shadow is inactive, returns the exact output of applyAlphaMatteToRgba.
 */
export function compositeCutoutRgba(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  options: CutoutCompositeOptions
): Uint8ClampedArray {
  const { backdrop, shadow } = options;
  const shadowActive = Boolean(shadow && shadow.enabled && shadow.opacity > 0);

  if (backdrop.mode === "transparent" && !shadowActive) {
    return applyAlphaMatteToRgba(srcRgba, matte);
  }

  const total = w * h;
  const out = new Uint8ClampedArray(total * 4);

  let solidRgb: [number, number, number] | null = null;
  let backdropRgba: Uint8ClampedArray | null = null;

  if (backdrop.mode === "solid") {
    solidRgb = parseHexColor(backdrop.solidColor ?? "#ffffff", [255, 255, 255]);
  } else if (backdrop.mode === "gradient") {
    backdropRgba = generateGradientBackdrop(
      w,
      h,
      backdrop.gradientStart ?? "#fdf3e7",
      backdrop.gradientEnd ?? "#e0916d",
      backdrop.gradientType ?? "linear",
      backdrop.gradientAngle ?? 135
    );
  } else if (backdrop.mode === "blur") {
    backdropRgba =
      backdrop.backgroundRgba && backdrop.backgroundRgba.length >= total * 4
        ? backdrop.backgroundRgba
        : blurRgba(srcRgba, w, h, backdrop.blurRadius ?? 14);
  } else if (backdrop.mode === "image") {
    if (backdrop.backgroundRgba && backdrop.backgroundRgba.length >= total * 4) {
      backdropRgba = backdrop.backgroundRgba;
    }
  }

  const shadowAlpha = shadowActive && shadow ? createDropShadowAlpha(matte, w, h, shadow) : null;
  const [shR, shG, shB] = shadowActive && shadow ? parseHexColor(shadow.color ?? "#000000", [0, 0, 0]) : [0, 0, 0];

  for (let p = 0; p < total; p++) {
    const idx = p * 4;

    // 1. Resolve backdrop pixel (straight alpha)
    let dr = 0;
    let dg = 0;
    let db = 0;
    let da = 0;

    if (solidRgb) {
      dr = solidRgb[0];
      dg = solidRgb[1];
      db = solidRgb[2];
      da = 1;
    } else if (backdropRgba) {
      dr = backdropRgba[idx];
      dg = backdropRgba[idx + 1];
      db = backdropRgba[idx + 2];
      da = backdropRgba[idx + 3] / 255;
    }

    // 2. Composite drop shadow over backdrop (Porter-Duff Source-Over)
    if (shadowAlpha) {
      const sa = shadowAlpha[p] / 255;
      if (sa > 0) {
        const invSa = 1 - sa;
        const nextA = sa + da * invSa;
        if (nextA > 0) {
          dr = (shR * sa + dr * da * invSa) / nextA;
          dg = (shG * sa + dg * da * invSa) / nextA;
          db = (shB * sa + db * da * invSa) / nextA;
          da = nextA;
        }
      }
    }

    // 3. Composite foreground subject over backdrop+shadow (Porter-Duff Source-Over)
    const fa = Math.round((srcRgba[idx + 3] * matte[p]) / 255) / 255;
    if (fa <= 0) {
      out[idx] = Math.round(dr);
      out[idx + 1] = Math.round(dg);
      out[idx + 2] = Math.round(db);
      out[idx + 3] = Math.round(da * 255);
    } else if (fa >= 1 || da <= 0) {
      out[idx] = srcRgba[idx];
      out[idx + 1] = srcRgba[idx + 1];
      out[idx + 2] = srcRgba[idx + 2];
      out[idx + 3] = Math.round(fa * 255);
    } else {
      const invFa = 1 - fa;
      const finalA = fa + da * invFa;
      out[idx] = Math.round((srcRgba[idx] * fa + dr * da * invFa) / finalA);
      out[idx + 1] = Math.round((srcRgba[idx + 1] * fa + dg * da * invFa) / finalA);
      out[idx + 2] = Math.round((srcRgba[idx + 2] * fa + db * da * invFa) / finalA);
      out[idx + 3] = Math.round(finalA * 255);
    }
  }

  return out;
}

/**
 * Converts a refined [0..255] Cutout alpha matte (255 = subject, 0 = background) into the
 * maskCanvas RGBA convention (0 = black/selected, 255 = white/unselected, alpha = 255).
 */
export function matteToMaskCanvasRgba(
  matte: Uint8ClampedArray,
  selection: MaskHandoffSelection
): Uint8ClampedArray {
  const pixels = matte.length;
  const out = new Uint8ClampedArray(pixels * 4);
  for (let p = 0; p < pixels; p++) {
    const val = selection === "subject" ? 255 - matte[p] : matte[p];
    const idx = p * 4;
    out[idx] = val;
    out[idx + 1] = val;
    out[idx + 2] = val;
    out[idx + 3] = 255;
  }
  return out;
}
