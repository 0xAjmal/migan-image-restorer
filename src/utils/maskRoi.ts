export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoiCluster {
  roi: Rect;
  /** Optional non-overlapping core region inside `roi` to composite for tiled clusters. */
  writeRect?: Rect;
  inferW: number;
  inferH: number;
  downscaled: boolean;
}

export const LAMA_INPUT_SIZE = 512;

/**
 * Caps ROI extraction and worker transfer dimensions for fixed-size models.
 * LaMa always runs at `LAMA_INPUT_SIZE × LAMA_INPUT_SIZE` (512×512), so
 * clamping each side to `LAMA_INPUT_SIZE` avoids oversized main-thread
 * pre-fill, multi-megabyte buffer transfers, and duplicate JS resampling.
 * MI-GAN preserves `inferW × inferH` as sized by `extractRoiClusters`.
 */
export function resolveInpaintTransferDimensions(
  modelKey: "migan" | "lama",
  inferW: number,
  inferH: number
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(inferW));
  const safeH = Math.max(1, Math.round(inferH));
  if (modelKey === "lama") {
    return {
      width: Math.min(safeW, LAMA_INPUT_SIZE),
      height: Math.min(safeH, LAMA_INPUT_SIZE)
    };
  }
  return { width: safeW, height: safeH };
}

const CELL = 8;

function rectsOverlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

function mergeRects(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w);
  const y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x2 - x, h: y2 - y };
}

/**
 * Merges overlapping rectangles to a fixed point using an iterative x-axis
 * sweep-line pass and returns the resulting non-overlapping rectangles sorted
 * deterministically by y then x.
 */
export function mergeOverlappingRects(rects: Rect[]): Rect[] {
  if (rects.length <= 1) return rects.slice();

  let current = rects.slice();
  let mergedAny = true;

  while (mergedAny && current.length > 1) {
    mergedAny = false;
    current.sort((a, b) => a.x - b.x || a.y - b.y);

    const active: Rect[] = [];
    const finished: Rect[] = [];

    for (let i = 0; i < current.length; i++) {
      let cur = current[i];

      // Retire active rectangles that end at or before cur.x
      for (let k = active.length - 1; k >= 0; k--) {
        const a = active[k];
        if (a.x + a.w <= cur.x) {
          finished.push(a);
          active[k] = active[active.length - 1];
          active.pop();
        }
      }

      // Merge cur with any overlapping active rectangles until fixed point
      let curMerged = true;
      while (curMerged) {
        curMerged = false;
        for (let k = active.length - 1; k >= 0; k--) {
          if (rectsOverlap(cur, active[k])) {
            cur = mergeRects(cur, active[k]);
            active[k] = active[active.length - 1];
            active.pop();
            curMerged = true;
            mergedAny = true;
          }
        }
      }

      active.push(cur);
    }

    for (let k = 0; k < active.length; k++) {
      finished.push(active[k]);
    }
    current = finished;
  }

  current.sort((a, b) => a.y - b.y || a.x - b.x);
  return current;
}

/**
 * Finds separate connected mask regions, expands each with context padding,
 * merges overlapping padded regions, and enforces a max inference dimension budget.
 */
export function extractRoiClusters(
  maskCanvas: HTMLCanvasElement,
  searchBounds: Rect,
  maxInferDim: number
): RoiCluster[] {
  const fullW = maskCanvas.width;
  const fullH = maskCanvas.height;
  const bx = Math.max(0, searchBounds.x);
  const by = Math.max(0, searchBounds.y);
  const bw = Math.min(fullW - bx, searchBounds.w);
  const bh = Math.min(fullH - by, searchBounds.h);
  if (bw <= 0 || bh <= 0) return [];

  const data = maskCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(bx, by, bw, bh).data;
  const gw = Math.ceil(bw / CELL);
  const gh = Math.ceil(bh / CELL);
  const occupied = new Uint8Array(gw * gh);

  for (let y = 0; y < bh; y++) {
    const gy = (y / CELL) | 0;
    const rowOff = y * bw;
    for (let x = 0; x < bw; x++) {
      if (data[(rowOff + x) * 4] < 128) {
        occupied[gy * gw + ((x / CELL) | 0)] = 1;
      }
    }
  }

  const visited = new Uint8Array(gw * gh);
  const paddedRects: Rect[] = [];
  const componentRects: Rect[] = [];
  const queue = new Int32Array(gw * gh);

  for (let idx = 0; idx < gw * gh; idx++) {
    if (!occupied[idx] || visited[idx]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;

    let minGx = gw, minGy = gh, maxGx = -1, maxGy = -1;
    while (head < tail) {
      const cur = queue[head++];
      const gx = cur % gw;
      const gy = (cur / gw) | 0;
      if (gx < minGx) minGx = gx;
      if (gx > maxGx) maxGx = gx;
      if (gy < minGy) minGy = gy;
      if (gy > maxGy) maxGy = gy;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = gy + dy;
        if (ny < 0 || ny >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= gw) continue;
          const nIdx = ny * gw + nx;
          if (occupied[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }

    const px0 = bx + minGx * CELL;
    const py0 = by + minGy * CELL;
    const px1 = Math.min(fullW, bx + (maxGx + 1) * CELL);
    const py1 = Math.min(fullH, by + (maxGy + 1) * CELL);
    const compW = px1 - px0;
    const compH = py1 - py0;
    componentRects.push({ x: px0, y: py0, w: compW, h: compH });
    const pad = Math.max(256, Math.round(Math.max(compW, compH) * 0.75));

    const rx = Math.max(0, px0 - pad);
    const ry = Math.max(0, py0 - pad);
    const rx2 = Math.min(fullW, px1 + pad);
    const ry2 = Math.min(fullH, py1 + pad);
    paddedRects.push({ x: rx, y: ry, w: rx2 - rx, h: ry2 - ry });
  }

  const mergedRects = mergeOverlappingRects(paddedRects);

  const hasOccupiedInRect = (r: Rect): boolean => {
    const gx0 = Math.max(0, Math.floor((r.x - bx) / CELL));
    const gy0 = Math.max(0, Math.floor((r.y - by) / CELL));
    const gx1 = Math.min(gw - 1, Math.floor((r.x + r.w - 1 - bx) / CELL));
    const gy1 = Math.min(gh - 1, Math.floor((r.y + r.h - 1 - by) / CELL));
    for (let gy = gy0; gy <= gy1; gy++) {
      const rowOff = gy * gw;
      for (let gx = gx0; gx <= gx1; gx++) {
        if (occupied[rowOff + gx]) return true;
      }
    }
    return false;
  };

  const buildAxisTiles = (start: number, length: number, tileDim: number, overlap: number) => {
    if (length <= tileDim) {
      return [{ roiStart: start, roiSize: length, writeStart: start, writeSize: length }];
    }
    const stride = Math.max(1, tileDim - overlap);
    const count = Math.max(2, Math.ceil((length - overlap) / stride));
    const roiStarts: number[] = [];
    for (let i = 0; i < count; i++) {
      const pos =
        i === count - 1
          ? start + length - tileDim
          : start + Math.round((i * (length - tileDim)) / (count - 1));
      roiStarts.push(pos);
    }
    const spans: Array<{ roiStart: number; roiSize: number; writeStart: number; writeSize: number }> = [];
    for (let i = 0; i < count; i++) {
      const writeStart =
        i === 0 ? start : Math.floor((roiStarts[i] + roiStarts[i - 1] + tileDim) / 2);
      const writeEnd =
        i === count - 1
          ? start + length
          : Math.floor((roiStarts[i + 1] + roiStarts[i] + tileDim) / 2);
      spans.push({
        roiStart: roiStarts[i],
        roiSize: tileDim,
        writeStart,
        writeSize: Math.max(1, writeEnd - writeStart)
      });
    }
    return spans;
  };

  const tileDim = Math.max(64, Math.floor(maxInferDim));
  const overlap = Math.min(128, Math.floor(tileDim / 4));
  const maxTileableComp = Math.max(1, tileDim - overlap);

  const clusters: RoiCluster[] = [];
  for (const roi of mergedRects) {
    const maxDim = Math.max(roi.w, roi.h);
    if (maxDim <= maxInferDim) {
      clusters.push({
        roi,
        inferW: roi.w,
        inferH: roi.h,
        downscaled: false
      });
      continue;
    }

    // Tile oversized multi-component clusters (e.g. scattered dust specks) at native resolution
    let compCount = 0;
    let maxCompDim = 0;
    for (let i = 0; i < componentRects.length; i++) {
      const c = componentRects[i];
      if (rectsOverlap(roi, c)) {
        compCount++;
        const cd = Math.max(c.w, c.h);
        if (cd > maxCompDim) maxCompDim = cd;
      }
    }

    if (compCount >= 2 && maxCompDim <= maxTileableComp) {
      const xSpans = buildAxisTiles(roi.x, roi.w, tileDim, overlap);
      const ySpans = buildAxisTiles(roi.y, roi.h, tileDim, overlap);
      for (let iy = 0; iy < ySpans.length; iy++) {
        const ys = ySpans[iy];
        for (let ix = 0; ix < xSpans.length; ix++) {
          const xs = xSpans[ix];
          const writeRect: Rect = {
            x: xs.writeStart,
            y: ys.writeStart,
            w: xs.writeSize,
            h: ys.writeSize
          };
          if (!hasOccupiedInRect(writeRect)) continue;
          const tileRoi: Rect = {
            x: xs.roiStart,
            y: ys.roiStart,
            w: xs.roiSize,
            h: ys.roiSize
          };
          clusters.push({
            roi: tileRoi,
            writeRect,
            inferW: tileRoi.w,
            inferH: tileRoi.h,
            downscaled: false
          });
        }
      }
      continue;
    }

    const scale = maxInferDim / maxDim;
    clusters.push({
      roi,
      inferW: Math.max(1, Math.round(roi.w * scale)),
      inferH: Math.max(1, Math.round(roi.h * scale)),
      downscaled: true
    });
  }

  return clusters;
}
