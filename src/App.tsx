import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BatchWorkspace } from "./components/BatchWorkspace";
import { DraftSwitchModal } from "./components/DraftSwitchModal";
import { CurvesEditor } from "./components/CurvesEditor";
import { EmptyCanvasDropzone } from "./components/EmptyCanvasDropzone";
import { ExportModal } from "./components/ExportModal";
import { HistogramView } from "./components/HistogramView";
import { HslPanel } from "./components/HslPanel";
import { InferenceErrorBanner } from "./components/InferenceErrorBanner";
import { ModelCachePopover, type ModelDownloadProgress } from "./components/ModelCachePopover";
import { ProjectsDrawer, RecentProjectsStrip } from "./components/ProjectsDrawer";
import { SAMPLE_IMAGES, fetchSampleAsFile, type SampleImage } from "./data/sampleImages";
import { WorkerInferenceError, type InferenceErrorState } from "./types/inference";
import {
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type EditOperation,
  type ImageDocument,
  type MaskCommand,
  type MorphOp,
  type PersistedEditState,
  type PersistedSession,
  type Point,
  type SelectionMode,
  type SessionSaveStatus,
  type SessionSummary,
  type WorkspaceTab
} from "./types/document";
import {
  applyRedactionsToRgba,
  computeBrushBounds,
  faceToRedactionRegion,
  hitTestAnnotation,
  hitTestRedaction,
  MIN_SHAPE_SIZE,
  moveAnnotation,
  moveRedaction,
  normalizeBox,
  renderAnnotationsToContext,
  renderRedactionOverlay,
  resizeAnnotation,
  resizeRedaction,
  type AnnotationHandle,
  type AnnotationItem,
  type AnnotationTool,
  type RedactStyle,
  type RedactTool,
  type RedactionHandle,
  type RedactionRegion
} from "./utils/annotateRedact";
import type { DetectedFace } from "./utils/faceRestore";
import {
  BUILTIN_BATCH_PRESETS,
  deleteUserBatchPreset,
  loadActiveBatchRecipe,
  loadUserBatchPresets,
  saveActiveBatchRecipe,
  upsertUserBatchPreset,
  type BatchPreset
} from "./utils/batchPresets";
import {
  BatchCancelledError,
  BatchQueueRunner,
  computeBatchEtaMs,
  computeBatchProgressPct,
  computeRecipeHash,
  decodeFileToCanvas,
  formatBatchEta,
  inspectFileForQueue,
  isBatchItemOutdated,
  type BatchItemUpdate,
  type BatchQueueItem,
  type BatchRecipe,
  type BatchRunSummary
} from "./utils/batchRunner";
import {
  computeBrushCursorDiameter,
  isBrushCursorClamped,
  shouldShowBrushCursor
} from "./utils/brushCursor";
import {
  extractImageFromClipboardEvent,
  getClipboardErrorMessage,
  readImageFromClipboard,
  writeCanvasToClipboard
} from "./utils/clipboard";
import { applyCloneDab, applyCloneStrokeSegment, compositeMaskedRegion } from "./utils/compositing";
import {
  computeHealRoi,
  extractHealRoiBuffers,
  HEAL_BOUNDARY_RING_PX,
  type HealBlendMode
} from "./utils/healing";
import {
  CROP_PRESETS,
  MIN_CROP_SIZE,
  createCropRectFromDrag,
  createInitialCropRect,
  cursorForCropTarget,
  findMatchingPreset,
  getCropHandlePositions,
  hitTestCrop,
  moveCropRect,
  nudgeCropRect,
  resizeCropRect,
  resolvePresetRatio,
  swapCropOrientation,
  updateCropDimension,
  type CropAspectPreset,
  type CropHandle
} from "./utils/cropGeometry";
import {
  blurRgba,
  compositeCutoutRgba,
  createCutoutPreviewContext,
  matteToMaskCanvasRgba,
  refineAlphaMatte,
  type CutoutBackdropMode,
  type CutoutCompositeOptions,
  type CutoutGradientType,
  type CutoutPreviewContext,
  type MaskHandoffSelection
} from "./utils/cutout";
import { formatBytes } from "./utils/exportImage";
import {
  getWorkspaceReadyMessage,
  getWorkspaceTabLabel,
  inspectWorkspaceDraft,
  type ActiveWorkspaceDraft
} from "./utils/workspaceDrafts";
import {
  computeHasUnsavedChanges,
  findPreCropStateIndex,
  formatClearProjectsLabel,
  formatDraftList,
  getActiveDraftKinds,
  hasCommittableDrafts
} from "./utils/workspaceGuards";
import { computeAspectLockedDimensions, parseDimensionDraft } from "./utils/exportValidation";
import {
  isSupportedImageFile,
  resolveImageFormatLabel,
  resolveImageMimeType,
  routeDroppedFiles
} from "./utils/fileImport";
import { getPrimaryModifierLabel } from "./utils/platform";
import {
  applyCanvasAdjustments,
  applyFrameToCanvas,
  computeAutoTone,
  computeHistogram,
  computePreviewProxyDimensions,
  computeWhiteBalanceFromSample,
  countModifiedAdjustments,
  createPreviewAdjustmentContext,
  DEFAULT_ADJUSTMENTS,
  drawTextOnCanvas,
  expandCanvasForOutpaint,
  fillTransparentForInpaint,
  flipCanvas,
  isDefaultAdjustments,
  resizeCanvas,
  rgbToHex,
  rotateCanvas,
  type AdjustmentValues,
  type ChannelKey,
  type ExpandBgMode,
  type HistogramData,
  type PreviewAdjustmentContext,
  type ResizeMode
} from "./utils/imageOps";
import {
  createCustomPreset,
  deleteCustomPreset,
  findMatchingPresetId,
  getAllPresets,
  loadCustomPresets,
  renameCustomPreset,
  sanitizeAdjustments,
  saveCustomPresets,
  type ColorPreset
} from "./utils/colorPresets";
import {
  adjustBrushSize,
  BRUSH_MIN_SIZE,
  BRUSH_SIZE_STEP,
  CUTOUT_BRUSH_MAX_SIZE,
  formatEditHistoryTooltip,
  isEditableTarget,
  isInteractiveSpaceTarget,
  resolveBrushShortcut,
  resolveToolShortcut,
  resolveUndoRedoAction,
  resolveZoomShortcut,
  TOOL_SHORTCUT_KEYS,
  type EditorTool,
  type UndoRedoDirection
} from "./utils/keyboardShortcuts";
import { extractRoiClusters, type Rect } from "./utils/maskRoi";
import {
  clearAllCachedModels,
  deleteCachedModel,
  MODEL_CATALOG,
  type ModelKey
} from "./utils/modelCache";
import type { SegmentPromptPoint } from "./utils/segmentMask";
import {
  applyMaskPatchToCanvas,
  applyMorphToCanvas,
  computeColorRangeMask,
  computeFloodFillMask,
  computeMorphDirtyRect,
  mergeBounds,
  type MaskPatch
} from "./utils/maskSelection";
import {
  clampRect,
  drawCommand,
  drawDab,
  drawStrokePath,
  replayMaskCommands,
  scanMaskBoundsFromCanvas,
  stepMaskCommand
} from "./utils/maskReplay";
import {
  blobToCanvas,
  canvasToBlob,
  clearAllSessions,
  createThumbnailBlob,
  DEFAULT_STORAGE_BUDGET_BYTES,
  deleteSessionById,
  generateProjectId,
  listSessionSummaries,
  loadSessionById,
  migrateLegacyActiveSession,
  saveSessionRecord
} from "./utils/sessionStorage";
import {
  buildKromaFileName,
  deserializeProjectArchive,
  isKromaArchiveFile,
  ProjectArchiveError,
  serializeProjectArchive
} from "./utils/projectArchive";
import { createZipBlob } from "./utils/zipPackager";
import {
  computeActualPixelsZoom,
  shouldInterceptTabOriginal,
  shouldPreserveViewportOnLoad,
  shouldStartStagePan,
  shouldUpdateCompareSplit
} from "./utils/viewport";
import {
  resolveInferenceError,
  type ResolveInferenceErrorOptions
} from "./utils/inferenceError";
import { isAbortError, WorkerRequestController } from "./worker/requestController";
import {
  computePinchTransform,
  getTouchMetrics,
  shouldCancelAccidentalStroke,
  type PinchStartState
} from "./utils/touchGestures";
type Engine = "webgpu" | "wasm";
type EnhanceMode = "sharpen" | "sharpen_grain" | "denoise" | "face_restore" | "span2x" | "span4x";
type CutoutBrushMode = "keep" | "remove";
type CutoutMaskTarget = "edit" | "restore" | "enhance";
type Status = "idle" | "loading" | "ready" | "running" | "error";
type Tool = EditorTool;
type RetouchTool = "clone" | "heal";
interface RetouchToolSettings {
  brush: number;
  hardness: number;
  opacity: number;
  aligned: boolean;
  blendMode: HealBlendMode;
}
const DEFAULT_RETOUCH_SETTINGS: Record<RetouchTool, RetouchToolSettings> = {
  clone: { brush: 24, hardness: 75, opacity: 100, aligned: true, blendMode: "normal" },
  heal: { brush: 24, hardness: 65, opacity: 100, aligned: true, blendMode: "normal" }
};
type EditSection = "crop" | "resize" | "rotate" | "color" | "text" | "frame" | "annotate" | "redact";
type ProcRes = "2048" | "1024" | "4096";
type CompareLayout = "slider" | "side";
type ComparisonSource = "restore" | "expand" | "enhance" | "cutout" | null;
type EyedropperTarget =
  | "wb"
  | "textColor"
  | "textStroke"
  | "frameColor"
  | "expandSolid"
  | "cutoutCustomBg"
  | "annotateStroke"
  | "annotateFill"
  | null;

function EyedropperIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M19.428 4.572a2.5 2.5 0 0 0-3.536 0l-2.121 2.121-1.414-1.414-1.414 1.414 1.414 1.414-6.364 6.364a2 2 0 0 0-.512.88l-.707 2.828a.5.5 0 0 0 .606.606l2.828-.707a2 2 0 0 0 .88-.512l6.364-6.364 1.414 1.414 1.414-1.414-1.414-1.414 2.121-2.121a2.5 2.5 0 0 0 0-3.536z" />
    </svg>
  );
}

function formatSignedValue(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

const MAX_COMMANDS = 100;
const MAX_CUTOUT_COMMANDS = 40;
const SELECTION_WORKER_PIXELS = 250_000;
const LARGE_IMAGE_PIXELS = 4_000_000;
const BASE_FONTS = [
  "Manrope",
  "DM Sans",
  "Arial",
  "Georgia",
  "Impact",
  "Segoe UI",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
  "Courier New"
];

function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
}

function isDefaultAdj(a: AdjustmentValues): boolean {
  return isDefaultAdjustments(a);
}
function canvasToObjectUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) reject(new Error("Failed to encode preview blob."));
      else resolve(URL.createObjectURL(blob));
    }, "image/png");
  });
}

function drawRetouchOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  sourcePt: Point,
  targetPt: Point | null,
  brushDiameter: number
) {
  ctx.save();
  const scale = Math.max(1, Math.min(w, h) / 700);
  const crossRadius = Math.max(7, Math.min(18, 9 * scale));
  const arm = crossRadius + Math.max(4, 5 * scale);
  const lineW = Math.max(1.25, 1.5 * scale);

  if (targetPt) {
    const dist = Math.hypot(targetPt.x - sourcePt.x, targetPt.y - sourcePt.y);
    if (dist > crossRadius + 4) {
      ctx.beginPath();
      ctx.setLineDash([Math.max(4, 5 * scale), Math.max(3, 4 * scale)]);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
      ctx.lineWidth = lineW + 1;
      ctx.moveTo(sourcePt.x, sourcePt.y);
      ctx.lineTo(targetPt.x, targetPt.y);
      ctx.stroke();

      ctx.beginPath();
      ctx.strokeStyle = "rgba(94, 234, 212, 0.85)";
      ctx.lineWidth = lineW;
      ctx.moveTo(sourcePt.x, sourcePt.y);
      ctx.lineTo(targetPt.x, targetPt.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
  ctx.lineWidth = lineW + 1.5;
  ctx.beginPath();
  ctx.arc(sourcePt.x, sourcePt.y, crossRadius, 0, Math.PI * 2);
  ctx.moveTo(sourcePt.x - arm, sourcePt.y);
  ctx.lineTo(sourcePt.x + arm, sourcePt.y);
  ctx.moveTo(sourcePt.x, sourcePt.y - arm);
  ctx.lineTo(sourcePt.x, sourcePt.y + arm);
  ctx.stroke();

  ctx.strokeStyle = "#5eead4";
  ctx.lineWidth = lineW;
  ctx.beginPath();
  ctx.arc(sourcePt.x, sourcePt.y, crossRadius, 0, Math.PI * 2);
  ctx.moveTo(sourcePt.x - arm, sourcePt.y);
  ctx.lineTo(sourcePt.x + arm, sourcePt.y);
  ctx.moveTo(sourcePt.x, sourcePt.y - arm);
  ctx.lineTo(sourcePt.x, sourcePt.y + arm);
  ctx.stroke();

  if (targetPt && brushDiameter > 0) {
    const r = Math.max(2, brushDiameter / 2);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
    ctx.lineWidth = lineW + 1;
    ctx.beginPath();
    ctx.arc(targetPt.x, targetPt.y, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.lineWidth = lineW;
    ctx.beginPath();
    ctx.arc(targetPt.x, targetPt.y, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

type CutoutTouchupCommand =
  | { kind: "stroke"; mode: CutoutBrushMode; size: number; points: Point[] }
  | { kind: "clear" };

function drawCutoutCommand(
  ctx: CanvasRenderingContext2D,
  cmd: CutoutTouchupCommand,
  w: number,
  h: number
) {
  if (cmd.kind === "clear") {
    ctx.clearRect(0, 0, w, h);
  } else if (cmd.kind === "stroke") {
    drawStrokePath(ctx, cmd.points, cmd.size, cmd.mode === "keep", 75, 100);
  }
}

export default function App() {
  const imageCanvas = useRef<HTMLCanvasElement>(null);
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const maskCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const brushCursorRef = useRef<HTMLDivElement>(null);
  const brushCursorHoverRef = useRef<{ active: boolean; clientX: number; clientY: number; pointerType: string }>({
    active: false,
    clientX: 0,
    clientY: 0,
    pointerType: "mouse"
  });
  const syncBrushCursorRef = useRef<() => void>(() => {});
  const compareAfterImgRef = useRef<HTMLImageElement>(null);
  const sideAfterImgRef = useRef<HTMLImageElement>(null);
  const holdingOriginalImgRef = useRef<HTMLImageElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const kromaFileRef = useRef<HTMLInputElement>(null);
  const batchFileRef = useRef<HTMLInputElement>(null);
  const maskFileRef = useRef<HTMLInputElement>(null);
  const requestControllerRef = useRef<WorkerRequestController | null>(null);
  const cancelEpochRef = useRef<number>(0);
  const cutoutBgFileRef = useRef<HTMLInputElement>(null);
  const maskWorkerRef = useRef<Worker | null>(null);
  const maskReqIdRef = useRef<number>(0);
  const sourceImageVersionRef = useRef<number>(0);
  const workerImageVersionRef = useRef<number>(-1);
  const toleranceInFlightRef = useRef<boolean>(false);
  const toleranceInFlightReqIdRef = useRef<number>(0);
  const pendingToleranceRef = useRef<number | null>(null);
  const toleranceRafRef = useRef<number | null>(null);
  const docIdRef = useRef<number>(0);
  const batchIdRef = useRef<number>(0);
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchItemsRef = useRef<BatchQueueItem[]>([]);
  const previewUrlsRef = useRef<{ before: string; after: string }>({ before: "", after: "" });

  const docRef = useRef<ImageDocument | null>(null);
  const docStatesRef = useRef<
    {
      canvas: HTMLCanvasElement;
      crop?: Rect;
      op?: EditOperation;
      blob?: Blob;
      thumbBlob?: Blob;
      maskHistory?: {
        commands: MaskCommand[];
        commandIdx: number;
        checkpointMask: HTMLCanvasElement | null;
      };
    }[]
  >([]);
  const docStateIdxRef = useRef<number>(-1);
  const checkpointMaskRef = useRef<HTMLCanvasElement | null>(null);
  const checkpointBoundsRef = useRef<Rect | null | undefined>(null);
  const preSeedMaskRef = useRef<HTMLCanvasElement | null>(null);
  const lastSeedRef = useRef<{
    x: number;
    y: number;
    tool: "wand" | "colorRange";
    mode: SelectionMode;
    contiguous: boolean;
    commandIndex: number;
    preSeedBounds: Rect | null;
    lastAppliedRect: Rect;
  } | null>(null);
  const resultCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskBoundsRef = useRef<Rect | null>(null);
  const cutoutSourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cutoutSourceRgbaRef = useRef<Uint8ClampedArray | null>(null);
  const cutoutRawAlphaRef = useRef<Uint8ClampedArray | null>(null);
  const cutoutTouchupCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cutoutPreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cutoutPreviewCtxRef = useRef<CutoutPreviewContext | null>(null);
  const cutoutHasTouchupRef = useRef<boolean>(false);
  const cutoutFullResDirtyRef = useRef<boolean>(false);
  const cutoutBgSourceRef = useRef<HTMLCanvasElement | null>(null);
  const cutoutBgScaledRef = useRef<{ source: HTMLCanvasElement; w: number; h: number; rgba: Uint8ClampedArray } | null>(null);
  const cutoutBlurCacheRef = useRef<{ source: Uint8ClampedArray; radius: number; rgba: Uint8ClampedArray } | null>(null);
  const cutoutLastPtRef = useRef<Point | null>(null);
  const cutoutRafRef = useRef<number | null>(null);
  const cutoutCommandsRef = useRef<CutoutTouchupCommand[]>([]);
  const cutoutCommandIdxRef = useRef<number>(0);
  const cutoutCheckpointCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cutoutCheckpointHasTouchupRef = useRef<boolean>(false);
  const cutoutActiveStrokeRef = useRef<Point[]>([]);

  const commandsRef = useRef<MaskCommand[]>([]);
  const commandIdxRef = useRef<number>(0);
  const activeStrokeRef = useRef<Point[]>([]);
  const retouchSourceRef = useRef<Point | null>(null);
  const retouchAlignedOffsetRef = useRef<Point | null>(null);
  const retouchHoverPtRef = useRef<Point | null>(null);
  const retouchActiveRef = useRef<{
    tool: RetouchTool;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
    preStrokeRgba: Uint8ClampedArray;
    workingRgba: Uint8ClampedArray;
    maskAlpha: Uint8Array;
    strokeBounds: Rect | null;
    lastPt: Point;
    docId: number;
  } | null>(null);
  const segmentPointsRef = useRef<SegmentPromptPoint[]>([]);
  const segmentPreviewPatchRef = useRef<MaskPatch | null>(null);
  const segmentEmbeddingVersionRef = useRef<number | null>(null);
  const previewCtxRef = useRef<PreviewAdjustmentContext | null>(null);
  const previewRafRef = useRef<number | null>(null);

  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveSeqRef = useRef<number>(0);
  const pendingAutosaveRef = useRef<boolean>(false);
  const deletedActiveProjectRef = useRef<boolean>(false);
  const deleteUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasUnsavedChangesRef = useRef<boolean>(false);
  const workspaceRef = useRef<WorkspaceTab>("restore");
  const showResultRef = useRef<boolean>(false);
  const imgInfoRef = useRef<string>("");
  const busyRef = useRef<boolean>(false);
  const batchRunningRef = useRef<boolean>(false);
  const handleDroppedFilesRef = useRef<(files: FileList | readonly File[] | null | undefined) => void>(() => {});
  const primaryMod = useMemo(() => getPrimaryModifierLabel(), []);

  const [workspace, setWorkspace] = useState<WorkspaceTab>("restore");
  const [stageDragOver, setStageDragOver] = useState(false);
  const [loadingSampleId, setLoadingSampleId] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [docVersion, setDocVersion] = useState(0);
  const [maskVersion, setMaskVersion] = useState(0);
  const [clearingSession, setClearingSession] = useState(false);
  const [confirmClearAllStorage, setConfirmClearAllStorage] = useState(false);
  const [deletedProjectUndo, setDeletedProjectUndo] = useState<{
    record: PersistedSession;
    wasActive: boolean;
    token: number;
  } | null>(null);
  const [pendingOpenGuard, setPendingOpenGuard] = useState<
    | { kind: "openImage"; file: File; label: string }
    | { kind: "openProject"; projectId: string; label: string }
    | null
  >(null);
  const [projectSummaries, setProjectSummaries] = useState<SessionSummary[]>([]);
  const [storageUsage, setStorageUsage] = useState<{ totalBytes: number; budgetBytes: number }>({
    totalBytes: 0,
    budgetBytes: DEFAULT_STORAGE_BUDGET_BYTES
  });
  const [showProjectsDrawer, setShowProjectsDrawer] = useState(false);
  const projectsToggleBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeProjectsDrawer = useCallback(() => {
    setShowProjectsDrawer(false);
    requestAnimationFrame(() => {
      projectsToggleBtnRef.current?.focus();
    });
  }, []);
  const [mobileToolbarMenuOpen, setMobileToolbarMenuOpen] = useState(false);
  const mobileToolbarMenuRef = useRef<HTMLDivElement>(null);
  const mobileToolbarTriggerRef = useRef<HTMLButtonElement>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projectBusyId, setProjectBusyId] = useState<string | null>(null);
  const [importingArchive, setImportingArchive] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SessionSaveStatus>("idle");

  // Batch workspace state (isolated from single-image refs)
  const [batchItems, setBatchItems] = useState<BatchQueueItem[]>([]);
  const [batchRecipe, setBatchRecipe] = useState<BatchRecipe>(() => loadActiveBatchRecipe());
  const [userBatchPresets, setUserBatchPresets] = useState<BatchPreset[]>(() => loadUserBatchPresets());
  const [activeBatchPresetId, setActiveBatchPresetId] = useState<string>("");
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchZipping, setBatchZipping] = useState(false);
  const [batchTelemetry, setBatchTelemetry] = useState<{
    progressPct: number;
    etaMs: number | null;
  } | null>(null);
  const allBatchPresets = useMemo(
    () => [...BUILTIN_BATCH_PRESETS, ...userBatchPresets],
    [userBatchPresets]
  );

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [canUndoEdit, setCanUndoEdit] = useState(false);
  const [canRedoEdit, setCanRedoEdit] = useState(false);
  const [undoEditLabel, setUndoEditLabel] = useState<string | null>(null);
  const [redoEditLabel, setRedoEditLabel] = useState<string | null>(null);
  const [hasCrop, setHasCrop] = useState(false);
  const [hasMask, setHasMask] = useState(false);
  const [cropMode, setCropMode] = useState(false);
  const [cropPanMode, setCropPanMode] = useState(false);
  const [isCoarsePointer, setIsCoarsePointer] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)").matches
      : false
  );

  const [fileName, setFileName] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [imgInfo, setImgInfo] = useState("");
  const [tool, setTool] = useState<Tool>("brush");
  const [retouchSettings, setRetouchSettings] = useState<Record<RetouchTool, RetouchToolSettings>>(DEFAULT_RETOUCH_SETTINGS);
  const [retouchSource, setRetouchSource] = useState<Point | null>(null);
  const [pickingRetouchSource, setPickingRetouchSource] = useState(false);
  const [altDown, setAltDown] = useState(false);
  const [brush, setBrush] = useState(32);
  const [hardness, setHardness] = useState(90);
  const [opacity, setOpacity] = useState(100);
  const [featherPx, setFeatherPx] = useState(4);
  const [tolerance, setTolerance] = useState(28);
  const [selectionMode, setSelectionMode] = useState<SelectionMode>("add");
  const [contiguous, setContiguous] = useState(true);
  const [morphRadius, setMorphRadius] = useState(2);
  const [segmentPromptMode, setSegmentPromptMode] = useState<"include" | "exclude">("include");
  const [segmentPoints, setSegmentPoints] = useState<SegmentPromptPoint[]>([]);
  const [segmentPreviewPatch, setSegmentPreviewPatch] = useState<MaskPatch | null>(null);
  const [segmentEmbeddingCached, setSegmentEmbeddingCached] = useState(false);
  const [showMask, setShowMask] = useState(true);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showAdvancedBrush, setShowAdvancedBrush] = useState(false);
  const [showMaskMore, setShowMaskMore] = useState(false);

  // Edit workspace states
  const [activeEditSection, setActiveEditSection] = useState<EditSection | null>("crop");
  const stageDragDepthRef = useRef(0);
  const [resizeW, setResizeW] = useState(0);
  const [resizeH, setResizeH] = useState(0);
  const [resizeWDraft, setResizeWDraft] = useState("0");
  const [resizeHDraft, setResizeHDraft] = useState("0");
  const lastEditedResizeAxisRef = useRef<"width" | "height" | null>(null);
  const [resizeLock, setResizeLock] = useState(true);
  const [resizeMode, setResizeMode] = useState<ResizeMode>("fit");
  const [straightenDeg, setStraightenDeg] = useState(0);
  const [adj, setAdj] = useState<AdjustmentValues>(DEFAULT_ADJUSTMENTS);
  const [colorTab, setColorTab] = useState<"basic" | "levels" | "curves" | "hsl">("basic");
  const [colorChannel, setColorChannel] = useState<ChannelKey>("rgb");
  const [adjMaskOnly, setAdjMaskOnly] = useState(false);
  const [pendingWorkspaceTab, setPendingWorkspaceTab] = useState<WorkspaceTab | null>(null);
  const [histogram, setHistogram] = useState<HistogramData | null>(null);
  const changedAdjCount = useMemo(() => countModifiedAdjustments(adj), [adj]);
  const hasUncommittedAdj = changedAdjCount > 0;
  const showEditColorChrome = activeEditSection === "color" || hasUncommittedAdj;
  const [editShowBefore, setEditShowBefore] = useState(false);
  const [eyedropperTarget, setEyedropperTarget] = useState<EyedropperTarget>(null);
  const [customPresets, setCustomPresets] = useState<ColorPreset[]>(() => loadCustomPresets());
  const [presetEditorMode, setPresetEditorMode] = useState<"save" | "rename" | null>(null);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const allPresets = useMemo(() => getAllPresets(customPresets), [customPresets]);
  const matchedPresetId = useMemo(() => findMatchingPresetId(adj, allPresets), [adj, allPresets]);
  const matchedCustomPreset = useMemo(
    () => customPresets.find(p => p.id === matchedPresetId) ?? null,
    [customPresets, matchedPresetId]
  );
  const [textActive, setTextActive] = useState(false);
  const [textInput, setTextInput] = useState("Type text here");
  const [textFont, setTextFont] = useState("Manrope");
  const [availableFonts, setAvailableFonts] = useState<string[]>(BASE_FONTS);
  const [textSize, setTextSize] = useState(48);
  const [textColor, setTextColor] = useState("#ffffff");
  const [textStroke, setTextStroke] = useState("#000000");
  const [textStrokeEnabled, setTextStrokeEnabled] = useState(true);
  const [textX, setTextX] = useState(50);
  const [textY, setTextY] = useState(50);
  const [canvasDisplayScale, setCanvasDisplayScale] = useState(1);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const textDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [framePad, setFramePad] = useState(24);
  const [frameRadius, setFrameRadius] = useState(0);
  const [frameColor, setFrameColor] = useState("#10131a");

  // Edit Annotate states
  const [annotateTool, setAnnotateTool] = useState<AnnotationTool>("arrow");
  const [annotateStrokeColor, setAnnotateStrokeColor] = useState("#70dfb9");
  const [annotateFillColor, setAnnotateFillColor] = useState("#70dfb9");
  const [annotateFillEnabled, setAnnotateFillEnabled] = useState(false);
  const [annotateStrokeWidth, setAnnotateStrokeWidth] = useState(4);
  const [annotateOpacity, setAnnotateOpacity] = useState(100);
  const [annotateItems, setAnnotateItems] = useState<AnnotationItem[]>([]);
  const annotateItemsRef = useRef<AnnotationItem[]>([]);
  const [annotateSelectedId, setAnnotateSelectedId] = useState<string | null>(null);
  const annotateSelectedIdRef = useRef<string | null>(null);
  const annotateHistoryRef = useRef<AnnotationItem[][]>([[]]);
  const annotateHistoryIdxRef = useRef(0);
  const [annotateCanUndo, setAnnotateCanUndo] = useState(false);
  const [annotateCanRedo, setAnnotateCanRedo] = useState(false);
  const [annotateCursor, setAnnotateCursor] = useState("crosshair");
  const annotateDragRef = useRef<
    | { mode: "create"; item: AnnotationItem; startPoint: Point }
    | { mode: "move"; id: string; startPoint: Point; origItem: AnnotationItem }
    | { mode: "resize"; id: string; handle: AnnotationHandle; origItem: AnnotationItem }
    | null
  >(null);

  // Edit Redact states
  const [redactTool, setRedactTool] = useState<RedactTool>("box");
  const [redactStyle, setRedactStyle] = useState<RedactStyle>("pixelate");
  const [redactStrength, setRedactStrength] = useState(18);
  const [redactBrushSize, setRedactBrushSize] = useState(32);
  const [redactRegions, setRedactRegions] = useState<RedactionRegion[]>([]);
  const redactRegionsRef = useRef<RedactionRegion[]>([]);
  const [redactSelectedId, setRedactSelectedId] = useState<string | null>(null);
  const redactSelectedIdRef = useRef<string | null>(null);
  const redactHistoryRef = useRef<RedactionRegion[][]>([[]]);
  const redactHistoryIdxRef = useRef(0);
  const [redactCanUndo, setRedactCanUndo] = useState(false);
  const [redactCanRedo, setRedactCanRedo] = useState(false);
  const [redactFacesSummary, setRedactFacesSummary] = useState<string | null>(null);
  const [redactCursor, setRedactCursor] = useState("crosshair");
  const redactDragRef = useRef<
    | { mode: "create"; region: RedactionRegion; startPoint: Point }
    | { mode: "move"; id: string; startPoint: Point; origRegion: RedactionRegion }
    | { mode: "resize"; id: string; handle: RedactionHandle; origRegion: RedactionRegion }
    | null
  >(null);

  // Expand / Outpaint workspace states
  const [expandLeft, setExpandLeft] = useState(0);
  const [expandRight, setExpandRight] = useState(0);
  const [expandTop, setExpandTop] = useState(0);
  const [expandBottom, setExpandBottom] = useState(0);
  const [anchorX, setAnchorX] = useState<0 | 1 | 2>(1);
  const [anchorY, setAnchorY] = useState<0 | 1 | 2>(1);
  const [expandBg, setExpandBg] = useState<ExpandBgMode>("edge");
  const [expandSolid, setExpandSolid] = useState("#000000");

  // Inference & Enhance states
  const [procRes, setProcRes] = useState<ProcRes>("2048");
  const [enhanceMode, setEnhanceMode] = useState<EnhanceMode>("sharpen");
  const [enhanceMaskOnly, setEnhanceMaskOnly] = useState(false);
  const [detailAmount, setDetailAmount] = useState(45);
  const [grainAmount, setGrainAmount] = useState(14);
  const [denoiseBlend, setDenoiseBlend] = useState(85);
  const [faceRestoreFidelity, setFaceRestoreFidelity] = useState(70);
  const [faceRestoreBlend, setFaceRestoreBlend] = useState(85);

  // Cutout workspace states
  const [cutoutBackdrop, setCutoutBackdrop] = useState<CutoutBackdropMode>("transparent");
  const [cutoutSolidColor, setCutoutSolidColor] = useState("#ffffff");
  const [cutoutGradientType, setCutoutGradientType] = useState<CutoutGradientType>("linear");
  const [cutoutGradientStart, setCutoutGradientStart] = useState("#fdf3e7");
  const [cutoutGradientEnd, setCutoutGradientEnd] = useState("#e0916d");
  const [cutoutGradientAngle, setCutoutGradientAngle] = useState(135);
  const [cutoutBlurRadius, setCutoutBlurRadius] = useState(14);
  const [cutoutBgName, setCutoutBgName] = useState("");
  const [cutoutBgVersion, setCutoutBgVersion] = useState(0);
  const [cutoutShadowEnabled, setCutoutShadowEnabled] = useState(false);
  const [cutoutShadowBlur, setCutoutShadowBlur] = useState(16);
  const [cutoutShadowOpacity, setCutoutShadowOpacity] = useState(35);
  const [cutoutShadowOffsetX, setCutoutShadowOffsetX] = useState(0);
  const [cutoutShadowOffsetY, setCutoutShadowOffsetY] = useState(12);
  const [cutoutMaskTarget, setCutoutMaskTarget] = useState<CutoutMaskTarget>("edit");
  const [cutoutFeather, setCutoutFeather] = useState(2);
  const [cutoutThreshold, setCutoutThreshold] = useState(50);
  const [cutoutBrushMode, setCutoutBrushMode] = useState<CutoutBrushMode>("keep");
  const [cutoutBrushSize, setCutoutBrushSize] = useState(24);
  const [cutoutActive, setCutoutActive] = useState(false);
  const [cutoutHasTouchup, setCutoutHasTouchup] = useState(false);
  const [canUndoCutout, setCanUndoCutout] = useState(false);
  const [canRedoCutout, setCanRedoCutout] = useState(false);

  const cutoutOptionsRef = useRef<CutoutCompositeOptions>({
    backdrop: { mode: "transparent" },
    shadow: { enabled: false, opacity: 35, blur: 16, offsetX: 0, offsetY: 12, color: "#000000" }
  });
  cutoutOptionsRef.current = {
    backdrop: {
      mode: cutoutBackdrop,
      solidColor: cutoutSolidColor,
      gradientType: cutoutGradientType,
      gradientStart: cutoutGradientStart,
      gradientEnd: cutoutGradientEnd,
      gradientAngle: cutoutGradientAngle,
      blurRadius: cutoutBlurRadius
    },
    shadow: {
      enabled: cutoutShadowEnabled,
      opacity: cutoutShadowOpacity,
      blur: cutoutShadowBlur,
      offsetX: cutoutShadowOffsetX,
      offsetY: cutoutShadowOffsetY,
      color: "#000000"
    }
  };

  const [webGpuSupported, setWebGpuSupported] = useState(false);
  const [engine, setEngine] = useState<Engine>("wasm");
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("Open an image to begin.");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [inferenceError, setInferenceError] = useState<InferenceErrorState | null>(null);
  const [modelCacheRefreshToken, setModelCacheRefreshToken] = useState(0);
  const [prefetchingModel, setPrefetchingModel] = useState(false);

  const [showResult, setShowResult] = useState(false);
  const [comparisonSource, setComparisonSource] = useState<ComparisonSource>(null);
  const [pendingSwitch, setPendingSwitch] = useState<{
    targetTab: WorkspaceTab;
    draft: ActiveWorkspaceDraft;
  } | null>(null);
  const [compareLayout, setCompareLayout] = useState<CompareLayout>("slider");
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [beforeUrl, setBeforeUrl] = useState("");
  const [afterUrl, setAfterUrl] = useState("");
  const [split, setSplit] = useState(50);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef<Point>(pan);
  panRef.current = pan;
  const [spaceDown, setSpaceDown] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [cropRect, setCropRect] = useState<Rect | null>(null);
  const [cropPreset, setCropPreset] = useState<CropAspectPreset | null>("free");
  const [cropRatioOverride, setCropRatioOverride] = useState<number | null>(null);
  const [showCropGrid, setShowCropGrid] = useState(true);
  const [cropCursor, setCropCursor] = useState<string>("crosshair");
  const [cropWInput, setCropWInput] = useState("");
  const [cropHInput, setCropHInput] = useState("");
  const showMaskRef = useRef(showMask);
  showMaskRef.current = showMask;
  const showCropGridRef = useRef(showCropGrid);
  showCropGridRef.current = showCropGrid;
  const toolRef = useRef<Tool>(tool);
  toolRef.current = tool;
  const cropRectRef = useRef<Rect | null>(null);
  cropRectRef.current = cropRect;
  const cropDragRef = useRef<
    | { mode: "move"; startPoint: Point; startRect: Rect }
    | { mode: "resize"; handle: CropHandle; startRect: Rect }
    | { mode: "create"; startPoint: Point; previousRect: Rect | null }
    | null
  >(null);

  const drawingRef = useRef(false);
  const panningRef = useRef(false);
  const panStartRef = useRef<Point>({ x: 0, y: 0 });
  const lastPtRef = useRef<Point | null>(null);
  const shapeStartRef = useRef<Point | null>(null);
  const lassoPtsRef = useRef<Point[]>([]);
  const slidingRef = useRef(false);
  const activeTouchPointersRef = useRef<Map<number, Point>>(new Map());
  const pinchStartRef = useRef<PinchStartState | null>(null);
  const pinchActiveRef = useRef(false);
  const suppressSingleTouchUntilAllUpRef = useRef(false);
  const strokeStartTimeRef = useRef(0);
  const strokeStartCropRectRef = useRef<Rect | null>(null);
  const activeDrawingPointerIdRef = useRef<number | null>(null);
  const cancelAccidentalStrokeRef = useRef<() => void>(() => {});
  const openImageRef = useRef<(file?: File) => void>(() => {});
  const copyActiveImageRef = useRef<(sourceLabel?: string) => Promise<void>>(async () => {});
  const applyCropRef = useRef<() => void>(() => {});
  const cancelCropRef = useRef<() => void>(() => {});
  const nudgeCropRef = useRef<(dx: number, dy: number) => void>(() => {});

  const syncHistoryFlags = useCallback(() => {
    setCanUndo(commandIdxRef.current > 0);
    setCanRedo(commandIdxRef.current < commandsRef.current.length);
    setCanUndoCutout(cutoutCommandIdxRef.current > 0);
    setCanRedoCutout(cutoutCommandIdxRef.current < cutoutCommandsRef.current.length);
    const canUndoDoc = docStateIdxRef.current > 0;
    const canRedoDoc = docStateIdxRef.current >= 0 && docStateIdxRef.current < docStatesRef.current.length - 1;
    setCanUndoEdit(canUndoDoc);
    setCanRedoEdit(canRedoDoc);
    setUndoEditLabel(canUndoDoc ? (docStatesRef.current[docStateIdxRef.current]?.op?.label ?? null) : null);
    setRedoEditLabel(canRedoDoc ? (docStatesRef.current[docStateIdxRef.current + 1]?.op?.label ?? null) : null);
  }, []);

  const resetCutoutHistory = useCallback(() => {
    cutoutCommandsRef.current = [];
    cutoutCommandIdxRef.current = 0;
    cutoutCheckpointCanvasRef.current = null;
    cutoutCheckpointHasTouchupRef.current = false;
    cutoutActiveStrokeRef.current = [];
    syncHistoryFlags();
  }, [syncHistoryFlags]);

  const revokePreviewUrls = useCallback(() => {
    if (previewUrlsRef.current.before) URL.revokeObjectURL(previewUrlsRef.current.before);
    if (previewUrlsRef.current.after) URL.revokeObjectURL(previewUrlsRef.current.after);
    previewUrlsRef.current = { before: "", after: "" };
  }, []);

  const cancelPreviewFrame = useCallback(() => {
    if (previewRafRef.current !== null) {
      cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
  }, []);

  const disposePreviewContext = useCallback(() => {
    cancelPreviewFrame();
    if (previewCtxRef.current) {
      previewCtxRef.current.dispose();
      previewCtxRef.current = null;
    }
  }, [cancelPreviewFrame]);

  const disposeCutoutPreviewContext = useCallback(() => {
    if (cutoutRafRef.current !== null) {
      cancelAnimationFrame(cutoutRafRef.current);
      cutoutRafRef.current = null;
    }
    if (cutoutPreviewCtxRef.current) {
      cutoutPreviewCtxRef.current.dispose();
      cutoutPreviewCtxRef.current = null;
    }
  }, []);

  const invalidateMaskProxy = useCallback(() => {
    previewCtxRef.current?.invalidateMask();
    setMaskVersion(v => v + 1);
  }, []);

  const getCommittedCanvas = useCallback((): HTMLCanvasElement | null => {
    return docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
  }, []);

  const clearEditPreviewCanvas = useCallback(() => {
    const preview = previewCanvas.current;
    if (!preview) return;
    const ctx = preview.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, preview.width, preview.height);
  }, []);

  const refreshProjectLibrary = useCallback(async () => {
    try {
      const snapshot = await listSessionSummaries();
      setProjectSummaries(snapshot.summaries);
      setStorageUsage({
        totalBytes: snapshot.totalBytes,
        budgetBytes: snapshot.budgetBytes
      });
    } catch {
      // Ignore refresh errors when IndexedDB is unavailable
    }
  }, []);

  const invalidateSourceImageCache = useCallback(() => {
    sourceImageVersionRef.current += 1;
    workerImageVersionRef.current = -1;
    segmentEmbeddingVersionRef.current = null;
    segmentPointsRef.current = [];
    segmentPreviewPatchRef.current = null;
    setSegmentEmbeddingCached(false);
    setSegmentPoints([]);
    setSegmentPreviewPatch(null);
    requestControllerRef.current?.postNotification({ type: "clearSegmentEmbedding" });
    if (maskWorkerRef.current) {
      maskWorkerRef.current.postMessage({ type: "clearSourceImage" });
    }
  }, []);

  const persistActiveSession = useCallback(async (seq: number) => {
    if (seq !== autosaveSeqRef.current) return;
    if (drawingRef.current) {
      autosaveTimerRef.current = setTimeout(() => {
        autosaveTimerRef.current = null;
        void persistActiveSession(seq);
      }, 400);
      return;
    }

    const doc = docRef.current;
    const states = docStatesRef.current;
    const stateIdx = docStateIdxRef.current;
    if (!doc || states.length === 0 || stateIdx < 0 || stateIdx >= states.length) {
      pendingAutosaveRef.current = false;
      return;
    }

    try {
      const persistedStates: PersistedEditState[] = [];
      for (const entry of states) {
        if (seq !== autosaveSeqRef.current) return;
        if (!entry.blob) {
          entry.blob = await canvasToBlob(entry.canvas, "image/png");
        }
        persistedStates.push({
          imageBlob: entry.blob,
          width: entry.canvas.width,
          height: entry.canvas.height,
          crop: entry.crop,
          op: entry.op
        });
      }

      const activeEntry = states[stateIdx];
      if (!activeEntry.thumbBlob) {
        activeEntry.thumbBlob = await createThumbnailBlob(activeEntry.canvas, 96);
      }

      const checkpointBlob = checkpointMaskRef.current
        ? await canvasToBlob(checkpointMaskRef.current, "image/png")
        : undefined;

      const resultBlob = resultCanvasRef.current
        ? await canvasToBlob(resultCanvasRef.current, "image/png")
        : undefined;

      if (seq !== autosaveSeqRef.current) return;

      const record: PersistedSession = {
        schemaVersion: SESSION_SCHEMA_VERSION,
        id: doc.id,
        savedAt: Date.now(),
        workspace: workspaceRef.current,
        document: {
          id: doc.id,
          original: {
            fileName: doc.original.fileName,
            width: doc.original.width,
            height: doc.original.height,
            format: doc.original.format
          },
          working: { ...doc.working },
          operations: [...doc.operations],
          mask: {
            commands: [...commandsRef.current],
            commandIdx: commandIdxRef.current,
            checkpointBlob
          }
        },
        editStates: persistedStates,
        editStateIdx: stateIdx,
        result:
          resultBlob && resultCanvasRef.current
            ? {
                blob: resultBlob,
                width: resultCanvasRef.current.width,
                height: resultCanvasRef.current.height,
                showResult: showResultRef.current
              }
            : undefined,
        thumbnailBlob: activeEntry.thumbBlob,
        imgInfo: imgInfoRef.current
      };

      const res = await saveSessionRecord(record);
      if (seq !== autosaveSeqRef.current) return;
      pendingAutosaveRef.current = false;

      if (res.ok) {
        setActiveProjectId(doc.id);
        setSaveStatus("saved");
        await refreshProjectLibrary();
        if (res.trimmedHistoryCount > 0) {
          setMessage(
            `Saved locally (trimmed ${res.trimmedHistoryCount} older edit snapshot${res.trimmedHistoryCount > 1 ? "s" : ""} to stay within browser storage budget).`
          );
        }
      } else {
        setSaveStatus(res.reason === "quota" ? "quota" : "unavailable");
        setMessage(res.message);
      }
    } catch {
      if (seq !== autosaveSeqRef.current) return;
      pendingAutosaveRef.current = false;
      setSaveStatus("unavailable");
      setMessage("Local autosave unavailable; continuing in memory only.");
    }
  }, [refreshProjectLibrary]);

  const flushActiveSession = useCallback(async () => {
    if (!docRef.current || docStatesRef.current.length === 0 || deletedActiveProjectRef.current) {
      return;
    }
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const seq = ++autosaveSeqRef.current;
    pendingAutosaveRef.current = true;
    await persistActiveSession(seq);
  }, [persistActiveSession]);

  const scheduleAutosave = useCallback(
    (debounceMs: number = 600) => {
      if (!docRef.current || docStatesRef.current.length === 0) return;
      deletedActiveProjectRef.current = false;
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const seq = ++autosaveSeqRef.current;
      pendingAutosaveRef.current = true;
      setSaveStatus("saving");
      autosaveTimerRef.current = setTimeout(() => {
        autosaveTimerRef.current = null;
        void persistActiveSession(seq);
      }, debounceMs);
    },
    [persistActiveSession]
  );

  const setMaskBounds = useCallback((next: Rect | null) => {
    maskBoundsRef.current = next;
    const active = Boolean(next);
    setHasMask(active);
    if (!active) {
      setAdjMaskOnly(false);
      setEnhanceMaskOnly(false);
    }
  }, []);
  const paintOverlay = useCallback(
    (dirty?: Rect | null, preview?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
      const mask = maskCanvas.current;
      const overlay = overlayCanvas.current;
      if (!mask || !overlay) return;
      const ctx = overlay.getContext("2d");
      const mctx = mask.getContext("2d", { willReadFrequently: true });
      if (!ctx || !mctx) return;

      const { width, height } = mask;
      const region = dirty ? clampRect(dirty, width, height) : { x: 0, y: 0, w: width, h: height };
      if (region) {
        if (!showMaskRef.current || !maskBoundsRef.current) {
          ctx.clearRect(region.x, region.y, region.w, region.h);
        } else {
          const src = mctx.getImageData(region.x, region.y, region.w, region.h);
          const out = ctx.createImageData(region.w, region.h);
          for (let i = 0; i < src.data.length; i += 4) {
            const strength = 255 - src.data[i];
            if (strength > 2) {
              out.data[i] = 255;
              out.data[i + 1] = 65;
              out.data[i + 2] = 75;
              out.data[i + 3] = Math.round((strength / 255) * 125);
            }
          }
          ctx.putImageData(out, region.x, region.y);
        }
      }
      if (preview) preview(ctx, width, height);
    },
    []
  );

  const recomputeBoundsFromMask = useCallback((searchRect?: Rect | null): Rect | null => {
    const mask = maskCanvas.current;
    if (!mask) return null;
    const mctx = mask.getContext("2d", { willReadFrequently: true })!;
    const next = scanMaskBoundsFromCanvas(mctx, mask.width, mask.height, searchRect);
    setMaskBounds(next);
    return next;
  }, [setMaskBounds]);

  const replayMask = useCallback(
    (count: number) => {
      const mask = maskCanvas.current;
      if (!mask) return;
      const mctx = mask.getContext("2d", { willReadFrequently: true })!;
      const cmds = commandsRef.current.slice(0, count);
      const nextBounds = replayMaskCommands(mctx, mask.width, mask.height, cmds, {
        checkpointMask: checkpointMaskRef.current,
        checkpointBounds: checkpointBoundsRef.current
      });
      setMaskBounds(nextBounds);
      invalidateMaskProxy();
      paintOverlay(null);
    },
    [invalidateMaskProxy, paintOverlay, setMaskBounds]
  );

  const pushCommand = useCallback(
    (cmd: MaskCommand) => {
      const next = commandsRef.current.slice(0, commandIdxRef.current);
      next.push(cmd);
      if (next.length > MAX_COMMANDS && maskCanvas.current) {
        const overflow = next.shift()!;
        const w = maskCanvas.current.width;
        const h = maskCanvas.current.height;
        if (!checkpointMaskRef.current || checkpointMaskRef.current.width !== w || checkpointMaskRef.current.height !== h) {
          const cp = document.createElement("canvas");
          cp.width = w;
          cp.height = h;
          const cpCtx = cp.getContext("2d", { willReadFrequently: true })!;
          cpCtx.fillStyle = "white";
          cpCtx.fillRect(0, 0, cp.width, cp.height);
          checkpointMaskRef.current = cp;
          checkpointBoundsRef.current = null;
        }
        const cpCtx = checkpointMaskRef.current.getContext("2d", { willReadFrequently: true })!;
        const prevState =
          checkpointBoundsRef.current !== undefined
            ? { bounds: checkpointBoundsRef.current, known: true, needsRescan: false }
            : { bounds: null, known: false, needsRescan: true };
        const nextState = stepMaskCommand(cpCtx, overflow, w, h, prevState);
        if (!nextState.known) {
          checkpointBoundsRef.current = scanMaskBoundsFromCanvas(cpCtx, w, h);
        } else if (nextState.needsRescan) {
          checkpointBoundsRef.current = scanMaskBoundsFromCanvas(cpCtx, w, h, nextState.bounds);
        } else {
          checkpointBoundsRef.current = nextState.bounds;
        }
      }
      commandsRef.current = next;
      commandIdxRef.current = next.length;
      if (docRef.current) docRef.current.mask.commands = next;
      invalidateMaskProxy();
      syncHistoryFlags();
      scheduleAutosave(650);
    },
    [invalidateMaskProxy, scheduleAutosave, syncHistoryFlags]
  );

  const clearActiveSeed = useCallback(() => {
    maskReqIdRef.current += 1;
    lastSeedRef.current = null;
    preSeedMaskRef.current = null;
    pendingToleranceRef.current = null;
    toleranceInFlightRef.current = false;
    toleranceInFlightReqIdRef.current = 0;
    if (toleranceRafRef.current !== null) {
      cancelAnimationFrame(toleranceRafRef.current);
      toleranceRafRef.current = null;
    }
  }, []);

  const clearSegmentDraft = useCallback(() => {
    segmentPointsRef.current = [];
    segmentPreviewPatchRef.current = null;
    setSegmentPoints([]);
    setSegmentPreviewPatch(null);
    paintOverlay(null);
  }, [paintOverlay]);

  const undo = useCallback(() => {
    if (busy || commandIdxRef.current <= 0) return;
    clearActiveSeed();
    commandIdxRef.current -= 1;
    replayMask(commandIdxRef.current);
    syncHistoryFlags();
    scheduleAutosave(400);
    setMessage("Undid mask step.");
  }, [busy, clearActiveSeed, replayMask, scheduleAutosave, syncHistoryFlags]);

  const redo = useCallback(() => {
    if (busy || commandIdxRef.current >= commandsRef.current.length) return;
    clearActiveSeed();
    commandIdxRef.current += 1;
    replayMask(commandIdxRef.current);
    syncHistoryFlags();
    scheduleAutosave(400);
    setMessage("Redid mask step.");
  }, [busy, clearActiveSeed, replayMask, scheduleAutosave, syncHistoryFlags]);

  const saveActiveMaskHistory = useCallback(() => {
    const current = docStatesRef.current[docStateIdxRef.current];
    if (!current) return;
    current.maskHistory = {
      commands: [...commandsRef.current],
      commandIdx: Math.max(0, Math.min(commandIdxRef.current, commandsRef.current.length)),
      checkpointMask: checkpointMaskRef.current
    };
  }, []);

  const loadWorkingCanvas = useCallback(
    (
      source: HTMLCanvasElement,
      crop?: Rect,
      customMask?: HTMLCanvasElement,
      options?: {
        preserveComparison?: boolean;
        preserveViewport?: boolean;
        maskHistory?: {
          commands: MaskCommand[];
          commandIdx: number;
          checkpointMask: HTMLCanvasElement | null;
        };
      }
    ) => {
      const base = imageCanvas.current;
      const preview = previewCanvas.current;
      const mask = maskCanvas.current;
      const overlay = overlayCanvas.current;
      if (!base || !mask || !overlay) return;

      const preserveViewport = shouldPreserveViewportOnLoad(
        options?.preserveViewport,
        base.width,
        base.height,
        source.width,
        source.height
      );

      const prevBaseW = base.width;
      const prevBaseH = base.height;
      base.width = mask.width = overlay.width = source.width;
      base.height = mask.height = overlay.height = source.height;
      if (prevBaseW !== source.width || prevBaseH !== source.height) {
        retouchSourceRef.current = null;
        retouchAlignedOffsetRef.current = null;
        retouchHoverPtRef.current = null;
        setRetouchSource(null);
        setPickingRetouchSource(false);
      }
      if (preview) {
        preview.width = source.width;
        preview.height = source.height;
        preview.getContext("2d")?.clearRect(0, 0, source.width, source.height);
      }
      base.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0);
      invalidateSourceImageCache();

      const mctx = mask.getContext("2d", { willReadFrequently: true })!;
      const savedMaskHistory = options?.maskHistory;
      if (savedMaskHistory) {
        const validCheckpoint =
          savedMaskHistory.checkpointMask &&
          savedMaskHistory.checkpointMask.width === source.width &&
          savedMaskHistory.checkpointMask.height === source.height
            ? savedMaskHistory.checkpointMask
            : null;
        checkpointMaskRef.current = validCheckpoint;
        clearActiveSeed();
        commandsRef.current = [...savedMaskHistory.commands];
        commandIdxRef.current = Math.max(
          0,
          Math.min(savedMaskHistory.commandIdx, commandsRef.current.length)
        );
        if (docRef.current) {
          docRef.current.mask.commands = commandsRef.current;
        }
        if (validCheckpoint) {
          mctx.drawImage(validCheckpoint, 0, 0);
        } else {
          mctx.fillStyle = "white";
          mctx.fillRect(0, 0, source.width, source.height);
        }
        const cmds = commandsRef.current.slice(0, commandIdxRef.current);
        for (const cmd of cmds) {
          drawCommand(mctx, cmd, source.width, source.height);
        }
        recomputeBoundsFromMask();
      } else {
        if (customMask && customMask.width === source.width && customMask.height === source.height) {
          mctx.drawImage(customMask, 0, 0);
          recomputeBoundsFromMask();
        } else {
          mctx.fillStyle = "white";
          mctx.fillRect(0, 0, source.width, source.height);
          setMaskBounds(null);
        }

        checkpointMaskRef.current = null;
        checkpointBoundsRef.current = null;
        clearActiveSeed();
        commandsRef.current = [];
        commandIdxRef.current = 0;
        if (docRef.current) {
          docRef.current.mask.commands = [];
        }
      }
      cancelPreviewFrame();
      invalidateMaskProxy();
      setDocVersion(v => v + 1);
      disposeCutoutPreviewContext();
      cutoutSourceCanvasRef.current = null;
      cutoutSourceRgbaRef.current = null;
      cutoutRawAlphaRef.current = null;
      cutoutTouchupCanvasRef.current = null;
      cutoutPreviewCanvasRef.current = null;
      cutoutHasTouchupRef.current = false;
      cutoutFullResDirtyRef.current = false;
      cutoutBlurCacheRef.current = null;
      resetCutoutHistory();
      setCutoutActive(false);
      setCutoutHasTouchup(false);
      paintOverlay(null);
      if (!options?.preserveComparison) {
        showResultRef.current = false;
        setShowResult(false);
        setComparisonSource(null);
        setDimensions(`${source.width.toLocaleString()} × ${source.height.toLocaleString()}`);
      }
      setHoldingOriginal(false);
      setCropRect(null);
      setCropMode(false);
      cropDragRef.current = null;
      setCropPreset("free");
      setCropRatioOverride(null);
      setCropCursor("crosshair");
      setCropWInput("");
      setCropHInput("");
      annotateItemsRef.current = [];
      setAnnotateItems([]);
      annotateSelectedIdRef.current = null;
      setAnnotateSelectedId(null);
      annotateHistoryRef.current = [[]];
      annotateHistoryIdxRef.current = 0;
      setAnnotateCanUndo(false);
      setAnnotateCanRedo(false);
      annotateDragRef.current = null;
      redactRegionsRef.current = [];
      setRedactRegions([]);
      redactSelectedIdRef.current = null;
      setRedactSelectedId(null);
      redactHistoryRef.current = [[]];
      redactHistoryIdxRef.current = 0;
      setRedactCanUndo(false);
      setRedactCanRedo(false);
      setRedactFacesSummary(null);
      redactDragRef.current = null;
      if (!preserveViewport) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
      setHasCrop(Boolean(crop));
      setResizeW(source.width);
      setResizeH(source.height);
      setResizeWDraft(String(source.width));
      setResizeHDraft(String(source.height));
      lastEditedResizeAxisRef.current = null;
      setDimensions(`${source.width.toLocaleString()} × ${source.height.toLocaleString()}`);
      if (docRef.current) {
        docRef.current.working = { width: source.width, height: source.height, crop };
      }
      syncHistoryFlags();
    },
    [cancelPreviewFrame, clearActiveSeed, disposeCutoutPreviewContext, invalidateMaskProxy, invalidateSourceImageCache, paintOverlay, recomputeBoundsFromMask, resetCutoutHistory, setMaskBounds, syncHistoryFlags]
  );

  const pushDocumentState = useCallback(
    (
      source: HTMLCanvasElement,
      op?: EditOperation,
      crop?: Rect,
      customMask?: HTMLCanvasElement,
      options?: { preserveViewport?: boolean }
    ) => {
      saveActiveMaskHistory();
      const snap = document.createElement("canvas");
      snap.width = source.width;
      snap.height = source.height;
      snap.getContext("2d")!.drawImage(source, 0, 0);

      const next = docStatesRef.current.slice(0, docStateIdxRef.current + 1);
      next.push({ canvas: snap, crop, op });
      if (next.length > 15) next.shift();
      docStatesRef.current = next;
      docStateIdxRef.current = next.length - 1;
      if (docRef.current && op) {
        docRef.current.operations = next.map(s => s.op).filter((x): x is EditOperation => Boolean(x));
      }
      loadWorkingCanvas(snap, crop, customMask, options);
      scheduleAutosave(250);
    },
    [loadWorkingCanvas, saveActiveMaskHistory, scheduleAutosave]
  );

  const undoEdit = useCallback(() => {
    if (busy || docStateIdxRef.current <= 0) return;
    saveActiveMaskHistory();
    docStateIdxRef.current -= 1;
    const state = docStatesRef.current[docStateIdxRef.current];
    loadWorkingCanvas(state.canvas, state.crop, undefined, {
      preserveViewport: true,
      maskHistory: state.maskHistory
    });
    scheduleAutosave(250);
    setMessage(`Reverted to ${state.op?.label ?? "original image"}.`);
  }, [busy, loadWorkingCanvas, saveActiveMaskHistory, scheduleAutosave]);

  const redoEdit = useCallback(() => {
    if (busy || docStateIdxRef.current >= docStatesRef.current.length - 1) return;
    saveActiveMaskHistory();
    docStateIdxRef.current += 1;
    const state = docStatesRef.current[docStateIdxRef.current];
    loadWorkingCanvas(state.canvas, state.crop, undefined, {
      preserveViewport: true,
      maskHistory: state.maskHistory
    });
    scheduleAutosave(250);
    setMessage(`Reapplied ${state.op?.label ?? "edit"}.`);
  }, [busy, loadWorkingCanvas, saveActiveMaskHistory, scheduleAutosave]);

  useEffect(() => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    if (!gpu) return;
    gpu.requestAdapter()
      .then(adapter => {
        if (adapter) {
          setWebGpuSupported(true);
          setEngine("webgpu");
        }
      })
      .catch(() => {});
  }, []);

  // Build and cache a viewport-capped preview proxy when Edit workspace is active or document changes
  useEffect(() => {
    if (workspace !== "edit" || showResult || !fileName) {
      disposePreviewContext();
      clearEditPreviewCanvas();
      setHistogram(null);
      setEditShowBefore(false);
      return;
    }
    const state = docStatesRef.current[docStateIdxRef.current];
    const stage = stageRef.current;
    if (state) {
      const { width, height } = computePreviewProxyDimensions(
        state.canvas.width,
        state.canvas.height,
        stage?.clientWidth,
        stage?.clientHeight,
        window.devicePixelRatio || 1
      );
      if (!previewCtxRef.current) {
        previewCtxRef.current = createPreviewAdjustmentContext();
      }
      previewCtxRef.current.syncSource(state.canvas, width, height);
    }
    return () => {
      disposePreviewContext();
      clearEditPreviewCanvas();
    };
  }, [workspace, showResult, fileName, docVersion, disposePreviewContext, clearEditPreviewCanvas]);

  // Live preview of ALL Edit adjustments on a dedicated non-destructive preview canvas layer
  useEffect(() => {
    if (workspace !== "edit" || showResult || !fileName) {
      cancelPreviewFrame();
      clearEditPreviewCanvas();
      return;
    }
    const state = docStatesRef.current[docStateIdxRef.current];
    const previewEl = previewCanvas.current;
    if (!state || !previewEl) return;

    cancelPreviewFrame();

    if (isDefaultAdj(adj) || editShowBefore) {
      clearEditPreviewCanvas();
      const stage = stageRef.current;
      const { width, height } = computePreviewProxyDimensions(
        state.canvas.width,
        state.canvas.height,
        stage?.clientWidth,
        stage?.clientHeight,
        window.devicePixelRatio || 1
      );
      if (!previewCtxRef.current) {
        previewCtxRef.current = createPreviewAdjustmentContext();
      }
      previewCtxRef.current.syncSource(state.canvas, width, height);
      const baseBuf = previewCtxRef.current.baseBuffer;
      setHistogram(baseBuf ? computeHistogram(baseBuf) : null);
      return;
    }
    previewRafRef.current = requestAnimationFrame(() => {
      previewRafRef.current = null;
      const currentState = docStatesRef.current[docStateIdxRef.current];
      const currentPreview = previewCanvas.current;
      if (!currentState || !currentPreview) return;

      const stage = stageRef.current;
      const { width, height } = computePreviewProxyDimensions(
        currentState.canvas.width,
        currentState.canvas.height,
        stage?.clientWidth,
        stage?.clientHeight,
        window.devicePixelRatio || 1
      );
      if (!previewCtxRef.current) {
        previewCtxRef.current = createPreviewAdjustmentContext();
      }
      previewCtxRef.current.syncSource(currentState.canvas, width, height);
      const preview = previewCtxRef.current.render(
        adj,
        adjMaskOnly && maskBoundsRef.current ? maskCanvas.current : null
      );
      if (!preview) return;

      const outBuf = previewCtxRef.current.outputBuffer;
      if (outBuf) {
        setHistogram(computeHistogram(outBuf));
      }

      if (currentPreview.width !== currentState.canvas.width || currentPreview.height !== currentState.canvas.height) {
        currentPreview.width = currentState.canvas.width;
        currentPreview.height = currentState.canvas.height;
      }
      const pCtx = currentPreview.getContext("2d", { willReadFrequently: true })!;
      pCtx.imageSmoothingEnabled = true;
      pCtx.imageSmoothingQuality = "high";
      pCtx.clearRect(0, 0, currentPreview.width, currentPreview.height);
      pCtx.drawImage(
        preview,
        0,
        0,
        preview.width,
        preview.height,
        0,
        0,
        currentPreview.width,
        currentPreview.height
      );
    });

    return () => {
      cancelPreviewFrame();
    };
  }, [adj, adjMaskOnly, editShowBefore, workspace, showResult, fileName, docVersion, maskVersion, cancelPreviewFrame, clearEditPreviewCanvas]);

  const clearCutoutState = useCallback(
    (restoreBase: boolean, preserveResult = false) => {
      disposeCutoutPreviewContext();
      cutoutSourceCanvasRef.current = null;
      cutoutSourceRgbaRef.current = null;
      cutoutRawAlphaRef.current = null;
      cutoutTouchupCanvasRef.current = null;
      cutoutPreviewCanvasRef.current = null;
      cutoutHasTouchupRef.current = false;
      cutoutFullResDirtyRef.current = false;
      cutoutBlurCacheRef.current = null;
      cutoutLastPtRef.current = null;
      resetCutoutHistory();
      setCutoutActive(false);
      setCutoutHasTouchup(false);
      if (restoreBase) {
        const state = docStatesRef.current[docStateIdxRef.current];
        const base = imageCanvas.current;
        if (state && base) {
          base.width = state.canvas.width;
          base.height = state.canvas.height;
          const ctx = base.getContext("2d", { willReadFrequently: true })!;
          ctx.clearRect(0, 0, base.width, base.height);
          ctx.drawImage(state.canvas, 0, 0);
          invalidateSourceImageCache();
        }
        if (!preserveResult) {
          resultCanvasRef.current = null;
        }
      }
    },
    [disposeCutoutPreviewContext, invalidateSourceImageCache, resetCutoutHistory]
  );

  const renderCutoutPreview = useCallback((featherVal: number, thresholdVal: number) => {
    const rawAlpha = cutoutRawAlphaRef.current;
    const srcCanvas = cutoutSourceCanvasRef.current;
    const base = imageCanvas.current;
    if (!rawAlpha || !srcCanvas || !base) return;

    cutoutFullResDirtyRef.current = true;

    const stage = stageRef.current;
    const { width, height } = computePreviewProxyDimensions(
      srcCanvas.width,
      srcCanvas.height,
      stage?.clientWidth,
      stage?.clientHeight,
      window.devicePixelRatio || 1
    );

    if (!cutoutPreviewCtxRef.current) {
      cutoutPreviewCtxRef.current = createCutoutPreviewContext();
    }
    cutoutPreviewCtxRef.current.syncSource(srcCanvas, rawAlpha, width, height);
    const preview = cutoutPreviewCtxRef.current.render(
      featherVal,
      thresholdVal,
      cutoutHasTouchupRef.current ? cutoutTouchupCanvasRef.current : null,
      cutoutOptionsRef.current,
      cutoutBgSourceRef.current
    );
    if (!preview) return;

    const baseCtx = base.getContext("2d", { willReadFrequently: true })!;
    baseCtx.imageSmoothingEnabled = true;
    baseCtx.imageSmoothingQuality = "high";
    baseCtx.clearRect(0, 0, base.width, base.height);
    baseCtx.drawImage(
      preview,
      0,
      0,
      preview.width,
      preview.height,
      0,
      0,
      base.width,
      base.height
    );
  }, []);

  const replayCutoutTouchup = useCallback(
    (count: number) => {
      const tCanvas = cutoutTouchupCanvasRef.current;
      if (!tCanvas) return;
      const ctx = tCanvas.getContext("2d", { willReadFrequently: true })!;
      ctx.clearRect(0, 0, tCanvas.width, tCanvas.height);

      let hasTouchup = false;
      const cp = cutoutCheckpointCanvasRef.current;
      if (cp && cp.width === tCanvas.width && cp.height === tCanvas.height) {
        ctx.drawImage(cp, 0, 0);
        hasTouchup = cutoutCheckpointHasTouchupRef.current;
      }

      const cmds = cutoutCommandsRef.current.slice(0, count);
      for (const cmd of cmds) {
        drawCutoutCommand(ctx, cmd, tCanvas.width, tCanvas.height);
        hasTouchup = cmd.kind === "stroke";
      }

      cutoutHasTouchupRef.current = hasTouchup;
      cutoutFullResDirtyRef.current = true;
      cutoutPreviewCtxRef.current?.invalidateTouchup();
      setCutoutHasTouchup(hasTouchup);
      if (cutoutRafRef.current !== null) {
        cancelAnimationFrame(cutoutRafRef.current);
        cutoutRafRef.current = null;
      }
      renderCutoutPreview(cutoutFeather, cutoutThreshold);
    },
    [cutoutFeather, cutoutThreshold, renderCutoutPreview]
  );

  const pushCutoutCommand = useCallback(
    (cmd: CutoutTouchupCommand) => {
      const next = cutoutCommandsRef.current.slice(0, cutoutCommandIdxRef.current);
      next.push(cmd);
      const tCanvas = cutoutTouchupCanvasRef.current;
      if (next.length > MAX_CUTOUT_COMMANDS && tCanvas) {
        const overflow = next.shift()!;
        if (
          !cutoutCheckpointCanvasRef.current ||
          cutoutCheckpointCanvasRef.current.width !== tCanvas.width ||
          cutoutCheckpointCanvasRef.current.height !== tCanvas.height
        ) {
          const cp = document.createElement("canvas");
          cp.width = tCanvas.width;
          cp.height = tCanvas.height;
          cutoutCheckpointCanvasRef.current = cp;
          cutoutCheckpointHasTouchupRef.current = false;
        }
        drawCutoutCommand(
          cutoutCheckpointCanvasRef.current.getContext("2d", { willReadFrequently: true })!,
          overflow,
          tCanvas.width,
          tCanvas.height
        );
        cutoutCheckpointHasTouchupRef.current = overflow.kind === "stroke";
      }
      cutoutCommandsRef.current = next;
      cutoutCommandIdxRef.current = next.length;
      syncHistoryFlags();
    },
    [syncHistoryFlags]
  );

  const undoCutoutTouchup = useCallback(() => {
    if (busy || !cutoutActive || cutoutCommandIdxRef.current <= 0) return;
    cutoutCommandIdxRef.current -= 1;
    replayCutoutTouchup(cutoutCommandIdxRef.current);
    syncHistoryFlags();
    setMessage("Undid cutout touch-up stroke.");
  }, [busy, cutoutActive, replayCutoutTouchup, syncHistoryFlags]);

  const redoCutoutTouchup = useCallback(() => {
    if (busy || !cutoutActive || cutoutCommandIdxRef.current >= cutoutCommandsRef.current.length) return;
    cutoutCommandIdxRef.current += 1;
    replayCutoutTouchup(cutoutCommandIdxRef.current);
    syncHistoryFlags();
    setMessage("Redid cutout touch-up stroke.");
  }, [busy, cutoutActive, replayCutoutTouchup, syncHistoryFlags]);

  const materializeFullResCutout = useCallback((featherVal: number, thresholdVal: number): HTMLCanvasElement | null => {
    if (!cutoutFullResDirtyRef.current && cutoutPreviewCanvasRef.current) {
      return cutoutPreviewCanvasRef.current;
    }
    const srcRgba = cutoutSourceRgbaRef.current;
    const rawAlpha = cutoutRawAlphaRef.current;
    const srcCanvas = cutoutSourceCanvasRef.current;
    if (!srcRgba || !rawAlpha || !srcCanvas) return null;

    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const touchupCanvas = cutoutHasTouchupRef.current ? cutoutTouchupCanvasRef.current : null;
    const touchupRgba = touchupCanvas
      ? touchupCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data
      : undefined;

    const refinedMatte = refineAlphaMatte(rawAlpha, w, h, thresholdVal, featherVal, touchupRgba);
    const currentOptions = cutoutOptionsRef.current;
    let backgroundRgba: Uint8ClampedArray | undefined;

    if (currentOptions.backdrop.mode === "blur") {
      const blurRadius = currentOptions.backdrop.blurRadius ?? 14;
      const cached = cutoutBlurCacheRef.current;
      if (cached && cached.source === srcRgba && cached.radius === blurRadius) {
        backgroundRgba = cached.rgba;
      } else {
        backgroundRgba = blurRgba(srcRgba, w, h, blurRadius);
        cutoutBlurCacheRef.current = { source: srcRgba, radius: blurRadius, rgba: backgroundRgba };
      }
    } else if (currentOptions.backdrop.mode === "image" && cutoutBgSourceRef.current) {
      const bgSrc = cutoutBgSourceRef.current;
      const cached = cutoutBgScaledRef.current;
      if (cached && cached.source === bgSrc && cached.w === w && cached.h === h) {
        backgroundRgba = cached.rgba;
      } else {
        const scaled = document.createElement("canvas");
        scaled.width = w;
        scaled.height = h;
        const sctx = scaled.getContext("2d", { willReadFrequently: true })!;
        // Cover-fit uploaded background image to working canvas dimensions
        const scale = Math.max(w / Math.max(1, bgSrc.width), h / Math.max(1, bgSrc.height));
        const drawW = bgSrc.width * scale;
        const drawH = bgSrc.height * scale;
        const dx = (w - drawW) / 2;
        const dy = (h - drawH) / 2;
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = "high";
        sctx.drawImage(bgSrc, dx, dy, drawW, drawH);
        backgroundRgba = new Uint8ClampedArray(sctx.getImageData(0, 0, w, h).data);
        cutoutBgScaledRef.current = { source: bgSrc, w, h, rgba: backgroundRgba };
      }
    }

    const outRgba = compositeCutoutRgba(srcRgba, refinedMatte, w, h, {
      backdrop: { ...currentOptions.backdrop, backgroundRgba },
      shadow: currentOptions.shadow
    });
    const imgData = new ImageData(new Uint8ClampedArray(outRgba), w, h);

    if (!cutoutPreviewCanvasRef.current || cutoutPreviewCanvasRef.current.width !== w || cutoutPreviewCanvasRef.current.height !== h) {
      const preview = document.createElement("canvas");
      preview.width = w;
      preview.height = h;
      cutoutPreviewCanvasRef.current = preview;
    }
    cutoutPreviewCanvasRef.current.getContext("2d", { willReadFrequently: true })!.putImageData(imgData, 0, 0);
    resultCanvasRef.current = cutoutPreviewCanvasRef.current;
    cutoutFullResDirtyRef.current = false;
    return cutoutPreviewCanvasRef.current;
  }, []);

  // Live update Cutout compositor preview on backdrop, drop shadow, or edge refinement changes
  useEffect(() => {
    if (workspace !== "cutout" || !cutoutActive) return;
    cutoutFullResDirtyRef.current = true;
    if (cutoutRafRef.current !== null) {
      cancelAnimationFrame(cutoutRafRef.current);
      cutoutRafRef.current = null;
    }
    let cancelled = false;
    cutoutRafRef.current = requestAnimationFrame(() => {
      cutoutRafRef.current = null;
      renderCutoutPreview(cutoutFeather, cutoutThreshold);
      if (showResult) {
        const fullRes = materializeFullResCutout(cutoutFeather, cutoutThreshold);
        if (fullRes) {
          canvasToObjectUrl(fullRes)
            .then(url => {
              if (cancelled) {
                URL.revokeObjectURL(url);
                return;
              }
              if (previewUrlsRef.current.after) URL.revokeObjectURL(previewUrlsRef.current.after);
              previewUrlsRef.current.after = url;
              setAfterUrl(url);
            })
            .catch(() => {});
        }
      }
    });
    return () => {
      cancelled = true;
      if (cutoutRafRef.current !== null) {
        cancelAnimationFrame(cutoutRafRef.current);
        cutoutRafRef.current = null;
      }
    };
  }, [
    cutoutFeather,
    cutoutThreshold,
    cutoutBackdrop,
    cutoutSolidColor,
    cutoutGradientType,
    cutoutGradientStart,
    cutoutGradientEnd,
    cutoutGradientAngle,
    cutoutBlurRadius,
    cutoutBgVersion,
    cutoutShadowEnabled,
    cutoutShadowBlur,
    cutoutShadowOpacity,
    cutoutShadowOffsetX,
    cutoutShadowOffsetY,
    workspace,
    cutoutActive,
    showResult,
    renderCutoutPreview,
    materializeFullResCutout
  ]);

  useEffect(() => {
    busyRef.current = busy;
    batchRunningRef.current = batchRunning;
    batchItemsRef.current = batchItems;
  }, [busy, batchRunning, batchItems]);

  useEffect(() => {
    const hasDraggedFiles = (dt: DataTransfer | null): boolean => {
      if (!dt) return false;
      if (dt.files && dt.files.length > 0) return true;
      return Array.from(dt.types || []).includes("Files");
    };

    const onWindowDragOver = (e: DragEvent) => {
      if (!hasDraggedFiles(e.dataTransfer)) return;
      e.preventDefault();
    };

    const onWindowDrop = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      if (!hasDraggedFiles(e.dataTransfer)) return;
      e.preventDefault();
      stageDragDepthRef.current = 0;
      setStageDragOver(false);
      handleDroppedFilesRef.current(e.dataTransfer?.files);
    };

    window.addEventListener("dragover", onWindowDragOver);
    window.addEventListener("drop", onWindowDrop);
    return () => {
      window.removeEventListener("dragover", onWindowDragOver);
      window.removeEventListener("drop", onWindowDrop);
    };
  }, []);

  useEffect(() => {
    if (!fileName) return;
    const activeCrop = cropRectRef.current;
    if (cropMode && activeCrop) {
      renderCropOverlay(activeCrop);
    } else {
      paintOverlay(null);
    }
  }, [showMask, fileName, paintOverlay, cropMode, showCropGrid, zoom]);

  useEffect(() => {
    let cancelled = false;
    migrateLegacyActiveSession()
      .then(() => listSessionSummaries())
      .then(snapshot => {
        if (!cancelled) {
          setProjectSummaries(snapshot.summaries);
          setStorageUsage({
            totalBytes: snapshot.totalBytes,
            budgetBytes: snapshot.budgetBytes
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (saveStatus !== "quota" && saveStatus !== "unavailable") {
      setConfirmClearAllStorage(false);
    }
  }, [saveStatus]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (busyRef.current || pendingAutosaveRef.current || hasUnsavedChangesRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  useEffect(() => {
    return () => {
      disposePreviewContext();
      disposeCutoutPreviewContext();
      if (cutoutRafRef.current !== null) cancelAnimationFrame(cutoutRafRef.current);
      if (toleranceRafRef.current !== null) {
        cancelAnimationFrame(toleranceRafRef.current);
        toleranceRafRef.current = null;
      }
      pendingToleranceRef.current = null;
      toleranceInFlightRef.current = false;
      toleranceInFlightReqIdRef.current = 0;
      workerImageVersionRef.current = -1;
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      if (deleteUndoTimerRef.current) {
        clearTimeout(deleteUndoTimerRef.current);
        deleteUndoTimerRef.current = null;
      }
      batchAbortRef.current?.abort();
      requestControllerRef.current?.dispose();
      requestControllerRef.current = null;
      maskWorkerRef.current?.terminate();
      revokePreviewUrls();
      for (const item of batchItemsRef.current) {
        if (item.thumbnailUrl) URL.revokeObjectURL(item.thumbnailUrl);
        if (item.outputThumbnailUrl) URL.revokeObjectURL(item.outputThumbnailUrl);
      }
    };
  }, [disposeCutoutPreviewContext, disposePreviewContext, revokePreviewUrls]);

  useEffect(() => {
    if (!showResult || showExport || Boolean(pendingSwitch)) {
      setHoldingOriginal(false);
    }
  }, [showResult, showExport, pendingSwitch]);

  useEffect(() => {
    const resetSpacePan = () => {
      setSpaceDown(false);
      panningRef.current = false;
      setIsPanning(false);
    };
    const resetViewportHoldState = () => {
      resetSpacePan();
      slidingRef.current = false;
      setHoldingOriginal(false);
      setAltDown(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (pendingSwitch) return;
      if (e.key === "Alt") {
        setAltDown(true);
      }
      const activeEl = document.activeElement;
      if (e.key === "Escape") {
        if (showExport || showProjectsDrawer) return;
        if (pendingWorkspaceTab) {
          e.preventDefault();
          setPendingWorkspaceTab(null);
          return;
        }
        if (textActive) {
          e.preventDefault();
          setTextActive(false);
          return;
        }
        if (isEditableTarget(activeEl)) return;
        if (pickingRetouchSource) {
          e.preventDefault();
          setPickingRetouchSource(false);
          return;
        }
        if (showShortcuts) {
          e.preventDefault();
          setShowShortcuts(false);
          return;
        }
        if (cropMode || cropRect) {
          e.preventDefault();
          cancelCropRef.current();
          return;
        }
        if (eyedropperTarget) {
          e.preventDefault();
          setEyedropperTarget(null);
          setMessage("Eyedropper cancelled.");
          return;
        }
        if (presetEditorMode) {
          e.preventDefault();
          setPresetEditorMode(null);
          return;
        }
        return;
      }
      const inActiveCrop = workspace === "edit" && cropMode && !showResult && !busy && !showExport && !textActive;
      const editable = isEditableTarget(activeEl);
      if (editable) return;
      if (inActiveCrop) {
        if (e.key === "Enter") {
          e.preventDefault();
          applyCropRef.current();
          return;
        }
        const step = e.shiftKey ? 10 : 1;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          nudgeCropRef.current(-step, 0);
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          nudgeCropRef.current(step, 0);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          nudgeCropRef.current(0, -step);
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          nudgeCropRef.current(0, step);
          return;
        }
      }
      if (
        !showProjectsDrawer &&
        shouldInterceptTabOriginal({
          key: e.key,
          showResult,
          hasImage: Boolean(fileName),
          showExport,
          isEditable: editable,
          hasModifier: e.ctrlKey || e.metaKey || e.altKey
        })
      ) {
        e.preventDefault();
        if (!e.repeat) {
          setHoldingOriginal(true);
        }
        return;
      }
      if (e.code === "Space" && Boolean(fileName) && !showExport && !showProjectsDrawer && !isInteractiveSpaceTarget(activeEl)) {
        e.preventDefault();
        if (!e.repeat) {
          setSpaceDown(true);
        }
      }
      const key = e.key.toLowerCase();
      const undoRedoKey =
        key === "z" || key === "y"
          ? key
          : e.altKey && e.code === "KeyZ"
          ? "z"
          : e.altKey && e.code === "KeyY"
          ? "y"
          : "";
      if ((e.ctrlKey || e.metaKey) && (undoRedoKey === "z" || (undoRedoKey === "y" && !e.shiftKey))) {
        const direction: UndoRedoDirection = undoRedoKey === "y" || e.shiftKey ? "redo" : "undo";
        const resultOpen = showResult || showResultRef.current;
        const action = resolveUndoRedoAction(direction, {
          workspace,
          busy: busy || batchRunning,
          showExport,
          showResult: resultOpen,
          commandIdx: commandIdxRef.current,
          commandCount: commandsRef.current.length,
          cutoutActive,
          cutoutCommandIdx: cutoutCommandIdxRef.current,
          cutoutCommandCount: cutoutCommandsRef.current.length,
          docStateIdx: docStateIdxRef.current,
          docStateCount: docStatesRef.current.length,
          altKey: e.altKey
        });
        if (action !== "none") {
          e.preventDefault();
          if (action === "undo-mask") undo();
          else if (action === "redo-mask") redo();
          else if (action === "undo-cutout") undoCutoutTouchup();
          else if (action === "redo-cutout") redoCutoutTouchup();
          else if (action === "undo-edit") undoEdit();
          else if (action === "redo-edit") redoEdit();
        } else if (
          workspace === "restore" &&
          !e.altKey &&
          direction === "undo" &&
          !(busy || batchRunning) &&
          !showExport &&
          !resultOpen &&
          commandIdxRef.current === 0 &&
          docStateIdxRef.current > 0
        ) {
          e.preventDefault();
          setMessage("No more mask steps to undo. Use Undo edit (Ctrl+Alt+Z) to revert image edits.");
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && key === "c") {
        if (busy || !fileName || textActive || showExport || hasActiveTextSelection()) return;
        e.preventDefault();
        void copyActiveImageRef.current();
      } else if (e.key === "?") {
        setShowShortcuts(s => !s);
      } else if (e.key === "Escape") {
        setEyedropperTarget(null);
        setPresetEditorMode(null);
      } else if (!showExport && !showProjectsDrawer && workspace !== "batch" && !textActive) {
        if (workspace === "restore" && Boolean(fileName) && !busy && !showResult) {
          const nextTool = resolveToolShortcut(e);
          if (nextTool) {
            e.preventDefault();
            if (nextTool !== "object" && (segmentPointsRef.current.length > 0 || segmentPreviewPatchRef.current)) {
              clearSegmentDraft();
            }
            setTool(nextTool);
            setPickingRetouchSource(false);
            clearActiveSeed();
            return;
          }
          const brushDir = resolveBrushShortcut(e);
          if (brushDir !== null) {
            e.preventDefault();
            if (tool === "clone" || tool === "heal") {
              const activeRetouch = tool;
              setRetouchSettings(prev => ({
                ...prev,
                [activeRetouch]: {
                  ...prev[activeRetouch],
                  brush: adjustBrushSize(prev[activeRetouch].brush, brushDir)
                }
              }));
            } else {
              setBrush(b => adjustBrushSize(b, brushDir));
            }
            return;
          }
        } else if (workspace === "cutout" && cutoutActive && Boolean(fileName) && !busy && !showResult) {
          const brushDir = resolveBrushShortcut(e);
          if (brushDir !== null) {
            e.preventDefault();
            setCutoutBrushSize(b =>
              adjustBrushSize(b, brushDir, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)
            );
            return;
          }
        }
        if (Boolean(fileName)) {
          const zoomAction = resolveZoomShortcut(e);
          if (zoomAction === "in") {
            e.preventDefault();
            setZoom(z => Math.min(6, Number((z * 1.2).toFixed(2))));
          } else if (zoomAction === "out") {
            e.preventDefault();
            setZoom(z => Math.max(0.25, Number((z / 1.2).toFixed(2))));
          } else if (zoomAction === "fit") {
            e.preventDefault();
            setZoom(1);
            setPan({ x: 0, y: 0 });
          } else if (zoomAction === "actual") {
            e.preventDefault();
            zoomToActualPixels();
          }
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        resetSpacePan();
      } else if (e.key === "Tab") {
        setHoldingOriginal(false);
      } else if (e.key === "Alt") {
        setAltDown(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", resetViewportHoldState);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", resetViewportHoldState);
    };
  }, [
    undo,
    redo,
    undoCutoutTouchup,
    redoCutoutTouchup,
    undoEdit,
    redoEdit,
    busy,
    batchRunning,
    fileName,
    textActive,
    showExport,
    pendingWorkspaceTab,
    pendingSwitch,
    showProjectsDrawer,
    showShortcuts,
    cropMode,
    cropRect,
    workspace,
    cutoutActive,
    showResult,
    eyedropperTarget,
    presetEditorMode,
    compareLayout,
    tool,
    pickingRetouchSource,
    clearActiveSeed
  ]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (
        busy ||
        textActive ||
        showExport ||
        isEditableTarget(document.activeElement) ||
        isEditableTarget(e.target as Element | null)
      ) {
        return;
      }
      const file = extractImageFromClipboardEvent(e);
      if (file) {
        e.preventDefault();
        openImageRef.current(file);
      } else if (
        e.clipboardData &&
        (e.clipboardData.items?.length || e.clipboardData.files?.length || e.clipboardData.types?.length)
      ) {
        setStatus("error");
        setMessage("No image found on the clipboard.");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [busy, textActive, showExport]);

  useEffect(() => {
    const canvas = imageCanvas.current;
    const updateDisplayScale = () => {
      const el = imageCanvas.current;
      if (!el || el.width <= 0 || el.clientWidth <= 0) {
        setCanvasDisplayScale(1);
        return;
      }
      setCanvasDisplayScale(el.clientWidth / el.width);
    };

    updateDisplayScale();
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      updateDisplayScale();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [fileName, dimensions, showResult, workspace, textActive]);

  useEffect(() => {
    if (!textActive) return;
    const el = textAreaRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [textActive]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(pointer: coarse)");
    const syncPointer = () => setIsCoarsePointer(mq.matches);
    syncPointer();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", syncPointer);
      return () => mq.removeEventListener("change", syncPointer);
    }
    mq.addListener(syncPointer);
    return () => mq.removeListener(syncPointer);
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!fileName) return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - (rect.left + rect.width / 2);
      const cy = e.clientY - (rect.top + rect.height / 2);
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setZoom(prevZoom => {
        const nextZoom = Math.min(6, Math.max(0.25, Number((prevZoom * factor).toFixed(3))));
        const ratio = nextZoom / prevZoom;
        setPan(p => ({
          x: Math.round(cx - (cx - p.x) * ratio),
          y: Math.round(cy - (cy - p.y) * ratio)
        }));
        return nextZoom;
      });
    };

    const getStageCenter = () => {
      const rect = stage.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !fileName) return;
      activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activeTouchPointersRef.current.size === 2) {
        if (drawingRef.current) {
          const elapsed = performance.now() - strokeStartTimeRef.current;
          if (!shouldCancelAccidentalStroke(elapsed, activeStrokeRef.current.length)) {
            return;
          }
          cancelAccidentalStrokeRef.current();
        }
        panningRef.current = false;
        slidingRef.current = false;

        const [p1, p2] = Array.from(activeTouchPointersRef.current.values());
        const { distance, midpoint } = getTouchMetrics(p1, p2, getStageCenter());
        pinchStartRef.current = {
          distance,
          midpoint,
          zoom: zoomRef.current,
          pan: { ...panRef.current }
        };
        pinchActiveRef.current = true;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !activeTouchPointersRef.current.has(e.pointerId)) return;
      activeTouchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (!pinchActiveRef.current || !pinchStartRef.current || activeTouchPointersRef.current.size < 2) return;
      const [p1, p2] = Array.from(activeTouchPointersRef.current.values());
      const { distance, midpoint } = getTouchMetrics(p1, p2, getStageCenter());
      const next = computePinchTransform(pinchStartRef.current, distance, midpoint);
      zoomRef.current = next.zoom;
      panRef.current = next.pan;
      setZoom(next.zoom);
      setPan(next.pan);
    };

    const onPointerEnd = (e: PointerEvent) => {
      if (e.pointerType !== "touch" || !activeTouchPointersRef.current.has(e.pointerId)) return;
      activeTouchPointersRef.current.delete(e.pointerId);

      if (pinchActiveRef.current && activeTouchPointersRef.current.size < 2) {
        pinchActiveRef.current = false;
        pinchStartRef.current = null;
        if (activeTouchPointersRef.current.size > 0) {
          suppressSingleTouchUntilAllUpRef.current = true;
        }
      }
      if (activeTouchPointersRef.current.size === 0) {
        suppressSingleTouchUntilAllUpRef.current = false;
      }
    };

    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("pointerdown", onPointerDown, true);
    stage.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerEnd, true);
    window.addEventListener("pointercancel", onPointerEnd, true);
    return () => {
      stage.removeEventListener("wheel", onWheel);
      stage.removeEventListener("pointerdown", onPointerDown, true);
      stage.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerEnd, true);
      window.removeEventListener("pointercancel", onPointerEnd, true);
    };
  }, [fileName]);

  function openImage(file?: File, bypassDraftGuard = false) {
    if (!file) return;
    if (isKromaArchiveFile(file)) {
      void importKromaArchive(file);
      return;
    }
    if (!isSupportedImageFile(file)) {
      setStatus("error");
      setMessage("Please choose a supported image file or .kroma project archive.");
      return;
    }
    const resolvedMime = resolveImageMimeType(file);
    const formatLabel = resolveImageFormatLabel(file);
    if (!bypassDraftGuard && activeDrafts.length > 0) {
      setShowProjectsDrawer(false);
      setPendingOpenGuard({ kind: "openImage", file, label: file.name });
      return;
    }
    setPendingOpenGuard(null);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = async () => {
      URL.revokeObjectURL(url);
      if (img.naturalWidth * img.naturalHeight > MAX_SOURCE_PIXELS) {
        setStatus("error");
        setMessage(`Image (${img.naturalWidth.toLocaleString()} × ${img.naturalHeight.toLocaleString()}) exceeds the ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`);
        return;
      }

      // Flush pending autosave for the currently open project before replacing the canvas
      await flushActiveSession();

      docIdRef.current += 1;
      setInferenceError(null);
      cancelEpochRef.current += 1;
      requestControllerRef.current?.cancel("Opened a new image.");
      disposePreviewContext();
      disposeCutoutPreviewContext();
      revokePreviewUrls();
      setBeforeUrl("");
      setAfterUrl("");
      resultCanvasRef.current = null;

      const docCanvas = document.createElement("canvas");
      docCanvas.width = img.naturalWidth;
      docCanvas.height = img.naturalHeight;
      docCanvas.getContext("2d")!.drawImage(img, 0, 0);

      const projectId = generateProjectId();
      deletedActiveProjectRef.current = false;
      docRef.current = {
        id: projectId,
        original: {
          fileName: file.name,
          blob: file,
          width: img.naturalWidth,
          height: img.naturalHeight,
          format: resolvedMime
        },
        working: { width: img.naturalWidth, height: img.naturalHeight },
        operations: [],
        mask: { commands: [] }
      };
      setActiveProjectId(projectId);

      const sizeStr = file.size >= 1048576 ? `${(file.size / 1048576).toFixed(2)} MB` : `${Math.round(file.size / 1024)} KB`;
      const infoStr = `${formatLabel} · ${sizeStr} · ${img.naturalWidth}×${img.naturalHeight}`;
      imgInfoRef.current = infoStr;
      setImgInfo(infoStr);
      setExpandLeft(0);
      setExpandRight(0);
      setExpandTop(0);
      setExpandBottom(0);
      setTextActive(false);
      setAdj(DEFAULT_ADJUSTMENTS);
      setStraightenDeg(0);
      showResultRef.current = false;
      setShowResult(false);
      setComparisonSource(null);
      docStatesRef.current = [];
      docStateIdxRef.current = -1;
      pushDocumentState(docCanvas);
      setFileName(file.name);
      setStatus("ready");
      setMessage("Image loaded. Use Restore, Edit, Outpaint, Enhance, or Cutout tabs above.");
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setStatus("error");
      setMessage("Could not decode this image.");
    };
    img.src = url;
  }

  async function handleOpenSample(sample: SampleImage) {
    if (busy || loadingSampleId) return;
    const startDocId = docIdRef.current;
    setLoadingSampleId(sample.id);
    setStatus("loading");
    setMessage(`Loading sample "${sample.label}"…`);
    try {
      const file = await fetchSampleAsFile(sample);
      if (docIdRef.current !== startDocId) return;
      openImage(file);
      switchWorkspace(sample.workspace);
    } catch (err) {
      if (docIdRef.current !== startDocId) return;
      const detail = err instanceof Error ? err.message : String(err);
      setStatus("error");
      setMessage(detail);
    } finally {
      setLoadingSampleId(prev => (prev === sample.id ? null : prev));
    }
  }

  async function restorePersistedSession(
    session: PersistedSession,
    decoded: {
      canvases: HTMLCanvasElement[];
      checkpoint: HTMLCanvasElement | null;
      result: HTMLCanvasElement | null;
    },
    successMessage: string
  ) {
    docIdRef.current += 1;
    cancelEpochRef.current += 1;
    requestControllerRef.current?.cancel("Loaded saved project.");
    disposePreviewContext();
    revokePreviewUrls();
    setBeforeUrl("");
    setAfterUrl("");
    resultCanvasRef.current = null;
    showResultRef.current = false;
    setShowResult(false);

    const restoredStates = session.editStates.map((s, idx) => ({
      canvas: decoded.canvases[idx],
      crop: s.crop,
      op: s.op,
      blob: s.imageBlob,
      thumbBlob: idx === session.editStateIdx ? session.thumbnailBlob : undefined
    }));
    const clampedStateIdx = Math.max(0, Math.min(session.editStateIdx, restoredStates.length - 1));
    const activeState = restoredStates[clampedStateIdx];

    docStatesRef.current = restoredStates;
    docStateIdxRef.current = clampedStateIdx;
    deletedActiveProjectRef.current = false;
    docRef.current = {
      id: session.id,
      original: {
        fileName: session.document.original.fileName,
        blob: session.editStates[0].imageBlob,
        width: session.document.original.width,
        height: session.document.original.height,
        format: session.document.original.format
      },
      working: { ...session.document.working },
      operations: [...session.document.operations],
      mask: { commands: [...session.document.mask.commands] }
    };
    setActiveProjectId(session.id);

    loadWorkingCanvas(activeState.canvas, activeState.crop);

    checkpointMaskRef.current = decoded.checkpoint;
    checkpointBoundsRef.current = decoded.checkpoint
      ? scanMaskBoundsFromCanvas(
          decoded.checkpoint.getContext("2d", { willReadFrequently: true })!,
          decoded.checkpoint.width,
          decoded.checkpoint.height
        )
      : null;
    commandsRef.current = [...session.document.mask.commands];
    commandIdxRef.current = Math.max(
      0,
      Math.min(session.document.mask.commandIdx, commandsRef.current.length)
    );
    docRef.current.mask.commands = commandsRef.current;
    replayMask(commandIdxRef.current);
    syncHistoryFlags();

    imgInfoRef.current = session.imgInfo;
    setImgInfo(session.imgInfo);
    setFileName(session.document.original.fileName);
    workspaceRef.current = session.workspace;
    setWorkspace(session.workspace);
    setAdj(DEFAULT_ADJUSTMENTS);
    setStraightenDeg(0);

    setExpandLeft(0);
    setExpandRight(0);
    setExpandTop(0);
    setExpandBottom(0);
    setTextActive(false);

    if (decoded.result && session.result) {
      resultCanvasRef.current = decoded.result;
      if (session.result.showResult && imageCanvas.current) {
        const [bUrl, aUrl] = await Promise.all([
          canvasToObjectUrl(imageCanvas.current),
          canvasToObjectUrl(decoded.result)
        ]);
        revokePreviewUrls();
        previewUrlsRef.current = { before: bUrl, after: aUrl };
        setBeforeUrl(bUrl);
        setAfterUrl(aUrl);
        setDimensions(`${decoded.result.width.toLocaleString()} × ${decoded.result.height.toLocaleString()}`);
        setSplit(50);
        showResultRef.current = true;
        setShowResult(true);
        setComparisonSource(
          session.workspace === "restore" ||
          session.workspace === "expand" ||
          session.workspace === "enhance" ||
          session.workspace === "cutout"
            ? session.workspace
            : null
        );
      }
    }

    setSaveStatus("saved");
    setStatus("ready");
    setMessage(successMessage);
  }

  async function openSavedProject(id: string, bypassDraftGuard = false) {
    if (busy || projectBusyId || importingArchive) return;
    if (id === docRef.current?.id) {
      setShowProjectsDrawer(false);
      return;
    }
    if (!bypassDraftGuard && activeDrafts.length > 0) {
      const target = projectSummaries.find(p => p.id === id);
      setShowProjectsDrawer(false);
      setPendingOpenGuard({
        kind: "openProject",
        projectId: id,
        label: target?.fileName ?? "saved project"
      });
      return;
    }
    setPendingOpenGuard(null);
    setProjectBusyId(id);
    try {
      await flushActiveSession();
      const session = await loadSessionById(id);
      if (!session) {
        await refreshProjectLibrary();
        setStatus("error");
        setMessage("Saved project could not be found in local storage.");
        return;
      }
      const [canvases, checkpoint, result] = await Promise.all([
        Promise.all(session.editStates.map(s => blobToCanvas(s.imageBlob))),
        session.document.mask.checkpointBlob
          ? blobToCanvas(session.document.mask.checkpointBlob)
          : Promise.resolve(null),
        session.result ? blobToCanvas(session.result.blob) : Promise.resolve(null)
      ]);
      await restorePersistedSession(
        session,
        { canvases, checkpoint, result },
        `Opened project ${session.document.original.fileName}.`
      );
      setShowProjectsDrawer(false);
    } catch {
      setStatus("error");
      setMessage("Could not open saved project; its stored image data may be corrupted.");
    } finally {
      setProjectBusyId(null);
    }
  }

  function discardActiveDrafts() {
    if (!isDefaultAdj(adj)) {
      cancelPreviewFrame();
      clearEditPreviewCanvas();
      setAdj(DEFAULT_ADJUSTMENTS);
      setEditShowBefore(false);
      setEyedropperTarget(null);
    }
    if (cropMode || cropRect) {
      cancelCrop();
    }
    if (textActive) {
      setTextActive(false);
    }
    if (expandLeft + expandRight + expandTop + expandBottom > 0) {
      setExpandLeft(0);
      setExpandRight(0);
      setExpandTop(0);
      setExpandBottom(0);
      const committed = docStatesRef.current[docStateIdxRef.current];
      if (committed) {
        loadWorkingCanvas(committed.canvas, committed.crop);
      }
    }
    if (cutoutActive) {
      clearCutoutState(true);
    }
  }

  function commitActiveDrafts() {
    if (cutoutActive) {
      useResultAsInput();
    }
    if (!isDefaultAdj(adj)) {
      const state = docStatesRef.current[docStateIdxRef.current];
      if (state) {
        cancelPreviewFrame();
        clearEditPreviewCanvas();
        const mask = adjMaskOnly && maskBoundsRef.current ? maskCanvas.current : null;
        const out = applyCanvasAdjustments(state.canvas, adj, mask);
        pushDocumentState(out, { id: String(Date.now()), kind: "enhance", label: "Color/Tone adjustments", scale: 1 });
        setAdj(DEFAULT_ADJUSTMENTS);
        setEditShowBefore(false);
        setEyedropperTarget(null);
      }
    }
    if (cropMode && cropRect && cropRect.w >= MIN_CROP_SIZE && cropRect.h >= MIN_CROP_SIZE) {
      applyCrop();
    } else if (cropMode || cropRect) {
      cancelCrop();
    }
    if (textActive && textInput.trim().length > 0) {
      applyText();
    } else if (textActive) {
      setTextActive(false);
    }
    if (expandLeft + expandRight + expandTop + expandBottom > 0) {
      setExpandLeft(0);
      setExpandRight(0);
      setExpandTop(0);
      setExpandBottom(0);
    }
  }

  function handleConfirmPendingOpenGuard(mode: "commit" | "discard") {
    const target = pendingOpenGuard;
    if (!target) return;
    setPendingOpenGuard(null);
    if (mode === "commit") {
      commitActiveDrafts();
    } else {
      discardActiveDrafts();
    }
    if (target.kind === "openImage") {
      openImage(target.file, true);
    } else {
      void openSavedProject(target.projectId, true);
    }
  }

  async function deleteSavedProject(id: string) {
    if (busy || projectBusyId) return;
    setProjectBusyId(id);
    try {
      const existingRecord = await loadSessionById(id);
      const wasActive = id === docRef.current?.id;
      if (wasActive) {
        if (autosaveTimerRef.current) {
          clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        autosaveSeqRef.current += 1;
        pendingAutosaveRef.current = false;
        deletedActiveProjectRef.current = true;
        setActiveProjectId(null);
        setSaveStatus("paused");
      }
      const deleted = await deleteSessionById(id);
      await refreshProjectLibrary();
      if (deleted && existingRecord) {
        if (deleteUndoTimerRef.current) {
          clearTimeout(deleteUndoTimerRef.current);
          deleteUndoTimerRef.current = null;
        }
        const token = Date.now();
        setDeletedProjectUndo({ record: existingRecord, wasActive, token });
        deleteUndoTimerRef.current = setTimeout(() => {
          deleteUndoTimerRef.current = null;
          setDeletedProjectUndo(curr => (curr?.token === token ? null : curr));
        }, 10_000);
      }
      setStatus("ready");
      setMessage(
        wasActive
          ? "Deleted active project from local storage. Open document stays in memory; autosave is paused until your next edit."
          : existingRecord
            ? `Deleted ${existingRecord.document.original.fileName} from local storage.`
            : "Deleted saved project from local storage."
      );
    } finally {
      setProjectBusyId(null);
    }
  }

  async function handleUndoDeleteProject() {
    const pending = deletedProjectUndo;
    if (!pending) return;
    if (deleteUndoTimerRef.current) {
      clearTimeout(deleteUndoTimerRef.current);
      deleteUndoTimerRef.current = null;
    }
    setDeletedProjectUndo(null);
    const res = await saveSessionRecord(pending.record);
    if (res.ok) {
      if (pending.wasActive && docRef.current?.id === pending.record.id) {
        deletedActiveProjectRef.current = false;
        setActiveProjectId(pending.record.id);
        setSaveStatus("saved");
      }
      await refreshProjectLibrary();
      setStatus("ready");
      setMessage(`Restored ${pending.record.document.original.fileName} to Recent Projects.`);
    } else {
      setStatus("error");
      setMessage(res.message || "Could not restore deleted project.");
    }
  }

  async function exportProjectArchiveById(id: string) {
    if (busy || projectBusyId) return;
    setProjectBusyId(id);
    try {
      if (id === docRef.current?.id) {
        await flushActiveSession();
      }
      const session = await loadSessionById(id);
      if (!session) {
        setStatus("error");
        setMessage("Could not load project to export.");
        return;
      }
      const archiveBlob = await serializeProjectArchive(session);
      const url = URL.createObjectURL(archiveBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = buildKromaFileName(session.document.original.fileName);
      a.click();
      URL.revokeObjectURL(url);
      setStatus("ready");
      setMessage(`Exported ${buildKromaFileName(session.document.original.fileName)}.`);
    } catch {
      setStatus("error");
      setMessage("Failed to export .kroma project archive.");
    } finally {
      setProjectBusyId(null);
    }
  }

  async function exportCurrentProjectArchive() {
    if (!docRef.current) return;
    await flushActiveSession();
    await exportProjectArchiveById(docRef.current.id);
  }

  async function importKromaArchive(file?: File) {
    if (!file || importingArchive) return;
    setImportingArchive(true);
    try {
      // Validate and decode completely BEFORE touching the active project
      const session = await deserializeProjectArchive(file, MAX_SOURCE_PIXELS);
      const [canvases, checkpoint, result] = await Promise.all([
        Promise.all(session.editStates.map(s => blobToCanvas(s.imageBlob))),
        session.document.mask.checkpointBlob
          ? blobToCanvas(session.document.mask.checkpointBlob)
          : Promise.resolve(null),
        session.result ? blobToCanvas(session.result.blob) : Promise.resolve(null)
      ]);

      // Verify decoded dimensions against MAX_SOURCE_PIXELS as well
      for (const c of canvases) {
        if (c.width * c.height > MAX_SOURCE_PIXELS) {
          throw new ProjectArchiveError(
            `Cannot import .kroma archive: image (${c.width.toLocaleString()} × ${c.height.toLocaleString()}) exceeds the ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit.`
          );
        }
      }

      // Now safe to flush the current project and switch to the imported project
      await flushActiveSession();

      // Generate thumbnail if missing in archive
      if (!session.thumbnailBlob) {
        const activeCanvas = canvases[Math.max(0, Math.min(session.editStateIdx, canvases.length - 1))];
        if (activeCanvas) {
          session.thumbnailBlob = await createThumbnailBlob(activeCanvas, 96);
        }
      }

      await restorePersistedSession(
        session,
        { canvases, checkpoint, result },
        `Imported project ${session.document.original.fileName} from ${file.name}.`
      );
      setShowProjectsDrawer(false);

      const saveRes = await saveSessionRecord(session);
      if (saveRes.ok) {
        setSaveStatus("saved");
      } else {
        setSaveStatus(saveRes.reason === "quota" ? "quota" : "unavailable");
      }
      await refreshProjectLibrary();
    } catch (err) {
      setStatus("error");
      const detail =
        err instanceof ProjectArchiveError
          ? err.message
          : "Could not import .kroma file: the archive is corrupted or unsupported.";
      setMessage(detail);
    } finally {
      setImportingArchive(false);
    }
  }

  async function handleClearSavedSession() {
    if (clearingSession) return;
    setClearingSession(true);
    try {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      autosaveSeqRef.current += 1;
      pendingAutosaveRef.current = false;
      const cleared = await clearAllSessions();
      await refreshProjectLibrary();
      if (cleared) {
        setSaveStatus("idle");
        setStatus("ready");
        setMessage("Saved session data cleared. Local autosave is ready.");
      } else {
        setStatus("error");
        setMessage("Could not clear browser storage. Export your image to save your work.");
      }
    } finally {
      setClearingSession(false);
    }
  }

  async function handlePasteImage() {
    if (busy) return;
    try {
      const file = await readImageFromClipboard();
      openImage(file);
    } catch (error) {
      setStatus("error");
      setMessage(getClipboardErrorMessage(error, `Could not paste image. Press ${primaryMod}+V to paste.`));
    }
  }

  async function copyActiveImage(sourceLabel?: string) {
    if (busy || !fileName) return;
    let targetCanvas: HTMLCanvasElement | null = null;
    if (workspace === "cutout" && cutoutActive) {
      targetCanvas = materializeFullResCutout(cutoutFeather, cutoutThreshold);
    } else if (showResult && resultCanvasRef.current) {
      targetCanvas = resultCanvasRef.current;
    } else if (hasEditPreview) {
      const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
      if (base) {
        targetCanvas = applyCanvasAdjustments(
          base,
          adj,
          adjMaskOnly && maskBoundsRef.current ? maskCanvas.current : null
        );
      }
    } else {
      targetCanvas = imageCanvas.current;
    }
    if (!targetCanvas) return;
    try {
      await writeCanvasToClipboard(targetCanvas);
      setStatus("ready");
      setMessage(sourceLabel ? `${sourceLabel} copied to clipboard as PNG.` : "Copied image to clipboard as PNG.");
    } catch (error) {
      setStatus("error");
      setMessage(getClipboardErrorMessage(error, "Could not copy image to clipboard. Use Export to save a file."));
    }
  }

  openImageRef.current = openImage;
  copyActiveImageRef.current = copyActiveImage;

  function pointerPosition(e: React.PointerEvent<HTMLCanvasElement>): Point {
    const canvas = overlayCanvas.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * (canvas.width / rect.width))),
      y: Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * (canvas.height / rect.height)))
    };
  }

  function normalizeRect(a: Point, b: Point): Rect {
    return {
      x: Math.round(Math.min(a.x, b.x)),
      y: Math.round(Math.min(a.y, b.y)),
      w: Math.round(Math.abs(b.x - a.x)),
      h: Math.round(Math.abs(b.y - a.y))
    };
  }

  function getOverlayRenderedScale(): number {
    const overlay = overlayCanvas.current;
    if (!overlay || overlay.width <= 0 || overlay.height <= 0) return 1;
    const rect = overlay.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return 1;
    return Math.max(0.01, Math.min(rect.width / overlay.width, rect.height / overlay.height));
  }

  function getActiveCropRatio(imageW: number, imageH: number): number | null {
    if (cropRatioOverride !== null) return cropRatioOverride;
    if (!cropPreset) return null;
    return resolvePresetRatio(cropPreset, imageW, imageH);
  }

  function drawCropPreview(
    ctx: CanvasRenderingContext2D,
    cw: number,
    ch: number,
    r: Rect,
    renderedScale: number = getOverlayRenderedScale(),
    showGrid: boolean = showCropGridRef.current
  ) {
    const invScale = 1 / Math.max(0.01, renderedScale);
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 18, 0.62)";
    ctx.fillRect(0, 0, cw, ch);
    ctx.clearRect(r.x, r.y, r.w, r.h);

    if (showGrid && r.w >= MIN_CROP_SIZE && r.h >= MIN_CROP_SIZE) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.lineWidth = Math.max(0.75, invScale);
      ctx.beginPath();
      const x1 = r.x + r.w / 3;
      const x2 = r.x + (r.w * 2) / 3;
      const y1 = r.y + r.h / 3;
      const y2 = r.y + (r.h * 2) / 3;
      ctx.moveTo(x1, r.y);
      ctx.lineTo(x1, r.y + r.h);
      ctx.moveTo(x2, r.y);
      ctx.lineTo(x2, r.y + r.h);
      ctx.moveTo(r.x, y1);
      ctx.lineTo(r.x + r.w, y1);
      ctx.moveTo(r.x, y2);
      ctx.lineTo(r.x + r.w, y2);
      ctx.stroke();
    }

    const borderW = Math.max(1.5, 2 * invScale);
    ctx.strokeStyle = "#70dfb9";
    ctx.lineWidth = borderW;
    const inset = borderW / 2;
    const bx = Math.max(inset, Math.min(cw - inset, r.x));
    const by = Math.max(inset, Math.min(ch - inset, r.y));
    const bx2 = Math.max(bx, Math.min(cw - inset, r.x + r.w));
    const by2 = Math.max(by, Math.min(ch - inset, r.y + r.h));
    ctx.strokeRect(bx, by, bx2 - bx, by2 - by);

    const handleSize = Math.max(4, 10 * invScale);
    const halfHandle = handleSize / 2;
    const handleBorder = Math.max(1, 1.5 * invScale);
    const handles = getCropHandlePositions(r);
    ctx.fillStyle = "#70dfb9";
    ctx.strokeStyle = "#0b0f15";
    ctx.lineWidth = handleBorder;
    for (const key of Object.keys(handles) as CropHandle[]) {
      const pt = handles[key];
      const hx = Math.max(handleBorder / 2, Math.min(cw - handleSize - handleBorder / 2, pt.x - halfHandle));
      const hy = Math.max(handleBorder / 2, Math.min(ch - handleSize - handleBorder / 2, pt.y - halfHandle));
      ctx.fillRect(hx, hy, handleSize, handleSize);
      ctx.strokeRect(hx, hy, handleSize, handleSize);
    }
    ctx.restore();
  }

  function drawSegmentPreview(
    ctx: CanvasRenderingContext2D,
    cw: number,
    ch: number,
    patch: MaskPatch | null,
    points: readonly SegmentPromptPoint[],
    renderedScale: number = getOverlayRenderedScale()
  ) {
    if (patch && patch.rect.w > 0 && patch.rect.h > 0) {
      const { rect, data } = patch;
      const off = document.createElement("canvas");
      off.width = rect.w;
      off.height = rect.h;
      const octx = off.getContext("2d");
      if (octx) {
        const img = octx.createImageData(rect.w, rect.h);
        const w = rect.w;
        const h = rect.h;
        for (let y = 0; y < h; y++) {
          const row = y * w;
          for (let x = 0; x < w; x++) {
            const idx = row + x;
            if (data[idx] === 0) continue;
            const isEdge =
              x === 0 ||
              y === 0 ||
              x === w - 1 ||
              y === h - 1 ||
              data[idx - 1] === 0 ||
              data[idx + 1] === 0 ||
              data[idx - w] === 0 ||
              data[idx + w] === 0;
            const off4 = idx * 4;
            img.data[off4] = 112;
            img.data[off4 + 1] = 223;
            img.data[off4 + 2] = 185;
            img.data[off4 + 3] = isEdge ? 235 : 102;
          }
        }
        octx.putImageData(img, 0, 0);
        ctx.drawImage(off, rect.x, rect.y);
      }
    }

    if (points.length === 0) return;
    const invScale = 1 / Math.max(0.01, renderedScale);
    const radius = Math.max(4, Math.min(Math.max(cw, ch) * 0.04, 10 * invScale));
    const ringW = Math.max(1.2, 2 * invScale);
    const plusHalf = radius * 0.48;

    ctx.save();
    for (const pt of points) {
      const isInclude = pt.label === 1;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = isInclude ? "#22c55e" : "#f43f5e";
      ctx.fill();
      ctx.lineWidth = ringW;
      ctx.strokeStyle = "#0b0f15";
      ctx.stroke();

      ctx.beginPath();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = Math.max(1.2, 2 * invScale);
      ctx.lineCap = "round";
      ctx.moveTo(pt.x - plusHalf, pt.y);
      ctx.lineTo(pt.x + plusHalf, pt.y);
      if (isInclude) {
        ctx.moveTo(pt.x, pt.y - plusHalf);
        ctx.lineTo(pt.x, pt.y + plusHalf);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  useEffect(() => {
    if (workspace !== "restore" || showResult || !fileName) return;
    if (tool !== "object") return;
    if (segmentPoints.length === 0 && !segmentPreviewPatch) {
      paintOverlay(null);
      return;
    }
    paintOverlay(null, (ctx, cw, ch) => {
      drawSegmentPreview(ctx, cw, ch, segmentPreviewPatch, segmentPoints);
    });
  }, [workspace, showResult, fileName, tool, segmentPoints, segmentPreviewPatch, zoom, showMask, paintOverlay]);

  function renderCropOverlay(r: Rect | null) {
    const overlay = overlayCanvas.current;
    if (!overlay) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (r) {
      drawCropPreview(ctx, overlay.width, overlay.height, r);
    }
  }

  function updateActiveCropRect(next: Rect | null, syncInputs = true) {
    cropRectRef.current = next;
    setCropRect(next);
    if (syncInputs) {
      setCropWInput(next ? String(next.w) : "");
      setCropHInput(next ? String(next.h) : "");
    }
    renderCropOverlay(next);
  }

  function startCropMode() {
    const base = imageCanvas.current;
    if (!base) return;
    cropDragRef.current = null;
    setCropMode(true);
    setCropPreset("free");
    setCropRatioOverride(null);
    setCropCursor("crosshair");
    const initial = createInitialCropRect(base.width, base.height, null);
    updateActiveCropRect(initial);
    setMessage("Crop active: drag handles to resize, drag inside to move, or choose an aspect preset.");
  }

  function selectCropPreset(preset: CropAspectPreset) {
    const base = imageCanvas.current;
    if (!base) return;
    setCropPreset(preset);
    setCropRatioOverride(null);
    if (!cropMode) setCropMode(true);
    if (preset === "free") {
      const next = cropRectRef.current ?? createInitialCropRect(base.width, base.height, null);
      updateActiveCropRect(next);
      setMessage(`Free crop: ${next.w} × ${next.h} px.`);
      return;
    }
    const ratio = resolvePresetRatio(preset, base.width, base.height);
    const next = createInitialCropRect(base.width, base.height, ratio);
    updateActiveCropRect(next);
    setMessage(`Crop preset ${preset}: ${next.w} × ${next.h} px.`);
  }

  function handleSwapCropOrientation() {
    const base = imageCanvas.current;
    const current = cropRectRef.current;
    if (!base || !current) return;
    const activeRatio = getActiveCropRatio(base.width, base.height);
    const { rect: next, ratio: nextRatio } = swapCropOrientation(current, base.width, base.height, activeRatio);
    if (nextRatio !== null) {
      const matched = findMatchingPreset(nextRatio, base.width, base.height);
      if (matched) {
        setCropPreset(matched);
        setCropRatioOverride(null);
      } else {
        setCropPreset(null);
        setCropRatioOverride(nextRatio);
      }
    }
    updateActiveCropRect(next);
    setMessage(`Swapped crop orientation: ${next.w} × ${next.h} px.`);
  }

  function handleCropDimChange(axis: "w" | "h", raw: string) {
    if (axis === "w") setCropWInput(raw);
    else setCropHInput(raw);
    const base = imageCanvas.current;
    const current = cropRectRef.current;
    if (!base || !current) return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < MIN_CROP_SIZE) return;
    const activeRatio = getActiveCropRatio(base.width, base.height);
    const next = updateCropDimension(current, axis, parsed, base.width, base.height, activeRatio);
    cropRectRef.current = next;
    setCropRect(next);
    if (axis === "w") setCropHInput(String(next.h));
    else setCropWInput(String(next.w));
    renderCropOverlay(next);
  }

  function commitCropDimInput(axis: "w" | "h") {
    const base = imageCanvas.current;
    const current = cropRectRef.current;
    if (!base || !current) return;
    const raw = axis === "w" ? cropWInput : cropHInput;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setCropWInput(String(current.w));
      setCropHInput(String(current.h));
      return;
    }
    const activeRatio = getActiveCropRatio(base.width, base.height);
    const next = updateCropDimension(current, axis, parsed, base.width, base.height, activeRatio);
    updateActiveCropRect(next);
  }

  function nudgeCrop(dx: number, dy: number) {
    const base = imageCanvas.current;
    const current = cropRectRef.current;
    if (!base || !current) return;
    const next = nudgeCropRect(current, dx, dy, base.width, base.height);
    updateActiveCropRect(next);
  }

  const canPaintCutout = workspace === "cutout" && cutoutActive && !showResult;
  const canPaint = workspace === "restore" || canPaintCutout;
  const canCrop = workspace === "edit" && cropMode && !showResult;
  const canAnnotate = workspace === "edit" && activeEditSection === "annotate" && !showResult && Boolean(fileName);
  const canRedact = workspace === "edit" && activeEditSection === "redact" && !showResult && Boolean(fileName);
  const canInteractiveEdit = canCrop || canAnnotate || canRedact;
  const isHandPan =
    (workspace === "restore" && !showResult && tool === "hand") ||
    (workspace === "edit" && cropMode && !showResult && cropPanMode);

  const renderAnnotateOverlay = useCallback((items: readonly AnnotationItem[], selectedId: string | null) => {
    const overlay = overlayCanvas.current;
    if (!overlay) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (items.length > 0) {
      renderAnnotationsToContext(ctx, items, selectedId, getOverlayRenderedScale());
    }
  }, [getOverlayRenderedScale]);

  const renderRedactOverlayCanvas = useCallback((regions: readonly RedactionRegion[], selectedId: string | null) => {
    const overlay = overlayCanvas.current;
    if (!overlay) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (regions.length > 0) {
      renderRedactionOverlay(ctx, regions, selectedId, getOverlayRenderedScale());
    }
  }, [getOverlayRenderedScale]);

  const syncAnnotateHistoryFlags = useCallback(() => {
    setAnnotateCanUndo(annotateHistoryIdxRef.current > 0);
    setAnnotateCanRedo(annotateHistoryIdxRef.current < annotateHistoryRef.current.length - 1);
  }, []);

  const commitAnnotateStage = useCallback((nextItems: AnnotationItem[], nextSelectedId: string | null) => {
    const snapshot = nextItems.map(item => (item.points ? { ...item, points: [...item.points] } : { ...item }));
    const nextStack = annotateHistoryRef.current.slice(0, annotateHistoryIdxRef.current + 1);
    nextStack.push(snapshot);
    if (nextStack.length > 50) nextStack.shift();
    annotateHistoryRef.current = nextStack;
    annotateHistoryIdxRef.current = nextStack.length - 1;
    annotateItemsRef.current = snapshot;
    setAnnotateItems(snapshot);
    annotateSelectedIdRef.current = nextSelectedId;
    setAnnotateSelectedId(nextSelectedId);
    syncAnnotateHistoryFlags();
  }, [syncAnnotateHistoryFlags]);

  const undoAnnotateStage = useCallback(() => {
    if (annotateHistoryIdxRef.current <= 0) return;
    annotateHistoryIdxRef.current -= 1;
    const snap = annotateHistoryRef.current[annotateHistoryIdxRef.current] ?? [];
    annotateItemsRef.current = snap;
    setAnnotateItems(snap);
    annotateSelectedIdRef.current = null;
    setAnnotateSelectedId(null);
    syncAnnotateHistoryFlags();
  }, [syncAnnotateHistoryFlags]);

  const redoAnnotateStage = useCallback(() => {
    if (annotateHistoryIdxRef.current >= annotateHistoryRef.current.length - 1) return;
    annotateHistoryIdxRef.current += 1;
    const snap = annotateHistoryRef.current[annotateHistoryIdxRef.current] ?? [];
    annotateItemsRef.current = snap;
    setAnnotateItems(snap);
    annotateSelectedIdRef.current = null;
    setAnnotateSelectedId(null);
    syncAnnotateHistoryFlags();
  }, [syncAnnotateHistoryFlags]);

  const resetAnnotateStage = useCallback(() => {
    annotateDragRef.current = null;
    annotateItemsRef.current = [];
    setAnnotateItems([]);
    annotateSelectedIdRef.current = null;
    setAnnotateSelectedId(null);
    annotateHistoryRef.current = [[]];
    annotateHistoryIdxRef.current = 0;
    syncAnnotateHistoryFlags();
    renderAnnotateOverlay([], null);
  }, [renderAnnotateOverlay, syncAnnotateHistoryFlags]);

  const deleteSelectedAnnotation = useCallback(() => {
    const selId = annotateSelectedIdRef.current;
    if (!selId) return;
    const next = annotateItemsRef.current.filter(i => i.id !== selId);
    commitAnnotateStage(next, null);
  }, [commitAnnotateStage]);

  const syncRedactHistoryFlags = useCallback(() => {
    setRedactCanUndo(redactHistoryIdxRef.current > 0);
    setRedactCanRedo(redactHistoryIdxRef.current < redactHistoryRef.current.length - 1);
  }, []);

  const commitRedactStage = useCallback((nextRegions: RedactionRegion[], nextSelectedId: string | null) => {
    const snapshot = nextRegions.map(r => (r.points ? { ...r, rect: { ...r.rect }, points: [...r.points] } : { ...r, rect: { ...r.rect } }));
    const nextStack = redactHistoryRef.current.slice(0, redactHistoryIdxRef.current + 1);
    nextStack.push(snapshot);
    if (nextStack.length > 50) nextStack.shift();
    redactHistoryRef.current = nextStack;
    redactHistoryIdxRef.current = nextStack.length - 1;
    redactRegionsRef.current = snapshot;
    setRedactRegions(snapshot);
    redactSelectedIdRef.current = nextSelectedId;
    setRedactSelectedId(nextSelectedId);
    syncRedactHistoryFlags();
  }, [syncRedactHistoryFlags]);

  const undoRedactStage = useCallback(() => {
    if (redactHistoryIdxRef.current <= 0) return;
    redactHistoryIdxRef.current -= 1;
    const snap = redactHistoryRef.current[redactHistoryIdxRef.current] ?? [];
    redactRegionsRef.current = snap;
    setRedactRegions(snap);
    redactSelectedIdRef.current = null;
    setRedactSelectedId(null);
    syncRedactHistoryFlags();
  }, [syncRedactHistoryFlags]);

  const redoRedactStage = useCallback(() => {
    if (redactHistoryIdxRef.current >= redactHistoryRef.current.length - 1) return;
    redactHistoryIdxRef.current += 1;
    const snap = redactHistoryRef.current[redactHistoryIdxRef.current] ?? [];
    redactRegionsRef.current = snap;
    setRedactRegions(snap);
    redactSelectedIdRef.current = null;
    setRedactSelectedId(null);
    syncRedactHistoryFlags();
  }, [syncRedactHistoryFlags]);

  const resetRedactStage = useCallback(() => {
    redactDragRef.current = null;
    redactRegionsRef.current = [];
    setRedactRegions([]);
    redactSelectedIdRef.current = null;
    setRedactSelectedId(null);
    redactHistoryRef.current = [[]];
    redactHistoryIdxRef.current = 0;
    setRedactFacesSummary(null);
    syncRedactHistoryFlags();
    renderRedactOverlayCanvas([], null);
  }, [renderRedactOverlayCanvas, syncRedactHistoryFlags]);

  const deleteSelectedRedaction = useCallback(() => {
    const selId = redactSelectedIdRef.current;
    if (!selId) return;
    const next = redactRegionsRef.current.filter(r => r.id !== selId);
    commitRedactStage(next, null);
  }, [commitRedactStage]);

  useEffect(() => {
    if (canAnnotate) {
      renderAnnotateOverlay(annotateItems, annotateSelectedId);
    } else if (canRedact) {
      renderRedactOverlayCanvas(redactRegions, redactSelectedId);
    }
  }, [canAnnotate, canRedact, annotateItems, annotateSelectedId, redactRegions, redactSelectedId, canvasDisplayScale, zoom, renderAnnotateOverlay, renderRedactOverlayCanvas]);

  useEffect(() => {
    if (!canRedact) return;
    const activeRegions = redactRegions.filter(r => r.active);
    const pCanvas = previewCanvas.current;
    const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    if (!pCanvas || !base || base.width <= 0 || base.height <= 0) return;
    if (activeRegions.length === 0) {
      if (isDefaultAdj(adj)) {
        const pctx = pCanvas.getContext("2d");
        pctx?.clearRect(0, 0, pCanvas.width, pCanvas.height);
      }
      return;
    }
    const raf = requestAnimationFrame(() => {
      const bctx = base.getContext("2d", { willReadFrequently: true });
      if (!bctx) return;
      const srcData = bctx.getImageData(0, 0, base.width, base.height);
      const redacted = applyRedactionsToRgba(srcData.data, base.width, base.height, activeRegions, redactStyle, redactStrength);
      if (pCanvas.width !== base.width || pCanvas.height !== base.height) {
        pCanvas.width = base.width;
        pCanvas.height = base.height;
      }
      pCanvas.getContext("2d")!.putImageData(new ImageData(redacted, base.width, base.height), 0, 0);
    });
    return () => cancelAnimationFrame(raf);
  }, [canRedact, redactRegions, redactStyle, redactStrength, docVersion, adj]);

  cancelAccidentalStrokeRef.current = () => {
    drawingRef.current = false;
    const ptrId = activeDrawingPointerIdRef.current;
    activeDrawingPointerIdRef.current = null;
    if (ptrId !== null && overlayCanvas.current?.hasPointerCapture?.(ptrId)) {
      try {
        overlayCanvas.current.releasePointerCapture(ptrId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    activeStrokeRef.current = [];
    lastPtRef.current = null;
    shapeStartRef.current = null;
    lassoPtsRef.current = [];
    cutoutLastPtRef.current = null;
    cutoutActiveStrokeRef.current = [];

    if (canCrop) {
      const prevCrop = strokeStartCropRectRef.current;
      setCropRect(prevCrop);
      if (prevCrop) {
        paintOverlay(null, (ctx, cw, ch) => drawCropPreview(ctx, cw, ch, prevCrop));
      } else {
        paintOverlay(null);
      }
    } else if (canAnnotate) {
      annotateDragRef.current = null;
      renderAnnotateOverlay(annotateItemsRef.current, annotateSelectedIdRef.current);
    } else if (canRedact) {
      redactDragRef.current = null;
      renderRedactOverlayCanvas(redactRegionsRef.current, redactSelectedIdRef.current);
    } else if (canPaintCutout) {
      replayCutoutTouchup(cutoutCommandIdxRef.current);
    } else if (!canPaintCutout && (tool === "brush" || tool === "eraser")) {
      replayMask(commandIdxRef.current);
      paintOverlay(null);
    } else if (!canPaintCutout && (tool === "box" || tool === "lasso")) {
      paintOverlay(null);
    } else if (!canPaintCutout && (tool === "clone" || tool === "heal")) {
      const active = retouchActiveRef.current;
      retouchActiveRef.current = null;
      if (active && imageCanvas.current) {
        const bctx = imageCanvas.current.getContext("2d");
        if (bctx) {
          const imgData = new ImageData(new Uint8ClampedArray(active.preStrokeRgba), active.width, active.height);
          bctx.putImageData(imgData, 0, 0);
        }
      }
      renderRetouchOverlay();
    }
  };

  const isRetouchTool = workspace === "restore" && (tool === "clone" || tool === "heal");
  const activeRetouchSettings = tool === "heal" ? retouchSettings.heal : retouchSettings.clone;
  const activeBrushSize = tool === "clone" || tool === "heal" ? activeRetouchSettings.brush : brush;

  const renderRetouchOverlay = useCallback(
    (targetPt?: Point | null) => {
      if (workspace !== "restore" || showResult || (tool !== "clone" && tool !== "heal")) {
        return;
      }
      const anchor = retouchSourceRef.current;
      if (!anchor) {
        paintOverlay(null);
        return;
      }
      const active = retouchActiveRef.current;
      const settings = tool === "heal" ? retouchSettings.heal : retouchSettings.clone;
      const pt = targetPt !== undefined ? targetPt : retouchHoverPtRef.current;
      let displaySource: Point = anchor;
      if (active && pt) {
        displaySource = { x: pt.x + active.offsetX, y: pt.y + active.offsetY };
      } else if (settings.aligned && retouchAlignedOffsetRef.current && pt) {
        displaySource = {
          x: pt.x + retouchAlignedOffsetRef.current.x,
          y: pt.y + retouchAlignedOffsetRef.current.y
        };
      }
      paintOverlay(null, (ctx, cw, ch) => {
        drawRetouchOverlay(ctx, cw, ch, displaySource, pt, active ? settings.brush : 0);
      });
    },
    [paintOverlay, retouchSettings, showResult, tool, workspace]
  );

  useEffect(() => {
    if (workspace === "restore" && !showResult && (tool === "clone" || tool === "heal")) {
      renderRetouchOverlay();
    } else if (workspace === "restore" && !showResult) {
      setPickingRetouchSource(false);
      paintOverlay(null);
    }
  }, [docVersion, paintOverlay, renderRetouchOverlay, showResult, tool, workspace, retouchSource]);

  const brushCursorEnabled = shouldShowBrushCursor({
    workspace,
    tool,
    cutoutActive,
    hasImage: Boolean(fileName),
    busy,
    showResult,
    spaceDown,
    isPanning: false,
    pickingSource: pickingRetouchSource,
    altDown
  });

  const hideBrushCursor = useCallback(() => {
    const ring = brushCursorRef.current;
    if (ring) ring.style.display = "none";
  }, []);

  const syncBrushCursor = useCallback(() => {
    const ring = brushCursorRef.current;
    const stage = stageRef.current;
    const canvas = overlayCanvas.current;
    const hover = brushCursorHoverRef.current;
    if (!ring || !stage || !canvas || !hover.active) {
      if (ring) ring.style.display = "none";
      return;
    }

    const visible = shouldShowBrushCursor({
      workspace,
      tool,
      cutoutActive,
      hasImage: Boolean(fileName),
      busy,
      showResult,
      spaceDown,
      isPanning: panningRef.current,
      pointerType: hover.pointerType,
      pickingSource: pickingRetouchSource,
      altDown
    });
    if (!visible) {
      ring.style.display = "none";
      return;
    }

    const activeBrushSize = workspace === "cutout" ? cutoutBrushSize : brush;
    const canvasRect = canvas.getBoundingClientRect();
    const diameter = computeBrushCursorDiameter(activeBrushSize, canvas.width, canvasRect.width);
    if (diameter <= 0) {
      ring.style.display = "none";
      return;
    }

    const stageRect = stage.getBoundingClientRect();
    const x = hover.clientX - stageRect.left;
    const y = hover.clientY - stageRect.top;
    ring.classList.toggle("is-clamped", isBrushCursorClamped(activeBrushSize, canvas.width, canvasRect.width));
    ring.style.width = `${diameter}px`;
    ring.style.height = `${diameter}px`;
    ring.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
    ring.style.display = "block";
  }, [activeBrushSize, altDown, brush, busy, cutoutActive, cutoutBrushSize, fileName, pickingRetouchSource, showResult, spaceDown, tool, workspace]);

  syncBrushCursorRef.current = syncBrushCursor;

  useEffect(() => {
    syncBrushCursor();
  }, [syncBrushCursor, zoom, pan, dimensions]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncBrushCursorRef.current();
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  function handleOverlayPointerEnter(e: React.PointerEvent<HTMLCanvasElement>) {
    brushCursorHoverRef.current = {
      active: e.pointerType !== "touch",
      clientX: e.clientX,
      clientY: e.clientY,
      pointerType: e.pointerType
    };
    syncBrushCursor();
  }

  function handleOverlayPointerLeave() {
    brushCursorHoverRef.current.active = false;
    hideBrushCursor();
  }

  function drawCutoutTouchupStroke(pts: Point[]) {
    const tCanvas = cutoutTouchupCanvasRef.current;
    if (!tCanvas || pts.length === 0) return;
    const ctx = tCanvas.getContext("2d", { willReadFrequently: true })!;
    const isKeep = cutoutBrushMode === "keep";
    drawStrokePath(ctx, pts, cutoutBrushSize, isKeep, 75, 100);
    cutoutHasTouchupRef.current = true;
    cutoutFullResDirtyRef.current = true;
    cutoutPreviewCtxRef.current?.invalidateTouchup();
    if (!cutoutHasTouchup) setCutoutHasTouchup(true);
    if (cutoutRafRef.current === null) {
      cutoutRafRef.current = requestAnimationFrame(() => {
        cutoutRafRef.current = null;
        renderCutoutPreview(cutoutFeather, cutoutThreshold);
      });
    }
  }

  function getMaskWorker(): Worker {
    if (!maskWorkerRef.current) {
      maskWorkerRef.current = new Worker(new URL("./worker/maskWorker.ts", import.meta.url), { type: "module" });
    }
    return maskWorkerRef.current;
  }

  function syncWorkerSourceImage(worker: Worker, base: HTMLCanvasElement, imageVersion: number) {
    if (workerImageVersionRef.current === imageVersion) return;
    const imgData = base.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, base.width, base.height);
    const buffer = imgData.data.buffer;
    worker.postMessage(
      {
        type: "setSourceImage",
        imageVersion,
        imageRgba: buffer,
        width: imgData.width,
        height: imgData.height
      },
      [buffer]
    );
    workerImageVersionRef.current = imageVersion;
  }

  function computeSelectionPatch(
    base: HTMLCanvasElement,
    seedX: number,
    seedY: number,
    tol: number,
    isContiguous: boolean,
    requestId: number,
    retried = false
  ): Promise<MaskPatch | null> {
    const pixelCount = base.width * base.height;
    if (pixelCount <= SELECTION_WORKER_PIXELS || typeof Worker === "undefined") {
      const { width, height, data } = base
        .getContext("2d", { willReadFrequently: true })!
        .getImageData(0, 0, base.width, base.height);
      const patch = isContiguous
        ? computeFloodFillMask(data, width, height, seedX, seedY, tol)
        : computeColorRangeMask(data, width, height, seedX, seedY, tol);
      return Promise.resolve(patch);
    }

    return new Promise((resolve, reject) => {
      const worker = getMaskWorker();
      const imageVersion = sourceImageVersionRef.current;
      syncWorkerSourceImage(worker, base, imageVersion);
      const onMessage = (event: MessageEvent) => {
        const msg = event.data;
        if (msg.requestId !== requestId) return;
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        if (msg.type === "patchResult") {
          resolve(msg.rect && msg.data ? { rect: msg.rect, data: new Uint8Array(msg.data) } : null);
        } else if (msg.type === "error") {
          if (msg.code === "IMAGE_VERSION_MISMATCH") {
            workerImageVersionRef.current = -1;
            if (!retried && sourceImageVersionRef.current === imageVersion) {
              computeSelectionPatch(base, seedX, seedY, tol, isContiguous, requestId, true).then(resolve, reject);
              return;
            }
          }
          reject(new Error(msg.message));
        }
      };
      const onError = (err: ErrorEvent) => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        workerImageVersionRef.current = -1;
        reject(new Error(err.message || "Mask worker failed."));
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage({
        type: isContiguous ? "floodFill" : "colorRange",
        requestId,
        imageVersion,
        seedX,
        seedY,
        tolerance: tol
      });
    });
  }

  async function runSelectionAtPoint(
    p: Point,
    activeTool: "wand" | "colorRange",
    mode: SelectionMode,
    tol: number,
    isContiguous: boolean
  ) {
    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    if (!base || !mask) return;

    pendingToleranceRef.current = null;
    toleranceInFlightRef.current = false;
    toleranceInFlightReqIdRef.current = 0;
    if (toleranceRafRef.current !== null) {
      cancelAnimationFrame(toleranceRafRef.current);
      toleranceRafRef.current = null;
    }

    const requestId = ++maskReqIdRef.current;
    const activeDocId = docIdRef.current;
    const useContiguous = activeTool === "wand" && isContiguous;

    // Snapshot mask before applying this selection so Tolerance slider can live-preview cleanly
    const snap = document.createElement("canvas");
    snap.width = mask.width;
    snap.height = mask.height;
    snap.getContext("2d")!.drawImage(mask, 0, 0);

    const patch = await computeSelectionPatch(base, p.x, p.y, tol, useContiguous, requestId);
    if (requestId !== maskReqIdRef.current || activeDocId !== docIdRef.current || !patch) return;

    const mctx = mask.getContext("2d", { willReadFrequently: true })!;
    const appliedRect = applyMaskPatchToCanvas(mctx, mask.width, mask.height, patch, mode);
    if (!appliedRect) return;

    const preSeedBounds = maskBoundsRef.current ? { ...maskBoundsRef.current } : null;
    preSeedMaskRef.current = snap;
    pushCommand({ kind: "patch", rect: patch.rect, data: patch.data, mode });
    lastSeedRef.current = {
      x: p.x,
      y: p.y,
      tool: activeTool,
      mode,
      contiguous: useContiguous,
      commandIndex: commandIdxRef.current,
      preSeedBounds,
      lastAppliedRect: appliedRect
    };

    if (mode === "add") {
      setMaskBounds(mergeBounds(preSeedBounds, appliedRect));
    } else {
      recomputeBoundsFromMask(preSeedBounds);
    }
    paintOverlay(appliedRect);
    const label = activeTool === "wand" ? "Wand" : "Color Range";
    setMessage(`${label} ${mode === "add" ? "selected" : "subtracted"} ${appliedRect.w}×${appliedRect.h} region (tolerance ${tol}%).`);
  }

  async function flushPendingTolerance() {
    if (toleranceInFlightRef.current) return;
    const nextTol = pendingToleranceRef.current;
    if (nextTol === null) return;
    pendingToleranceRef.current = null;

    const seed = lastSeedRef.current;
    const preMask = preSeedMaskRef.current;
    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    if (
      !seed ||
      !preMask ||
      !base ||
      !mask ||
      busyRef.current ||
      showResultRef.current ||
      seed.tool !== toolRef.current ||
      seed.commandIndex !== commandIdxRef.current ||
      commandIdxRef.current <= 0
    ) {
      return;
    }

    const requestId = ++maskReqIdRef.current;
    const activeDocId = docIdRef.current;
    toleranceInFlightRef.current = true;
    toleranceInFlightReqIdRef.current = requestId;

    try {
      const patch = await computeSelectionPatch(base, seed.x, seed.y, nextTol, seed.contiguous, requestId);
      if (
        requestId !== maskReqIdRef.current ||
        activeDocId !== docIdRef.current ||
        lastSeedRef.current !== seed ||
        !patch
      ) {
        return;
      }

      const nextRect = clampRect(patch.rect, mask.width, mask.height);
      const dirtyRect = nextRect ? mergeBounds(seed.lastAppliedRect, nextRect) : seed.lastAppliedRect;
      const mctx = mask.getContext("2d", { willReadFrequently: true })!;
      mctx.drawImage(
        preMask,
        dirtyRect.x,
        dirtyRect.y,
        dirtyRect.w,
        dirtyRect.h,
        dirtyRect.x,
        dirtyRect.y,
        dirtyRect.w,
        dirtyRect.h
      );
      const appliedRect = applyMaskPatchToCanvas(mctx, mask.width, mask.height, patch, seed.mode);
      if (appliedRect) {
        seed.lastAppliedRect = appliedRect;
      }

      commandsRef.current[commandIdxRef.current - 1] = {
        kind: "patch",
        rect: patch.rect,
        data: patch.data,
        mode: seed.mode
      };
      if (docRef.current) docRef.current.mask.commands = commandsRef.current;
      invalidateMaskProxy();
      if (seed.mode === "add") {
        setMaskBounds(appliedRect ? mergeBounds(seed.preSeedBounds, appliedRect) : seed.preSeedBounds);
      } else {
        recomputeBoundsFromMask(seed.preSeedBounds);
      }
      paintOverlay(dirtyRect);
    } catch {
      // Ignore superseded or failed live-preview updates; active seed state remains intact.
    } finally {
      if (toleranceInFlightReqIdRef.current === requestId) {
        toleranceInFlightRef.current = false;
        toleranceInFlightReqIdRef.current = 0;
      }
      if (
        pendingToleranceRef.current !== null &&
        lastSeedRef.current === seed &&
        activeDocId === docIdRef.current
      ) {
        void flushPendingTolerance();
      }
    }
  }

  function handleToleranceChange(nextTol: number) {
    setTolerance(nextTol);
    const seed = lastSeedRef.current;
    const preMask = preSeedMaskRef.current;
    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    if (
      !seed ||
      !preMask ||
      !base ||
      !mask ||
      busy ||
      showResult ||
      seed.tool !== tool ||
      seed.commandIndex !== commandIdxRef.current ||
      commandIdxRef.current <= 0
    ) {
      return;
    }

    pendingToleranceRef.current = nextTol;
    if (toleranceInFlightRef.current) {
      return;
    }
    if (toleranceRafRef.current === null) {
      toleranceRafRef.current = requestAnimationFrame(() => {
        toleranceRafRef.current = null;
        void flushPendingTolerance();
      });
    }
  }

  async function runMorphOp(op: MorphOp) {
    const mask = maskCanvas.current;
    if (!mask || !fileName || busy || showResult) return;
    const currentBounds = maskBoundsRef.current;
    if (!currentBounds) {
      setMessage("Select a mask region first before refining.");
      return;
    }

    clearActiveSeed();
    const requestId = ++maskReqIdRef.current;
    const activeDocId = docIdRef.current;
    const mctx = mask.getContext("2d", { willReadFrequently: true })!;
    const r = morphRadius;
    const dirtyRect = computeMorphDirtyRect(currentBounds, mask.width, mask.height, op, r);
    if (!dirtyRect) return;

    let nextBounds: Rect | null = null;

    if (mask.width * mask.height <= LARGE_IMAGE_PIXELS) {
      const res = applyMorphToCanvas(mctx, mask.width, mask.height, op, r, currentBounds);
      if (!res.dirtyRect) return;
      nextBounds = res.nextBounds;
    } else {
      const roiImg = mctx.getImageData(dirtyRect.x, dirtyRect.y, dirtyRect.w, dirtyRect.h);
      const roiBuf = roiImg.data.buffer;
      const res = await new Promise<{ rgba: ArrayBuffer; dirtyRect: Rect; nextBounds: Rect | null }>((resolve, reject) => {
        const worker = getMaskWorker();
        const onMessage = (event: MessageEvent) => {
          const msg = event.data;
          if (msg.requestId !== requestId) return;
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
          if (msg.type === "morphResult") {
            resolve({ rgba: msg.rgba, dirtyRect: msg.dirtyRect, nextBounds: msg.nextBounds });
          } else if (msg.type === "error") {
            reject(new Error(msg.message));
          }
        };
        const onError = (err: ErrorEvent) => {
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
          reject(new Error(err.message || "Mask worker failed."));
        };
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
        worker.postMessage(
          {
            type: "morph",
            requestId,
            roiRgba: roiBuf,
            dirtyRect,
            op,
            radius: r
          },
          [roiBuf]
        );
      });
      if (requestId !== maskReqIdRef.current || activeDocId !== docIdRef.current) return;
      mctx.putImageData(
        new ImageData(new Uint8ClampedArray(res.rgba), res.dirtyRect.w, res.dirtyRect.h),
        res.dirtyRect.x,
        res.dirtyRect.y
      );
      nextBounds = res.nextBounds;
    }

    setMaskBounds(nextBounds);
    pushCommand({ kind: "morph", op, radius: r });
    paintOverlay(dirtyRect);
    const opLabel =
      op === "grow"
        ? `Grew mask by ${r}px.`
        : op === "shrink"
          ? `Shrank mask by ${r}px.`
          : op === "smooth"
            ? `Smoothed mask (radius ${r}px).`
            : "Filled interior mask holes.";
    setMessage(opLabel);
  }

  function startStagePointer(e: React.PointerEvent<HTMLDivElement>) {
    const targetEl = e.target as HTMLElement | null;
    const isTextOverlayTarget = Boolean(targetEl?.closest?.(".oncanvas-text-wrap"));
    if (
      !shouldStartStagePan({
        hasImage: Boolean(fileName),
        busy,
        button: e.button,
        spaceDown,
        showResult,
        canPaint,
        canCrop: canInteractiveEdit,
        isHandPan,
        isTextOverlayTarget
      })
    ) {
      return;
    }
    if (e.button === 1) e.preventDefault();
    panningRef.current = true;
    setIsPanning(true);
    panStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function moveStagePointer(e: React.PointerEvent<HTMLDivElement>) {
    if (!panningRef.current) return;
    setPan({ x: e.clientX - panStartRef.current.x, y: e.clientY - panStartRef.current.y });
  }

  function endStagePointer() {
    if (!panningRef.current) return;
    panningRef.current = false;
    setIsPanning(false);
  }

  function toggleEyedropper(target: NonNullable<EyedropperTarget>) {
    if (!fileName || busy || showResult) return;
    const next = eyedropperTarget === target ? null : target;
    setEyedropperTarget(next);
    if (next === "wb") {
      setActiveEditSection("color");
      setMessage("White balance eyedropper active: click a neutral gray or white area on the canvas (Esc to cancel).");
    } else if (next) {
      setMessage("Color eyedropper active: click any pixel on the canvas to sample its color (Esc to cancel).");
    } else {
      setMessage("Eyedropper cancelled.");
    }
  }

  function handleEyedropperSample(p: Point, target: NonNullable<EyedropperTarget>) {
    const srcCanvas =
      target === "wb"
        ? docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current
        : imageCanvas.current;
    if (!srcCanvas || srcCanvas.width <= 0 || srcCanvas.height <= 0) {
      setEyedropperTarget(null);
      return;
    }

    const ctx = srcCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      setEyedropperTarget(null);
      return;
    }

    const px = Math.max(0, Math.min(srcCanvas.width - 1, Math.floor(p.x)));
    const py = Math.max(0, Math.min(srcCanvas.height - 1, Math.floor(p.y)));

    if (target === "wb") {
      // Average a 3x3 neighborhood to reduce film-grain noise when calibrating white balance
      const x0 = Math.max(0, px - 1);
      const y0 = Math.max(0, py - 1);
      const sw = Math.min(srcCanvas.width - x0, 3);
      const sh = Math.min(srcCanvas.height - y0, 3);
      const data = ctx.getImageData(x0, y0, sw, sh).data;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        sumR += data[i];
        sumG += data[i + 1];
        sumB += data[i + 2];
        count += 1;
      }
      if (count > 0) {
        const { temperature, tint } = computeWhiteBalanceFromSample(
          sumR / count,
          sumG / count,
          sumB / count
        );
        setActiveEditSection("color");
        setAdj(a => ({ ...a, temperature, tint }));
        setEditShowBefore(false);
        setMessage(
          `White balance calibrated from canvas (Temp ${formatSignedValue(temperature)}, Tint ${formatSignedValue(tint)}).`
        );
      }
      setEyedropperTarget(null);
      return;
    }

    const pixel = ctx.getImageData(px, py, 1, 1).data;
    const hex = rgbToHex(pixel[0], pixel[1], pixel[2]);
    let label = "color";
    if (target === "textColor") {
      setTextColor(hex);
      label = "Text fill";
    } else if (target === "textStroke") {
      setTextStroke(hex);
      label = "Text outline";
    } else if (target === "frameColor") {
      setFrameColor(hex);
      label = "Frame";
    } else if (target === "expandSolid") {
      setExpandSolid(hex);
      label = "Outpaint fill";
    } else if (target === "cutoutCustomBg") {
      setCutoutSolidColor(hex);
      label = "Cutout backdrop";
    } else if (target === "annotateStroke") {
      setAnnotateStrokeColor(hex);
      if (annotateSelectedIdRef.current) {
        const next = annotateItemsRef.current.map(i =>
          i.id === annotateSelectedIdRef.current ? { ...i, strokeColor: hex } : i
        );
        commitAnnotateStage(next, annotateSelectedIdRef.current);
      }
      label = "Annotation stroke";
    } else if (target === "annotateFill") {
      setAnnotateFillColor(hex);
      setAnnotateFillEnabled(true);
      if (annotateSelectedIdRef.current) {
        const next = annotateItemsRef.current.map(i =>
          i.id === annotateSelectedIdRef.current ? { ...i, fillColor: hex, fillEnabled: true } : i
        );
        commitAnnotateStage(next, annotateSelectedIdRef.current);
      }
      label = "Annotation fill";
    }
    setEyedropperTarget(null);
    setMessage(`Sampled ${hex} for ${label}.`);
  }

  function commitPresetForm() {
    const trimmed = presetNameDraft.trim();
    if (!trimmed) return;
    if (presetEditorMode === "save") {
      const created = createCustomPreset(trimmed, adj);
      const next = [...customPresets, created];
      setCustomPresets(next);
      const saved = saveCustomPresets(next);
      setPresetEditorMode(null);
      setPresetNameDraft("");
      setMessage(
        saved
          ? `Saved color preset "${created.name}". Available in Edit and Batch.`
          : `Added preset "${created.name}" for this session (localStorage unavailable).`
      );
    } else if (presetEditorMode === "rename" && matchedCustomPreset) {
      const next = renameCustomPreset(customPresets, matchedCustomPreset.id, trimmed);
      setCustomPresets(next);
      saveCustomPresets(next);
      setPresetEditorMode(null);
      setPresetNameDraft("");
      setMessage(`Renamed preset to "${trimmed}".`);
    }
  }

  function handleDeleteCustomPreset(id: string) {
    const target = customPresets.find(p => p.id === id);
    if (!target) return;
    const next = deleteCustomPreset(customPresets, id);
    setCustomPresets(next);
    saveCustomPresets(next);
    setPresetEditorMode(null);
    setMessage(`Deleted custom preset "${target.name}".`);
  }

  function startPointer(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.pointerType === "touch") {
      brushCursorHoverRef.current.active = false;
      brushCursorHoverRef.current.pointerType = "touch";
      hideBrushCursor();
    } else {
      brushCursorHoverRef.current = {
        active: true,
        clientX: e.clientX,
        clientY: e.clientY,
        pointerType: e.pointerType
      };
    }
    if (!maskCanvas.current || busy) return;
    if (
      e.pointerType === "touch" &&
      (pinchActiveRef.current || suppressSingleTouchUntilAllUpRef.current || activeTouchPointersRef.current.size > 1)
    ) {
      return;
    }
    if (eyedropperTarget && !spaceDown && e.button === 0) {
      e.stopPropagation();
      const p = pointerPosition(e);
      handleEyedropperSample(p, eyedropperTarget);
      return;
    }
    if (spaceDown || e.button === 1 || isHandPan || (!canPaint && !canInteractiveEdit)) {
      return;
    }

    const p = pointerPosition(e);

    if (!canPaintCutout && canPaint && tool === "object") {
      if (e.button !== 0 && e.button !== 2) return;
      e.preventDefault();
      const label: 0 | 1 =
        e.button === 2 || e.altKey ? 0 : segmentPromptMode === "include" ? 1 : 0;
      const nextPoints: SegmentPromptPoint[] = [...segmentPointsRef.current, { x: p.x, y: p.y, label }];
      void runSegmentForPoints(nextPoints);
      return;
    }

    if (!canPaintCutout && canPaint && (tool === "wand" || tool === "colorRange")) {
      const effectiveMode: SelectionMode = e.altKey ? "subtract" : selectionMode;
      void runSelectionAtPoint(p, tool, effectiveMode, tolerance, contiguous);
      return;
    }

    if (!canPaintCutout && canPaint && (tool === "clone" || tool === "heal")) {
      if (e.altKey || pickingRetouchSource) {
        const clampedPt: Point = {
          x: Math.max(0, Math.min(maskCanvas.current.width - 1, Math.round(p.x))),
          y: Math.max(0, Math.min(maskCanvas.current.height - 1, Math.round(p.y)))
        };
        retouchSourceRef.current = clampedPt;
        retouchAlignedOffsetRef.current = null;
        retouchHoverPtRef.current = clampedPt;
        setRetouchSource(clampedPt);
        setPickingRetouchSource(false);
        setMessage(`Retouch source set at (${clampedPt.x}, ${clampedPt.y}). Drag on the canvas to ${tool === "clone" ? "clone" : "heal"}.`);
        renderRetouchOverlay(clampedPt);
        return;
      }

      if (!retouchSourceRef.current) {
        setMessage("Set a source point first: Alt+click on the canvas or click Pick source.");
        return;
      }

      const base = imageCanvas.current;
      if (!base) return;
      const bctx = base.getContext("2d", { willReadFrequently: true });
      if (!bctx) return;

      clearActiveSeed();
      drawingRef.current = true;
      strokeStartTimeRef.current = performance.now();
      activeDrawingPointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture(e.pointerId);

      const settings = tool === "heal" ? retouchSettings.heal : retouchSettings.clone;
      const anchor = retouchSourceRef.current;
      let offsetX: number;
      let offsetY: number;
      if (settings.aligned && retouchAlignedOffsetRef.current) {
        offsetX = retouchAlignedOffsetRef.current.x;
        offsetY = retouchAlignedOffsetRef.current.y;
      } else {
        offsetX = anchor.x - p.x;
        offsetY = anchor.y - p.y;
        if (settings.aligned) {
          retouchAlignedOffsetRef.current = { x: offsetX, y: offsetY };
        }
      }

      const w = base.width;
      const h = base.height;
      const preStrokeRgba = new Uint8ClampedArray(bctx.getImageData(0, 0, w, h).data);
      const workingRgba = new Uint8ClampedArray(preStrokeRgba);
      const maskAlpha = new Uint8Array(w * h);

      const dirty = applyCloneDab(preStrokeRgba, workingRgba, {
        width: w,
        height: h,
        dstX: p.x,
        dstY: p.y,
        srcX: p.x + offsetX,
        srcY: p.y + offsetY,
        radius: Math.max(0.5, settings.brush / 2),
        hardness: settings.hardness,
        opacity: settings.opacity,
        maskAlpha,
        baseRgba: preStrokeRgba
      });

      if (dirty) {
        const patch = new ImageData(dirty.w, dirty.h);
        for (let row = 0; row < dirty.h; row++) {
          const srcStart = ((dirty.y + row) * w + dirty.x) * 4;
          patch.data.set(workingRgba.subarray(srcStart, srcStart + dirty.w * 4), row * dirty.w * 4);
        }
        bctx.putImageData(patch, dirty.x, dirty.y);
      }

      retouchActiveRef.current = {
        tool,
        width: w,
        height: h,
        offsetX,
        offsetY,
        preStrokeRgba,
        workingRgba,
        maskAlpha,
        strokeBounds: dirty,
        lastPt: p,
        docId: docIdRef.current
      };
      retouchHoverPtRef.current = p;
      renderRetouchOverlay(p);
      return;
    }

    clearActiveSeed();
    drawingRef.current = true;
    strokeStartTimeRef.current = performance.now();
    strokeStartCropRectRef.current = cropRectRef.current;
    activeDrawingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (canPaintCutout) {
      cutoutLastPtRef.current = p;
      cutoutActiveStrokeRef.current = [p];
      drawCutoutTouchupStroke([p]);
      return;
    }

    if (canCrop) {
      const renderedScale = getOverlayRenderedScale();
      const current = cropRectRef.current;
      const target = hitTestCrop(p, current, renderedScale);
      if (current && target === "move") {
        cropDragRef.current = { mode: "move", startPoint: p, startRect: current };
        setCropCursor("grabbing");
      } else if (current && target !== "outside" && target !== "move") {
        cropDragRef.current = { mode: "resize", handle: target, startRect: current };
        setCropCursor(cursorForCropTarget(target, true));
      } else {
        cropDragRef.current = { mode: "create", startPoint: p, previousRect: current };
        setCropCursor("crosshair");
      }
      return;
    }

    if (canAnnotate) {
      const hit = hitTestAnnotation(p, annotateItemsRef.current, getOverlayRenderedScale(), annotateSelectedIdRef.current);
      if (hit) {
        const targetItem = annotateItemsRef.current.find(i => i.id === hit.id);
        if (targetItem) {
          annotateSelectedIdRef.current = hit.id;
          setAnnotateSelectedId(hit.id);
          if (hit.handle === "move") {
            annotateDragRef.current = { mode: "move", id: hit.id, startPoint: p, origItem: targetItem };
            setAnnotateCursor("grabbing");
          } else {
            annotateDragRef.current = { mode: "resize", id: hit.id, handle: hit.handle, origItem: targetItem };
            setAnnotateCursor("nwse-resize");
          }
          renderAnnotateOverlay(annotateItemsRef.current, hit.id);
          return;
        }
      }
      const nextCalloutNum =
        annotateItemsRef.current.filter(i => i.kind === "callout").length + 1;
      const newItem: AnnotationItem = {
        id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: annotateTool,
        x1: p.x,
        y1: p.y,
        x2: annotateTool === "callout" ? p.x + 18 : p.x,
        y2: p.y,
        points: annotateTool === "highlighter" ? [p] : undefined,
        strokeColor: annotateStrokeColor,
        fillColor: annotateFillColor,
        fillEnabled: annotateFillEnabled,
        strokeWidth: annotateStrokeWidth,
        opacity: annotateOpacity,
        calloutNumber: annotateTool === "callout" ? nextCalloutNum : undefined
      };
      annotateDragRef.current = { mode: "create", item: newItem, startPoint: p };
      annotateSelectedIdRef.current = newItem.id;
      setAnnotateSelectedId(newItem.id);
      renderAnnotateOverlay([...annotateItemsRef.current, newItem], newItem.id);
      return;
    }

    if (canRedact) {
      const hit = hitTestRedaction(p, redactRegionsRef.current, getOverlayRenderedScale(), redactSelectedIdRef.current);
      if (hit && hit.handle === "toggle") {
        drawingRef.current = false;
        activeDrawingPointerIdRef.current = null;
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore if capture was not active.
        }
        const next = redactRegionsRef.current.map(r =>
          r.id === hit.id ? { ...r, active: !r.active } : r
        );
        commitRedactStage(next, hit.id);
        return;
      }
      if (hit) {
        const targetRegion = redactRegionsRef.current.find(r => r.id === hit.id);
        if (targetRegion) {
          redactSelectedIdRef.current = hit.id;
          setRedactSelectedId(hit.id);
          if (hit.handle === "move") {
            redactDragRef.current = { mode: "move", id: hit.id, startPoint: p, origRegion: targetRegion };
            setRedactCursor("grabbing");
          } else {
            redactDragRef.current = { mode: "resize", id: hit.id, handle: hit.handle, origRegion: targetRegion };
            setRedactCursor("nwse-resize");
          }
          renderRedactOverlayCanvas(redactRegionsRef.current, hit.id);
          return;
        }
      }
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      const newRegion: RedactionRegion = {
        id: `red-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: redactTool,
        rect: redactTool === "brush" ? computeBrushBounds([p], redactBrushSize, cw, ch) : { x: Math.round(p.x), y: Math.round(p.y), w: 0, h: 0 },
        points: redactTool === "brush" ? [p] : undefined,
        brushSize: redactTool === "brush" ? redactBrushSize : undefined,
        active: true,
        source: "manual"
      };
      redactDragRef.current = { mode: "create", region: newRegion, startPoint: p };
      redactSelectedIdRef.current = newRegion.id;
      setRedactSelectedId(newRegion.id);
      renderRedactOverlayCanvas([...redactRegionsRef.current, newRegion], newRegion.id);
      return;
    }

    if (tool === "brush" || tool === "eraser") {
      lastPtRef.current = p;
      activeStrokeRef.current = [p];
      const ctx = maskCanvas.current.getContext("2d")!;
      drawDab(ctx, p.x, p.y, brush / 2, tool === "eraser", hardness, opacity);
      const r = Math.ceil(brush / 2) + 2;
      const dirty: Rect = { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
      if (tool === "brush") setMaskBounds(mergeBounds(maskBoundsRef.current, dirty));
      paintOverlay(dirty);
    } else if (tool === "box") {
      shapeStartRef.current = p;
    } else if (tool === "lasso") {
      lassoPtsRef.current = [p];
    }
  }

  function movePointer(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.pointerType === "touch" && (pinchActiveRef.current || suppressSingleTouchUntilAllUpRef.current)) {
      return;
    }
    brushCursorHoverRef.current = {
      active: e.pointerType !== "touch",
      clientX: e.clientX,
      clientY: e.clientY,
      pointerType: e.pointerType
    };
    syncBrushCursor();
    if (panningRef.current) return;
    if (!drawingRef.current || !maskCanvas.current) {
      if (canCrop && !spaceDown && maskCanvas.current) {
        const p = pointerPosition(e);
        const target = hitTestCrop(p, cropRectRef.current, getOverlayRenderedScale());
        const nextCursor = cursorForCropTarget(target, false);
        setCropCursor(prev => (prev === nextCursor ? prev : nextCursor));
      } else if (canAnnotate && !spaceDown && maskCanvas.current) {
        const p = pointerPosition(e);
        const hit = hitTestAnnotation(p, annotateItemsRef.current, getOverlayRenderedScale(), annotateSelectedIdRef.current);
        const nextCursor = !hit ? "crosshair" : hit.handle === "move" ? "grab" : "nwse-resize";
        setAnnotateCursor(prev => (prev === nextCursor ? prev : nextCursor));
      } else if (canRedact && !spaceDown && maskCanvas.current) {
        const p = pointerPosition(e);
        const hit = hitTestRedaction(p, redactRegionsRef.current, getOverlayRenderedScale(), redactSelectedIdRef.current);
        const nextCursor = !hit ? "crosshair" : hit.handle === "toggle" ? "pointer" : hit.handle === "move" ? "grab" : "nwse-resize";
        setRedactCursor(prev => (prev === nextCursor ? prev : nextCursor));
      } else if (!canPaintCutout && canPaint && (tool === "clone" || tool === "heal") && retouchSourceRef.current && maskCanvas.current) {
        const p = pointerPosition(e);
        retouchHoverPtRef.current = p;
        renderRetouchOverlay(p);
      }
      return;
    }
    const p = pointerPosition(e);

    if (!canPaintCutout && (tool === "clone" || tool === "heal")) {
      const active = retouchActiveRef.current;
      const base = imageCanvas.current;
      if (!active || !base) return;
      const prev = active.lastPt;
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy < 2) return;

      const settings = active.tool === "heal" ? retouchSettings.heal : retouchSettings.clone;
      const dirty = applyCloneStrokeSegment(
        active.preStrokeRgba,
        active.workingRgba,
        active.width,
        active.height,
        prev.x,
        prev.y,
        p.x,
        p.y,
        active.offsetX,
        active.offsetY,
        settings.brush,
        settings.hardness,
        settings.opacity,
        active.maskAlpha,
        active.preStrokeRgba
      );
      active.lastPt = p;
      retouchHoverPtRef.current = p;
      if (dirty) {
        active.strokeBounds = mergeBounds(active.strokeBounds, dirty);
        const bctx = base.getContext("2d");
        if (bctx) {
          const patch = new ImageData(dirty.w, dirty.h);
          for (let row = 0; row < dirty.h; row++) {
            const srcStart = ((dirty.y + row) * active.width + dirty.x) * 4;
            patch.data.set(active.workingRgba.subarray(srcStart, srcStart + dirty.w * 4), row * dirty.w * 4);
          }
          bctx.putImageData(patch, dirty.x, dirty.y);
        }
      }
      renderRetouchOverlay(p);
      return;
    }

    if (canPaintCutout) {
      const prev = cutoutLastPtRef.current || p;
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy < 4) return;
      cutoutLastPtRef.current = p;
      cutoutActiveStrokeRef.current.push(p);
      drawCutoutTouchupStroke([prev, p]);
      return;
    }

    if (canCrop) {
      const drag = cropDragRef.current;
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      if (drag) {
        const activeRatio = getActiveCropRatio(cw, ch);
        let next: Rect;
        if (drag.mode === "move") {
          next = moveCropRect(drag.startRect, p.x - drag.startPoint.x, p.y - drag.startPoint.y, cw, ch);
        } else if (drag.mode === "resize") {
          next = resizeCropRect(drag.startRect, drag.handle, p, cw, ch, activeRatio);
        } else {
          next = createCropRectFromDrag(drag.startPoint, p, cw, ch, activeRatio);
        }
        updateActiveCropRect(next);
      }
      return;
    }

    if (canAnnotate) {
      const drag = annotateDragRef.current;
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      if (!drag) return;
      if (drag.mode === "create") {
        if (drag.item.kind === "highlighter") {
          const pts = drag.item.points ?? [drag.startPoint];
          const last = pts[pts.length - 1];
          if (!last || (p.x - last.x) ** 2 + (p.y - last.y) ** 2 >= 4) {
            pts.push(p);
          }
          drag.item = { ...drag.item, x2: p.x, y2: p.y, points: pts };
        } else {
          drag.item = { ...drag.item, x2: p.x, y2: p.y };
        }
        renderAnnotateOverlay([...annotateItemsRef.current, drag.item], drag.item.id);
      } else if (drag.mode === "move") {
        const moved = moveAnnotation(drag.origItem, p.x - drag.startPoint.x, p.y - drag.startPoint.y, cw, ch);
        const next = annotateItemsRef.current.map(i => (i.id === drag.id ? moved : i));
        annotateItemsRef.current = next;
        renderAnnotateOverlay(next, drag.id);
      } else if (drag.mode === "resize") {
        const resized = resizeAnnotation(drag.origItem, drag.handle, p, cw, ch);
        const next = annotateItemsRef.current.map(i => (i.id === drag.id ? resized : i));
        annotateItemsRef.current = next;
        renderAnnotateOverlay(next, drag.id);
      }
      return;
    }

    if (canRedact) {
      const drag = redactDragRef.current;
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      if (!drag) return;
      if (drag.mode === "create") {
        if (drag.region.kind === "brush") {
          const pts = drag.region.points ?? [drag.startPoint];
          const last = pts[pts.length - 1];
          if (!last || (p.x - last.x) ** 2 + (p.y - last.y) ** 2 >= 4) {
            pts.push(p);
          }
          drag.region = {
            ...drag.region,
            points: pts,
            rect: computeBrushBounds(pts, drag.region.brushSize ?? redactBrushSize, cw, ch)
          };
        } else {
          drag.region = { ...drag.region, rect: normalizeBox(drag.startPoint, p, cw, ch) };
        }
        renderRedactOverlayCanvas([...redactRegionsRef.current, drag.region], drag.region.id);
      } else if (drag.mode === "move") {
        const moved = moveRedaction(drag.origRegion, p.x - drag.startPoint.x, p.y - drag.startPoint.y, cw, ch);
        const next = redactRegionsRef.current.map(r => (r.id === drag.id ? moved : r));
        redactRegionsRef.current = next;
        renderRedactOverlayCanvas(next, drag.id);
      } else if (drag.mode === "resize") {
        const resized = resizeRedaction(drag.origRegion, drag.handle, p, cw, ch);
        const next = redactRegionsRef.current.map(r => (r.id === drag.id ? resized : r));
        redactRegionsRef.current = next;
        renderRedactOverlayCanvas(next, drag.id);
      }
      return;
    }

    if (tool === "brush" || tool === "eraser") {
      const prev = lastPtRef.current || p;
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy < 4) return;

      const ctx = maskCanvas.current.getContext("2d")!;
      drawStrokePath(ctx, [prev, p], brush, tool === "eraser", hardness, opacity);
      lastPtRef.current = p;
      activeStrokeRef.current.push(p);

      const pad = Math.ceil(brush / 2) + 2;
      const minX = Math.min(prev.x, p.x) - pad;
      const minY = Math.min(prev.y, p.y) - pad;
      const maxX = Math.max(prev.x, p.x) + pad;
      const maxY = Math.max(prev.y, p.y) + pad;
      const dirty: Rect = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
      if (tool === "brush") setMaskBounds(mergeBounds(maskBoundsRef.current, dirty));
      paintOverlay(dirty);
    } else if (tool === "box" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      paintOverlay(null, (ctx, cw) => {
        ctx.save();
        ctx.fillStyle = "rgba(255, 65, 75, 0.42)";
        ctx.strokeStyle = "#ff5965";
        ctx.lineWidth = Math.max(2, cw / 500);
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
      });
    } else if (tool === "lasso") {
      const pts = lassoPtsRef.current;
      const last = pts[pts.length - 1];
      if (!last || (p.x - last.x) ** 2 + (p.y - last.y) ** 2 >= 4) pts.push(p);
      paintOverlay(null, (ctx, cw) => {
        if (pts.length < 2) return;
        ctx.save();
        ctx.strokeStyle = "#ff5965";
        ctx.fillStyle = "rgba(255, 65, 75, 0.28)";
        ctx.lineWidth = Math.max(2, cw / 500);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      });
    }
  }

  function endPointer(e: React.PointerEvent<HTMLCanvasElement>) {
    if (activeDrawingPointerIdRef.current === e.pointerId) {
      activeDrawingPointerIdRef.current = null;
    }
    if (e.pointerType === "touch" && (pinchActiveRef.current || suppressSingleTouchUntilAllUpRef.current)) {
      return;
    }
    if (!drawingRef.current || !maskCanvas.current) return;
    drawingRef.current = false;
    const p = pointerPosition(e);

    if (canPaintCutout) {
      cutoutLastPtRef.current = null;
      const pts = cutoutActiveStrokeRef.current;
      cutoutActiveStrokeRef.current = [];
      if (pts.length > 0) {
        pushCutoutCommand({ kind: "stroke", mode: cutoutBrushMode, size: cutoutBrushSize, points: pts });
      }
      if (cutoutRafRef.current !== null) {
        cancelAnimationFrame(cutoutRafRef.current);
        cutoutRafRef.current = null;
      }
      renderCutoutPreview(cutoutFeather, cutoutThreshold);
      return;
    }

    const mctx = maskCanvas.current.getContext("2d")!;

    if (canCrop) {
      const drag = cropDragRef.current;
      cropDragRef.current = null;
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      if (drag) {
        const activeRatio = getActiveCropRatio(cw, ch);
        if (drag.mode === "create") {
          const r = createCropRectFromDrag(drag.startPoint, p, cw, ch, activeRatio);
          if (r.w >= MIN_CROP_SIZE && r.h >= MIN_CROP_SIZE) {
            updateActiveCropRect(r);
            setMessage(`Crop region: ${r.w} × ${r.h} px. Press Enter or click Apply crop.`);
          } else {
            const fallback = drag.previousRect ?? createInitialCropRect(cw, ch, activeRatio);
            updateActiveCropRect(fallback);
          }
        } else {
          const finalRect = cropRectRef.current;
          if (finalRect) {
            setMessage(`Crop region: ${finalRect.w} × ${finalRect.h} px. Press Enter or click Apply crop.`);
          }
        }
      }
      const nextTarget = hitTestCrop(p, cropRectRef.current, getOverlayRenderedScale());
      setCropCursor(cursorForCropTarget(nextTarget, false));
      return;
    }

    if (canAnnotate) {
      const drag = annotateDragRef.current;
      annotateDragRef.current = null;
      if (!drag) return;
      if (drag.mode === "create") {
        const dist = Math.hypot(drag.item.x2 - drag.item.x1, drag.item.y2 - drag.item.y1);
        const valid =
          drag.item.kind === "callout" ||
          drag.item.kind === "highlighter" ||
          dist >= MIN_SHAPE_SIZE;
        if (valid) {
          const next = [...annotateItemsRef.current, drag.item];
          commitAnnotateStage(next, drag.item.id);
          setMessage(`Added ${drag.item.kind} annotation (${next.length} staged). Click Apply to commit.`);
        } else {
          annotateSelectedIdRef.current = null;
          setAnnotateSelectedId(null);
          renderAnnotateOverlay(annotateItemsRef.current, null);
        }
      } else {
        commitAnnotateStage(annotateItemsRef.current, drag.id);
      }
      setAnnotateCursor("crosshair");
      return;
    }

    if (canRedact) {
      const drag = redactDragRef.current;
      redactDragRef.current = null;
      if (!drag) return;
      if (drag.mode === "create") {
        const valid =
          drag.region.kind === "brush"
            ? Boolean(drag.region.points && drag.region.points.length > 0)
            : drag.region.rect.w >= MIN_SHAPE_SIZE && drag.region.rect.h >= MIN_SHAPE_SIZE;
        if (valid) {
          const next = [...redactRegionsRef.current, drag.region];
          commitRedactStage(next, drag.region.id);
          const activeCount = next.filter(r => r.active).length;
          setMessage(`${activeCount} active redaction ${activeCount === 1 ? "region" : "regions"}. Click Apply to permanently overwrite.`);
        } else {
          redactSelectedIdRef.current = null;
          setRedactSelectedId(null);
          renderRedactOverlayCanvas(redactRegionsRef.current, null);
        }
      } else {
        commitRedactStage(redactRegionsRef.current, drag.id);
      }
      setRedactCursor("crosshair");
      return;
    }

    if (!canPaintCutout && (tool === "clone" || tool === "heal")) {
      const active = retouchActiveRef.current;
      retouchActiveRef.current = null;
      if (!active || !active.strokeBounds) {
        renderRetouchOverlay(p);
        return;
      }

      const currentState = docStatesRef.current[docStateIdxRef.current];
      const currentCrop = currentState?.crop;
      let existingMaskCopy: HTMLCanvasElement | undefined;
      if (maskBoundsRef.current && maskCanvas.current) {
        existingMaskCopy = document.createElement("canvas");
        existingMaskCopy.width = maskCanvas.current.width;
        existingMaskCopy.height = maskCanvas.current.height;
        existingMaskCopy.getContext("2d")!.drawImage(maskCanvas.current, 0, 0);
      }

      if (active.tool === "clone") {
        const scratch = document.createElement("canvas");
        scratch.width = active.width;
        scratch.height = active.height;
        const sctx = scratch.getContext("2d")!;
        sctx.putImageData(new ImageData(new Uint8ClampedArray(active.workingRgba), active.width, active.height), 0, 0);
        pushDocumentState(
          scratch,
          { id: String(Date.now()), kind: "retouch", label: "Clone Stamp", tool: "clone" },
          currentCrop,
          existingMaskCopy,
          { preserveViewport: true }
        );
        setMessage("Committed Clone Stamp stroke to Edit History.");
        renderRetouchOverlay(p);
        return;
      }

      const roi = computeHealRoi(active.strokeBounds, active.width, active.height, HEAL_BOUNDARY_RING_PX);
      if (!roi) {
        renderRetouchOverlay(p);
        return;
      }
      const { targetRgba, sourceRgba, maskAlpha } = extractHealRoiBuffers(
        active.preStrokeRgba,
        active.width,
        active.height,
        active.maskAlpha,
        roi,
        active.offsetX,
        active.offsetY
      );
      const blendMode = retouchSettings.heal.blendMode;
      const runEpoch = cancelEpochRef.current;

      setBusy(true);
      setStatus("running");
      setProgress(null);
      setMessage("Blending Healing Brush stroke…");

      void (async () => {
        try {
          const res = await runWorkerTask(
            {
              type: "heal",
              width: roi.w,
              height: roi.h,
              blendMode,
              targetRgba: targetRgba.buffer,
              sourceRgba: sourceRgba.buffer,
              maskAlpha: maskAlpha.buffer
            },
            [targetRgba.buffer, sourceRgba.buffer, maskAlpha.buffer]
          );

          if (runEpoch !== cancelEpochRef.current || active.docId !== docIdRef.current) {
            return;
          }

          const scratch = document.createElement("canvas");
          scratch.width = active.width;
          scratch.height = active.height;
          const sctx = scratch.getContext("2d")!;
          sctx.putImageData(new ImageData(new Uint8ClampedArray(active.preStrokeRgba), active.width, active.height), 0, 0);
          sctx.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), roi.x, roi.y);

          pushDocumentState(
            scratch,
            { id: String(Date.now()), kind: "retouch", label: "Healing Brush", tool: "heal" },
            currentCrop,
            existingMaskCopy,
            { preserveViewport: true }
          );
          setStatus("ready");
          setProgress(null);
          setMessage("Committed Healing Brush stroke to Edit History.");
        } catch (err) {
          if (active.docId === docIdRef.current && imageCanvas.current) {
            const bctx = imageCanvas.current.getContext("2d");
            if (bctx) {
              bctx.putImageData(
                new ImageData(new Uint8ClampedArray(active.preStrokeRgba), active.width, active.height),
                0,
                0
              );
            }
          }
          if (isAbortError(err) || runEpoch !== cancelEpochRef.current) {
            setStatus("ready");
            setProgress(null);
            setMessage("Healing cancelled.");
          } else {
            setStatus("error");
            setProgress(null);
            setMessage(err instanceof Error ? err.message : "Healing Brush failed.");
          }
        } finally {
          setBusy(false);
        }
      })();
      return;
    }

    if (tool === "brush" || tool === "eraser") {
      lastPtRef.current = null;
      const pts = activeStrokeRef.current;
      activeStrokeRef.current = [];
      if (pts.length > 0) {
        pushCommand({ kind: "stroke", eraser: tool === "eraser", brush, hardness, opacity, points: pts });
        if (tool === "eraser") recomputeBoundsFromMask(maskBoundsRef.current);
      }
    } else if (tool === "box" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      shapeStartRef.current = null;
      if (r.w > 1 && r.h > 1) {
        mctx.fillStyle = "black";
        mctx.fillRect(r.x, r.y, r.w, r.h);
        setMaskBounds(mergeBounds(maskBoundsRef.current, r));
        pushCommand({ kind: "box", rect: r });
        paintOverlay(r);
      } else {
        paintOverlay(null);
      }
    } else if (tool === "lasso") {
      const pts = lassoPtsRef.current;
      lassoPtsRef.current = [];
      if (pts.length >= 3) {
        mctx.fillStyle = "black";
        mctx.beginPath();
        mctx.moveTo(pts[0].x, pts[0].y);
        let minX = pts[0].x, minY = pts[0].y, maxX = pts[0].x, maxY = pts[0].y;
        for (let i = 1; i < pts.length; i++) {
          mctx.lineTo(pts[i].x, pts[i].y);
          if (pts[i].x < minX) minX = pts[i].x;
          if (pts[i].x > maxX) maxX = pts[i].x;
          if (pts[i].y < minY) minY = pts[i].y;
          if (pts[i].y > maxY) maxY = pts[i].y;
        }
        mctx.closePath();
        mctx.fill();
        const bounds = { x: Math.floor(minX), y: Math.floor(minY), w: Math.ceil(maxX - minX) + 1, h: Math.ceil(maxY - minY) + 1 };
        setMaskBounds(mergeBounds(maskBoundsRef.current, bounds));
        pushCommand({ kind: "lasso", points: pts });
        paintOverlay(bounds);
      } else {
        paintOverlay(null);
      }
    }
  }

  function applyCrop() {
    const base = getCommittedCanvas();
    if (!base || !cropRect || cropRect.w < 16 || cropRect.h < 16) return;
    const cropped = document.createElement("canvas");
    cropped.width = cropRect.w;
    cropped.height = cropRect.h;
    cropped.getContext("2d")!.drawImage(base, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, cropRect.w, cropRect.h);
    pushDocumentState(cropped, { id: String(Date.now()), kind: "crop", label: `Crop (${cropRect.w}×${cropRect.h})`, crop: cropRect }, cropRect);
    setCropMode(false);
    setCropPanMode(false);
    setMessage(`Cropped to ${cropRect.w.toLocaleString()} × ${cropRect.h.toLocaleString()} px.`);
  }

  function resetCrop() {
    if (docStatesRef.current.length === 0) return;
    saveActiveMaskHistory();
    const preCropIdx = findPreCropStateIndex(docStatesRef.current, docStateIdxRef.current);
    if (preCropIdx < 0) return;
    const preCropState = docStatesRef.current[preCropIdx];
    pushDocumentState(
      preCropState.canvas,
      { id: String(Date.now()), kind: "restore", label: "Reset crop", regions: 0 },
      preCropState.crop
    );
    setCropMode(false);
    setCropPanMode(false);
    setMessage("Reverted crop and preserved earlier edits.");
  }

  function cancelCrop() {
    cropDragRef.current = null;
    cropRectRef.current = null;
    setCropRect(null);
    setCropMode(false);
    setCropRatioOverride(null);
    setCropCursor("crosshair");
    setCropWInput("");
    setCropHInput("");
    setCropPanMode(false);
    paintOverlay(null);
  }

  applyCropRef.current = applyCrop;
  cancelCropRef.current = cancelCrop;
  nudgeCropRef.current = nudgeCrop;

  function getActiveWorkspaceDraft(): ActiveWorkspaceDraft | null {
    const committed = docStatesRef.current[docStateIdxRef.current];
    const base = imageCanvas.current;
    const outpaintCanvasModified = Boolean(
      workspace === "expand" &&
        committed &&
        base &&
        (base.width !== committed.canvas.width || base.height !== committed.canvas.height)
    );
    return inspectWorkspaceDraft({
      workspace,
      hasImage: Boolean(fileName),
      showResult: showResult || showResultRef.current,
      comparisonSource,
      expandLeft,
      expandRight,
      expandTop,
      expandBottom,
      outpaintCanvasModified,
      cutoutActive,
      hasCropSelection: cropRect !== null,
      textActive
    });
  }

  function requestWorkspaceSwitch(nextTab: WorkspaceTab) {
    if (nextTab === workspace) return;
    const activeDraft = getActiveWorkspaceDraft();
    if (activeDraft) {
      setPendingSwitch({ targetTab: nextTab, draft: activeDraft });
      return;
    }
    switchWorkspace(nextTab);
  }

  function handleStayOnWorkspace() {
    setPendingSwitch(null);
  }

  function handleDiscardAndSwitch() {
    if (!pendingSwitch) return;
    const { targetTab } = pendingSwitch;
    setPendingSwitch(null);
    switchWorkspace(targetTab);
  }

  function handleApplyAndSwitch() {
    if (!pendingSwitch) return;
    const { targetTab, draft } = pendingSwitch;
    setPendingSwitch(null);
    if (draft.kind === "comparison" || draft.kind === "cutout") {
      useResultAsInput();
    } else if (draft.kind === "crop") {
      applyCrop();
    } else if (draft.kind === "text") {
      applyText();
    }
    switchWorkspace(targetTab, { skipDraftCleanup: true });
  }

  function performWorkspaceSwitch(nextTab: WorkspaceTab, options?: { skipDraftCleanup?: boolean }) {
    if (nextTab === workspace) return;

    setEyedropperTarget(null);
    setPresetEditorMode(null);
    if (nextTab !== "edit") setEditShowBefore(false);

    cancelPreviewFrame();
    clearEditPreviewCanvas();

    if (!options?.skipDraftCleanup) {
      if (workspace === "expand" && nextTab !== "expand") {
        const committed = docStatesRef.current[docStateIdxRef.current];
        const base = imageCanvas.current;
        const hasOutpaintDraft =
          expandLeft + expandRight + expandTop + expandBottom > 0 ||
          Boolean(committed && base && (base.width !== committed.canvas.width || base.height !== committed.canvas.height));
        if (hasOutpaintDraft) {
          setExpandLeft(0);
          setExpandRight(0);
          setExpandTop(0);
          setExpandBottom(0);
          if (committed) {
            loadWorkingCanvas(committed.canvas, committed.crop);
          }
        }
      }

      if (workspace === "cutout" && nextTab !== "cutout" && cutoutActive) {
        clearCutoutState(true);
      }
    }

    if (showResultRef.current || showResult) {
      showResultRef.current = false;
      setShowResult(false);
      setComparisonSource(null);
      setHoldingOriginal(false);
      resultCanvasRef.current = null;
      const base = imageCanvas.current;
      if (base && base.width > 0 && base.height > 0) {
        setDimensions(`${base.width.toLocaleString()} × ${base.height.toLocaleString()}`);
      }
    }

    if (workspace === "restore" && nextTab !== "restore" && (segmentPointsRef.current.length > 0 || segmentPreviewPatchRef.current)) {
      clearSegmentDraft();
    }

    setTextActive(false);
    cropDragRef.current = null;
    cropRectRef.current = null;
    setCropMode(false);
    setCropPanMode(false);
    setCropRect(null);
    setCropRatioOverride(null);
    setCropCursor("crosshair");
    setCropWInput("");
    setCropHInput("");
    paintOverlay(null);

    workspaceRef.current = nextTab;
    setWorkspace(nextTab);
    if (status === "error") {
      setStatus("idle");
    }
    setMessage(
      getWorkspaceReadyMessage(nextTab, Boolean(fileName), Boolean(fileName) && !isDefaultAdj(adj))
    );
    if (docRef.current) scheduleAutosave(400);
  }

  function switchWorkspace(nextTab: WorkspaceTab, options?: { skipDraftCleanup?: boolean }) {
    if (nextTab === workspace) return;

    if (workspace === "edit" && nextTab !== "edit" && fileName && !isDefaultAdj(adj)) {
      setPendingWorkspaceTab(nextTab);
      return;
    }

    performWorkspaceSwitch(nextTab, options);
  }

  function goToPaintMask() {
    setTool("brush");
    showResultRef.current = false;
    setShowResult(false);
    setComparisonSource(null);
    const base = imageCanvas.current;
    if (base && base.width > 0 && base.height > 0) {
      setDimensions(`${base.width.toLocaleString()} × ${base.height.toLocaleString()}`);
    }
    switchWorkspace("restore");
  }

  function clearMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    clearActiveSeed();
    const ctx = mask.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, mask.width, mask.height);
    setMaskBounds(null);
    pushCommand({ kind: "clear" });
    paintOverlay(null);
    setMessage("Mask cleared.");
  }

  function invertMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    clearActiveSeed();
    drawCommand(mask.getContext("2d")!, { kind: "invert" }, mask.width, mask.height);
    recomputeBoundsFromMask();
    pushCommand({ kind: "invert" });
    paintOverlay(null);
    setMessage("Mask inverted.");
  }

  function selectAllMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    clearActiveSeed();
    drawCommand(mask.getContext("2d")!, { kind: "selectAll" }, mask.width, mask.height);
    setMaskBounds({ x: 0, y: 0, w: mask.width, h: mask.height });
    pushCommand({ kind: "selectAll" });
    paintOverlay(null);
    setMessage("Entire image selected.");
  }

  function saveMaskPng() {
    const mask = maskCanvas.current;
    if (!mask) return;
    mask.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.replace(/\.[^.]+$/, "") || "mask"}-mask.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  }

  function loadMaskPng(file?: File) {
    if (!file || !maskCanvas.current) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      clearActiveSeed();
      const mask = maskCanvas.current!;
      mask.getContext("2d")!.drawImage(img, 0, 0, mask.width, mask.height);
      const cp = document.createElement("canvas");
      cp.width = mask.width;
      cp.height = mask.height;
      cp.getContext("2d")!.drawImage(mask, 0, 0);
      checkpointMaskRef.current = cp;
      commandsRef.current = [];
      commandIdxRef.current = 0;
      if (docRef.current) docRef.current.mask.commands = [];
      checkpointBoundsRef.current = recomputeBoundsFromMask();
      invalidateMaskProxy();
      paintOverlay(null);
      syncHistoryFlags();
      scheduleAutosave(250);
      setMessage("Loaded mask image.");
    };
    img.onerror = () => { URL.revokeObjectURL(url); setMessage("Could not decode mask file."); };
    img.src = url;
  }

  // Edit workspace operations
  function commitResizeDimension(axis: "width" | "height", rawOverride?: string): { width: number; height: number } {
    const base = imageCanvas.current;
    const fallbackW = resizeW || base?.width || 1;
    const fallbackH = resizeH || base?.height || 1;
    const raw = rawOverride ?? (axis === "width" ? resizeWDraft : resizeHDraft);
    const parsed = parseDimensionDraft(raw, axis === "width" ? fallbackW : fallbackH);
    const aspect = base ? base.width / Math.max(1, base.height) : fallbackW / Math.max(1, fallbackH);
    const next = computeAspectLockedDimensions(
      axis,
      parsed,
      aspect,
      resizeLock && Boolean(base),
      fallbackW,
      fallbackH
    );
    setResizeW(next.width);
    setResizeH(next.height);
    setResizeWDraft(String(next.width));
    setResizeHDraft(String(next.height));
    lastEditedResizeAxisRef.current = null;
    return next;
  }

  function commitPendingResizeDimensions(): { width: number; height: number } {
    if (lastEditedResizeAxisRef.current === "width" || resizeWDraft !== String(resizeW)) {
      return commitResizeDimension("width", resizeWDraft);
    }
    if (lastEditedResizeAxisRef.current === "height" || resizeHDraft !== String(resizeH)) {
      return commitResizeDimension("height", resizeHDraft);
    }
    return { width: resizeW, height: resizeH };
  }

  function applyResize() {
    const base = getCommittedCanvas();
    const { width: targetW, height: targetH } = commitPendingResizeDimensions();
    if (!base || targetW < 1 || targetH < 1) return;
    const resized = resizeCanvas(base, targetW, targetH, resizeMode);
    pushDocumentState(resized, { id: String(Date.now()), kind: "enhance", label: `Resize (${resized.width}×${resized.height})`, scale: 1 });
    setMessage(`Resized working image to ${resized.width} × ${resized.height} px.`);
  }

  function applyRotate(deg: number) {
    const base = getCommittedCanvas();
    if (!base) return;
    const rotated = rotateCanvas(base, deg);
    pushDocumentState(rotated, { id: String(Date.now()), kind: "crop", label: `Rotate ${deg}°`, crop: { x: 0, y: 0, w: rotated.width, h: rotated.height } });
    setStraightenDeg(0);
    setMessage(`Rotated image by ${deg}°.`);
  }

  function applyFlip(h: boolean, v: boolean) {
    const base = getCommittedCanvas();
    if (!base) return;
    const flipped = flipCanvas(base, h, v);
    pushDocumentState(flipped, { id: String(Date.now()), kind: "crop", label: h ? "Flip horizontal" : "Flip vertical", crop: { x: 0, y: 0, w: flipped.width, h: flipped.height } });
    setMessage(`Flipped image ${h ? "horizontally" : "vertically"}.`);
  }

  function handleAutoTone() {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state) return;
    const stage = stageRef.current;
    const { width, height } = computePreviewProxyDimensions(
      state.canvas.width,
      state.canvas.height,
      stage?.clientWidth,
      stage?.clientHeight,
      window.devicePixelRatio || 1
    );
    if (!previewCtxRef.current) {
      previewCtxRef.current = createPreviewAdjustmentContext();
    }
    previewCtxRef.current.syncSource(state.canvas, width, height);
    const baseBuf = previewCtxRef.current.baseBuffer;
    if (!baseBuf) return;
    const baseHist = computeHistogram(baseBuf);
    const auto = computeAutoTone(baseHist);
    setAdj(a => ({
      ...a,
      levels: auto.levels,
      temperature: auto.temperature,
      tint: auto.tint
    }));
    setEditShowBefore(false);
    setEyedropperTarget(null);
    setMessage("Auto tone & white balance applied. Refine in Levels or Basic, then click Apply.");
  }

  function applyAdjustments(): boolean {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state) return false;
    if (adjMaskOnly && !maskBoundsRef.current) {
      setStatus("error");
      setMessage("Paint a mask in Restore before applying mask-only adjustments.");
      return false;
    }
    cancelPreviewFrame();
    clearEditPreviewCanvas();
    const out = applyCanvasAdjustments(state.canvas, adj, adjMaskOnly ? maskCanvas.current : null);
    pushDocumentState(out, { id: String(Date.now()), kind: "enhance", label: "Color/Tone adjustments", scale: 1 });
    setAdj(DEFAULT_ADJUSTMENTS);
    setEditShowBefore(false);
    setEyedropperTarget(null);
    setMessage("Adjustments applied to working image.");
    return true;
  }

  function applyText() {
    const base = getCommittedCanvas();
    if (!base || !textInput.trim()) {
      setTextActive(false);
      return;
    }
    const out = drawTextOnCanvas(base, {
      text: textInput,
      xPct: textX,
      yPct: textY,
      fontSize: textSize,
      fontFamily: textFont,
      color: textColor,
      strokeColor: textStrokeEnabled ? textStroke : "none",
      align: "center"
    });
    pushDocumentState(out, { id: String(Date.now()), kind: "enhance", label: `Text "${textInput.slice(0, 12)}"`, scale: 1 });
    setTextActive(false);
    setMessage("Text committed to image.");
  }

  async function loadSystemFonts() {
    const w = window as Window & { queryLocalFonts?: () => Promise<{ family: string }[]> };
    if (!w.queryLocalFonts) {
      setMessage("Local Font Access API is not supported in this browser; using built-in font list.");
      return;
    }
    try {
      const fonts = await w.queryLocalFonts();
      const unique = Array.from(new Set([...BASE_FONTS, ...fonts.map(f => f.family)])).sort((a, b) => a.localeCompare(b));
      setAvailableFonts(unique);
      setMessage(`Loaded ${unique.length} system & web fonts.`);
    } catch {
      setMessage("Permission to read system fonts was declined.");
    }
  }

  function applyFrame() {
    const base = getCommittedCanvas();
    if (!base) return;
    const out = applyFrameToCanvas(base, framePad, frameRadius, frameColor);
    pushDocumentState(out, { id: String(Date.now()), kind: "crop", label: `Frame (+${framePad}px)`, crop: { x: 0, y: 0, w: out.width, h: out.height } });
    setMessage(`Frame applied (${out.width} × ${out.height} px).`);
  }

  function applyAnnotations() {
    const base = getCommittedCanvas();
    const items = annotateItemsRef.current;
    if (!base || items.length === 0) return;
    const out = document.createElement("canvas");
    out.width = base.width;
    out.height = base.height;
    const ctx = out.getContext("2d")!;
    ctx.drawImage(base, 0, 0);
    renderAnnotationsToContext(ctx, items, null, 1);
    const count = items.length;
    pushDocumentState(
      out,
      { id: String(Date.now()), kind: "annotate", label: `Annotate (${count})`, count },
      docStatesRef.current[docStateIdxRef.current]?.crop,
      undefined,
      { preserveViewport: true }
    );
    setMessage(`Committed ${count} ${count === 1 ? "annotation" : "annotations"} to Edit History.`);
  }

  function applyRedactions() {
    const base = getCommittedCanvas();
    const activeRegions = redactRegionsRef.current.filter(r => r.active);
    if (!base || activeRegions.length === 0) return;
    const bctx = base.getContext("2d", { willReadFrequently: true })!;
    const srcData = bctx.getImageData(0, 0, base.width, base.height);
    const redacted = applyRedactionsToRgba(
      srcData.data,
      base.width,
      base.height,
      activeRegions,
      redactStyle,
      redactStrength
    );
    const out = document.createElement("canvas");
    out.width = base.width;
    out.height = base.height;
    out.getContext("2d")!.putImageData(new ImageData(redacted, base.width, base.height), 0, 0);
    clearEditPreviewCanvas();
    const count = activeRegions.length;
    const modeLabel = redactStyle === "pixelate" ? "Pixelate" : redactStyle === "blur" ? "Blur" : "Blackout";
    pushDocumentState(
      out,
      { id: String(Date.now()), kind: "redact", label: `Redact ${modeLabel} (${count})`, count, mode: redactStyle },
      docStatesRef.current[docStateIdxRef.current]?.crop,
      undefined,
      { preserveViewport: true }
    );
    setMessage(`Permanently redacted ${count} ${count === 1 ? "region" : "regions"} (${modeLabel}).`);
  }

  function runDetectFacesTask(
    payload: Record<string, unknown>,
    transfer: Transferable[]
  ): Promise<{ faces: DetectedFace[]; engine: Engine }> {
    return getRequestController().run<{ faces: DetectedFace[]; engine: Engine }>(
      payload,
      transfer,
      {
        onMessage: (msg) => {
          if (msg.type === "progress") {
            const loaded = Number(msg.loaded) || 0;
            const total = Number(msg.total) || 0;
            const mbLoaded = (loaded / 1048576).toFixed(1);
            const label = typeof msg.label === "string" && msg.label ? msg.label : "YuNet face detector";
            if (total > 0) {
              const pct = Math.min(100, Math.round((loaded / total) * 100));
              const mbTotal = (total / 1048576).toFixed(1);
              setProgress(pct);
              setMessage(`Downloading ${label}… ${mbLoaded} / ${mbTotal} MB (${pct}%)`);
            } else {
              setMessage(`Downloading ${label}… ${mbLoaded} MB`);
            }
          } else if (msg.type === "status") {
            setProgress(null);
            setStatus("running");
            if (typeof msg.message === "string") setMessage(msg.message);
          } else if (msg.type === "facesDetected") {
            return {
              faces: (msg.faces as DetectedFace[]) ?? [],
              engine: msg.engine as Engine
            };
          }
          return undefined;
        }
      }
    );
  }

  async function handleDetectFaces() {
    const base = getCommittedCanvas();
    if (!base || busy) return;
    const runEpoch = cancelEpochRef.current;
    const activeDocId = docIdRef.current;
    const activeEngine = engine;
    const ortPath = new URL("ort/", window.location.href).href;

    setBusy(true);
    setStatus("running");
    setProgress(null);
    setInferenceError(null);
    setMessage("Detecting faces locally with YuNet…");

    try {
      const bctx = base.getContext("2d", { willReadFrequently: true })!;
      const imgData = bctx.getImageData(0, 0, base.width, base.height);
      const rgbaCopy = new Uint8ClampedArray(imgData.data).buffer;
      const res = await runDetectFacesTask(
        {
          type: "detectFaces",
          ortPath,
          engine: activeEngine,
          width: base.width,
          height: base.height,
          imageRgba: rgbaCopy
        },
        [rgbaCopy]
      );
      if (cancelEpochRef.current !== runEpoch || activeDocId !== docIdRef.current) return;

      const manualRegions = redactRegionsRef.current.filter(r => r.source !== "face");
      const faceRegions = res.faces.map((face, idx) =>
        faceToRedactionRegion(face, idx, base.width, base.height)
      );
      const merged = [...manualRegions, ...faceRegions];
      commitRedactStage(merged, faceRegions[0]?.id ?? null);
      const count = faceRegions.length;
      const summary =
        count === 0 ? "No faces detected" : count === 1 ? "1 face found" : `${count} faces found`;
      setRedactFacesSummary(summary);
      setModelCacheRefreshToken(t => t + 1);
      setStatus("ready");
      setMessage(
        count === 0
          ? "No faces detected. Draw manual Box, Ellipse, or Brush regions to redact."
          : `${summary}. Click any checkmark badge to include or exclude a face, then click Apply.`
      );
    } catch (err) {
      if (isAbortError(err) || cancelEpochRef.current !== runEpoch) {
        setStatus("ready");
        setMessage("Face detection cancelled.");
        return;
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      const errCode = err instanceof WorkerInferenceError ? err.code : "inference_error";
      const errEngine = err instanceof WorkerInferenceError && err.engine ? err.engine : activeEngine;
      setStatus("error");
      setMessage(rawMessage);
      setInferenceError({
        code: errCode,
        operation: "enhance",
        modelKey: "faceDetect",
        engine: errEngine,
        rawMessage
      });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  // Expand / Outpaint workspace (automatic transparent-border preview from committed state)
  const previewOutpaint = useCallback(
    (l: number, r: number, t: number, b: number, ax: 0 | 1 | 2, ay: 0 | 1 | 2) => {
      const state = docStatesRef.current[docStateIdxRef.current];
      if (!state) return;
      const src = state.canvas;
      if (l === 0 && r === 0 && t === 0 && b === 0) {
        loadWorkingCanvas(src, state.crop);
        return;
      }
      const targetW = src.width + l + r;
      const targetH = src.height + t + b;
      if (targetW * targetH > MAX_SOURCE_PIXELS) {
        setStatus("error");
        setMessage(`Expanded canvas (${targetW} × ${targetH}) exceeds ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit.`);
        return;
      }
      const { canvas, mask } = expandCanvasForOutpaint(
        src,
        targetW,
        targetH,
        l + r > 0 ? (l === 0 ? 0 : r === 0 ? 2 : ax) : 1,
        t + b > 0 ? (t === 0 ? 0 : b === 0 ? 2 : ay) : 1
      );
      loadWorkingCanvas(canvas, state.crop, mask);
      setStatus("ready");
      setMessage(`Outpaint preview: ${targetW.toLocaleString()} × ${targetH.toLocaleString()} px. Click Generate Outpaint to fill.`);
    },
    [loadWorkingCanvas]
  );

  function applyOutpaintRatio(targetRatio: number, label: string) {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state) return;
    const src = state.canvas;
    const curRatio = src.width / Math.max(1, src.height);
    let addW = 0;
    let addH = 0;
    if (curRatio < targetRatio) {
      addW = Math.max(0, Math.round(src.height * targetRatio) - src.width);
    } else if (curRatio > targetRatio) {
      addH = Math.max(0, Math.round(src.width / targetRatio) - src.height);
    }
    const l = anchorX === 0 ? 0 : anchorX === 2 ? addW : Math.floor(addW / 2);
    const r = addW - l;
    const t = anchorY === 0 ? 0 : anchorY === 2 ? addH : Math.floor(addH / 2);
    const b = addH - t;
    setExpandLeft(l);
    setExpandRight(r);
    setExpandTop(t);
    setExpandBottom(b);
    previewOutpaint(l, r, t, b, anchorX, anchorY);
    setMessage(`Preset ${label}: ${src.width + addW} × ${src.height + addH} px ready.`);
  }

  function applyUniformExpand(px: number) {
    setExpandLeft(px);
    setExpandRight(px);
    setExpandTop(px);
    setExpandBottom(px);
    previewOutpaint(px, px, px, px, 1, 1);
  }

  function getRequestController(): WorkerRequestController {
    if (!requestControllerRef.current) {
      requestControllerRef.current = new WorkerRequestController({
        createWorker: () => new Worker(new URL("./worker/inpaintWorker.ts", import.meta.url), { type: "module" })
      });
    }
    return requestControllerRef.current;
  }

  function runInferenceTask<TResult>(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    options:
      | {
          signal?: AbortSignal;
          onProgress?: (pct: number, label: string) => void;
          onStatus?: (msg: string) => void;
        }
      | undefined,
    config: {
      downloadLabelPrefix: string;
      handleTileProgress?: boolean;
      extractResult: (msg: Record<string, unknown>) => TResult | undefined;
    }
  ): Promise<TResult> {
    return getRequestController().run<TResult>(
      payload,
      transfer,
      {
        signal: options?.signal,
        createAbortError: options?.signal ? () => new BatchCancelledError() : undefined,
        onMessage: (msg) => {
          if (msg.type === "progress") {
            const loaded = Number(msg.loaded) || 0;
            const total = Number(msg.total) || 0;
            const mbLoaded = (loaded / 1048576).toFixed(1);
            const label = typeof msg.label === "string" && msg.label ? msg.label : "model";
            if (total > 0) {
              const pct = Math.min(100, Math.round((loaded / total) * 100));
              const mbTotal = (total / 1048576).toFixed(1);
              const text = `Downloading ${label}… ${mbLoaded} / ${mbTotal} MB (${pct}%)`;
              if (options?.onProgress) {
                options.onProgress(pct, `${config.downloadLabelPrefix} · ${pct}%`);
              } else {
                setProgress(pct);
              }
              setMessage(text);
            } else {
              const text = `Downloading ${label}… ${mbLoaded} MB`;
              options?.onStatus?.(text);
              setMessage(text);
            }
          } else if (config.handleTileProgress && msg.type === "tileProgress") {
            const current = Number(msg.current) || 0;
            const total = Math.max(1, Number(msg.total) || 1);
            const pct = Math.min(100, Math.round((current / total) * 100));
            if (options?.onProgress) {
              const actionLabel =
                payload.type === "faceRestore"
                  ? `Restoring faces · ${pct}%`
                  : payload.modelKey === "denoise"
                  ? `Denoising 1× · ${pct}%`
                  : `Upscaling ${payload.modelKey === "span4x" ? "4×" : "2×"} · ${pct}%`;
              options.onProgress(pct, actionLabel);
            } else {
              setProgress(pct);
            }
            setStatus("running");
            if (typeof msg.message === "string") setMessage(msg.message);
          } else if (msg.type === "status") {
            const text = typeof msg.message === "string" ? msg.message : "";
            if (options?.onStatus) {
              options.onStatus(text);
            } else {
              setProgress(null);
            }
            setStatus("running");
            if (typeof msg.message === "string") setMessage(msg.message);
          } else {
            return config.extractResult(msg);
          }
          return undefined;
        }
      }
    );
  }

  function cancelInference() {
    cancelEpochRef.current += 1;
    const cancelled = requestControllerRef.current?.cancel("Cancelled by user.") ?? false;
    setProgress(null);
    setInferenceError(null);
    setStatus("ready");
    setMessage("Cancelled.");
    if (!cancelled) {
      setBusy(false);
    }
  }

  async function clearModelCache(modelKey?: ModelKey, announce = false): Promise<void> {
    if (modelKey) {
      await deleteCachedModel(modelKey);
    } else {
      await clearAllCachedModels();
    }

    const controller = requestControllerRef.current;
    if (controller) {
      await controller
        .run<boolean>(
          { type: "clearCache", modelKey },
          [],
          { onMessage: msg => (msg.type === "cacheCleared" || msg.type === "error" ? true : undefined) }
        )
        .catch(() => {});
    }

    if (!modelKey || modelKey === "samEncoder" || modelKey === "samDecoder") {
      segmentEmbeddingVersionRef.current = null;
      setSegmentEmbeddingCached(false);
    }

    setModelCacheRefreshToken(t => t + 1);
    if (announce) {
      const label = modelKey ? MODEL_CATALOG[modelKey]?.name ?? modelKey : "All cached AI models";
      setMessage(modelKey ? `Cleared ${label} from local model cache.` : `${label} cleared from local cache.`);
    }
  }

  async function downloadModel(
    modelKey: ModelKey,
    onProgress?: (info: ModelDownloadProgress) => void
  ): Promise<void> {
    const ortPath = new URL("ort/", window.location.href).href;
    setPrefetchingModel(true);
    try {
      await getRequestController().run<boolean>(
        { type: "prefetchModel", ortPath, modelKey },
        [],
        {
          onMessage: msg => {
            if (msg.type === "progress") {
              onProgress?.({
                loaded: Number(msg.loaded) || 0,
                total: Number(msg.total) || 0
              });
              return undefined;
            }
            if (msg.type === "status" && typeof msg.message === "string") {
              onProgress?.({
                loaded: -1,
                total: -1,
                statusText: msg.message
              });
              return undefined;
            }
            if (msg.type === "modelPrefetched") {
              return true;
            }
            return undefined;
          }
        }
      );
      setModelCacheRefreshToken(t => t + 1);
    } finally {
      setPrefetchingModel(false);
    }
  }

  function cancelModelDownload(): void {
    requestControllerRef.current?.cancel("Model download cancelled.");
  }

  function runWorkerTask(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (pct: number, label: string) => void;
      onStatus?: (msg: string) => void;
    }
  ): Promise<{ rgba: ArrayBuffer; width: number; height: number; facesDetected?: number }> {
    return runInferenceTask(payload, transfer, options, {
      downloadLabelPrefix: "Downloading model",
      handleTileProgress: true,
      extractResult: (msg) => {
        if (msg.type !== "result") return undefined;
        return {
          rgba: msg.rgba as ArrayBuffer,
          width: Number(msg.width),
          height: Number(msg.height),
          facesDetected: typeof msg.facesDetected === "number" ? msg.facesDetected : undefined
        };
      }
    });
  }

  function runCutoutTask(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (pct: number, label: string) => void;
      onStatus?: (msg: string) => void;
    }
  ): Promise<{ alpha: ArrayBuffer; width: number; height: number; engine: Engine }> {
    return runInferenceTask(payload, transfer, options, {
      downloadLabelPrefix: "Downloading cutout model",
      handleTileProgress: false,
      extractResult: (msg) => {
        if (msg.type !== "cutoutResult") return undefined;
        return {
          alpha: msg.alpha as ArrayBuffer,
          width: Number(msg.width),
          height: Number(msg.height),
          engine: msg.engine as Engine
        };
      }
    });
  }

  function runSegmentEncodeTask(
    payload: Record<string, unknown>,
    transfer: Transferable[]
  ): Promise<{ imageVersion: number; engine: Engine; cached: boolean }> {
    return getRequestController().run<{ imageVersion: number; engine: Engine; cached: boolean }>(
      payload,
      transfer,
      {
        onMessage: (msg) => {
          if (msg.type === "progress") {
            const loaded = Number(msg.loaded) || 0;
            const total = Number(msg.total) || 0;
            const mbLoaded = (loaded / 1048576).toFixed(1);
            const label = typeof msg.label === "string" && msg.label ? msg.label : "SlimSAM model";
            if (total > 0) {
              const pct = Math.min(100, Math.round((loaded / total) * 100));
              const mbTotal = (total / 1048576).toFixed(1);
              setProgress(pct);
              setMessage(`Downloading ${label}… ${mbLoaded} / ${mbTotal} MB (${pct}%)`);
            } else {
              setMessage(`Downloading ${label}… ${mbLoaded} MB`);
            }
          } else if (msg.type === "status") {
            setProgress(null);
            setStatus("running");
            if (typeof msg.message === "string") setMessage(msg.message);
          } else if (msg.type === "segmentEncoded") {
            return {
              imageVersion: Number(msg.imageVersion),
              engine: msg.engine as Engine,
              cached: Boolean(msg.cached)
            };
          }
          return undefined;
        }
      }
    );
  }

  function runSegmentDecodeTask(
    payload: Record<string, unknown>
  ): Promise<{ imageVersion: number; patch: MaskPatch | null; iouScore: number; engine: Engine }> {
    return getRequestController().run<{ imageVersion: number; patch: MaskPatch | null; iouScore: number; engine: Engine }>(
      payload,
      [],
      {
        onMessage: (msg) => {
          if (msg.type === "progress") {
            const loaded = Number(msg.loaded) || 0;
            const total = Number(msg.total) || 0;
            const mbLoaded = (loaded / 1048576).toFixed(1);
            const label = typeof msg.label === "string" && msg.label ? msg.label : "SlimSAM Decoder";
            if (total > 0) {
              const pct = Math.min(100, Math.round((loaded / total) * 100));
              const mbTotal = (total / 1048576).toFixed(1);
              setProgress(pct);
              setMessage(`Downloading ${label}… ${mbLoaded} / ${mbTotal} MB (${pct}%)`);
            } else {
              setMessage(`Downloading ${label}… ${mbLoaded} MB`);
            }
          } else if (msg.type === "status") {
            setProgress(null);
            setStatus("running");
            if (typeof msg.message === "string") setMessage(msg.message);
          } else if (msg.type === "segmentDecoded") {
            const rawPatch = msg.patch as { rect: Rect; data: ArrayBuffer } | null;
            const patch: MaskPatch | null = rawPatch
              ? { rect: rawPatch.rect, data: new Uint8Array(rawPatch.data) }
              : null;
            return {
              imageVersion: Number(msg.imageVersion),
              patch,
              iouScore: Number(msg.iouScore) || 0,
              engine: msg.engine as Engine
            };
          }
          return undefined;
        }
      }
    );
  }

  async function runSegmentForPoints(
    nextPoints: SegmentPromptPoint[],
    overrides?: { engine?: Engine }
  ) {
    const base = imageCanvas.current;
    if (!base || base.width <= 0 || base.height <= 0 || busyRef.current) return;

    const prevPoints = segmentPointsRef.current;
    const prevPatch = segmentPreviewPatchRef.current;
    const activeEngine = overrides?.engine ?? engine;
    const imageVersion = sourceImageVersionRef.current;
    const runEpoch = cancelEpochRef.current;

    segmentPointsRef.current = nextPoints;
    setSegmentPoints(nextPoints);

    if (nextPoints.length === 0) {
      segmentPreviewPatchRef.current = null;
      setSegmentPreviewPatch(null);
      setStatus("ready");
      setMessage("Object selection cleared · Click on an object to segment.");
      return;
    }

    setBusy(true);
    setInferenceError(null);
    setProgress(null);
    setStatus("running");

    const ortPath = new URL("ort/", window.location.href).href;
    let activeModelKey: ModelKey = "samEncoder";

    try {
      if (segmentEmbeddingVersionRef.current !== imageVersion) {
        activeModelKey = "samEncoder";
        setMessage("Encoding local SAM image embedding…");
        const bctx = base.getContext("2d", { willReadFrequently: true })!;
        const imgData = bctx.getImageData(0, 0, base.width, base.height);
        const rgbaCopy = new Uint8ClampedArray(imgData.data).buffer;
        await runSegmentEncodeTask(
          {
            type: "segmentEncode",
            ortPath,
            engine: activeEngine,
            imageVersion,
            width: base.width,
            height: base.height,
            imageRgba: rgbaCopy
          },
          [rgbaCopy]
        );
        if (cancelEpochRef.current !== runEpoch || sourceImageVersionRef.current !== imageVersion) return;
        segmentEmbeddingVersionRef.current = imageVersion;
        setSegmentEmbeddingCached(true);
        setModelCacheRefreshToken(t => t + 1);
      }

      activeModelKey = "samDecoder";
      const decoded = await runSegmentDecodeTask({
        type: "segmentDecode",
        ortPath,
        engine: activeEngine,
        imageVersion,
        points: nextPoints
      });
      if (cancelEpochRef.current !== runEpoch || sourceImageVersionRef.current !== imageVersion) return;

      segmentPreviewPatchRef.current = decoded.patch;
      setSegmentPreviewPatch(decoded.patch);
      setModelCacheRefreshToken(t => t + 1);
      setStatus("ready");
      if (decoded.patch) {
        const ptLabel = nextPoints.length === 1 ? "1 point" : `${nextPoints.length} points`;
        setMessage(`Object mask ready (${ptLabel}) · Click to refine or press Apply mask.`);
      } else {
        setMessage("No object detected at those points · Click inside the object or press Reset.");
      }
    } catch (err) {
      if (isAbortError(err) || cancelEpochRef.current !== runEpoch) {
        segmentPointsRef.current = prevPoints;
        setSegmentPoints(prevPoints);
        segmentPreviewPatchRef.current = prevPatch;
        setSegmentPreviewPatch(prevPatch);
        setStatus("ready");
        return;
      }
      segmentPointsRef.current = prevPoints;
      setSegmentPoints(prevPoints);
      segmentPreviewPatchRef.current = prevPatch;
      setSegmentPreviewPatch(prevPatch);
      const rawMessage = err instanceof Error ? err.message : String(err);
      const errCode = err instanceof WorkerInferenceError ? err.code : "inference_error";
      const errEngine = err instanceof WorkerInferenceError && err.engine ? err.engine : activeEngine;
      const errModelKey = err instanceof WorkerInferenceError && err.modelKey ? err.modelKey : activeModelKey;
      setStatus("error");
      setMessage(rawMessage);
      setInferenceError({
        code: errCode,
        operation: "segment",
        modelKey: errModelKey,
        engine: errEngine,
        rawMessage
      });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  function undoSegmentPoint() {
    if (busy || segmentPointsRef.current.length === 0) return;
    const nextPoints = segmentPointsRef.current.slice(0, -1);
    if (nextPoints.length === 0) {
      clearSegmentDraft();
      setStatus("ready");
      setMessage("Object prompt cleared · Click on an object to segment.");
      return;
    }
    void runSegmentForPoints(nextPoints);
  }

  function resetSegmentDraft() {
    if (busy) return;
    clearSegmentDraft();
    setStatus("ready");
    setMessage(
      segmentEmbeddingCached
        ? "Object selection reset · Cached embedding ready for next click."
        : "Object selection reset."
    );
  }

  function applySegmentMask() {
    const patch = segmentPreviewPatchRef.current;
    const mask = maskCanvas.current;
    if (!patch || !mask || busy) return;
    const mctx = mask.getContext("2d", { willReadFrequently: true });
    if (!mctx) return;
    const applied = applyMaskPatchToCanvas(mctx, mask.width, mask.height, patch, selectionMode);
    if (applied) {
      if (selectionMode === "add") {
        setMaskBounds(mergeBounds(maskBoundsRef.current, applied));
      } else {
        recomputeBoundsFromMask();
      }
      pushCommand({ kind: "patch", rect: patch.rect, data: patch.data, mode: selectionMode });
    }
    clearSegmentDraft();
    paintOverlay(null);
    setStatus("ready");
    setMessage(
      selectionMode === "add"
        ? "Applied object mask to selection · Ready for Restore or refinement."
        : "Subtracted object mask from selection."
    );
  }

  async function addBatchFiles(fileList: FileList | File[], extraSkippedCount = 0) {
    const rawFiles = Array.from(fileList);
    const incoming = rawFiles.filter(isSupportedImageFile);
    const skippedCount = rawFiles.length - incoming.length + extraSkippedCount;
    if (incoming.length === 0) {
      setStatus("error");
      setMessage("Please choose supported image files (PNG, JPG, WebP, or BMP).");
      return;
    }

    const newItems: BatchQueueItem[] = [];
    for (const file of incoming) {
      const id = `batch-${++batchIdRef.current}`;
      try {
        const meta = await inspectFileForQueue(file);
        newItems.push({
          id,
          file,
          name: file.name,
          fileSize: file.size,
          width: meta.width,
          height: meta.height,
          thumbnailUrl: meta.thumbnailUrl,
          status: "queued",
          progress: 0,
          stageLabel: "Queued"
        });
      } catch (err) {
        newItems.push({
          id,
          file,
          name: file.name,
          fileSize: file.size,
          width: 0,
          height: 0,
          thumbnailUrl: "",
          status: "error",
          progress: 0,
          stageLabel: "Failed",
          error: err instanceof Error ? err.message : `Could not decode "${file.name}".`
        });
      }
    }

    setBatchItems(prev => [...prev, ...newItems]);
    setStatus("ready");
    const skippedNote =
      skippedCount > 0
        ? ` (skipped ${skippedCount} unsupported ${skippedCount === 1 ? "file" : "files"})`
        : "";
    setMessage(`Added ${newItems.length} ${newItems.length === 1 ? "image" : "images"} to batch queue${skippedNote}.`);
  }

  function handleDroppedFiles(fileList: FileList | readonly File[] | null | undefined) {
    const route = routeDroppedFiles(fileList, {
      busy: busyRef.current || busy,
      batchRunning: batchRunningRef.current || batchRunning
    });
    if (route.action === "ignore") return;
    if (route.action === "blocked") {
      setMessage(route.message);
      return;
    }
    if (route.action === "unsupported") {
      setStatus("error");
      setMessage(route.message);
      return;
    }
    if (route.action === "open-single") {
      openImage(route.file);
      return;
    }
    switchWorkspace("batch");
    void addBatchFiles(route.files, route.skippedCount);
  }
  handleDroppedFilesRef.current = handleDroppedFiles;

  function handleBatchRecipeChange(nextRecipe: BatchRecipe) {
    setBatchRecipe(nextRecipe);
    setActiveBatchPresetId("");
    saveActiveBatchRecipe(nextRecipe);
  }

  function handleSelectBatchPreset(presetId: string) {
    const found = allBatchPresets.find(p => p.id === presetId);
    if (!found) return;
    setActiveBatchPresetId(found.id);
    setBatchRecipe(found.recipe);
    saveActiveBatchRecipe(found.recipe);
    setMessage(`Loaded preset "${found.name}".`);
  }

  function handleSaveBatchPreset(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const { preset, userPresets } = upsertUserBatchPreset(trimmed, batchRecipe);
    setUserBatchPresets(userPresets);
    setActiveBatchPresetId(preset.id);
    setStatus("ready");
    setMessage(`Saved preset "${preset.name}".`);
  }

  function handleDeleteBatchPreset(presetId: string) {
    const target = userBatchPresets.find(p => p.id === presetId);
    const next = deleteUserBatchPreset(presetId);
    setUserBatchPresets(next);
    if (activeBatchPresetId === presetId) {
      setActiveBatchPresetId("");
    }
    if (target) {
      setMessage(`Deleted preset "${target.name}".`);
    }
  }

  function removeBatchItem(id: string) {
    setBatchItems(prev => {
      const target = prev.find(item => item.id === id);
      if (target?.thumbnailUrl) URL.revokeObjectURL(target.thumbnailUrl);
      if (target?.outputThumbnailUrl) URL.revokeObjectURL(target.outputThumbnailUrl);
      return prev.filter(item => item.id !== id);
    });
  }

  function clearBatchQueue() {
    if (batchRunning) return;
    setBatchItems(prev => {
      for (const item of prev) {
        if (item.thumbnailUrl) URL.revokeObjectURL(item.thumbnailUrl);
        if (item.outputThumbnailUrl) URL.revokeObjectURL(item.outputThumbnailUrl);
      }
      return [];
    });
    setInferenceError(prev => (prev?.batchItemName ? null : prev));
    setMessage("Batch queue cleared.");
  }

  const updateBatchItem = useCallback((itemId: string, patch: BatchItemUpdate) => {
    setBatchItems(prev =>
      prev.map(it => {
        if (it.id !== itemId) return it;
        let nextOutputThumb = it.outputThumbnailUrl;
        if (patch.outputBlob) {
          if (it.outputThumbnailUrl) URL.revokeObjectURL(it.outputThumbnailUrl);
          nextOutputThumb = URL.createObjectURL(patch.outputBlob);
        }
        return { ...it, ...patch, outputThumbnailUrl: nextOutputThumb };
      })
    );
  }, []);

  async function executeBatchRun(
    itemsToRun: BatchQueueItem[],
    fullQueueSnapshot: BatchQueueItem[],
    overrides?: { engine?: Engine }
  ): Promise<BatchRunSummary | null> {
    if (batchRunning || busy || itemsToRun.length === 0) return null;

    const activeEngine = overrides?.engine ?? engine;
    const controller = new AbortController();
    batchAbortRef.current = controller;
    setInferenceError(null);
    setBatchRunning(true);
    setStatus("running");
    setProgress(0);
    setBatchTelemetry({ progressPct: 0, etaMs: null });
    setMessage(`Running batch on ${itemsToRun.length} ${itemsToRun.length === 1 ? "image" : "images"}…`);

    const totalToRun = itemsToRun.length;
    const itemNameById = new Map(itemsToRun.map(it => [it.id, it.name]));
    let finishedCount = 0;
    let activeItemId: string | null = null;
    let activeItemStartMs = 0;
    let activeItemProgress = 0;
    const recentDurationsMs: number[] = [];

    const handleBatchItemUpdate = (itemId: string, patch: BatchItemUpdate) => {
      updateBatchItem(itemId, patch);

      if (patch.status === "processing") {
        if (activeItemId !== itemId) {
          activeItemId = itemId;
          activeItemStartMs = performance.now();
        }
        activeItemProgress = patch.progress ?? 0;
      } else if (patch.status === "done" || patch.status === "error") {
        finishedCount += 1;
        if (patch.status === "done" && activeItemId === itemId && activeItemStartMs > 0) {
          const elapsed = Math.max(1, performance.now() - activeItemStartMs);
          recentDurationsMs.push(elapsed);
          if (recentDurationsMs.length > 5) recentDurationsMs.shift();
        }
        activeItemId = null;
        activeItemStartMs = 0;
        activeItemProgress = 0;
      } else if (patch.status === "cancelled") {
        activeItemId = null;
        activeItemStartMs = 0;
        activeItemProgress = 0;
      } else if (typeof patch.progress === "number" && itemId === activeItemId) {
        activeItemProgress = patch.progress;
      }

      if (patch.inferenceError) {
        const errPayload = patch.inferenceError;
        setInferenceError({
          code: errPayload.code,
          operation: errPayload.operation ?? (batchRecipe.cutout.enabled ? "cutout" : "enhance"),
          modelKey: errPayload.modelKey,
          engine: errPayload.engine ?? activeEngine,
          rawMessage: errPayload.message,
          batchItemName: itemNameById.get(itemId)
        });
      }

      const aggregatePct = computeBatchProgressPct(finishedCount, activeItemProgress, totalToRun);
      const etaMs = computeBatchEtaMs(recentDurationsMs, finishedCount, activeItemProgress, totalToRun);
      setProgress(aggregatePct);
      setBatchTelemetry({ progressPct: aggregatePct, etaMs });
    };

    const ortPath = new URL("ort/", window.location.href).href;
    const runner = new BatchQueueRunner({
      decodeFile: decodeFileToCanvas,
      runCutoutWorker: ({ width, height, imageRgba, signal, onProgress }) =>
        runCutoutTask(
          { type: "cutout", ortPath, engine: activeEngine, width, height, imageRgba },
          [imageRgba],
          {
            signal,
            onProgress: (pct, label) => onProgress(pct, label),
            onStatus: msg => setMessage(msg)
          }
        ),
      runEnhanceWorker: ({ modelKey, width, height, imageRgba, blendPct, fidelityPct, signal, onProgress }) =>
        runWorkerTask(
          modelKey === "face_restore"
            ? {
                type: "faceRestore",
                ortPath,
                engine: activeEngine,
                width,
                height,
                fidelityPct: fidelityPct ?? 70,
                blendPct: blendPct ?? 85,
                imageRgba
              }
            : {
                type: "enhance",
                ortPath,
                engine: activeEngine,
                modelKey,
                width,
                height,
                blendPct: modelKey === "denoise" ? blendPct ?? 85 : 100,
                imageRgba
              },
          [imageRgba],
          {
            signal,
            onProgress: (pct, label) => onProgress(pct, label),
            onStatus: msg => setMessage(msg)
          }
        ),
      runSharpenWorker: ({ width, height, detailPct, grainPct, imageRgba, signal }) =>
        runWorkerTask(
          { type: "sharpen", width, height, detailPct, grainPct, imageRgba },
          [imageRgba],
          { signal }
        )
    });

    try {
      const summary = await runner.run(
        itemsToRun,
        batchRecipe,
        handleBatchItemUpdate,
        controller.signal,
        fullQueueSnapshot
      );
      if (summary.lastInferenceError) {
        const last = summary.lastInferenceError;
        setInferenceError({
          code: last.error.code,
          operation: last.error.operation ?? (batchRecipe.cutout.enabled ? "cutout" : "enhance"),
          modelKey: last.error.modelKey,
          engine: last.error.engine ?? activeEngine,
          rawMessage: last.error.message,
          batchItemName: last.itemName
        });
      }
      if (summary.cancelled) {
        setStatus("ready");
        setMessage("Batch cancelled. Completed outputs remain ready to download.");
      } else if (summary.failed > 0) {
        setStatus("error");
        setMessage(
          `Batch finished with ${summary.completed} completed and ${summary.failed} failed. Review flagged items or download completed ZIP.`
        );
      } else {
        setStatus("ready");
        setMessage(`Batch complete: ${summary.completed} ${summary.completed === 1 ? "image" : "images"} processed locally.`);
      }
      return summary;
    } finally {
      batchAbortRef.current = null;
      setBatchRunning(false);
      setBatchTelemetry(null);
      setProgress(null);
    }
  }

  function runBatch() {
    const current = batchItemsRef.current;
    if (current.length === 0) return;
    const currentHash = computeRecipeHash(batchRecipe);
    const pending = current.filter(
      i => i.status !== "done" || isBatchItemOutdated(i, currentHash)
    );
    if (pending.length > 0) {
      void executeBatchRun(pending, current);
    } else {
      const reset = current.map(i => {
        if (i.outputThumbnailUrl) URL.revokeObjectURL(i.outputThumbnailUrl);
        return {
          ...i,
          status: "queued" as const,
          progress: 0,
          stageLabel: "Queued",
          error: undefined,
          appliedRecipeHash: undefined,
          outputBlob: undefined,
          outputThumbnailUrl: undefined
        };
      });
      setBatchItems(reset);
      void executeBatchRun(reset, reset);
    }
  }

  async function previewBatchItem(id: string): Promise<boolean> {
    const current = batchItemsRef.current;
    const target = current.find(i => i.id === id);
    if (!target || batchRunning || busy) return false;
    const currentHash = computeRecipeHash(batchRecipe);
    if (target.status === "done" && target.outputBlob && !isBatchItemOutdated(target, currentHash)) {
      return true;
    }
    const summary = await executeBatchRun([target], current);
    return Boolean(summary && summary.completed === 1 && !summary.cancelled && summary.failed === 0);
  }

  function retryFailedBatchItems(overrides?: { engine?: Engine }) {
    const current = batchItemsRef.current;
    if (batchRunning || busy) return;
    const failedItems = current.filter(i => i.status === "error");
    if (failedItems.length === 0) return;
    const failedIds = new Set(failedItems.map(i => i.id));
    const nextQueue = current.map(i => {
      if (!failedIds.has(i.id)) return i;
      if (i.outputThumbnailUrl) URL.revokeObjectURL(i.outputThumbnailUrl);
      return {
        ...i,
        status: "queued" as const,
        progress: 0,
        stageLabel: "Queued",
        error: undefined,
        appliedRecipeHash: undefined,
        outputBlob: undefined,
        outputThumbnailUrl: undefined
      };
    });
    const toRun = nextQueue.filter(i => failedIds.has(i.id));
    setBatchItems(nextQueue);
    void executeBatchRun(toRun, nextQueue, overrides);
  }

  function retryBatchItem(id: string) {
    const current = batchItemsRef.current;
    const target = current.find(i => i.id === id);
    if (!target || batchRunning) return;
    if (target.outputThumbnailUrl) URL.revokeObjectURL(target.outputThumbnailUrl);
    const resetTarget: BatchQueueItem = {
      ...target,
      status: "queued",
      progress: 0,
      stageLabel: "Queued",
      error: undefined,
      appliedRecipeHash: undefined,
      outputBlob: undefined,
      outputThumbnailUrl: undefined
    };
    const nextQueue = current.map(i => (i.id === id ? resetTarget : i));
    setBatchItems(nextQueue);
    void executeBatchRun([resetTarget], nextQueue);
  }

  function cancelBatch() {
    batchAbortRef.current?.abort();
  }

  function downloadSingleBatchItem(id: string) {
    const target = batchItemsRef.current.find(i => i.id === id);
    if (!target || !target.outputBlob) return;
    const url = URL.createObjectURL(target.outputBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = target.outputName || target.name;
    a.click();
    URL.revokeObjectURL(url);
    setStatus("ready");
    setMessage(`Downloaded ${target.outputName || target.name} (${formatBytes(target.outputBlob.size)}).`);
  }

  async function downloadBatchZip() {
    const currentHash = computeRecipeHash(batchRecipe);
    const hasOutdated = batchItemsRef.current.some(i => isBatchItemOutdated(i, currentHash));
    if (hasOutdated) {
      setStatus("error");
      setMessage("Recipe changed since the last run. Re-run outdated items before downloading ZIP.");
      return;
    }
    const ready = batchItemsRef.current.filter(
      (i): i is BatchQueueItem & { outputBlob: Blob } => i.status === "done" && Boolean(i.outputBlob)
    );
    if (ready.length === 0 || batchZipping) return;
    setBatchZipping(true);
    try {
      const zipBlob = await createZipBlob(
        ready.map(item => ({
          name: item.outputName || item.name,
          blob: item.outputBlob
        }))
      );
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `kroma-batch-${ready.length}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus("ready");
      setMessage(`Downloaded ZIP archive with ${ready.length} ${ready.length === 1 ? "image" : "images"} (${formatBytes(zipBlob.size)}).`);
    } catch (err) {
      setStatus("error");
      setMessage(`ZIP export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBatchZipping(false);
    }
  }

  async function showComparison(
    beforeCanvas: HTMLCanvasElement,
    afterCanvas: HTMLCanvasElement,
    doneMsg: string,
    source: ComparisonSource = null
  ) {
    const [bUrl, aUrl] = await Promise.all([canvasToObjectUrl(beforeCanvas), canvasToObjectUrl(afterCanvas)]);
    revokePreviewUrls();
    previewUrlsRef.current = { before: bUrl, after: aUrl };
    resultCanvasRef.current = afterCanvas;
    setBeforeUrl(bUrl);
    setAfterUrl(aUrl);
    setDimensions(`${afterCanvas.width.toLocaleString()} × ${afterCanvas.height.toLocaleString()}`);
    setSplit(50);
    showResultRef.current = true;
    setShowResult(true);
    setComparisonSource(source);
    setStatus("ready");
    setProgress(null);
    setMessage(doneMsg);
    scheduleAutosave(250);
  }

  async function runSingleImageInference(
    activeDocId: number,
    options: ResolveInferenceErrorOptions,
    task: () => Promise<void>
  ): Promise<void> {
    try {
      await task();
    } catch (err) {
      if (docIdRef.current !== activeDocId) return;
      const resolved = resolveInferenceError(err, options);
      if (resolved.inferenceError) {
        setInferenceError(resolved.inferenceError);
      }
      setStatus(resolved.status);
      setProgress(resolved.progress);
      setMessage(resolved.message);
    } finally {
      setBusy(false);
    }
  }

  async function restore(overrides?: { engine?: Engine; procRes?: ProcRes }) {
    const image = imageCanvas.current;
    const mask = maskCanvas.current;
    if (!image || !mask || !fileName || busy) return;

    const activeEngine = overrides?.engine ?? engine;
    const activeProcRes = overrides?.procRes ?? procRes;

    const bounds = maskBoundsRef.current ? clampRect(maskBoundsRef.current, mask.width, mask.height) : null;
    const clusters = bounds ? extractRoiClusters(mask, bounds, Number(activeProcRes)) : [];
    if (clusters.length === 0) {
      setStatus("error");
      setMessage("Paint a repair mask over the area you want to restore first.");
      return;
    }

    const activeDocId = docIdRef.current;
    setInferenceError(null);
    const runCancelEpoch = cancelEpochRef.current;
    setBusy(true);
    setStatus("loading");
    setProgress(null);

    const outCanvas = document.createElement("canvas");
    outCanvas.width = image.width;
    outCanvas.height = image.height;
    const outCtx = outCanvas.getContext("2d", { willReadFrequently: true })!;
    outCtx.drawImage(image, 0, 0);

    const ortPath = new URL("ort/", window.location.href).href;

    await runSingleImageInference(
      activeDocId,
      {
        operation: "restore",
        defaultEngine: activeEngine,
        defaultModelKey: "migan",
        procRes: activeProcRes,
        formatFailureMessage: detail =>
          `Inference failed: ${detail}. Try WASM if WebGPU ran out of memory, or lower ROI budget.`
      },
      async () => {
        for (let i = 0; i < clusters.length; i++) {
          if (docIdRef.current !== activeDocId || cancelEpochRef.current !== runCancelEpoch) return;
          const { roi, inferW, inferH, downscaled } = clusters[i];
          setMessage(
            `Restoring region ${i + 1} / ${clusters.length} (${roi.w}×${roi.h}${downscaled ? ` → ${inferW}×${inferH} budget` : ""})…`
          );

          const roiImgCanvas = document.createElement("canvas");
          roiImgCanvas.width = inferW;
          roiImgCanvas.height = inferH;
          const roiImgCtx = roiImgCanvas.getContext("2d", { willReadFrequently: true })!;
          roiImgCtx.drawImage(image, roi.x, roi.y, roi.w, roi.h, 0, 0, inferW, inferH);

          const roiImgData = roiImgCtx.getImageData(0, 0, inferW, inferH);
          fillTransparentForInpaint(roiImgData, expandBg, expandSolid);

          const roiMaskCanvas = document.createElement("canvas");
          roiMaskCanvas.width = inferW;
          roiMaskCanvas.height = inferH;
          const rmCtx = roiMaskCanvas.getContext("2d", { willReadFrequently: true })!;
          rmCtx.imageSmoothingEnabled = false;
          rmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, inferW, inferH);

          const imgBuf = roiImgData.data.buffer;
          const maskBuf = rmCtx.getImageData(0, 0, inferW, inferH).data.buffer;

          const res = await runWorkerTask(
            { type: "run", ortPath, engine: activeEngine, width: inferW, height: inferH, imageRgba: imgBuf, maskRgba: maskBuf },
            [imgBuf, maskBuf]
          );
          if (docIdRef.current !== activeDocId) return;

          const rawRoi = document.createElement("canvas");
          rawRoi.width = res.width;
          rawRoi.height = res.height;
          rawRoi.getContext("2d", { willReadFrequently: true })!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);

          const roiScaled = document.createElement("canvas");
          roiScaled.width = roi.w;
          roiScaled.height = roi.h;
          roiScaled.getContext("2d", { willReadFrequently: true })!.drawImage(rawRoi, 0, 0, roi.w, roi.h);

          const featherMaskCanvas = document.createElement("canvas");
          featherMaskCanvas.width = roi.w;
          featherMaskCanvas.height = roi.h;
          const fmCtx = featherMaskCanvas.getContext("2d", { willReadFrequently: true })!;
          if (featherPx > 0) fmCtx.filter = `blur(${featherPx}px)`;
          fmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, roi.w, roi.h);
          fmCtx.filter = "none";

          const origRoi = outCtx.getImageData(roi.x, roi.y, roi.w, roi.h);
          const repRoi = roiScaled.getContext("2d")!.getImageData(0, 0, roi.w, roi.h);
          const rawMaskRoi = mask.getContext("2d")!.getImageData(roi.x, roi.y, roi.w, roi.h);
          const maskRoi = fmCtx.getImageData(0, 0, roi.w, roi.h);
          // Keep 100% repair opacity everywhere inside the unfeathered mask so fake border pixels never bleed back in
          for (let p = 0; p < maskRoi.data.length; p += 4) {
            if (rawMaskRoi.data[p] < 128) maskRoi.data[p] = 0;
          }
          const blended = compositeMaskedRegion(origRoi.data, repRoi.data, maskRoi.data);
          outCtx.putImageData(new ImageData(blended, roi.w, roi.h), roi.x, roi.y);
        }

        if (docIdRef.current !== activeDocId || cancelEpochRef.current !== runCancelEpoch) return;
        setInferenceError(null);
        setModelCacheRefreshToken(t => t + 1);
        const cmpSrc: ComparisonSource = workspaceRef.current === "expand" ? "expand" : "restore";
        await showComparison(
          image,
          outCanvas,
          `Restored ${clusters.length} region${clusters.length > 1 ? "s" : ""}. Compare or commit result.`,
          cmpSrc
        );
      }
    );
  }

  async function enhance(overrides?: { engine?: Engine }) {
    const source = getCommittedCanvas();
    if (!source || !fileName || busy) return;

    const activeEngine = overrides?.engine ?? engine;

    if (enhanceMode === "sharpen" || enhanceMode === "sharpen_grain") {
      if (enhanceMaskOnly && !maskBoundsRef.current) {
        setStatus("error");
        setMessage("Paint a mask in Restore before applying mask-only enhancement.");
        return;
      }
      const activeDocId = docIdRef.current;
      const mode = enhanceMode;
      setInferenceError(null);
      setBusy(true);
      setStatus("running");
      setProgress(null);
      setMessage(mode === "sharpen" ? "Applying sharpen filter…" : "Applying sharpen + grain filter…");

      const w = source.width;
      const h = source.height;
      const src = source.getContext("2d")!.getImageData(0, 0, w, h);
      const transfer: Transferable[] = [src.data.buffer];
      let maskBuf: ArrayBuffer | undefined;
      if (enhanceMaskOnly && maskCanvas.current && maskCanvas.current.width === w && maskCanvas.current.height === h) {
        maskBuf = maskCanvas.current.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
        transfer.push(maskBuf);
      }
      const grain = mode === "sharpen_grain" ? grainAmount : 0;

      await runSingleImageInference(
        activeDocId,
        {
          operation: "enhance",
          defaultEngine: "wasm",
          unwrapWorkerError: false,
          formatFailureMessage: detail => `Enhancement failed: ${detail}`
        },
        async () => {
          const res = await runWorkerTask(
            {
              type: "sharpen",
              width: w,
              height: h,
              detailPct: detailAmount,
              grainPct: grain,
              imageRgba: src.data.buffer,
              maskRgba: maskBuf
            },
            transfer
          );
          if (docIdRef.current !== activeDocId) return;
          const outCanvas = document.createElement("canvas");
          outCanvas.width = res.width;
          outCanvas.height = res.height;
          outCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);
          setInferenceError(null);
          await showComparison(
            source,
            outCanvas,
            `${mode === "sharpen" ? "Sharpen" : "Sharpen + Grain"} applied (CPU filter). Compare or commit result.`,
            "enhance"
          );
        }
      );
      return;
    }

    if (enhanceMode === "denoise" || enhanceMode === "face_restore") {
      if (enhanceMaskOnly && !maskBoundsRef.current) {
        setStatus("error");
        setMessage("Paint a mask in Restore before applying mask-only enhancement.");
        return;
      }
      const activeDocId = docIdRef.current;
      const mode = enhanceMode;
      setInferenceError(null);
      setBusy(true);
      setStatus("loading");
      setProgress(null);
      setMessage(mode === "denoise" ? "Starting 1× AI denoiser…" : "Starting AI face restoration…");

      const w = source.width;
      const h = source.height;
      const imgBuf = source.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
      const transfer: Transferable[] = [imgBuf];
      let maskBuf: ArrayBuffer | undefined;
      if (enhanceMaskOnly && maskCanvas.current && maskCanvas.current.width === w && maskCanvas.current.height === h) {
        maskBuf = maskCanvas.current.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
        transfer.push(maskBuf);
      }
      const ortPath = new URL("ort/", window.location.href).href;

      await runSingleImageInference(
        activeDocId,
        {
          operation: "enhance",
          defaultEngine: activeEngine,
          handleAbort: true,
          reportBannerError: true,
          formatFailureMessage: detail => `Enhancement failed: ${detail}`
        },
        async () => {
          const res = await runWorkerTask(
            mode === "denoise"
              ? {
                  type: "enhance",
                  ortPath,
                  engine: activeEngine,
                  modelKey: "denoise",
                  width: w,
                  height: h,
                  blendPct: denoiseBlend,
                  imageRgba: imgBuf,
                  maskRgba: maskBuf
                }
              : {
                  type: "faceRestore",
                  ortPath,
                  engine: activeEngine,
                  width: w,
                  height: h,
                  fidelityPct: faceRestoreFidelity,
                  blendPct: faceRestoreBlend,
                  imageRgba: imgBuf,
                  maskRgba: maskBuf
                },
            transfer
          );
          if (docIdRef.current !== activeDocId) return;

          setInferenceError(null);
          setModelCacheRefreshToken(t => t + 1);

          if (mode === "face_restore" && res.facesDetected === 0) {
            setStatus("ready");
            setProgress(null);
            setMessage("No faces detected in this image. Image was left unchanged.");
            return;
          }

          const outCanvas = document.createElement("canvas");
          outCanvas.width = res.width;
          outCanvas.height = res.height;
          outCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);
          const doneMsg =
            mode === "denoise"
              ? "AI Denoise (1x) complete. Compare or commit result."
              : `Restored ${res.facesDetected ?? 1} ${(res.facesDetected ?? 1) === 1 ? "face" : "faces"} (1x). Compare or commit result.`;
          await showComparison(source, outCanvas, doneMsg, "enhance");
        }
      );
      return;
    }

    const activeDocId = docIdRef.current;
    setInferenceError(null);
    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Starting AI upscaler…");

    const w = source.width;
    const h = source.height;
    const imgBuf = source.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
    const ortPath = new URL("ort/", window.location.href).href;

    await runSingleImageInference(
      activeDocId,
      {
        operation: "enhance",
        defaultEngine: activeEngine,
        defaultModelKey: enhanceMode,
        formatFailureMessage: detail => `Enhancement failed: ${detail}`
      },
      async () => {
        const res = await runWorkerTask(
          { type: "enhance", ortPath, engine: activeEngine, modelKey: enhanceMode, width: w, height: h, imageRgba: imgBuf },
          [imgBuf]
        );
        if (docIdRef.current !== activeDocId) return;
        const outCanvas = document.createElement("canvas");
        outCanvas.width = res.width;
        outCanvas.height = res.height;
        outCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);
        setInferenceError(null);
        setModelCacheRefreshToken(t => t + 1);
        await showComparison(source, outCanvas, "AI upscale complete. Compare or export.", "enhance");
      }
    );
  }

  async function runCutout(overrides?: { engine?: Engine }) {
    const committed = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    if (!committed || !fileName || busy) return;

    const activeEngine = overrides?.engine ?? engine;
    const w = committed.width;
    const h = committed.height;
    if (w * h > MAX_SOURCE_PIXELS) {
      setStatus("error");
      setMessage(`Image (${w.toLocaleString()} × ${h.toLocaleString()}) exceeds the ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`);
      return;
    }

    const activeDocId = docIdRef.current;
    setInferenceError(null);
    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Starting background cutout…");

    const srcSnapshot = document.createElement("canvas");
    srcSnapshot.width = w;
    srcSnapshot.height = h;
    const srcCtx = srcSnapshot.getContext("2d", { willReadFrequently: true })!;
    srcCtx.drawImage(committed, 0, 0);
    const srcImageData = srcCtx.getImageData(0, 0, w, h);
    const imgBuf = srcImageData.data.buffer.slice(0);
    const ortPath = new URL("ort/", window.location.href).href;

    await runSingleImageInference(
      activeDocId,
      {
        operation: "cutout",
        defaultEngine: activeEngine,
        defaultModelKey: "cutout",
        formatFailureMessage: detail => `Cutout failed: ${detail}`
      },
      async () => {
        const res = await runCutoutTask(
          { type: "cutout", ortPath, engine: activeEngine, width: w, height: h, imageRgba: imgBuf },
          [imgBuf]
        );
        if (docIdRef.current !== activeDocId) return;

        cutoutSourceCanvasRef.current = srcSnapshot;
        cutoutSourceRgbaRef.current = new Uint8ClampedArray(srcImageData.data);
        cutoutRawAlphaRef.current = new Uint8ClampedArray(res.alpha);

        const touchup = document.createElement("canvas");
        touchup.width = w;
        touchup.height = h;
        cutoutTouchupCanvasRef.current = touchup;
        cutoutPreviewCanvasRef.current = null;
        cutoutHasTouchupRef.current = false;
        cutoutFullResDirtyRef.current = true;
        cutoutPreviewCtxRef.current?.invalidateTouchup();
        resetCutoutHistory();

        setCutoutHasTouchup(false);
        setShowResult(false);
        setCutoutActive(true);
        renderCutoutPreview(cutoutFeather, cutoutThreshold);
        setInferenceError(null);
        setModelCacheRefreshToken(t => t + 1);
        setStatus("ready");
        setProgress(null);
        setMessage(
          `Background removed (${res.engine === "webgpu" ? "WebGPU" : "WASM"}). Inspect edges or commit result.`
        );
      }
    );
  }

  function retryFailedInference(overrides?: { engine?: Engine; procRes?: ProcRes }) {
    if (!inferenceError || anyBusy) return;
    if (workspace === "batch") {
      retryFailedBatchItems({ engine: overrides?.engine });
      return;
    }
    if (inferenceError.operation === "restore") {
      void restore(overrides);
    } else if (inferenceError.operation === "enhance") {
      void enhance({ engine: overrides?.engine });
    } else if (inferenceError.operation === "cutout") {
      void runCutout({ engine: overrides?.engine });
    } else if (inferenceError.operation === "segment" && segmentPointsRef.current.length > 0) {
      void runSegmentForPoints(segmentPointsRef.current, { engine: overrides?.engine });
    }
  }

  function handleSwitchToWasmAndRetry() {
    setEngine("wasm");
    retryFailedInference({ engine: "wasm" });
  }

  function handleLowerRoiAndRetry() {
    setProcRes("1024");
    retryFailedInference({ procRes: "1024" });
  }

  async function handleClearCacheAndRetry() {
    if (!inferenceError || anyBusy) return;
    const failedError = inferenceError;
    await clearModelCache(failedError.modelKey, false);
    if (workspace === "batch") {
      retryFailedBatchItems();
      return;
    }
    if (failedError.operation === "restore") {
      void restore();
    } else if (failedError.operation === "enhance") {
      void enhance();
    } else if (failedError.operation === "cutout") {
      void runCutout();
    } else if (failedError.operation === "segment" && segmentPointsRef.current.length > 0) {
      void runSegmentForPoints(segmentPointsRef.current);
    }
  }

  async function compareCutout() {
    if (!cutoutSourceCanvasRef.current || busy) return;
    const fullRes = materializeFullResCutout(cutoutFeather, cutoutThreshold);
    if (!fullRes) return;
    await showComparison(
      cutoutSourceCanvasRef.current,
      fullRes,
      "Comparing original vs cutout. Drag divider or commit result.",
      "cutout"
    );
  }

  function clearCutoutTouchups() {
    const tCanvas = cutoutTouchupCanvasRef.current;
    if (!tCanvas || !cutoutHasTouchupRef.current) return;
    if (cutoutRafRef.current !== null) {
      cancelAnimationFrame(cutoutRafRef.current);
      cutoutRafRef.current = null;
    }
    tCanvas.getContext("2d")!.clearRect(0, 0, tCanvas.width, tCanvas.height);
    pushCutoutCommand({ kind: "clear" });
    cutoutHasTouchupRef.current = false;
    cutoutFullResDirtyRef.current = true;
    cutoutPreviewCtxRef.current?.invalidateTouchup();
    setCutoutHasTouchup(false);
    renderCutoutPreview(cutoutFeather, cutoutThreshold);
    setMessage("Reset cutout touch-up strokes.");
  }

  function handleUploadCutoutBg(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setStatus("error");
      setMessage("Please choose a supported background image file.");
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (img.naturalWidth * img.naturalHeight > MAX_SOURCE_PIXELS) {
        setStatus("error");
        setMessage(
          `Background image (${img.naturalWidth.toLocaleString()} × ${img.naturalHeight.toLocaleString()}) exceeds the ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP memory limit.`
        );
        return;
      }
      // Downscale immediately if larger than working canvas to preserve memory bounds
      const workingW = imageCanvas.current?.width || img.naturalWidth;
      const workingH = imageCanvas.current?.height || img.naturalHeight;
      const scale = Math.min(1, Math.max(workingW / Math.max(1, img.naturalWidth), workingH / Math.max(1, img.naturalHeight)));
      const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
      const targetH = Math.max(1, Math.round(img.naturalHeight * scale));
      const bgCanvas = document.createElement("canvas");
      bgCanvas.width = targetW;
      bgCanvas.height = targetH;
      const ctx = bgCanvas.getContext("2d", { willReadFrequently: true })!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, targetW, targetH);

      cutoutBgSourceRef.current = bgCanvas;
      cutoutBgScaledRef.current = null;
      setCutoutBgName(file.name);
      setCutoutBackdrop("image");
      setCutoutBgVersion(v => v + 1);
      setStatus("ready");
      setMessage(`Loaded background image: ${file.name}.`);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setStatus("error");
      setMessage("Could not decode background image file.");
    };
    img.src = url;
  }

  function clearCutoutBgImage() {
    cutoutBgSourceRef.current = null;
    cutoutBgScaledRef.current = null;
    setCutoutBgName("");
    setCutoutBgVersion(v => v + 1);
  }

  function handoffCutoutMask(selection: MaskHandoffSelection) {
    const rawAlpha = cutoutRawAlphaRef.current;
    const srcCanvas = cutoutSourceCanvasRef.current;
    const mask = maskCanvas.current;
    if (!rawAlpha || !srcCanvas || !mask || busy) return;

    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const touchupCanvas = cutoutTouchupCanvasRef.current;
    const touchupRgba = touchupCanvas
      ? touchupCanvas.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data
      : undefined;

    const refinedMatte = refineAlphaMatte(rawAlpha, w, h, cutoutThreshold, cutoutFeather, touchupRgba);
    const maskRgba = matteToMaskCanvasRgba(refinedMatte, selection);

    clearActiveSeed();
    mask.width = w;
    mask.height = h;
    mask.getContext("2d", { willReadFrequently: true })!.putImageData(
      new ImageData(new Uint8ClampedArray(maskRgba), w, h),
      0,
      0
    );

    const cp = document.createElement("canvas");
    cp.width = w;
    cp.height = h;
    cp.getContext("2d")!.drawImage(mask, 0, 0);
    checkpointMaskRef.current = cp;
    commandsRef.current = [];
    commandIdxRef.current = 0;
    if (docRef.current) docRef.current.mask.commands = [];

    checkpointBoundsRef.current = recomputeBoundsFromMask();
    invalidateMaskProxy();
    showMaskRef.current = true;
    setShowMask(true);
    paintOverlay(null);
    syncHistoryFlags();

    // Restore base image before switching away from Cutout
    clearCutoutState(true);
    showResultRef.current = false;
    setShowResult(false);

    const target = cutoutMaskTarget;
    if (maskBoundsRef.current) {
      if (target === "edit") setAdjMaskOnly(true);
      if (target === "enhance") setEnhanceMaskOnly(true);
    }

    workspaceRef.current = target;
    setWorkspace(target);
    if (docRef.current) scheduleAutosave(250);

    const targetLabel = target === "edit" ? "Edit" : target === "enhance" ? "Enhance" : "Restore";
    setStatus("ready");
    setMessage(
      `Transferred ${selection} matte to mask in ${targetLabel} workspace. Original image restored.`
    );
  }

  function useResultAsInput() {
    const isCutoutResult = workspace === "cutout" || comparisonSource === "cutout";
    const res =
      workspace === "cutout" && cutoutActive
        ? materializeFullResCutout(cutoutFeather, cutoutThreshold)
        : workspace === "cutout" && cutoutPreviewCanvasRef.current
        ? cutoutPreviewCanvasRef.current
        : resultCanvasRef.current;
    if (!res) return;
    resultCanvasRef.current = null;
    setExpandLeft(0);
    setExpandRight(0);
    setExpandTop(0);
    setExpandBottom(0);
    setComparisonSource(null);
    const op: EditOperation = isCutoutResult
      ? { id: String(Date.now()), kind: "cutout", label: "Background cutout" }
      : { id: String(Date.now()), kind: "restore", label: "Applied AI result", regions: 1 };
    pushDocumentState(res, op, undefined, undefined, { preserveViewport: true });
    setMessage(isCutoutResult ? "Cutout committed to document history." : "Result committed to document history.");
  }

  function updateSplit(clientX: number, el: HTMLDivElement) {
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.max(0, Math.min(100, pct)));
  }

  function zoomToActualPixels() {
    if (showResult) {
      const preferredImg = compareLayout === "side" ? sideAfterImgRef.current : compareAfterImgRef.current;
      const preferredRect = preferredImg?.getBoundingClientRect();
      const targetImg =
        preferredImg && preferredRect && preferredRect.width > 0
          ? preferredImg
          : holdingOriginalImgRef.current;
      if (!targetImg) return;
      const rect = targetImg.getBoundingClientRect();
      const intrinsicWidth = resultCanvasRef.current?.width || targetImg.naturalWidth;
      if (rect.width <= 0 || intrinsicWidth <= 0) return;
      setZoom(z => computeActualPixelsZoom(z, rect.width, intrinsicWidth));
      setPan({ x: 0, y: 0 });
      return;
    }
    const canvas = imageCanvas.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || canvas.width <= 0) return;
    setZoom(z => computeActualPixelsZoom(z, rect.width, canvas.width));
    setPan({ x: 0, y: 0 });
  }

  const activeDrafts = useMemo(
    () =>
      getActiveDraftKinds({
        hasDocument: Boolean(fileName),
        hasEditAdjustments: !isDefaultAdj(adj),
        hasCropDraft: cropMode && Boolean(cropRect),
        hasTextDraft: textActive && textInput.trim().length > 0,
        hasOutpaintDraft: expandLeft + expandRight + expandTop + expandBottom > 0,
        hasCutoutDraft: cutoutActive
      }),
    [fileName, adj, cropMode, cropRect, textActive, textInput, expandLeft, expandRight, expandTop, expandBottom, cutoutActive]
  );

  const hasUnsavedChanges = useMemo(
    () =>
      computeHasUnsavedChanges({
        hasDocument: Boolean(fileName),
        hasEditAdjustments: !isDefaultAdj(adj),
        hasCropDraft: cropMode && Boolean(cropRect),
        hasTextDraft: textActive && textInput.trim().length > 0,
        hasOutpaintDraft: expandLeft + expandRight + expandTop + expandBottom > 0,
        hasCutoutDraft: cutoutActive,
        busy,
        batchRunning,
        importingArchive,
        pendingAutosave: pendingAutosaveRef.current,
        saveStatus
      }),
    [
      fileName,
      adj,
      cropMode,
      cropRect,
      textActive,
      textInput,
      expandLeft,
      expandRight,
      expandTop,
      expandBottom,
      cutoutActive,
      busy,
      batchRunning,
      importingArchive,
      saveStatus
    ]
  );
  hasUnsavedChangesRef.current = hasUnsavedChanges;

  const hasPendingEditAdjustments = Boolean(fileName) && !isDefaultAdj(adj);
  const hasActiveRedactPreview = canRedact && redactRegions.some(r => r.active);
  const hasEditPreview = workspace === "edit" && !showResult && (hasPendingEditAdjustments || hasActiveRedactPreview);

  const exportSource = useMemo(() => {
    if (workspace === "cutout" && cutoutActive && cutoutPreviewCanvasRef.current) {
      return cutoutPreviewCanvasRef.current;
    }
    if (showResult && resultCanvasRef.current) {
      return resultCanvasRef.current;
    }
    if (showExport && hasEditPreview) {
      const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
      if (base) {
        return applyCanvasAdjustments(
          base,
          adj,
          adjMaskOnly && maskBoundsRef.current ? maskCanvas.current : null
        );
      }
    }
    return imageCanvas.current;
  }, [workspace, cutoutActive, showResult, showExport, hasEditPreview, adj, adjMaskOnly, docVersion, maskVersion]);

  const cutoutIsTransparent =
    cutoutBackdrop === "transparent" ||
    (cutoutBackdrop === "image" && !cutoutBgSourceRef.current);

  const exportSourceHasTransparency =
    workspace === "cutout" && cutoutActive ? cutoutIsTransparent : true;

  const cutoutControlsDisabled = !fileName || !cutoutActive || busy;

  const anyBusy = busy || batchRunning || prefetchingModel;
  const batchTotalBytes = batchItems.reduce((sum, i) => sum + i.fileSize, 0);

  const saveStatusLabel =
    saveStatus === "saving"
      ? "Saving…"
      : saveStatus === "saved"
      ? "Saved locally"
      : saveStatus === "paused"
      ? "Autosave paused"
      : saveStatus === "quota"
      ? "Storage full"
      : saveStatus === "unavailable"
      ? "Local save off"
      : "Autosave ready";

  const comparisonLabel =
    comparisonSource === "enhance"
      ? "Enhance preview · Uncommitted"
      : comparisonSource === "expand"
      ? "Outpaint preview · Uncommitted"
      : comparisonSource === "restore"
      ? "Restore preview · Uncommitted"
      : comparisonSource === "cutout"
      ? "Cutout preview · Uncommitted"
      : "Comparison preview · Uncommitted";

  const handleBackToEditor = () => {
    showResultRef.current = false;
    setShowResult(false);
    const base = imageCanvas.current;
    if (base && base.width > 0 && base.height > 0) {
      setDimensions(`${base.width.toLocaleString()} × ${base.height.toLocaleString()}`);
    }
    scheduleAutosave(400);
  };

  const toggleEditSection = (section: EditSection) => {
    setActiveEditSection(prev => {
      const next = prev === section ? null : section;
      if (next === "annotate" || next === "redact") {
        setCropMode(false);
        setCropRect(null);
        cropDragRef.current = null;
      }
      if (next !== "annotate" && next !== "redact" && !cropMode) {
        paintOverlay(null);
      }
      return next;
    });
  };

  const showUndoRedoActions = workspace !== "batch" && Boolean(fileName);
  const showStatusLine = anyBusy || progress !== null || status === "error";
  const compactSaveStatusLabel = saveStatus === "saved" ? "Saved" : saveStatusLabel;

  useEffect(() => {
    if (!mobileToolbarMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (mobileToolbarMenuRef.current && !mobileToolbarMenuRef.current.contains(event.target as Node)) {
        setMobileToolbarMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobileToolbarMenuOpen(false);
        mobileToolbarTriggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileToolbarMenuOpen]);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <img src="./logo.svg" alt="Kroma Studio" className="brand-logo" />
          <div><strong>KROMA STUDIO</strong><span>LOCAL EDITOR · AI RESTORATION</span></div>
        </div>
        <nav className="nav-tabs" aria-label="Workspace modes">
          {(["restore", "edit", "expand", "enhance", "cutout", "batch"] as WorkspaceTab[]).map(tab => {
            const showEditPendingDot = tab === "edit" && hasPendingEditAdjustments;
            return (
              <button
                key={tab}
                className={`nav-tab ${workspace === tab ? "active" : ""}`}
                onClick={() => requestWorkspaceSwitch(tab)}
                disabled={anyBusy}
                title={showEditPendingDot ? "Edit (unapplied Color & Tone adjustments)" : undefined}
              >
                {getWorkspaceTabLabel(tab)}
                {showEditPendingDot && (
                  <>
                    <span className="nav-tab-dot" aria-hidden="true" />
                    <span className="sr-only"> (unapplied adjustments)</span>
                  </>
                )}
              </button>
            );
          })}
        </nav>
        <div className="topbar-right">
          <button className="subtle small-btn" onClick={() => setShowShortcuts(s => !s)} title="Keyboard shortcuts (?)">?</button>
          {workspace !== "batch" && (
            <>
              <button className="subtle small-btn" onClick={() => void copyActiveImage()} disabled={!fileName || busy} title={`Copy image as PNG (${primaryMod}+C)`}>Copy</button>
              <button
                className="primary small-btn"
                onClick={() => {
                  if (workspace === "cutout" && cutoutActive) {
                    materializeFullResCutout(cutoutFeather, cutoutThreshold);
                  }
                  setShowExport(true);
                }}
                disabled={!fileName || busy}
              >
                ↓ Export
              </button>
            </>
          )}
        </div>
      </header>

      {showShortcuts && (
        <div className="shortcuts-bar" role="region" aria-label="Keyboard shortcuts">
          <div className="shortcuts-row">
            <span><b>O / W / B / E / M / L / C / H / S / J</b> Switch tools</span>
            <span><b>[ / ]</b> Brush size (Restore / Cutout)</span>
            <span><b>+ / -</b> Zoom</span>
            <span><b>1 / 0</b> Actual / Fit</span>
            <span><b>Space + Drag</b> Pan canvas</span>
            <span><b>Scroll</b> Zoom toward cursor</span>
          </div>
          <div className="shortcuts-row">
            <span><b>{primaryMod}+V</b> Paste image</span>
            <span><b>{primaryMod}+C</b> Copy image as PNG</span>
            <span><b>{primaryMod}+Z / {primaryMod}+Y</b> Undo / Redo (mask, cutout, or edit)</span>
            <span><b>{primaryMod}+Alt+Z / {primaryMod}+Alt+Y</b> Undo / Redo image edit (Restore)</span>
            <span><b>Alt + Click</b> Subtract Wand / Color Range · Sample Clone / Heal source</span>
            <span><b>Enter / Esc</b> Apply / Cancel crop</span>
            <span><b>Arrows (+Shift)</b> Nudge crop 1px (10px)</span>
            <span><b>Hold Tab</b> Preview original (Compare)</span>
            <span><b>?</b> Toggle shortcuts</span>
          </div>
        </div>
      )}

      <section className="workspace">
        <div className="toolbar">
          {workspace === "batch" ? (
            <div className="file-control">
              <button className="primary" onClick={() => batchFileRef.current?.click()} disabled={batchRunning}>＋ Add images</button>
              <input
                ref={batchFileRef}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp,image/bmp"
                hidden
                onChange={e => {
                  if (e.target.files && e.target.files.length > 0) {
                    void addBatchFiles(e.target.files);
                  }
                  e.target.value = "";
                }}
              />
              <div className="file-meta">
                <strong>
                  {batchItems.length > 0
                    ? `${batchItems.length} ${batchItems.length === 1 ? "image" : "images"} queued · ${formatBytes(batchTotalBytes)}`
                    : "No images queued"}
                </strong>
                <span>PNG · JPG · WEBP · BMP</span>
              </div>
            </div>
          ) : (
            <div className="file-control">
              <button className="primary toolbar-open-btn" onClick={() => fileRef.current?.click()} disabled={busy}>＋ Open image</button>
              <button className="subtle toolbar-desktop-only" onClick={() => void handlePasteImage()} disabled={busy} title={`Paste image from clipboard (${primaryMod}+V)`}>Paste</button>
              <button
                ref={projectsToggleBtnRef}
                type="button"
                className={`projects-toggle-btn toolbar-desktop-only${showProjectsDrawer ? " active" : ""}`}
                aria-expanded={showProjectsDrawer}
                aria-haspopup="dialog"
                aria-controls="projects-drawer"
                onClick={() => {
                  if (!showProjectsDrawer) {
                    void refreshProjectLibrary();
                  }
                  setShowProjectsDrawer(open => !open);
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                </svg>
                <span>
                  {projectSummaries.length > 0
                    ? `Projects (${projectSummaries.length})`
                    : "Projects"}
                </span>
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/bmp,.kroma"
                hidden
                onChange={e => {
                  openImage(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <input
                ref={kromaFileRef}
                type="file"
                accept=".kroma"
                hidden
                onChange={e => {
                  void importKromaArchive(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <div className="file-meta">
                <strong title={fileName || undefined}>{fileName || "No image selected"}</strong>
                <span>{imgInfo || "PNG · JPG · WEBP · BMP · .KROMA"}</span>
              </div>
              {saveStatusLabel && (fileName || saveStatus === "quota" || saveStatus === "unavailable") && (
                <span
                  className={`save-status-badge ${
                    saveStatus === "saving"
                      ? "saving"
                      : saveStatus === "saved"
                      ? "saved"
                      : saveStatus === "paused"
                      ? "paused"
                      : saveStatus === "quota" || saveStatus === "unavailable"
                      ? "warning"
                      : "idle"
                  }`}
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  title={saveStatusLabel}
                >
                  <span className="save-dot" aria-hidden="true" />
                  {compactSaveStatusLabel}
                </span>
              )}
            </div>
          )}
          <div className="tool-actions">
            {showUndoRedoActions && (
              <>
                <button
                  className="subtle small-btn toolbar-desktop-only"
                  onClick={undoEdit}
                  disabled={!canUndoEdit || anyBusy}
                  title={formatEditHistoryTooltip("undo", undoEditLabel, workspace)}
                  aria-label={formatEditHistoryTooltip("undo", undoEditLabel, workspace)}
                >
                  ↶ Undo
                </button>
                <button
                  className="subtle small-btn toolbar-desktop-only"
                  onClick={redoEdit}
                  disabled={!canRedoEdit || anyBusy}
                  title={formatEditHistoryTooltip("redo", redoEditLabel, workspace)}
                  aria-label={formatEditHistoryTooltip("redo", redoEditLabel, workspace)}
                >
                  ↷ Redo
                </button>
              </>
            )}
            <ModelCachePopover
              busy={busy || batchRunning}
              refreshToken={modelCacheRefreshToken}
              engine={engine}
              webGpuSupported={webGpuSupported}
              onEngineChange={setEngine}
              procRes={procRes}
              onProcResChange={setProcRes}
              onClearModel={key => clearModelCache(key, true)}
              onClearAll={() => clearModelCache(undefined, true)}
              onDownloadModel={downloadModel}
              onCancelDownload={cancelModelDownload}
            />
            {workspace !== "batch" && (
              <div className="toolbar-overflow-wrap" ref={mobileToolbarMenuRef}>
                <button
                  ref={mobileToolbarTriggerRef}
                  type="button"
                  className={`subtle small-btn toolbar-overflow-btn ${mobileToolbarMenuOpen ? "active" : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={mobileToolbarMenuOpen}
                  aria-controls="mobile-toolbar-overflow-menu"
                  aria-label="More toolbar actions"
                  title="More toolbar actions"
                  onClick={() => setMobileToolbarMenuOpen(open => !open)}
                >
                  ⋯
                </button>
                {mobileToolbarMenuOpen && (
                  <div
                    id="mobile-toolbar-overflow-menu"
                    className="toolbar-overflow-menu"
                    role="menu"
                    aria-label="More toolbar actions"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="toolbar-overflow-item"
                      disabled={busy}
                      onClick={() => {
                        setMobileToolbarMenuOpen(false);
                        void handlePasteImage();
                      }}
                    >
                      Paste image
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="toolbar-overflow-item"
                      onClick={() => {
                        setMobileToolbarMenuOpen(false);
                        if (!showProjectsDrawer) {
                          void refreshProjectLibrary();
                        }
                        setShowProjectsDrawer(open => !open);
                      }}
                    >
                      {projectSummaries.length > 0 ? `Projects (${projectSummaries.length})` : "Projects"}
                    </button>
                    {showUndoRedoActions && (
                      <>
                        <div className="toolbar-overflow-sep" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="toolbar-overflow-item"
                          disabled={!canUndoEdit || anyBusy}
                          onClick={() => {
                            setMobileToolbarMenuOpen(false);
                            undoEdit();
                          }}
                        >
                          ↶ Undo edit
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="toolbar-overflow-item"
                          disabled={!canRedoEdit || anyBusy}
                          onClick={() => {
                            setMobileToolbarMenuOpen(false);
                            redoEdit();
                          }}
                        >
                          ↷ Redo edit
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className={showStatusLine ? `status-line ${status === "error" ? "error" : ""}` : "sr-only"}>
          <div className="status-text">
            <span className="status-dot" aria-hidden="true" />
            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className={status === "error" ? "sr-only" : undefined}
            >
              {status !== "error" ? message : ""}
            </span>
            <span
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className={status === "error" ? undefined : "sr-only"}
            >
              {status === "error" ? message : ""}
            </span>
          </div>
          {progress !== null && (
            <div className="progress-row">
              <div
                className="progress-track"
                role="progressbar"
                aria-label="Processing progress"
                aria-valuenow={Math.round(progress)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="progress-fill" style={{ width: `${progress}%` }} />
              </div>
              {workspace === "batch" && batchTelemetry && (
                <span className="progress-meta">
                  {batchTelemetry.progressPct}%
                  {formatBatchEta(batchTelemetry.etaMs) ? ` · ${formatBatchEta(batchTelemetry.etaMs)}` : ""}
                </span>
              )}
            </div>
          )}
        </div>

        {(saveStatus === "quota" || saveStatus === "unavailable") && workspace !== "batch" && (
          <section
            className="recovery-banner storage-warning"
            aria-label="Storage recovery options"
            role="region"
          >
            <div className="recovery-info">
              <span className="storage-warning-dot" aria-hidden="true" />
              <div className="recovery-meta">
                <strong className="recovery-title">
                  {saveStatus === "quota" ? "Browser storage quota reached" : "Local autosave unavailable"}
                </strong>
                <span className="recovery-details">
                  {saveStatus === "quota"
                    ? "Autosave is paused. Free space or export your image."
                    : "Browser storage is blocked or unavailable. Your edits stay in memory — export your image to keep a copy."}
                </span>
              </div>
            </div>
            <div className="recovery-actions">
              <button
                type="button"
                className="subtle small-btn"
                onClick={() => {
                  void refreshProjectLibrary();
                  setShowProjectsDrawer(true);
                }}
                disabled={busy}
              >
                Manage storage
              </button>
              {confirmClearAllStorage ? (
                <div className="batch-confirm-group">
                  <button
                    type="button"
                    className="confirm-danger-btn"
                    onClick={() => {
                      setConfirmClearAllStorage(false);
                      void handleClearSavedSession();
                    }}
                    disabled={clearingSession || busy || projectSummaries.length === 0}
                  >
                    {clearingSession ? "Clearing…" : `Confirm ${formatClearProjectsLabel(projectSummaries.length).toLowerCase()}`}
                  </button>
                  <button
                    type="button"
                    className="batch-text-btn"
                    onClick={() => setConfirmClearAllStorage(false)}
                    disabled={clearingSession}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="confirm-danger-btn"
                  onClick={() => setConfirmClearAllStorage(true)}
                  disabled={clearingSession || busy || projectSummaries.length === 0}
                >
                  {clearingSession ? "Clearing…" : formatClearProjectsLabel(projectSummaries.length)}
                </button>
              )}
              <button
                type="button"
                className="primary small-btn"
                onClick={() => {
                  if (workspace === "cutout" && cutoutActive) {
                    materializeFullResCutout(cutoutFeather, cutoutThreshold);
                  }
                  setShowExport(true);
                }}
                disabled={!fileName || busy}
              >
                Export image
              </button>
            </div>
          </section>
        )}

        {pendingOpenGuard && workspace !== "batch" && (
          <section
            className="recovery-banner draft-switch-banner"
            aria-label="Uncommitted drafts confirmation"
            role="region"
          >
            <div className="recovery-info">
              <span className="storage-warning-dot" aria-hidden="true" />
              <div className="recovery-meta">
                <strong className="recovery-title">
                  Uncommitted {formatDraftList(activeDrafts)} {activeDrafts.length === 1 ? "draft" : "drafts"}
                </strong>
                <span className="recovery-details">
                  Switch to {pendingOpenGuard.label}?{" "}
                  {hasCommittableDrafts(activeDrafts)
                    ? "Commit your active edits before switching, or discard them."
                    : "Outpaint preview has not been generated yet — discard it to switch."}
                </span>
              </div>
            </div>
            <div className="recovery-actions">
              {hasCommittableDrafts(activeDrafts) && (
                <button
                  type="button"
                  className="primary small-btn"
                  onClick={() => handleConfirmPendingOpenGuard("commit")}
                  disabled={busy}
                >
                  Commit and switch
                </button>
              )}
              <button
                type="button"
                className="confirm-danger-btn"
                onClick={() => handleConfirmPendingOpenGuard("discard")}
                disabled={busy}
              >
                Discard drafts
              </button>
              <button
                type="button"
                className="subtle small-btn"
                onClick={() => setPendingOpenGuard(null)}
              >
                Cancel
              </button>
            </div>
          </section>
        )}

        {projectSummaries.length > 0 && !fileName && workspace !== "batch" && (
          <RecentProjectsStrip
            projects={projectSummaries}
            busyProjectId={projectBusyId}
            disabled={busy || importingArchive}
            onOpenProject={id => { void openSavedProject(id); }}
            onOpenDrawer={() => setShowProjectsDrawer(true)}
            onImportClick={() => kromaFileRef.current?.click()}
          />
        )}

        {inferenceError && (
          <InferenceErrorBanner
            error={inferenceError}
            busy={anyBusy}
            onRetry={() => retryFailedInference()}
            onSwitchToWasmAndRetry={handleSwitchToWasmAndRetry}
            onLowerRoiAndRetry={handleLowerRoiAndRetry}
            onClearCacheAndRetry={() => { void handleClearCacheAndRetry(); }}
            onDismiss={() => setInferenceError(null)}
          />
        )}

        {workspace === "batch" && (
          <BatchWorkspace
            items={batchItems}
            recipe={batchRecipe}
            presets={allBatchPresets}
            activePresetId={activeBatchPresetId}
            colorPresets={allPresets}
            engine={engine}
            running={batchRunning}
            zipping={batchZipping}
            progressPct={batchTelemetry?.progressPct ?? null}
            etaLabel={formatBatchEta(batchTelemetry?.etaMs ?? null)}
            onAddFiles={files => { void addBatchFiles(files); }}
            onRemoveItem={removeBatchItem}
            onRetryItem={retryBatchItem}
            onPreviewItem={previewBatchItem}
            onClearQueue={clearBatchQueue}
            onRecipeChange={handleBatchRecipeChange}
            onSelectPreset={handleSelectBatchPreset}
            onSavePreset={handleSaveBatchPreset}
            onDeletePreset={handleDeleteBatchPreset}
            onDownloadItem={downloadSingleBatchItem}
            onRunBatch={runBatch}
            onCancelBatch={cancelBatch}
            onDownloadZip={() => { void downloadBatchZip(); }}
            onOpenFilePicker={() => batchFileRef.current?.click()}
          />
        )}

        {/* Main Studio Grid: Canvas (left) + Inspector Sidebar (right) — kept mounted to preserve single-image refs */}
        <div
          className={`studio-body${!fileName ? " studio-body--empty" : ""}`}
          style={{ display: workspace === "batch" ? "none" : undefined }}
        >
          <div className="studio-main" inert={showProjectsDrawer}>
            <div className="canvas-frame">
              <div className="canvas-head">
                <span>
                  {!fileName
                    ? `${workspace === "expand" ? "OUTPAINT" : workspace.toUpperCase()} · READY`
                    : showResult
                    ? "COMPARISON"
                    : eyedropperTarget
                    ? `${workspace.toUpperCase()} · EYEDROPPER`
                    : workspace === "edit" && editShowBefore
                    ? "EDIT · BEFORE"
                    : workspace === "cutout"
                    ? "CUTOUT · PREVIEW"
                    : `${workspace.toUpperCase()} · ${canPaint ? (tool === "colorRange" ? "COLOR RANGE" : tool.toUpperCase()) : canCrop ? (cropPanMode ? "CROP · PAN" : "CROP") : "PREVIEW"}`}
                </span>
                <div className="head-right">
                  {workspace === "edit" && fileName && !showResult && (
                    <button
                      type="button"
                      className={`subtle small-btn header-toggle-btn ${editShowBefore ? "active" : ""}`}
                      aria-pressed={editShowBefore}
                      onClick={() => setEditShowBefore(v => !v)}
                      disabled={busy}
                      title="Toggle between original committed image and live preview"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M8 7h12m0 0-4-4m4 4-4 4m0 6H4m0 0 4 4m-4-4 4-4" />
                      </svg>
                      Before / After
                    </button>
                  )}
                  {workspace === "cutout" && cutoutActive && !showResult && (
                    <button className="subtle small-btn" onClick={compareCutout} disabled={busy}>Compare</button>
                  )}
                  {showResult && (
                    <div className="zoom-pill">
                      <button
                        type="button"
                        className={compareLayout === "slider" && !holdingOriginal ? "active-mini" : ""}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => setCompareLayout("slider")}
                      >
                        Slider
                      </button>
                      <button
                        type="button"
                        className={compareLayout === "side" && !holdingOriginal ? "active-mini" : ""}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => setCompareLayout("side")}
                      >
                        Side-by-side
                      </button>
                      <button
                        type="button"
                        className={`hold-original-btn ${holdingOriginal ? "active-mini" : ""}`}
                        aria-pressed={holdingOriginal}
                        title="Hold to view original image (Tab)"
                        onMouseDown={e => e.preventDefault()}
                        onPointerDown={e => {
                          if (e.button !== 0) return;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          setHoldingOriginal(true);
                        }}
                        onPointerUp={() => setHoldingOriginal(false)}
                        onPointerCancel={() => setHoldingOriginal(false)}
                        onLostPointerCapture={() => setHoldingOriginal(false)}
                        onKeyDown={e => {
                          if ((e.key === " " || e.key === "Enter") && !e.repeat) {
                            e.preventDefault();
                            setHoldingOriginal(true);
                          }
                        }}
                        onKeyUp={e => {
                          if (e.key === " " || e.key === "Enter") {
                            setHoldingOriginal(false);
                          }
                        }}
                        onBlur={() => setHoldingOriginal(false)}
                      >
                        Hold Original
                        <kbd className="kbd-hint">Tab</kbd>
                      </button>
                    </div>
                  )}
                  {fileName && (
                    <div className="zoom-pill">
                      <button onMouseDown={e => e.preventDefault()} onClick={() => setZoom(z => Math.max(0.25, Number((z / 1.2).toFixed(2))))} title="Zoom out (-)" aria-label="Zoom out">−</button>
                      <span>{Math.round(zoom * 100)}%</span>
                      <button onMouseDown={e => e.preventDefault()} onClick={() => setZoom(z => Math.min(6, Number((z * 1.2).toFixed(2))))} title="Zoom in (+)" aria-label="Zoom in">+</button>
                      <button onMouseDown={e => e.preventDefault()} onClick={zoomToActualPixels} title="Actual size (1)">
                        1:1<kbd className="zoom-key-hint" aria-hidden="true">1</kbd>
                      </button>
                      <button onMouseDown={e => e.preventDefault()} onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} title="Fit to screen (0)">
                        Fit<kbd className="zoom-key-hint" aria-hidden="true">0</kbd>
                      </button>
                    </div>
                  )}
                  {dimensions && <span>{dimensions}</span>}
                </div>
              </div>

              <div
                ref={stageRef}
                className={`canvas-stage${fileName ? " has-image" : ""}${stageDragOver ? " drag-over" : ""}${fileName && (spaceDown || isHandPan || (!showResult && !canPaint && !canCrop)) ? " panning" : ""}${isPanning ? " is-panning" : ""}`}
                onMouseDown={e => { if (e.button === 1 && fileName) e.preventDefault(); }}
                onPointerDown={startStagePointer}
                onPointerMove={moveStagePointer}
                onPointerUp={endStagePointer}
                onPointerCancel={endStagePointer}
                onLostPointerCapture={endStagePointer}
                onDragEnter={e => {
                  e.preventDefault();
                  stageDragDepthRef.current += 1;
                  if (!busy) setStageDragOver(true);
                }}
                onDragOver={e => {
                  e.preventDefault();
                  if (!busy && !stageDragOver) setStageDragOver(true);
                }}
                onDragLeave={e => {
                  e.preventDefault();
                  stageDragDepthRef.current = Math.max(0, stageDragDepthRef.current - 1);
                  if (stageDragDepthRef.current === 0) setStageDragOver(false);
                }}
                onDrop={e => {
                  e.preventDefault();
                  stageDragDepthRef.current = 0;
                  setStageDragOver(false);
                  handleDroppedFiles(e.dataTransfer.files);
                }}
              >
                <div
                  className="canvas-viewport"
                  style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                >
                  <canvas ref={maskCanvas} hidden />
                  <canvas
                    ref={imageCanvas}
                    className="base-canvas"
                    style={{
                      display: fileName && !showResult ? "block" : "none"
                    }}
                  />
                  <canvas
                    ref={previewCanvas}
                    className="preview-canvas"
                    style={{
                      display: hasEditPreview ? "block" : "none"
                    }}
                  />
                  <canvas
                    ref={overlayCanvas}
                    className={`overlay-canvas ${
                      (eyedropperTarget || (isRetouchTool && (pickingRetouchSource || altDown))) && !spaceDown
                        ? "eyedropper"
                        : spaceDown || isHandPan || (!canPaint && !canInteractiveEdit)
                          ? "panning"
                          : brushCursorEnabled
                            ? "brush-cursor-active"
                            : ""
                    }`}
                    style={{
                      display: fileName && !showResult ? "block" : "none",
                      opacity:
                        workspace === "cutout"
                          ? 0
                          : showMask ||
                              Boolean(cropRect) ||
                              canAnnotate ||
                              canRedact ||
                              isRetouchTool ||
                              (workspace === "restore" &&
                                tool === "object" &&
                                (segmentPoints.length > 0 || Boolean(segmentPreviewPatch)))
                            ? 1
                            : 0,
                      cursor:
                        spaceDown || isHandPan || (!canPaint && !canInteractiveEdit)
                          ? undefined
                          : canCrop
                            ? cropCursor
                            : canAnnotate
                              ? annotateCursor
                              : canRedact
                                ? redactCursor
                                : undefined
                    }}
                    onContextMenu={e => {
                      if (workspace === "restore" && !showResult && tool === "object") {
                        e.preventDefault();
                      }
                    }}
                    onPointerEnter={handleOverlayPointerEnter}
                    onPointerDown={startPointer}
                    onPointerMove={movePointer}
                    onPointerUp={endPointer}
                    onPointerCancel={endPointer}
                    onLostPointerCapture={endPointer}
                    onPointerLeave={() => {
                      handleOverlayPointerLeave();
                      if (canCrop && !drawingRef.current) setCropCursor("crosshair");
                      if (isRetouchTool && !drawingRef.current) {
                        retouchHoverPtRef.current = null;
                        renderRetouchOverlay(null);
                      }
                    }}
                  />
                  {workspace === "edit" && textActive && fileName && !showResult && (() => {
                    const effectiveTextStroke = textStrokeEnabled ? textStroke : "none";
                    const safeTextSize = Number.isFinite(textSize) ? textSize : 12;
                    const previewFontSize = Math.max(1, safeTextSize * canvasDisplayScale);
                    const textLines = textInput.split(/\r?\n/);
                    const maxLineChars = Math.max(12, ...textLines.map(line => line.length + 2));
                    const shadowBlurSm = Math.max(0.5, 3 * canvasDisplayScale);
                    const shadowBlurLg = Math.max(1, 6 * canvasDisplayScale);
                    return (
                      <div
                        className="oncanvas-text-wrap"
                        style={{ left: `${textX}%`, top: `${textY}%` }}
                        onPointerDown={e => {
                          if ((e.target as HTMLElement).tagName === "TEXTAREA") return;
                          e.stopPropagation();
                          textDragRef.current = { startX: e.clientX, startY: e.clientY, origX: textX, origY: textY };
                          e.currentTarget.setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={e => {
                          if (!textDragRef.current || !imageCanvas.current) return;
                          const rect = imageCanvas.current.getBoundingClientRect();
                          if (rect.width <= 0 || rect.height <= 0) return;
                          const dxPct = ((e.clientX - textDragRef.current.startX) / rect.width) * 100;
                          const dyPct = ((e.clientY - textDragRef.current.startY) / rect.height) * 100;
                          setTextX(Math.max(2, Math.min(98, textDragRef.current.origX + dxPct)));
                          setTextY(Math.max(2, Math.min(98, textDragRef.current.origY + dyPct)));
                        }}
                        onPointerUp={() => { textDragRef.current = null; }}
                      >
                        <div className="text-drag-bar">⠿ Drag to move</div>
                        <textarea
                          ref={textAreaRef}
                          className="oncanvas-textarea"
                          rows={Math.max(1, textLines.length)}
                          cols={maxLineChars}
                          value={textInput}
                          onChange={e => setTextInput(e.target.value)}
                          style={{
                            fontFamily: `"${textFont}", 'DM Sans', sans-serif`,
                            fontSize: `${previewFontSize}px`,
                            color: textColor,
                            textShadow: effectiveTextStroke !== "none"
                              ? `0 0 ${shadowBlurSm}px ${effectiveTextStroke}, 0 0 ${shadowBlurLg}px ${effectiveTextStroke}`
                              : "none"
                          }}
                        />
                      </div>
                    );
                  })()}
                  {showResult && beforeUrl && afterUrl && compareLayout === "slider" && (
                    <div
                      className={`compare-box ${holdingOriginal ? "holding-original" : ""}`}
                      onPointerDown={e => {
                        if (!shouldUpdateCompareSplit({ button: e.button, spaceDown, holdingOriginal })) return;
                        e.stopPropagation();
                        slidingRef.current = true;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        updateSplit(e.clientX, e.currentTarget);
                      }}
                      onPointerMove={e => { if (slidingRef.current) updateSplit(e.clientX, e.currentTarget); }}
                      onPointerUp={() => { slidingRef.current = false; }}
                      onPointerCancel={() => { slidingRef.current = false; }}
                      onLostPointerCapture={() => { slidingRef.current = false; }}
                    >
                      <img
                        className="result-image"
                        src={beforeUrl}
                        alt="Original"
                        draggable={false}
                        style={{ clipPath: holdingOriginal ? "none" : `inset(0 ${100 - split}% 0 0)` }}
                      />
                      <img
                        ref={compareAfterImgRef}
                        className="result-image compare-after"
                        src={afterUrl}
                        alt="Processed"
                        draggable={false}
                        style={{
                          clipPath: `inset(0 0 0 ${split}%)`,
                          opacity: holdingOriginal ? 0 : 1
                        }}
                      />
                      {!holdingOriginal && (
                        <div className="compare-divider" style={{ left: `${split}%` }}>
                          <div className="compare-handle">⇄</div>
                        </div>
                      )}
                      <span className="compare-tag left">{holdingOriginal ? "ORIGINAL" : "BEFORE"}</span>
                      {!holdingOriginal && <span className="compare-tag right">AFTER</span>}
                    </div>
                  )}
                  {showResult && beforeUrl && afterUrl && compareLayout === "side" && (
                    <>
                      <div className="side-by-side" style={{ display: holdingOriginal ? "none" : undefined }}>
                        <div><img className="result-image" src={beforeUrl} alt="Before" draggable={false} /><span>BEFORE</span></div>
                        <div><img ref={sideAfterImgRef} className="result-image" src={afterUrl} alt="After" draggable={false} /><span>AFTER</span></div>
                      </div>
                      {holdingOriginal && (
                        <div className="compare-box holding-original">
                          <img ref={holdingOriginalImgRef} className="result-image" src={beforeUrl} alt="Original" draggable={false} />
                          <span className="compare-tag left">ORIGINAL</span>
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div
                  ref={brushCursorRef}
                  className={`brush-cursor-ring ${
                    (workspace === "cutout" ? cutoutBrushMode === "remove" : tool === "eraser")
                      ? "eraser"
                      : "brush"
                  }`}
                  aria-hidden="true"
                  style={{ display: "none" }}
                />
                {workspace === "restore" && fileName && !showResult && tool === "object" && (
                  <div
                    className="segment-floating-bar"
                    role="toolbar"
                    aria-label="Object selection prompt controls"
                    onPointerDown={e => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className={`segment-pill-btn ${segmentPromptMode === "include" ? "active-include" : ""}`}
                      aria-pressed={segmentPromptMode === "include"}
                      onClick={() => setSegmentPromptMode("include")}
                      disabled={busy}
                    >
                      Include
                    </button>
                    <button
                      type="button"
                      className={`segment-pill-btn ${segmentPromptMode === "exclude" ? "active-exclude" : ""}`}
                      aria-pressed={segmentPromptMode === "exclude"}
                      onClick={() => setSegmentPromptMode("exclude")}
                      disabled={busy}
                    >
                      Exclude
                    </button>
                    <span className="segment-pill-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className="segment-pill-btn"
                      onClick={undoSegmentPoint}
                      disabled={busy || segmentPoints.length === 0}
                    >
                      Undo point
                    </button>
                    <button
                      type="button"
                      className="segment-pill-btn"
                      onClick={resetSegmentDraft}
                      disabled={busy || (segmentPoints.length === 0 && !segmentPreviewPatch)}
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      className="primary small-btn segment-apply-btn"
                      onClick={applySegmentMask}
                      disabled={busy || !segmentPreviewPatch}
                    >
                      Apply mask
                    </button>
                  </div>
                )}
                {!fileName && (
                  <EmptyCanvasDropzone
                    samples={SAMPLE_IMAGES}
                    dragOver={stageDragOver}
                    disabled={busy || Boolean(loadingSampleId)}
                    loadingSampleId={loadingSampleId}
                    onBrowse={() => {
                      if (!busy && !loadingSampleId) fileRef.current?.click();
                    }}
                    onSelectSample={handleOpenSample}
                  />
                )}
              </div>

              {showResult && (
                <div className="compare-action-bar" role="region" aria-label="Comparison actions">
                  <span className="compare-action-status">{comparisonLabel}</span>
                  <div className="compare-action-buttons">
                    <button type="button" className="subtle small-btn" onClick={handleBackToEditor} disabled={busy}>
                      Back to editor
                    </button>
                    <button type="button" className="subtle small-btn" onClick={() => void copyActiveImage("Result")} disabled={busy}>
                      Copy result
                    </button>
                    <button type="button" className="primary small-btn" onClick={useResultAsInput} disabled={busy}>
                      Commit result
                    </button>
                  </div>
                </div>
              )}

              <div className="canvas-foot">
                <span>
                  {isCoarsePointer
                    ? "Pinch to zoom · Two-finger drag or Hand tool to pan"
                    : showResult
                      ? "Scroll to zoom toward cursor · Space + drag to pan · Hold Tab for original"
                      : canPaintCutout
                        ? "Touch-up ready · [ / ] brush size · Ctrl+Z undo stroke · Space + drag to pan"
                        : "Scroll to zoom toward cursor · Space + drag to pan"}
                </span>
                <span className="canvas-foot-status">
                  {showResult
                    ? compareLayout === "slider"
                      ? "Drag divider to compare · Viewport preserved on commit"
                      : "Space + drag to pan both views · Viewport preserved on commit"
                    : fileName && saveStatusLabel
                      ? `${saveStatusLabel} · Working dimensions preserved`
                      : "Working dimensions preserved"}
                </span>
              </div>
            </div>
          </div>

          {/* Right Inspector Sidebar */}
          {fileName && (
          <aside className="inspector" inert={showProjectsDrawer}>
            {workspace === "restore" && (
              <>
                <div className="insp-scroll">
                <div className="insp-section">
                  <div className="insp-title">Selection Tool</div>
                  <div className="tool-pills">
                    {(["object", "wand", "brush", "eraser", "box", "lasso", "colorRange", "hand"] as Tool[]).map(t => {
                      const label =
                        t === "object"
                          ? "Object"
                          : t === "wand"
                            ? "Wand"
                            : t === "brush"
                              ? "Brush"
                              : t === "eraser"
                                ? "Eraser"
                                : t === "box"
                                  ? "Box"
                                  : t === "lasso"
                                    ? "Lasso"
                                    : t === "hand"
                                      ? "Hand"
                                      : "Color Range";
                      const keyHint = TOOL_SHORTCUT_KEYS[t];
                      return (
                        <button
                          key={t}
                          className={`tool-btn ${keyHint ? "tool-btn-shortcut " : ""}${tool === t ? "active" : ""}${t === "hand" || t === "colorRange" ? " span-all" : ""}`}
                          onClick={() => {
                            if (t !== "object" && (segmentPointsRef.current.length > 0 || segmentPreviewPatchRef.current)) {
                              clearSegmentDraft();
                            }
                            setTool(t);
                            setPickingRetouchSource(false);
                            clearActiveSeed();
                          }}
                          disabled={!fileName || busy || showResult}
                          title={keyHint ? `${label} (${keyHint})` : label}
                        >
                          <span className="tool-btn-label">{label}</span>
                          {keyHint && <kbd className="tool-key-hint" aria-hidden="true">{keyHint}</kbd>}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Retouch Tool</div>
                  <div className="tool-pills tool-pills-2">
                    {(["clone", "heal"] as RetouchTool[]).map(t => {
                      const label = t === "clone" ? "Clone" : "Heal";
                      const keyHint = TOOL_SHORTCUT_KEYS[t];
                      return (
                        <button
                          key={t}
                          className={`tool-btn tool-btn-shortcut ${tool === t ? "active" : ""}`}
                          onClick={() => {
                            setTool(t);
                            setPickingRetouchSource(false);
                            clearActiveSeed();
                          }}
                          disabled={!fileName || busy || showResult}
                          title={`${label} (${keyHint})`}
                        >
                          <span className="tool-btn-label">{label}</span>
                          <kbd className="tool-key-hint" aria-hidden="true">{keyHint}</kbd>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {tool === "clone" || tool === "heal" ? (
                  <div className="insp-section">
                    <div className="insp-title">{tool === "clone" ? "Clone Stamp Options" : "Healing Brush Options"}</div>
                    <div className="retouch-source-row">
                      <span className="retouch-source-coords">
                        Source{" "}
                        <b>{retouchSource ? `${retouchSource.x}, ${retouchSource.y}` : "Not set"}</b>
                      </span>
                      <button
                        type="button"
                        className={`subtle small-btn retouch-pick-btn ${pickingRetouchSource ? "active" : ""}`}
                        onClick={() => setPickingRetouchSource(v => !v)}
                        disabled={!fileName || busy || showResult}
                        aria-pressed={pickingRetouchSource}
                        title="Pick source (Alt+Click on canvas)"
                      >
                        {pickingRetouchSource ? "Click canvas…" : "Pick source"}
                      </button>
                    </div>
                    <label className="slider-field" title="Brush size ([ / ])">
                      <span>
                        <span className="slider-label-text">
                          Brush size <kbd className="slider-key-hint" aria-hidden="true">[ / ]</kbd>
                        </span>
                        <b>{activeRetouchSettings.brush}px</b>
                      </span>
                      <input
                        aria-label="Retouch Brush size"
                        type="range"
                        min={4}
                        max={160}
                        value={activeRetouchSettings.brush}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setRetouchSettings(prev => ({ ...prev, [tool]: { ...prev[tool], brush: val } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <label className="slider-field">
                      <span>Hardness <b>{activeRetouchSettings.hardness}%</b></span>
                      <input
                        aria-label="Retouch Hardness"
                        type="range"
                        min={0}
                        max={100}
                        value={activeRetouchSettings.hardness}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setRetouchSettings(prev => ({ ...prev, [tool]: { ...prev[tool], hardness: val } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <label className="slider-field">
                      <span>Opacity <b>{activeRetouchSettings.opacity}%</b></span>
                      <input
                        aria-label="Retouch Opacity"
                        type="range"
                        min={1}
                        max={100}
                        value={activeRetouchSettings.opacity}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setRetouchSettings(prev => ({ ...prev, [tool]: { ...prev[tool], opacity: val } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <label className="check-inline">
                      <input
                        type="checkbox"
                        checked={activeRetouchSettings.aligned}
                        onChange={e => {
                          const checked = e.target.checked;
                          if (!checked) retouchAlignedOffsetRef.current = null;
                          setRetouchSettings(prev => ({ ...prev, [tool]: { ...prev[tool], aligned: checked } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                      <span>Aligned</span>
                    </label>
                    {tool === "heal" && (
                      <div className="insp-sub">
                        <div className="insp-subtitle">Blend mode</div>
                        <div className="seg-toggle" role="group" aria-label="Healing blend mode">
                          <button
                            type="button"
                            className={activeRetouchSettings.blendMode === "normal" ? "active" : ""}
                            onClick={() =>
                              setRetouchSettings(prev => ({ ...prev, heal: { ...prev.heal, blendMode: "normal" } }))
                            }
                            disabled={!fileName || busy || showResult}
                          >
                            Normal
                          </button>
                          <button
                            type="button"
                            className={activeRetouchSettings.blendMode === "luminance" ? "active" : ""}
                            onClick={() =>
                              setRetouchSettings(prev => ({ ...prev, heal: { ...prev.heal, blendMode: "luminance" } }))
                            }
                            disabled={!fileName || busy || showResult}
                          >
                            Luminance
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : tool === "object" ? (
                  <div className="insp-section">
                    <div className="insp-title">Object Options</div>
                    <div className="seg-toggle" role="group" aria-label="Object prompt mode">
                      <button
                        type="button"
                        className={segmentPromptMode === "include" ? "active" : ""}
                        onClick={() => setSegmentPromptMode("include")}
                        disabled={!fileName || busy || showResult}
                      >
                        Include
                      </button>
                      <button
                        type="button"
                        className={segmentPromptMode === "exclude" ? "active" : ""}
                        onClick={() => setSegmentPromptMode("exclude")}
                        disabled={!fileName || busy || showResult}
                      >
                        Exclude
                      </button>
                    </div>
                    <div className="seg-toggle" role="group" aria-label="Mask action">
                      <button
                        type="button"
                        className={selectionMode === "add" ? "active" : ""}
                        onClick={() => setSelectionMode("add")}
                        disabled={!fileName || busy || showResult}
                      >
                        Add to mask
                      </button>
                      <button
                        type="button"
                        className={selectionMode === "subtract" ? "active" : ""}
                        onClick={() => setSelectionMode("subtract")}
                        disabled={!fileName || busy || showResult}
                      >
                        Subtract
                      </button>
                    </div>
                    <div className="segment-insp-actions">
                      <button
                        type="button"
                        className="subtle small-btn"
                        onClick={undoSegmentPoint}
                        disabled={!fileName || busy || showResult || segmentPoints.length === 0}
                      >
                        Undo point
                      </button>
                      <button
                        type="button"
                        className="subtle small-btn"
                        onClick={resetSegmentDraft}
                        disabled={!fileName || busy || showResult || (segmentPoints.length === 0 && !segmentPreviewPatch)}
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        className="primary small-btn span-all"
                        onClick={applySegmentMask}
                        disabled={!fileName || busy || showResult || !segmentPreviewPatch}
                      >
                        Apply mask
                      </button>
                    </div>
                    <p className="hint-text" style={{ margin: 0 }}>
                      {segmentEmbeddingCached
                        ? "Local SAM embedding cached · Left-click include, right-click exclude."
                        : "Click an object to encode locally · Left-click include, right-click exclude."}
                    </p>
                  </div>
                ) : tool === "hand" ? (
                  <div className="insp-section">
                    <div className="insp-title">Hand Tool</div>
                    <div className="hint-text">
                      Drag on the canvas to pan while zoomed in. Switch back to Brush, Eraser, or selection tools to edit the mask.
                    </div>
                  </div>
                ) : tool === "wand" || tool === "colorRange" ? (
                  <div className="insp-section">
                    <div className="insp-title">{tool === "wand" ? "Wand Options" : "Color Range Options"}</div>
                    <label className="slider-field">
                      <span>Tolerance <b>{tolerance}%</b></span>
                      <input
                        aria-label={tool === "wand" ? "Wand Tolerance" : "Color Range Tolerance"}
                        type="range"
                        min={0}
                        max={100}
                        value={tolerance}
                        onChange={e => void handleToleranceChange(Number(e.target.value))}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <div className="seg-toggle" role="group" aria-label="Selection mode">
                      <button
                        type="button"
                        className={selectionMode === "add" ? "active" : ""}
                        onClick={() => setSelectionMode("add")}
                        disabled={!fileName || busy || showResult}
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        className={selectionMode === "subtract" ? "active" : ""}
                        onClick={() => setSelectionMode("subtract")}
                        disabled={!fileName || busy || showResult}
                      >
                        Subtract
                      </button>
                    </div>
                    {tool === "wand" && (
                      <label className="check-inline">
                        <input
                          type="checkbox"
                          checked={contiguous}
                          onChange={e => setContiguous(e.target.checked)}
                          disabled={!fileName || busy || showResult}
                        />
                        <span>Contiguous</span>
                      </label>
                    )}
                  </div>
                ) : tool === "brush" || tool === "eraser" ? (
                  <div className="insp-section">
                    <label className="slider-field" title="Brush size ([ / ])">
                      <span>
                        <span className="slider-label-text">
                          Brush size <kbd className="slider-key-hint" aria-hidden="true">[ / ]</kbd>
                        </span>
                        <b>{brush}px</b>
                      </span>
                      <input type="range" min="4" max="160" value={brush} onChange={e => setBrush(Number(e.target.value))} disabled={!fileName || busy || showResult} />
                    </label>
                    <button type="button" className="link-btn" onClick={() => setShowAdvancedBrush(v => !v)}>
                      {showAdvancedBrush ? "▾ Hide brush options" : "▸ Brush options"}
                    </button>
                    {showAdvancedBrush && (
                      <div className="insp-sub">
                        <label className="slider-field"><span>Hardness <b>{hardness}%</b></span><input type="range" min="10" max="100" value={hardness} onChange={e => setHardness(Number(e.target.value))} disabled={!fileName || busy || showResult} /></label>
                        <label className="slider-field"><span>Opacity <b>{opacity}%</b></span><input type="range" min="10" max="100" value={opacity} onChange={e => setOpacity(Number(e.target.value))} disabled={!fileName || busy || showResult} /></label>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="insp-section">
                    <div className="insp-title">{tool === "box" ? "Box Selection" : "Lasso Selection"}</div>
                    <p className="hint-text" style={{ margin: 0 }}>
                      {tool === "box"
                        ? "Click and drag on the canvas to mask a rectangular region."
                        : "Click and drag on the canvas to trace a freehand mask loop."}
                    </p>
                  </div>
                )}

                {tool !== "clone" && tool !== "heal" && (
                <>
                <div className="insp-section">
                  <label className="slider-field">
                    <span>Edge feather <b>{featherPx}px</b></span>
                    <input type="range" min="0" max="16" value={featherPx} onChange={e => setFeatherPx(Number(e.target.value))} disabled={busy} />
                  </label>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Mask History & Actions</div>
                  <div className="mask-action-grid">
                    <button className="subtle small-btn" onClick={undo} disabled={!canUndo || busy || showResult} title={`Undo mask (${primaryMod}+Z)`}>Undo mask</button>
                    <button className="subtle small-btn" onClick={redo} disabled={!canRedo || busy || showResult} title={`Redo mask (${primaryMod}+Y)`}>Redo mask</button>
                    <button className="subtle small-btn" onClick={clearMask} disabled={!fileName || !hasMask || busy || showResult}>Clear</button>
                    <button className="subtle small-btn" onClick={() => setShowMask(v => !v)} disabled={!fileName || !hasMask || showResult}>{showMask ? "Hide" : "Show"}</button>
                  </div>
                  <div className="insp-sub">
                    <div className="insp-subtitle">Mask Refinement</div>
                    <div className="morph-grid">
                      <button className="subtle small-btn" onClick={() => void runMorphOp("grow")} disabled={!fileName || !hasMask || busy || showResult}>Grow</button>
                      <button className="subtle small-btn" onClick={() => void runMorphOp("shrink")} disabled={!fileName || !hasMask || busy || showResult}>Shrink</button>
                      <button className="subtle small-btn" onClick={() => void runMorphOp("smooth")} disabled={!fileName || !hasMask || busy || showResult}>Smooth</button>
                      <button className="subtle small-btn" onClick={() => void runMorphOp("fillHoles")} disabled={!fileName || !hasMask || busy || showResult}>Fill holes</button>
                    </div>
                    <label className="slider-field">
                      <span>Radius <b>{morphRadius}px</b></span>
                      <input
                        aria-label="Mask Refinement Radius"
                        type="range"
                        min={1}
                        max={12}
                        value={morphRadius}
                        onChange={e => setMorphRadius(Number(e.target.value))}
                        disabled={!fileName || !hasMask || busy || showResult}
                      />
                    </label>
                  </div>
                  <button type="button" className="link-btn" onClick={() => setShowMaskMore(v => !v)}>
                    {showMaskMore ? "▾ Hide extra mask tools" : "▸ Invert, Select All, Save/Load mask"}
                  </button>
                  {showMaskMore && (
                    <div className="row-inputs">
                      <button className="subtle small-btn" onClick={invertMask} disabled={!fileName || !hasMask || busy || showResult}>Invert</button>
                      <button className="subtle small-btn" onClick={selectAllMask} disabled={!fileName || busy || showResult}>Select all</button>
                      <button className="subtle small-btn" onClick={saveMaskPng} disabled={!fileName || !hasMask || busy}>Save PNG</button>
                      <button className="subtle small-btn" onClick={() => maskFileRef.current?.click()} disabled={!fileName || busy || showResult}>Load PNG</button>
                      <input
                        ref={maskFileRef}
                        type="file"
                        accept="image/png,image/webp"
                        hidden
                        onChange={e => {
                          loadMaskPng(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </div>
                  )}
                </div>
                </>
                )}
                </div>

                <div className="insp-actions">
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : tool === "clone" || tool === "heal" ? (
                    <div className="retouch-footer-note">Strokes commit directly to Edit History</div>
                  ) : (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void restore()}
                        disabled={!fileName || !hasMask}
                      >
                        {showResult ? "Re-run Restore" : "✦ Restore selection"}
                      </button>
                    </>
                  )}
                </div>
              </>
            )}

            {workspace === "edit" && (
              <>
                {showEditColorChrome && (
                  <div className="insp-pinned-head">
                    <HistogramView data={histogram} />
                  </div>
                )}
                <div className="insp-scroll">
                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "crop"}
                    onClick={() => toggleEditSection("crop")}
                  >
                    <span className="insp-title">Crop</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "crop" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "crop" && (
                    <div className="accordion-body">
                      <div className="crop-bar">
                        <button
                          type="button"
                          className={`tool-btn ${cropMode ? "active" : ""}`}
                          onClick={() => {
                            if (cropMode) {
                              cancelCrop();
                            } else {
                              startCropMode();
                            }
                          }}
                          disabled={!fileName || busy || showResult}
                        >
                          Crop image
                        </button>
                        <span className={cropRect ? "crop-dims" : "hint-text"}>
                          {cropRect ? `${cropRect.w} × ${cropRect.h} px` : "Click Crop image"}
                        </span>
                      </div>
                      {(cropRect || cropMode) && (
                        <>
                          <div className="tool-pills crop-ratio-grid" role="group" aria-label="Crop aspect ratio presets">
                            {CROP_PRESETS.map(preset => (
                              <button
                                key={preset.id}
                                type="button"
                                className={`tool-btn ${cropPreset === preset.id && cropRatioOverride === null ? "active" : ""}`}
                                onClick={() => selectCropPreset(preset.id)}
                                disabled={!fileName || busy || showResult}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                          <div className="crop-options-row">
                            <button
                              type="button"
                              className="subtle small-btn"
                              onClick={handleSwapCropOrientation}
                              disabled={!cropRect || busy || showResult}
                              title="Swap crop width and height"
                            >
                              ⇄ Swap
                            </button>
                            <label className="check-pill">
                              <input
                                type="checkbox"
                                checked={showCropGrid}
                                onChange={e => setShowCropGrid(e.target.checked)}
                                disabled={busy}
                              />
                              Rule of thirds
                            </label>
                          </div>
                          <div className="crop-dims-row">
                            <label className="crop-dim-field">
                              <span>W</span>
                              <input
                                type="number"
                                aria-label="Crop width"
                                min={MIN_CROP_SIZE}
                                max={imageCanvas.current?.width || 8192}
                                value={cropWInput}
                                disabled={!cropRect || busy}
                                onChange={e => handleCropDimChange("w", e.target.value)}
                                onBlur={() => commitCropDimInput("w")}
                                onKeyDown={e => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    commitCropDimInput("w");
                                  }
                                }}
                              />
                            </label>
                            <span className="crop-dim-sep" aria-hidden="true">×</span>
                            <label className="crop-dim-field">
                              <span>H</span>
                              <input
                                type="number"
                                aria-label="Crop height"
                                min={MIN_CROP_SIZE}
                                max={imageCanvas.current?.height || 8192}
                                value={cropHInput}
                                disabled={!cropRect || busy}
                                onChange={e => handleCropDimChange("h", e.target.value)}
                                onBlur={() => commitCropDimInput("h")}
                                onKeyDown={e => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    commitCropDimInput("h");
                                  }
                                }}
                              />
                            </label>
                          </div>
                          <div className="crop-actions-row">
                            {cropRect && (
                              <button
                                type="button"
                                className="primary small-btn crop-apply-btn"
                                onClick={applyCrop}
                                disabled={busy || cropRect.w < MIN_CROP_SIZE || cropRect.h < MIN_CROP_SIZE}
                              >
                                Apply crop
                              </button>
                            )}
                            <button type="button" className="subtle small-btn" onClick={cancelCrop} disabled={busy}>
                              Cancel
                            </button>
                          </div>
                        </>
                      )}
                      {hasCrop && !showResult && (
                        <button type="button" className="subtle small-btn" onClick={resetCrop} disabled={busy}>
                          Reset crop
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "resize"}
                    onClick={() => toggleEditSection("resize")}
                  >
                    <span className="insp-title">Resize</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "resize" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "resize" && (
                    <div className="accordion-body">
                      <div className="row-inputs">
                        <input
                          type="number"
                          aria-label="Resize width"
                          min={1}
                          max={8192}
                          value={resizeWDraft}
                          disabled={!fileName}
                          onChange={e => {
                            lastEditedResizeAxisRef.current = "width";
                            setResizeWDraft(e.target.value);
                          }}
                          onBlur={() => commitResizeDimension("width")}
                          onKeyDown={e => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitResizeDimension("width");
                            }
                          }}
                        />
                        <span>×</span>
                        <input
                          type="number"
                          aria-label="Resize height"
                          min={1}
                          max={8192}
                          value={resizeHDraft}
                          disabled={!fileName}
                          onChange={e => {
                            lastEditedResizeAxisRef.current = "height";
                            setResizeHDraft(e.target.value);
                          }}
                          onBlur={() => commitResizeDimension("height")}
                          onKeyDown={e => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitResizeDimension("height");
                            }
                          }}
                        />
                      </div>
                      <div className="row-inputs">
                        <label className="check-pill"><input type="checkbox" checked={resizeLock} onChange={e => setResizeLock(e.target.checked)} />Lock</label>
                        <select value={resizeMode} onChange={e => setResizeMode(e.target.value as ResizeMode)}>
                          <option value="fit">Fit</option><option value="fill">Fill</option><option value="stretch">Stretch</option>
                        </select>
                        <button className="primary small-btn" onClick={applyResize} disabled={!fileName || busy}>Apply</button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "rotate"}
                    onClick={() => toggleEditSection("rotate")}
                  >
                    <span className="insp-title">Rotate & Flip</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "rotate" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "rotate" && (
                    <div className="accordion-body">
                      <div className="row-inputs">
                        <button className="subtle small-btn" onClick={() => applyRotate(90)} disabled={!fileName || busy}>↻ 90°</button>
                        <button className="subtle small-btn" onClick={() => applyRotate(180)} disabled={!fileName || busy}>180°</button>
                        <button className="subtle small-btn" onClick={() => applyRotate(270)} disabled={!fileName || busy}>↺ 270°</button>
                        <button className="subtle small-btn" onClick={() => applyFlip(true, false)} disabled={!fileName || busy}>Flip H</button>
                        <button className="subtle small-btn" onClick={() => applyFlip(false, true)} disabled={!fileName || busy}>Flip V</button>
                      </div>
                      <div className="row-inputs">
                        <input type="number" min={-45} max={45} value={straightenDeg} onChange={e => setStraightenDeg(Number(e.target.value))} style={{ width: 64 }} />
                        <button className="subtle small-btn" onClick={() => applyRotate(straightenDeg)} disabled={!fileName || busy || straightenDeg === 0}>Straighten°</button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "color"}
                    onClick={() => toggleEditSection("color")}
                  >
                    <span className="insp-title">Color & Tone</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "color" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "color" && (
                    <div className="accordion-body">
                      <div className="preset-row">
                        <select
                          aria-label="Color preset"
                          value={matchedPresetId}
                          onChange={e => {
                            const id = e.target.value;
                            setPresetEditorMode(null);
                            if (!id) {
                              setAdj(DEFAULT_ADJUSTMENTS);
                              return;
                            }
                            const found = allPresets.find(p => p.id === id);
                            if (found) {
                              setAdj(sanitizeAdjustments(found.adjustments));
                              setEditShowBefore(false);
                            }
                          }}
                        >
                          <option value="">
                            {isDefaultAdj(adj) ? "Default" : "Custom"}
                          </option>
                          <optgroup label="Built-in Presets">
                            {allPresets.filter(p => p.builtIn).map(p => (
                              <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                          </optgroup>
                          {customPresets.length > 0 && (
                            <optgroup label="Saved Presets">
                              {customPresets.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                        <button
                          type="button"
                          className="subtle small-btn"
                          onClick={() => {
                            setPresetEditorMode(m => (m === "save" ? null : "save"));
                            setPresetNameDraft("");
                          }}
                          title="Save current Color & Tone settings as a custom preset"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className={`subtle small-btn wb-btn ${eyedropperTarget === "wb" ? "active" : ""}`}
                          aria-label="WB: White balance eyedropper"
                          aria-pressed={eyedropperTarget === "wb"}
                          onClick={() => toggleEyedropper("wb")}
                          disabled={!fileName || busy || showResult}
                          title="Sample neutral gray on canvas to calibrate White Balance"
                        >
                          <EyedropperIcon />
                          WB
                        </button>
                        <button
                          type="button"
                          className="subtle small-btn auto-btn"
                          onClick={handleAutoTone}
                          disabled={!fileName || busy || showResult}
                          title="Auto-compute tonal levels and white balance from histogram"
                        >
                          Auto
                        </button>
                      </div>

                      {presetEditorMode && (
                        <div className="preset-form-row">
                          <input
                            type="text"
                            aria-label={presetEditorMode === "save" ? "New preset name" : "Rename preset"}
                            placeholder={presetEditorMode === "save" ? "Preset name…" : "New name…"}
                            value={presetNameDraft}
                            maxLength={48}
                            onChange={e => setPresetNameDraft(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitPresetForm();
                              } else if (e.key === "Escape") {
                                setPresetEditorMode(null);
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="primary small-btn"
                            onClick={commitPresetForm}
                            disabled={!presetNameDraft.trim()}
                          >
                            {presetEditorMode === "save" ? "Save" : "Rename"}
                          </button>
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={() => setPresetEditorMode(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      )}

                      {matchedCustomPreset && !presetEditorMode && (
                        <div className="preset-manage-row">
                          <span className="hint-text">Saved preset</span>
                          <div className="row-inputs">
                            <button
                              type="button"
                              className="link-btn"
                              onClick={() => {
                                setPresetEditorMode("rename");
                                setPresetNameDraft(matchedCustomPreset.name);
                              }}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              className="link-btn danger-link"
                              onClick={() => handleDeleteCustomPreset(matchedCustomPreset.id)}
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="color-tab-bar" role="tablist" aria-label="Color & Tone sub-tools">
                        {(
                          [
                            { id: "basic", label: "Basic" },
                            { id: "levels", label: "Levels" },
                            { id: "curves", label: "Curves" },
                            { id: "hsl", label: "HSL" }
                          ] as const
                        ).map(tab => (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={colorTab === tab.id}
                            className={`color-tab-btn ${colorTab === tab.id ? "active" : ""}`}
                            onClick={() => setColorTab(tab.id)}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>

                      {colorTab === "basic" && (
                        <>
                          <HistogramView data={histogram} />

                          <div className="row-inputs check-grid-2">
                            <label className="check-pill"><input type="checkbox" checked={adj.grayscale} onChange={e => setAdj(a => ({ ...a, grayscale: e.target.checked }))} />Grayscale</label>
                            <label className={`check-pill ${!hasMask ? "disabled" : ""}`}>
                              <input type="checkbox" checked={adjMaskOnly} disabled={!hasMask} onChange={e => setAdjMaskOnly(e.target.checked)} />
                              Mask only
                            </label>
                            {hasMask && (
                              <button
                                type="button"
                                className="subtle small-btn"
                                onClick={() => setShowMask(v => !v)}
                                disabled={!fileName || showResult}
                              >
                                {showMask ? "Hide mask" : "Show mask"}
                              </button>
                            )}
                          </div>
                          {!hasMask && (
                            <div className="mask-hint-row">
                              <span className="hint-text">No mask</span>
                              <button type="button" className="link-btn" onClick={goToPaintMask} disabled={busy}>
                                Paint in Restore →
                              </button>
                            </div>
                          )}

                          <div className="tone-group">
                            <div className="tone-group-label">Tone Recovery</div>
                            <div className="adj-sliders-col">
                              <label className="slider-field">
                                <span>Shadows <b className={adj.shadows !== 0 ? "changed" : ""}>{formatSignedValue(adj.shadows)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.shadows} onChange={e => setAdj(a => ({ ...a, shadows: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Highlights <b className={adj.highlights !== 0 ? "changed" : ""}>{formatSignedValue(adj.highlights)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.highlights} onChange={e => setAdj(a => ({ ...a, highlights: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Whites <b className={adj.whites !== 0 ? "changed" : ""}>{formatSignedValue(adj.whites)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.whites} onChange={e => setAdj(a => ({ ...a, whites: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Blacks <b className={adj.blacks !== 0 ? "changed" : ""}>{formatSignedValue(adj.blacks)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.blacks} onChange={e => setAdj(a => ({ ...a, blacks: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Vibrance <b className={adj.vibrance !== 0 ? "changed" : ""}>{formatSignedValue(adj.vibrance)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.vibrance} onChange={e => setAdj(a => ({ ...a, vibrance: Number(e.target.value) }))} />
                              </label>
                            </div>
                          </div>

                          <div className="tone-group">
                            <div className="adj-sliders-col">
                              <label className="slider-field">
                                <span>Brightness <b className={adj.brightness !== 0 ? "changed" : ""}>{formatSignedValue(adj.brightness)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.brightness} onChange={e => setAdj(a => ({ ...a, brightness: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Contrast <b className={adj.contrast !== 0 ? "changed" : ""}>{formatSignedValue(adj.contrast)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.contrast} onChange={e => setAdj(a => ({ ...a, contrast: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Saturation <b className={adj.saturation !== 0 ? "changed" : ""}>{formatSignedValue(adj.saturation)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.saturation} onChange={e => setAdj(a => ({ ...a, saturation: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Exposure <b className={adj.exposure !== 0 ? "changed" : ""}>{formatSignedValue(adj.exposure)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.exposure} onChange={e => setAdj(a => ({ ...a, exposure: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Temp <b className={adj.temperature !== 0 ? "changed" : ""}>{formatSignedValue(adj.temperature)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.temperature} onChange={e => setAdj(a => ({ ...a, temperature: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Tint <b className={adj.tint !== 0 ? "changed" : ""}>{formatSignedValue(adj.tint)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.tint} onChange={e => setAdj(a => ({ ...a, tint: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Vignette <b className={adj.vignette !== 0 ? "changed" : ""}>{adj.vignette}%</b></span>
                                <input type="range" min={0} max={100} value={adj.vignette} onChange={e => setAdj(a => ({ ...a, vignette: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Blur <b className={adj.blur !== 0 ? "changed" : ""}>{adj.blur}px</b></span>
                                <input type="range" min={0} max={20} value={adj.blur} onChange={e => setAdj(a => ({ ...a, blur: Number(e.target.value) }))} />
                              </label>
                              <label className="slider-field">
                                <span>Pixelate <b className={adj.pixelate > 1 ? "changed" : ""}>{adj.pixelate}px</b></span>
                                <input type="range" min={1} max={40} value={adj.pixelate} onChange={e => setAdj(a => ({ ...a, pixelate: Number(e.target.value) }))} />
                              </label>
                            </div>
                          </div>
                        </>
                      )}

                      {colorTab === "levels" && (
                        <HistogramView
                          data={histogram}
                          mode="levels"
                          levels={adj.levels}
                          activeChannel={colorChannel}
                          onChannelChange={setColorChannel}
                          onLevelsChange={levels => {
                            setAdj(a => ({ ...a, levels }));
                            setEditShowBefore(false);
                          }}
                        />
                      )}

                      {colorTab === "curves" && (
                        <CurvesEditor
                          data={histogram}
                          curves={adj.curves}
                          activeChannel={colorChannel}
                          onChannelChange={setColorChannel}
                          onCurvesChange={curves => {
                            setAdj(a => ({ ...a, curves }));
                            setEditShowBefore(false);
                          }}
                        />
                      )}

                      {colorTab === "hsl" && (
                        <HslPanel
                          hsl={adj.hsl}
                          onHslChange={hsl => {
                            setAdj(a => ({ ...a, hsl }));
                            setEditShowBefore(false);
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "text"}
                    onClick={() => toggleEditSection("text")}
                  >
                    <span className="insp-title">Text on Image</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "text" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "text" && (
                    <div className="accordion-body">
                      <div className="row-inputs">
                        {!textActive ? (
                          <button className="primary small-btn" onClick={() => setTextActive(true)} disabled={!fileName || busy || showResult}>+ Type on image</button>
                        ) : (
                          <>
                            <button className="subtle small-btn" onClick={() => setTextActive(false)}>Cancel</button>
                            <button className="primary small-btn" onClick={applyText} disabled={!textInput.trim()}>✓ Done</button>
                          </>
                        )}
                      </div>
                      <div className="row-inputs">
                        <select value={textFont} onChange={e => setTextFont(e.target.value)} style={{ fontFamily: textFont }}>
                          {availableFonts.map(f => <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>)}
                        </select>
                        <button className="subtle small-btn" onClick={loadSystemFonts} title="Load all fonts installed on your computer">System fonts</button>
                      </div>
                      <div className="row-inputs">
                        <label className="engine-select">Size<input type="number" min={12} max={240} value={textSize} onChange={e => setTextSize(Number(e.target.value))} style={{ width: 58 }} /></label>
                        <input type="color" value={textColor} onChange={e => setTextColor(e.target.value)} title="Fill color" />
                        <span className="row-inputs" style={{ gap: 6, flexWrap: "nowrap" }}>
                          <label className="check-pill">
                            <input type="checkbox" checked={textStrokeEnabled} onChange={e => setTextStrokeEnabled(e.target.checked)} />
                            Outline
                          </label>
                          <input type="color" value={textStroke} onChange={e => setTextStroke(e.target.value)} disabled={!textStrokeEnabled} title="Outline color" />
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "frame"}
                    onClick={() => toggleEditSection("frame")}
                  >
                    <span className="insp-title">Frame</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "frame" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "frame" && (
                    <div className="accordion-body">
                      <div className="row-inputs">
                        <label className="engine-select">Pad<input type="number" min={0} max={300} value={framePad} onChange={e => setFramePad(Number(e.target.value))} style={{ width: 52 }} /></label>
                        <label className="engine-select">Rad<input type="number" min={0} max={200} value={frameRadius} onChange={e => setFrameRadius(Number(e.target.value))} style={{ width: 52 }} /></label>
                        <input type="color" value={frameColor} onChange={e => setFrameColor(e.target.value)} />
                        <button className="subtle small-btn" onClick={applyFrame} disabled={!fileName || busy}>Frame</button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "annotate"}
                    onClick={() => toggleEditSection("annotate")}
                  >
                    <span className="insp-title">Annotate</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "annotate" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "annotate" && (
                    <div className="accordion-body">
                      <div className="edit-tool-grid">
                        {(
                          [
                            ["arrow", "Arrow"],
                            ["rect", "Box"],
                            ["ellipse", "Ellipse"],
                            ["line", "Line"],
                            ["highlighter", "Highlight"],
                            ["callout", "Callout"]
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            className={`edit-tool-btn ${annotateTool === id ? "active" : ""}`}
                            onClick={() => setAnnotateTool(id)}
                            disabled={!fileName || busy}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <div className="row-inputs" style={{ alignItems: "center", justifyContent: "space-between", flexWrap: "nowrap", gap: 6 }}>
                        <span className="row-inputs" style={{ gap: 4, flexWrap: "nowrap", alignItems: "center" }}>
                          <label className="engine-select" style={{ gap: 4 }}>
                            Stroke
                            <input
                              type="color"
                              value={annotateStrokeColor}
                              onChange={e => {
                                const hex = e.target.value;
                                setAnnotateStrokeColor(hex);
                                if (annotateSelectedIdRef.current) {
                                  const next = annotateItemsRef.current.map(i =>
                                    i.id === annotateSelectedIdRef.current ? { ...i, strokeColor: hex } : i
                                  );
                                  commitAnnotateStage(next, annotateSelectedIdRef.current);
                                }
                              }}
                              title="Stroke color"
                            />
                          </label>
                          <button
                            type="button"
                            className={`subtle small-btn ${eyedropperTarget === "annotateStroke" ? "active" : ""}`}
                            onClick={() => setEyedropperTarget(t => (t === "annotateStroke" ? null : "annotateStroke"))}
                            disabled={!fileName || busy}
                            title="Pick stroke color from canvas"
                            aria-label="Pick stroke color from canvas"
                            style={{ padding: "5px 6px" }}
                          >
                            <EyedropperIcon />
                          </button>
                        </span>
                        <span className="row-inputs" style={{ gap: 4, flexWrap: "nowrap", alignItems: "center" }}>
                          <label className="check-pill" style={{ padding: "4px 7px" }}>
                            <input
                              type="checkbox"
                              checked={annotateFillEnabled}
                              onChange={e => {
                                const checked = e.target.checked;
                                setAnnotateFillEnabled(checked);
                                if (annotateSelectedIdRef.current) {
                                  const next = annotateItemsRef.current.map(i =>
                                    i.id === annotateSelectedIdRef.current ? { ...i, fillEnabled: checked } : i
                                  );
                                  commitAnnotateStage(next, annotateSelectedIdRef.current);
                                }
                              }}
                            />
                            Fill
                          </label>
                          <input
                            type="color"
                            value={annotateFillColor}
                            disabled={!annotateFillEnabled}
                            onChange={e => {
                              const hex = e.target.value;
                              setAnnotateFillColor(hex);
                              if (annotateSelectedIdRef.current) {
                                const next = annotateItemsRef.current.map(i =>
                                  i.id === annotateSelectedIdRef.current ? { ...i, fillColor: hex } : i
                                );
                                commitAnnotateStage(next, annotateSelectedIdRef.current);
                              }
                            }}
                            title="Fill color"
                          />
                          <button
                            type="button"
                            className={`subtle small-btn ${eyedropperTarget === "annotateFill" ? "active" : ""}`}
                            onClick={() => setEyedropperTarget(t => (t === "annotateFill" ? null : "annotateFill"))}
                            disabled={!fileName || busy}
                            title="Pick fill color from canvas"
                            aria-label="Pick fill color from canvas"
                            style={{ padding: "5px 6px" }}
                          >
                            <EyedropperIcon />
                          </button>
                        </span>
                      </div>

                      <label className="slider-field">
                        <span>Stroke width <b>{annotateStrokeWidth}px</b></span>
                        <input
                          type="range"
                          min={1}
                          max={24}
                          value={annotateStrokeWidth}
                          onChange={e => {
                            const w = Number(e.target.value);
                            setAnnotateStrokeWidth(w);
                            if (annotateSelectedIdRef.current) {
                              const next = annotateItemsRef.current.map(i =>
                                i.id === annotateSelectedIdRef.current ? { ...i, strokeWidth: w } : i
                              );
                              commitAnnotateStage(next, annotateSelectedIdRef.current);
                            }
                          }}
                        />
                      </label>

                      <label className="slider-field">
                        <span>Opacity <b>{annotateOpacity}%</b></span>
                        <input
                          type="range"
                          min={10}
                          max={100}
                          value={annotateOpacity}
                          onChange={e => {
                            const op = Number(e.target.value);
                            setAnnotateOpacity(op);
                            if (annotateSelectedIdRef.current) {
                              const next = annotateItemsRef.current.map(i =>
                                i.id === annotateSelectedIdRef.current ? { ...i, opacity: op } : i
                              );
                              commitAnnotateStage(next, annotateSelectedIdRef.current);
                            }
                          }}
                        />
                      </label>

                      <div className="row-inputs">
                        <button type="button" className="subtle small-btn" onClick={undoAnnotateStage} disabled={!annotateCanUndo || busy}>Undo</button>
                        <button type="button" className="subtle small-btn" onClick={redoAnnotateStage} disabled={!annotateCanRedo || busy}>Redo</button>
                        <button type="button" className="subtle small-btn" onClick={deleteSelectedAnnotation} disabled={!annotateSelectedId || busy}>Delete</button>
                        <button type="button" className="subtle small-btn" onClick={resetAnnotateStage} disabled={annotateItems.length === 0 || busy}>Reset</button>
                      </div>

                      <div className="edit-split-actions">
                        <button type="button" className="subtle small-btn" onClick={resetAnnotateStage} disabled={annotateItems.length === 0 || busy}>Cancel</button>
                        <button type="button" className="primary small-btn" onClick={applyAnnotations} disabled={annotateItems.length === 0 || busy}>Apply</button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card">
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "redact"}
                    onClick={() => toggleEditSection("redact")}
                  >
                    <span className="insp-title">Redact</span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "redact" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "redact" && (
                    <div className="accordion-body">
                      <div className="redact-detect-block">
                        <button
                          type="button"
                          className="primary redact-detect-btn"
                          onClick={() => void handleDetectFaces()}
                          disabled={!fileName || busy || showResult}
                        >
                          Detect faces
                        </button>
                        {redactFacesSummary && (
                          <p className="redact-face-count">{redactFacesSummary}</p>
                        )}
                      </div>

                      <div className="edit-tool-grid">
                        {(
                          [
                            ["box", "Box"],
                            ["ellipse", "Ellipse"],
                            ["brush", "Brush"]
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            className={`edit-tool-btn ${redactTool === id ? "active" : ""}`}
                            onClick={() => setRedactTool(id)}
                            disabled={!fileName || busy}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {redactTool === "brush" && (
                        <label className="slider-field">
                          <span>Brush size <b>{redactBrushSize}px</b></span>
                          <input
                            type="range"
                            min={8}
                            max={120}
                            value={redactBrushSize}
                            onChange={e => setRedactBrushSize(Number(e.target.value))}
                          />
                        </label>
                      )}

                      <div className="redact-style-pills" role="group" aria-label="Redaction style">
                        {(
                          [
                            ["pixelate", "Pixelate"],
                            ["blur", "Blur"],
                            ["blackout", "Blackout"]
                          ] as const
                        ).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            className={`redact-style-pill ${redactStyle === id ? "active" : ""}`}
                            onClick={() => setRedactStyle(id)}
                            disabled={!fileName || busy}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {redactStyle !== "blackout" && (
                        <label className="slider-field">
                          <span>Strength <b className="redact-strength-val">{redactStrength}px</b></span>
                          <input
                            type="range"
                            aria-label="Redaction strength"
                            min={4}
                            max={40}
                            value={redactStrength}
                            onChange={e => setRedactStrength(Number(e.target.value))}
                          />
                        </label>
                      )}

                      {redactRegions.length > 0 && (
                        <div className="row-inputs">
                          <button type="button" className="subtle small-btn" onClick={undoRedactStage} disabled={!redactCanUndo || busy}>Undo</button>
                          <button type="button" className="subtle small-btn" onClick={redoRedactStage} disabled={!redactCanRedo || busy}>Redo</button>
                          <button type="button" className="subtle small-btn" onClick={deleteSelectedRedaction} disabled={!redactSelectedId || busy}>Delete</button>
                          <button type="button" className="subtle small-btn" onClick={resetRedactStage} disabled={busy}>Clear</button>
                        </div>
                      )}

                      <div className="edit-split-actions">
                        <button
                          type="button"
                          className="subtle small-btn"
                          onClick={resetRedactStage}
                          disabled={redactRegions.length === 0 || busy}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="primary small-btn"
                          onClick={applyRedactions}
                          disabled={!redactRegions.some(r => r.active) || busy}
                        >
                          Apply
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                </div>
                {showEditColorChrome && (
                  <div className="insp-actions edit-insp-actions">
                    {hasUncommittedAdj && (
                      <div className="edit-unsaved-status" role="status" aria-live="polite">
                        <span className="edit-unsaved-dot" aria-hidden="true" />
                        <span>{changedAdjCount === 1 ? "1 unsaved edit" : `${changedAdjCount} unsaved edits`}</span>
                      </div>
                    )}
                    <div className="edit-actions-row">
                      <button
                        type="button"
                        className="subtle small-btn"
                        onClick={() => {
                          setAdj(DEFAULT_ADJUSTMENTS);
                          setEditShowBefore(false);
                        }}
                        disabled={busy || !hasUncommittedAdj}
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        className="primary small-btn"
                        onClick={() => { applyAdjustments(); }}
                        disabled={!fileName || busy || !hasUncommittedAdj}
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {workspace === "expand" && (
              <>
                <div className="insp-scroll">
                <div className="insp-section">
                  <div className="insp-title">Aspect Ratio & Quick Presets</div>
                  <div className="tool-pills">
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(16 / 9, "16:9")} disabled={!fileName || busy}>16:9</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(9 / 16, "9:16")} disabled={!fileName || busy}>9:16</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(4 / 5, "4:5")} disabled={!fileName || busy}>4:5</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(1, "1:1")} disabled={!fileName || busy}>1:1</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(3 / 2, "3:2")} disabled={!fileName || busy}>3:2</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(4 / 3, "4:3")} disabled={!fileName || busy}>4:3</button>
                    <button className="tool-btn" onClick={() => applyUniformExpand(64)} disabled={!fileName || busy}>+64px</button>
                    <button className="tool-btn" onClick={() => applyUniformExpand(128)} disabled={!fileName || busy}>+128px</button>
                    <button className="tool-btn" onClick={() => applyUniformExpand(0)} disabled={!fileName || busy}>Reset</button>
                  </div>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Custom Borders (px)</div>
                  <div className="adj-sliders">
                    <label>Left<input type="number" min={0} max={2048} value={expandLeft} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandLeft(v); previewOutpaint(v, expandRight, expandTop, expandBottom, anchorX, anchorY); }} /></label>
                    <label>Right<input type="number" min={0} max={2048} value={expandRight} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandRight(v); previewOutpaint(expandLeft, v, expandTop, expandBottom, anchorX, anchorY); }} /></label>
                    <label>Top<input type="number" min={0} max={2048} value={expandTop} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandTop(v); previewOutpaint(expandLeft, expandRight, v, expandBottom, anchorX, anchorY); }} /></label>
                    <label>Bottom<input type="number" min={0} max={2048} value={expandBottom} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandBottom(v); previewOutpaint(expandLeft, expandRight, expandTop, v, anchorX, anchorY); }} /></label>
                  </div>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Anchor & Context Fill</div>
                  <div className="row-inputs">
                    <div className="anchor-grid">
                      {[0, 1, 2].map(ay => [0, 1, 2].map(ax => (
                        <button
                          key={`${ax}-${ay}`}
                          className={`anchor-cell ${anchorX === ax && anchorY === ay ? "active" : ""}`}
                          onClick={() => {
                            const nx = ax as 0 | 1 | 2;
                            const ny = ay as 0 | 1 | 2;
                            setAnchorX(nx);
                            setAnchorY(ny);
                            const addW = expandLeft + expandRight;
                            const addH = expandTop + expandBottom;
                            const l = nx === 0 ? 0 : nx === 2 ? addW : Math.floor(addW / 2);
                            const r = addW - l;
                            const t = ny === 0 ? 0 : ny === 2 ? addH : Math.floor(addH / 2);
                            const b = addH - t;
                            setExpandLeft(l); setExpandRight(r); setExpandTop(t); setExpandBottom(b);
                            previewOutpaint(l, r, t, b, nx, ny);
                          }}
                          title={`Anchor (${ax},${ay})`}
                        />
                      )))}
                    </div>
                    <select value={expandBg} onChange={e => setExpandBg(e.target.value as ExpandBgMode)}>
                      <option value="edge">Edge Extend</option>
                      <option value="solid">Solid Color</option>
                    </select>
                    {expandBg === "solid" && (
                      <span className="color-pick-group">
                        <input type="color" value={expandSolid} onChange={e => setExpandSolid(e.target.value)} aria-label="Outpaint solid fill color" />
                        <button
                          type="button"
                          className={`subtle small-btn icon-only-btn ${eyedropperTarget === "expandSolid" ? "active" : ""}`}
                          aria-label="Sample outpaint fill color from canvas"
                          aria-pressed={eyedropperTarget === "expandSolid"}
                          onClick={() => toggleEyedropper("expandSolid")}
                          disabled={!fileName || busy || showResult}
                          title="Sample outpaint fill color from canvas"
                        >
                          <EyedropperIcon />
                        </button>
                      </span>
                    )}
                  </div>
                  <small className="hint-text">Preview stays clean transparent; context fill is applied during MI-GAN generation.</small>
                </div>
                </div>

                <div className="insp-actions">
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void restore()}
                        disabled={!fileName || (expandLeft + expandRight + expandTop + expandBottom === 0)}
                      >
                        {showResult ? "Re-run Outpaint" : "✦ Generate Outpaint"}
                      </button>
                    </>
                  )}
                </div>
              </>
            )}

            {workspace === "enhance" && (
              <>
                <div className="insp-scroll">
                <div className="insp-section">
                  <div className="insp-title">Enhancement Mode</div>
                  <select className="full-select" aria-label="Enhancement Mode" value={enhanceMode} onChange={e => setEnhanceMode(e.target.value as EnhanceMode)} disabled={busy}>
                    <option value="sharpen">Sharpen (CPU, No Grain)</option>
                    <option value="sharpen_grain">Sharpen + Grain (CPU, Non-AI)</option>
                    <option value="denoise">AI Denoise (1x)</option>
                    <option value="face_restore">AI Face Restore (1x)</option>
                    <option value="span2x">2× AI Upscale (SPAN)</option>
                    <option value="span4x">4× AI Upscale (ClearReality)</option>
                  </select>
                  {enhanceMode === "denoise" && (
                    <small className="hint-text">Removes sensor noise and JPEG artifacts locally at native resolution</small>
                  )}
                  {enhanceMode === "face_restore" && (
                    <small className="hint-text">Detects and restores faces locally at native resolution</small>
                  )}
                  {(enhanceMode === "sharpen" || enhanceMode === "sharpen_grain" || enhanceMode === "denoise" || enhanceMode === "face_restore") && (
                    <div className="insp-sub">
                      {(enhanceMode === "sharpen" || enhanceMode === "sharpen_grain") && (
                        <>
                          <label className="slider-field"><span>Strength <b>{detailAmount}%</b></span><input type="range" min={0} max={100} value={detailAmount} onChange={e => setDetailAmount(Number(e.target.value))} /></label>
                          {enhanceMode === "sharpen_grain" && (
                            <label className="slider-field"><span>Grain <b>{grainAmount}%</b></span><input type="range" min={0} max={100} value={grainAmount} onChange={e => setGrainAmount(Number(e.target.value))} /></label>
                          )}
                        </>
                      )}
                      {enhanceMode === "denoise" && (
                        <label className="slider-field"><span>Blend <b>{denoiseBlend}%</b></span><input type="range" min={0} max={100} value={denoiseBlend} onChange={e => setDenoiseBlend(Number(e.target.value))} /></label>
                      )}
                      {enhanceMode === "face_restore" && (
                        <>
                          <label className="slider-field"><span>Fidelity <b>{faceRestoreFidelity}%</b></span><input type="range" min={0} max={100} value={faceRestoreFidelity} onChange={e => setFaceRestoreFidelity(Number(e.target.value))} /></label>
                          <label className="slider-field"><span>Blend <b>{faceRestoreBlend}%</b></span><input type="range" min={0} max={100} value={faceRestoreBlend} onChange={e => setFaceRestoreBlend(Number(e.target.value))} /></label>
                        </>
                      )}
                      <div className="row-inputs">
                        <label className={`check-pill ${!hasMask ? "disabled" : ""}`}>
                          <input type="checkbox" checked={enhanceMaskOnly} disabled={!hasMask} onChange={e => setEnhanceMaskOnly(e.target.checked)} />
                          Apply to mask only
                        </label>
                        {hasMask && (
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={() => setShowMask(v => !v)}
                            disabled={!fileName || showResult}
                          >
                            {showMask ? "Hide mask" : "Show mask"}
                          </button>
                        )}
                      </div>
                      {!hasMask && (
                        <div className="mask-hint-row">
                          <span className="hint-text">No mask</span>
                          <button type="button" className="link-btn" onClick={goToPaintMask} disabled={busy}>
                            Paint in Restore →
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                </div>

                <div className="insp-actions">
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void enhance()}
                        disabled={!fileName}
                      >
                        {showResult ? "Re-run Enhance" : "✨ Run Enhance"}
                      </button>
                    </>
                  )}
                </div>
              </>
            )}

            {workspace === "cutout" && (
              <>
                <div className="insp-scroll">
                {!cutoutActive && (
                  <div className="cutout-prerun-notice">
                    Run Remove background to unlock backdrop, shadow, edge, touch-up, and mask controls.
                  </div>
                )}
                <div
                  className={`insp-section ${!cutoutActive ? "insp-section--locked" : ""}`}
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="insp-title">Backdrop</div>
                  <div className="cutout-backdrop-grid">
                    {(["transparent", "solid", "gradient", "image", "blur"] as CutoutBackdropMode[]).map(mode => (
                      <button
                        key={mode}
                        type="button"
                        className={`tool-btn ${cutoutActive && cutoutBackdrop === mode ? "active" : ""}`}
                        onClick={() => setCutoutBackdrop(mode)}
                        disabled={cutoutControlsDisabled}
                        title={mode === "blur" ? "Blur Original (Bokeh)" : undefined}
                      >
                        {mode === "transparent"
                          ? "Transparent"
                          : mode === "solid"
                          ? "Solid"
                          : mode === "gradient"
                          ? "Gradient"
                          : mode === "image"
                          ? "Image"
                          : "Blur"}
                      </button>
                    ))}
                  </div>
                  {cutoutBackdrop === "solid" && (
                    <div className="cutout-mode-panel">
                      <div className="cutout-solid-presets">
                        <button
                          type="button"
                          className={`tool-btn ${cutoutActive && cutoutSolidColor.toLowerCase() === "#ffffff" ? "active" : ""}`}
                          onClick={() => setCutoutSolidColor("#ffffff")}
                          disabled={cutoutControlsDisabled}
                        >
                          White
                        </button>
                        <button
                          type="button"
                          className={`tool-btn ${cutoutActive && cutoutSolidColor.toLowerCase() === "#000000" ? "active" : ""}`}
                          onClick={() => setCutoutSolidColor("#000000")}
                          disabled={cutoutControlsDisabled}
                        >
                          Black
                        </button>
                        <label className="cutout-swatch-field" title="Custom solid backdrop color">
                          <span>Color</span>
                          <span className="cutout-swatch-val">
                            <code>{cutoutSolidColor.toUpperCase()}</code>
                            <input
                              type="color"
                              aria-label="Custom solid backdrop color"
                              value={cutoutSolidColor}
                              onChange={e => setCutoutSolidColor(e.target.value)}
                              disabled={cutoutControlsDisabled}
                            />
                          </span>
                        </label>
                      </div>
                    </div>
                  )}

                  {cutoutBackdrop === "gradient" && (
                    <div className="cutout-mode-panel">
                      <div className="cutout-swatch-grid">
                        <label className="cutout-swatch-field">
                          <span>Start</span>
                          <span className="cutout-swatch-val">
                            <code>{cutoutGradientStart.toUpperCase()}</code>
                            <input
                              type="color"
                              aria-label="Gradient start color"
                              value={cutoutGradientStart}
                              onChange={e => setCutoutGradientStart(e.target.value)}
                              disabled={cutoutControlsDisabled}
                            />
                          </span>
                        </label>
                        <label className="cutout-swatch-field">
                          <span>End</span>
                          <span className="cutout-swatch-val">
                            <code>{cutoutGradientEnd.toUpperCase()}</code>
                            <input
                              type="color"
                              aria-label="Gradient end color"
                              value={cutoutGradientEnd}
                              onChange={e => setCutoutGradientEnd(e.target.value)}
                              disabled={cutoutControlsDisabled}
                            />
                          </span>
                        </label>
                      </div>
                      <div className="cutout-brush-grid">
                        <button
                          type="button"
                          className={`tool-btn ${cutoutActive && cutoutGradientType === "linear" ? "active" : ""}`}
                          onClick={() => setCutoutGradientType("linear")}
                          disabled={cutoutControlsDisabled}
                        >
                          Linear
                        </button>
                        <button
                          type="button"
                          className={`tool-btn ${cutoutActive && cutoutGradientType === "radial" ? "active" : ""}`}
                          onClick={() => setCutoutGradientType("radial")}
                          disabled={cutoutControlsDisabled}
                        >
                          Radial
                        </button>
                      </div>
                      {cutoutGradientType === "linear" && (
                        <label className="slider-field">
                          <span>Angle <b>{cutoutGradientAngle}°</b></span>
                          <input
                            type="range"
                            aria-label="Gradient angle"
                            min={0}
                            max={360}
                            value={cutoutGradientAngle}
                            onChange={e => setCutoutGradientAngle(Number(e.target.value))}
                            disabled={cutoutControlsDisabled}
                          />
                        </label>
                      )}
                    </div>
                  )}

                  {cutoutBackdrop === "image" && (
                    <div className="cutout-mode-panel">
                      <input
                        ref={cutoutBgFileRef}
                        type="file"
                        accept="image/*"
                        hidden
                        disabled={cutoutControlsDisabled}
                        onChange={e => {
                          handleUploadCutoutBg(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                      <div className="cutout-bg-upload-row">
                        <button
                          type="button"
                          className="subtle small-btn"
                          onClick={() => cutoutBgFileRef.current?.click()}
                          disabled={cutoutControlsDisabled}
                        >
                          {cutoutBgName ? "Replace image" : "Upload background"}
                        </button>
                        {cutoutBgName && (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={clearCutoutBgImage}
                            disabled={cutoutControlsDisabled}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <small className="hint-text">
                        {cutoutBgName ? `Active: ${cutoutBgName}` : "Upload an image to composite behind the subject."}
                      </small>
                    </div>
                  )}

                  {cutoutBackdrop === "blur" && (
                    <div className="cutout-mode-panel">
                      <label className="slider-field">
                        <span>Bokeh blur <b>{cutoutBlurRadius}px</b></span>
                        <input
                          type="range"
                          aria-label="Blur original radius"
                          min={2}
                          max={40}
                          value={cutoutBlurRadius}
                          onChange={e => setCutoutBlurRadius(Number(e.target.value))}
                          disabled={cutoutControlsDisabled}
                        />
                      </label>
                    </div>
                  )}
                </div>

                <div
                  className={`insp-section ${!cutoutActive ? "insp-section--locked" : ""}`}
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="cutout-card-head">
                    <div className="insp-title">Drop Shadow</div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={cutoutShadowEnabled}
                      aria-label="Toggle Drop Shadow"
                      className={`batch-switch ${cutoutShadowEnabled ? "on" : ""}`}
                      onClick={() => setCutoutShadowEnabled(v => !v)}
                      disabled={cutoutControlsDisabled}
                    >
                      <span className="batch-switch-knob" />
                    </button>
                  </div>
                  {cutoutShadowEnabled && (
                    <div className="cutout-mode-panel">
                      <label className="slider-field">
                        <span>Blur <b>{cutoutShadowBlur}px</b></span>
                        <input
                          type="range"
                          aria-label="Drop shadow blur"
                          min={0}
                          max={48}
                          value={cutoutShadowBlur}
                          onChange={e => setCutoutShadowBlur(Number(e.target.value))}
                          disabled={cutoutControlsDisabled}
                        />
                      </label>
                      <label className="slider-field">
                        <span>Opacity <b>{cutoutShadowOpacity}%</b></span>
                        <input
                          type="range"
                          aria-label="Drop shadow opacity"
                          min={0}
                          max={100}
                          value={cutoutShadowOpacity}
                          onChange={e => setCutoutShadowOpacity(Number(e.target.value))}
                          disabled={cutoutControlsDisabled}
                        />
                      </label>
                      <div className="cutout-offset-grid">
                        <label className="slider-field">
                          <span>Offset X <b>{cutoutShadowOffsetX}px</b></span>
                          <input
                            type="range"
                            aria-label="Drop shadow X offset"
                            min={-48}
                            max={48}
                            value={cutoutShadowOffsetX}
                            onChange={e => setCutoutShadowOffsetX(Number(e.target.value))}
                            disabled={cutoutControlsDisabled}
                          />
                        </label>
                        <label className="slider-field">
                          <span>Offset Y <b>{cutoutShadowOffsetY}px</b></span>
                          <input
                            type="range"
                            aria-label="Drop shadow Y offset"
                            min={-48}
                            max={48}
                            value={cutoutShadowOffsetY}
                            onChange={e => setCutoutShadowOffsetY(Number(e.target.value))}
                            disabled={cutoutControlsDisabled}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                <div
                  className={`insp-section ${!cutoutActive ? "insp-section--locked" : ""}`}
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="insp-title">Edge Refinement</div>
                  <label className="slider-field">
                    <span>Edge feather <b>{cutoutFeather}px</b></span>
                    <input
                      type="range"
                      aria-label="Edge feather"
                      min={0}
                      max={20}
                      value={cutoutFeather}
                      onChange={e => setCutoutFeather(Number(e.target.value))}
                      disabled={cutoutControlsDisabled}
                    />
                  </label>
                  <label className="slider-field">
                    <span>Alpha threshold <b>{cutoutThreshold}%</b></span>
                    <input
                      type="range"
                      aria-label="Alpha threshold"
                      min={0}
                      max={100}
                      value={cutoutThreshold}
                      onChange={e => setCutoutThreshold(Number(e.target.value))}
                      disabled={cutoutControlsDisabled}
                    />
                  </label>
                </div>

                <div
                  className={`insp-section ${!cutoutActive ? "insp-section--locked" : ""}`}
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="insp-title">Touch-up Brush</div>
                  <div className="cutout-brush-grid">
                    <button
                      type="button"
                      className={`tool-btn ${cutoutActive && cutoutBrushMode === "keep" ? "active" : ""}`}
                      onClick={() => setCutoutBrushMode("keep")}
                      disabled={cutoutControlsDisabled}
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      className={`tool-btn ${cutoutActive && cutoutBrushMode === "remove" ? "active" : ""}`}
                      onClick={() => setCutoutBrushMode("remove")}
                      disabled={cutoutControlsDisabled}
                    >
                      Remove
                    </button>
                  </div>
                  <label className="slider-field">
                    <span>Brush size <b>{cutoutBrushSize}px</b></span>
                    <input
                      type="range"
                      aria-label="Brush size"
                      min={4}
                      max={128}
                      value={cutoutBrushSize}
                      onChange={e => setCutoutBrushSize(Number(e.target.value))}
                      disabled={cutoutControlsDisabled}
                    />
                  </label>
                  <div className="cutout-touchup-actions">
                    <button
                      type="button"
                      className="subtle small-btn"
                      onClick={undoCutoutTouchup}
                      disabled={!canUndoCutout || cutoutControlsDisabled}
                      title="Undo touch-up stroke (Ctrl+Z)"
                    >
                      Undo
                    </button>
                    <button
                      type="button"
                      className="subtle small-btn"
                      onClick={redoCutoutTouchup}
                      disabled={!canRedoCutout || cutoutControlsDisabled}
                      title="Redo touch-up stroke (Ctrl+Y)"
                    >
                      Redo
                    </button>
                    <button
                      type="button"
                      className="subtle small-btn"
                      onClick={clearCutoutTouchups}
                      disabled={!cutoutHasTouchup || cutoutControlsDisabled}
                      title="Reset all touch-up strokes"
                    >
                      Reset
                    </button>
                  </div>
                </div>

                <div
                  className={`insp-section ${!cutoutActive ? "insp-section--locked" : ""}`}
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="cutout-card-head">
                    <div className="insp-title">Use as Mask</div>
                    <select
                      className="cutout-target-select"
                      aria-label="Mask handoff destination workspace"
                      value={cutoutMaskTarget}
                      onChange={e => setCutoutMaskTarget(e.target.value as CutoutMaskTarget)}
                      disabled={cutoutControlsDisabled}
                    >
                      <option value="edit">Send to Edit</option>
                      <option value="restore">Send to Restore</option>
                      <option value="enhance">Send to Enhance</option>
                    </select>
                  </div>
                  <div className="cutout-action-row">
                    <button
                      type="button"
                      className="subtle small-btn"
                      onClick={() => handoffCutoutMask("subject")}
                      disabled={cutoutControlsDisabled}
                    >
                      Subject mask
                    </button>
                    <button
                      type="button"
                      className="subtle small-btn"
                      onClick={() => handoffCutoutMask("background")}
                      disabled={cutoutControlsDisabled}
                    >
                      Background mask
                    </button>
                  </div>
                </div>
                </div>

                <div className="insp-actions">
                  {cutoutActive && !showResult && (
                    <div className="cutout-action-row">
                      <button
                        type="button"
                        className="subtle small-btn"
                        onClick={() => {
                          clearCutoutState(true);
                          setMessage("Discarded uncommitted cutout preview.");
                        }}
                        disabled={busy}
                      >
                        Back to editor
                      </button>
                      <button type="button" className="primary small-btn" onClick={useResultAsInput} disabled={busy}>
                        Commit result
                      </button>
                    </div>
                  )}
                  {busy ? (
                    <button type="button" className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        type="button"
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void runCutout()}
                        disabled={!fileName}
                      >
                        {showResult ? "Re-run Remove background" : "✦ Remove background"}
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </aside>
          )}
        </div>
      </section>

      <footer>MI-GAN Studio · Local browser processing. Models download once and cache on disk. Canvas export strips EXIF/ICC metadata.</footer>

      {pendingWorkspaceTab && (
        <div
          className="modal-backdrop"
          onClick={() => setPendingWorkspaceTab(null)}
        >
          <div
            className="modal-card confirm-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="uncommitted-edit-title"
            onClick={e => e.stopPropagation()}
          >
            <div className="modal-head">
              <strong id="uncommitted-edit-title">Uncommitted Color & Tone edits</strong>
              <button
                type="button"
                className="subtle small-btn"
                onClick={() => setPendingWorkspaceTab(null)}
                aria-label="Close dialog"
              >
                ✕
              </button>
            </div>
            <div className="confirm-modal-body">
              <p>
                You have {changedAdjCount === 1 ? "1 uncommitted color adjustment" : `${changedAdjCount} uncommitted color adjustments`}. Apply or discard before switching to{" "}
                {pendingWorkspaceTab === "restore"
                  ? "Restore"
                  : pendingWorkspaceTab === "expand"
                  ? "Outpaint"
                  : pendingWorkspaceTab === "enhance"
                  ? "Enhance"
                  : pendingWorkspaceTab === "cutout"
                  ? "Cutout"
                  : "Batch"}
                ?
              </p>
            </div>
            <div className="modal-foot">
              <div className="confirm-modal-actions">
                <button
                  type="button"
                  className="subtle small-btn"
                  onClick={() => setPendingWorkspaceTab(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="subtle small-btn danger-link"
                  onClick={() => {
                    const target = pendingWorkspaceTab;
                    setAdj(DEFAULT_ADJUSTMENTS);
                    setEditShowBefore(false);
                    setPendingWorkspaceTab(null);
                    performWorkspaceSwitch(target);
                  }}
                >
                  Discard
                </button>
                <button
                  type="button"
                  className="primary small-btn"
                  onClick={() => {
                    const target = pendingWorkspaceTab;
                    const applied = applyAdjustments();
                    setPendingWorkspaceTab(null);
                    if (applied) {
                      performWorkspaceSwitch(target);
                    }
                  }}
                >
                  Apply & switch
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <ProjectsDrawer
        open={showProjectsDrawer}
        returnFocusRef={projectsToggleBtnRef}
        projects={projectSummaries}
        activeProjectId={activeProjectId}
        totalBytes={storageUsage.totalBytes}
        budgetBytes={storageUsage.budgetBytes}
        busyProjectId={projectBusyId}
        importing={importingArchive}
        disabled={busy}
        onClose={closeProjectsDrawer}
        onOpenProject={id => { void openSavedProject(id); }}
        onExportProject={id => { void exportProjectArchiveById(id); }}
        onDeleteProject={id => { void deleteSavedProject(id); }}
        onImportClick={() => kromaFileRef.current?.click()}
      />
      {deletedProjectUndo && (
        <div
          className="undo-toast"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          <div className="undo-toast-body">
            <div className="undo-toast-msg">
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              <span className="undo-toast-name">
                Deleted <strong>{deletedProjectUndo.record.document.original.fileName}</strong>
              </span>
            </div>
            <button
              type="button"
              className="undo-toast-btn"
              onClick={() => void handleUndoDeleteProject()}
            >
              Undo
            </button>
          </div>
          <div className="undo-toast-progress" aria-hidden="true">
            <div key={deletedProjectUndo.token} className="undo-toast-progress-bar" />
          </div>
        </div>
      )}

      {showExport && exportSource && (
        <ExportModal
          sourceCanvas={exportSource}
          defaultName={fileName}
          sourceHasTransparency={exportSourceHasTransparency}
          onClose={() => setShowExport(false)}
          onSaveProjectArchive={exportCurrentProjectArchive}
        />
      )}

      {pendingSwitch && (
        <DraftSwitchModal
          draft={pendingSwitch.draft}
          currentTab={workspace}
          targetTab={pendingSwitch.targetTab}
          onStay={handleStayOnWorkspace}
          onDiscardAndSwitch={handleDiscardAndSwitch}
          onApplyAndSwitch={handleApplyAndSwitch}
        />
      )}
    </main>
  );
}
