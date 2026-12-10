import { useEffect, useRef, useState } from "react";
import type { Rect } from "../utils/maskRoi";
import {
  computeBrushRingDiameter,
  computeOutpaintDelta,
  getAspectRatio,
  resizeCropRect,
  type AspectPreset,
  type CropHandle,
  type OutpaintBorders,
  type OutpaintEdge
} from "../utils/canvasInteraction";

export interface CanvasInteractionOverlayProps {
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  workspace: "restore" | "edit" | "expand" | "enhance";
  tool: "brush" | "eraser" | "box" | "lasso";
  cropMode: boolean;
  brush: number;
  hardness: number;
  zoom: number;
  spaceDown: boolean;
  busy: boolean;
  canvasWidth: number;
  canvasHeight: number;
  cropRect: Rect | null;
  cropAspect: AspectPreset;
  onCropChange: (rect: Rect) => void;
  outpaintBorders: OutpaintBorders;
  sourceWidth: number;
  sourceHeight: number;
  maxSourcePixels: number;
  onOutpaintChange: (borders: OutpaintBorders) => void;
}

const CROP_HANDLES: ReadonlyArray<{ id: Exclude<CropHandle, "move">; className: string; label: string }> = [
  { id: "nw", className: "crop-handle-nw", label: "Resize crop top-left" },
  { id: "n", className: "crop-handle-n", label: "Resize crop top" },
  { id: "ne", className: "crop-handle-ne", label: "Resize crop top-right" },
  { id: "e", className: "crop-handle-e", label: "Resize crop right" },
  { id: "se", className: "crop-handle-se", label: "Resize crop bottom-right" },
  { id: "s", className: "crop-handle-s", label: "Resize crop bottom" },
  { id: "sw", className: "crop-handle-sw", label: "Resize crop bottom-left" },
  { id: "w", className: "crop-handle-w", label: "Resize crop left" }
];

const OUTPAINT_EDGES: ReadonlyArray<{ id: OutpaintEdge; label: string }> = [
  { id: "left", label: "Expand left border" },
  { id: "right", label: "Expand right border" },
  { id: "top", label: "Expand top border" },
  { id: "bottom", label: "Expand bottom border" }
];

export function CanvasInteractionOverlay({
  overlayCanvasRef,
  workspace,
  tool,
  cropMode,
  brush,
  hardness,
  zoom,
  spaceDown,
  busy,
  canvasWidth,
  canvasHeight,
  cropRect,
  cropAspect,
  onCropChange,
  outpaintBorders,
  sourceWidth,
  sourceHeight,
  maxSourcePixels,
  onOutpaintChange
}: CanvasInteractionOverlayProps) {
  const brushRingRef = useRef<HTMLDivElement>(null);
  const hoveringRef = useRef(false);
  const [draggingEdge, setDraggingEdge] = useState<OutpaintEdge | null>(null);

  const cropDragRef = useRef<{
    handle: CropHandle;
    startClientX: number;
    startClientY: number;
    initialRect: Rect;
    scaleX: number;
    scaleY: number;
  } | null>(null);

  const outpaintDragRef = useRef<{
    edge: OutpaintEdge;
    startClientX: number;
    startClientY: number;
    initialBorders: OutpaintBorders;
    initialScale: number;
  } | null>(null);
  const outpaintRafRef = useRef<number | null>(null);
  const pendingBordersRef = useRef<OutpaintBorders | null>(null);

  const showBrushRing =
    workspace === "restore" &&
    (tool === "brush" || tool === "eraser") &&
    !spaceDown &&
    !busy &&
    canvasWidth > 0 &&
    canvasHeight > 0;

  // Attach lightweight pointer hover listeners directly to overlayCanvas to avoid
  // React re-renders or mask canvas pixel reads while hovering.
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    const ring = brushRingRef.current;
    if (!canvas || !ring) return;

    if (!showBrushRing) {
      ring.style.opacity = "0";
      return;
    }

    const syncRingSize = () => {
      const localW = canvas.offsetWidth || canvas.clientWidth;
      const d = computeBrushRingDiameter(brush, localW, canvasWidth);
      ring.style.width = `${d}px`;
      ring.style.height = `${d}px`;
      ring.style.borderWidth = `${Math.max(0.75, 1.5 / zoom)}px`;
    };

    const updatePosition = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const localW = canvas.offsetWidth || canvas.clientWidth;
      const localH = canvas.offsetHeight || canvas.clientHeight;
      const lx = ((e.clientX - rect.left) / rect.width) * localW;
      const ly = ((e.clientY - rect.top) / rect.height) * localH;
      hoveringRef.current = true;
      syncRingSize();
      ring.style.left = `${lx}px`;
      ring.style.top = `${ly}px`;
      ring.style.opacity = "1";
    };

    const onLeave = () => {
      hoveringRef.current = false;
      ring.style.opacity = "0";
    };

    syncRingSize();
    if (hoveringRef.current) {
      ring.style.opacity = "1";
    }

    canvas.addEventListener("pointermove", updatePosition);
    canvas.addEventListener("pointerenter", updatePosition);
    canvas.addEventListener("pointerleave", onLeave);
    return () => {
      canvas.removeEventListener("pointermove", updatePosition);
      canvas.removeEventListener("pointerenter", updatePosition);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, [overlayCanvasRef, showBrushRing, brush, zoom, canvasWidth, canvasHeight]);

  // Cleanup any pending rAF on unmount
  useEffect(() => {
    return () => {
      if (outpaintRafRef.current !== null) {
        cancelAnimationFrame(outpaintRafRef.current);
      }
    };
  }, []);

  const invZoom = 1 / Math.max(0.25, zoom);

  // Crop drag handlers
  function startCropDrag(handle: CropHandle, e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0 || spaceDown || busy || !cropRect) return;
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    cropDragRef.current = {
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      initialRect: cropRect,
      scaleX: rect.width / canvasWidth,
      scaleY: rect.height / canvasHeight
    };
  }

  function moveCropDrag(e: React.PointerEvent<HTMLElement>) {
    const drag = cropDragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const dx = (e.clientX - drag.startClientX) / drag.scaleX;
    const dy = (e.clientY - drag.startClientY) / drag.scaleY;
    const next = resizeCropRect(
      drag.initialRect,
      drag.handle,
      { x: dx, y: dy },
      { width: canvasWidth, height: canvasHeight },
      getAspectRatio(cropAspect)
    );
    onCropChange(next);
  }

  function endCropDrag(e: React.PointerEvent<HTMLElement>) {
    if (!cropDragRef.current) return;
    e.stopPropagation();
    cropDragRef.current = null;
  }

  // Outpaint edge drag handlers (rAF throttled)
  function startOutpaintDrag(edge: OutpaintEdge, e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0 || spaceDown || busy) return;
    const canvas = overlayCanvasRef.current;
    if (!canvas || canvasWidth <= 0) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0) return;

    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingEdge(edge);
    outpaintDragRef.current = {
      edge,
      startClientX: e.clientX,
      startClientY: e.clientY,
      initialBorders: { ...outpaintBorders },
      initialScale: rect.width / canvasWidth
    };
  }

  function moveOutpaintDrag(e: React.PointerEvent<HTMLElement>) {
    const drag = outpaintDragRef.current;
    if (!drag) return;
    e.stopPropagation();

    const isHorizontal = drag.edge === "left" || drag.edge === "right";
    const deltaScreen = isHorizontal ? e.clientX - drag.startClientX : e.clientY - drag.startClientY;
    const deltaImagePx = deltaScreen / Math.max(0.01, drag.initialScale);

    const nextVal = computeOutpaintDelta(
      drag.edge,
      drag.initialBorders[drag.edge],
      deltaImagePx,
      sourceWidth,
      sourceHeight,
      drag.initialBorders,
      maxSourcePixels
    );

    const nextBorders: OutpaintBorders = {
      ...drag.initialBorders,
      [drag.edge]: nextVal
    };
    pendingBordersRef.current = nextBorders;

    if (outpaintRafRef.current === null) {
      outpaintRafRef.current = requestAnimationFrame(() => {
        outpaintRafRef.current = null;
        if (pendingBordersRef.current) {
          onOutpaintChange(pendingBordersRef.current);
          pendingBordersRef.current = null;
        }
      });
    }
  }

  function endOutpaintDrag(e: React.PointerEvent<HTMLElement>) {
    if (!outpaintDragRef.current) return;
    e.stopPropagation();
    outpaintDragRef.current = null;
    setDraggingEdge(null);
    if (outpaintRafRef.current !== null) {
      cancelAnimationFrame(outpaintRafRef.current);
      outpaintRafRef.current = null;
    }
    if (pendingBordersRef.current) {
      onOutpaintChange(pendingBordersRef.current);
      pendingBordersRef.current = null;
    }
  }

  const showCropOverlay =
    workspace === "edit" && cropMode && cropRect && canvasWidth > 0 && canvasHeight > 0;
  const showOutpaintHandles =
    workspace === "expand" && canvasWidth > 0 && canvasHeight > 0 && sourceWidth > 0 && sourceHeight > 0;

  const cropBoxStyle = showCropOverlay
    ? {
        left: `${(cropRect.x / canvasWidth) * 100}%`,
        top: `${(cropRect.y / canvasHeight) * 100}%`,
        width: `${(cropRect.w / canvasWidth) * 100}%`,
        height: `${(cropRect.h / canvasHeight) * 100}%`
      }
    : undefined;

  const badgeInsideTop = showCropOverlay ? cropRect.y / canvasHeight < 0.08 : false;

  return (
    <div className="canvas-interaction-overlay" aria-hidden={!showCropOverlay && !showOutpaintHandles}>
      {/* Live brush / eraser cursor ring */}
      <div
        ref={brushRingRef}
        className={`brush-cursor-ring ${tool === "eraser" ? "is-eraser" : "is-brush"}`}
        style={{ opacity: 0 }}
      >
        <div
          className="brush-cursor-hardness"
          style={{
            width: `${Math.max(10, Math.min(100, hardness))}%`,
            height: `${Math.max(10, Math.min(100, hardness))}%`,
            borderWidth: `${Math.max(0.5, 1 / zoom)}px`
          }}
        />
        <span
          className="brush-cursor-dot"
          style={{ transform: `translate(-50%, -50%) scale(${invZoom})` }}
        />
      </div>

      {/* Interactive Crop Frame: clipped backdrop + rule-of-thirds + handles + badge */}
      {showCropOverlay && cropBoxStyle && (
        <>
          <div className="crop-overlay-clip">
            <div
              className="crop-frame-box"
              style={{
                ...cropBoxStyle,
                borderWidth: `${Math.max(1, 2 / zoom)}px`
              }}
            >
              <div
                className="crop-move-area"
                style={{ pointerEvents: spaceDown || busy ? "none" : "auto" }}
                onPointerDown={e => startCropDrag("move", e)}
                onPointerMove={moveCropDrag}
                onPointerUp={endCropDrag}
                onPointerCancel={endCropDrag}
              />
              <div className="crop-thirds-grid" aria-hidden="true">
                <span className="crop-third-v1" />
                <span className="crop-third-v2" />
                <span className="crop-third-h1" />
                <span className="crop-third-h2" />
              </div>
            </div>
          </div>

          <div className="crop-handles-layer" style={cropBoxStyle}>
            <div
              className="crop-dim-badge"
              style={{
                transform: badgeInsideTop
                  ? `translate(-50%, 8px) scale(${invZoom})`
                  : `translate(-50%, calc(-100% - 8px)) scale(${invZoom})`,
                transformOrigin: badgeInsideTop ? "top center" : "bottom center"
              }}
            >
              {Math.round(cropRect.w)} × {Math.round(cropRect.h)} px
            </div>
            {CROP_HANDLES.map(h => (
              <div
                key={h.id}
                role="slider"
                aria-label={h.label}
                data-crop-handle={h.id}
                className={`crop-handle ${h.className}`}
                style={{
                  transform: `translate(-50%, -50%) scale(${invZoom})`,
                  pointerEvents: spaceDown || busy ? "none" : "auto"
                }}
                onPointerDown={e => startCropDrag(h.id, e)}
                onPointerMove={moveCropDrag}
                onPointerUp={endCropDrag}
                onPointerCancel={endCropDrag}
              >
                <span className="crop-handle-visual" />
              </div>
            ))}
          </div>
        </>
      )}

      {/* Outpaint 4-edge interactive border handles */}
      {showOutpaintHandles && (
        <div
          className="outpaint-handles-layer"
          style={{ borderWidth: `${Math.max(1, 1.5 / zoom)}px` }}
        >
          {OUTPAINT_EDGES.map(({ id, label }) => {
            const val = outpaintBorders[id];
            const isDragging = draggingEdge === id;
            return (
              <div
                key={id}
                role="slider"
                aria-label={label}
                aria-valuenow={val}
                data-outpaint-edge={id}
                className={`outpaint-edge-handle outpaint-edge-${id} ${isDragging ? "dragging" : ""}`}
                style={{
                  transform: `translate(-50%, -50%) scale(${invZoom})`,
                  pointerEvents: spaceDown || busy ? "none" : "auto"
                }}
                onPointerDown={e => startOutpaintDrag(id, e)}
                onPointerMove={moveOutpaintDrag}
                onPointerUp={endOutpaintDrag}
                onPointerCancel={endOutpaintDrag}
                title={`${label} (drag outward)`}
              >
                <span className="outpaint-handle-pill" />
                {(val > 0 || isDragging) && (
                  <span className="outpaint-edge-badge">+{val}px</span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
