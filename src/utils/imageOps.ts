export type ResizeMode = "fit" | "fill" | "stretch";
export type ExpandBgMode = "transparent" | "solid" | "edge";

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

export function applyPixelAdjustments(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  adj: AdjustmentValues,
  maskRgba?: Uint8ClampedArray
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba.length);
  const bright = (adj.brightness / 100) * 255;
  const expGain = Math.pow(2, adj.exposure / 50);
  const contrastFactor = adj.contrast === 0 ? 1 : (259 * (adj.contrast * 2.55 + 255)) / (255 * (259 - adj.contrast * 2.55));
  const satFactor = 1 + adj.saturation / 100;
  const tempShift = adj.temperature * 0.7;
  const tintShift = adj.tint * 0.6;
  const vigStrength = adj.vignette / 100;
  const block = Math.max(1, Math.round(adj.pixelate));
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

      r = contrastFactor * (r - 128) + 128;
      g = contrastFactor * (g - 128) + 128;
      b = contrastFactor * (b - 128) + 128;

      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      if (adj.grayscale) {
        r = g = b = gray;
      } else if (adj.saturation !== 0) {
        r = gray + (r - gray) * satFactor;
        g = gray + (g - gray) * satFactor;
        b = gray + (b - gray) * satFactor;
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
  const wctx = working.getContext("2d")!;
  if (adj.blur > 0) wctx.filter = `blur(${adj.blur}px)`;
  wctx.drawImage(src, 0, 0);
  wctx.filter = "none";

  const srcData = wctx.getImageData(0, 0, w, h);
  const maskData = maskCanvas ? maskCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data : undefined;
  const adjusted = applyPixelAdjustments(srcData.data, w, h, adj, maskData);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(adjusted), w, h), 0, 0);
  return out;
}

export function expandCanvasForOutpaint(
  src: HTMLCanvasElement,
  targetW: number,
  targetH: number,
  anchorX: 0 | 1 | 2,
  anchorY: 0 | 1 | 2,
  bgMode: ExpandBgMode,
  solidColor = "#000000"
): { canvas: HTMLCanvasElement; mask: HTMLCanvasElement; offsetX: number; offsetY: number } {
  const w = Math.max(src.width, Math.round(targetW));
  const h = Math.max(src.height, Math.round(targetH));
  const offsetX = Math.round(((w - src.width) * anchorX) / 2);
  const offsetY = Math.round(((h - src.height) * anchorY) / 2);

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;

  if (bgMode === "solid") {
    ctx.fillStyle = solidColor;
    ctx.fillRect(0, 0, w, h);
  } else if (bgMode === "edge") {
    // Mirror-reflect border strips outward for natural local color/texture continuity
    const temp = document.createElement("canvas");
    temp.width = w;
    temp.height = h;
    const tctx = temp.getContext("2d")!;
    tctx.drawImage(src, offsetX, offsetY);

    if (offsetX > 0) {
      tctx.save();
      tctx.translate(offsetX * 2, 0);
      tctx.scale(-1, 1);
      tctx.drawImage(src, 0, 0, Math.min(src.width, offsetX), src.height, 0, offsetY, Math.min(src.width, offsetX), src.height);
      tctx.restore();
    }
    const rightGap = w - (offsetX + src.width);
    if (rightGap > 0) {
      const sw = Math.min(src.width, rightGap);
      tctx.save();
      tctx.translate((offsetX + src.width) * 2, 0);
      tctx.scale(-1, 1);
      tctx.drawImage(src, src.width - sw, 0, sw, src.height, offsetX + src.width - sw, offsetY, sw, src.height);
      tctx.restore();
    }
    if (offsetY > 0) {
      const sh = Math.min(src.height, offsetY);
      tctx.save();
      tctx.translate(0, offsetY * 2);
      tctx.scale(1, -1);
      tctx.drawImage(temp, 0, offsetY, w, sh, 0, offsetY, w, sh);
      tctx.restore();
    }
    const bottomGap = h - (offsetY + src.height);
    if (bottomGap > 0) {
      const sh = Math.min(src.height, bottomGap);
      tctx.save();
      tctx.translate(0, (offsetY + src.height) * 2);
      tctx.scale(1, -1);
      tctx.drawImage(temp, 0, offsetY + src.height - sh, w, sh, 0, offsetY + src.height - sh, w, sh);
      tctx.restore();
    }

    ctx.filter = "blur(10px)";
    ctx.drawImage(temp, 0, 0);
    ctx.filter = "none";
  }
  ctx.drawImage(src, offsetX, offsetY);

  // Inset the preserved white mask by 3px on expanded edges so feathering blends across the seam cleanly
  const insetL = offsetX > 0 ? Math.min(3, Math.floor(src.width / 4)) : 0;
  const insetR = offsetX + src.width < w ? Math.min(3, Math.floor(src.width / 4)) : 0;
  const insetT = offsetY > 0 ? Math.min(3, Math.floor(src.height / 4)) : 0;
  const insetB = offsetY + src.height < h ? Math.min(3, Math.floor(src.height / 4)) : 0;

  const mask = document.createElement("canvas");
  mask.width = w;
  mask.height = h;
  const mctx = mask.getContext("2d")!;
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

export function drawTextOnCanvas(src: HTMLCanvasElement, opts: TextOverlayOptions): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext("2d")!;
  ctx.drawImage(src, 0, 0);

  if (!opts.text.trim()) return out;
  const x = (opts.xPct / 100) * src.width;
  const y = (opts.yPct / 100) * src.height;
  ctx.font = `700 ${opts.fontSize}px 'Manrope', 'DM Sans', sans-serif`;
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
