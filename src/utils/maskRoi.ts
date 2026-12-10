export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoiCluster {
  roi: Rect;
  inferW: number;
  inferH: number;
  downscaled: boolean;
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
    const pad = Math.max(256, Math.round(Math.max(compW, compH) * 0.75));

    const rx = Math.max(0, px0 - pad);
    const ry = Math.max(0, py0 - pad);
    const rx2 = Math.min(fullW, px1 + pad);
    const ry2 = Math.min(fullH, py1 + pad);
    paddedRects.push({ x: rx, y: ry, w: rx2 - rx, h: ry2 - ry });
  }

  const mergedRects = mergeOverlappingRects(paddedRects);

  return mergedRects.map(roi => {
    const maxDim = Math.max(roi.w, roi.h);
    const scale = maxDim > maxInferDim ? maxInferDim / maxDim : 1;
    return {
      roi,
      inferW: Math.max(1, Math.round(roi.w * scale)),
      inferH: Math.max(1, Math.round(roi.h * scale)),
      downscaled: scale < 1
    };
  });
}
