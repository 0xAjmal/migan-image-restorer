import { useState } from "react";
import {
  DEFAULT_HSL_BAND,
  HSL_BAND_KEYS,
  createDefaultHsl,
  type HslAdjustment,
  type HslBandKey
} from "../utils/imageOps";

interface HslPanelProps {
  hsl?: HslAdjustment;
  initialMode?: HslProp;
  onHslChange: (next: HslAdjustment) => void;
}

export type HslProp = "h" | "s" | "l";

export function resetHslBandMode(
  current: HslAdjustment,
  band: HslBandKey,
  mode: HslProp
): HslAdjustment | null {
  const prevBand = current[band] ?? DEFAULT_HSL_BAND;
  const defaultVal = DEFAULT_HSL_BAND[mode];
  if (prevBand[mode] === defaultVal) {
    return null;
  }
  return {
    ...current,
    [band]: {
      ...prevBand,
      [mode]: defaultVal
    }
  };
}

const HSL_MODES: readonly { key: HslProp; label: string }[] = [
  { key: "h", label: "Hue" },
  { key: "s", label: "Sat" },
  { key: "l", label: "Lum" }
];

const BAND_LABELS: Readonly<Record<HslBandKey, string>> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  aqua: "Aqua",
  blue: "Blue",
  purple: "Purple",
  magenta: "Magenta"
};

function formatSigned(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

export function HslPanel({ hsl, initialMode = "s", onHslChange }: HslPanelProps) {
  const [mode, setMode] = useState<HslProp>(initialMode);
  const current = hsl ?? createDefaultHsl();

  const updateBand = (band: HslBandKey, value: number) => {
    const prevBand = current[band] ?? DEFAULT_HSL_BAND;
    onHslChange({
      ...current,
      [band]: {
        ...prevBand,
        [mode]: value
      }
    });
  };

  const resetBand = (band: HslBandKey) => {
    const next = resetHslBandMode(current, band, mode);
    if (next) {
      onHslChange(next);
    }
  };

  const resetMode = () => {
    const next = createDefaultHsl();
    for (const key of HSL_BAND_KEYS) {
      next[key] = {
        ...current[key],
        [mode]: 0
      };
    }
    onHslChange(next);
  };

  const hasModeChange = HSL_BAND_KEYS.some(k => (current[k]?.[mode] ?? 0) !== 0);
  const activeModeLabel = HSL_MODES.find(m => m.key === mode)?.label ?? mode;

  return (
    <div className="hsl-panel">
      <div className="channel-bar">
        <div className="hsl-mode-pills" role="tablist" aria-label="HSL property">
          {HSL_MODES.map(m => (
            <button
              key={m.key}
              type="button"
              role="tab"
              aria-selected={mode === m.key}
              className={`channel-pill ${mode === m.key ? "active" : ""}`}
              onClick={() => setMode(m.key)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="link-btn"
          onClick={resetMode}
          disabled={!hasModeChange}
        >
          Reset {activeModeLabel}
        </button>
      </div>

      <div className="adj-sliders-col">
        {HSL_BAND_KEYS.map(band => {
          const val = current[band]?.[mode] ?? 0;
          return (
            <label key={band} className="slider-field hsl-slider-field">
              <span title="Double-click to reset" onDoubleClick={() => resetBand(band)}>
                <span className="hsl-band-name">
                  <span className={`hsl-dot hsl-dot-${band}`} aria-hidden="true" />
                  {BAND_LABELS[band]}
                </span>
                <b className={val !== 0 ? "changed" : ""}>{formatSigned(val)}</b>
              </span>
              <input
                type="range"
                min={-100}
                max={100}
                value={val}
                title="Double-click to reset"
                aria-label={`${BAND_LABELS[band]} ${activeModeLabel}`}
                onChange={e => updateBand(band, Number(e.target.value))}
                onDoubleClick={() => resetBand(band)}
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
