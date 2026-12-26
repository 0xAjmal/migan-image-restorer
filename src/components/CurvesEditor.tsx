import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  buildCurveLut,
  createDefaultCurvePoints,
  createDefaultCurves,
  isDefaultCurvePoints,
  normalizeCurvePoints,
  type ChannelKey,
  type CurvePoint,
  type CurvesAdjustment,
  type HistogramData
} from "../utils/imageOps";

interface CurvesEditorProps {
  data: HistogramData | null;
  curves?: CurvesAdjustment;
  activeChannel: ChannelKey;
  onChannelChange: (ch: ChannelKey) => void;
  onCurvesChange: (next: CurvesAdjustment) => void;
}

const SIZE = 256;
const BUCKETS = 64;

const CHANNELS: readonly { key: ChannelKey; label: string; dotClass?: string; stroke: string }[] = [
  { key: "rgb", label: "RGB", stroke: "#f8fafc" },
  { key: "r", label: "R", dotClass: "ch-dot-r", stroke: "#fb7185" },
  { key: "g", label: "G", dotClass: "ch-dot-g", stroke: "#34d399" },
  { key: "b", label: "B", dotClass: "ch-dot-b", stroke: "#38bdf8" }
];

const CURVE_PRESETS: readonly { id: string; label: string; points: CurvePoint[] }[] = [
  {
    id: "linear",
    label: "Linear",
    points: [
      { x: 0, y: 0 },
      { x: 255, y: 255 }
    ]
  },
  {
    id: "medium-s",
    label: "Medium S",
    points: [
      { x: 0, y: 0 },
      { x: 64, y: 50 },
      { x: 128, y: 128 },
      { x: 192, y: 206 },
      { x: 255, y: 255 }
    ]
  },
  {
    id: "strong-s",
    label: "Strong S",
    points: [
      { x: 0, y: 0 },
      { x: 56, y: 34 },
      { x: 128, y: 128 },
      { x: 200, y: 222 },
      { x: 255, y: 255 }
    ]
  },
  {
    id: "matte",
    label: "Matte",
    points: [
      { x: 0, y: 26 },
      { x: 64, y: 68 },
      { x: 192, y: 196 },
      { x: 255, y: 238 }
    ]
  }
];

function buildHistogramBackdropPath(bins: Uint32Array, peak: number): string {
  if (peak <= 0) return `M0,${SIZE} L${SIZE},${SIZE} Z`;
  const stepX = SIZE / (BUCKETS - 1);
  const parts: string[] = [`M0,${SIZE}`];
  for (let i = 0; i < BUCKETS; i++) {
    const start = i * 4;
    const avg = (bins[start] + bins[start + 1] + bins[start + 2] + bins[start + 3]) * 0.25;
    const norm = Math.min(1, Math.pow(avg / peak, 0.72));
    const x = (i * stepX).toFixed(1);
    const y = (SIZE - norm * (SIZE * 0.45)).toFixed(1);
    parts.push(`L${x},${y}`);
  }
  parts.push(`L${SIZE},${SIZE} Z`);
  return parts.join(" ");
}

function pointsMatch(a: CurvePoint[], b: CurvePoint[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
  }
  return true;
}

const MAX_CURVE_POINTS = 16;
const MIN_INSERT_GAP = 4;

export interface CurveCoordinateBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function getCurvePointBounds(
  points: readonly CurvePoint[],
  idx: number
): CurveCoordinateBounds {
  if (points.length < 2) {
    return { minX: 0, maxX: 255, minY: 0, maxY: 255 };
  }
  const safeIdx = Math.max(0, Math.min(points.length - 1, Math.trunc(idx)));
  if (safeIdx === 0) {
    return {
      minX: 0,
      maxX: Math.max(0, Math.min(255, points[1].x - 2)),
      minY: 0,
      maxY: 255
    };
  }
  if (safeIdx === points.length - 1) {
    return {
      minX: Math.max(0, Math.min(255, points[points.length - 2].x + 2)),
      maxX: 255,
      minY: 0,
      maxY: 255
    };
  }
  const minX = Math.max(0, Math.min(255, points[safeIdx - 1].x + 2));
  const maxX = Math.max(minX, Math.min(255, points[safeIdx + 1].x - 2));
  return { minX, maxX, minY: 0, maxY: 255 };
}

export function parseCurveCoordinateInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function clampCurveCoordinate(value: number, min: number, max: number): number {
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  return Math.max(low, Math.min(high, Math.round(value)));
}

export function resolveCurveCoordinateCommit(
  raw: string,
  min: number,
  max: number,
  fallback: number
): { value: number; changed: boolean } {
  const parsed = parseCurveCoordinateInput(raw);
  if (parsed === null) {
    return { value: fallback, changed: false };
  }
  const clamped = clampCurveCoordinate(parsed, min, max);
  return { value: clamped, changed: clamped !== fallback };
}

export function findCurveInsertPoint(
  points: CurvePoint[],
  selectedIdx: number
): CurvePoint | null {
  if (points.length >= MAX_CURVE_POINTS) return null;
  const pts = normalizeCurvePoints(points);
  if (pts.length >= MAX_CURVE_POINTS) return null;

  const safeIdx = Math.max(0, Math.min(pts.length - 1, Math.trunc(selectedIdx)));
  let chosenSegIdx = -1;

  if (safeIdx < pts.length - 1 && pts[safeIdx + 1].x - pts[safeIdx].x >= MIN_INSERT_GAP) {
    chosenSegIdx = safeIdx;
  } else if (safeIdx > 0 && pts[safeIdx].x - pts[safeIdx - 1].x >= MIN_INSERT_GAP) {
    chosenSegIdx = safeIdx - 1;
  } else {
    let bestGap = MIN_INSERT_GAP - 1;
    for (let i = 0; i < pts.length - 1; i++) {
      const gap = pts[i + 1].x - pts[i].x;
      if (gap > bestGap) {
        bestGap = gap;
        chosenSegIdx = i;
      }
    }
  }

  if (chosenSegIdx < 0) return null;
  const midX = Math.round((pts[chosenSegIdx].x + pts[chosenSegIdx + 1].x) / 2);
  const lut = buildCurveLut(pts);
  return { x: midX, y: lut[midX] };
}

export function CurvesEditor({
  data,
  curves,
  activeChannel,
  onChannelChange,
  onCurvesChange
}: CurvesEditorProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const knotRefs = useRef<(SVGGElement | null)[]>([]);
  const pendingFocusIdxRef = useRef<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const dragIdxRef = useRef<number | null>(null);

  const currentCurves = curves ?? createDefaultCurves();
  const points = useMemo(
    () => normalizeCurvePoints(currentCurves[activeChannel]),
    [currentCurves, activeChannel]
  );

  const safeSelectedIdx = Math.max(0, Math.min(points.length - 1, selectedIdx));
  const selectedPoint = points[safeSelectedIdx] ?? { x: 128, y: 128 };
  const selectedBounds = useMemo(
    () => getCurvePointBounds(points, safeSelectedIdx),
    [points, safeSelectedIdx]
  );
  const [inputDraft, setInputDraft] = useState<string>(() => String(selectedPoint.x));
  const [outputDraft, setOutputDraft] = useState<string>(() => String(selectedPoint.y));
  const nextInsertPoint = useMemo(
    () => findCurveInsertPoint(points, safeSelectedIdx),
    [points, safeSelectedIdx]
  );

  knotRefs.current.length = points.length;

  useEffect(() => {
    setInputDraft(String(selectedPoint.x));
    setOutputDraft(String(selectedPoint.y));
  }, [safeSelectedIdx, activeChannel, selectedPoint.x, selectedPoint.y]);

  useEffect(() => {
    pendingFocusIdxRef.current = null;
  }, [activeChannel]);

  useEffect(() => {
    const targetIdx = pendingFocusIdxRef.current;
    if (targetIdx === null) return;
    pendingFocusIdxRef.current = null;
    if (targetIdx >= 0 && targetIdx < points.length) {
      knotRefs.current[targetIdx]?.focus();
    }
  }, [points, safeSelectedIdx]);

  const activeStroke = CHANNELS.find(c => c.key === activeChannel)?.stroke ?? "#f8fafc";

  const histPaths = useMemo(() => {
    if (!data || data.totalPixels === 0) return null;
    let interiorPeak = 0;
    for (let i = 4; i < 252; i++) {
      if (data.r[i] > interiorPeak) interiorPeak = data.r[i];
      if (data.g[i] > interiorPeak) interiorPeak = data.g[i];
      if (data.b[i] > interiorPeak) interiorPeak = data.b[i];
    }
    const peak = Math.max(1, interiorPeak || data.maxCount);
    return {
      r: buildHistogramBackdropPath(data.r, peak),
      g: buildHistogramBackdropPath(data.g, peak),
      b: buildHistogramBackdropPath(data.b, peak)
    };
  }, [data]);

  const splinePath = useMemo(() => {
    const lut = buildCurveLut(points);
    const parts: string[] = [];
    for (let x = 0; x <= 255; x += 2) {
      const y = 255 - lut[x];
      parts.push(`${x === 0 ? "M" : "L"}${x},${y}`);
    }
    parts.push(`L255,${255 - lut[255]}`);
    return parts.join(" ");
  }, [points]);

  const commitPoints = (nextPoints: CurvePoint[]) => {
    onCurvesChange({
      ...currentCurves,
      [activeChannel]: nextPoints
    });
  };

  const clientToCurve = (clientX: number, clientY: number): CurvePoint => {
    const svg = svgRef.current;
    if (!svg) return { x: 128, y: 128 };
    const rect = svg.getBoundingClientRect();
    const rx = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5;
    const ry = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
    return {
      x: Math.max(0, Math.min(255, Math.round(rx * 255))),
      y: Math.max(0, Math.min(255, Math.round((1 - ry) * 255)))
    };
  };

  const updateKnot = (idx: number, nextX: number, nextY: number) => {
    const bounds = getCurvePointBounds(points, idx);
    const clampedX = clampCurveCoordinate(nextX, bounds.minX, bounds.maxX);
    const clampedY = clampCurveCoordinate(nextY, bounds.minY, bounds.maxY);
    const next = points.map((p, i) => (i === idx ? { x: clampedX, y: clampedY } : p));
    commitPoints(next);
  };

  const handleCoordinateChange = (axis: "x" | "y", raw: string) => {
    if (axis === "x") {
      setInputDraft(raw);
      const parsed = parseCurveCoordinateInput(raw);
      if (
        parsed !== null &&
        Number.isInteger(parsed) &&
        parsed >= selectedBounds.minX &&
        parsed <= selectedBounds.maxX &&
        parsed !== selectedPoint.x
      ) {
        updateKnot(safeSelectedIdx, parsed, selectedPoint.y);
      }
    } else {
      setOutputDraft(raw);
      const parsed = parseCurveCoordinateInput(raw);
      if (
        parsed !== null &&
        Number.isInteger(parsed) &&
        parsed >= selectedBounds.minY &&
        parsed <= selectedBounds.maxY &&
        parsed !== selectedPoint.y
      ) {
        updateKnot(safeSelectedIdx, selectedPoint.x, parsed);
      }
    }
  };

  const commitCoordinateDraft = (axis: "x" | "y") => {
    if (axis === "x") {
      const { value, changed } = resolveCurveCoordinateCommit(
        inputDraft,
        selectedBounds.minX,
        selectedBounds.maxX,
        selectedPoint.x
      );
      setInputDraft(String(value));
      if (changed) {
        updateKnot(safeSelectedIdx, value, selectedPoint.y);
      }
    } else {
      const { value, changed } = resolveCurveCoordinateCommit(
        outputDraft,
        selectedBounds.minY,
        selectedBounds.maxY,
        selectedPoint.y
      );
      setOutputDraft(String(value));
      if (changed) {
        updateKnot(safeSelectedIdx, selectedPoint.x, value);
      }
    }
  };

  const handleCoordinateKeyDown = (axis: "x" | "y", e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitCoordinateDraft(axis);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (axis === "x") {
        setInputDraft(String(selectedPoint.x));
      } else {
        setOutputDraft(String(selectedPoint.y));
      }
    }
  };

  const removeKnot = (idx: number) => {
    if (points.length <= 2 || idx === 0 || idx === points.length - 1) return;
    const next = points.filter((_, i) => i !== idx);
    const fallbackIdx = Math.max(0, idx - 1);
    pendingFocusIdxRef.current = fallbackIdx;
    commitPoints(next);
    setSelectedIdx(fallbackIdx);
  };

  const insertPoint = (fromIdx: number = safeSelectedIdx) => {
    const pt = findCurveInsertPoint(points, fromIdx);
    if (!pt) return;
    const next = [...points, pt].sort((a, b) => a.x - b.x);
    const addedIdx = next.findIndex(p => p.x === pt.x && p.y === pt.y);
    const targetIdx = addedIdx >= 0 ? addedIdx : 0;
    pendingFocusIdxRef.current = targetIdx;
    commitPoints(next);
    setSelectedIdx(targetIdx);
  };

  const handleSvgPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest("[data-curve-knot]")) return;
    if (points.length >= MAX_CURVE_POINTS) return;
    pendingFocusIdxRef.current = null;
    const pt = clientToCurve(e.clientX, e.clientY);
    // Avoid adding on top of an existing knot
    const nearIdx = points.findIndex(p => Math.abs(p.x - pt.x) < 6);
    if (nearIdx >= 0) {
      setSelectedIdx(nearIdx);
      dragIdxRef.current = nearIdx;
      e.currentTarget.setPointerCapture(e.pointerId);
      updateKnot(nearIdx, points[nearIdx].x, pt.y);
      return;
    }
    const next = [...points, pt].sort((a, b) => a.x - b.x);
    const addedIdx = next.findIndex(p => p.x === pt.x && p.y === pt.y);
    commitPoints(next);
    setSelectedIdx(addedIdx >= 0 ? addedIdx : 0);
    dragIdxRef.current = addedIdx >= 0 ? addedIdx : null;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleSvgPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const idx = dragIdxRef.current;
    if (idx === null) return;
    const pt = clientToCurve(e.clientX, e.clientY);
    updateKnot(idx, pt.x, pt.y);
  };

  const handleSvgPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (dragIdxRef.current !== null) {
      dragIdxRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const handleKnotPointerDown = (idx: number, e: PointerEvent<SVGGElement>) => {
    e.stopPropagation();
    pendingFocusIdxRef.current = null;
    setSelectedIdx(idx);
    dragIdxRef.current = idx;
    if (svgRef.current) {
      svgRef.current.setPointerCapture(e.pointerId);
    }
  };

  const handleKnotKeyDown = (idx: number, e: KeyboardEvent<SVGGElement>) => {
    const step = e.shiftKey ? 10 : 1;
    const pt = points[idx];
    if (!pt) return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      updateKnot(idx, pt.x - step, pt.y);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      updateKnot(idx, pt.x + step, pt.y);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      updateKnot(idx, pt.x, pt.y + step);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      updateKnot(idx, pt.x, pt.y - step);
    } else if (e.key === "Enter" || e.key === "+" || e.key === "=") {
      e.preventDefault();
      insertPoint(idx);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeKnot(idx);
    }
  };

  const activePresetId = CURVE_PRESETS.find(pr => pointsMatch(points, pr.points))?.id ?? "";

  return (
    <div className="curves-panel">
      <div className="channel-bar" style={{ flexWrap: "wrap", rowGap: 4 }}>
        <div className="channel-pills" role="group" aria-label="Curve channel">
          {CHANNELS.map(ch => (
            <button
              key={ch.key}
              type="button"
              className={`channel-pill ${activeChannel === ch.key ? "active" : ""}`}
              style={{ padding: "3px 6px" }}
              aria-pressed={activeChannel === ch.key}
              onClick={() => {
                pendingFocusIdxRef.current = null;
                onChannelChange(ch.key);
                setSelectedIdx(0);
              }}
            >
              {ch.dotClass && <span className={`ch-dot ${ch.dotClass}`} aria-hidden="true" />}
              {ch.label}
            </button>
          ))}
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="link-btn"
            style={{ whiteSpace: "nowrap" }}
            onClick={() => insertPoint(safeSelectedIdx)}
            disabled={nextInsertPoint === null}
          >
            Add point
          </button>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              pendingFocusIdxRef.current = null;
              commitPoints(createDefaultCurvePoints());
              setSelectedIdx(0);
            }}
            disabled={isDefaultCurvePoints(points)}
          >
            Reset
          </button>
        </div>
      </div>

      <div className="curves-graph">
        <svg
          ref={svgRef}
          className="curves-svg"
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          role="application"
          aria-label={`${activeChannel.toUpperCase()} tone curve editor. Click, use Add point, or press Enter or + on a knot to add a control point; drag or use arrow keys to adjust; double-click or press Delete to remove an interior point.`}
        >
          {histPaths && (
            <g aria-hidden="true">
              {(activeChannel === "rgb" || activeChannel === "r") && (
                <path d={histPaths.r} fill="rgba(244, 63, 94, 0.14)" />
              )}
              {(activeChannel === "rgb" || activeChannel === "g") && (
                <path d={histPaths.g} fill="rgba(52, 211, 153, 0.14)" />
              )}
              {(activeChannel === "rgb" || activeChannel === "b") && (
                <path d={histPaths.b} fill="rgba(56, 189, 248, 0.16)" />
              )}
            </g>
          )}

          <g stroke="#1e293b" strokeWidth="1" aria-hidden="true">
            <line x1="64" y1="0" x2="64" y2={SIZE} />
            <line x1="128" y1="0" x2="128" y2={SIZE} />
            <line x1="192" y1="0" x2="192" y2={SIZE} />
            <line x1="0" y1="64" x2={SIZE} y2="64" />
            <line x1="0" y1="128" x2={SIZE} y2="128" />
            <line x1="0" y1="192" x2={SIZE} y2="192" />
          </g>

          <line
            x1="0"
            y1={SIZE}
            x2={SIZE}
            y2="0"
            stroke="#334155"
            strokeWidth="1"
            strokeDasharray="3 3"
            aria-hidden="true"
          />

          <path
            d={splinePath}
            fill="none"
            stroke={activeStroke}
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          />

          {points.map((pt, idx) => {
            const isSelected = idx === safeSelectedIdx;
            const cy = 255 - pt.y;
            return (
              <g
                key={`${activeChannel}-${idx}`}
                ref={el => {
                  knotRefs.current[idx] = el;
                }}
                data-curve-knot="true"
                className="curve-knot"
                tabIndex={0}
                role="slider"
                aria-label={`${activeChannel.toUpperCase()} curve point ${idx + 1}: Input ${pt.x}, Output ${pt.y}`}
                aria-valuemin={0}
                aria-valuemax={255}
                aria-valuenow={pt.y}
                onFocus={() => setSelectedIdx(idx)}
                onPointerDown={e => handleKnotPointerDown(idx, e)}
                onDoubleClick={e => {
                  e.stopPropagation();
                  removeKnot(idx);
                }}
                onKeyDown={e => handleKnotKeyDown(idx, e)}
              >
                <circle cx={pt.x} cy={cy} r="10" fill="transparent" />
                <circle
                  cx={pt.x}
                  cy={cy}
                  r={isSelected ? 5.2 : 4.5}
                  fill={isSelected ? "#70dfb9" : "#0b0f15"}
                  stroke={isSelected ? "#0b0f15" : activeStroke}
                  strokeWidth="2"
                />
              </g>
            );
          })}
        </svg>
      </div>

      <div className="curves-presets-row">
        <span className="curves-presets-label">Curve</span>
        <div className="curves-presets-pills">
          {CURVE_PRESETS.map(preset => (
            <button
              key={preset.id}
              type="button"
              className={`curve-preset-pill ${activePresetId === preset.id ? "active" : ""}`}
              onClick={() => {
                pendingFocusIdxRef.current = null;
                commitPoints(preset.points.map(p => ({ ...p })));
                setSelectedIdx(Math.min(1, preset.points.length - 1));
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="curves-readouts">
        <label className="curves-num-field">
          <span>Input</span>
          <input
            type="number"
            inputMode="numeric"
            step={1}
            min={selectedBounds.minX}
            max={selectedBounds.maxX}
            value={inputDraft}
            aria-label="Selected curve point input"
            onChange={e => handleCoordinateChange("x", e.target.value)}
            onBlur={() => commitCoordinateDraft("x")}
            onKeyDown={e => handleCoordinateKeyDown("x", e)}
          />
        </label>
        <label className="curves-num-field">
          <span>Output</span>
          <input
            type="number"
            inputMode="numeric"
            step={1}
            min={selectedBounds.minY}
            max={selectedBounds.maxY}
            value={outputDraft}
            aria-label="Selected curve point output"
            onChange={e => handleCoordinateChange("y", e.target.value)}
            onBlur={() => commitCoordinateDraft("y")}
            onKeyDown={e => handleCoordinateKeyDown("y", e)}
          />
        </label>
      </div>
    </div>
  );
}
