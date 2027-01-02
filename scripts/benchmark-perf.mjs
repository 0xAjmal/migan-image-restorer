/**
 * Reproducible Node 22 performance benchmark suite for relocated latency budgets:
 *   - 50 ms main-thread timer gap budgets for ZIP packaging, ZIP reading, and .kroma archive serialization/deserialization
 *   - 150 ms budgets for 2048x2048 mask flood-fill and morphological grow
 *   - 500 ms budget for 2048x2048 ROI cluster extraction with ~3,600 scattered specks
 *   - 1500 ms budget for WorkerRequestController cooperative cancellation acknowledgment
 *
 * Usage:
 *   node --experimental-strip-types scripts/benchmark-perf.mjs [--smoke]
 *   (or via npm run benchmark / npm run benchmark:smoke)
 */
import { performance } from "node:perf_hooks";
import { registerTsHooks } from "./ts-loader.mjs";

registerTsHooks();

const isSmoke = process.argv.includes("--smoke");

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
const { BatchQueueRunner, DEFAULT_BATCH_RECIPE } = await import(
  "../src/utils/batchRunner.ts"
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
  if (isSmoke) {
    results.push({ name, measuredMs, budgetMs, passed: true });
    console.log(`[SMOKE] ${name}: ${measuredMs.toFixed(2)} ms (functional check passed)`);
    return;
  }
  const passed = measuredMs < budgetMs;
  results.push({ name, measuredMs, budgetMs, passed });
  const status = passed ? "PASS" : "FAIL";
  console.log(
    `[${status}] ${name}: ${measuredMs.toFixed(2)} ms (budget < ${budgetMs} ms)`
  );
}

async function runZipAndArchiveYieldBenchmarks() {
  console.log("\n=== 1. Cooperative Yield Budgets (< 50 ms max timer gap) ===");

  const entryCount = isSmoke ? 2 : 20;
  const entrySize = isSmoke ? 4 * 1024 : 2 * 1024 * 1024;
  const zipLabel = isSmoke ? "8 KiB smoke" : "40 MiB batch";
  const archiveLabel = isSmoke ? "8 KiB smoke" : "40 MiB archive";

  if (!isSmoke) {
    // Warmup ZIP encode/decode
    const warmupBlob = await createZipBlob([
      { name: "warmup.bin", blob: new Blob([new Uint8Array(256 * 1024)]) }
    ]);
    await readZipBlobEntries(warmupBlob);
    await readZipBlob(warmupBlob);
  }

  const zipInputs = Array.from({ length: entryCount }, (_, i) => {
    const buf = new Uint8Array(entrySize);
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
  recordResult(`createZipBlob (${zipLabel})`, createZipGapMs, 50);

  const readEntriesGapMs = await measureMaxTimerGapMs(async () => {
    const entries = await readZipBlobEntries(zipBlob);
    if (entries.size !== entryCount) {
      throw new Error(`Expected ${entryCount} ZIP entries, got ${entries.size}`);
    }
  });
  recordResult(`readZipBlobEntries (${archiveLabel})`, readEntriesGapMs, 50);

  const readBytesGapMs = await measureMaxTimerGapMs(async () => {
    const entries = await readZipBlob(zipBlob);
    if (entries.size !== entryCount) {
      throw new Error(`Expected ${entryCount} ZIP byte entries, got ${entries.size}`);
    }
  });
  recordResult(`readZipBlob (${archiveLabel})`, readBytesGapMs, 50);

  // .kroma project archive serialization & deserialization
  const stateCount = isSmoke ? 2 : 8;
  const stateSize = isSmoke ? 4 * 1024 : 4 * 1024 * 1024;
  const canvasW = isSmoke ? 256 : 4096;
  const canvasH = isSmoke ? 256 : 2048;
  const patchW = isSmoke ? 16 : 4096;
  const patchH = isSmoke ? 16 : 2048;
  const patchSize = patchW * patchH; // 8 MiB in full mode
  const strokeCount = isSmoke ? 2 : 40;
  const pointsPerStroke = isSmoke ? 10 : 500;
  const checkpointSize = isSmoke ? 1024 : 512 * 1024;
  const thumbSize = isSmoke ? 512 : 64 * 1024;
  const patchData = new Uint8Array(patchSize);
  for (let i = 0; i < patchSize; i += 197) {
    patchData[i] = (i * 17 + 3) & 0xff;
  }
  const strokeCommands = Array.from({ length: strokeCount }, (_, sIdx) => ({
    kind: "stroke",
    eraser: sIdx % 5 === 0,
    brush: 24,
    hardness: 80,
    opacity: 100,
    points: Array.from({ length: pointsPerStroke }, (_, pIdx) => ({
      x: (sIdx * 37 + pIdx * 3) % canvasW,
      y: (sIdx * 29 + pIdx * 2) % canvasH
    }))
  }));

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
        width: canvasW,
        height: canvasH,
        format: "image/png"
      },
      working: { width: canvasW, height: canvasH },
      operations: [],
      mask: {
        commands: [
          ...strokeCommands,
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: patchW, h: patchH },
            data: patchData,
            mode: "add"
          }
        ],
        commandIdx: strokeCount + 1,
        checkpointBlob: new Blob([writePngHeader(new Uint8Array(checkpointSize), canvasW, canvasH)], {
          type: "image/png"
        })
      }
    },
    editStates: Array.from({ length: stateCount }, (_, idx) => {
      const bytes = writePngHeader(new Uint8Array(stateSize), canvasW, canvasH);
      bytes[25] = idx;
      bytes[stateSize - 1] = 255 - idx;
      return {
        imageBlob: new Blob([bytes], { type: "image/png" }),
        width: canvasW,
        height: canvasH
      };
    }),
    editStateIdx: stateCount - 1,
    result: {
      blob: new Blob([writeWebpHeader(new Uint8Array(stateSize), canvasW, canvasH)], {
        type: "image/webp"
      }),
      width: canvasW,
      height: canvasH,
      showResult: true
    },
    thumbnailBlob: new Blob([writeJpegHeader(new Uint8Array(thumbSize), 96, 72)], {
      type: "image/jpeg"
    }),
    imgInfo: `PNG · ${canvasW}×${canvasH}`
  };

  if (!isSmoke) {
    // Warmup serialize & deserialize
    const warmupArchive = await serializeProjectArchive(session);
    await deserializeProjectArchive(warmupArchive);
  }

  let archiveBlob;
  const serializeGapMs = await measureMaxTimerGapMs(async () => {
    archiveBlob = await serializeProjectArchive(session);
  });
  recordResult(
    isSmoke
      ? "serializeProjectArchive (smoke .kroma)"
      : "serializeProjectArchive (large .kroma, 8 MiB patch)",
    serializeGapMs,
    50
  );

  const deserializeGapMs = await measureMaxTimerGapMs(async () => {
    const restored = await deserializeProjectArchive(archiveBlob);
    if (restored.editStates.length !== stateCount) {
      throw new Error(`Expected ${stateCount} edit states, got ${restored.editStates.length}`);
    }
    if (restored.schemaVersion !== SESSION_SCHEMA_VERSION) {
      throw new Error(`Expected schemaVersion ${SESSION_SCHEMA_VERSION}, got ${restored.schemaVersion}`);
    }
    const restoredPatch = restored.document.mask.commands[strokeCount];
    if (!restoredPatch || restoredPatch.kind !== "patch" || restoredPatch.data.byteLength !== patchSize) {
      throw new Error(`Expected restored mask patch of ${patchSize} bytes`);
    }
  });
  recordResult(
    isSmoke
      ? "deserializeProjectArchive (smoke .kroma)"
      : "deserializeProjectArchive (large .kroma, 8 MiB patch)",
    deserializeGapMs,
    50
  );
}

function runMaskSelectionBenchmarks() {
  console.log("\n=== 2. Mask Selection & Morph Budgets (< 150 ms on 2048x2048) ===");

  const w = isSmoke ? 128 : 2048;
  const h = isSmoke ? 128 : 2048;
  const rectX = isSmoke ? 32 : 800;
  const rectY = isSmoke ? 32 : 800;
  const rectSize = isSmoke ? 32 : 200;
  const seedX = rectX + Math.floor(rectSize / 2);
  const seedY = rectY + Math.floor(rectSize / 2);
  const morphRadius = isSmoke ? 2 : 4;

  const img = makeSolidRgba(w, h, 30, 60, 120);
  fillRectRgba(img, w, rectX, rectY, rectSize, rectSize, 210, 40, 40);

  if (!isSmoke) {
    // Warmup
    const warmupPatch = computeFloodFillMask(img, w, h, seedX, seedY, 20);
    const warmupMask = makeSolidRgba(w, h, 255, 255, 255);
    applyMaskPatchToRgba(warmupMask, w, h, warmupPatch, "add");
    const warmupBounds = computeMaskBoundsFromRgba(warmupMask, w, h);
    applyMorphToMaskRgba(warmupMask, w, h, "grow", morphRadius, warmupBounds);
  }

  const t0 = performance.now();
  const patch = computeFloodFillMask(img, w, h, seedX, seedY, 20);
  const floodMs = performance.now() - t0;
  if (!patch) {
    throw new Error("computeFloodFillMask returned null");
  }
  if (patch.rect.w !== rectSize || patch.rect.h !== rectSize) {
    throw new Error(
      `Expected flood-fill rect ${rectSize}x${rectSize}, got ${patch.rect.w}x${patch.rect.h}`
    );
  }
  recordResult(`computeFloodFillMask (${w}x${h})`, floodMs, 150);

  const mask = makeSolidRgba(w, h, 255, 255, 255);
  applyMaskPatchToRgba(mask, w, h, patch, "add");
  const bounds = computeMaskBoundsFromRgba(mask, w, h);
  if (!bounds) {
    throw new Error("computeMaskBoundsFromRgba returned null");
  }

  const t1 = performance.now();
  const morphed = applyMorphToMaskRgba(mask, w, h, "grow", morphRadius, bounds);
  const morphMs = performance.now() - t1;
  const morphedBounds = computeMaskBoundsFromRgba(morphed.rgba, w, h);
  if (!morphed.dirtyRect || !morphedBounds || morphedBounds.w <= bounds.w || morphedBounds.h <= bounds.h) {
    throw new Error("Expected applyMorphToMaskRgba grow to expand mask bounds");
  }
  recordResult(`applyMorphToMaskRgba grow r=${morphRadius} (${w}x${h})`, morphMs, 150);
}

function runMaskRoiBenchmarks() {
  console.log("\n=== 3. ROI Clustering Budget (< 500 ms on 2048x2048) ===");

  const w = isSmoke ? 256 : 2048;
  const h = isSmoke ? 256 : 2048;
  const paintedRects = isSmoke
    ? [
        { x: 16, y: 16, w: 8, h: 8 },
        { x: 200, y: 200, w: 8, h: 8 }
      ]
    : [
        { x: 16, y: 16, w: 4, h: 4 },
        { x: 700, y: 16, w: 4, h: 4 },
        { x: 1400, y: 16, w: 4, h: 4 }
      ];
  if (!isSmoke) {
    for (let y = 700; y < 1900; y += 20) {
      for (let x = 100; x < 1900; x += 30) {
        paintedRects.push({ x, y, w: 4, h: 4 });
      }
    }
  }
  const canvas = createMockMaskCanvas(w, h, paintedRects);

  if (!isSmoke) {
    // Warmup
    extractRoiClusters(canvas, { x: 0, y: 0, w, h }, w);
  }

  const t0 = performance.now();
  const clusters = extractRoiClusters(canvas, { x: 0, y: 0, w, h }, w);
  const elapsedMs = performance.now() - t0;
  if (isSmoke) {
    if (clusters.length < 1) {
      throw new Error(`Expected at least 1 ROI cluster in smoke mode, got ${clusters.length}`);
    }
  } else if (clusters.length !== 4) {
    throw new Error(`Expected 4 ROI clusters, got ${clusters.length}`);
  }
  recordResult(
    isSmoke
      ? `extractRoiClusters (${w}x${h}, smoke)`
      : "extractRoiClusters (2048x2048, ~3600 specks)",
    elapsedMs,
    500
  );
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

  if (!isSmoke) {
    // Warmup
    await runCancelOnce();
  }

  const cancelAckMs = await runCancelOnce();
  recordResult("WorkerRequestController.cancel ack", cancelAckMs, 1500);
}

async function runBatchCutoutMainThreadBenchmark() {
  const w = isSmoke ? 64 : 3840;
  const h = isSmoke ? 64 : 2160;
  const label = isSmoke ? "64x64 smoke" : "4K 3840x2160";
  console.log(`\n=== 5. Batch Cutout Step 1 Main-Thread Offload Budget (< 50 ms on ${label}) ===`);

  const srcBytes = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < srcBytes.length; i += 4) {
    srcBytes[i] = 200;
    srcBytes[i + 1] = 80;
    srcBytes[i + 2] = 60;
    srcBytes[i + 3] = 255;
  }
  const workerOutBytes = new Uint8ClampedArray(w * h * 4);
  workerOutBytes.set(srcBytes);

  const recipe = {
    ...DEFAULT_BATCH_RECIPE,
    cutout: {
      enabled: true,
      threshold: 50,
      feather: 1,
      shiftEdge: 1,
      decontaminate: 80,
      outline: { enabled: true, width: 4, color: "#ffffff", opacity: 100 },
      trimToSubject: { enabled: true, padding: 16 }
    },
    enhancement: { enabled: false, steps: [] }
  };

  const makeItem = () => ({
    id: "bench-4k-1",
    file: new File([new Uint8Array([1])], "photo-4k.png", { type: "image/png" }),
    name: "photo-4k.png",
    size: srcBytes.byteLength,
    width: w,
    height: h,
    status: "queued",
    progress: 0,
    stageLabel: ""
  });

  const makeMockCanvas = (cw, ch) => ({
    width: cw,
    height: ch,
    getContext: () => ({ clearRect: () => {} })
  });

  const runOnce = async () => {
    const srcBuf = srcBytes.buffer;
    const outBuf = workerOutBytes.buffer;
    let receivedBuf = null;
    let mainThreadSyncMs = 0;
    let tBeforeWorker = 0;
    let tAfterWorker = 0;
    let tCanvasCreated = 0;

    const runner = new BatchQueueRunner({
      decodeFile: async () => makeMockCanvas(w, h),
      extractRgbaBuffer: () => {
        tBeforeWorker = performance.now();
        return srcBuf;
      },
      runCutoutWorker: async ({ imageRgba, postProcess }) => {
        mainThreadSyncMs += performance.now() - tBeforeWorker;
        receivedBuf = imageRgba;
        if (!postProcess || postProcess.decontaminate !== 80) {
          throw new Error("Expected postProcess options to be forwarded to runCutoutWorker");
        }
        // Yield once to simulate async worker round-trip
        await new Promise(resolve => setTimeout(resolve, 0));
        tAfterWorker = performance.now();
        return { rgba: outBuf, width: w, height: h };
      },
      runEnhanceWorker: async () => {
        throw new Error("should not call enhance");
      },
      createCanvasFromRgba: (rgba, cw, ch) => {
        tCanvasCreated = performance.now();
        mainThreadSyncMs += tCanvasCreated - tAfterWorker;
        if (rgba !== outBuf) {
          throw new Error("Expected createCanvasFromRgba to receive worker rgba buffer directly");
        }
        return makeMockCanvas(cw, ch);
      },
      encodeOutput: async canvas => ({
        blob: new Blob([new Uint8Array([1])], { type: "image/png" }),
        width: canvas.width,
        height: canvas.height
      })
    });

    const summary = await runner.run([makeItem()], recipe, () => {}, new AbortController().signal);
    if (summary.completed !== 1 || summary.failed !== 0) {
      throw new Error(`Unexpected batch cutout benchmark summary: ${JSON.stringify(summary)}`);
    }
    if (receivedBuf !== srcBuf) {
      throw new Error("Expected zero-copy srcBuf handoff to runCutoutWorker without cloning");
    }
    return mainThreadSyncMs;
  };

  if (!isSmoke) {
    await runOnce();
  }

  let step1SyncMs = 0;
  const maxGapMs = await measureMaxTimerGapMs(async () => {
    step1SyncMs = await runOnce();
  });

  recordResult(`BatchQueueRunner Step 1 main-thread sync (${label})`, step1SyncMs, 50);
  recordResult(`BatchQueueRunner Step 1 max timer gap (${label})`, maxGapMs, 50);
}

await runZipAndArchiveYieldBenchmarks();
runMaskSelectionBenchmarks();
runMaskRoiBenchmarks();
await runWorkerCancelBenchmark();
await runBatchCutoutMainThreadBenchmark();

if (isSmoke) {
  console.log(`\nSmoke summary: ${results.length}/${results.length} functional checks passed.`);
  console.log("All performance benchmark smoke checks PASSED.");
} else {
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
}
