import { Fragment } from "react";
import type { AdjustmentValues } from "../utils/imageOps";
import {
  COLOR_SLIDER_GROUPS,
  formatSignedValue,
  type ColorSliderSpec,
  type NumericAdjustmentKey
} from "../utils/colorSliders";

export interface ColorToneControlsProps {
  adjustments: AdjustmentValues;
  onChange: (patch: Partial<AdjustmentValues>) => void;
  layout: "column" | "grid";
  disabled?: boolean;
  showChangedHighlight?: boolean;
  formatSigned?: boolean;
  labelOverrides?: Partial<Record<NumericAdjustmentKey, string>>;
}

function formatSliderValue(spec: ColorSliderSpec, value: number, formatSigned: boolean): string {
  const numText = formatSigned && spec.signed ? formatSignedValue(value) : String(value);
  return spec.unit ? `${numText}${spec.unit}` : numText;
}

export function ColorToneControls({
  adjustments,
  onChange,
  layout,
  disabled = false,
  showChangedHighlight = false,
  formatSigned = true,
  labelOverrides
}: ColorToneControlsProps) {
  if (layout === "column") {
    return (
      <>
        {COLOR_SLIDER_GROUPS.map(group => (
          <div key={group.id} className="tone-group">
            {group.label && <div className="tone-group-label">{group.label}</div>}
            <div className="adj-sliders-col">
              {group.sliders.map(spec => {
                const value = adjustments[spec.key];
                const label = labelOverrides?.[spec.key] ?? spec.label;
                const formatted = formatSliderValue(spec, value, formatSigned);
                const isChanged = showChangedHighlight && value !== spec.defaultValue;
                return (
                  <label key={spec.key} className="slider-field">
                    <span>
                      {label} <b className={isChanged ? "changed" : undefined}>{formatted}</b>
                    </span>
                    <input
                      type="range"
                      min={spec.min}
                      max={spec.max}
                      value={value}
                      disabled={disabled}
                      onChange={e => onChange({ [spec.key]: Number(e.target.value) })}
                    />
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </>
    );
  }

  return (
    <>
      {COLOR_SLIDER_GROUPS.map(group => (
        <Fragment key={group.id}>
          {group.label && <div className="tone-group-label">{group.label}</div>}
          <div className="adj-sliders">
            {group.sliders.map(spec => {
              const value = adjustments[spec.key];
              const label = labelOverrides?.[spec.key] ?? spec.label;
              const formatted = formatSliderValue(spec, value, formatSigned);
              const isChanged = showChangedHighlight && value !== spec.defaultValue;
              return (
                <label key={spec.key}>
                  {label} <b className={isChanged ? "changed" : undefined}>{formatted}</b>
                  <input
                    type="range"
                    min={spec.min}
                    max={spec.max}
                    value={value}
                    disabled={disabled}
                    onChange={e => onChange({ [spec.key]: Number(e.target.value) })}
                  />
                </label>
              );
            })}
          </div>
        </Fragment>
      ))}
    </>
  );
}
