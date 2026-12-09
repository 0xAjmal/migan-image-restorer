import type { Point } from "../types/document";
import type { Rect } from "./maskRoi";

export const TEXT_MIN_PCT = 2;
export const TEXT_MAX_PCT = 98;
export const DEFAULT_PAN_STEP = 32;
export const FAST_PAN_STEP = 80;

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

export function clampSplit(value: number): number {
  return clampNumber(value, 0, 100);
}

export function nextSplitFromKey(current: number, key: string, shiftKey: boolean): number | null {
  const step = shiftKey ? 10 : 1;
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return clampSplit(current - step);
    case "ArrowRight":
    case "ArrowUp":
      return clampSplit(current + step);
    case "Home":
      return 0;
    case "End":
      return 100;
    default:
      return null;
  }
}

export function clampRegionRect(rect: Rect, maxW: number, maxH: number, minSize = 2): Rect {
  const safeMaxW = Math.max(minSize, Math.floor(maxW));
  const safeMaxH = Math.max(minSize, Math.floor(maxH));
  const x = Math.round(clampNumber(rect.x, 0, Math.max(0, safeMaxW - minSize)));
  const y = Math.round(clampNumber(rect.y, 0, Math.max(0, safeMaxH - minSize)));
  const w = Math.round(clampNumber(rect.w, minSize, Math.max(minSize, safeMaxW - x)));
  const h = Math.round(clampNumber(rect.h, minSize, Math.max(minSize, safeMaxH - y)));
  return { x, y, w, h };
}

export function defaultRegionRect(maxW: number, maxH: number, minSize = 2): Rect {
  const w = Math.max(minSize, Math.round(maxW * 0.45));
  const h = Math.max(minSize, Math.round(maxH * 0.4));
  const x = Math.max(0, Math.round((maxW - w) / 2));
  const y = Math.max(0, Math.round((maxH - h) / 2));
  return clampRegionRect({ x, y, w, h }, maxW, maxH, minSize);
}

export function clampTextPct(value: number): number {
  return Math.round(clampNumber(value, TEXT_MIN_PCT, TEXT_MAX_PCT) * 10) / 10;
}

export function nextTextPosFromKey(
  current: Point,
  key: string,
  shiftKey: boolean
): Point | null {
  const step = shiftKey ? 5 : 1;
  switch (key) {
    case "ArrowLeft":
      return { x: clampTextPct(current.x - step), y: current.y };
    case "ArrowRight":
      return { x: clampTextPct(current.x + step), y: current.y };
    case "ArrowUp":
      return { x: current.x, y: clampTextPct(current.y - step) };
    case "ArrowDown":
      return { x: current.x, y: clampTextPct(current.y + step) };
    default:
      return null;
  }
}

export function nextPanFromKey(
  current: Point,
  key: string,
  shiftKey: boolean
): Point | null {
  const step = shiftKey ? FAST_PAN_STEP : DEFAULT_PAN_STEP;
  switch (key) {
    case "ArrowLeft":
      return { x: current.x - step, y: current.y };
    case "ArrowRight":
      return { x: current.x + step, y: current.y };
    case "ArrowUp":
      return { x: current.x, y: current.y - step };
    case "ArrowDown":
      return { x: current.x, y: current.y + step };
    default:
      return null;
  }
}
