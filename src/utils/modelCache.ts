import modelManifest from "../models/manifest.json";

export const MODEL_CACHE_NAME = "migan-model-v2";

export type ModelKey =
  | "migan"
  | "span2x"
  | "span4x"
  | "cutout"
  | "denoise"
  | "faceDetect"
  | "faceRestore"
  | "samEncoder"
  | "samDecoder";

export interface ModelCatalogEntry {
  key: ModelKey;
  name: string;
  displayName: string;
  taskSummary: string;
  technicalName: string;
  approxSize: string;
  label: string;
  localFile: string;
  url: string;
  sha256: string;
  maxBytes: number;
}

export const MODEL_CATALOG: Record<ModelKey, ModelCatalogEntry> = {
  migan: {
    key: "migan",
    name: "MI-GAN",
    displayName: "Object Removal & Fill",
    taskSummary: "Removes objects and fills expanded edges",
    technicalName: "MI-GAN",
    approxSize: "~28 MB",
    label: "MI-GAN model (~28 MB)",
    ...modelManifest.migan,
    maxBytes: 28_079_181
  },
  span2x: {
    key: "span2x",
    name: "2x Upscale SPAN",
    displayName: "2× AI Upscaler",
    taskSummary: "Doubles image resolution with sharp detail",
    technicalName: "2x Upscale SPAN",
    approxSize: "~1.6 MB",
    label: "2x Upscale SPAN (~1.6 MB)",
    ...modelManifest.span2x,
    maxBytes: 1_659_067
  },
  span4x: {
    key: "span4x",
    name: "4x ClearReality SPAN",
    displayName: "4× AI Upscaler",
    taskSummary: "Quadruples resolution for clean enlargements",
    technicalName: "4x ClearReality SPAN",
    approxSize: "~1.6 MB",
    label: "4x ClearReality SPAN (~1.6 MB)",
    ...modelManifest.span4x,
    maxBytes: 1_718_947
  },
  cutout: {
    key: "cutout",
    name: "ORMBG Cutout",
    displayName: "Background Cutout",
    taskSummary: "Separates subjects from backgrounds locally",
    technicalName: "ORMBG Cutout",
    approxSize: "~42 MB",
    label: "ORMBG Cutout (~42 MB)",
    ...modelManifest.cutout,
    maxBytes: 44_315_205
  },
  denoise: {
    key: "denoise",
    name: "1× AI Denoise RealPLKSR",
    displayName: "AI Denoise",
    taskSummary: "Reduces sensor noise and compression artifacts",
    technicalName: "1× AI Denoise RealPLKSR",
    approxSize: "~28.5 MB",
    label: "1× AI Denoise RealPLKSR (~28.5 MB)",
    ...modelManifest.denoise,
    maxBytes: 29_874_321
  },
  faceDetect: {
    key: "faceDetect",
    name: "YuNet Face Detector",
    displayName: "Face Detection",
    taskSummary: "Locates faces automatically for portrait restoration",
    technicalName: "YuNet Face Detector",
    approxSize: "~0.2 MB",
    label: "YuNet Face Detector (~0.2 MB)",
    ...modelManifest.faceDetect,
    maxBytes: 232_589
  },
  faceRestore: {
    key: "faceRestore",
    name: "CodeFormer Face Restorer",
    displayName: "Face Restoration",
    taskSummary: "Sharpens and restores blurry portrait faces",
    technicalName: "CodeFormer Face Restorer",
    approxSize: "~180 MB",
    label: "CodeFormer Face Restorer (~180 MB)",
    ...modelManifest.faceRestore,
    maxBytes: 188_577_164
  },
  samEncoder: {
    key: "samEncoder",
    name: "SlimSAM Encoder",
    displayName: "Smart Selection Encoder",
    taskSummary: "Analyzes image regions for click-to-select masks",
    technicalName: "SlimSAM Encoder",
    approxSize: "~8.5 MB",
    label: "SlimSAM Encoder (~8.5 MB)",
    ...modelManifest.samEncoder,
    maxBytes: 8_882_165
  },
  samDecoder: {
    key: "samDecoder",
    name: "SlimSAM Decoder",
    displayName: "Smart Selection Decoder",
    taskSummary: "Refines object masks from include/exclude clicks",
    technicalName: "SlimSAM Decoder",
    approxSize: "~4.7 MB",
    label: "SlimSAM Decoder (~4.7 MB)",
    ...modelManifest.samDecoder,
    maxBytes: 4_903_810
  }
};

export const MODEL_CATALOG_LIST: ModelCatalogEntry[] = [
  MODEL_CATALOG.migan,
  MODEL_CATALOG.span2x,
  MODEL_CATALOG.span4x,
  MODEL_CATALOG.cutout,
  MODEL_CATALOG.denoise,
  MODEL_CATALOG.faceDetect,
  MODEL_CATALOG.faceRestore,
  MODEL_CATALOG.samEncoder,
  MODEL_CATALOG.samDecoder
];

export interface ModelCacheEntryStatus {
  key: ModelKey;
  name: string;
  displayName: string;
  taskSummary: string;
  technicalName: string;
  approxSize: string;
  label: string;
  url: string;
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

async function getResponseByteLength(res: Response): Promise<number | null> {
  const headerLen = res.headers?.get("content-length");
  if (headerLen !== null && headerLen !== undefined && headerLen.trim() !== "") {
    const parsed = Number(headerLen);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  try {
    if (typeof res.blob === "function") {
      const blob = await res.blob();
      return blob.size;
    }
    const buf = await res.arrayBuffer();
    return buf.byteLength;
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
        displayName: entry.displayName,
        taskSummary: entry.taskSummary,
        technicalName: entry.technicalName,
        approxSize: entry.approxSize,
        label: entry.label,
        url: entry.url,
        cached: false,
        sizeBytes: null
      })),
      totalCachedBytes: 0
    };
  }

  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const entries: ModelCacheEntryStatus[] = [];
    let totalCachedBytes = 0;

    for (const model of MODEL_CATALOG_LIST) {
      const hit = await cache.match(model.url);
      if (hit) {
        const sizeBytes = await getResponseByteLength(hit);
        if (typeof sizeBytes === "number") {
          totalCachedBytes += sizeBytes;
        }
        entries.push({
          key: model.key,
          name: model.name,
          displayName: model.displayName,
          taskSummary: model.taskSummary,
          technicalName: model.technicalName,
          approxSize: model.approxSize,
          label: model.label,
          url: model.url,
          cached: true,
          sizeBytes
        });
      } else {
        entries.push({
          key: model.key,
          name: model.name,
          displayName: model.displayName,
          taskSummary: model.taskSummary,
          technicalName: model.technicalName,
          approxSize: model.approxSize,
          label: model.label,
          url: model.url,
          cached: false,
          sizeBytes: null
        });
      }
    }

    return { supported: true, entries, totalCachedBytes };
  } catch {
    return {
      supported: false,
      entries: MODEL_CATALOG_LIST.map(entry => ({
        key: entry.key,
        name: entry.name,
        displayName: entry.displayName,
        taskSummary: entry.taskSummary,
        technicalName: entry.technicalName,
        approxSize: entry.approxSize,
        label: entry.label,
        url: entry.url,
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
