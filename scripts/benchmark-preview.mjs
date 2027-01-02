/**
 * Reproducible benchmark comparing full-resolution per-tick adjustment processing
 * vs viewport-capped proxy preview with reusable buffers at 4K (3840x2160) and 64 MP (10667x6000).
 *
 * Usage:
 *   node --experimental-strip-types scripts/benchmark-preview.mjs [--smoke]
 *   (or via npm run benchmark / npm run benchmark:smoke on Node 22+)
 */
import { performance } from "node:perf_hooks";
import { registerTsHooks } from "./ts-loader.mjs";

registerTsHooks();

const isSmoke = process.argv.includes("--smoke");

const {
  applyPixelAdjustments,
  computePreviewProxyDimensions,
  createPreviewAdjustmentContext,
  DEFAULT_ADJUSTMENTS
} = await import("../src/utils/imageOps.ts");
const {
  applyFeatherToRoiRgba,
  computeFeatherDirtyRect,
  generateLinearGradientMaskRgba,
  generateRadialGradientMaskRgba
} = await import("../src/utils/maskSelection.ts");
const {
  EDIT_MASK_PROXY_MAX_EDGE,
  scalePointToProxy,
  scaleRadiusToProxy,
  scaleRectToProxy,
  tintMaskRgbaToOverlay
} = await import("../src/utils/editMaskProxy.ts");

function createBenchmarkCanvas(w, h, fillPattern = true) {
  let width = w;
  let height = h;
  let pixels = new Uint8ClampedArray(width * height * 4);
  if (fillPattern) {
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = (i * 7) & 255;
      pixels[i + 1] = (i * 13) & 255;
      pixels[i + 2] = (i * 29) & 255;
      pixels[i + 3] = 255;
    }
  }
  const ctx = {
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    filter: "none",
    fillStyle: "transparent",
    clearRect() {},
    fillRect() {},
    drawImage(src) {
      if (!src.__pixels || width === 0 || height === 0) return;
      const srcPixels = src.__pixels;
      for (let y = 0; y < height; y++) {
        const sy = Math.min(src.height - 1, Math.floor((y * src.height) / height));
        for (let x = 0; x < width; x++) {
          const sx = Math.min(src.width - 1, Math.floor((x * src.width) / width));
          const sIdx = (sy * src.width + sx) * 4;
          const dIdx = (y * width + x) * 4;
          pixels[dIdx] = srcPixels[sIdx];
          pixels[dIdx + 1] = srcPixels[sIdx + 1];
          pixels[dIdx + 2] = srcPixels[sIdx + 2];
          pixels[dIdx + 3] = srcPixels[sIdx + 3];
        }
      }
    },
    getImageData() {
      return { width, height, data: new Uint8ClampedArray(pixels) };
    },
    createImageData(cw, ch) {
      return { width: cw, height: ch, data: new Uint8ClampedArray(cw * ch * 4) };
    },
    putImageData(imgData) {
      pixels.set(imgData.data);
    }
  };
  return {
    get width() {
      return width;
    },
    set width(nw) {
      width = nw;
      pixels = new Uint8ClampedArray(width * height * 4);
    },
    get height() {
      return height;
    },
    set height(nh) {
      height = nh;
      pixels = new Uint8ClampedArray(width * height * 4);
    },
    get __pixels() {
      return pixels;
    },
    getContext: () => ctx
  };
}

function runCase(label, nativeW, nativeH, ticks, viewportW = 900, viewportH = 540, dpr = 2) {
  const srcCanvas = createBenchmarkCanvas(nativeW, nativeH, true);
  const srcRgba = srcCanvas.__pixels;
  const { width: proxyW, height: proxyH } = computePreviewProxyDimensions(
    nativeW,
    nativeH,
    viewportW,
    viewportH,
    dpr
  );
  if (proxyW <= 0 || proxyH <= 0 || proxyW > nativeW || proxyH > nativeH) {
    throw new Error(
      `Invalid proxy dimensions ${proxyW}x${proxyH} for source ${nativeW}x${nativeH}`
    );
  }

  // Baseline: full-resolution per-tick allocations (matches applyCanvasAdjustments)
  const baselineAdjs = Array.from({ length: ticks }, (_, i) => ({
    ...DEFAULT_ADJUSTMENTS,
    brightness: -20 + i * 10,
    contrast: 15,
    saturation: 20,
    exposure: 10,
    temperature: 12,
    tint: -6,
    vignette: 25
  }));

  if (!isSmoke) {
    // Warmup
    applyPixelAdjustments(srcRgba.slice(0, 64 * 64 * 4), 64, 64, baselineAdjs[0]);
  }

  let baselineAllocBytesPerTick = 0;
  const t0 = performance.now();
  for (let i = 0; i < ticks; i++) {
    // Emulates applyCanvasAdjustments per-tick buffers:
    // working canvas (4B/px) + getImageData (4B/px) + applyPixelAdjustments out (4B/px)
    // + output canvas (4B/px) + new Uint8ClampedArray(adjusted) copy (4B/px) = 20B/px
    const srcCopy = new Uint8ClampedArray(srcRgba);
    const out = applyPixelAdjustments(srcCopy, nativeW, nativeH, baselineAdjs[i]);
    if (out.length !== nativeW * nativeH * 4) {
      throw new Error(`Expected ${nativeW * nativeH * 4} RGBA bytes, got ${out.length}`);
    }
    const finalCopy = new Uint8ClampedArray(out);
    baselineAllocBytesPerTick = srcCopy.byteLength + out.byteLength + finalCopy.byteLength + nativeW * nativeH * 4 * 2;
  }
  const baselineMs = (performance.now() - t0) / ticks;

  // Optimized: viewport-capped proxy with reusable buffers
  let tickAllocBytes = 0;
  let measuring = false;
  const trackedCanvasFactory = () => {
    const canvas = createBenchmarkCanvas(0, 0, false);
    const origCtx = canvas.getContext();
    const origCreate = origCtx.createImageData.bind(origCtx);
    const origGet = origCtx.getImageData.bind(origCtx);
    origCtx.createImageData = (cw, ch) => {
      if (measuring) tickAllocBytes += cw * ch * 4;
      return origCreate(cw, ch);
    };
    origCtx.getImageData = () => {
      if (measuring) tickAllocBytes += canvas.width * canvas.height * 4;
      return origGet();
    };
    return canvas;
  };

  const proxyCtx = createPreviewAdjustmentContext({ createCanvas: trackedCanvasFactory });
  proxyCtx.syncSource(srcCanvas, proxyW, proxyH);

  if (!isSmoke) {
    // Warmup
    proxyCtx.render(baselineAdjs[0]);
  }

  measuring = true;
  tickAllocBytes = 0;
  const t1 = performance.now();
  let renderedCanvas = null;
  for (let i = 0; i < ticks; i++) {
    renderedCanvas = proxyCtx.render(baselineAdjs[i]);
  }
  const proxyMs = (performance.now() - t1) / ticks;
  const proxyAllocBytesPerTick = tickAllocBytes / ticks;
  measuring = false;
  if (!renderedCanvas || renderedCanvas.width !== proxyW || renderedCanvas.height !== proxyH) {
    throw new Error(
      `Expected rendered proxy canvas ${proxyW}x${proxyH}, got ${renderedCanvas?.width}x${renderedCanvas?.height}`
    );
  }
  proxyCtx.dispose();

  const speedup = baselineMs / proxyMs;
  const baselineMB = baselineAllocBytesPerTick / (1024 * 1024);
  const proxyMB = proxyAllocBytesPerTick / (1024 * 1024);

  console.log(`\n=== ${label} (${nativeW}x${nativeH} -> proxy ${proxyW}x${proxyH}) ===`);
  console.log(`Baseline avg tick: ${baselineMs.toFixed(2)} ms | alloc/tick: ${baselineMB.toFixed(2)} MB`);
  console.log(`Proxy    avg tick: ${proxyMs.toFixed(2)} ms | alloc/tick: ${proxyMB.toFixed(4)} MB`);
  console.log(`Speedup: ${speedup.toFixed(2)}x | Pixel reduction: ${((nativeW * nativeH) / (proxyW * proxyH)).toFixed(2)}x`);

  return { speedup, proxyMs, baselineMs, baselineMB, proxyMB, proxyW, proxyH };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function measureMedianMs(fn, runs) {
  if (runs > 1) fn(); // warmup
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return median(samples);
}

function runEditLocalMaskProxyBenchmark(nativeW, nativeH, runs, viewportW = 900, viewportH = 540, dpr = 2) {
  const { width: proxyW, height: proxyH } = computePreviewProxyDimensions(
    nativeW,
    nativeH,
    viewportW,
    viewportH,
    dpr,
    EDIT_MASK_PROXY_MAX_EDGE
  );
  if (proxyW <= 0 || proxyH <= 0 || proxyW > nativeW || proxyH > nativeH) {
    throw new Error(`Invalid edit mask proxy dimensions ${proxyW}x${proxyH}`);
  }

  const start = { x: Math.round(nativeW * 0.1), y: Math.round(nativeH * 0.15) };
  const end = { x: Math.round(nativeW * 0.88), y: Math.round(nativeH * 0.85) };
  const center = { x: Math.round(nativeW * 0.5), y: Math.round(nativeH * 0.5) };
  const pStart = scalePointToProxy(start, nativeW, nativeH, proxyW, proxyH);
  const pEnd = scalePointToProxy(end, nativeW, nativeH, proxyW, proxyH);
  const pCenter = scalePointToProxy(center, nativeW, nativeH, proxyW, proxyH);
  const pRadius = scaleRadiusToProxy(Math.round(nativeH * 0.28), nativeW, nativeH, proxyW, proxyH);
  const pFeather = scaleRadiusToProxy(40, nativeW, nativeH, proxyW, proxyH);

  let linOut = null;
  const linearMs = measureMedianMs(() => {
    linOut = generateLinearGradientMaskRgba(proxyW, proxyH, pStart, pEnd, pFeather, false);
  }, runs);
  const radialMs = measureMedianMs(() => {
    generateRadialGradientMaskRgba(proxyW, proxyH, pCenter, pRadius, pFeather, false);
  }, runs);

  const nativeRoiBounds = {
    x: Math.round(nativeW * 0.15),
    y: Math.round(nativeH * 0.15),
    w: Math.round(nativeW * 0.7),
    h: Math.round(nativeH * 0.7)
  };
  const proxyRoiBounds = scaleRectToProxy(nativeRoiBounds, nativeW, nativeH, proxyW, proxyH);
  const proxyFeatherR = Math.max(1, Math.round(pFeather));
  const proxyDirty = computeFeatherDirtyRect(proxyRoiBounds, proxyW, proxyH, proxyFeatherR);
  const proxyRoiBuf = new Uint8ClampedArray(proxyDirty.w * proxyDirty.h * 4).fill(255);
  for (let i = 0; i < proxyRoiBuf.length; i += 4) {
    proxyRoiBuf[i] = 0;
    proxyRoiBuf[i + 1] = 0;
    proxyRoiBuf[i + 2] = 0;
  }
  const featherMs = measureMedianMs(() => {
    applyFeatherToRoiRgba(proxyRoiBuf, proxyDirty.w, proxyDirty.h, proxyFeatherR);
  }, runs);

  const overlayBuf = new Uint8ClampedArray(proxyW * proxyH * 4);
  const tintMs = measureMedianMs(() => {
    tintMaskRgbaToOverlay(linOut, overlayBuf);
  }, runs);

  console.log(`\n=== Edit Local Mask Proxy (${nativeW}x${nativeH} -> proxy ${proxyW}x${proxyH}) ===`);
  console.log(`Linear gradient median:       ${linearMs.toFixed(2)} ms`);
  console.log(`Radial gradient median:       ${radialMs.toFixed(2)} ms`);
  console.log(`70%x70% ROI feather median:   ${featherMs.toFixed(2)} ms (r=${proxyFeatherR})`);
  console.log(`Overlay tint median:          ${tintMs.toFixed(2)} ms`);
  return { proxyW, proxyH, linearMs, radialMs, featherMs, tintMs };
}

if (isSmoke) {
  const rSmoke = runCase("Smoke (640x360)", 640, 360, 1, 160, 90, 1);
  if (rSmoke.proxyW >= 640 || rSmoke.proxyH >= 360) {
    console.error(`FAILED: expected downscaled proxy dimensions, got ${rSmoke.proxyW}x${rSmoke.proxyH}`);
    process.exit(1);
  }
  if (rSmoke.proxyMB > 0.01) {
    console.error(`FAILED: per-tick proxy allocation should be ~0 MB`);
    process.exit(1);
  }
  const mSmoke = runEditLocalMaskProxyBenchmark(640, 360, 1, 160, 90, 1);
  if (mSmoke.proxyW >= 640 || mSmoke.proxyH >= 360) {
    console.error(`FAILED: expected downscaled mask proxy dimensions, got ${mSmoke.proxyW}x${mSmoke.proxyH}`);
    process.exit(1);
  }
  console.log("\nPreview benchmark smoke check PASSED (functional invariants & 0 MB per-tick proxy alloc).");
} else {
  const r4k = runCase("4K (8.3 MP)", 3840, 2160, 5);
  const r64mp = runCase("64 MP (16:9)", 10667, 6000, 2);
  const m4k = runEditLocalMaskProxyBenchmark(3840, 2160, 7);

  if (r4k.speedup < 8) {
    console.error(`FAILED: 4K speedup ${r4k.speedup.toFixed(2)}x < 8x target`);
    process.exit(1);
  }
  if (r64mp.speedup < 50) {
    console.error(`FAILED: 64 MP speedup ${r64mp.speedup.toFixed(2)}x < 50x target`);
    process.exit(1);
  }
  if (r4k.proxyMB > 0.01 || r64mp.proxyMB > 0.01) {
    console.error(`FAILED: per-tick proxy allocation should be ~0 MB`);
    process.exit(1);
  }
  const maxMaskFrameMs = Math.max(
    m4k.linearMs + m4k.tintMs,
    m4k.radialMs + m4k.tintMs,
    m4k.featherMs + m4k.tintMs
  );
  if (maxMaskFrameMs >= 16.67) {
    console.error(`FAILED: 4K Edit local mask proxy frame ${maxMaskFrameMs.toFixed(2)} ms >= 16.67 ms budget`);
    process.exit(1);
  }
  console.log(
    `\nAll benchmark thresholds PASSED (>= 8x at 4K, >= 50x at 64 MP, 0 MB per-tick proxy alloc, max 4K mask frame ${maxMaskFrameMs.toFixed(2)} ms < 16.67 ms).`
  );
}
