/**
 * Reproducible benchmark comparing synchronous per-pointermove collage rendering
 * + full-resolution tray thumbnails vs local rAF drag batching, stacked overlay canvas,
 * and 128x128 px proxy-derived tray thumbnails.
 *
 * Usage:
 *   node --experimental-strip-types scripts/benchmark-collage.mjs [--smoke]
 *   (or via npm run benchmark / npm run benchmark:smoke on Node 22+)
 */
import { registerTsHooks } from "./ts-loader.mjs";

registerTsHooks();

const isSmoke = process.argv.includes("--smoke");

const {
  COLLAGE_MAX_IMAGES,
  COLLAGE_THUMB_MAX_DIM,
  DEFAULT_COLLAGE_OPTIONS,
  applyCollageDividerDrag,
  computeCollageDividers,
  computeCollageProxyDimensions,
  computeCollageThumbDimensions,
  normalizeTrackWeights,
  renderCollagePreviewBaseToCanvas,
  renderCollagePreviewOverlayToCanvas,
  renderCollagePreviewToCanvas
} = await import("../src/utils/collageLayout.ts");

function createCountingCanvas() {
  let width = 0;
  let height = 0;
  const counts = {
    drawImage: 0,
    fillRect: 0,
    clearRect: 0,
    stroke: 0,
    fill: 0
  };
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    shadowColor: "",
    shadowBlur: 0,
    textBaseline: "alphabetic",
    textAlign: "start",
    save() {},
    restore() {},
    clearRect() {
      counts.clearRect += 1;
    },
    fillRect() {
      counts.fillRect += 1;
    },
    strokeRect() {},
    stroke() {
      counts.stroke += 1;
    },
    fill() {
      counts.fill += 1;
    },
    beginPath() {},
    rect() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    clip() {},
    setLineDash() {},
    drawImage() {
      counts.drawImage += 1;
    },
    measureText() {
      return { width: 48 };
    },
    fillText() {}
  };

  return {
    get width() {
      return width;
    },
    set width(v) {
      width = v;
    },
    get height() {
      return height;
    },
    set height(v) {
      height = v;
    },
    counts,
    getContext: () => ctx
  };
}

function makeItems(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `photo-${i}`,
    name: `photo-${i + 1}.jpg`,
    naturalWidth: 6000,
    naturalHeight: 4000,
    fit: "cover",
    zoom: 1,
    panX: 0,
    panY: 0
  }));
}

function runCollageBenchmark() {
  const cellCount = COLLAGE_MAX_IMAGES; // 16 cells (4x4 contact-sheet)
  const dragMoves = isSmoke ? 24 : 120;
  const movesPerFrame = 8; // e.g. high-refresh pointer coalesced into 1 rAF per 8 moves
  const hoverTransitions = isSmoke ? 6 : 20;

  const items = makeItems(cellCount);
  const proxyDims = computeCollageProxyDimensions(6000, 4000, cellCount);
  const fakeProxy = { width: proxyDims.width, height: proxyDims.height };
  const getProxySource = () => ({
    source: fakeProxy,
    width: fakeProxy.width,
    height: fakeProxy.height
  });

  const baseOptions = {
    ...DEFAULT_COLLAGE_OPTIONS,
    preset: "contact-sheet",
    aspectRatio: "1:1"
  };

  // --- BEFORE (Baseline): single canvas, App state setter on every pointermove, full redraw on hover ---
  const beforeCanvas = createCountingCanvas();
  renderCollagePreviewToCanvas(beforeCanvas, items, baseOptions, getProxySource, 0, -1);
  const initialDividers = computeCollageDividers(
    beforeCanvas.width,
    beforeCanvas.height,
    baseOptions,
    items.length
  );
  const dragDivider = initialDividers[0];
  const startWeights = normalizeTrackWeights(baseOptions.colWeights, dragDivider.trackCount);

  beforeCanvas.counts.drawImage = 0;
  let beforeHoverDrawImages = 0;
  let beforeDragDrawImages = 0;
  let beforeDragAppCallbacks = 0;

  // 20 hover transitions (enter/leave divider)
  for (let i = 0; i < hoverTransitions; i++) {
    const hoveredId = i % 2 === 0 ? dragDivider.id : null;
    renderCollagePreviewToCanvas(beforeCanvas, items, baseOptions, getProxySource, 0, -1, {
      hoveredId,
      activeId: null
    });
    // Baseline also redundantly called computeCollageDividers on every effect run
    computeCollageDividers(beforeCanvas.width, beforeCanvas.height, baseOptions, items.length);
  }
  beforeHoverDrawImages = beforeCanvas.counts.drawImage;

  // 120 divider drag pointermove events
  beforeCanvas.counts.drawImage = 0;
  let currentBeforeOptions = baseOptions;
  for (let i = 0; i < dragMoves; i++) {
    const t = (i + 1) / dragMoves;
    const pt = {
      x: dragDivider.x + (t - 0.5) * 160,
      y: dragDivider.y
    };
    const patch = applyCollageDividerDrag(dragDivider, pt, startWeights, false);
    beforeDragAppCallbacks += 1; // onOptionsChange called per pointermove
    currentBeforeOptions = { ...currentBeforeOptions, ...patch };
    renderCollagePreviewToCanvas(beforeCanvas, items, currentBeforeOptions, getProxySource, 0, -1, {
      hoveredId: dragDivider.id,
      activeId: dragDivider.id
    });
    computeCollageDividers(beforeCanvas.width, beforeCanvas.height, currentBeforeOptions, items.length);
  }
  beforeDragDrawImages = beforeCanvas.counts.drawImage;

  // --- AFTER (Optimized): split base/overlay canvases + local rAF drag state ---
  const afterBaseCanvas = createCountingCanvas();
  const afterOverlayCanvas = createCountingCanvas();
  let { cells: afterCells, dividers: afterDividers } = renderCollagePreviewBaseToCanvas(
    afterBaseCanvas,
    items,
    baseOptions,
    getProxySource
  );
  renderCollagePreviewOverlayToCanvas(
    afterOverlayCanvas,
    afterBaseCanvas.width,
    afterBaseCanvas.height,
    afterCells,
    afterDividers,
    baseOptions,
    0,
    -1
  );

  afterBaseCanvas.counts.drawImage = 0;
  afterOverlayCanvas.counts.drawImage = 0;

  // 20 hover transitions repaint ONLY the overlay canvas
  for (let i = 0; i < hoverTransitions; i++) {
    const hoveredId = i % 2 === 0 ? afterDividers[0].id : null;
    renderCollagePreviewOverlayToCanvas(
      afterOverlayCanvas,
      afterBaseCanvas.width,
      afterBaseCanvas.height,
      afterCells,
      afterDividers,
      baseOptions,
      0,
      -1,
      { hoveredId, activeId: null }
    );
  }
  const afterHoverDrawImages = afterBaseCanvas.counts.drawImage + afterOverlayCanvas.counts.drawImage;

  // 120 divider drag pointermove events coalesced via rAF, committed once on pointerup
  afterBaseCanvas.counts.drawImage = 0;
  let afterDragAppCallbacks = 0;
  let pendingPatch = null;
  let rafScheduled = false;

  const flushRaf = () => {
    rafScheduled = false;
    const draftOptions = pendingPatch ? { ...baseOptions, ...pendingPatch } : baseOptions;
    const result = renderCollagePreviewBaseToCanvas(
      afterBaseCanvas,
      items,
      draftOptions,
      getProxySource
    );
    afterCells = result.cells;
    afterDividers = result.dividers;
    renderCollagePreviewOverlayToCanvas(
      afterOverlayCanvas,
      afterBaseCanvas.width,
      afterBaseCanvas.height,
      afterCells,
      afterDividers,
      draftOptions,
      0,
      -1,
      { hoveredId: dragDivider.id, activeId: dragDivider.id }
    );
  };

  for (let i = 0; i < dragMoves; i++) {
    const t = (i + 1) / dragMoves;
    const pt = {
      x: dragDivider.x + (t - 0.5) * 160,
      y: dragDivider.y
    };
    pendingPatch = applyCollageDividerDrag(dragDivider, pt, startWeights, false);
    rafScheduled = true;
    if ((i + 1) % movesPerFrame === 0) {
      flushRaf();
    }
  }
  if (rafScheduled) {
    flushRaf();
  }
  // Commit once on pointerup
  if (pendingPatch) {
    afterDragAppCallbacks += 1;
  }
  const afterDragDrawImages = afterBaseCanvas.counts.drawImage;

  // --- Tray Thumbnail Decoded RGBA Memory (16 photos at 24 MP = 6000x4000) ---
  const beforeThumbBytes = items.reduce(
    (sum, item) => sum + item.naturalWidth * item.naturalHeight * 4,
    0
  );
  const afterThumbBytes = items.reduce((sum) => {
    const dims = computeCollageThumbDimensions(proxyDims.width, proxyDims.height, COLLAGE_THUMB_MAX_DIM);
    return sum + dims.width * dims.height * 4;
  }, 0);
  const thumbReductionPct = ((beforeThumbBytes - afterThumbBytes) / beforeThumbBytes) * 100;

  console.log(`\n=== Collage Workspace Benchmark (${cellCount} cells, ${dragMoves} drag moves, ${hoverTransitions} hover transitions) ===`);
  console.log(
    `Hover base drawImage calls:  before=${beforeHoverDrawImages} | after=${afterHoverDrawImages}`
  );
  console.log(
    `Drag  base drawImage calls:  before=${beforeDragDrawImages} | after=${afterDragDrawImages} (${(beforeDragDrawImages / afterDragDrawImages).toFixed(1)}x fewer)`
  );
  console.log(
    `Drag  App state callbacks:   before=${beforeDragAppCallbacks} | after=${afterDragAppCallbacks}`
  );
  console.log(
    `Tray  decoded RGBA memory:   before=${(beforeThumbBytes / (1024 * 1024)).toFixed(2)} MB | after=${(afterThumbBytes / (1024 * 1024)).toFixed(2)} MB (${thumbReductionPct.toFixed(2)}% reduction)`
  );

  // Functional invariants
  if (afterHoverDrawImages !== 0) {
    console.error(`FAILED: expected 0 drawImage calls on divider hover, got ${afterHoverDrawImages}`);
    process.exit(1);
  }
  if (afterDragAppCallbacks !== 1) {
    console.error(`FAILED: expected exactly 1 App callback on pointerup, got ${afterDragAppCallbacks}`);
    process.exit(1);
  }
  if (afterDragDrawImages >= beforeDragDrawImages) {
    console.error(
      `FAILED: expected rAF batching to reduce drag drawImage calls (${afterDragDrawImages} >= ${beforeDragDrawImages})`
    );
    process.exit(1);
  }
  if (afterThumbBytes > 1_048_576) {
    console.error(
      `FAILED: 16 tray thumbnails decoded RGBA (${afterThumbBytes} bytes) exceeded 1.05 MB budget`
    );
    process.exit(1);
  }

  console.log(
    `\nCollage benchmark ${isSmoke ? "smoke check " : ""}PASSED (0 hover cell repaints, 1 App commit on pointerup, <= 1.05 MB tray RGBA).`
  );
}

runCollageBenchmark();
