import type { AdjustmentValues } from "./imageOps";

export type NumericAdjustmentKey = {
  [K in keyof AdjustmentValues]-?: AdjustmentValues[K] extends number ? K : never;
}[keyof AdjustmentValues];

export interface ColorSliderSpec {
  key: NumericAdjustmentKey;
  label: string;
  min: number;
  max: number;
  defaultValue: number;
  signed: boolean;
  unit?: string;
}

export interface ColorSliderGroup {
  id: string;
  label?: string;
  sliders: readonly ColorSliderSpec[];
}

export const COLOR_SLIDER_GROUPS: readonly ColorSliderGroup[] = [
  {
    id: "tone-recovery",
    label: "Tone Recovery",
    sliders: [
      { key: "shadows", label: "Shadows", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "highlights", label: "Highlights", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "whites", label: "Whites", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "blacks", label: "Blacks", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "vibrance", label: "Vibrance", min: -100, max: 100, defaultValue: 0, signed: true }
    ]
  },
  {
    id: "basic-effects",
    sliders: [
      { key: "brightness", label: "Brightness", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "contrast", label: "Contrast", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "saturation", label: "Saturation", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "exposure", label: "Exposure", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "temperature", label: "Temp", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "tint", label: "Tint", min: -100, max: 100, defaultValue: 0, signed: true },
      { key: "vignette", label: "Vignette", min: 0, max: 100, defaultValue: 0, signed: false, unit: "%" },
      { key: "blur", label: "Blur", min: 0, max: 20, defaultValue: 0, signed: false, unit: "px" },
      { key: "pixelate", label: "Pixelate", min: 1, max: 40, defaultValue: 1, signed: false, unit: "px" }
    ]
  }
];

export function formatSignedValue(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}
