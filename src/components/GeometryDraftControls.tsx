import type { EdgeFillMode } from "../utils/perspective";

const EDGE_FILL_OPTIONS: readonly { mode: EdgeFillMode; label: string }[] = [
  { mode: "auto-crop", label: "Auto-crop" },
  { mode: "ai-fill", label: "AI Fill" },
  { mode: "transparent", label: "Transparent" }
];

export interface EdgeFillControlProps {
  ariaLabel: string;
  value: EdgeFillMode;
  disabled: boolean;
  showAiFillHint: boolean;
  onChange: (mode: EdgeFillMode) => void;
}

export function EdgeFillControl({
  ariaLabel,
  value,
  disabled,
  showAiFillHint,
  onChange
}: EdgeFillControlProps) {
  return (
    <div className="slider-field">
      <span>Edge Fill</span>
      <div className="seg-toggle seg-toggle-3" role="group" aria-label={ariaLabel}>
        {EDGE_FILL_OPTIONS.map(({ mode, label }) => (
          <button
            key={mode}
            type="button"
            className={value === mode ? "active" : ""}
            aria-pressed={value === mode}
            disabled={disabled}
            onClick={() => onChange(mode)}
          >
            {label}
          </button>
        ))}
      </div>
      {value === "ai-fill" && showAiFillHint && (
        <div className="hint-text" role="status">
          AI Fill runs when you click Apply; direct Export leaves exposed corners transparent.
        </div>
      )}
    </div>
  );
}

export interface GeometryErrorAlertProps {
  error: string | null | undefined;
}

export function GeometryErrorAlert({ error }: GeometryErrorAlertProps) {
  if (!error) return null;
  return (
    <div className="geo-error-note" role="alert">
      {error}
    </div>
  );
}

export interface GeometryBeforeButtonProps {
  active: boolean;
  disabled: boolean;
  onShowBeforeChange: (showBefore: boolean) => void;
}

export function GeometryBeforeButton({
  active,
  disabled,
  onShowBeforeChange
}: GeometryBeforeButtonProps) {
  return (
    <button
      type="button"
      className={`subtle small-btn geo-before-btn ${active ? "active" : ""}`}
      aria-pressed={active}
      disabled={disabled}
      onPointerDown={() => onShowBeforeChange(true)}
      onPointerUp={() => onShowBeforeChange(false)}
      onPointerLeave={() => onShowBeforeChange(false)}
      onPointerCancel={() => onShowBeforeChange(false)}
      onKeyDown={e => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onShowBeforeChange(true);
        }
      }}
      onKeyUp={e => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onShowBeforeChange(false);
        }
      }}
      onBlur={() => onShowBeforeChange(false)}
    >
      Before
    </button>
  );
}

export interface GeometryApplyButtonProps {
  disabled: boolean;
  onApply: () => void;
}

export function GeometryApplyButton({ disabled, onApply }: GeometryApplyButtonProps) {
  return (
    <button
      type="button"
      className="primary small-btn"
      disabled={disabled}
      onClick={onApply}
    >
      Apply
    </button>
  );
}
