/**
 * Reproducible Node 22 performance benchmark suite for relocated latency budgets:
 *   - 50 ms main-thread timer gap budgets for ZIP packaging, ZIP reading, and .kroma archive deserialization
 *   - 150 ms budgets for 2048x2048 mask flood-fill and morphological grow
 *   - 500 ms budget for 2048x2048 ROI cluster extraction with ~3,600 scattered specks
 *   - 1500 ms budget for WorkerRequestController cooperative cancellation acknowledgment
 *
 * Usage:
 *   node --experimental-strip-types scripts/benchmark-perf.mjs
 *   (or via npm run benchmark)
 */
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

// Resolve extensionless relative TypeScript imports (e.g. "./exportImage" -> "./exportImage.ts")
// and JSON imports without import attributes under Node 22 --experimental-strip-types.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      !/\.[a-z0-9]+$/i.test(specifier)
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const tsCandidate = resolve(parentDir, `${specifier}.ts`);
      if (existsSync(tsCandidate)) {
        return nextResolve(pathToFileURL(tsCandidate).href, context);
      }
      const indexTsCandidate = resolve(parentDir, specifier, "index.ts");
      if (existsSync(indexTsCandidate)) {
        return nextResolve(pathToFileURL(indexTsCandidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file://") && url.endsWith(".json")) {
      const jsonText = readFileSync(fileURLToPath(url), "utf8");
      return {
        format: "module",
        source: `export default ${jsonText};`,
        shortCircuit: true
      };
    }
    return nextLoad(url, context);
  }
});

const { createZipBlob, readZipBlob, readZipBlobEntries } = await import(
  "../src/utils/zipPackager.ts"
);
const { deserializeProjectArchive, serializeProjectArchive } = await import(
  "../src/utils/projectArchive.ts"
);
const { SESSION_SCHEMA_VERSION } = await import("../src/types/document.ts");
const {
  applyMaskPatchToRgba,
  applyMorphToMaskRgba,
  computeFloodFillMask,
  computeMaskBoundsFromRgba
} = await import("../src/utils/maskSelection.ts");
const { extractRoiClusters } = await import("../src/utils/maskRoi.ts");
const { RequestCancelledError, WorkerRequestController } = await import(
  "../src/worker/requestController.ts"
);

async function measureMaxTimerGapMs(fn) {
  let maxGapMs = 0;
  let lastTick = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const gap = now - lastTick;
    if (gap > maxGapMs) maxGapMs = gap;
    lastTick = now;
  }, 5);

  try {
    await fn();
    const finalGap = performance.now() - lastTick;
    if (finalGap > maxGapMs) maxGapMs = finalGap;
  } finally {
    clearInterval(timer);
  }
  return maxGapMs;
}

function makeSolidRgba(w, h, r, g, b, a = 255) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

function fillRectRgba(buf, w, x0, y0, rw, rh, r, g, b, a = 255) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = a;
    }
  }
}

function createMockMaskCanvas(w, h, paintedRects) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (const r of paintedRects) {
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const idx = (y * w + x) * 4;
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
      }
    }
  }
  return {
    width: w,
    height: h,
    getContext: () => ({
      getImageData: (bx, by, bw, bh) => {
        const sub = new Uint8ClampedArray(bw * bh * 4);
        for (let y = 0; y < bh; y++) {
          for (let x = 0; x < bw; x++) {
            const sIdx = ((by + y) * w + (bx + x)) * 4;
            const dIdx = (y * bw + x) * 4;
            sub[dIdx] = data[sIdx];
            sub[dIdx + 1] = data[sIdx + 1];
            sub[dIdx + 2] = data[sIdx + 2];
            sub[dIdx + 3] = data[sIdx + 3];
          }
        }
        return { data: sub };
      }
    })
  };
}

const results = [];

function recordResult(name, measuredMs, budgetMs) {
  const passed = measuredMs < budgetMs;
  results.push({ name, measuredMs, budgetMs, passed });
  const status = passed ? "PASS" : "FAIL";
  console.log(
    `[${status}] ${name}: ${measuredMs.toFixed(2)} ms (budget < ${budgetMs} ms)`
  );
}

async function runZipAndArchiveYieldBenchmarks() {
  console.log("\n=== 1. Cooperative Yield Budgets (< 50 ms max timer gap) ===");

  // Warmup ZIP encode/decode
  const warmupBlob = await createZipBlob([
    { name: "warmup.bin", blob: new Blob([new Uint8Array(256 * 1024)]) }
  ]);
  await readZipBlobEntries(warmupBlob);
  await readZipBlob(warmupBlob);

  const zipInputs = Array.from({ length: 20 }, (_, i) => {
    const buf = new Uint8Array(2 * 1024 * 1024);
    buf[0] = i;
    buf[buf.length - 1] = 255 - i;
    return {
      name: `batch-${i}.webp`,
      blob: new Blob([buf], { type: "image/webp" })
    };
  });

  let zipBlob;
  const createZipGapMs = await measureMaxTimerGapMs(async () => {
    zipBlob = await createZipBlob(zipInputs);
  });
  recordResult("createZipBlob (40 MiB batch)", createZipGapMs, 50);

  const readEntriesGapMs = await measureMaxTimerGapMs(async () => {
    const entries = await readZipBlobEntries(zipBlob);
    if (entries.size !== 20) {
      throw new Error(`Expected 20 ZIP entries, got ${entries.size}`);
    }
  });
  recordResult("readZipBlobEntries (40 MiB archive)", readEntriesGapMs, 50);

  const readBytesGapMs = await measureMaxTimerGapMs(async () => {
    const entries = await readZipBlob(zipBlob);
    if (entries.size !== 20) {
      throw new Error(`Expected 20 ZIP byte entries, got ${entries.size}`);
    }
  });
  recordResult("readZipBlob (40 MiB archive)", readBytesGapMs, 50);

  // Large .kroma project archive deserialization
  const stateSize = 4 * 1024 * 1024;
  const patchSize = 1024 * 1024 + 333;
  const patchData = new Uint8Array(patchSize);
  for (let i = 0; i < patchSize; i += 197) {
    patchData[i] = (i * 17 + 3) & 0xff;
  }

  const writePngHeader = (buf, width, height) => {
    buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    view.setUint32(8, 13, false);
    buf.set([0x49, 0x48, 0x44, 0x52], 12);
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
    buf[24] = 8;
    return buf;
  };
  const writeWebpHeader = (buf, width, height) => {
    buf.set([0x52, 0x49, 0x46, 0x46], 0);
    buf.set([0x57, 0x45, 0x42, 0x50], 8);
    buf.set([0x56, 0x50, 0x38, 0x58], 12);
    const wMinus1 = width - 1;
    const hMinus1 = height - 1;
    buf[24] = wMinus1 & 0xff;
    buf[25] = (wMinus1 >> 8) & 0xff;
    buf[26] = (wMinus1 >> 16) & 0xff;
    buf[27] = hMinus1 & 0xff;
    buf[28] = (hMinus1 >> 8) & 0xff;
    buf[29] = (hMinus1 >> 16) & 0xff;
    return buf;
  };
  const writeJpegHeader = (buf, width, height) => {
    buf.set(
      [
        0xff, 0xd8,
        0xff, 0xc0, 0x00, 0x0b, 0x08,
        (height >> 8) & 0xff, height & 0xff,
        (width >> 8) & 0xff, width & 0xff,
        0x01, 0x01, 0x11, 0x00,
        0xff, 0xd9
      ],
      0
    );
    return buf;
  };

  const session = {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: "benchmark-project",
    savedAt: 1_700_000_000_000,
    workspace: "edit",
    document: {
      id: "benchmark-project",
      original: {
        fileName: "large-scan.png",
        width: 2048,
        height: 1536,
        format: "image/png"
      },
      working: { width: 2048, height: 1536 },
      operations: [],
      mask: {
        commands: [
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: 1024, h: 1024 },
            data: patchData,
            mode: "add"
          }
        ],
        commandIdx: 1,
        checkpointBlob: new Blob([writePngHeader(new Uint8Array(512 * 1024), 2048, 1536)], {
          type: "image/png"
        })
      }
    },
    editStates: Array.from({ length: 8 }, (_, idx) => {
      const bytes = writePngHeader(new Uint8Array(stateSize), 2048, 1536);
      bytes[25] = idx;
      bytes[stateSize - 1] = 255 - idx;
      return {
        imageBlob: new Blob([bytes], { type: "image/png" }),
        width: 2048,
        height: 1536
      };
    }),
    editStateIdx: 7,
    result: {
      blob: new Blob([writeWebpHeader(new Uint8Array(stateSize), 2048, 1536)], {
        type: "image/webp"
      }),
      width: 2048,
      height: 1536,
      showResult: true
    },
    thumbnailBlob: new Blob([writeJpegHeader(new Uint8Array(64 * 1024), 96, 72)], {
      type: "image/jpeg"
    }),
    imgInfo: "PNG · 2048×1536"
  };

  const archiveBlob = await serializeProjectArchive(session);
  // Warmup deserialize
  await deserializeProjectArchive(archiveBlob);

  const deserializeGapMs = await measureMaxTimerGapMs(async () => {
    const restored = await deserializeProjectArchive(archiveBlob);
    if (restored.editStates.length !== 8) {
      throw new Error(`Expected 8 edit states, got ${restored.editStates.length}`);
    }
  });
  recordResult("deserializeProjectArchive (large .kroma)", deserializeGapMs, 50);
}

function runMaskSelectionBenchmarks() {
  console.log("\n=== 2. Mask Selection & Morph Budgets (< 150 ms on 2048x2048) ===");

  const w = 2048;
  const h = 2048;
  const img = makeSolidRgba(w, h, 30, 60, 120);
  fillRectRgba(img, w, 800, 800, 200, 200, 210, 40, 40);

  // Warmup
  const warmupPatch = computeFloodFillMask(img, w, h, 900, 900, 20);
  const warmupMask = makeSolidRgba(w, h, 255, 255, 255);
  applyMaskPatchToRgba(warmupMask, w, h, warmupPatch, "add");
  const warmupBounds = computeMaskBoundsFromRgba(warmupMask, w, h);
  applyMorphToMaskRgba(warmupMask, w, h, "grow", 4, warmupBounds);

  const t0 = performance.now();
  const patch = computeFloodFillMask(img, w, h, 900, 900, 20);
  const floodMs = performance.now() - t0;
  if (!patch) {
    throw new Error("computeFloodFillMask returned null");
  }
  recordResult("computeFloodFillMask (2048x2048)", floodMs, 150);

  const mask = makeSolidRgba(w, h, 255, 255, 255);
  applyMaskPatchToRgba(mask, w, h, patch, "add");
  const bounds = computeMaskBoundsFromRgba(mask, w, h);

  const t1 = performance.now();
  applyMorphToMaskRgba(mask, w, h, "grow", 4, bounds);
  const morphMs = performance.now() - t1;
  recordResult("applyMorphToMaskRgba grow r=4 (2048x2048)", morphMs, 150);
}

function runMaskRoiBenchmarks() {
  console.log("\n=== 3. ROI Clustering Budget (< 500 ms on 2048x2048) ===");

  const w = 2048;
  const h = 2048;
  const paintedRects = [
    { x: 16, y: 16, w: 4, h: 4 },
    { x: 700, y: 16, w: 4, h: 4 },
    { x: 1400, y: 16, w: 4, h: 4 }
  ];
  for (let y = 700; y < 1900; y += 20) {
    for (let x = 100; x < 1900; x += 30) {
      paintedRects.push({ x, y, w: 4, h: 4 });
    }
  }
  const canvas = createMockMaskCanvas(w, h, paintedRects);

  // Warmup
  extractRoiClusters(canvas, { x: 0, y: 0, w, h }, 2048);

  const t0 = performance.now();
  const clusters = extractRoiClusters(canvas, { x: 0, y: 0, w, h }, 2048);
  const elapsedMs = performance.now() - t0;
  if (clusters.length !== 4) {
    throw new Error(`Expected 4 ROI clusters, got ${clusters.length}`);
  }
  recordResult("extractRoiClusters (2048x2048, ~3600 specks)", elapsedMs, 500);
}

async function runWorkerCancelBenchmark() {
  console.log("\n=== 4. Worker Cooperative Cancellation Budget (< 1500 ms) ===");

  const runCancelOnce = async () => {
    let terminated = false;
    let cancelAckResolve = null;
    let resolveStarted = null;
    let releaseTask = null;
    const taskStarted = new Promise(r => {
      resolveStarted = r;
    });
    const gateTask = new Promise(r => {
      releaseTask = r;
    });
    const cancelAcked = new Promise(r => {
      cancelAckResolve = r;
    });

    const cancelledIds = new Set();
    const workerAdapter = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(message) {
        queueMicrotask(async () => {
          if (message.type === "cancel") {
            cancelledIds.add(message.requestId);
            return;
          }
          resolveStarted();
          await gateTask;
          if (cancelledIds.has(message.requestId)) {
            const msg = { type: "cancelled", requestId: message.requestId };
            workerAdapter.onmessage?.({ data: msg });
            cancelAckResolve?.();
            return;
          }
          workerAdapter.onmessage?.({
            data: { type: "result", requestId: message.requestId, facesDetected: 4 }
          });
        });
      },
      terminate() {
        terminated = true;
      }
    };

    const controller = new WorkerRequestController({
      createWorker: () => workerAdapter
    });

    const inFlight = controller.run({ type: "faceRestore" }, [], {
      onMessage: msg =>
        msg.type === "result" ? { facesDetected: Number(msg.facesDetected ?? 0) } : undefined
    });

    await taskStarted;
    const t0 = performance.now();
    const cancelled = controller.cancel("Benchmark cancel");
    if (!cancelled) {
      throw new Error("Expected controller.cancel() to return true");
    }
    try {
      await inFlight;
      throw new Error("Expected inFlight promise to reject with RequestCancelledError");
    } catch (err) {
      if (!(err instanceof RequestCancelledError)) {
        throw err;
      }
    }
    releaseTask();
    await cancelAcked;
    const cancelAckMs = performance.now() - t0;

    if (terminated) {
      throw new Error("Expected zero worker terminations on cooperative cancel");
    }
    controller.dispose();
    return cancelAckMs;
  };

  // Warmup
  await runCancelOnce();

  const cancelAckMs = await runCancelOnce();
  recordResult("WorkerRequestController.cancel ack", cancelAckMs, 1500);
}

await runZipAndArchiveYieldBenchmarks();
runMaskSelectionBenchmarks();
runMaskRoiBenchmarks();
await runWorkerCancelBenchmark();

const failed = results.filter(r => !r.passed);
console.log(`\nSummary: ${results.length - failed.length}/${results.length} budgets passed.`);
if (failed.length > 0) {
  for (const f of failed) {
    console.error(
      `FAILED: ${f.name} took ${f.measuredMs.toFixed(2)} ms (budget < ${f.budgetMs} ms)`
    );
  }
  process.exit(1);
}
console.log("All performance benchmark thresholds PASSED.");
