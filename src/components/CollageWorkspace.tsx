import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibleSelectableRow } from "./AccessibleSelectableRow";
import { SrOnly } from "./SrOnly";
import {
  COLLAGE_ASPECT_RATIOS,
  COLLAGE_DIVIDER_MIN_HIT_BAND_PX,
  COLLAGE_MAX_IMAGES,
  COLLAGE_PRESETS,
  applyCollageDividerDrag,
  computeCollageCanvasDimensions,
  computeCollageDividers,
  findFittingCollagePreset,
  getCollageActiveSlotCapacity,
  getCollagePresetMeta,
  hasCustomCollageSplits,
  hitTestCollageCell,
  hitTestCollageDivider,
  normalizeTrackWeights,
  renderCollagePreviewToCanvas,
  resetCollageDivider,
  type CollageAspectRatioId,
  type CollageCellFit,
  type CollageCellRect,
  type CollageDivider,
  type CollageDividerOrientation,
  type CollageItemMeta,
  type CollageLayoutOptions,
  type CollagePresetId
} from "../utils/collageLayout";

export interface CollageWorkspaceItem extends CollageItemMeta {
  file: File;
  thumbUrl: string;
}

export interface CollageWorkspaceProps {
  items: CollageWorkspaceItem[];
  options: CollageLayoutOptions;
  exporting: boolean;
  getProxySource: (item: CollageItemMeta) => { source: CanvasImageSource; width: number; height: number } | null;
  onAddFiles: (files: FileList | File[]) => void;
  onRemoveItem: (id: string) => void;
  onClearAll: () => void;
  onSwapItems: (fromIndex: number, toIndex: number) => void;
  onUpdateItem: (id: string, patch: Partial<Pick<CollageItemMeta, "fit" | "zoom" | "panX" | "panY">>) => void;
  onOptionsChange: (patch: Partial<CollageLayoutOptions>) => void;
  onOpenFilePicker: () => void;
  onExportCollage: () => void;
}

const BG_SWATCHES = [
  { label: "Obsidian", color: "#111720" },
  { label: "Pure Black", color: "#000000" },
  { label: "Pure White", color: "#ffffff" },
  { label: "Warm Paper", color: "#f4f1ea" }
] as const;

type StageInteractionMode = "pan" | "swap";

export function CollageWorkspace({
  items,
  options,
  exporting,
  getProxySource,
  onAddFiles,
  onRemoveItem,
  onClearAll,
  onSwapItems,
  onUpdateItem,
  onOptionsChange,
  onOpenFilePicker,
  onExportCollage
}: CollageWorkspaceProps) {
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cellsRef = useRef<CollageCellRect[]>([]);
  const dividersRef = useRef<CollageDivider[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [stageMode, setStageMode] = useState<StageInteractionMode>("swap");
  const [dragOverStage, setDragOverStage] = useState(false);
  const [dragSourceIdx, setDragSourceIdx] = useState<number | null>(null);
  const [dragTargetIdx, setDragTargetIdx] = useState<number>(-1);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const [hoveredDivider, setHoveredDivider] = useState<{
    id: string;
    orientation: CollageDividerOrientation;
  } | null>(null);
  const [activeDivider, setActiveDivider] = useState<{
    id: string;
    orientation: CollageDividerOrientation;
  } | null>(null);

  const dividerDragRef = useRef<{
    divider: CollageDivider;
    startWeights: number[];
  } | null>(null);

  const panDragRef = useRef<{
    cellIndex: number;
    itemId: string;
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
    cellW: number;
    cellH: number;
  } | null>(null);

  const swapDragRef = useRef<{
    fromIndex: number;
  } | null>(null);

  // Clamp selectedIndex when items change
  useEffect(() => {
    if (items.length === 0) {
      setSelectedIndex(-1);
    } else if (selectedIndex < 0 || selectedIndex >= items.length) {
      setSelectedIndex(items.length - 1);
    }
  }, [items.length, selectedIndex]);

  // Redraw live preview canvas whenever items, options, selection, or divider highlight change
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    cellsRef.current = renderCollagePreviewToCanvas(
      canvas,
      items,
      options,
      getProxySource,
      selectedIndex,
      dragTargetIdx,
      {
        hoveredId: hoveredDivider?.id ?? null,
        activeId: activeDivider?.id ?? null
      }
    );
    dividersRef.current = computeCollageDividers(canvas.width, canvas.height, options, items.length);
  }, [items, options, getProxySource, selectedIndex, dragTargetIdx, hoveredDivider, activeDivider]);

  const canvasCoordsFromEvent = useCallback((clientX: number, clientY: number) => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height
    };
  }, []);

  const selectCell = useCallback(
    (index: number) => {
      if (index < 0 || index >= items.length) return;
      setSelectedIndex(index);
      const item = items[index];
      if (item) {
        setStatusAnnouncement(`Selected cell ${index + 1} of ${items.length}: ${item.name}.`);
      }
    },
    [items]
  );

  const swapCells = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= items.length ||
        toIndex >= items.length
      ) {
        return;
      }
      const movedItem = items[fromIndex];
      onSwapItems(fromIndex, toIndex);
      setSelectedIndex(toIndex);
      if (movedItem) {
        setStatusAnnouncement(
          `Swapped ${movedItem.name} from cell ${fromIndex + 1} to cell ${toIndex + 1}.`
        );
      }
    },
    [items, onSwapItems]
  );

  const handleRemoveItem = useCallback(
    (item: CollageWorkspaceItem) => {
      onRemoveItem(item.id);
      setStatusAnnouncement(`Removed ${item.name} from collage.`);
    },
    [onRemoveItem]
  );

  const getDividerHitBandCanvasPx = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return COLLAGE_DIVIDER_MIN_HIT_BAND_PX;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return COLLAGE_DIVIDER_MIN_HIT_BAND_PX;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return COLLAGE_DIVIDER_MIN_HIT_BAND_PX * Math.max(scaleX, scaleY);
  }, []);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || items.length === 0) return;
    const pt = canvasCoordsFromEvent(e.clientX, e.clientY);
    if (!pt) return;

    // Prioritize interactive gutter dividers before cell swap or pan drags
    const hitDivider = hitTestCollageDivider(pt, dividersRef.current, getDividerHitBandCanvasPx());
    if (hitDivider) {
      const startWeights =
        hitDivider.kind === "col"
          ? normalizeTrackWeights(options.colWeights, hitDivider.trackCount)
          : hitDivider.kind === "row"
            ? normalizeTrackWeights(options.rowWeights, hitDivider.trackCount)
            : [];
      dividerDragRef.current = { divider: hitDivider, startWeights };
      const indicator = { id: hitDivider.id, orientation: hitDivider.orientation };
      setActiveDivider(indicator);
      setHoveredDivider(indicator);
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    const hitIdx = hitTestCollageCell(pt, cellsRef.current);
    if (hitIdx < 0 || hitIdx >= items.length) return;

    selectCell(hitIdx);
    const cell = cellsRef.current.find(c => c.index === hitIdx);
    const item = items[hitIdx];
    if (!cell || !item) return;

    e.currentTarget.setPointerCapture(e.pointerId);

    if (stageMode === "swap") {
      swapDragRef.current = { fromIndex: hitIdx };
      setDragTargetIdx(hitIdx);
    } else {
      const rect = e.currentTarget.getBoundingClientRect();
      const scaleX = rect.width / Math.max(1, e.currentTarget.width);
      const scaleY = rect.height / Math.max(1, e.currentTarget.height);
      panDragRef.current = {
        cellIndex: hitIdx,
        itemId: item.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: item.panX,
        origPanY: item.panY,
        cellW: Math.max(40, cell.w * scaleX),
        cellH: Math.max(40, cell.imageH * scaleY)
      };
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dividerDragRef.current) {
      const pt = canvasCoordsFromEvent(e.clientX, e.clientY);
      if (!pt) return;
      const patch = applyCollageDividerDrag(
        dividerDragRef.current.divider,
        pt,
        dividerDragRef.current.startWeights,
        !e.shiftKey
      );
      onOptionsChange(patch);
      return;
    }

    if (swapDragRef.current) {
      const pt = canvasCoordsFromEvent(e.clientX, e.clientY);
      if (!pt) return;
      const hitIdx = hitTestCollageCell(pt, cellsRef.current);
      setDragTargetIdx(hitIdx >= 0 && hitIdx < items.length ? hitIdx : -1);
      return;
    }

    if (panDragRef.current) {
      const drag = panDragRef.current;
      const dx = (e.clientX - drag.startClientX) / (drag.cellW * 0.5);
      const dy = (e.clientY - drag.startClientY) / (drag.cellH * 0.5);
      const nextPanX = Math.max(-1, Math.min(1, Math.round((drag.origPanX + dx) * 100) / 100));
      const nextPanY = Math.max(-1, Math.min(1, Math.round((drag.origPanY + dy) * 100) / 100));
      onUpdateItem(drag.itemId, { panX: nextPanX, panY: nextPanY });
      return;
    }

    const pt = canvasCoordsFromEvent(e.clientX, e.clientY);
    if (!pt) return;
    const hitDivider = hitTestCollageDivider(pt, dividersRef.current, getDividerHitBandCanvasPx());
    setHoveredDivider(prev => {
      if (!hitDivider) return prev ? null : prev;
      if (prev && prev.id === hitDivider.id && prev.orientation === hitDivider.orientation) {
        return prev;
      }
      return { id: hitDivider.id, orientation: hitDivider.orientation };
    });
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (dividerDragRef.current) {
      dividerDragRef.current = null;
      setActiveDivider(null);
      return;
    }
    if (swapDragRef.current) {
      const from = swapDragRef.current.fromIndex;
      const pt = canvasCoordsFromEvent(e.clientX, e.clientY);
      const to = pt ? hitTestCollageCell(pt, cellsRef.current) : -1;
      swapDragRef.current = null;
      setDragTargetIdx(-1);
      if (to >= 0 && to < items.length && to !== from) {
        swapCells(from, to);
      }
    }
    panDragRef.current = null;
  };

  const handleCanvasPointerLeave = () => {
    if (!dividerDragRef.current) {
      setHoveredDivider(null);
    }
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (items.length === 0) return;
    const pt = canvasCoordsFromEvent(e.clientX, e.clientY);
    if (!pt) return;
    const hitDivider = hitTestCollageDivider(pt, dividersRef.current, getDividerHitBandCanvasPx());
    if (hitDivider) {
      onOptionsChange(resetCollageDivider(hitDivider));
    }
  };

  const selectedItem = selectedIndex >= 0 && selectedIndex < items.length ? items[selectedIndex] : null;
  const previewDims = computeCollageCanvasDimensions(options.aspectRatio, 2400);
  const activePresetMeta = getCollagePresetMeta(options.preset);
  const activeSlotCapacity = getCollageActiveSlotCapacity(options, items.length);
  const overflowCount = Math.max(0, items.length - activeSlotCapacity);
  const fittingPreset = overflowCount > 0 ? findFittingCollagePreset(items.length, options.preset) : null;
  const hasCustomSplits = hasCustomCollageSplits(options);
  const dividerCursorClass =
    (activeDivider ?? hoveredDivider)?.orientation === "vertical"
      ? " cursor-col-resize"
      : (activeDivider ?? hoveredDivider)?.orientation === "horizontal"
        ? " cursor-row-resize"
        : "";

  return (
    <div
      className="collage-workspace"
      onDragOver={e => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOverStage(true);
        }
      }}
      onDragLeave={e => {
        if (e.currentTarget === e.target) {
          setDragOverStage(false);
        }
      }}
      onDrop={e => {
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          setDragOverStage(false);
          onAddFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="collage-stage-panel">
        <div className="canvas-head">
          <span>
            COLLAGE · {items.length}/{COLLAGE_MAX_IMAGES} IMAGES · {previewDims.width}×{previewDims.height} PX
          </span>
          <div className="collage-stage-controls">
            {hasCustomSplits && (
              <button
                type="button"
                className="subtle small-btn collage-reset-splits-btn"
                onClick={() =>
                  onOptionsChange({
                    colWeights: undefined,
                    rowWeights: undefined,
                    heroSplit: undefined
                  })
                }
                title="Restore equal grid columns, rows, and default 62% hero split"
              >
                Reset Splits
              </button>
            )}
            <div className="collage-mode-toggle" role="group" aria-label="Canvas drag mode">
              <button
                type="button"
                className={`seg-btn ${stageMode === "swap" ? "active" : ""}`}
                aria-pressed={stageMode === "swap"}
                onClick={() => setStageMode("swap")}
                title="Drag a cell onto another cell to swap their positions"
              >
                Swap Cells
              </button>
              <button
                type="button"
                className={`seg-btn ${stageMode === "pan" ? "active" : ""}`}
                aria-pressed={stageMode === "pan"}
                onClick={() => setStageMode("pan")}
                title="Drag inside the selected cell to pan the image"
              >
                Pan Image
              </button>
            </div>
          </div>
        </div>

        <div className={`collage-stage-viewport${dragOverStage ? " drag-over" : ""}`}>
          {items.length === 0 ? (
            <div
              className="collage-empty-dropzone"
              onClick={onOpenFilePicker}
            >
              <strong>Drop 2 to 16 images here, or click to browse</strong>
              <span>
                Assemble grids, hero strips, or contact sheets locally in your browser · PNG, JPG, WEBP, BMP, RAW, TIFF, SVG
              </span>
              <button
                type="button"
                className="primary small-btn"
                onClick={e => {
                  e.stopPropagation();
                  onOpenFilePicker();
                }}
              >
                + Add Images
              </button>
            </div>
          ) : (
            <canvas
              ref={previewCanvasRef}
              className={`collage-preview-canvas ${stageMode === "pan" ? "mode-pan" : "mode-swap"}${dividerCursorClass}`}
              aria-label="Interactive collage preview canvas"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onPointerLeave={handleCanvasPointerLeave}
              onDoubleClick={handleCanvasDoubleClick}
            />
          )}
        </div>

        {items.length > 0 && (
          <div className="collage-tray-bar" aria-label="Collage image tray">
            <div className="collage-tray-head">
              <span>Photo Tray</span>
              <div className="collage-tray-actions">
                <button
                  type="button"
                  className="subtle small-btn"
                  onClick={onOpenFilePicker}
                  disabled={items.length >= COLLAGE_MAX_IMAGES}
                >
                  + Add ({items.length}/{COLLAGE_MAX_IMAGES})
                </button>
                <button
                  type="button"
                  className="subtle small-btn"
                  onClick={onClearAll}
                >
                  Clear All
                </button>
              </div>
            </div>
            {overflowCount > 0 && (
              <div className="collage-tray-overflow-notice" role="status">
                <span>
                  {overflowCount} {overflowCount === 1 ? "photo is" : "photos are"} outside the{" "}
                  {activePresetMeta.label} ({activeSlotCapacity}-slot) limit and hidden from export.
                </span>
                {fittingPreset && (
                  <button
                    type="button"
                    className="subtle small-btn collage-tray-switch-btn"
                    onClick={() =>
                      onOptionsChange({
                        preset: fittingPreset.id,
                        colWeights: undefined,
                        rowWeights: undefined,
                        heroSplit: undefined
                      })
                    }
                  >
                    Switch to {fittingPreset.label}
                  </button>
                )}
              </div>
            )}
            <div className="collage-tray-list" role="list" aria-label="Photo tray items">
              {items.map((item, idx) => {
                const isOverflow = idx >= activeSlotCapacity;
                return (
                <AccessibleSelectableRow
                  key={item.id}
                  selected={idx === selectedIndex}
                  onSelect={() => selectCell(idx)}
                  selectLabel={`Select cell ${idx + 1}: ${item.name}`}
                  selectTitle={
                    isOverflow
                      ? `${item.name} — hidden from export (outside ${activePresetMeta.label} ${activeSlotCapacity}-slot limit)`
                      : `Select cell ${idx + 1}: ${item.name}`
                  }
                  className={`collage-tray-item${dragSourceIdx === idx ? " dragging" : ""}${isOverflow ? " overflow" : ""}`}
                  selectButtonClassName="collage-tray-select"
                  actionsClassName="collage-tray-item-actions"
                  draggable
                  onDragStart={e => {
                    setDragSourceIdx(idx);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(idx));
                  }}
                  onDragOver={e => {
                    if (dragSourceIdx !== null) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                    }
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragSourceIdx !== null && dragSourceIdx !== idx) {
                      swapCells(dragSourceIdx, idx);
                    }
                    setDragSourceIdx(null);
                  }}
                  onDragEnd={() => setDragSourceIdx(null)}
                  actions={
                    <>
                      <button
                        type="button"
                        className="collage-tray-action-btn"
                        aria-label={`Move ${item.name} earlier`}
                        title="Move Earlier"
                        disabled={idx === 0}
                        onClick={() => swapCells(idx, idx - 1)}
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        className="collage-tray-action-btn"
                        aria-label={`Move ${item.name} later`}
                        title="Move Later"
                        disabled={idx >= items.length - 1}
                        onClick={() => swapCells(idx, idx + 1)}
                      >
                        →
                      </button>
                      <button
                        type="button"
                        className="collage-tray-action-btn collage-tray-remove-btn"
                        aria-label={`Remove ${item.name}`}
                        title={`Remove ${item.name}`}
                        onClick={() => handleRemoveItem(item)}
                      >
                        ×
                      </button>
                    </>
                  }
                >
                  <span className="collage-tray-thumb-wrap">
                    <img
                      src={item.thumbUrl}
                      alt=""
                      aria-hidden="true"
                      className="collage-tray-thumb"
                      draggable={false}
                    />
                    <span className="collage-tray-index" aria-hidden="true">
                      {idx + 1}
                    </span>
                  </span>
                  {isOverflow && (
                    <span className="collage-tray-overflow-badge">Hidden</span>
                  )}
                </AccessibleSelectableRow>
                );
              })}
            </div>
          </div>
        )}

        <div role="status" aria-live="polite" aria-atomic="true">
          <SrOnly>{statusAnnouncement}</SrOnly>
        </div>
      </div>

      <aside className="inspector collage-inspector" aria-label="Collage settings">
        <div className="insp-section">
          <div className="insp-title">Layout Preset</div>
          <div className="collage-chip-grid">
            {COLLAGE_PRESETS.map(preset => (
              <button
                key={preset.id}
                type="button"
                className={`subtle small-btn collage-chip${options.preset === preset.id ? " active" : ""}`}
                aria-pressed={options.preset === preset.id}
                onClick={() =>
                  onOptionsChange({
                    preset: preset.id as CollagePresetId,
                    colWeights: undefined,
                    rowWeights: undefined,
                    heroSplit: undefined
                  })
                }
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="insp-section">
          <div className="insp-title">Canvas Aspect Ratio</div>
          <div className="collage-chip-grid collage-aspect-grid">
            {COLLAGE_ASPECT_RATIOS.map(ratio => (
              <button
                key={ratio.id}
                type="button"
                className={`subtle small-btn collage-chip${options.aspectRatio === ratio.id ? " active" : ""}`}
                aria-pressed={options.aspectRatio === ratio.id}
                onClick={() => onOptionsChange({ aspectRatio: ratio.id as CollageAspectRatioId })}
              >
                {ratio.label}
              </button>
            ))}
          </div>
        </div>

        <div className="insp-section">
          <div className="insp-title">Spacing &amp; Style</div>
          <div className="adj-sliders-col">
            <label className="slider-field">
              <span>Outer Padding <b>{options.padding}px</b></span>
              <input
                type="range"
                min={0}
                max={80}
                value={options.padding}
                onChange={e => onOptionsChange({ padding: Number(e.target.value) })}
              />
            </label>
            <label className="slider-field">
              <span>Cell Gutter <b>{options.gutter}px</b></span>
              <input
                type="range"
                min={0}
                max={60}
                value={options.gutter}
                onChange={e => onOptionsChange({ gutter: Number(e.target.value) })}
              />
            </label>
            <label className="slider-field">
              <span>Corner Radius <b>{options.cornerRadius}px</b></span>
              <input
                type="range"
                min={0}
                max={48}
                value={options.cornerRadius}
                onChange={e => onOptionsChange({ cornerRadius: Number(e.target.value) })}
              />
            </label>
          </div>

          <div className="collage-bg-row">
            <label className="engine-select">
              Background
              <input
                type="color"
                value={options.bgColor}
                onChange={e => onOptionsChange({ bgColor: e.target.value })}
                aria-label="Collage background color"
              />
            </label>
            <div className="collage-swatch-row">
              {BG_SWATCHES.map(swatch => {
                const isSelectedSwatch = options.bgColor.toLowerCase() === swatch.color;
                return (
                  <button
                    key={swatch.color}
                    type="button"
                    className={`collage-swatch-btn${isSelectedSwatch ? " active" : ""}`}
                    style={{ backgroundColor: swatch.color }}
                    title={swatch.label}
                    aria-label={`Set background to ${swatch.label}`}
                    aria-pressed={isSelectedSwatch}
                    onClick={() => onOptionsChange({ bgColor: swatch.color })}
                  />
                );
              })}
            </div>
          </div>

          <label className="check-pill collage-caption-check">
            <input
              type="checkbox"
              checked={options.showCaptions}
              onChange={e => onOptionsChange({ showCaptions: e.target.checked })}
            />
            Show filename captions
          </label>
        </div>

        <div className="insp-section">
          <div className="insp-title">
            Selected Cell {selectedItem ? `(#${selectedIndex + 1})` : ""}
          </div>
          {selectedItem ? (
            <>
              <div className="collage-selected-name" title={selectedItem.name}>
                {selectedItem.name}
              </div>
              <div className="row-inputs">
                {(["cover", "contain"] as CollageCellFit[]).map(fit => (
                  <button
                    key={fit}
                    type="button"
                    className={`subtle small-btn collage-chip${selectedItem.fit === fit ? " active" : ""}`}
                    aria-pressed={selectedItem.fit === fit}
                    onClick={() => onUpdateItem(selectedItem.id, { fit })}
                  >
                    {fit === "cover" ? "Cover" : "Contain"}
                  </button>
                ))}
                <button
                  type="button"
                  className="subtle small-btn"
                  onClick={() => onUpdateItem(selectedItem.id, { zoom: 1, panX: 0, panY: 0 })}
                >
                  Reset
                </button>
              </div>

              <div className="collage-position-group">
                <span className="collage-position-label">Cell Position</span>
                <div className="collage-position-row">
                  <button
                    type="button"
                    className="subtle small-btn"
                    disabled={selectedIndex <= 0}
                    onClick={() => swapCells(selectedIndex, selectedIndex - 1)}
                  >
                    Move Earlier
                  </button>
                  <button
                    type="button"
                    className="subtle small-btn"
                    disabled={selectedIndex >= items.length - 1}
                    onClick={() => swapCells(selectedIndex, selectedIndex + 1)}
                  >
                    Move Later
                  </button>
                  <select
                    className="collage-swap-select"
                    aria-label="Swap with cell"
                    value=""
                    disabled={items.length < 2}
                    onChange={e => {
                      const targetIdx = Number(e.target.value);
                      if (Number.isInteger(targetIdx) && targetIdx >= 0 && targetIdx < items.length) {
                        swapCells(selectedIndex, targetIdx);
                      }
                    }}
                  >
                    <option value="" disabled>
                      Swap with…
                    </option>
                    {items.map((item, idx) =>
                      idx === selectedIndex ? null : (
                        <option key={item.id} value={idx}>
                          Cell #{idx + 1}
                        </option>
                      )
                    )}
                  </select>
                </div>
              </div>

              <div className="adj-sliders-col">
                <label className="slider-field">
                  <span>Zoom <b>{Math.round(selectedItem.zoom * 100)}%</b></span>
                  <input
                    type="range"
                    min={100}
                    max={300}
                    value={Math.round(selectedItem.zoom * 100)}
                    onChange={e => onUpdateItem(selectedItem.id, { zoom: Number(e.target.value) / 100 })}
                  />
                </label>
                <label className="slider-field">
                  <span>Pan X <b>{Math.round(selectedItem.panX * 100)}%</b></span>
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    value={Math.round(selectedItem.panX * 100)}
                    onChange={e => onUpdateItem(selectedItem.id, { panX: Number(e.target.value) / 100 })}
                  />
                </label>
                <label className="slider-field">
                  <span>Pan Y <b>{Math.round(selectedItem.panY * 100)}%</b></span>
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    value={Math.round(selectedItem.panY * 100)}
                    onChange={e => onUpdateItem(selectedItem.id, { panY: Number(e.target.value) / 100 })}
                  />
                </label>
              </div>
            </>
          ) : (
            <p className="hint-text">Add images and click a cell to adjust fit, zoom, and pan.</p>
          )}
        </div>

        <div className="insp-section collage-export-footer">
          <button
            type="button"
            className="primary full-width-btn"
            disabled={items.length === 0 || exporting}
            onClick={onExportCollage}
          >
            {exporting ? "Preparing Export…" : "↓ Export Collage"}
          </button>
        </div>
      </aside>
    </div>
  );
}
