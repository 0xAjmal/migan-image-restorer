import { useMemo } from "react";
import type { HistogramData } from "../utils/imageOps";

interface HistogramViewProps {
  data: HistogramData | null;
}

const SVG_W = 256;
const SVG_H = 72;
const BUCKETS = 64; // 4 intensity levels per bucket for smooth, crisp curves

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

export function HistogramView({ data }: HistogramViewProps) {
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

  const shadowClipped = Boolean(data?.shadowClipped);
  const highlightClipped = Boolean(data?.highlightClipped);
  const shadowTitle = data
    ? `Shadow clipping: ${data.shadowClipPct.toFixed(1)}% of pixels`
    : "Shadow clipping";
  const highlightTitle = data
    ? `Highlight clipping: ${data.highlightClipPct.toFixed(1)}% of pixels`
    : "Highlight clipping";

  return (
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
            <path d={paths.r} fill="rgba(248, 113, 113, 0.22)" stroke="#f87171" strokeWidth="1.1" />
            <path d={paths.g} fill="rgba(52, 211, 153, 0.20)" stroke="#34d399" strokeWidth="1.1" />
            <path d={paths.b} fill="rgba(96, 165, 250, 0.20)" stroke="#60a5fa" strokeWidth="1.1" />
            <path d={paths.luma} fill="none" stroke="rgba(226, 232, 240, 0.8)" strokeWidth="1.25" />
          </>
        ) : (
          <line x1="0" y1={SVG_H - 1} x2={SVG_W} y2={SVG_H - 1} stroke="#263244" strokeWidth="1" />
        )}
      </svg>
    </div>
  );
}
