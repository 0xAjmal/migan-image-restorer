import { useMemo, useRef, type KeyboardEvent, type PointerEvent } from "react";
import {
  DEFAULT_CHANNEL_LEVELS,
  createDefaultLevels,
  isDefaultChannelLevels,
  type ChannelKey,
  type ChannelLevels,
  type HistogramData,
  type LevelsAdjustment
} from "../utils/imageOps";

interface HistogramViewProps {
  data: HistogramData | null;
  mode?: "readonly" | "levels";
  levels?: LevelsAdjustment;
  activeChannel?: ChannelKey;
  onChannelChange?: (ch: ChannelKey) => void;
  onLevelsChange?: (next: LevelsAdjustment) => void;
}

const SVG_W = 256;
const SVG_H = 72;
const BUCKETS = 64; // 4 intensity levels per bucket for smooth, crisp curves

const CHANNELS: readonly { key: ChannelKey; label: string; dotClass?: string }[] = [
  { key: "rgb", label: "RGB" },
  { key: "r", label: "R", dotClass: "ch-dot-r" },
  { key: "g", label: "G", dotClass: "ch-dot-g" },
  { key: "b", label: "B", dotClass: "ch-dot-b" }
];

function buildBucketedPath(bins: Uint32Array, scalePeak: number, closeArea: boolean): string {
  if (scalePeak <= 0) {
    return closeArea ? `M0,${SVG_H} L${SVG_W},${SVG_H} Z` : `M0,${SVG_H} L${SVG_W},${SVG_H}`;
  }
  const stepX = SVG_W / (BUCKETS - 1);
  const parts: string[] = [];
  if (closeArea) {
    parts.push(`M0,${SVG_H}`);
  }
  for (let i = 0; i < BUCKETS; i++) {
    const start = i * 4;
    const avg = (bins[start] + bins[start + 1] + bins[start + 2] + bins[start + 3]) * 0.25;
    // Slight gamma lift (pow 0.72) makes subtle shadows/highlights legible like photo editors
    const norm = Math.min(1, Math.pow(avg / scalePeak, 0.72));
    const x = (i * stepX).toFixed(1);
    const y = (SVG_H - norm * (SVG_H - 4)).toFixed(1);
    parts.push(`${i === 0 && !closeArea ? "M" : "L"}${x},${y}`);
  }
  if (closeArea) {
    parts.push(`L${SVG_W},${SVG_H} Z`);
  }
  return parts.join(" ");
}

function gammaToNormPos(gamma: number): number {
  // gamma = 1.0 -> 0.5; higher gamma moves midtone handle left (brightens), lower moves right (darkens)
  // Solve t^(1/gamma) = 0.5 => t = 0.5^gamma
  const g = Math.max(0.1, Math.min(9.99, gamma));
  return Math.max(0.05, Math.min(0.95, Math.pow(0.5, g)));
}

function normPosToGamma(pos: number): number {
  const clamped = Math.max(0.05, Math.min(0.95, pos));
  const raw = Math.log(clamped) / Math.log(0.5);
  return Math.max(0.1, Math.min(9.99, Math.round(raw * 100) / 100));
}

export function HistogramView({
  data,
  mode = "readonly",
  levels,
  activeChannel = "rgb",
  onChannelChange,
  onLevelsChange
}: HistogramViewProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragHandleRef = useRef<"inBlack" | "gamma" | "inWhite" | null>(null);

  const paths = useMemo(() => {
    if (!data || data.totalPixels === 0) return null;
    // Use 99th-percentile-like interior peak (bins 4..251) so extreme black/white borders don't crush midtones
    let interiorPeak = 0;
    for (let i = 4; i < 252; i++) {
      if (data.r[i] > interiorPeak) interiorPeak = data.r[i];
      if (data.g[i] > interiorPeak) interiorPeak = data.g[i];
      if (data.b[i] > interiorPeak) interiorPeak = data.b[i];
      if (data.luma[i] > interiorPeak) interiorPeak = data.luma[i];
    }
    const peak = Math.max(1, interiorPeak || data.maxCount);
    return {
      r: buildBucketedPath(data.r, peak, true),
      g: buildBucketedPath(data.g, peak, true),
      b: buildBucketedPath(data.b, peak, true),
      luma: buildBucketedPath(data.luma, peak, false)
    };
  }, [data]);

  const currentLevels = levels ?? createDefaultLevels();
  const chLevels: ChannelLevels = currentLevels[activeChannel] ?? DEFAULT_CHANNEL_LEVELS;

  const updateChannel = (patch: Partial<ChannelLevels>) => {
    if (!onLevelsChange) return;
    const nextCh: ChannelLevels = { ...chLevels, ...patch };
    nextCh.inBlack = Math.max(0, Math.min(253, Math.round(nextCh.inBlack)));
    nextCh.inWhite = Math.max(nextCh.inBlack + 2, Math.min(255, Math.round(nextCh.inWhite)));
    nextCh.gamma = Math.max(0.1, Math.min(9.99, Math.round(nextCh.gamma * 100) / 100));
    nextCh.outBlack = Math.max(0, Math.min(255, Math.round(nextCh.outBlack)));
    nextCh.outWhite = Math.max(0, Math.min(255, Math.round(nextCh.outWhite)));
    onLevelsChange({
      ...currentLevels,
      [activeChannel]: nextCh
    });
  };

  const resetChannel = () => {
    if (!onLevelsChange) return;
    onLevelsChange({
      ...currentLevels,
      [activeChannel]: { ...DEFAULT_CHANNEL_LEVELS }
    });
  };

  const handlePointerDown = (
    handle: "inBlack" | "gamma" | "inWhite",
    e: PointerEvent<HTMLButtonElement>
  ) => {
    e.preventDefault();
    dragHandleRef.current = handle;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const active = dragHandleRef.current;
    const track = trackRef.current;
    if (!active || !track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const val255 = Math.round(ratio * 255);

    if (active === "inBlack") {
      updateChannel({ inBlack: Math.min(chLevels.inWhite - 2, val255) });
    } else if (active === "inWhite") {
      updateChannel({ inWhite: Math.max(chLevels.inBlack + 2, val255) });
    } else {
      const span = Math.max(2, chLevels.inWhite - chLevels.inBlack);
      const localPos = (val255 - chLevels.inBlack) / span;
      updateChannel({ gamma: normPosToGamma(localPos) });
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    if (dragHandleRef.current) {
      dragHandleRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const handleKeyDown = (
    handle: "inBlack" | "gamma" | "inWhite",
    e: KeyboardEvent<HTMLButtonElement>
  ) => {
    const step = e.shiftKey ? 10 : 1;
    const gammaStep = e.shiftKey ? 0.2 : 0.05;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      if (handle === "inBlack") updateChannel({ inBlack: chLevels.inBlack - step });
      else if (handle === "inWhite") updateChannel({ inWhite: chLevels.inWhite - step });
      else updateChannel({ gamma: chLevels.gamma + gammaStep });
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      if (handle === "inBlack") updateChannel({ inBlack: chLevels.inBlack + step });
      else if (handle === "inWhite") updateChannel({ inWhite: chLevels.inWhite + step });
      else updateChannel({ gamma: chLevels.gamma - gammaStep });
    } else if (e.key === "Home") {
      e.preventDefault();
      if (handle === "inBlack") updateChannel({ inBlack: 0 });
      else if (handle === "inWhite") updateChannel({ inWhite: chLevels.inBlack + 2 });
      else updateChannel({ gamma: 1 });
    } else if (e.key === "End") {
      e.preventDefault();
      if (handle === "inBlack") updateChannel({ inBlack: chLevels.inWhite - 2 });
      else if (handle === "inWhite") updateChannel({ inWhite: 255 });
      else updateChannel({ gamma: 1 });
    }
  };

  const shadowClipped = Boolean(data?.shadowClipped);
  const highlightClipped = Boolean(data?.highlightClipped);
  const shadowTitle = data
    ? `Shadow clipping: ${data.shadowClipPct.toFixed(1)}% of pixels`
    : "Shadow clipping";
  const highlightTitle = data
    ? `Highlight clipping: ${data.highlightClipPct.toFixed(1)}% of pixels`
    : "Highlight clipping";

  const showR = mode !== "levels" || activeChannel === "rgb" || activeChannel === "r";
  const showG = mode !== "levels" || activeChannel === "rgb" || activeChannel === "g";
  const showB = mode !== "levels" || activeChannel === "rgb" || activeChannel === "b";
  const showLuma = mode !== "levels" || activeChannel === "rgb";

  const inBlackPct = (chLevels.inBlack / 255) * 100;
  const inWhitePct = (chLevels.inWhite / 255) * 100;
  const midNorm = gammaToNormPos(chLevels.gamma);
  const gammaPct = ((chLevels.inBlack + midNorm * (chLevels.inWhite - chLevels.inBlack)) / 255) * 100;

  const histogramBox = (
    <div
      className="histogram-box"
      role="img"
      aria-label={
        data
          ? `Live RGB and luminance histogram. ${shadowTitle}. ${highlightTitle}.`
          : "Live RGB and luminance histogram (no image loaded)"
      }
    >
      <span
        className={`histogram-clip left ${shadowClipped ? "active" : ""}`}
        title={shadowTitle}
        aria-hidden="true"
      >
        <svg viewBox="0 0 10 10" width="9" height="9">
          <polygon points="0,0 10,0 0,10" fill="currentColor" />
        </svg>
      </span>
      <span
        className={`histogram-clip right ${highlightClipped ? "active" : ""}`}
        title={highlightTitle}
        aria-hidden="true"
      >
        <svg viewBox="0 0 10 10" width="9" height="9">
          <polygon points="0,0 10,0 10,10" fill="currentColor" />
        </svg>
      </span>

      <svg
        className="histogram-svg"
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <line x1="64" y1="0" x2="64" y2={SVG_H} stroke="#1e293b" strokeWidth="0.75" strokeDasharray="2,2" />
        <line x1="128" y1="0" x2="128" y2={SVG_H} stroke="#1e293b" strokeWidth="0.75" strokeDasharray="2,2" />
        <line x1="192" y1="0" x2="192" y2={SVG_H} stroke="#1e293b" strokeWidth="0.75" strokeDasharray="2,2" />
        {paths ? (
          <>
            {showR && (
              <path
                d={paths.r}
                fill={activeChannel === "r" && mode === "levels" ? "rgba(248, 113, 113, 0.36)" : "rgba(248, 113, 113, 0.22)"}
                stroke="#f87171"
                strokeWidth={activeChannel === "r" && mode === "levels" ? "1.5" : "1.1"}
              />
            )}
            {showG && (
              <path
                d={paths.g}
                fill={activeChannel === "g" && mode === "levels" ? "rgba(52, 211, 153, 0.34)" : "rgba(52, 211, 153, 0.20)"}
                stroke="#34d399"
                strokeWidth={activeChannel === "g" && mode === "levels" ? "1.5" : "1.1"}
              />
            )}
            {showB && (
              <path
                d={paths.b}
                fill={activeChannel === "b" && mode === "levels" ? "rgba(96, 165, 250, 0.34)" : "rgba(96, 165, 250, 0.20)"}
                stroke="#60a5fa"
                strokeWidth={activeChannel === "b" && mode === "levels" ? "1.5" : "1.1"}
              />
            )}
            {showLuma && (
              <path d={paths.luma} fill="none" stroke="rgba(226, 232, 240, 0.8)" strokeWidth="1.25" />
            )}
          </>
        ) : (
          <line x1="0" y1={SVG_H - 1} x2={SVG_W} y2={SVG_H - 1} stroke="#263244" strokeWidth="1" />
        )}
      </svg>
    </div>
  );

  if (mode !== "levels") {
    return histogramBox;
  }

  return (
    <div className="levels-panel">
      <div className="channel-bar">
        <div className="channel-pills" role="group" aria-label="Levels channel">
          {CHANNELS.map(ch => (
            <button
              key={ch.key}
              type="button"
              className={`channel-pill ${activeChannel === ch.key ? "active" : ""}`}
              aria-pressed={activeChannel === ch.key}
              onClick={() => onChannelChange?.(ch.key)}
            >
              {ch.dotClass && <span className={`ch-dot ${ch.dotClass}`} aria-hidden="true" />}
              {ch.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="link-btn"
          onClick={resetChannel}
          disabled={isDefaultChannelLevels(chLevels)}
        >
          Reset
        </button>
      </div>

      {histogramBox}

      <div className="levels-track-wrap">
        <div className="levels-track" ref={trackRef}>
          <div className="levels-gradient" />
          <button
            type="button"
            role="slider"
            className="levels-handle handle-black"
            style={{ left: `${inBlackPct}%` }}
            aria-label={`${activeChannel.toUpperCase()} input shadows`}
            aria-valuemin={0}
            aria-valuemax={chLevels.inWhite - 2}
            aria-valuenow={chLevels.inBlack}
            onPointerDown={e => handlePointerDown("inBlack", e)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onKeyDown={e => handleKeyDown("inBlack", e)}
          />
          <button
            type="button"
            role="slider"
            className="levels-handle handle-mid"
            style={{ left: `${gammaPct}%` }}
            aria-label={`${activeChannel.toUpperCase()} midtone gamma`}
            aria-valuemin={0.1}
            aria-valuemax={9.99}
            aria-valuenow={chLevels.gamma}
            onPointerDown={e => handlePointerDown("gamma", e)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onKeyDown={e => handleKeyDown("gamma", e)}
          />
          <button
            type="button"
            role="slider"
            className="levels-handle handle-white"
            style={{ left: `${inWhitePct}%` }}
            aria-label={`${activeChannel.toUpperCase()} input highlights`}
            aria-valuemin={chLevels.inBlack + 2}
            aria-valuemax={255}
            aria-valuenow={chLevels.inWhite}
            onPointerDown={e => handlePointerDown("inWhite", e)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onKeyDown={e => handleKeyDown("inWhite", e)}
          />
        </div>
      </div>

      <div className="levels-readouts">
        <label className="levels-num-field">
          <span>Black</span>
          <input
            type="number"
            min={0}
            max={chLevels.inWhite - 2}
            value={chLevels.inBlack}
            onChange={e => updateChannel({ inBlack: Number(e.target.value) })}
          />
        </label>
        <label className="levels-num-field">
          <span>Gamma</span>
          <input
            type="number"
            min={0.1}
            max={9.99}
            step={0.05}
            value={chLevels.gamma}
            onChange={e => updateChannel({ gamma: Number(e.target.value) })}
          />
        </label>
        <label className="levels-num-field">
          <span>White</span>
          <input
            type="number"
            min={chLevels.inBlack + 2}
            max={255}
            value={chLevels.inWhite}
            onChange={e => updateChannel({ inWhite: Number(e.target.value) })}
          />
        </label>
      </div>

      <div className="levels-output-row">
        <span className="tone-group-label">Output</span>
        <div className="levels-output-fields">
          <label className="levels-num-field compact">
            <span>Min</span>
            <input
              type="number"
              min={0}
              max={255}
              value={chLevels.outBlack}
              onChange={e => updateChannel({ outBlack: Number(e.target.value) })}
            />
          </label>
          <label className="levels-num-field compact">
            <span>Max</span>
            <input
              type="number"
              min={0}
              max={255}
              value={chLevels.outWhite}
              onChange={e => updateChannel({ outWhite: Number(e.target.value) })}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
