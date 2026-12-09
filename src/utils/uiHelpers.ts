export type ExportFormat = "image/png" | "image/jpeg" | "image/webp";
export type ExportBgMode = "transparent" | "white" | "black" | "custom";
export type WorkspaceTab = "restore" | "edit" | "expand" | "enhance";
export type AnchorCoord = 0 | 1 | 2;

export const DEFAULT_EXPORT_NAME = "kroma-export";

export interface ExportFormatCapabilities {
  supportsQuality: boolean;
  supportsTargetSize: boolean;
  supportsTransparency: boolean;
}

export function getExportFormatCapabilities(format: ExportFormat): ExportFormatCapabilities {
  if (format === "image/png") {
    return {
      supportsQuality: false,
      supportsTargetSize: false,
      supportsTransparency: true
    };
  }
  if (format === "image/jpeg") {
    return {
      supportsQuality: true,
      supportsTargetSize: true,
      supportsTransparency: false
    };
  }
  return {
    supportsQuality: true,
    supportsTargetSize: true,
    supportsTransparency: true
  };
}

export function coerceExportOptionsForFormat(
  format: ExportFormat,
  bgMode: ExportBgMode,
  targetKb: string
): { bgMode: ExportBgMode; targetKb: string } {
  const caps = getExportFormatCapabilities(format);
  return {
    bgMode: !caps.supportsTransparency && bgMode === "transparent" ? "white" : bgMode,
    targetKb: caps.supportsTargetSize ? targetKb : ""
  };
}

export function getDefaultExportName(defaultName: string): string {
  const stripped = defaultName.replace(/\.[^.]+$/, "").trim();
  return stripped || DEFAULT_EXPORT_NAME;
}

export function resolveDownloadFilename(fileName: string, format: ExportFormat): string {
  const ext = format === "image/jpeg" ? "jpg" : format === "image/webp" ? "webp" : "png";
  const base = fileName.trim() || DEFAULT_EXPORT_NAME;
  return `${base}.${ext}`;
}

const ANCHOR_LABELS: readonly (readonly [string, string, string])[] = [
  ["Top left", "Top center", "Top right"],
  ["Middle left", "Center", "Middle right"],
  ["Bottom left", "Bottom center", "Bottom right"]
];

export function getOutpaintAnchorLabel(ax: AnchorCoord, ay: AnchorCoord): string {
  return ANCHOR_LABELS[ay][ax];
}

const WORKSPACE_LABELS: Record<WorkspaceTab, string> = {
  restore: "Restore",
  edit: "Edit",
  expand: "Outpaint",
  enhance: "Enhance"
};

export function getWorkspaceDisplayName(workspace: WorkspaceTab): string {
  return WORKSPACE_LABELS[workspace];
}

export function getCanvasHeaderLabel(
  workspace: WorkspaceTab,
  showResult: boolean,
  canPaint: boolean,
  tool: string
): string {
  if (showResult) return "COMPARISON";
  return `${getWorkspaceDisplayName(workspace).toUpperCase()} · ${canPaint ? tool.toUpperCase() : "PREVIEW"}`;
}

export function computeBrushCursorDiameter(
  brushPx: number,
  renderedWidth: number,
  canvasWidth: number
): number {
  if (renderedWidth <= 0 || canvasWidth <= 0) return Math.max(4, brushPx);
  return Math.max(4, brushPx * (renderedWidth / canvasWidth));
}
