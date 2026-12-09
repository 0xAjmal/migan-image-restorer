export interface ProgressBarProps {
  value: number;
  min?: number;
  max?: number;
  label: string;
  valueText?: string;
  className?: string;
  fillClassName?: string;
}

export function ProgressBar({
  value,
  min = 0,
  max = 100,
  label,
  valueText,
  className = "progress-track",
  fillClassName = "progress-fill"
}: ProgressBarProps) {
  const clamped = Math.max(min, Math.min(max, Math.round(value)));
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={clamped}
      aria-valuetext={valueText ?? `${clamped}%`}
      className={className}
    >
      <div className={fillClassName} style={{ width: `${pct}%` }} />
    </div>
  );
}
