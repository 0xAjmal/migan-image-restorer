/**
 * Reproducible Node 22 benchmark comparing baseline JS projective warp vs:
 *   1. Optimized warpPerspectiveRgba (affine specialization, single 1/den, bitwise rounding, reusable outBuffer)
 *   2. Native Canvas 2D affine fast path (setTransform + drawImage, zero getImageData / pixel loop)
 *
 * Covers 1280x720 proxy and 3840x2160 4K cases, including 45-degree expanded 4243x4243 rotation.
 *
 * Usage:
 *   node --experimental-strip-types scripts/benchmark-geometry.mjs
 */
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      !/\.[a-z0-9]+$/i.test(specifier)
    ) {
      const candidate = resolve(dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  }
});

const {
  composeGeometryHomography,
  isAffineHomography,
  warpPerspectiveCanvas,
  warpPerspectiveRgba
} = await import("../src/utils/perspective.ts");

const EPS = 1e-10;

// Exact pre-optimization baseline implementation from commit 0bb4551
function baselineWarpPerspectiveRgba(srcRgba, srcW, srcH, dstToSrc, outW, outH) {
  const dst = new Uint8ClampedArray(outW * outH * 4);
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = dstToSrc;
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  for (let dy = 0; dy < outH; dy++) {
    const py = dy + 0.5;
    let numX = h0 * 0.5 + h1 * py + h2;
    let numY = h3 * 0.5 + h4 * py + h5;
    let den = h6 * 0.5 + h7 * py + h8;
    const rowOffset = dy * outW * 4;

    for (let dx = 0; dx < outW; dx++) {
      if (Math.abs(den) > EPS) {
        const sx = numX / den - 0.5;
        const sy = numY / den - 0.5;

        if (sx >= -0.5 && sx <= maxX + 0.5 && sy >= -0.5 && sy <= maxY + 0.5) {
          const cx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
          const cy = sy < 0 ? 0 : sy > maxY ? maxY : sy;

          const x0 = Math.floor(cx);
          const y0 = Math.floor(cy);
          const x1 = x0 < maxX ? x0 + 1 : maxX;
          const y1 = y0 < maxY ? y0 + 1 : maxY;

          const fx = cx - x0;
          const fy = cy - y0;
          const invFx = 1 - fx;
          const invFy = 1 - fy;

          const w00 = invFx * invFy;
          const w10 = fx * invFy;
          const w01 = invFx * fy;
          const w11 = fx * fy;

          const i00 = (y0 * srcW + x0) * 4;
          const i10 = (y0 * srcW + x1) * 4;
          const i01 = (y1 * srcW + x0) * 4;
          const i11 = (y1 * srcW + x1) * 4;

          const outIdx = rowOffset + dx * 4;
          dst[outIdx] = Math.round(
            srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11
          );
          dst[outIdx + 1] = Math.round(
            srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11
          );
          dst[outIdx + 2] = Math.round(
            srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11
          );
          dst[outIdx + 3] = Math.round(
            srcRgba[i00 + 3] * w00 + srcRgba[i10 + 3] * w10 + srcRgba[i01 + 3] * w01 + srcRgba[i11 + 3] * w11
          );
        }
      }

      numX += h0;
      numY += h3;
      den += h6;
    }
  }

  return dst;
}

function makeBuf(w, h) {
  const b = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < b.length; i += 4) {
    b[i] = (i * 7) & 255;
    b[i + 1] = (i * 13) & 255;
    b[i + 2] = (i * 29) & 255;
    b[i + 3] = 255;
  }
  return b;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function runBench(label, w, h, params, runs = 5) {
  const src = makeBuf(w, h);
  const c = composeGeometryHomography(w, h, params);
  const reusableOut = new Uint8ClampedArray(c.outWidth * c.outHeight * 4);

  // Warmup
  baselineWarpPerspectiveRgba(src, w, h, c.dstToSrc, c.outWidth, c.outHeight);
  warpPerspectiveRgba(src, w, h, c.dstToSrc, c.outWidth, c.outHeight, reusableOut);

  const baseTimes = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    baselineWarpPerspectiveRgba(src, w, h, c.dstToSrc, c.outWidth, c.outHeight);
    baseTimes.push(performance.now() - t0);
  }

  const optTimes = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    warpPerspectiveRgba(src, w, h, c.dstToSrc, c.outWidth, c.outHeight, reusableOut);
    optTimes.push(performance.now() - t0);
  }

  const baseMed = median(baseTimes);
  const optMed = median(optTimes);
  const speedup = baseMed / optMed;
  const affineTag = isAffineHomography(c.srcToDst) ? "AFFINE (Canvas 2D fast path)" : "PROJECTIVE (Web Worker)";

  console.log(
    `${label} (${w}x${h} -> ${c.outWidth}x${c.outHeight}) [${affineTag}]\n` +
      `  baseline JS: ${baseMed.toFixed(1)} ms | optimized warpPerspectiveRgba: ${optMed.toFixed(1)} ms (${speedup.toFixed(2)}x)`
  );

  // Also verify Canvas 2D affine dispatch performs 0 getImageData calls on affine cases
  if (isAffineHomography(c.srcToDst)) {
    let getImageDataCalls = 0;
    let drawImageCalls = 0;
    const mockSrc = {
      width: w,
      height: h,
      getContext: () => ({
        getImageData: () => {
          getImageDataCalls += 1;
          return { width: w, height: h, data: src };
        }
      })
    };
    const scratchCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high",
        setTransform() {},
        clearRect() {},
        drawImage() {
          drawImageCalls += 1;
        }
      })
    };
    const scratch = { canvas: scratchCanvas, imageData: null };
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) {
      warpPerspectiveCanvas(mockSrc, c.dstToSrc, c.outWidth, c.outHeight, {
        srcToDst: c.srcToDst,
        scratch
      });
    }
    const dispatchMs = (performance.now() - t0) / runs;
    console.log(
      `  Canvas 2D affine dispatch: ${dispatchMs.toFixed(3)} ms avg | getImageData calls: ${getImageDataCalls} | drawImage calls: ${drawImageCalls}`
    );
    if (getImageDataCalls !== 0 || drawImageCalls !== runs) {
      throw new Error(`Affine dispatch invariant failed for ${label}`);
    }
  }

  return { baseMed, optMed, speedup };
}

console.log(`=== Geometry Warp Benchmark (Node ${process.version}) ===\n`);

runBench("Proxy Straighten 12deg auto-crop", 1280, 720, {
  straightenDeg: 12,
  verticalKeystone: 0,
  horizontalKeystone: 0,
  dewarpEnabled: false,
  dewarpQuad: null,
  edgeFill: "auto-crop"
});

runBench("Proxy Keystone V20 H-12 auto-crop", 1280, 720, {
  straightenDeg: 0,
  verticalKeystone: 20,
  horizontalKeystone: -12,
  dewarpEnabled: false,
  dewarpQuad: null,
  edgeFill: "auto-crop"
});

runBench("Proxy 4-Corner Dewarp", 1280, 720, {
  straightenDeg: 0,
  verticalKeystone: 0,
  horizontalKeystone: 0,
  dewarpEnabled: true,
  dewarpQuad: [
    { x: 64, y: 36 },
    { x: 1200, y: 60 },
    { x: 1240, y: 684 },
    { x: 32, y: 660 }
  ],
  edgeFill: "transparent"
});

runBench(
  "4K Straighten 12deg auto-crop",
  3840,
  2160,
  {
    straightenDeg: 12,
    verticalKeystone: 0,
    horizontalKeystone: 0,
    dewarpEnabled: false,
    dewarpQuad: null,
    edgeFill: "auto-crop"
  },
  3
);

runBench(
  "4K Straighten 45deg transparent (4243x4243)",
  3840,
  2160,
  {
    straightenDeg: 45,
    verticalKeystone: 0,
    horizontalKeystone: 0,
    dewarpEnabled: false,
    dewarpQuad: null,
    edgeFill: "transparent"
  },
  3
);

runBench(
  "4K Keystone V20 H-12 auto-crop",
  3840,
  2160,
  {
    straightenDeg: 0,
    verticalKeystone: 20,
    horizontalKeystone: -12,
    dewarpEnabled: false,
    dewarpQuad: null,
    edgeFill: "auto-crop"
  },
  3
);
