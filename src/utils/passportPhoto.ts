/**
 * Pure, on-device Passport & ID photo framing, biometric compliance evaluation,
 * canvas guide drawing, and 4x6 print sheet tiling utilities.
 */

import {
  DEFAULT_CUTOUT_TRANSFORM,
  PASSPORT_CANVAS_PRESETS,
  mapPointToCutoutCanvas,
  type CutoutBackdropMode,
  type CutoutBounds,
  type CutoutCanvasPresetDefinition,
  type CutoutTransformOptions,
  type PassportBiometricSpec
} from "./cutout";
import type { DetectedFace } from "./faceRestore";

export type PassportPresetDefinition = CutoutCanvasPresetDefinition & {
  category: "passport";
  width: number;
  height: number;
  dpi: number;
  physicalLabel: string;
  biometrics: PassportBiometricSpec;
};

export interface PassportBackdropSwatch {
  id: string;
  label: string;
  hex: string;
}

export const PASSPORT_BACKDROP_SWATCHES: ReadonlyArray<PassportBackdropSwatch> = [
  { id: "white", label: "White", hex: "#ffffff" },
  { id: "off-white", label: "Off-White", hex: "#f5f4f0" },
  { id: "light-gray", label: "Light Gray", hex: "#e5e7eb" },
  { id: "light-blue", label: "Light Blue", hex: "#dbeafe" }
];

/** Matches `print-4x6` in `src/utils/exportPack.ts` (4x6 in at 300 DPI). */
export const PRINT_SHEET_4X6_WIDTH = 1200;
export const PRINT_SHEET_4X6_HEIGHT = 1800;
export const PRINT_SHEET_4X6_DPI = 300;

export function getPassportPresetById(id: string): PassportPresetDefinition | null {
  const found = PASSPORT_CANVAS_PRESETS.find(p => p.id === id);
  if (!found || !found.width || !found.height || !found.biometrics) return null;
  return found as PassportPresetDefinition;
}

export function isPassportCanvasPresetId(id: string): boolean {
  return getPassportPresetById(id) !== null;
}

export interface EstimatedHeadMetrics {
  crownY: number;
  chinY: number;
  eyeMidX: number;
  eyeMidY: number;
  faceCenterX: number;
  headHeight: number;
}

/**
 * Estimates full head vertical bounds (crown to chin) and eye midpoint in source image coordinates
 * from a YuNet `DetectedFace` bounding box and 5-point landmarks, optionally incorporating
 * the cutout matte's top edge when it plausibly represents hair/crown above the forehead.
 */
export function estimateHeadMetricsFromFace(
  face: DetectedFace,
  matteBounds?: CutoutBounds | null
): EstimatedHeadMetrics {
  const boxH = Math.max(1, face.y2 - face.y1);
  const leftEye = face.landmarks[0];
  const rightEye = face.landmarks[1];
  const eyeMidX = (leftEye.x + rightEye.x) / 2;
  const eyeMidY = (leftEye.y + rightEye.y) / 2;
  const faceCenterX = (face.x1 + face.x2) / 2;
  const chinY = face.y2;

  // YuNet's face box starts around the brow/forehead; full crown is ~26% of boxH above y1.
  const geometricCrownY = Math.min(face.y1 - boxH * 0.26, eyeMidY - Math.max(1, chinY - eyeMidY) * 1.02);

  let crownY = geometricCrownY;
  if (matteBounds && matteBounds.height > 0) {
    const matteTop = matteBounds.y;
    const aboveBrow = face.y1 - matteTop;
    // Use the matte's top hair edge when it sits plausibly above the forehead (5%..75% of face box height).
    if (aboveBrow >= boxH * 0.05 && aboveBrow <= boxH * 0.75) {
      crownY = Math.min(geometricCrownY, matteTop);
    }
  }

  const headHeight = Math.max(1, chinY - crownY);
  return {
    crownY,
    chinY,
    eyeMidX,
    eyeMidY,
    faceCenterX,
    headHeight
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Computes `CutoutTransformOptions` that scales and positions the portrait so the detected face
 * sits centered horizontally with head height and eye-line inside the preset's biometric zones.
 */
export function computePassportAutoFrameTransform(
  face: DetectedFace,
  preset: PassportPresetDefinition,
  srcW: number,
  srcH: number,
  outW: number = preset.width,
  outH: number = preset.height,
  matteBounds?: CutoutBounds | null
): CutoutTransformOptions {
  if (srcW <= 0 || srcH <= 0 || outW <= 0 || outH <= 0) {
    return { ...DEFAULT_CUTOUT_TRANSFORM };
  }

  const metrics = estimateHeadMetricsFromFace(face, matteBounds);
  const bio = preset.biometrics;

  const targetHeadPx = bio.targetHeadHeightRatio * outH;
  const rawScale = targetHeadPx / Math.max(1, metrics.headHeight);
  const scale = Math.round(clamp(rawScale, 0.1, 4) * 100) / 100;

  // Center horizontally on the eyes (slightly stabilized with face box center).
  const anchorX = metrics.eyeMidX * 0.75 + metrics.faceCenterX * 0.25;
  const targetCanvasX = outW / 2;
  const offsetX = Math.round(targetCanvasX - ((anchorX - srcW / 2) * scale + outW / 2));

  // Position vertically so eye line hits targetEyeY, while ensuring crown stays within [crownYMin, crownYMax].
  const targetEyeCanvasY = bio.targetEyeY * outH;
  let offsetY = targetEyeCanvasY - ((metrics.eyeMidY - srcH / 2) * scale + outH / 2);

  const mappedCrownY = (metrics.crownY - srcH / 2) * scale + outH / 2 + offsetY;
  const minCrownPx = bio.crownYMin * outH;
  const maxCrownPx = bio.crownYMax * outH;
  if (mappedCrownY < minCrownPx) {
    const shift = minCrownPx - mappedCrownY;
    const maxEyeShift = Math.max(0, bio.eyeYMax * outH - targetEyeCanvasY);
    offsetY += Math.min(shift, maxEyeShift);
  } else if (mappedCrownY > maxCrownPx) {
    const shift = mappedCrownY - maxCrownPx;
    const maxEyeShift = Math.max(0, targetEyeCanvasY - bio.eyeYMin * outH);
    offsetY -= Math.min(shift, maxEyeShift);
  }

  return {
    offsetX,
    offsetY: Math.round(offsetY),
    scale,
    rotationDeg: 0,
    flipH: false,
    flipV: false
  };
}

export type PassportCheckStatus = "pass" | "warn" | "manual";

export interface PassportComplianceCheck {
  id: "headHeight" | "eyeLine" | "backdrop";
  status: PassportCheckStatus;
  label: string;
}

export interface PassportComplianceReport {
  checks: [PassportComplianceCheck, PassportComplianceCheck, PassportComplianceCheck];
  allPassed: boolean;
  mappedHeadHeightRatio: number | null;
  mappedEyeYRatio: number | null;
  mappedCrownYRatio: number | null;
}

export interface EvaluatePassportComplianceParams {
  preset: PassportPresetDefinition;
  face: DetectedFace | null;
  matteBounds?: CutoutBounds | null;
  srcW: number;
  srcH: number;
  outW: number;
  outH: number;
  transform: CutoutTransformOptions;
  backdropMode: CutoutBackdropMode;
  backdropSolidColor: string;
}

function normalizeHex(hex: string): string {
  const cleaned = hex.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(cleaned)) {
    return `#${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}${cleaned[3]}${cleaned[3]}`;
  }
  return cleaned;
}

function hexLuminanceAndSaturation(hex: string): { l: number; s: number } | null {
  const norm = normalizeHex(hex);
  if (!/^#[0-9a-f]{6}$/.test(norm)) return null;
  const r = parseInt(norm.slice(1, 3), 16) / 255;
  const g = parseInt(norm.slice(3, 5), 16) / 255;
  const b = parseInt(norm.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { l, s };
}

export function isPassportBackdropCompliant(
  preset: PassportPresetDefinition,
  backdropMode: CutoutBackdropMode,
  solidColor: string
): boolean {
  if (backdropMode !== "solid") return false;
  const norm = normalizeHex(solidColor);
  if (preset.biometrics.compliantBackdropColors.includes(norm)) {
    return true;
  }
  // Allow near-white custom colors (luminance >= 0.94, low saturation) for all presets.
  const ls = hexLuminanceAndSaturation(norm);
  if (!ls) return false;
  return ls.l >= 0.94 && ls.s <= 0.12;
}

/**
 * Evaluates live head-height, eye-line, and backdrop compliance for the current transform and backdrop.
 * Runs in O(1) arithmetic so dragging/scaling updates indicators immediately with zero lag.
 */
export function evaluatePassportCompliance(
  params: EvaluatePassportComplianceParams
): PassportComplianceReport {
  const {
    preset,
    face,
    matteBounds,
    srcW,
    srcH,
    outW,
    outH,
    transform,
    backdropMode,
    backdropSolidColor
  } = params;
  const bio = preset.biometrics;

  const backdropPass = isPassportBackdropCompliant(preset, backdropMode, backdropSolidColor);
  const backdropCheck: PassportComplianceCheck = {
    id: "backdrop",
    status: backdropPass ? "pass" : "warn",
    label: backdropPass
      ? bio.backdropRequirementLabel
      : backdropMode !== "solid"
        ? "Switch backdrop to Solid"
        : `Use ${bio.backdropRequirementLabel.toLowerCase()}`
  };

  if (!face || srcW <= 0 || srcH <= 0 || outW <= 0 || outH <= 0) {
    return {
      checks: [
        { id: "headHeight", status: "manual", label: "Align head to oval guides" },
        { id: "eyeLine", status: "manual", label: "Align eyes to eye-line band" },
        backdropCheck
      ],
      allPassed: false,
      mappedHeadHeightRatio: null,
      mappedEyeYRatio: null,
      mappedCrownYRatio: null
    };
  }

  const metrics = estimateHeadMetricsFromFace(face, matteBounds);
  const mappedCrown = mapPointToCutoutCanvas(
    { x: metrics.faceCenterX, y: metrics.crownY },
    srcW,
    srcH,
    transform,
    outW,
    outH
  );
  const mappedChin = mapPointToCutoutCanvas(
    { x: metrics.faceCenterX, y: metrics.chinY },
    srcW,
    srcH,
    transform,
    outW,
    outH
  );
  const mappedEye = mapPointToCutoutCanvas(
    { x: metrics.eyeMidX, y: metrics.eyeMidY },
    srcW,
    srcH,
    transform,
    outW,
    outH
  );

  const headHeightRatio = Math.hypot(mappedChin.x - mappedCrown.x, mappedChin.y - mappedCrown.y) / outH;
  const eyeYRatio = mappedEye.y / outH;
  const crownYRatio = mappedCrown.y / outH;
  const centerXOffsetRatio = Math.abs(mappedEye.x - outW / 2) / outW;

  const headInRange =
    headHeightRatio >= bio.headHeightRatioMin && headHeightRatio <= bio.headHeightRatioMax;
  const headCheck: PassportComplianceCheck = {
    id: "headHeight",
    status: headInRange ? "pass" : "warn",
    label: headInRange
      ? "Head height in range"
      : headHeightRatio < bio.headHeightRatioMin
        ? "Head too small — scale up"
        : "Head too large — scale down"
  };

  const eyeInBand = eyeYRatio >= bio.eyeYMin && eyeYRatio <= bio.eyeYMax;
  const centeredX = centerXOffsetRatio <= bio.maxCenterOffsetXRatio;
  const eyeAligned = eyeInBand && centeredX;
  const eyeCheck: PassportComplianceCheck = {
    id: "eyeLine",
    status: eyeAligned ? "pass" : "warn",
    label: eyeAligned
      ? "Eye line aligned"
      : !eyeInBand
        ? eyeYRatio < bio.eyeYMin
          ? "Eyes too high — move down"
          : "Eyes too low — move up"
        : "Center face on vertical axis"
  };

  return {
    checks: [headCheck, eyeCheck, backdropCheck],
    allPassed: headCheck.status === "pass" && eyeCheck.status === "pass" && backdropCheck.status === "pass",
    mappedHeadHeightRatio: headHeightRatio,
    mappedEyeYRatio: eyeYRatio,
    mappedCrownYRatio: crownYRatio
  };
}

export interface PrintSheetTileRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PrintSheetLayout {
  sheetWidth: number;
  sheetHeight: number;
  dpi: number;
  cols: number;
  rows: number;
  count: number;
  gapX: number;
  gapY: number;
  tiles: PrintSheetTileRect[];
}

/**
 * Computes an exact 1:1 physical-scale tiling layout on a 4x6 inch (1200x1800 px @ 300 DPI) sheet.
 * For 600x600 (2x2 in) photos, tiles 2x3 = 6 copies edge-to-edge (exact 1200x1800).
 * For 413x531 (35x45 mm) photos, tiles 2x3 = 6 copies with clean cutting gaps and centered margins.
 */
export function computePrintSheetLayout(
  photoWidth: number,
  photoHeight: number,
  sheetWidth: number = PRINT_SHEET_4X6_WIDTH,
  sheetHeight: number = PRINT_SHEET_4X6_HEIGHT,
  dpi: number = PRINT_SHEET_4X6_DPI
): PrintSheetLayout {
  const pw = Math.max(1, Math.round(photoWidth));
  const ph = Math.max(1, Math.round(photoHeight));
  const sw = Math.max(pw, Math.round(sheetWidth));
  const sh = Math.max(ph, Math.round(sheetHeight));

  const cols = Math.max(1, Math.floor(sw / pw));
  const rows = Math.max(1, Math.floor(sh / ph));

  const freeX = sw - cols * pw;
  const freeY = sh - rows * ph;
  const desiredGap = 24;
  const gapX = cols > 1 ? Math.min(desiredGap, Math.floor(freeX / (cols + 1))) : 0;
  const gapY = rows > 1 ? Math.min(desiredGap, Math.floor(freeY / (rows + 1))) : 0;

  const totalW = cols * pw + Math.max(0, cols - 1) * gapX;
  const totalH = rows * ph + Math.max(0, rows - 1) * gapY;
  const startX = Math.floor((sw - totalW) / 2);
  const startY = Math.floor((sh - totalH) / 2);

  const tiles: PrintSheetTileRect[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tiles.push({
        x: startX + c * (pw + gapX),
        y: startY + r * (ph + gapY),
        width: pw,
        height: ph
      });
    }
  }

  return {
    sheetWidth: sw,
    sheetHeight: sh,
    dpi,
    cols,
    rows,
    count: tiles.length,
    gapX,
    gapY,
    tiles
  };
}

/**
 * Renders a 4x6 inch (1200x1800 px @ 300 DPI) printable sheet containing exact-scale tiled copies
 * of `photoCanvas` with thin corner crop marks. Never includes biometric overlay guides.
 */
export function renderPassportPrintSheet(
  photoCanvas: HTMLCanvasElement,
  preset: Pick<PassportPresetDefinition, "width" | "height">,
  targetCanvas?: HTMLCanvasElement
): { canvas: HTMLCanvasElement; layout: PrintSheetLayout } {
  const layout = computePrintSheetLayout(preset.width, preset.height);
  const canvas = targetCanvas ?? document.createElement("canvas");
  canvas.width = layout.sheetWidth;
  canvas.height = layout.sheetHeight;
  const ctx = canvas.getContext("2d")!;

  // Pure white print paper background
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, layout.sheetWidth, layout.sheetHeight);

  // Draw each exact-scale copy
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  for (const tile of layout.tiles) {
    ctx.drawImage(photoCanvas, 0, 0, photoCanvas.width, photoCanvas.height, tile.x, tile.y, tile.width, tile.height);
  }

  // Draw thin corner crop marks for every tile
  ctx.save();
  ctx.strokeStyle = "rgba(75, 85, 99, 0.75)";
  ctx.lineWidth = 1.5;
  ctx.lineCap = "square";
  const markLen = 18;
  const hasOuterGap = layout.gapX >= 10 && layout.gapY >= 10;

  for (const tile of layout.tiles) {
    const x0 = tile.x;
    const y0 = tile.y;
    const x1 = tile.x + tile.width;
    const y1 = tile.y + tile.height;

    // Subtle hairline border around each tile when spaced on white paper
    if (hasOuterGap) {
      ctx.save();
      ctx.strokeStyle = "rgba(156, 163, 175, 0.35)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, tile.width - 1, tile.height - 1);
      ctx.restore();
    }

    // Corner L-marks positioned cleanly at tile corners (inward when edge-to-edge, outward+inward when spaced)
    const dir = hasOuterGap ? -1 : 1;
    const offset = hasOuterGap ? 4 : 0;
    const len = markLen;

    ctx.beginPath();
    // Top-left
    ctx.moveTo(x0 + dir * offset, y0 + dir * (offset + len));
    ctx.lineTo(x0 + dir * offset, y0 + dir * offset);
    ctx.lineTo(x0 + dir * (offset + len), y0 + dir * offset);
    // Top-right
    ctx.moveTo(x1 - dir * (offset + len), y0 + dir * offset);
    ctx.lineTo(x1 - dir * offset, y0 + dir * offset);
    ctx.lineTo(x1 - dir * offset, y0 + dir * (offset + len));
    // Bottom-left
    ctx.moveTo(x0 + dir * offset, y1 - dir * (offset + len));
    ctx.lineTo(x0 + dir * offset, y1 - dir * offset);
    ctx.lineTo(x0 + dir * (offset + len), y1 - dir * offset);
    // Bottom-right
    ctx.moveTo(x1 - dir * (offset + len), y1 - dir * offset);
    ctx.lineTo(x1 - dir * offset, y1 - dir * offset);
    ctx.lineTo(x1 - dir * offset, y1 - dir * (offset + len));
    ctx.stroke();
  }

  ctx.restore();
  return { canvas, layout };
}

/**
 * Draws biometric passport framing guides on the Cutout overlay canvas:
 * vertical center axis, translucent crown band, eye-line band, dashed chin line, and head oval.
 */
export function drawPassportBiometricGuides(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  preset: PassportPresetDefinition,
  invScale: number
): void {
  const bio = preset.biometrics;
  const lineW = Math.max(1, 1.15 * invScale);
  const dash = [5 * invScale, 4 * invScale];

  ctx.save();

  // 1. Faint vertical center axis
  ctx.strokeStyle = "rgba(112, 223, 185, 0.42)";
  ctx.lineWidth = lineW;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.stroke();

  // Helper for right-aligned monospace pill label
  const fontSize = Math.max(9, Math.round(9.5 * invScale));
  const drawTag = (text: string, centerY: number) => {
    ctx.save();
    ctx.font = `600 ${fontSize}px 'DM Mono', monospace`;
    const textW = ctx.measureText(text).width;
    const padX = 5 * invScale;
    const padY = 2.5 * invScale;
    const boxW = textW + padX * 2;
    const boxH = fontSize + padY * 2;
    const bx = w - boxW - 8 * invScale;
    const by = clamp(centerY - boxH / 2, 2 * invScale, h - boxH - 2 * invScale);
    ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
    ctx.fillRect(bx, by, boxW, boxH);
    ctx.fillStyle = "#1b7a58";
    ctx.textBaseline = "middle";
    ctx.fillText(text, bx + padX, by + boxH / 2);
    ctx.restore();
  };

  // 2. Crown zone band
  const crownTop = bio.crownYMin * h;
  const crownBot = bio.crownYMax * h;
  ctx.fillStyle = "rgba(112, 223, 185, 0.11)";
  ctx.fillRect(0, crownTop, w, crownBot - crownTop);
  ctx.strokeStyle = "rgba(82, 196, 144, 0.65)";
  ctx.lineWidth = lineW;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(0, crownTop);
  ctx.lineTo(w, crownTop);
  ctx.moveTo(0, crownBot);
  ctx.lineTo(w, crownBot);
  ctx.stroke();
  drawTag("CROWN", (crownTop + crownBot) / 2);

  // 3. Eye-line band
  const eyeTop = bio.eyeYMin * h;
  const eyeBot = bio.eyeYMax * h;
  ctx.fillStyle = "rgba(112, 223, 185, 0.11)";
  ctx.fillRect(0, eyeTop, w, eyeBot - eyeTop);
  ctx.strokeStyle = "rgba(82, 196, 144, 0.65)";
  ctx.lineWidth = lineW;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(0, eyeTop);
  ctx.lineTo(w, eyeTop);
  ctx.moveTo(0, eyeBot);
  ctx.lineTo(w, eyeBot);
  ctx.stroke();
  drawTag("EYE LINE", (eyeTop + eyeBot) / 2);

  // 4. Chin line
  const chinY = bio.chinYTarget * h;
  ctx.strokeStyle = "rgba(82, 196, 144, 0.72)";
  ctx.lineWidth = lineW;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(0, chinY);
  ctx.lineTo(w, chinY);
  ctx.stroke();
  drawTag("CHIN", chinY);

  // 5. Subtle head oval centered on the vertical axis
  const ovalTop = bio.targetCrownY * h;
  const ovalBottom = bio.chinYTarget * h;
  const ovalCy = (ovalTop + ovalBottom) / 2;
  const ovalRy = Math.max(4, (ovalBottom - ovalTop) / 2);
  const ovalRx = ovalRy * 0.74;
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(82, 196, 144, 0.72)";
  ctx.lineWidth = Math.max(1.2, 1.5 * invScale);
  ctx.beginPath();
  ctx.ellipse(w / 2, ovalCy, ovalRx, ovalRy, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}
