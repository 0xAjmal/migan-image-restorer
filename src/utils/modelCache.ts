import modelManifest from "../models/manifest.json";

export const MODEL_CACHE_NAME = "migan-model-v2";

export type ModelKey =
  | "migan"
  | "lama"
  | "span2x"
  | "span4x"
  | "cutout"
  | "denoise"
  | "faceDetect"
  | "faceRestore"
  | "samEncoder"
  | "samDecoder"
  | "colorize"
  | "depth"
  | "dl2TextEncoder"
  | "dl2Transformer"
  | "dl2VaeDecoder";

export interface ModelCatalogEntry {
  key: ModelKey;
  name: string;
  description: string;
  displayName: string;
  taskSummary: string;
  technicalName: string;
  approxSize: string;
  label: string;
  localFile: string;
  url: string;
  sha256: string;
  remoteOnly?: boolean;
  maxBytes: number;
}

export const MODEL_CATALOG: Record<ModelKey, ModelCatalogEntry> = {
  migan: {
    key: "migan",
    description: "Fast removal for small brushed objects and spots",
    name: "Fast Object Removal",
    displayName: "Fast Object Removal",
    taskSummary: "Removes small objects quickly in the browser",
    technicalName: "MI-GAN",
    approxSize: "~27 MB",
    label: "Object Removal (MI-GAN) (~27 MB)",
    ...modelManifest.migan,
    maxBytes: 28_079_181
  },
  lama: {
    key: "lama",
    description: "Seamless canvas expansion and large-area structural fill",
    name: "HQ Outpaint & Large Fill",
    displayName: "HQ Outpaint & Large Fill",
    taskSummary: "Extends image borders and fills large areas seamlessly",
    technicalName: "LaMa 512 FP16",
    approxSize: "~102 MB",
    label: "HQ Outpaint & Fill (~102 MB)",
    ...modelManifest.lama,
    maxBytes: 106_559_381
  },
  span2x: {
    key: "span2x",
    description: "Doubles image resolution with AI detail",
    name: "2× AI Upscaler",
    displayName: "2× AI Upscaler",
    taskSummary: "Doubles image resolution with sharp detail",
    technicalName: "2x Upscale SPAN",
    approxSize: "~1.6 MB",
    label: "2x Upscale (~1.6 MB)",
    ...modelManifest.span2x,
    maxBytes: 1_659_067
  },
  span4x: {
    key: "span4x",
    description: "Quadruples image resolution with AI detail",
    name: "4× AI Upscaler",
    displayName: "4× AI Upscaler",
    taskSummary: "Quadruples resolution for clean photo enlargements",
    technicalName: "4x PurePhoto SPAN",
    approxSize: "~1.6 MB",
    label: "4x Upscale (~1.6 MB)",
    ...modelManifest.span4x,
    maxBytes: 1_721_421
  },
  cutout: {
    key: "cutout",
    description: "Separates subjects from backgrounds",
    name: "Background Cutout",
    displayName: "Background Cutout",
    taskSummary: "Separates subjects from backgrounds locally",
    technicalName: "ORMBG Cutout",
    approxSize: "~42 MB",
    label: "Background Cutout (~42 MB)",
    ...modelManifest.cutout,
    maxBytes: 44_315_205
  },
  denoise: {
    key: "denoise",
    description: "Reduces image noise while preserving detail",
    name: "AI Denoise",
    displayName: "AI Denoise",
    taskSummary: "Reduces sensor noise and compression artifacts",
    technicalName: "1× AI Denoise RealPLKSR",
    approxSize: "~28.5 MB",
    label: "AI Denoise (~28.5 MB)",
    ...modelManifest.denoise,
    maxBytes: 29_874_321
  },
  faceDetect: {
    key: "faceDetect",
    description: "Locates faces before restoration",
    name: "Face Detection",
    displayName: "Face Detection",
    taskSummary: "Locates faces automatically for portrait restoration",
    technicalName: "YuNet Face Detector",
    approxSize: "~0.2 MB",
    label: "Face Detection (~0.2 MB)",
    ...modelManifest.faceDetect,
    maxBytes: 232_589
  },
  faceRestore: {
    key: "faceRestore",
    description: "Restores blurry or degraded facial details",
    name: "Face Restoration",
    displayName: "Face Restoration",
    taskSummary: "Sharpens and restores blurry portrait faces",
    technicalName: "GFPGAN v1.4 W8",
    approxSize: "~84 MB",
    label: "Face Restoration (~84 MB)",
    ...modelManifest.faceRestore,
    maxBytes: 87_610_198
  },
  samEncoder: {
    key: "samEncoder",
    description: "Analyzes image regions for click-to-select",
    name: "Smart Selection Encoder",
    displayName: "Smart Selection Encoder",
    taskSummary: "Analyzes image regions for click-to-select masks",
    technicalName: "MobileSAM Encoder",
    approxSize: "~13.5 MB",
    label: "Smart Selection (Image Encoder) (~13.5 MB)",
    ...modelManifest.samEncoder,
    maxBytes: 14_106_884
  },
  samDecoder: {
    key: "samDecoder",
    description: "Generates selection masks from your clicks",
    name: "Smart Selection Decoder",
    displayName: "Smart Selection Decoder",
    taskSummary: "Refines object masks from include/exclude clicks",
    technicalName: "MobileSAM Decoder",
    approxSize: "~4.5 MB",
    label: "Smart Selection (Mask Decoder) (~4.5 MB)",
    ...modelManifest.samDecoder,
    maxBytes: 4_675_484
  },
  colorize: {
    key: "colorize",
    name: "AI Photo Colorizer",
    displayName: "AI Photo Colorizer",
    taskSummary: "Adds natural color to monochrome or faded photos",
    technicalName: "DDColor Tiny INT8",
    description: "Adds natural color to monochrome or faded photos",
    approxSize: "~64 MB",
    label: "DDColor Tiny Colorizer INT8 (~64 MB)",
    ...modelManifest.colorize,
    maxBytes: 67_144_383
  },
  depth: {
    key: "depth",
    name: "Depth Estimation",
    displayName: "Depth Estimation",
    taskSummary: "Estimates scene depth for progressive lens blur",
    technicalName: "Depth Anything V2 Small Q4F16",
    description: "Estimates scene depth for progressive lens blur",
    approxSize: "~18 MB",
    label: "Depth Estimation (~18 MB)",
    ...modelManifest.depth,
    maxBytes: 19_126_267
  },
  dl2TextEncoder: {
    key: "dl2TextEncoder",
    name: "DreamLite2 Text Encoder Graph",
    displayName: "DreamLite2 Text Encoder Graph",
    taskSummary: "Tokenized prompt conditioning graph for DreamLite2-mobile (Non-Commercial CC BY-NC 4.0)",
    technicalName: "Qwen3.5-0.8B GPTQ Q4",
    description: "Text-only Qwen3.5-0.8B prompt encoder graph (CC BY-NC 4.0)",
    approxSize: "~5.9 MB",
    label: "DreamLite2 Text Encoder Graph (~5.9 MB)",
    ...modelManifest.dl2TextEncoder,
    maxBytes: 5_916_245
  },
  dl2Transformer: {
    key: "dl2Transformer",
    name: "DreamLite2 Image Generator Graph",
    displayName: "DreamLite2 Image Generator Graph",
    taskSummary: "4-step CFG-free flow-matching transformer for 512×512 generation (Non-Commercial CC BY-NC 4.0)",
    technicalName: "DreamLite2-mobile 0.39B DiT GPTQ Q4",
    description: "4-step hybrid DiT generator graph (CC BY-NC 4.0)",
    approxSize: "~2.1 MB",
    label: "DreamLite2 DiT Graph (~2.1 MB)",
    ...modelManifest.dl2Transformer,
    maxBytes: 2_062_974
  },
  dl2VaeDecoder: {
    key: "dl2VaeDecoder",
    name: "DreamLite2 Image Decoder",
    displayName: "DreamLite2 Image Decoder",
    taskSummary: "Decodes 32-channel latents into 512×512 RGB images",
    technicalName: "TAEF2 Decoder FP16",
    description: "Tiny autoencoder FP16 decoder (MIT)",
    approxSize: "~2.7 MB",
    label: "TAEF2 Decoder FP16 (~2.7 MB)",
    ...modelManifest.dl2VaeDecoder,
    maxBytes: 2_710_714
  }
};

export const MODEL_CATALOG_LIST: ModelCatalogEntry[] = [
  MODEL_CATALOG.migan,
  MODEL_CATALOG.lama,
  MODEL_CATALOG.span2x,
  MODEL_CATALOG.span4x,
  MODEL_CATALOG.cutout,
  MODEL_CATALOG.denoise,
  MODEL_CATALOG.faceDetect,
  MODEL_CATALOG.faceRestore,
  MODEL_CATALOG.samEncoder,
  MODEL_CATALOG.samDecoder,
  MODEL_CATALOG.colorize,
  MODEL_CATALOG.depth,
  MODEL_CATALOG.dl2TextEncoder,
  MODEL_CATALOG.dl2Transformer,
  MODEL_CATALOG.dl2VaeDecoder
];

export interface ModelCacheEntryStatus {
  key: ModelKey;
  name: string;
  description: string;
  displayName: string;
  taskSummary: string;
  technicalName: string;
  approxSize: string;
  label: string;
  url: string;
  maxBytes: number;
  cached: boolean;
  sizeBytes: number | null;
}

export interface ModelCacheInspection {
  supported: boolean;
  entries: ModelCacheEntryStatus[];
  totalCachedBytes: number;
}

export function formatCacheSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatApproxCacheSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `~${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `~${(bytes / 1024).toFixed(1)} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb < 10) return `~${mb.toFixed(1)} MB`;
  return `~${Math.round(mb)} MB`;
}

export interface UncachedModelsSummary {
  count: number;
  totalBytes: number;
}

export function summarizeUncachedModels(
  entries: readonly Pick<ModelCacheEntryStatus, "cached" | "maxBytes">[]
): UncachedModelsSummary {
  let count = 0;
  let totalBytes = 0;
  for (const entry of entries) {
    if (!entry.cached) {
      count += 1;
      if (Number.isFinite(entry.maxBytes) && entry.maxBytes > 0) {
        totalBytes += entry.maxBytes;
      }
    }
  }
  return { count, totalBytes };
}

export function getRemainingDownloadBytes(
  entries: readonly Pick<ModelCacheEntryStatus, "cached" | "maxBytes">[]
): number {
  return summarizeUncachedModels(entries).totalBytes;
}

export function formatModelDownloadStatus(
  modelName: string,
  loaded: number,
  total: number
): { pct: number | null; message: string } {
  if (total > 0) {
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    return {
      pct,
      message: `Downloading ${modelName} (${pct}%) — workspace tabs locked during download`
    };
  }
  if (loaded > 0) {
    return {
      pct: null,
      message: `Downloading ${modelName} (${formatCacheSize(loaded)}) — workspace tabs locked during download`
    };
  }
  return {
    pct: null,
    message: `Downloading ${modelName}… — workspace tabs locked during download`
  };
}

export function parseContentLengthHeader(headers?: Pick<Headers, "get"> | null): number | null {
  const headerLen = headers?.get("content-length");
  if (headerLen !== null && headerLen !== undefined && headerLen.trim() !== "") {
    const parsed = Number(headerLen);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
}

async function getResponseByteLength(
  res: Response,
  cache?: Pick<Cache, "put">,
  url?: string
): Promise<number | null> {
  const headerLen = parseContentLengthHeader(res.headers);
  if (headerLen !== null) {
    return headerLen;
  }
  try {
    let body: Blob | ArrayBuffer;
    let sizeBytes: number;
    if (typeof res.blob === "function") {
      const blob = await res.blob();
      body = blob;
      sizeBytes = blob.size;
    } else {
      const buf = await res.arrayBuffer();
      body = buf;
      sizeBytes = buf.byteLength;
    }

    if (
      cache &&
      url &&
      typeof cache.put === "function" &&
      ((typeof Blob !== "undefined" && body instanceof Blob) ||
        body instanceof ArrayBuffer ||
        ArrayBuffer.isView(body))
    ) {
      try {
        const headers = new Headers(res.headers ?? undefined);
        if (!headers.has("content-type")) {
          headers.set("Content-Type", "application/octet-stream");
        }
        headers.set("Content-Length", String(sizeBytes));
        await cache.put(url, new Response(body, { headers }));
      } catch {
        // Ignore opportunistic Content-Length backfill errors.
      }
    }

    return sizeBytes;
  } catch {
    return null;
  }
}

export async function inspectModelCache(): Promise<ModelCacheInspection> {
  if (typeof caches === "undefined") {
    return {
      supported: false,
      entries: MODEL_CATALOG_LIST.map(entry => ({
        key: entry.key,
        name: entry.name,
        description: entry.description,
        displayName: entry.displayName,
        taskSummary: entry.taskSummary,
        technicalName: entry.technicalName,
        approxSize: entry.approxSize,
        label: entry.label,
        url: entry.url,
        maxBytes: entry.maxBytes,
        cached: false,
        sizeBytes: null
      })),
      totalCachedBytes: 0
    };
  }

  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const entries = await Promise.all(
      MODEL_CATALOG_LIST.map(async (model): Promise<ModelCacheEntryStatus> => {
        const hit = await cache.match(model.url);
        if (!hit) {
          return {
            key: model.key,
            name: model.name,
            description: model.description,
            displayName: model.displayName,
            taskSummary: model.taskSummary,
            technicalName: model.technicalName,
            approxSize: model.approxSize,
            label: model.label,
            url: model.url,
            maxBytes: model.maxBytes,
            cached: false,
            sizeBytes: null
          };
        }

        const sizeBytes = await getResponseByteLength(hit, cache, model.url);
        return {
          key: model.key,
          name: model.name,
          description: model.description,
          displayName: model.displayName,
          taskSummary: model.taskSummary,
          technicalName: model.technicalName,
          approxSize: model.approxSize,
          label: model.label,
          url: model.url,
          maxBytes: model.maxBytes,
          cached: true,
          sizeBytes
        };
      })
    );

    const totalCachedBytes = entries.reduce(
      (sum, entry) => (typeof entry.sizeBytes === "number" ? sum + entry.sizeBytes : sum),
      0
    );

    return { supported: true, entries, totalCachedBytes };
  } catch {
    return {
      supported: false,
      entries: MODEL_CATALOG_LIST.map(entry => ({
        key: entry.key,
        name: entry.name,
        description: entry.description,
        displayName: entry.displayName,
        taskSummary: entry.taskSummary,
        technicalName: entry.technicalName,
        approxSize: entry.approxSize,
        label: entry.label,
        url: entry.url,
        maxBytes: entry.maxBytes,
        cached: false,
        sizeBytes: null
      })),
      totalCachedBytes: 0
    };
  }
}

export async function deleteCachedModel(key: ModelKey): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  const entry = MODEL_CATALOG[key];
  if (!entry) return false;
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    return await cache.delete(entry.url);
  } catch {
    return false;
  }
}

export async function clearAllCachedModels(): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    const keys = await caches.keys();
    const targets = keys.filter(k => k === MODEL_CACHE_NAME || k.startsWith("migan-model-"));
    if (targets.length === 0) {
      return await caches.delete(MODEL_CACHE_NAME);
    }
    const results = await Promise.all(targets.map(k => caches.delete(k)));
    return results.some(Boolean);
  } catch {
    return false;
  }
}
