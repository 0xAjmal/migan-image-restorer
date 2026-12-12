import { isDefaultAdjustments, type AdjustmentValues } from "../utils/imageOps";
import { findMatchingPresetId, sanitizeAdjustments, type ColorPreset } from "../utils/colorPresets";

export interface ColorPresetSelectProps {
  adjustments: AdjustmentValues;
  presets: ColorPreset[];
  onSelectDefault: () => void;
  onSelectPreset: (adjustments: AdjustmentValues, preset: ColorPreset) => void;
  ariaLabel: string;
  defaultLabel: string;
  customLabel: string;
  value?: string;
  className?: string;
  disabled?: boolean;
}

export function ColorPresetSelect({
  adjustments,
  presets,
  onSelectDefault,
  onSelectPreset,
  ariaLabel,
  defaultLabel,
  customLabel,
  value,
  className,
  disabled = false
}: ColorPresetSelectProps) {
  const builtInPresets = presets.filter(p => p.builtIn);
  const savedPresets = presets.filter(p => !p.builtIn);
  const selectedValue = value ?? findMatchingPresetId(adjustments, presets);

  return (
    <select
      aria-label={ariaLabel}
      className={className}
      value={selectedValue}
      disabled={disabled}
      onChange={e => {
        const id = e.target.value;
        if (!id) {
          onSelectDefault();
          return;
        }
        const found = presets.find(p => p.id === id);
        if (found) {
          onSelectPreset(sanitizeAdjustments(found.adjustments), found);
        }
      }}
    >
      <option value="">
        {isDefaultAdjustments(adjustments) ? defaultLabel : customLabel}
      </option>
      <optgroup label="Built-in Presets">
        {builtInPresets.map(p => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </optgroup>
      {savedPresets.length > 0 && (
        <optgroup label="Saved Presets">
          {savedPresets.map(p => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
