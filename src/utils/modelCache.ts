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
  | "minit2i"
  | "dreamlite2";

export interface ModelCatalogAsset {
  localFile: string;
  url: string;
  sha256: string;
  maxBytes: number;
  label: string;
}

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
  assets: readonly ModelCatalogAsset[];
}

function singleAsset(
  manifestEntry: { localFile: string; url: string; sha256: string },
  maxBytes: number,
  label: string
): readonly ModelCatalogAsset[] {
  return [
    {
      localFile: manifestEntry.localFile,
      url: manifestEntry.url,
      sha256: manifestEntry.sha256,
      maxBytes,
      label
    }
  ];
}

const MINIT2I_BUNDLE_ASSETS: readonly ModelCatalogAsset[] = modelManifest.minit2i.assets.map(asset => ({
  localFile: asset.localFile,
  url: asset.url,
  sha256: asset.sha256,
  maxBytes: asset.maxBytes,
  label: asset.label
}));
const MINIT2I_BUNDLE_MAX_BYTES = MINIT2I_BUNDLE_ASSETS.reduce((sum, asset) => sum + asset.maxBytes, 0);

const DREAMLITE2_BUNDLE_ASSETS: readonly ModelCatalogAsset[] = modelManifest.dreamlite2.assets.map(asset => ({
  localFile: asset.localFile,
  url: asset.url,
  sha256: asset.sha256,
  maxBytes: asset.maxBytes,
  label: asset.label
}));
const DREAMLITE2_BUNDLE_MAX_BYTES = DREAMLITE2_BUNDLE_ASSETS.reduce((sum, asset) => sum + asset.maxBytes, 0);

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
    maxBytes: 28_079_181,
    assets: singleAsset(modelManifest.migan, 28_079_181, "Object Removal (MI-GAN) (~27 MB)")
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
    maxBytes: 106_559_381,
    assets: singleAsset(modelManifest.lama, 106_559_381, "HQ Outpaint & Fill (~102 MB)")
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
    maxBytes: 1_659_067,
    assets: singleAsset(modelManifest.span2x, 1_659_067, "2x Upscale (~1.6 MB)")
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
    maxBytes: 1_721_421,
    assets: singleAsset(modelManifest.span4x, 1_721_421, "4x Upscale (~1.6 MB)")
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
    maxBytes: 44_315_205,
    assets: singleAsset(modelManifest.cutout, 44_315_205, "Background Cutout (~42 MB)")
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
    maxBytes: 29_874_321,
    assets: singleAsset(modelManifest.denoise, 29_874_321, "AI Denoise (~28.5 MB)")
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
    maxBytes: 232_589,
    assets: singleAsset(modelManifest.faceDetect, 232_589, "Face Detection (~0.2 MB)")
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
    maxBytes: 87_610_198,
    assets: singleAsset(modelManifest.faceRestore, 87_610_198, "Face Restoration (~84 MB)")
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
    maxBytes: 14_106_884,
    assets: singleAsset(modelManifest.samEncoder, 14_106_884, "Smart Selection (Image Encoder) (~13.5 MB)")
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
    maxBytes: 4_675_484,
    assets: singleAsset(modelManifest.samDecoder, 4_675_484, "Smart Selection (Mask Decoder) (~4.5 MB)")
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
    maxBytes: 67_144_383,
    assets: singleAsset(modelManifest.colorize, 67_144_383, "DDColor Tiny Colorizer INT8 (~64 MB)")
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
    maxBytes: 19_126_267,
    assets: singleAsset(modelManifest.depth, 19_126_267, "Depth Estimation (~18 MB)")
  },
  minit2i: {
    key: "minit2i",
    name: "MiniT2I Generator (Default)",
    displayName: "MiniT2I Generator (Default)",
    taskSummary: "Generates 512×512 images from text in 4 steps",
    technicalName: "MiniT2I-B-16-MF (INT8)",
    description: "Default 4-step MeanFlow text-to-image generator bundle",
    approxSize: `~${formatCacheSize(MINIT2I_BUNDLE_MAX_BYTES)}`,
    label: `MiniT2I Generator (~${formatCacheSize(MINIT2I_BUNDLE_MAX_BYTES)})`,
    localFile: MINIT2I_BUNDLE_ASSETS[0].localFile,
    url: MINIT2I_BUNDLE_ASSETS[0].url,
    sha256: MINIT2I_BUNDLE_ASSETS[0].sha256,
    remoteOnly: modelManifest.minit2i.remoteOnly,
    maxBytes: MINIT2I_BUNDLE_MAX_BYTES,
    assets: MINIT2I_BUNDLE_ASSETS
  },
  dreamlite2: {
    key: "dreamlite2",
    name: "DreamLite2 Generator (Backup)",
    displayName: "DreamLite2 Generator (Backup)",
    taskSummary: "Higher-quality 4-step text-to-image diffusion bundle (Non-Commercial CC BY-NC 4.0)",
    technicalName: "DreamLite2-mobile (Qwen3.5-0.8B + 0.39B DiT + TAEF2)",
    description: "Backup 4-step CFG-free text-to-image generator bundle (CC BY-NC 4.0)",
    approxSize: `~${formatCacheSize(DREAMLITE2_BUNDLE_MAX_BYTES)}`,
    label: `DreamLite2 Generator (~${formatCacheSize(DREAMLITE2_BUNDLE_MAX_BYTES)})`,
    localFile: DREAMLITE2_BUNDLE_ASSETS[0].localFile,
    url: DREAMLITE2_BUNDLE_ASSETS[0].url,
    sha256: DREAMLITE2_BUNDLE_ASSETS[0].sha256,
    remoteOnly: modelManifest.dreamlite2.remoteOnly,
    maxBytes: DREAMLITE2_BUNDLE_MAX_BYTES,
    assets: DREAMLITE2_BUNDLE_ASSETS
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
  MODEL_CATALOG.minit2i,
  MODEL_CATALOG.dreamlite2
];

export type ModelCacheStatus = "cached" | "partial" | "uncached";

export interface ModelAssetCacheStatus {
  localFile: string;
  url: string;
  label: string;
  maxBytes: number;
  cached: boolean;
  sizeBytes: number | null;
}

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
  status: ModelCacheStatus;
  cached: boolean;
  sizeBytes: number | null;
  assetCount: number;
  cachedAssetCount: number;
  assets: ModelAssetCacheStatus[];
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
  entries: readonly (Pick<ModelCacheEntryStatus, "cached" | "maxBytes"> &
    Partial<Pick<ModelCacheEntryStatus, "assets">>)[]
): UncachedModelsSummary {
  let count = 0;
  let totalBytes = 0;
  for (const entry of entries) {
    if (!entry.cached) {
      count += 1;
      if (Array.isArray(entry.assets) && entry.assets.length > 0) {
        for (const asset of entry.assets) {
          if (!asset.cached && Number.isFinite(asset.maxBytes) && asset.maxBytes > 0) {
            totalBytes += asset.maxBytes;
          }
        }
      } else if (Number.isFinite(entry.maxBytes) && entry.maxBytes > 0) {
        totalBytes += entry.maxBytes;
      }
    }
  }
  return { count, totalBytes };
}

export function getRemainingDownloadBytes(
  entries: readonly (Pick<ModelCacheEntryStatus, "cached" | "maxBytes"> &
    Partial<Pick<ModelCacheEntryStatus, "assets">>)[]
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

function buildUncachedEntryStatus(entry: ModelCatalogEntry): ModelCacheEntryStatus {
  return {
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
    status: "uncached",
    cached: false,
    sizeBytes: null,
    assetCount: entry.assets.length,
    cachedAssetCount: 0,
    assets: entry.assets.map(asset => ({
      localFile: asset.localFile,
      url: asset.url,
      label: asset.label,
      maxBytes: asset.maxBytes,
      cached: false,
      sizeBytes: null
    }))
  };
}

export async function inspectModelCache(): Promise<ModelCacheInspection> {
  if (typeof caches === "undefined") {
    return {
      supported: false,
      entries: MODEL_CATALOG_LIST.map(buildUncachedEntryStatus),
      totalCachedBytes: 0
    };
  }

  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    const entries = await Promise.all(
      MODEL_CATALOG_LIST.map(async (model): Promise<ModelCacheEntryStatus> => {
        const assets = await Promise.all(
          model.assets.map(async (asset): Promise<ModelAssetCacheStatus> => {
            const hit = await cache.match(asset.url);
            if (!hit) {
              return {
                localFile: asset.localFile,
                url: asset.url,
                label: asset.label,
                maxBytes: asset.maxBytes,
                cached: false,
                sizeBytes: null
              };
            }
            const sizeBytes = await getResponseByteLength(hit, cache, asset.url);
            return {
              localFile: asset.localFile,
              url: asset.url,
              label: asset.label,
              maxBytes: asset.maxBytes,
              cached: true,
              sizeBytes
            };
          })
        );

        const cachedAssetCount = assets.filter(asset => asset.cached).length;
        const status: ModelCacheStatus =
          cachedAssetCount === assets.length
            ? "cached"
            : cachedAssetCount > 0
            ? "partial"
            : "uncached";

        let knownSizeBytes = 0;
        let hasKnownSize = false;
        for (const asset of assets) {
          if (asset.cached && typeof asset.sizeBytes === "number") {
            knownSizeBytes += asset.sizeBytes;
            hasKnownSize = true;
          }
        }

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
          status,
          cached: status === "cached",
          sizeBytes: cachedAssetCount > 0 && hasKnownSize ? knownSizeBytes : null,
          assetCount: assets.length,
          cachedAssetCount,
          assets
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
      entries: MODEL_CATALOG_LIST.map(buildUncachedEntryStatus),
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
    const results = await Promise.all(entry.assets.map(asset => cache.delete(asset.url)));
    return results.some(Boolean);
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
