import { useId } from "react";
import { clampTextPct, TEXT_MAX_PCT, TEXT_MIN_PCT } from "../utils/a11yControls";

interface PositionNudgeControlsProps {
  x: number;
  y: number;
  disabled?: boolean;
  onChangeX: (nextX: number) => void;
  onChangeY: (nextY: number) => void;
  onCenter?: () => void;
}

export function PositionNudgeControls({
  x,
  y,
  disabled = false,
  onChangeX,
  onChangeY,
  onCenter
}: PositionNudgeControlsProps) {
  const idPrefix = useId();
  const displayX = Math.round(x);
  const displayY = Math.round(y);

  function nudge(dx: number, dy: number, shiftKey: boolean) {
    const mult = shiftKey ? 5 : 1;
    if (dx !== 0) onChangeX(clampTextPct(x + dx * mult));
    if (dy !== 0) onChangeY(clampTextPct(y + dy * mult));
  }

  return (
    <div className="nudge-controls" role="group" aria-label="Text position controls">
      <div className="coord-grid">
        <div className="coord-field">
          <label htmlFor={`${idPrefix}-tx`}>X (%)</label>
          <input
            id={`${idPrefix}-tx`}
            type="number"
            min={TEXT_MIN_PCT}
            max={TEXT_MAX_PCT}
            step={1}
            value={displayX}
            disabled={disabled}
            onChange={e => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChangeX(clampTextPct(v));
            }}
          />
        </div>
        <div className="coord-field">
          <label htmlFor={`${idPrefix}-ty`}>Y (%)</label>
          <input
            id={`${idPrefix}-ty`}
            type="number"
            min={TEXT_MIN_PCT}
            max={TEXT_MAX_PCT}
            step={1}
            value={displayY}
            disabled={disabled}
            onChange={e => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChangeY(clampTextPct(v));
            }}
          />
        </div>
      </div>
      <div className="nudge-row" role="group" aria-label="Nudge text position">
        <button
          type="button"
          className="subtle small-btn nudge-btn"
          aria-label="Nudge text left"
          title="Nudge left (Shift for 5%)"
          disabled={disabled}
          onClick={e => nudge(-1, 0, e.shiftKey)}
        >
          ←
        </button>
        <button
          type="button"
          className="subtle small-btn nudge-btn"
          aria-label="Nudge text up"
          title="Nudge up (Shift for 5%)"
          disabled={disabled}
          onClick={e => nudge(0, -1, e.shiftKey)}
        >
          ↑
        </button>
        <button
          type="button"
          className="subtle small-btn nudge-btn"
          aria-label="Center text"
          title="Center text (50%, 50%)"
          disabled={disabled}
          onClick={() => {
            if (onCenter) onCenter();
            else {
              onChangeX(50);
              onChangeY(50);
            }
          }}
        >
          •
        </button>
        <button
          type="button"
          className="subtle small-btn nudge-btn"
          aria-label="Nudge text down"
          title="Nudge down (Shift for 5%)"
          disabled={disabled}
          onClick={e => nudge(0, 1, e.shiftKey)}
        >
          ↓
        </button>
        <button
          type="button"
          className="subtle small-btn nudge-btn"
          aria-label="Nudge text right"
          title="Nudge right (Shift for 5%)"
          disabled={disabled}
          onClick={e => nudge(1, 0, e.shiftKey)}
        >
          →
        </button>
      </div>
      <small className="hint-text">Click canvas to place, or use Arrow keys on text handle</small>
    </div>
  );
}
