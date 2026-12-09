export type ResizeMode = "fit" | "fill" | "stretch";
export type ExpandBgMode = "edge" | "solid";

export interface AdjustmentValues {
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

export interface TextOverlayOptions {
  text: string;
  xPct: number;
  yPct: number;
  fontSize: number;
  fontFamily: string;
  color: string;
  strokeColor: string;
  align: CanvasTextAlign;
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

function hasPixelAdjustments(adj: AdjustmentValues): boolean {
  return (
    adj.brightness !== 0 ||
    adj.contrast !== 0 ||
    adj.saturation !== 0 ||
    adj.exposure !== 0 ||
    adj.temperature !== 0 ||
    adj.tint !== 0 ||
    adj.grayscale ||
    adj.vignette > 0 ||
    Math.max(1, Math.round(adj.pixelate)) > 1
  );
}

export function applyPixelAdjustments(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  adj: AdjustmentValues,
  maskRgba?: Uint8ClampedArray
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba.length);
  if (!hasPixelAdjustments(adj)) {
    out.set(srcRgba);
    return out;
  }

  const bright = (adj.brightness / 100) * 255;
  const expGain = Math.pow(2, adj.exposure / 50);
  const contrastFactor = adj.contrast === 0 ? 1 : (259 * (adj.contrast * 2.55 + 255)) / (255 * (259 - adj.contrast * 2.55));
  const satFactor = 1 + adj.saturation / 100;
  const tempShift = adj.temperature * 0.7;
  const tintShift = adj.tint * 0.6;
  const vigStrength = adj.vignette / 100;
  const block = Math.max(1, Math.round(adj.pixelate));

  const rLut = new Float64Array(256);
  const gLut = new Float64Array(256);
  const bLut = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    rLut[i] = contrastFactor * (i * expGain + bright + tempShift - 128) + 128;
    gLut[i] = contrastFactor * (i * expGain + bright - tintShift - 128) + 128;
    bLut[i] = contrastFactor * (i * expGain + bright - tempShift - 128) + 128;
  }

  const hasGrayscale = adj.grayscale;
  const hasSat = !hasGrayscale && adj.saturation !== 0;
  const hasVignette = vigStrength > 0;
  const hasPixelate = block > 1;
  const hasMask = maskRgba !== undefined;

  if (!hasGrayscale && !hasSat && !hasVignette && !hasPixelate && !hasMask) {
    const rU8 = new Uint8Array(256);
    const gU8 = new Uint8Array(256);
    const bU8 = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const rv = rLut[i];
      const gv = gLut[i];
      const bv = bLut[i];
      rU8[i] = rv <= 0 ? 0 : rv >= 255 ? 255 : (rv + 0.5) | 0;
      gU8[i] = gv <= 0 ? 0 : gv >= 255 ? 255 : (gv + 0.5) | 0;
      bU8[i] = bv <= 0 ? 0 : bv >= 255 ? 255 : (bv + 0.5) | 0;
    }
    for (let i = 0, len = srcRgba.length; i < len; i += 4) {
      out[i] = rU8[srcRgba[i]];
      out[i + 1] = gU8[srcRgba[i + 1]];
      out[i + 2] = bU8[srcRgba[i + 2]];
      out[i + 3] = srcRgba[i + 3];
    }
    return out;
  }

  const needsLuma = hasGrayscale || hasSat;
  const cx = w / 2;
  const cy = h / 2;
  const maxDistSq = cx * cx + cy * cy || 1;
  const vigScale = (vigStrength * 0.9) / maxDistSq;
  const halfBlock = block >> 1;

  let sxOffsets: Int32Array | null = null;
  if (hasPixelate) {
    sxOffsets = new Int32Array(w);
    const maxX = w - 1;
    for (let x = 0; x < w; x++) {
      const sx = Math.floor(x / block) * block + halfBlock;
      sxOffsets[x] = (sx < maxX ? sx : maxX) * 4;
    }
  }

  const rowStride = w * 4;
  for (let y = 0; y < h; y++) {
    const rowOffset = y * rowStride;
    const sy = hasPixelate ? Math.min(h - 1, Math.floor(y / block) * block + halfBlock) : y;
    const srcRowOffset = sy * rowStride;
    const dy = y - cy;
    const dySq = dy * dy;

    for (let x = 0, idx = rowOffset; x < w; x++, idx += 4) {
      let maskAlpha = 1;
      if (hasMask) {
        const m = maskRgba[idx];
        if (m === 255) {
          out[idx] = srcRgba[idx];
          out[idx + 1] = srcRgba[idx + 1];
          out[idx + 2] = srcRgba[idx + 2];
          out[idx + 3] = srcRgba[idx + 3];
          continue;
        }
        if (m > 0) {
          maskAlpha = 1 - m / 255;
        }
      }

      const sIdx = sxOffsets ? srcRowOffset + sxOffsets[x] : idx;
      let r = rLut[srcRgba[sIdx]];
      let g = gLut[srcRgba[sIdx + 1]];
      let b = bLut[srcRgba[sIdx + 2]];

      if (needsLuma) {
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        if (hasGrayscale) {
          r = g = b = gray;
        } else {
          r = gray + (r - gray) * satFactor;
          g = gray + (g - gray) * satFactor;
          b = gray + (b - gray) * satFactor;
        }
      }

      if (hasVignette) {
        const dx = x - cx;
        const rawFactor = 1 - (dx * dx + dySq) * vigScale;
        const factor = rawFactor > 0 ? rawFactor : 0;
        r *= factor;
        g *= factor;
        b *= factor;
      }

      const nr = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
      const ng = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
      const nb = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;

      if (maskAlpha >= 1) {
        out[idx] = nr;
        out[idx + 1] = ng;
        out[idx + 2] = nb;
      } else {
        const invAlpha = 1 - maskAlpha;
        out[idx] = (srcRgba[idx] * invAlpha + nr * maskAlpha + 0.5) | 0;
        out[idx + 1] = (srcRgba[idx + 1] * invAlpha + ng * maskAlpha + 0.5) | 0;
        out[idx + 2] = (srcRgba[idx + 2] * invAlpha + nb * maskAlpha + 0.5) | 0;
      }
      out[idx + 3] = srcRgba[idx + 3];
    }
  }
  return out;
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

  if (!hasPixelAdjustments(adj)) {
    return working;
  }

  const srcData = wctx.getImageData(0, 0, w, h);
  const maskData = maskCanvas ? maskCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data : undefined;
  const adjusted = applyPixelAdjustments(srcData.data, w, h, adj, maskData);

  wctx.putImageData(new ImageData(adjusted as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
  return working;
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

export function drawTextOnCanvas(src: HTMLCanvasElement, opts: TextOverlayOptions): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext("2d")!;
  ctx.drawImage(src, 0, 0);

  if (!opts.text.trim()) return out;
  const x = (opts.xPct / 100) * src.width;
  const y = (opts.yPct / 100) * src.height;
  ctx.font = `700 ${opts.fontSize}px "${opts.fontFamily}", 'DM Sans', sans-serif`;
  ctx.textAlign = opts.align;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  if (opts.strokeColor !== "none") {
    ctx.strokeStyle = opts.strokeColor;
    ctx.lineWidth = Math.max(2, opts.fontSize * 0.12);
    ctx.strokeText(opts.text, x, y);
  }
  ctx.fillStyle = opts.color;
  ctx.fillText(opts.text, x, y);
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
