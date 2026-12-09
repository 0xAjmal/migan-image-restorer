import { useRef } from "react";
import { clampSplit, nextSplitFromKey } from "../utils/a11yControls";

interface AccessibleCompareSliderProps {
  beforeUrl: string;
  afterUrl: string;
  split: number;
  onChange: (nextSplit: number) => void;
  label?: string;
}

export function AccessibleCompareSlider({
  beforeUrl,
  afterUrl,
  split,
  onChange,
  label = "Comparison split"
}: AccessibleCompareSliderProps) {
  const slidingRef = useRef(false);
  const roundedSplit = Math.round(clampSplit(split));

  function updateFromClientX(clientX: number, el: HTMLDivElement) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    onChange(clampSplit(pct));
  }

  return (
    <div
      className="compare-box"
      onPointerDown={e => {
        slidingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        updateFromClientX(e.clientX, e.currentTarget);
      }}
      onPointerMove={e => {
        if (slidingRef.current) updateFromClientX(e.clientX, e.currentTarget);
      }}
      onPointerUp={() => {
        slidingRef.current = false;
      }}
      onPointerCancel={() => {
        slidingRef.current = false;
      }}
    >
      <img className="result-image" src={beforeUrl} alt="Original" draggable={false} />
      <img
        className="result-image compare-after"
        src={afterUrl}
        alt="Processed"
        draggable={false}
        style={{ clipPath: `inset(0 0 0 ${split}%)` }}
      />
      <div className="compare-divider" style={{ left: `${split}%` }}>
        <input
          type="range"
          className="compare-range"
          min={0}
          max={100}
          step={1}
          value={roundedSplit}
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={roundedSplit}
          aria-valuetext={`${roundedSplit}% before, ${100 - roundedSplit}% after`}
          onChange={e => onChange(clampSplit(Number(e.target.value)))}
          onKeyDown={e => {
            const next = nextSplitFromKey(split, e.key, e.shiftKey);
            if (next !== null) {
              e.preventDefault();
              onChange(next);
            }
          }}
        />
        <div className="compare-handle" aria-hidden="true">⇄</div>
      </div>
      <span className="compare-tag left" aria-hidden="true">BEFORE</span>
      <span className="compare-tag right" aria-hidden="true">AFTER</span>
    </div>
  );
}
