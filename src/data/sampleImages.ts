import type { WorkspaceTab } from "../types/document";
import { isAllowedRasterImageMimeType, normalizeImageMimeType } from "../utils/fileImport";

export interface SampleImage {
  id: string;
  label: string;
  alt: string;
  fileName: string;
  src: string;
  mimeType: "image/webp";
  license: string;
  workspace: WorkspaceTab;
}

export const SAMPLE_IMAGES: readonly SampleImage[] = [
  {
    id: "remove-sign",
    label: "Remove sign",
    alt: "City night street photo with prominent neon signs",
    fileName: "sample-remove-sign.webp",
    src: "./samples/remove-sign.webp",
    mimeType: "image/webp",
    license: "CC0",
    workspace: "restore"
  },
  {
    id: "repair-photo",
    label: "Repair photo",
    alt: "Vintage archival family portrait photograph",
    fileName: "sample-repair-photo.webp",
    src: "./samples/repair-photo.webp",
    mimeType: "image/webp",
    license: "Public Domain (CC0)",
    workspace: "restore"
  },
  {
    id: "expand-scene",
    label: "Expand scene",
    alt: "Coastal mountain cliffs and ocean landscape",
    fileName: "sample-expand-scene.webp",
    src: "./samples/expand-scene.webp",
    mimeType: "image/webp",
    license: "CC0",
    workspace: "expand"
  },
  {
    id: "enhance-light",
    label: "Enhance light",
    alt: "Warm indoor cafe table with coffee cups",
    fileName: "sample-enhance-light.webp",
    src: "./samples/enhance-light.webp",
    mimeType: "image/webp",
    license: "CC0",
    workspace: "enhance"
  },
  {
    id: "cutout-subject",
    label: "Remove background",
    alt: "Studio wireless headphones isolated on a clean neutral backdrop",
    fileName: "sample-cutout-subject.webp",
    src: "./samples/cutout-subject.webp",
    mimeType: "image/webp",
    license: "CC0",
    workspace: "cutout"
  }
];

export async function fetchSampleAsFile(
  sample: SampleImage,
  fetcher: typeof fetch = fetch
): Promise<File> {
  let response: Response;
  try {
    response = await fetcher(sample.src);
  } catch {
    throw new Error(`Could not load sample "${sample.label}". Check your connection or try again.`);
  }

  if (!response.ok) {
    if (response.status === 503) {
      throw new Error(`Sample "${sample.label}" is not cached for offline use yet.`);
    }
    throw new Error(`Could not load sample "${sample.label}" (HTTP ${response.status}).`);
  }

  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("text/html")) {
    throw new Error(`Sample "${sample.label}" returned an unexpected response.`);
  }

  const blob = await response.blob();
  if (blob.size === 0) {
    throw new Error(`Sample "${sample.label}" is empty.`);
  }

  const resolvedType =
    blob.type && isAllowedRasterImageMimeType(blob.type)
      ? normalizeImageMimeType(blob.type)
      : sample.mimeType;
  return new File([blob], sample.fileName, { type: resolvedType });
}
