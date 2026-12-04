import * as ort from "onnxruntime-web";

const MODEL_CACHE_NAME = "migan-model-v1";
const MIGAN_URL = "https://huggingface.co/edgetools/migan/resolve/main/migan_pipeline_v2.onnx";

const ENHANCE_MODELS = {
  span1x: {
    url: "https://huggingface.co/huggingworld/onnx-image-models/resolve/main/1x-SuperScale_SPAN.onnx",
    scale: 1,
    tile: 256,
    overlap: 16,
    label: "1x Fine-Grain SPAN (~1.6 MB)"
  },
  span2x: {
    url: "https://huggingface.co/huggingworld/onnx-image-models/resolve/main/2x-spanx2-ch48.onnx",
    scale: 2,
    tile: 256,
    overlap: 16,
    label: "2x Upscale SPAN (~1.6 MB)"
  },
  span4x: {
    url: "https://huggingface.co/huggingworld/onnx-image-models/resolve/main/4x-ClearRealityV1-fp32-opset17.onnx",
    scale: 4,
    tile: 192,
    overlap: 16,
    label: "4x ClearReality SPAN (~1.6 MB)"
  }
} as const;

type Engine = "webgpu" | "wasm";
type EnhanceModelKey = keyof typeof ENHANCE_MODELS;

interface InpaintRequest {
  type: "run";
  ortPath: string;
  engine: Engine;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
  maskRgba: ArrayBuffer;
}

interface EnhanceRequest {
  type: "enhance";
  ortPath: string;
  engine: Engine;
  modelKey: EnhanceModelKey;
  width: number;
  height: number;
  imageRgba: ArrayBuffer;
}

type WorkerRequest = InpaintRequest | EnhanceRequest;

let configured = false;
let cachedSession: ort.InferenceSession | null = null;
let cachedSessionKey: string | null = null;
const modelBytesCache = new Map<string, Uint8Array>();

async function fetchModelWithProgress(url: string, label: string): Promise<Uint8Array> {
  const memHit = modelBytesCache.get(url);
  if (memHit) return memHit;

  if (typeof caches !== "undefined") {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) {
        self.postMessage({ type: "status", message: `Loading cached ${label}…` });
        const bytes = new Uint8Array(await hit.arrayBuffer());
        modelBytesCache.set(url, bytes);
        return bytes;
      }
    } catch {
      // Cache API may be unavailable; fall through to network fetch.
    }
  }

  self.postMessage({ type: "status", message: `Downloading ${label}…` });
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Model download failed (HTTP ${res.status})`);
  }

  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    modelBytesCache.set(url, buf);
    return buf;
  }

  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    self.postMessage({ type: "progress", loaded, total, label });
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
        url,
        new Response(merged, { headers: { "Content-Type": "application/octet-stream" } })
      );
    } catch {
      // Ignore cache write errors.
    }
  }

  modelBytesCache.set(url, merged);
  return merged;
}

async function getSession(ortPath: string, engine: Engine, url: string, label: string): Promise<ort.InferenceSession> {
  if (!configured) {
    ort.env.wasm.wasmPaths = ortPath;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    ort.env.wasm.proxy = false;
    configured = true;
  }

  const key = `${engine}:${url}`;
  if (cachedSession && cachedSessionKey === key) {
    return cachedSession;
  }
  if (cachedSession) {
    await cachedSession.release();
    cachedSession = null;
    cachedSessionKey = null;
  }

  const modelBytes = await fetchModelWithProgress(url, label);
  self.postMessage({ type: "status", message: `Initializing ${engine.toUpperCase()} runtime…` });

  const session = await ort.InferenceSession.create(modelBytes, {
    graphOptimizationLevel: "all",
    executionProviders: engine === "webgpu" ? ["webgpu", "wasm"] : ["wasm"]
  });
  cachedSession = session;
  cachedSessionKey = key;
  return session;
}

async function handleInpaint(msg: InpaintRequest) {
  const session = await getSession(msg.ortPath, msg.engine, MIGAN_URL, "MI-GAN model (~28 MB)");
  const { width: w, height: h } = msg;
  const pixels = w * h;
  const imageData = new Uint8ClampedArray(msg.imageRgba);
  const maskData = new Uint8ClampedArray(msg.maskRgba);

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
}

async function handleEnhance(msg: EnhanceRequest) {
  const spec = ENHANCE_MODELS[msg.modelKey];
  const session = await getSession(msg.ortPath, msg.engine, spec.url, spec.label);
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  const { width: w, height: h } = msg;
  const { scale, tile, overlap } = spec;
  const outW = w * scale;
  const outH = h * scale;

  const srcRgba = new Uint8ClampedArray(msg.imageRgba);
  const outRgba = new Uint8ClampedArray(4 * outW * outH);

  const cols = Math.max(1, Math.ceil(w / tile));
  const rows = Math.max(1, Math.ceil(h / tile));
  const totalTiles = cols * rows;
  let tileIdx = 0;

  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      tileIdx += 1;
      const xStart = tx * tile;
      const yStart = ty * tile;
      const xEnd = Math.min(w, xStart + tile);
      const yEnd = Math.min(h, yStart + tile);

      const padLeft = Math.max(0, xStart - overlap);
      const padTop = Math.max(0, yStart - overlap);
      const padRight = Math.min(w, xEnd + overlap);
      const padBottom = Math.min(h, yEnd + overlap);

      const tw = padRight - padLeft;
      const th = padBottom - padTop;
      const tPixels = tw * th;

      const tileRgb = new Float32Array(3 * tPixels);
      for (let py = 0; py < th; py++) {
        const sy = padTop + py;
        for (let px = 0; px < tw; px++) {
          const sx = padLeft + px;
          const srcIdx = (sy * w + sx) * 4;
          const dstIdx = py * tw + px;
          tileRgb[dstIdx] = srcRgba[srcIdx] / 255;
          tileRgb[tPixels + dstIdx] = srcRgba[srcIdx + 1] / 255;
          tileRgb[2 * tPixels + dstIdx] = srcRgba[srcIdx + 2] / 255;
        }
      }

      self.postMessage({
        type: "tileProgress",
        current: tileIdx,
        total: totalTiles,
        message: `Enhancing (${spec.scale}× SPAN · ${msg.engine.toUpperCase()}) tile ${tileIdx} / ${totalTiles}…`
      });

      const outMap = await session.run({
        [inputName]: new ort.Tensor("float32", tileRgb, [1, 3, th, tw])
      });
      const outData = outMap[outputName].data as Float32Array;
      const outTw = tw * scale;
      const outTh = th * scale;
      const outTPixels = outTw * outTh;

      const validX0 = (xStart - padLeft) * scale;
      const validY0 = (yStart - padTop) * scale;
      const validW = (xEnd - xStart) * scale;
      const validH = (yEnd - yStart) * scale;
      const dstX0 = xStart * scale;
      const dstY0 = yStart * scale;

      for (let py = 0; py < validH; py++) {
        const sy = validY0 + py;
        const dy = dstY0 + py;
        for (let px = 0; px < validW; px++) {
          const sx = validX0 + px;
          const dx = dstX0 + px;
          const sIdx = sy * outTw + sx;
          const dIdx = (dy * outW + dx) * 4;
          outRgba[dIdx] = Math.max(0, Math.min(255, Math.round(outData[sIdx] * 255)));
          outRgba[dIdx + 1] = Math.max(0, Math.min(255, Math.round(outData[outTPixels + sIdx] * 255)));
          outRgba[dIdx + 2] = Math.max(0, Math.min(255, Math.round(outData[2 * outTPixels + sIdx] * 255)));
          outRgba[dIdx + 3] = 255;
        }
      }
    }
  }

  self.postMessage(
    { type: "result", rgba: outRgba.buffer, width: outW, height: outH },
    { transfer: [outRgba.buffer] }
  );
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "run") {
      await handleInpaint(msg);
    } else if (msg.type === "enhance") {
      await handleEnhance(msg);
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: "error", message: detail });
  }
};
