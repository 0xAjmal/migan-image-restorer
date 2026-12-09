import { useId } from "react";
import { clampRegionRect } from "../utils/a11yControls";
import type { Rect } from "../utils/maskRoi";

interface RegionCoordinateControlsProps {
  mode: "box" | "crop";
  rect: Rect;
  maxWidth: number;
  maxHeight: number;
  disabled?: boolean;
  onChange: (nextRect: Rect) => void;
  onApply: () => void;
  onCancel?: () => void;
}

export function RegionCoordinateControls({
  mode,
  rect,
  maxWidth,
  maxHeight,
  disabled = false,
  onChange,
  onApply,
  onCancel
}: RegionCoordinateControlsProps) {
  const idPrefix = useId();
  const minSize = mode === "crop" ? 16 : 2;
  const safeMaxW = Math.max(minSize, maxWidth);
  const safeMaxH = Math.max(minSize, maxHeight);

  function updateField(field: keyof Rect, raw: string) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const next = clampRegionRect({ ...rect, [field]: parsed }, safeMaxW, safeMaxH, minSize);
    onChange(next);
  }

  return (
    <div className="insp-section" role="group" aria-label="Region Coordinates">
      <div className="insp-title">Region Coordinates</div>
      <div className="coord-grid">
        <div className="coord-field">
          <label htmlFor={`${idPrefix}-x`}>X (px)</label>
          <input
            id={`${idPrefix}-x`}
            type="number"
            min={0}
            max={Math.max(0, safeMaxW - minSize)}
            value={rect.x}
            disabled={disabled}
            onChange={e => updateField("x", e.target.value)}
          />
        </div>
        <div className="coord-field">
          <label htmlFor={`${idPrefix}-y`}>Y (px)</label>
          <input
            id={`${idPrefix}-y`}
            type="number"
            min={0}
            max={Math.max(0, safeMaxH - minSize)}
            value={rect.y}
            disabled={disabled}
            onChange={e => updateField("y", e.target.value)}
          />
        </div>
        <div className="coord-field">
          <label htmlFor={`${idPrefix}-w`}>Width (px)</label>
          <input
            id={`${idPrefix}-w`}
            type="number"
            min={minSize}
            max={Math.max(minSize, safeMaxW - rect.x)}
            value={rect.w}
            disabled={disabled}
            onChange={e => updateField("w", e.target.value)}
          />
        </div>
        <div className="coord-field">
          <label htmlFor={`${idPrefix}-h`}>Height (px)</label>
          <input
            id={`${idPrefix}-h`}
            type="number"
            min={minSize}
            max={Math.max(minSize, safeMaxH - rect.y)}
            value={rect.h}
            disabled={disabled}
            onChange={e => updateField("h", e.target.value)}
          />
        </div>
      </div>
      <div className="row-inputs">
        <button
          type="button"
          className={mode === "crop" ? "primary small-btn coord-apply-btn" : "subtle small-btn coord-apply-btn"}
          onClick={onApply}
          disabled={disabled || rect.w < minSize || rect.h < minSize}
        >
          {mode === "box" ? "Apply box mask" : "Apply crop"}
        </button>
        {mode === "crop" && onCancel && (
          <button type="button" className="subtle small-btn" onClick={onCancel} disabled={disabled}>
            Cancel
          </button>
        )}
      </div>
      <small className="hint-text">Click two corners or enter coordinates</small>
    </div>
  );
}
