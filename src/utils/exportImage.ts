import { resizeCanvas, type ResizeMode } from "./imageOps";

export type ExportFormat = "image/png" | "image/jpeg" | "image/webp";

export function extensionForFormat(format: ExportFormat): string {
  return format === "image/jpeg" ? "jpg" : format === "image/webp" ? "webp" : "png";
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function encodeCanvas(canvas: HTMLCanvasElement, format: ExportFormat, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error("Canvas export failed"))),
      format,
      quality
    );
  });
}

export function flattenCanvasBackground(
  sourceCanvas: HTMLCanvasElement,
  effectiveBg: string
): HTMLCanvasElement {
  const flat = document.createElement("canvas");
  flat.width = sourceCanvas.width;
  flat.height = sourceCanvas.height;
  const ctx = flat.getContext("2d")!;
  ctx.fillStyle = effectiveBg;
  ctx.fillRect(0, 0, flat.width, flat.height);
  ctx.drawImage(sourceCanvas, 0, 0);
  return flat;
}

export async function encodeCanvasWithTargetSize(
  sourceCanvas: HTMLCanvasElement,
  format: ExportFormat,
  qualityPct: number,
  targetKb: number,
  resizeMode: ResizeMode = "fit",
  effectiveBg = "transparent"
): Promise<{ blob: Blob; width: number; height: number }> {
  let outCanvas = sourceCanvas;
  let ownsCanvas = false;

  if (effectiveBg && effectiveBg !== "transparent") {
    outCanvas = flattenCanvasBackground(sourceCanvas, effectiveBg);
    ownsCanvas = true;
  }

  try {
    let blob = await encodeCanvas(outCanvas, format, format === "image/png" ? undefined : qualityPct / 100);
    const targetBytes = targetKb > 0 ? targetKb * 1024 : 0;

    if (targetBytes > 0 && blob.size > targetBytes && format !== "image/png") {
      let lo = 10;
      let hi = qualityPct;
      let bestBlob: Blob | null = null;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const attempt = await encodeCanvas(outCanvas, format, mid / 100);
        if (attempt.size <= targetBytes) {
          bestBlob = attempt;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      if (!bestBlob) {
        let scale = 0.85;
        while (scale >= 0.25) {
          const scaled = resizeCanvas(
            sourceCanvas,
            sourceCanvas.width * scale,
            sourceCanvas.height * scale,
            resizeMode,
            effectiveBg
          );
          const attempt = await encodeCanvas(scaled, format, 0.55);
          if (attempt.size <= targetBytes) {
            if (ownsCanvas) {
              outCanvas.width = 0;
              outCanvas.height = 0;
            }
            outCanvas = scaled;
            ownsCanvas = true;
            bestBlob = attempt;
            break;
          }
          scaled.width = 0;
          scaled.height = 0;
          scale *= 0.8;
        }
      }

      if (bestBlob) {
        blob = bestBlob;
      }
    }

    const width = outCanvas.width;
    const height = outCanvas.height;
    return { blob, width, height };
  } finally {
    if (ownsCanvas) {
      outCanvas.width = 0;
      outCanvas.height = 0;
    }
  }
}
