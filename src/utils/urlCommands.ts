import type { WorkspaceTab } from "../types/document";
import type { EditorTool } from "./keyboardShortcuts";
import { APP_BRAND_NAME } from "./uiCopy";

export type EditSectionKey = "crop" | "resize" | "rotate" | "color" | "text" | "overlay" | "frame" | "annotate" | "redact";
export type ColorTabKey = "basic" | "levels" | "curves" | "hsl" | "lut";
export type EnhanceModeKey =
  | "sharpen"
  | "sharpen_grain"
  | "lens_blur"
  | "colorize"
  | "denoise"
  | "face_restore"
  | "span2x"
  | "span4x";

export interface RouteCommand {
  home?: boolean;
  workspace?: WorkspaceTab;
  tool?: EditorTool;
  editSection?: EditSectionKey;
  colorTab?: ColorTabKey;
  enhanceMode?: EnhanceModeKey;
}

export interface SeoMetadata {
  title: string;
  description: string;
}

export const WORKSPACES: readonly WorkspaceTab[] = [
  "restore",
  "edit",
  "expand",
  "enhance",
  "cutout",
  "generate",
  "batch",
  "collage"
] as const;

export const RESTORE_TOOLS: readonly EditorTool[] = [
  "brush",
  "eraser",
  "box",
  "lasso",
  "object",
  "wand",
  "colorRange",
  "clone",
  "heal",
  "dustScratch",
  "hand"
] as const;

export const EDIT_SECTIONS: readonly EditSectionKey[] = [
  "crop",
  "resize",
  "rotate",
  "color",
  "text",
  "overlay",
  "frame",
  "annotate",
  "redact"
] as const;

export const COLOR_TABS: readonly ColorTabKey[] = ["basic", "levels", "curves", "hsl", "lut"] as const;

export const ENHANCE_MODES: readonly EnhanceModeKey[] = [
  "sharpen",
  "sharpen_grain",
  "lens_blur",
  "colorize",
  "denoise",
  "face_restore",
  "span2x",
  "span4x"
] as const;

const VALID_WORKSPACES = new Set<WorkspaceTab>(WORKSPACES);

const VALID_TOOLS = new Set<EditorTool>(RESTORE_TOOLS);

const VALID_EDIT_SECTIONS = new Set<EditSectionKey>(EDIT_SECTIONS);

const VALID_COLOR_TABS = new Set<ColorTabKey>(COLOR_TABS);

const VALID_ENHANCE_MODES = new Set<EnhanceModeKey>(ENHANCE_MODES);

export const SLUG_ALIASES: Readonly<Record<string, RouteCommand>> = {
  home: { home: true, workspace: "restore" },
  restore: { workspace: "restore" },
  inpaint: { workspace: "restore", tool: "brush" },
  "remove-object": { workspace: "restore", tool: "brush" },
  "object-select": { workspace: "restore", tool: "object" },
  "dust-scratches": { workspace: "restore", tool: "dustScratch" },
  clone: { workspace: "restore", tool: "clone" },
  heal: { workspace: "restore", tool: "heal" },
  edit: { workspace: "edit" },
  crop: { workspace: "edit", editSection: "crop" },
  resize: { workspace: "edit", editSection: "resize" },
  rotate: { workspace: "edit", editSection: "rotate" },
  perspective: { workspace: "edit", editSection: "rotate" },
  straighten: { workspace: "edit", editSection: "rotate" },
  adjust: { workspace: "edit", editSection: "color" },
  color: { workspace: "edit", editSection: "color" },
  curves: { workspace: "edit", editSection: "color", colorTab: "curves" },
  levels: { workspace: "edit", editSection: "color", colorTab: "levels" },
  hsl: { workspace: "edit", editSection: "color", colorTab: "hsl" },
  lut: { workspace: "edit", editSection: "color", colorTab: "lut" },
  text: { workspace: "edit", editSection: "text" },
  overlay: { workspace: "edit", editSection: "overlay" },
  "image-overlay": { workspace: "edit", editSection: "overlay" },
  frame: { workspace: "edit", editSection: "frame" },
  border: { workspace: "edit", editSection: "frame" },
  annotate: { workspace: "edit", editSection: "annotate" },
  redact: { workspace: "edit", editSection: "redact" },
  "blur-redact": { workspace: "edit", editSection: "redact" },
  expand: { workspace: "expand" },
  outpaint: { workspace: "expand" },
  enhance: { workspace: "enhance" },
  sharpen: { workspace: "enhance", enhanceMode: "sharpen" },
  "sharpen-grain": { workspace: "enhance", enhanceMode: "sharpen_grain" },
  "lens-blur": { workspace: "enhance", enhanceMode: "lens_blur" },
  colorize: { workspace: "enhance", enhanceMode: "colorize" },
  denoise: { workspace: "enhance", enhanceMode: "denoise" },
  "face-restore": { workspace: "enhance", enhanceMode: "face_restore" },
  upscale: { workspace: "enhance", enhanceMode: "span2x" },
  "upscale-2x": { workspace: "enhance", enhanceMode: "span2x" },
  "upscale-4x": { workspace: "enhance", enhanceMode: "span4x" },
  cutout: { workspace: "cutout" },
  "remove-background": { workspace: "cutout" },
  generate: { workspace: "generate" },
  txt2img: { workspace: "generate" },
  "text-to-image": { workspace: "generate" },
  nitro: { workspace: "generate" },
  batch: { workspace: "batch" },
  collage: { workspace: "collage" },
  "contact-sheet": { workspace: "collage" }
};

function normalizeToken(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase().replace(/^#\/?/, "").replace(/_/g, "-");
}

function matchTool(raw: string | null | undefined): EditorTool | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (VALID_TOOLS.has(trimmed as EditorTool)) return trimmed as EditorTool;
  const norm = normalizeToken(trimmed);
  if (norm === "color-range" || norm === "colorrange") return "colorRange";
  if (norm === "dust-scratch" || norm === "dust-scratches" || norm === "dustscratch") return "dustScratch";
  if (VALID_TOOLS.has(norm as EditorTool)) return norm as EditorTool;
  return undefined;
}

function matchEnhanceMode(raw: string | null | undefined): EnhanceModeKey | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (VALID_ENHANCE_MODES.has(trimmed as EnhanceModeKey)) return trimmed as EnhanceModeKey;
  const norm = normalizeToken(trimmed).replace(/-/g, "_");
  if (VALID_ENHANCE_MODES.has(norm as EnhanceModeKey)) return norm as EnhanceModeKey;
  return undefined;
}

export function parseUrlCommand(search: string, hash: string): RouteCommand | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const result: RouteCommand = {};
  let hasAny = false;

  const hashSlug = normalizeToken(hash);
  if (hashSlug && hashSlug in SLUG_ALIASES) {
    Object.assign(result, SLUG_ALIASES[hashSlug]);
    hasAny = true;
  }

  const goSlug = normalizeToken(params.get("go") || params.get("cmd"));
  if (goSlug && goSlug in SLUG_ALIASES) {
    Object.assign(result, SLUG_ALIASES[goSlug]);
    hasAny = true;
  }

  const wsParam = normalizeToken(params.get("workspace") || params.get("w"));
  if (wsParam === "outpaint") {
    result.workspace = "expand";
    hasAny = true;
  } else if (wsParam && VALID_WORKSPACES.has(wsParam as WorkspaceTab)) {
    result.workspace = wsParam as WorkspaceTab;
    hasAny = true;
  }

  const toolParam = matchTool(params.get("tool"));
  if (toolParam) {
    result.tool = toolParam;
    result.workspace = result.workspace ?? "restore";
    hasAny = true;
  }

  const sectionParam = normalizeToken(params.get("section"));
  if (sectionParam && VALID_EDIT_SECTIONS.has(sectionParam as EditSectionKey)) {
    result.editSection = sectionParam as EditSectionKey;
    result.workspace = "edit";
    hasAny = true;
  }

  const colorParam = normalizeToken(params.get("color"));
  if (colorParam && VALID_COLOR_TABS.has(colorParam as ColorTabKey)) {
    result.colorTab = colorParam as ColorTabKey;
    result.editSection = "color";
    result.workspace = "edit";
    hasAny = true;
  }

  const enhanceParam = matchEnhanceMode(params.get("enhance") || params.get("mode"));
  if (enhanceParam) {
    result.enhanceMode = enhanceParam;
    result.workspace = "enhance";
    hasAny = true;
  }

  return hasAny ? result : null;
}

export function buildUrlForState(
  pathname: string,
  state: {
    home?: boolean;
    workspace: WorkspaceTab;
    tool?: EditorTool;
    editSection?: EditSectionKey | null;
    colorTab?: ColorTabKey;
    enhanceMode?: EnhanceModeKey;
  }
): string {
  if (state.home) {
    return pathname;
  }
  const params = new URLSearchParams();
  params.set("workspace", state.workspace);
  if (state.workspace === "restore" && state.tool && state.tool !== "brush") {
    params.set("tool", state.tool);
  } else if (state.workspace === "edit" && state.editSection) {
    params.set("section", state.editSection);
    if (state.editSection === "color" && state.colorTab && state.colorTab !== "basic") {
      params.set("color", state.colorTab);
    }
  } else if (state.workspace === "enhance" && state.enhanceMode) {
    params.set("enhance", state.enhanceMode);
  }
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function getSeoMetaForState(state: {
  home?: boolean;
  workspace: WorkspaceTab;
  tool?: EditorTool;
  editSection?: EditSectionKey | null;
  enhanceMode?: EnhanceModeKey;
}): SeoMetadata {
  if (state.home) {
    return {
      title: `${APP_BRAND_NAME} — Local Browser Image Editor & AI Studio`,
      description:
        "Edit, inpaint, remove backgrounds, upscale, colorize, outpaint, and batch-process images privately in your browser."
    };
  }

  if (state.workspace === "cutout") {
    return {
      title: `Remove Background — ${APP_BRAND_NAME}`,
      description: "Isolate subjects and replace or blur backgrounds locally in your browser."
    };
  }
  if (state.workspace === "expand") {
    return {
      title: `Outpaint & Expand Canvas — ${APP_BRAND_NAME}`,
      description: "Extend image borders and aspect ratios locally with on-device AI outpainting."
    };
  }
  if (state.workspace === "batch") {
    return {
      title: `Batch Image Processor — ${APP_BRAND_NAME}`,
      description: "Apply resize, color, cutout, watermark, and AI enhancement recipes to multiple images."
    };
  }
  if (state.workspace === "collage") {
    return {
      title: `Collage & Contact Sheet Builder — ${APP_BRAND_NAME}`,
      description: "Assemble 2 to 16 images into grids, hero strips, and contact sheets locally in your browser."
    };
  }
  if (state.workspace === "generate") {
    return {
      title: `Text-to-Image Generator (MiniT2I & Nitro-E) — ${APP_BRAND_NAME}`,
      description: "Generate 512×512 images from text prompts privately in your browser with local WebGPU and WASM."
    };
  }
  if (state.workspace === "enhance") {
    const modeTitles: Record<EnhanceModeKey, string> = {
      sharpen: "Sharpen Image",
      sharpen_grain: "Sharpen & Film Grain",
      lens_blur: "Depth Lens Blur & Bokeh",
      colorize: "AI Photo Colorizer",
      denoise: "AI Image Denoiser",
      face_restore: "AI Face Enhancer",
      span2x: "2× AI Image Upscaler",
      span4x: "4× AI Image Upscaler"
    };
    const label = state.enhanceMode ? modeTitles[state.enhanceMode] : "Enhance & Upscale";
    return {
      title: `${label} — ${APP_BRAND_NAME}`,
      description: "Upscale, denoise, sharpen, colorize, and enhance images locally with WebGPU and WASM."
    };
  }
  if (state.workspace === "edit") {
    const sectionTitles: Record<EditSectionKey, string> = {
      crop: "Crop Image",
      resize: "Resize Image",
      rotate: "Straighten & Perspective",
      color: "Color, Curves & 3D LUTs",
      text: "Add Text & Watermarks",
      overlay: "Image Overlay & Logo Placement",
      frame: "Borders & Frames",
      annotate: "Annotate & Draw Shapes",
      redact: "Blur & Redact Faces"
    };
    const label = state.editSection ? sectionTitles[state.editSection] : "Image Editor";
    return {
      title: `${label} — ${APP_BRAND_NAME}`,
      description: "Crop, resize, adjust tone and LUTs, add text, annotate, and redact images locally."
    };
  }
  if (state.tool === "dustScratch") {
    return {
      title: `Dust & Scratches Removal — ${APP_BRAND_NAME}`,
      description: "Detect and repair dust spots and surface scratches locally in your browser."
    };
  }
  return {
    title: `Object Removal & Inpainting — ${APP_BRAND_NAME}`,
    description: "Brush over unwanted objects or blemishes and fill them locally in your browser."
  };
}
