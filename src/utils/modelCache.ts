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
  description: string;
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
    name: "Object Removal (MI-GAN)",
    description: "Removes brushed objects and fills outpaint borders",
    approxSize: "~28 MB",
    label: "Object Removal (MI-GAN) (~28 MB)",
    ...modelManifest.migan,
    maxBytes: 28_079_181
  },
  span2x: {
    key: "span2x",
    name: "2x Upscale",
    description: "Doubles image resolution with AI detail",
    approxSize: "~1.6 MB",
    label: "2x Upscale (~1.6 MB)",
    ...modelManifest.span2x,
    maxBytes: 1_659_067
  },
  span4x: {
    key: "span4x",
    name: "4x Upscale",
    description: "Quadruples image resolution with AI detail",
    approxSize: "~1.6 MB",
    label: "4x Upscale (~1.6 MB)",
    ...modelManifest.span4x,
    maxBytes: 1_718_947
  },
  cutout: {
    key: "cutout",
    name: "Background Cutout",
    description: "Separates subjects from backgrounds",
    approxSize: "~42 MB",
    label: "Background Cutout (~42 MB)",
    ...modelManifest.cutout,
    maxBytes: 44_315_205
  },
  denoise: {
    key: "denoise",
    name: "AI Denoise",
    description: "Reduces image noise while preserving detail",
    approxSize: "~28.5 MB",
    label: "AI Denoise (~28.5 MB)",
    ...modelManifest.denoise,
    maxBytes: 29_874_321
  },
  faceDetect: {
    key: "faceDetect",
    name: "Face Detection",
    description: "Locates faces before restoration",
    approxSize: "~0.2 MB",
    label: "Face Detection (~0.2 MB)",
    ...modelManifest.faceDetect,
    maxBytes: 232_589
  },
  faceRestore: {
    key: "faceRestore",
    name: "Face Restoration",
    description: "Restores blurry or degraded facial details",
    approxSize: "~180 MB",
    label: "Face Restoration (~180 MB)",
    ...modelManifest.faceRestore,
    maxBytes: 188_577_164
  },
  samEncoder: {
    key: "samEncoder",
    name: "Smart Selection (Image Encoder)",
    description: "Analyzes image regions for click-to-select",
    approxSize: "~8.5 MB",
    label: "Smart Selection (Image Encoder) (~8.5 MB)",
    ...modelManifest.samEncoder,
    maxBytes: 8_882_165
  },
  samDecoder: {
    key: "samDecoder",
    name: "Smart Selection (Mask Decoder)",
    description: "Generates selection masks from your clicks",
    approxSize: "~4.7 MB",
    label: "Smart Selection (Mask Decoder) (~4.7 MB)",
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
  description: string;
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

export function getRemainingDownloadBytes(
  entries: readonly Pick<ModelCacheEntryStatus, "cached" | "maxBytes">[]
): number {
  let total = 0;
  for (const entry of entries) {
    if (!entry.cached && Number.isFinite(entry.maxBytes) && entry.maxBytes > 0) {
      total += entry.maxBytes;
    }
  }
  return total;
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
        description: entry.description,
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
          description: model.description,
          approxSize: model.approxSize,
          label: model.label,
          url: model.url,
          maxBytes: model.maxBytes,
          cached: true,
          sizeBytes
        });
      } else {
        entries.push({
          key: model.key,
          name: model.name,
          description: model.description,
          approxSize: model.approxSize,
          label: model.label,
          url: model.url,
          maxBytes: model.maxBytes,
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
        description: entry.description,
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
