import * as ort from "onnxruntime-web";

const MODEL_URL = "https://huggingface.co/edgetools/migan/resolve/main/migan_pipeline_v2.onnx";
const MODEL_CACHE_NAME = "migan-model-v1";

type Engine = "webgpu" | "wasm";

interface RunRequest {
  type: "run";
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  maskRgba: ArrayBuffer;
}

let configured = false;
let cachedSession: ort.InferenceSession | null = null;
let cachedEngine: Engine | null = null;
let cachedModelBytes: Uint8Array | null = null;

async function fetchModelWithProgress(): Promise<Uint8Array> {
  if (cachedModelBytes) return cachedModelBytes;

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(MODEL_URL);
      if (hit) {
        self.postMessage({ type: "status", message: "Loading cached MI-GAN model…" });
        cachedModelBytes = new Uint8Array(await hit.arrayBuffer());
        return cachedModelBytes;
      }
    } catch {
      // Cache API may be unavailable in restricted contexts; fall through to network fetch.
    }
  }

  self.postMessage({ type: "status", message: "Downloading MI-GAN model (~28 MB)…" });
  const res = await fetch(MODEL_URL);
  if (!res.ok) {
    throw new Error(`Model download failed (HTTP ${res.status})`);
  }

  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    cachedModelBytes = buf;
    return buf;
  }

  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    self.postMessage({ type: "progress", loaded, total });
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await cache.put(
        MODEL_URL,
        new Response(merged, { headers: { "Content-Type": "application/octet-stream" } })
      );
    } catch {
      // Ignore cache write errors (e.g. quota exceeded).
    }
  }

  cachedModelBytes = merged;
  return merged;
}

async function getSession(ortPath: string, engine: Engine): Promise<ort.InferenceSession> {
  if (!configured) {
    ort.env.wasm.wasmPaths = ortPath;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    ort.env.wasm.proxy = false;
    configured = true;
  }

  if (cachedSession && cachedEngine === engine) {
    return cachedSession;
  }
  if (cachedSession) {
    await cachedSession.release();
    cachedSession = null;
    cachedEngine = null;
  }

  const modelBytes = await fetchModelWithProgress();
  self.postMessage({ type: "status", message: `Initializing ${engine.toUpperCase()} runtime…` });

  const session = await ort.InferenceSession.create(modelBytes, {
    graphOptimizationLevel: "all",
    executionProviders: engine === "webgpu" ? ["webgpu", "wasm"] : ["wasm"]
  });
  cachedSession = session;
  cachedEngine = engine;
  return session;
}

self.onmessage = async (event: MessageEvent<RunRequest>) => {
  const msg = event.data;
  if (msg.type !== "run") return;

  try {
    const session = await getSession(msg.ortPath, msg.engine);
    const { width: w, height: h } = msg;
    const pixels = w * h;
    const imageData = new Uint8ClampedArray(msg.imageRgba);
    const maskData = new Uint8ClampedArray(msg.maskRgba);

    // MI-GAN expects uint8 NCHW RGB and uint8 NCHW mask (0 = inpaint, 255 = preserve).
    const rgb = new Uint8Array(3 * pixels);
    const mask = new Uint8Array(pixels);
    for (let p = 0; p < pixels; p++) {
      rgb[p] = imageData[p * 4];
      rgb[pixels + p] = imageData[p * 4 + 1];
      rgb[2 * pixels + p] = imageData[p * 4 + 2];
      mask[p] = maskData[p * 4] < 128 ? 0 : 255;
    }

    self.postMessage({
      type: "status",
      message: `Running MI-GAN (${msg.engine.toUpperCase()}) on ${w.toLocaleString()} × ${h.toLocaleString()} pixels…`
    });

    const output = await session.run({
      image: new ort.Tensor("uint8", rgb, [1, 3, h, w]),
      mask: new ort.Tensor("uint8", mask, [1, 1, h, w])
    });

    const outputName = session.outputNames.includes("result") ? "result" : session.outputNames[0];
    const data = output[outputName].data as Uint8Array;
    const outRgba = new Uint8ClampedArray(4 * pixels);
    for (let p = 0; p < pixels; p++) {
      outRgba[p * 4] = data[p];
      outRgba[p * 4 + 1] = data[pixels + p];
      outRgba[p * 4 + 2] = data[2 * pixels + p];
      outRgba[p * 4 + 3] = 255;
    }

    self.postMessage(
      { type: "result", rgba: outRgba.buffer, width: w, height: h },
      { transfer: [outRgba.buffer] }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: "error", message: detail });
  }
};
