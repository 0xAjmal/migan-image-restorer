import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BatchWorkspace } from "./components/BatchWorkspace";
import { CollageWorkspace, type CollageWorkspaceItem } from "./components/CollageWorkspace";
import { GenerateWorkspace } from "./components/GenerateWorkspace";
import {
  EdgeFillControl,
  GeometryApplyButton,
  GeometryBeforeButton,
  GeometryErrorAlert
} from "./components/GeometryDraftControls";
import { DraftSwitchModal } from "./components/DraftSwitchModal";
import { CurvesEditor } from "./components/CurvesEditor";
import { EmptyCanvasDropzone } from "./components/EmptyCanvasDropzone";
import { ExportModal } from "./components/ExportModal";
import { HiddenFileInput } from "./components/HiddenFileInput";
import { HistogramView } from "./components/HistogramView";
import { HslPanel } from "./components/HslPanel";
import { InferenceErrorBanner } from "./components/InferenceErrorBanner";
import { InspectorActions } from "./components/InspectorActions";
import { MetadataInspector } from "./components/MetadataInspector";
import {
  ModelCachePopover,
  type ModelDownloadOptions,
  type ModelDownloadProgress
} from "./components/ModelCachePopover";
import { ProjectsDrawer, RecentProjectsStrip } from "./components/ProjectsDrawer";
import { AccessibleSelectableRow } from "./components/AccessibleSelectableRow";
import { SrOnly } from "./components/SrOnly";
import { resolveReturnFocusTarget } from "./utils/focusTrap";
import { computeHorizontalScrollCueState } from "./utils/navScrollCue";
import { usePopoverDismiss } from "./utils/usePopoverDismiss";
import { useTabList } from "./utils/useTabList";

const CUTOUT_MODE_TABS = ["transform", "brush"] as const;
const CUTOUT_CANVAS_CATEGORY_TABS = [
  { id: "marketplace", label: "Marketplace" },
  { id: "social", label: "Social" },
  { id: "standard", label: "Standard" },
  { id: "custom", label: "Custom" }
] as const;

const ImportOptionsModal = lazy(() => import("./components/ImportOptionsModal"));
import {
  APP_BRAND_UPPERCASE,
  APP_FOOTER_COPY,
  ENHANCE_MODE_ORDER,
  formatRestoreFailureMessage,
  getEnhanceModeDescription,
  getEnhanceModeLabel
} from "./utils/uiCopy";
import { StatusToast } from "./components/StatusToast";
import { SnapshotsPopover } from "./components/SnapshotsPopover";
import {
  classifyStatusToastTone,
  getStatusToastTimingModeAnnouncement,
  INITIAL_STATUS_MESSAGE,
  loadStatusToastTimingMode,
  saveStatusToastTimingMode,
  shouldShowStatusToast,
  type StatusToastTimingMode,
  type StatusToastTone
} from "./utils/statusToast";
import { SAMPLE_IMAGES, fetchSampleAsFile, type SampleImage } from "./data/sampleImages";
import type { InferenceErrorState } from "./types/inference";
import {
  MAX_EDIT_STATES,
  MAX_MASK_COMMANDS,
  MAX_PROJECT_SNAPSHOTS,
  MAX_RESIZE_DECODE_PIXELS,
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type EditOperation,
  type ImageDocument,
  type MaskCommand,
  type MorphOp,
  type PersistedEditState,
  type PersistedSession,
  type Point,
  type ProjectSnapshot,
  type SelectionMode,
  type SessionSaveStatus,
  type SessionSummary,
  type WorkspaceTab
} from "./types/document";
import {
  beginHistoryStep,
  buildLazyDocEditStates,
  createHistoryNavState,
  decodeActiveArchiveBlobs,
  decodeActiveSessionBlobs,
  hydrateDocEditState,
  invalidateHistoryNav,
  isHistoryNavRequestCurrent,
  serializeDocEditStates,
  type DocEditState
} from "./utils/editStateHistory";
import {
  cancelPendingAutosave,
  flushSession,
  kickoffSessionFlush,
  resolveSessionForExport,
  runTrackedPersist,
  type SessionAutosaveRefs
} from "./utils/sessionFlush";
import {
  applyRedactionsToRgba,
  compositeAnnotateAndRedactOnCanvas,
  computeBrushBounds,
  constrainSquarePoint,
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
  scaleRedactionRegionsForProxy,
  scaleRedactStrengthForProxy,
  snapAnglePoint,
  type AnnotationHandle,
  type AnnotationItem,
  type AnnotationTool,
  type RedactStyle,
  type RedactTool,
  type RedactionHandle,
  type RedactionRegion
} from "./utils/annotateRedact";
import {
  buildStudioBatchFilename,
  resolveBatchItemStudioFile
} from "./utils/batchHandoff";
import {
  ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS,
  attachActiveBatchRecipeFlushListeners,
  BUILTIN_BATCH_PRESETS,
  createActiveBatchRecipePersister,
  deleteUserBatchPreset,
  exportBatchRecipeBundle,
  importBatchRecipeBundle,
  loadActiveBatchRecipe,
  loadUserBatchPresets,
  upsertUserBatchPreset,
  type ActiveBatchRecipePersister,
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
  inspectFilesForQueue,
  isBatchItemOutdated,
  resolveBatchOutputNames,
  type BatchItemUpdate,
  type BatchQueueItem,
  type BatchRecipe,
  type BatchRunSummary
} from "./utils/batchRunner";
import {
  getBatchRunCandidates,
  getBatchZipExportPlan,
  isBatchItemIncluded,
  restoreRemovedBatchItems,
  type BatchRemovedEntry
} from "./utils/batchSelection";
import { drawComparisonCanvas } from "./utils/comparisonCanvas";
import { decodeBlobToCanvas, releaseCanvas } from "./utils/comparisonExport";
import {
  COLLAGE_DEFAULT_EXPORT_LONG_EDGE,
  COLLAGE_MAX_IMAGES,
  DEFAULT_COLLAGE_OPTIONS,
  computeCollageProxyDimensions,
  computeCollageThumbDimensions,
  renderCollageFullResCanvas,
  swapCollageItems,
  type CollageItemMeta,
  type CollageLayoutOptions
} from "./utils/collageLayout";
import {
  OVERLAY_BLEND_MODES,
  OVERLAY_ROTATION_STEM_PX,
  centerOverlayItem,
  compositeOverlaysSequentially,
  computeOverlayProxyDimensions,
  createInitialOverlayPlacement,
  getOverlayBounds,
  getOverlayScalePercent,
  getOverlayScaleRange,
  hitTestOverlay,
  materializeLiveEditExportCanvas as materializeLiveEditExportWithOverlays,
  moveOverlayItem,
  renderOverlaySelectionHandles,
  renderOverlaysToContext,
  renderTransformSelectionHandles,
  reorderOverlayItem,
  resetOverlaySize,
  resizeOverlayItem,
  resolveOverlayImportOutcome,
  rotateOverlayItem,
  scaleOverlayItem,
  setOverlayPosition,
  type MaterializedEditExportResult,
  type OverlayBlendMode,
  type OverlayHandle,
  type OverlayItem
} from "./utils/overlayCompositing";
import {
  createOverlayRenderScheduler,
  ensureOverlayBaseProxy,
  releaseOverlayBaseProxy,
  renderOverlayPreviewToCanvas,
  type OverlayBaseProxyCache,
  type OverlayRenderScheduleOptions,
  type OverlayRenderScheduler
} from "./utils/overlayPreview";
import {
  computeBrushCursorDiameter,
  isBrushCursorClamped,
  shouldShowBrushCursor
} from "./utils/brushCursor";
import { createVersionedCanvasBlobCache } from "./utils/canvasBlobCache";
import {
  extractImageFromClipboardEvent,
  extractImageUrlFromClipboardEvent,
  fetchImageFromUrl,
  getClipboardErrorMessage,
  readImageFromClipboard,
  writeCanvasToClipboard
} from "./utils/clipboard";
import {
  applyCloneDabToTileCache,
  applyCloneStrokeSegmentToTileCache,
  compositeMaskedRegion
} from "./utils/compositing";
import {
  applyTonalDabToTileCache,
  applyTonalStrokeSegmentToTileCache,
  type SpongeMode,
  type TonalBrushTool,
  type TonalRange
} from "./utils/tonalBrush";
import {
  type DefectDetectionOptions,
  type DefectDetectionResult,
  type DefectPolarity
} from "./utils/defectDetection";
import { executeDefectDetection } from "./worker/defectDetectionClient";
import {
  DEFAULT_METADATA_POLICY,
  compactMetadataForPersistence,
  extractImageMetadata,
  formatStudioFooterMetadataStatus,
  type ExtractedMetadata,
  type MetadataPolicy
} from "./utils/imageMetadata";
import {
  computeHealRoi,
  extractHealRoiBuffersFromTileCache,
  HEAL_BOUNDARY_RING_PX,
  type HealBlendMode
} from "./utils/healing";
import {
  buildLensBlurCacheKey,
  createLensBlurContext,
  DEFAULT_LENS_BLUR_BRUSH_PARAMS,
  DEFAULT_LENS_BLUR_PARAMS,
  findForegroundFocusPoint,
  formatFocusDepthLabel,
  hasNonZeroRefinement,
  LENS_BLUR_PROXY_MAX_EDGE,
  renderDepthMapPreview,
  sampleDepthAt,
  stampLensBlurRefinementDab,
  stampLensBlurRefinementStroke,
  type LensBlurContext,
  type LensBlurTool
} from "./utils/lensBlur";
import { createCanvasTileReader, RetouchTileCache } from "./utils/retouchTileCache";
import {
  CROP_OVERLAY_GUIDES,
  CROP_PRESETS,
  DEFAULT_CROP_OVERLAY_GUIDE,
  MIN_CROP_SIZE,
  createCropRectFromDrag,
  createInitialCropRect,
  cursorForCropTarget,
  cycleCropOverlayGuide,
  findMatchingPreset,
  getCropGuideSegments,
  getCropHandlePositions,
  getCropOverlayGuideLabel,
  hitTestCrop,
  loadCropOverlayGuide,
  moveCropRect,
  nudgeCropRect,
  resizeCropRect,
  resolvePresetRatio,
  saveCropOverlayGuide,
  swapCropOrientation,
  toggleCropOverlayGuideVisibility,
  updateCropDimension,
  type ActiveCropOverlayGuide,
  type CropAspectPreset,
  type CropHandle,
  type CropOverlayGuide
} from "./utils/cropGeometry";
import {
  computeUpscalePlan,
  formatUpscaleLimitError,
  getUpscaleScale,
  MAX_OUTPUT_PIXELS,
  parseCustomUpscaleWidth
} from "./utils/upscaleSizing";
import {
  blurRgba,
  clampCutoutCanvasDimensions,
  compositeCutoutResult,
  computeCenterTransform,
  computeFitTransform,
  computeTransformedSubjectCorners,
  createCutoutPreviewContext,
  CUTOUT_CANVAS_PRESETS,
  DEFAULT_CUTOUT_OUTLINE,
  DEFAULT_CUTOUT_TRANSFORM,
  CUTOUT_SHADOW_COLOR_SWATCHES,
  CUTOUT_SHADOW_PRESETS,
  DEFAULT_CUTOUT_TRIM,
  decontaminateForegroundRgba,
  isIdentityCutoutTransform,
  mapPointToCutoutCanvas,
  mapPointToCutoutSource,
  MARKETPLACE_CANVAS_PRESETS,
  matteToMaskCanvasRgba,
  MAX_CUTOUT_CANVAS_EDGE,
  MIN_CUTOUT_CANVAS_EDGE,
  refineAlphaMatte,
  resolveStandardRatioDimensions,
  SOCIAL_CANVAS_PRESETS,
  STANDARD_CANVAS_PRESETS,
  type CompositeCutoutScratch,
  type CutoutBackdropMode,
  type CutoutBounds,
  type CutoutCanvasPresetCategory,
  type CutoutCanvasPresetDefinition,
  type CutoutCompositeOptions,
  type CutoutDropShadowStyle,
  type CutoutGradientType,
  type CutoutOutlineOptions,
  type CutoutPostProcessOptions,
  type CutoutPreviewContext,
  type CutoutTransformOptions,
  type CutoutTrimOptions,
  type MaskHandoffSelection
} from "./utils/cutout";
import { formatBytes } from "./utils/exportImage";
import {
  EDIT_MASK_PROXY_MAX_EDGE,
  renderFeatheredMaskProxy,
  renderLinearGradientMaskProxy,
  renderRadialGradientMaskProxy,
  scalePointToProxy,
  scaleRadiusToProxy,
  scaleRectToProxy,
  tintMaskRgbaToOverlay
} from "./utils/editMaskProxy";
import {
  computeAlignedFaceBounds,
  doesAlignedFaceOverlapMask,
  estimateSimilarityTransform,
  FACE_RESTORE_INPUT_SIZE,
  FFHQ_TEMPLATE_512,
  hitTestDetectedFace,
  type DetectedFace,
  type FaceRestoreTarget
} from "./utils/faceRestore";
import {
  discardEditDraftStages,
  executeApplyAndSwitch,
  getWorkspaceReadyMessage,
  getWorkspaceTabLabel,
  inspectWorkspaceDraft,
  resolveComparisonExportTarget,
  type ActiveWorkspaceDraft,
  type DraftGuardContext,
  type PendingDraftAction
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
  classifyImageFile,
  computeFitDimensions,
  extractDroppedFiles,
  getUnsupportedFormatGuidance,
  isSupportedImageFile,
  MAX_DROP_FILES,
  resolveImageFormatLabel,
  resolveImageMimeType,
  routeDroppedFiles,
  SUPPORTED_RASTER_IMAGE_ACCEPT,
  type ImageImportKind
} from "./utils/fileImport";
import {
  decodeImageFile,
  getBatchDefaultImportOptions,
  OversizedImageError,
  type ImageImportOptions
} from "./utils/imageDecoder";
import {
  COLLAGE_CLEAR_UNDO_MS,
  releaseCollageUndoSnapshot,
  type CollageClearUndoSnapshot
} from "./utils/collageUndo";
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
  getDefaultAdjustmentValue,
  isDefaultAdjustments,
  resizeCanvas,
  rgbToHex,
  rotateCanvas,
  type AdjustmentValues,
  type ChannelKey,
  type ExpandBgMode,
  type HistogramData,
  type OutpaintBorders,
  type NumericAdjustmentKey,
  type PreviewAdjustmentContext,
  type ResizeMode
} from "./utils/imageOps";
import {
  computeOutpaintOverlayBox,
  cursorForOutpaintTarget,
  distributeOutpaintByAnchor,
  hasOutpaintPadding,
  inferOutpaintAnchor,
  moveOutpaintSource,
  resizeOutpaintBorders,
  type OutpaintHandle
} from "./utils/outpaintGeometry";
import {
  buildTransparentCornerMask,
  clampStraightenDeg,
  commitStraightenDraft,
  composeGeometryHomography,
  computeHorizonAngleDeg,
  createDefaultDewarpQuad,
  hasLensCorrection,
  hitTestPerspectiveHandle,
  isAffineHomography,
  isDewarpQuadModified,
  parseStraightenDraft,
  PERSPECTIVE_CORNER_KEYS,
  scaleQuad,
  validateQuad,
  warpPerspectiveCanvas,
  type EdgeFillMode,
  type LensCorrectionParams,
  type Matrix3x3,
  type PerspectiveCornerKey,
  type Quad,
  type WarpCanvasScratch
} from "./utils/perspective";
import type {
  GeometrySourceSlot,
  GeometryWorkerResponse
} from "./worker/geometryWorker";
import {
  buildUrlForState,
  getSeoMetaForState,
  parseUrlCommand,
  type RouteCommand
} from "./utils/urlCommands";
import {
  createCustomPreset,
  deleteCustomPreset,
  exportColorPresetsBundle,
  findMatchingPresetId,
  getAllPresets,
  importColorPresetsBundle,
  loadCustomPresets,
  MAX_PRESET_BUNDLE_BYTES,
  renameCustomPreset,
  sanitizeAdjustments,
  saveCustomPresets,
  type ColorPreset
} from "./utils/colorPresets";
import {
  exportAdjustmentsToCubeLut,
  MAX_CUBE_LUT_FILE_BYTES,
  parseCubeLut
} from "./utils/lut3d";
import {
  deleteLut3D,
  ensureLutHydrated,
  getCachedLut3D,
  hydrateLutCache,
  importCubeLutToStorage,
  listLut3Ds,
  type Lut3DMetadata
} from "./utils/lutStorage";
import {
  adjustBrushSize,
  BRUSH_MIN_SIZE,
  BRUSH_SIZE_STEP,
  canTriggerExportShortcut,
  CUTOUT_BRUSH_MAX_SIZE,
  cycleLiveEditCompareLayout,
  formatCharacterShortcutHint,
  formatEditHistoryTooltip,
  formatShortcutBarCombo,
  getSingleKeyShortcutModeAnnouncement,
  isEditableTarget,
  isExportShortcut,
  isInteractiveSpaceTarget,
  isRetouchTool as isRetouchEditorTool,
  loadSingleKeyShortcutMode,
  resolveBeforeAfterShortcut,
  resolveBrushShortcut,
  resolveEditCompareShortcut,
  resolveHelpShortcut,
  resolveOverlayKeyboardAction,
  resolveToolShortcut,
  resolveUndoRedoAction,
  resolveZoomShortcut,
  saveSingleKeyShortcutMode,
  resolveCropShortcut,
  toggleBeforeEditCompareMode,
  toggleLiveEditCompareMode,
  TOOL_SHORTCUT_KEYS,
  type EditCompareMode,
  type EditorTool,
  type LiveEditCompareMode,
  type SingleKeyShortcutMode,
  type UndoRedoDirection
} from "./utils/keyboardShortcuts";
import { extractRoiClusters, resolveInpaintTransferDimensions, type Rect } from "./utils/maskRoi";
import {
  clearAllCachedModels,
  deleteCachedModel,
  formatCacheSize,
  formatModelDownloadStatus,
  MODEL_CATALOG,
  type ModelKey
} from "./utils/modelCache";
import {
  DEFAULT_GENERATE_MODEL,
  MINIT2I_TOTAL_BYTES,
  type GenerateModelId
} from "./utils/minit2iConfig";
import { DL2_TOTAL_BYTES } from "./utils/dreamlite2Config";
import {
  SAM_MASK_SIZE,
  shouldTriggerSegmentHoverDecode,
  type SegmentPreviewOverlay,
  type SegmentPromptPoint
} from "./utils/segmentMask";
import {
  canvasToRadialLocal,
  drawLinearGradientOverlay,
  drawRadialGradientOverlay,
  hitTestLinearGradientHandle,
  hitTestRadialGradientHandle,
  MIN_RADIAL_RADIUS,
  normalizeRotationDeg,
  resolveRadialGeometry,
  type EditMaskTool,
  type LinearGradientSpec,
  type LinearHandleTarget,
  type RadialGradientSpec,
  type RadialHandleTarget
} from "./utils/editMaskGeometry";
import {
  applyFeatherToCanvas,
  applyLinearGradientToCanvas,
  applyMaskPatchToCanvas,
  applyMorphToCanvas,
  applyRadialGradientToCanvas,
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
  generateSnapshotId,
  ImagePixelLimitError,
  listSessionSummaries,
  loadSessionById,
  migrateLegacyActiveSession,
  saveSessionRecord
} from "./utils/sessionStorage";
import {
  buildKromaFileName,
  deserializeProjectArchive,
  isKromaArchiveFile,
  MAX_ARCHIVE_TOTAL_PIXELS,
  ProjectArchiveError,
  serializeProjectArchive
} from "./utils/projectArchive";
import { createZipBlob, extractLeafFilename } from "./utils/zipPackager";
import {
  computeActualPixelsZoom,
  shouldPreserveViewportOnLoad,
  shouldStartStagePan,
  shouldUpdateCompareSplit
} from "./utils/viewport";
import {
  resolveInferenceError,
  type ResolveInferenceErrorOptions
} from "./utils/inferenceError";
import { sendMaskWorkerRequest, sendMaskWorkerSourceRequest } from "./worker/maskWorkerClient";
import { isAbortError, WorkerRequestController } from "./worker/requestController";
import {
  computePinchTransform,
  getTouchMetrics,
  shouldCancelAccidentalStroke,
  type PinchStartState
} from "./utils/touchGestures";
type Engine = "webgpu" | "wasm";
type EnhanceMode = "sharpen" | "sharpen_grain" | "lens_blur" | "denoise" | "face_restore" | "colorize" | "span2x" | "span4x";
type CutoutBrushMode = "keep" | "remove";
type CutoutMaskTarget = "edit" | "restore" | "enhance";
type Status = "idle" | "loading" | "ready" | "running" | "error";
type Tool = EditorTool;
type SourceRetouchTool = "clone" | "heal";
type RetouchTool = SourceRetouchTool | TonalBrushTool;
interface RetouchToolSettings {
  brush: number;
  hardness: number;
  opacity: number;
  aligned: boolean;
  blendMode: HealBlendMode;
}
const DEFAULT_RETOUCH_SETTINGS: Record<SourceRetouchTool, RetouchToolSettings> = {
  clone: { brush: 24, hardness: 75, opacity: 100, aligned: true, blendMode: "normal" },
  heal: { brush: 24, hardness: 65, opacity: 100, aligned: true, blendMode: "normal" }
};
interface DodgeBurnSettings {
  brush: number;
  hardness: number;
  exposure: number;
  range: TonalRange;
  protectTones: boolean;
}
interface SpongeSettings {
  brush: number;
  hardness: number;
  flow: number;
  mode: SpongeMode;
  vibrance: boolean;
}
interface TonalRetouchSettings {
  dodge: DodgeBurnSettings;
  burn: DodgeBurnSettings;
  sponge: SpongeSettings;
}
const DEFAULT_TONAL_RETOUCH_SETTINGS: TonalRetouchSettings = {
  dodge: { brush: 32, hardness: 35, exposure: 25, range: "midtones", protectTones: true },
  burn: { brush: 32, hardness: 35, exposure: 25, range: "midtones", protectTones: true },
  sponge: { brush: 32, hardness: 40, flow: 50, mode: "desaturate", vibrance: true }
};
function isTonalBrushTool(t: Tool): t is TonalBrushTool {
  return t === "dodge" || t === "burn" || t === "sponge";
}
type EditSection = "crop" | "resize" | "rotate" | "lens" | "color" | "text" | "overlay" | "frame" | "annotate" | "redact";
type ProcRes = "2048" | "1024" | "4096";
type CompareLayout = "slider" | "side";
type ComparisonSource = "restore" | "expand" | "enhance" | "cutout" | "snapshot" | null;
interface SnapshotCompareState {
  beforeSnapshotId: string;
  beforeLabel: string;
  afterTarget: "current" | string;
  afterLabel: string;
}
interface DiscardedBranchTip {
  canvas: HTMLCanvasElement | null;
  blob?: Blob;
  width: number;
  height: number;
  crop?: Rect;
  op?: EditOperation;
  redoCount: number;
}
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

type RestoreToolMeta = {
  id: Tool;
  label: string;
  fullName: string;
  hint: string;
};

const RESTORE_TOOLS: readonly RestoreToolMeta[] = [
  { id: "object", label: "Object", fullName: "Object Select", hint: "Click an object to select it with local AI" },
  { id: "wand", label: "Wand", fullName: "Magic Wand", hint: "Click to select contiguous similar pixels" },
  { id: "brush", label: "Brush", fullName: "Brush", hint: "Paint mask strokes manually" },
  { id: "eraser", label: "Eraser", fullName: "Eraser", hint: "Erase mask strokes" },
  { id: "box", label: "Box", fullName: "Box", hint: "Drag a rectangular selection" },
  { id: "lasso", label: "Lasso", fullName: "Lasso", hint: "Draw a freehand selection loop" },
  { id: "colorRange", label: "Range", fullName: "Color Range", hint: "Select all matching colors across image" },
  { id: "dustScratch", label: "Dust", fullName: "Dust & Scratches", hint: "Auto-detect dust specks and scratches" },
  { id: "clone", label: "Clone", fullName: "Clone Stamp", hint: "Alt+click source, then paint pixels" },
  { id: "heal", label: "Heal", fullName: "Healing Brush", hint: "Alt+click source, then seamlessly blend" },
  { id: "dodge", label: "Dodge", fullName: "Dodge Brush", hint: "Paint to lighten shadows, midtones, or highlights" },
  { id: "burn", label: "Burn", fullName: "Burn Brush", hint: "Paint to darken shadows, midtones, or highlights" },
  { id: "sponge", label: "Sponge", fullName: "Sponge Brush", hint: "Paint to saturate or desaturate local color" },
  { id: "hand", label: "Hand", fullName: "Hand Pan", hint: "Drag to pan around zoomed canvas" }
];

function RestoreToolIcon({ tool }: { tool: Tool }) {
  const common = {
    width: 15,
    height: 15,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.9,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const
  };
  switch (tool) {
    case "object":
      return (
        <svg {...common}>
          <path d="M5 3v4M3 5h4M19 17v4M17 19h4M14 5l-9 9 4 1 1 4 9-9z" />
        </svg>
      );
    case "wand":
      return (
        <svg {...common}>
          <path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5" />
        </svg>
      );
    case "brush":
      return (
        <svg {...common}>
          <path d="M9.06 11.9 19.3 1.66a2.1 2.1 0 0 1 2.97 2.97L12 14.9" />
          <path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z" />
        </svg>
      );
    case "eraser":
      return (
        <svg {...common}>
          <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
          <path d="M22 21H7M5 11l9 9" />
        </svg>
      );
    case "box":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="3 2" />
        </svg>
      );
    case "lasso":
      return (
        <svg {...common}>
          <path d="M7 22a5 5 0 0 1-2-4" />
          <path d="M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1" />
          <circle cx="5" cy="18" r="2" />
        </svg>
      );
    case "colorRange":
      return (
        <svg {...common}>
          <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
        </svg>
      );
    case "dustScratch":
      return (
        <svg {...common}>
          <path d="M12 3l1.5 3.5L17 8l-3.5 1.5L12 13l-1.5-3.5L7 8l3.5-1.5z" />
          <circle cx="19" cy="17" r="1.5" />
          <circle cx="6" cy="18" r="1.5" />
        </svg>
      );
    case "clone":
      return (
        <svg {...common}>
          <path d="M5 20h14M6 16h12v-2a2 2 0 0 0-2-2h-2l-1-6a2 2 0 0 0-4 0l-1 6H8a2 2 0 0 0-2 2z" />
        </svg>
      );
    case "heal":
      return (
        <svg {...common}>
          <path d="m18.5 5.5-13 13a3.54 3.54 0 0 1-5-5l13-13a3.54 3.54 0 0 1 5 5z" />
          <path d="M10 10h.01M14 14h.01M14 10h.01M10 14h.01" />
        </svg>
      );
    case "dodge":
      return (
        <svg {...common}>
          <circle cx="14.5" cy="9.5" r="5" />
          <path d="M11 13 4 20" />
          <path d="M14.5 2.5v1M21.5 9.5h-1M19.4 4.6l-.7.7" />
        </svg>
      );
    case "burn":
      return (
        <svg {...common}>
          <path d="M12 3c.5 3.2-3 5.2-3 9a5 5 0 0 0 10 0c0-3-2-5.5-3.5-7-.2 1.8-1.3 2.8-2.5 3 1-1.8 1-3.5-1-5z" />
          <path d="M12 17a2 2 0 0 1-2-2" />
        </svg>
      );
    case "sponge":
      return (
        <svg {...common}>
          <rect x="3.5" y="6.5" width="17" height="11" rx="4" />
          <circle cx="8.5" cy="10.5" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="12.5" cy="13.5" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="15.5" cy="10" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="10" cy="14" r="0.7" fill="currentColor" stroke="none" />
        </svg>
      );
    case "hand":
    default:
      return (
        <svg {...common}>
          <path d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8" />
          <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
        </svg>
      );
  }
}

function formatSignedValue(v: number): string {
  return v > 0 ? `+${v}` : String(v);
}

const MAX_COMMANDS = MAX_MASK_COMMANDS;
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

export type WorkspaceToolbarVariant = "single-image" | "batch" | "collage" | "generate";

export interface WorkspaceChromeConfig {
  showTopbarCopy: boolean;
  showTopbarExport: boolean;
  toolbarVariant: WorkspaceToolbarVariant;
  showModelCachePopover: boolean;
  showMobileOverflowMenu: boolean;
  showUndoRedo: boolean;
}

export const WORKSPACE_CHROME_MANIFEST: Record<WorkspaceTab, WorkspaceChromeConfig> = {
  restore: {
    showTopbarCopy: true,
    showTopbarExport: true,
    toolbarVariant: "single-image",
    showModelCachePopover: true,
    showMobileOverflowMenu: true,
    showUndoRedo: true
  },
  edit: {
    showTopbarCopy: true,
    showTopbarExport: true,
    toolbarVariant: "single-image",
    showModelCachePopover: true,
    showMobileOverflowMenu: true,
    showUndoRedo: true
  },
  expand: {
    showTopbarCopy: true,
    showTopbarExport: true,
    toolbarVariant: "single-image",
    showModelCachePopover: true,
    showMobileOverflowMenu: true,
    showUndoRedo: true
  },
  enhance: {
    showTopbarCopy: true,
    showTopbarExport: true,
    toolbarVariant: "single-image",
    showModelCachePopover: true,
    showMobileOverflowMenu: true,
    showUndoRedo: true
  },
  cutout: {
    showTopbarCopy: true,
    showTopbarExport: true,
    toolbarVariant: "single-image",
    showModelCachePopover: true,
    showMobileOverflowMenu: true,
    showUndoRedo: true
  },
  generate: {
    showTopbarCopy: false,
    showTopbarExport: false,
    toolbarVariant: "generate",
    showModelCachePopover: true,
    showMobileOverflowMenu: false,
    showUndoRedo: false
  },
  batch: {
    showTopbarCopy: false,
    showTopbarExport: false,
    toolbarVariant: "batch",
    showModelCachePopover: true,
    showMobileOverflowMenu: false,
    showUndoRedo: false
  },
  collage: {
    showTopbarCopy: false,
    showTopbarExport: true,
    toolbarVariant: "collage",
    showModelCachePopover: false,
    showMobileOverflowMenu: false,
    showUndoRedo: false
  }
};

export default function App() {
  const imageCanvas = useRef<HTMLCanvasElement>(null);
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const maskCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const editMaskBaseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editMaskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editMaskCheckpointRef = useRef<HTMLCanvasElement | null>(null);
  const editMaskCheckpointBoundsRef = useRef<Rect | null | undefined>(null);
  const editMaskBaseBoundsRef = useRef<Rect | null>(null);
  const editMaskBoundsRef = useRef<Rect | null>(null);
  const editMaskProxyBaseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editMaskProxyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editMaskOverlayTintCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editMaskOverlayTintImgRef = useRef<ImageData | null>(null);
  const editMaskProxyBaseSyncedRef = useRef<boolean>(false);
  const editMaskFullResDirtyRef = useRef<boolean>(false);
  const flushEditMaskFullResRef = useRef<() => void>(() => {});
  const editMaskCommandsRef = useRef<MaskCommand[]>([]);
  const editMaskCommandIdxRef = useRef<number>(0);
  const editMaskStrokePtsRef = useRef<Point[]>([]);
  const editMaskLastPtRef = useRef<Point | null>(null);
  const editMaskRafRef = useRef<number | null>(null);
  const editLinearGradientRef = useRef<LinearGradientSpec | null>(null);
  const editRadialGradientRef = useRef<RadialGradientSpec | null>(null);
  const editMaskFeatherRef = useRef<number>(0);
  const editMaskFeatherCommittedRef = useRef<number>(0);
  const editMaskBaseBakedFeatherRef = useRef<boolean>(false);
  const editMaskShowOverlayRef = useRef<boolean>(true);
  const editMaskDragRef = useRef<
    | { kind: "linear"; target: LinearHandleTarget | "create"; startPt: Point; origGrad: LinearGradientSpec | null }
    | { kind: "radial"; target: RadialHandleTarget | "create"; startPt: Point; origGrad: RadialGradientSpec | null }
    | null
  >(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const brushCursorRef = useRef<HTMLDivElement>(null);
  const brushCursorHoverRef = useRef<{ active: boolean; clientX: number; clientY: number; pointerType: string }>({
    active: false,
    clientX: 0,
    clientY: 0,
    pointerType: "mouse"
  });
  const syncBrushCursorRef = useRef<() => void>(() => {});
  const redrawComparisonCanvasesRef = useRef<() => void>(() => {});
  const compareBeforeCanvasRef = useRef<HTMLCanvasElement>(null);
  const compareAfterCanvasRef = useRef<HTMLCanvasElement>(null);
  const sideBeforeCanvasRef = useRef<HTMLCanvasElement>(null);
  const sideAfterCanvasRef = useRef<HTMLCanvasElement>(null);
  const holdingOriginalCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const kromaFileRef = useRef<HTMLInputElement>(null);
  const batchFileRef = useRef<HTMLInputElement>(null);
  const batchFolderRef = useRef<HTMLInputElement>(null);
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
  const batchImportGenRef = useRef<number>(0);
  const removedBatchIdsRef = useRef<Set<string>>(new Set());
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchItemsRef = useRef<BatchQueueItem[]>([]);
  const batchRemoveUndoRef = useRef<{ id: number; entries: BatchRemovedEntry[] } | null>(null);
  const batchRemoveUndoTimerRef = useRef<number | null>(null);
  const batchUndoIdRef = useRef<number>(0);

  const docRef = useRef<ImageDocument | null>(null);
  const docStatesRef = useRef<DocEditState[]>([]);
  const docStateIdxRef = useRef<number>(-1);
  const historyNavRef = useRef(createHistoryNavState());
  const checkpointMaskRef = useRef<HTMLCanvasElement | null>(null);
  const checkpointBlobCacheRef = useRef(createVersionedCanvasBlobCache());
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
  const beforeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const resultCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const resultBlobCacheRef = useRef(createVersionedCanvasBlobCache());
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
  const cutoutBlurCacheRef = useRef<{ source: Uint8ClampedArray; radius: number; w: number; h: number; rgba: Uint8ClampedArray } | null>(null);
  const cutoutFullResScratchRef = useRef<{ w: number; h: number; scratch: CompositeCutoutScratch } | null>(null);
  const cutoutTransformManualRef = useRef<boolean>(false);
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
    committedCanvas: HTMLCanvasElement;
    tileCache: RetouchTileCache;
    strokeBounds: Rect | null;
    lastPt: Point;
    docId: number;
  } | null>(null);
  const segmentPointsRef = useRef<SegmentPromptPoint[]>([]);
  const segmentPreviewPatchRef = useRef<SegmentPreviewOverlay | null>(null);
  const segmentHoverPreviewRef = useRef<SegmentPreviewOverlay | null>(null);
  const segmentHoverLastPtRef = useRef<Point | null>(null);
  const segmentEmbeddingVersionRef = useRef<number | null>(null);
  const segmentAutoEncodeVersionRef = useRef<number | null>(null);
  const segmentHoverInFlightRef = useRef(false);
  const segmentHoverPendingRef = useRef<Point | null>(null);
  const segmentHoverResultRef = useRef<{ x: number; y: number; preview: SegmentPreviewOverlay | null } | null>(null);
  const segmentMaterializePromiseRef = useRef<{
    decodeId: number;
    imageVersion: number;
    promise: Promise<MaskPatch | null>;
  } | null>(null);
  const segmentApplyingRef = useRef(false);
  const segmentPreviewCanvasCacheRef = useRef<{
    patch: MaskPatch;
    canvas: HTMLCanvasElement;
  } | null>(null);
  const dustPreMaskRef = useRef<HTMLCanvasElement | null>(null);
  const dustPreBoundsRef = useRef<Rect | null>(null);
  const dustPreviewPatchRef = useRef<MaskPatch | null>(null);
  const dustLastPreviewRectRef = useRef<Rect | null>(null);
  const dustPendingParamsRef = useRef<{
    polarity: DefectPolarity;
    sensitivity: number;
    maxSize: number;
    scratchBoost: boolean;
    mode: SelectionMode;
    scopeToMask: boolean;
  } | null>(null);
  const dustInFlightRef = useRef(false);
  const dustInFlightReqIdRef = useRef(0);
  const dustRafRef = useRef<number | null>(null);
  const previewCtxRef = useRef<PreviewAdjustmentContext | null>(null);
  const previewRafRef = useRef<number | null>(null);

  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveSeqRef = useRef<number>(0);
  const pendingAutosaveRef = useRef<boolean>(false);
  const inFlightAutosaveRef = useRef<Promise<PersistedSession | null | undefined> | null>(null);
  const autosaveRefs = useMemo<SessionAutosaveRefs<PersistedSession>>(
    () => ({
      timerRef: autosaveTimerRef,
      seqRef: autosaveSeqRef,
      pendingRef: pendingAutosaveRef,
      inFlightRef: inFlightAutosaveRef
    }),
    []
  );
  const deletedActiveProjectRef = useRef<boolean>(false);
  const hasUnsavedChangesRef = useRef<boolean>(false);
  const workspaceRef = useRef<WorkspaceTab>("restore");
  const showResultRef = useRef<boolean>(false);
  const imgInfoRef = useRef<string>("");
  const busyRef = useRef<boolean>(false);
  const batchRunningRef = useRef<boolean>(false);
  const handleDroppedFilesRef = useRef<
    (
      files: FileList | readonly File[] | null | undefined,
      options?: { fromDirectory?: boolean; truncated?: boolean }
    ) => void
  >(() => {});
  const primaryMod = useMemo(() => getPrimaryModifierLabel(), []);
  const initialRouteCmd = useMemo(
    () => (typeof window !== "undefined" ? parseUrlCommand(window.location.search, window.location.hash) : null),
    []
  );
  const urlSyncReadyRef = useRef(false);

  const [workspace, setWorkspace] = useState<WorkspaceTab>(initialRouteCmd?.workspace ?? "restore");
  const [generateVisited, setGenerateVisited] = useState<boolean>(
    () => (initialRouteCmd?.workspace ?? "restore") === "generate"
  );
  useEffect(() => {
    if (workspace === "generate") {
      setGenerateVisited(true);
    }
  }, [workspace]);
  const [stageDragOver, setStageDragOver] = useState(false);
  const [loadingSampleId, setLoadingSampleId] = useState<string | null>(null);
  const [loadingUrl, setLoadingUrl] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [docVersion, setDocVersion] = useState(0);
  const docVersionRef = useRef(docVersion);
  docVersionRef.current = docVersion;
  const [maskVersion, setMaskVersion] = useState(0);
  const [clearingSession, setClearingSession] = useState(false);
  const [confirmClearAllStorage, setConfirmClearAllStorage] = useState(false);
  const [deletedProjectUndo, setDeletedProjectUndo] = useState<{
    record: PersistedSession;
    wasActive: boolean;
  } | null>(null);
  const [pendingOpenGuard, setPendingOpenGuard] = useState<
    | { kind: "openImage"; file: File; label: string; targetTab?: WorkspaceTab }
    | { kind: "openProject"; projectId: string; label: string }
    | null
  >(null);
  const [pendingOversizedImage, setPendingOversizedImage] = useState<{
    file: File;
    width: number;
    height: number;
    targetWidth: number;
    targetHeight: number;
    importOptions?: ImageImportOptions;
  } | null>(null);
  const [pendingImportModal, setPendingImportModal] = useState<{
    file: File;
    kind: Exclude<ImageImportKind, "native">;
  } | null>(null);
  const importDecodeAbortRef = useRef<AbortController | null>(null);
  const [resizingOversized, setResizingOversized] = useState(false);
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
  const [secondaryToolbarMenuOpen, setSecondaryToolbarMenuOpen] = useState(false);
  const secondaryToolbarMenuRef = useRef<HTMLDivElement>(null);
  const secondaryToolbarTriggerRef = useRef<HTMLButtonElement>(null);
  const navTabsRef = useRef<HTMLElement>(null);
  const [navScrollState, setNavScrollState] = useState({
    canScrollLeft: false,
    canScrollRight: false
  });
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projectBusyId, setProjectBusyId] = useState<string | null>(null);
  const [importingArchive, setImportingArchive] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SessionSaveStatus>("idle");

  // Batch workspace state (isolated from single-image refs)
  const [batchItems, setBatchItems] = useState<BatchQueueItem[]>([]);
  const [batchRecipe, setBatchRecipe] = useState<BatchRecipe>(() => loadActiveBatchRecipe());
  const activeBatchRecipePersisterRef = useRef<ActiveBatchRecipePersister | null>(null);
  if (!activeBatchRecipePersisterRef.current) {
    activeBatchRecipePersisterRef.current = createActiveBatchRecipePersister({
      delayMs: ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS
    });
  }
  const [userBatchPresets, setUserBatchPresets] = useState<BatchPreset[]>(() => loadUserBatchPresets());
  const [activeBatchPresetId, setActiveBatchPresetId] = useState<string>("");
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchZipping, setBatchZipping] = useState(false);
  const [addingToBatch, setAddingToBatch] = useState(false);
  const [batchRemoveUndo, setBatchRemoveUndo] = useState<{
    id: number;
    entries: BatchRemovedEntry[];
  } | null>(null);
  const [batchTelemetry, setBatchTelemetry] = useState<{
    progressPct: number;
    etaMs: number | null;
  } | null>(null);
  const allBatchPresets = useMemo(
    () => [...BUILTIN_BATCH_PRESETS, ...userBatchPresets],
    [userBatchPresets]
  );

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
  const [sourceMetadata, setSourceMetadata] = useState<ExtractedMetadata | null>(null);
  const [metadataPolicy, setMetadataPolicy] = useState<MetadataPolicy>(DEFAULT_METADATA_POLICY);
  const [showMetadataInspector, setShowMetadataInspector] = useState(false);
  const metadataAnchorRef = useRef<HTMLDivElement>(null);
  const metadataTriggerRef = useRef<HTMLButtonElement>(null);
  const closeMetadataInspector = useCallback((restoreFocus = false) => {
    setShowMetadataInspector(false);
    if (restoreFocus) {
      const preferredTrigger =
        metadataTriggerRef.current && metadataTriggerRef.current.offsetParent !== null
          ? metadataTriggerRef.current
          : mobileToolbarTriggerRef.current;
      resolveReturnFocusTarget(preferredTrigger)?.focus();
    }
  }, []);
  const dismissMetadataInspector = useCallback(() => {
    closeMetadataInspector(false);
  }, [closeMetadataInspector]);
  usePopoverDismiss({
    open: showMetadataInspector,
    containerRef: metadataAnchorRef,
    triggerRef: metadataTriggerRef,
    onDismiss: dismissMetadataInspector
  });
  const [tool, setTool] = useState<Tool>(initialRouteCmd?.tool ?? "brush");
  const [retouchSettings, setRetouchSettings] = useState<Record<SourceRetouchTool, RetouchToolSettings>>(DEFAULT_RETOUCH_SETTINGS);
  const [tonalSettings, setTonalSettings] = useState<TonalRetouchSettings>(DEFAULT_TONAL_RETOUCH_SETTINGS);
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
  const [segmentPreviewPatch, setSegmentPreviewPatch] = useState<SegmentPreviewOverlay | null>(null);
  const [segmentEmbeddingCached, setSegmentEmbeddingCached] = useState(false);
  const [dustPolarity, setDustPolarity] = useState<DefectPolarity>("both");
  const [dustSensitivity, setDustSensitivity] = useState(62);
  const [dustMaxSize, setDustMaxSize] = useState(6);
  const [dustScratchBoost, setDustScratchBoost] = useState(true);
  const [dustScopeToMask, setDustScopeToMask] = useState(false);
  const [dustCanScopeToMask, setDustCanScopeToMask] = useState(false);
  const [dustRegionCount, setDustRegionCount] = useState(0);
  const [dustScanning, setDustScanning] = useState(false);
  const [dustHasPreview, setDustHasPreview] = useState(false);
  const [showMask, setShowMask] = useState(true);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [singleKeyShortcutMode, setSingleKeyShortcutMode] = useState<SingleKeyShortcutMode>(() =>
    loadSingleKeyShortcutMode()
  );
  const [statusToastTimingMode, setStatusToastTimingMode] = useState<StatusToastTimingMode>(() =>
    loadStatusToastTimingMode()
  );
  const [shortcutModeAnnouncement, setShortcutModeAnnouncement] = useState("");
  const [showAdvancedBrush, setShowAdvancedBrush] = useState(false);
  const [showMaskMore, setShowMaskMore] = useState(false);

  // Edit workspace states
  const [activeEditSection, setActiveEditSection] = useState<EditSection | null>(initialRouteCmd?.editSection ?? "crop");
  const stageDragDepthRef = useRef(0);
  const [resizeW, setResizeW] = useState(0);
  const [resizeH, setResizeH] = useState(0);
  const [resizeWDraft, setResizeWDraft] = useState("0");
  const [resizeHDraft, setResizeHDraft] = useState("0");
  const lastEditedResizeAxisRef = useRef<"width" | "height" | null>(null);
  const [resizeLock, setResizeLock] = useState(true);
  const [resizeMode, setResizeMode] = useState<ResizeMode>("fit");
  const [straightenDeg, setStraightenDeg] = useState(0);
  const [straightenDraft, setStraightenDraft] = useState("0");
  const [pendingCardinalTransform, setPendingCardinalTransform] = useState<
    | { kind: "rotate"; deg: number; label: string }
    | { kind: "flip"; h: boolean; v: boolean; label: string }
    | null
  >(null);
  const [verticalKeystone, setVerticalKeystone] = useState(0);
  const [horizontalKeystone, setHorizontalKeystone] = useState(0);
  const [lensDistortion, setLensDistortion] = useState(0);
  const [lensEdgeCurvature, setLensEdgeCurvature] = useState(0);
  const [lensCaRedCyan, setLensCaRedCyan] = useState(0);
  const [lensCaBlueYellow, setLensCaBlueYellow] = useState(0);
  const [lensVignette, setLensVignette] = useState(0);
  const [lensShowGrid, setLensShowGrid] = useState(false);
  const [edgeFill, setEdgeFill] = useState<EdgeFillMode>("auto-crop");
  const [horizonMode, setHorizonMode] = useState(false);
  const [horizonLine, setHorizonLine] = useState<{ start: Point; end: Point } | null>(null);
  const [dewarpEnabled, setDewarpEnabled] = useState(false);
  const [dewarpQuad, setDewarpQuad] = useState<Quad | null>(null);
  const dewarpQuadRef = useRef<Quad | null>(null);
  const [geometryShowBefore, setGeometryShowBefore] = useState(false);
  const [geometryError, setGeometryError] = useState<string | null>(null);
  const [geometryCursor, setGeometryCursor] = useState<string>("crosshair");
  const geometryDragRef = useRef<
    | { mode: "corner"; corner: PerspectiveCornerKey; cornerIndex: number }
    | { mode: "horizon"; start: Point }
    | null
  >(null);
  const geometryProxySourceRef = useRef<{
    docVersion: number;
    canvas: HTMLCanvasElement;
    width: number;
    height: number;
  } | null>(null);
  const geometryWorkerRef = useRef<Worker | null>(null);
  const geometryReqIdRef = useRef<number>(0);
  const geometryWorkerSourceKeysRef = useRef<Record<GeometrySourceSlot, string | null>>({
    preview: null,
    apply: null
  });
  const geometryPreviewScratchRef = useRef<WarpCanvasScratch | null>(null);
  const geometryPreviewRecycleBufRef = useRef<ArrayBuffer | null>(null);
  const geometryPreviewEpochRef = useRef<number>(0);
  const geometryPreviewInFlightRef = useRef<boolean>(false);
  const geometryPreviewActiveReqIdRef = useRef<number>(0);
  const geometryAdjSourceMetaRef = useRef<{
    adj: AdjustmentValues;
    hasEditMask: boolean;
    docVersion: number;
    width: number;
    height: number;
    rev: number;
  } | null>(null);
  const pendingGeometryPreviewRef = useRef<{
    sourceCanvas: HTMLCanvasElement;
    sourceKey: string;
    dstToSrc: Matrix3x3;
    outWidth: number;
    outHeight: number;
    lens?: LensCorrectionParams;
    baseWidth: number;
    baseHeight: number;
    epoch: number;
  } | null>(null);
  const redactProxySourceRef = useRef<{
    docVersion: number;
    width: number;
    height: number;
    sourceRgba: Uint8ClampedArray;
    outputCanvas: HTMLCanvasElement;
    outputCtx: CanvasRenderingContext2D;
  } | null>(null);
  const [adj, setAdj] = useState<AdjustmentValues>(DEFAULT_ADJUSTMENTS);
  const adjRef = useRef<AdjustmentValues>(adj);
  adjRef.current = adj;
  const [colorTab, setColorTab] = useState<"basic" | "levels" | "curves" | "hsl" | "lut">(initialRouteCmd?.colorTab ?? "basic");
  const resetAdjSlider = useCallback((key: NumericAdjustmentKey) => {
    const defaultVal = getDefaultAdjustmentValue(key);
    setAdj(a => (a[key] === defaultVal ? a : { ...a, [key]: defaultVal }));
  }, []);
  const [colorChannel, setColorChannel] = useState<ChannelKey>("rgb");
  const [lutLibrary, setLutLibrary] = useState<Lut3DMetadata[]>([]);
  const [lutCacheVersion, setLutCacheVersion] = useState(0);
  const [lutError, setLutError] = useState<string | null>(null);
  const [lutDragOver, setLutDragOver] = useState(false);
  const [presetTransferError, setPresetTransferError] = useState<string | null>(null);
  const lutFileInputRef = useRef<HTMLInputElement | null>(null);
  const lutReattachInputRef = useRef<HTMLInputElement | null>(null);
  const presetBundleInputRef = useRef<HTMLInputElement | null>(null);
  const [editMaskTool, setEditMaskTool] = useState<EditMaskTool | null>(null);
  const [editMaskBrushSize, setEditMaskBrushSize] = useState(48);
  const [editMaskFlow, setEditMaskFlow] = useState(100);
  const [editMaskFeather, setEditMaskFeather] = useState(0);
  const [editMaskShowOverlay, setEditMaskShowOverlay] = useState(true);
  const [hasEditMask, setHasEditMask] = useState(false);
  const [editMaskVersion, setEditMaskVersion] = useState(0);
  const [editMaskCanUndo, setEditMaskCanUndo] = useState(false);
  const [editMaskCanRedo, setEditMaskCanRedo] = useState(false);
  const [editLinearGradient, setEditLinearGradient] = useState<LinearGradientSpec | null>(null);
  const [editRadialGradient, setEditRadialGradient] = useState<RadialGradientSpec | null>(null);
  const [editMaskCursor, setEditMaskCursor] = useState<string>("crosshair");
  const [histogram, setHistogram] = useState<HistogramData | null>(null);
  const changedAdjCount = useMemo(() => countModifiedAdjustments(adj), [adj]);
  const hasUncommittedAdj = changedAdjCount > 0;
  const showEditColorChrome = activeEditSection === "color" || hasUncommittedAdj;
  const showPinnedHistogram = showEditColorChrome && !(activeEditSection === "color" && colorTab === "levels");
  const editInspScrollRef = useRef<HTMLDivElement | null>(null);
  const editSectionCardRefs = useRef<Partial<Record<EditSection, HTMLDivElement | null>>>({});
  const [editCompareMode, setEditCompareMode] = useState<EditCompareMode>("off");
  const [editSplit, setEditSplit] = useState(50);
  const editSlidingRef = useRef(false);
  const lastLiveEditCompareRef = useRef<LiveEditCompareMode>("split");
  const preBeforeEditCompareRef = useRef<Exclude<EditCompareMode, "before">>("off");
  const editSideBeforeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editShowBefore = editCompareMode === "before";

  const selectEditCompareMode = useCallback((next: EditCompareMode) => {
    setEditCompareMode(prev => {
      if (next === "split" || next === "side") {
        lastLiveEditCompareRef.current = next;
        preBeforeEditCompareRef.current = next;
      } else if (next === "off") {
        preBeforeEditCompareRef.current = "off";
      } else if (prev !== "before") {
        preBeforeEditCompareRef.current = prev;
      }
      return next;
    });
  }, []);

  const exitEditBeforeMode = useCallback(() => {
    setEditCompareMode(mode => (mode === "before" ? "off" : mode));
  }, []);
  const [eyedropperTarget, setEyedropperTarget] = useState<EyedropperTarget>(null);
  const [customPresets, setCustomPresets] = useState<ColorPreset[]>(() => loadCustomPresets());
  const [presetEditorMode, setPresetEditorMode] = useState<"save" | "rename" | null>(null);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [confirmDeletePresetId, setConfirmDeletePresetId] = useState<string | null>(null);
  const allPresets = useMemo(() => getAllPresets(customPresets), [customPresets]);
  const matchedPresetId = useMemo(() => findMatchingPresetId(adj, allPresets), [adj, allPresets]);
  const matchedCustomPreset = useMemo(
    () => customPresets.find(p => p.id === matchedPresetId) ?? null,
    [customPresets, matchedPresetId]
  );

  useEffect(() => {
    if (!confirmDeletePresetId) return;
    const timer = setTimeout(() => setConfirmDeletePresetId(null), 5000);
    return () => clearTimeout(timer);
  }, [confirmDeletePresetId]);

  useEffect(() => {
    setConfirmDeletePresetId(null);
  }, [matchedCustomPreset?.id, presetEditorMode]);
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

  // Edit Image Overlay states
  const [overlayItems, setOverlayItems] = useState<OverlayItem[]>([]);
  const overlayItemsRef = useRef<OverlayItem[]>([]);
  const [overlaySelectedId, setOverlaySelectedId] = useState<string | null>(null);
  const overlaySelectedIdRef = useRef<string | null>(null);
  const [overlayAnnouncement, setOverlayAnnouncement] = useState("");
  const overlayHistoryRef = useRef<OverlayItem[][]>([[]]);
  const overlayHistoryIdxRef = useRef(0);
  const [overlayCanUndo, setOverlayCanUndo] = useState(false);
  const [overlayCanRedo, setOverlayCanRedo] = useState(false);
  const overlaySliderDirtyRef = useRef(false);
  const overlayKeyDirtyRef = useRef(false);
  const overlayKeyCommitTimerRef = useRef<number | null>(null);
  const overlayBaseProxyRef = useRef<OverlayBaseProxyCache | null>(null);
  const overlayRenderSchedulerRef = useRef<OverlayRenderScheduler | null>(null);
  const overlayRenderHandlersRef = useRef<{ preview: () => void; handles: () => void }>({
    preview: () => {},
    handles: () => {}
  });
  const overlaySliderDomRefs = useRef<{
    xInput: HTMLInputElement | null;
    xLabel: HTMLElement | null;
    yInput: HTMLInputElement | null;
    yLabel: HTMLElement | null;
    scaleInput: HTMLInputElement | null;
    scaleLabel: HTMLElement | null;
    opacityInput: HTMLInputElement | null;
    opacityLabel: HTMLElement | null;
    rotationInput: HTMLInputElement | null;
    rotationLabel: HTMLElement | null;
  }>({
    xInput: null,
    xLabel: null,
    yInput: null,
    yLabel: null,
    scaleInput: null,
    scaleLabel: null,
    opacityInput: null,
    opacityLabel: null,
    rotationInput: null,
    rotationLabel: null
  });
  const overlayActionsRef = useRef<{
    undoOverlay: () => void;
    redoOverlay: () => void;
    deleteOverlay: () => void;
    nudgeOverlay: (dx: number, dy: number) => void;
    commitPendingKey: () => void;
  }>({
    undoOverlay: () => {},
    redoOverlay: () => {},
    deleteOverlay: () => {},
    nudgeOverlay: () => {},
    commitPendingKey: () => {}
  });
  const [overlayCursor, setOverlayCursor] = useState("default");
  const [overlayApplying, setOverlayApplying] = useState(false);
  const overlayFileInputRef = useRef<HTMLInputElement | null>(null);
  const overlayAssetsRef = useRef<
    Map<string, { file: File; proxyCanvas: HTMLCanvasElement; thumbUrl: string }>
  >(new Map());
  const overlayDragRef = useRef<
    | { mode: "move"; id: string; startPoint: Point; origItem: OverlayItem }
    | { mode: "resize"; id: string; handle: Exclude<OverlayHandle, "move" | "rotate">; origItem: OverlayItem }
    | { mode: "rotate"; id: string; startPoint: Point; origItem: OverlayItem }
    | null
  >(null);
  const [liveEditExportCanvas, setLiveEditExportCanvas] = useState<HTMLCanvasElement | null>(null);
  const liveEditExportCanvasRef = useRef<HTMLCanvasElement | null>(null);
  liveEditExportCanvasRef.current = liveEditExportCanvas;
  const liveEditExportReqIdRef = useRef(0);
  const materializeLiveEditExportCanvasRef = useRef<
    (shouldCancel?: () => boolean) => Promise<MaterializedEditExportResult | null>
  >(async () => null);
  const editPreOverlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editPreOverlayMetaRef = useRef<{ baseWidth: number; baseHeight: number; activeGeo: boolean } | null>(null);
  const redactPreviewScratchRef = useRef<HTMLCanvasElement | null>(null);

  // Collage workspace states
  const [collageItems, setCollageItems] = useState<CollageWorkspaceItem[]>([]);
  const collageItemsRef = useRef<CollageWorkspaceItem[]>([]);
  const [collageOptions, setCollageOptions] = useState<CollageLayoutOptions>(DEFAULT_COLLAGE_OPTIONS);
  const [collageExporting, setCollageExporting] = useState(false);
  const [collageExportCanvas, setCollageExportCanvas] = useState<HTMLCanvasElement | null>(null);
  const [addingToCollage, setAddingToCollage] = useState(false);
  const collageFileRef = useRef<HTMLInputElement | null>(null);
  const collageProxiesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const collageClearUndoRef = useRef<CollageClearUndoSnapshot<CollageWorkspaceItem> | null>(null);
  const collageClearUndoTimerRef = useRef<number | null>(null);
  const collageClearUndoIdRef = useRef(0);
  const [collageClearUndo, setCollageClearUndo] = useState<{ id: number; count: number } | null>(null);
  const handleOpenCollageExportRef = useRef<() => Promise<void>>(async () => {});
  const [activeGenerateModel, setActiveGenerateModel] = useState<GenerateModelId>(DEFAULT_GENERATE_MODEL);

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
  const annotateSliderDirtyRef = useRef(false);
  const annotateRedactActionsRef = useRef<{
    undoAnnotate: () => void;
    redoAnnotate: () => void;
    undoRedact: () => void;
    redoRedact: () => void;
    deleteAnnotation: () => void;
    deleteRedaction: () => void;
  }>({
    undoAnnotate: () => {},
    redoAnnotate: () => {},
    undoRedact: () => {},
    redoRedact: () => {},
    deleteAnnotation: () => {},
    deleteRedaction: () => {}
  });

  // Edit Redact states
  const [redactTool, setRedactTool] = useState<RedactTool>("box");
  const [redactStyle, setRedactStyle] = useState<RedactStyle>("pixelate");
  const redactStyleRef = useRef<RedactStyle>(redactStyle);
  redactStyleRef.current = redactStyle;
  const [redactStrength, setRedactStrength] = useState(18);
  const redactStrengthRef = useRef<number>(redactStrength);
  redactStrengthRef.current = redactStrength;
  const editShowBeforeRef = useRef<boolean>(editShowBefore);
  editShowBeforeRef.current = editShowBefore;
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
  const [outpaintDraftBorders, setOutpaintDraftBorders] = useState<OutpaintBorders | null>(null);
  const [outpaintDragMode, setOutpaintDragMode] = useState<"idle" | "resize" | "move">("idle");
  const [outpaintClamped, setOutpaintClamped] = useState(false);
  const outpaintDragRef = useRef<{
    mode: "resize" | "move";
    handle?: OutpaintHandle;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    renderedScale: number;
    startBorders: OutpaintBorders;
    lastBorders: OutpaintBorders;
    srcW: number;
    srcH: number;
    clamped: boolean;
  } | null>(null);

  // Inference & Enhance states
  const [procRes, setProcRes] = useState<ProcRes>("2048");
  const [enhanceMode, setEnhanceMode] = useState<EnhanceMode>(initialRouteCmd?.enhanceMode ?? "sharpen");
  const [enhanceMaskOnly, setEnhanceMaskOnly] = useState(false);
  const [upscaleCustomEnabled, setUpscaleCustomEnabled] = useState(false);
  const [upscaleCustomWidthDraft, setUpscaleCustomWidthDraft] = useState("");
  const [detailAmount, setDetailAmount] = useState(45);
  const [grainAmount, setGrainAmount] = useState(14);
  const [denoiseBlend, setDenoiseBlend] = useState(85);
  const [faceRestoreFidelity, setFaceRestoreFidelity] = useState(70);
  const [faceRestoreBlend, setFaceRestoreBlend] = useState(85);
  const [colorizeSaturation, setColorizeSaturation] = useState(105);
  const [colorizeBlend, setColorizeBlend] = useState(90);
  const [detectedFaces, setDetectedFaces] = useState<
    Array<{
      id: number;
      face: DetectedFace;
      selected: boolean;
      fidelityOverride: number | null;
      blendOverride: number | null;
    }>
  >([]);
  const [faceDetectCompleted, setFaceDetectCompleted] = useState(false);
  const [focusedFaceId, setFocusedFaceId] = useState<number | null>(null);
  const [hoveredFaceId, setHoveredFaceId] = useState<number | null>(null);
  const [showGlobalFaceDefaults, setShowGlobalFaceDefaults] = useState(false);
  const detectedFacesRef = useRef(detectedFaces);
  detectedFacesRef.current = detectedFaces;
  const hoveredFaceIdRef = useRef<number | null>(null);
  hoveredFaceIdRef.current = hoveredFaceId;

  // Depth Lens Blur states & caches
  const [lensBlurAperture, setLensBlurAperture] = useState(DEFAULT_LENS_BLUR_PARAMS.aperturePct);
  const [lensBlurFocusDepth, setLensBlurFocusDepth] = useState(DEFAULT_LENS_BLUR_PARAMS.focusDepthPct);
  const [lensBlurFocusRange, setLensBlurFocusRange] = useState(DEFAULT_LENS_BLUR_PARAMS.focusRangePct);
  const [lensBlurBokehBoost, setLensBlurBokehBoost] = useState(DEFAULT_LENS_BLUR_PARAMS.bokehBoostPct);
  const [lensBlurShowDepthMap, setLensBlurShowDepthMap] = useState(false);
  const [lensBlurShowBefore, setLensBlurShowBefore] = useState(false);
  const [lensBlurFocusPoint, setLensBlurFocusPoint] = useState<{ x: number; y: number } | null>(null);
  const [lensBlurTool, setLensBlurTool] = useState<LensBlurTool>("rack");
  const [lensBlurBrushAmount, setLensBlurBrushAmount] = useState(DEFAULT_LENS_BLUR_BRUSH_PARAMS.amountPct);
  const [lensBlurBrushSize, setLensBlurBrushSize] = useState(DEFAULT_LENS_BLUR_BRUSH_PARAMS.sizePx);
  const [lensBlurBrushFeather, setLensBlurBrushFeather] = useState(DEFAULT_LENS_BLUR_BRUSH_PARAMS.featherPct);
  const [lensBlurBrushFlow, setLensBlurBrushFlow] = useState(DEFAULT_LENS_BLUR_BRUSH_PARAMS.flowPct);
  const [lensBlurAutoMask, setLensBlurAutoMask] = useState(DEFAULT_LENS_BLUR_BRUSH_PARAMS.autoMask);
  const [lensBlurHasRefinements, setLensBlurHasRefinements] = useState(false);
  const [lensBlurRefineVersion, setLensBlurRefineVersion] = useState(0);
  const [depthMapReady, setDepthMapReady] = useState(false);
  const [lensBlurExportCanvas, setLensBlurExportCanvas] = useState<HTMLCanvasElement | null>(null);
  const depthMapRef = useRef<{
    depth: Float32Array;
    width: number;
    height: number;
    imageVersion: number;
  } | null>(null);
  const lensBlurRefineMaskRef = useRef<Float32Array | null>(null);
  const lensBlurLastBrushPtRef = useRef<{ x: number; y: number } | null>(null);
  const lensBlurProxyRef = useRef<{
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    imageVersion: number;
    context: LensBlurContext;
    outputImageData: ImageData | null;
  } | null>(null);
  const lensBlurExportCacheRef = useRef<{
    canvas: HTMLCanvasElement;
    key: string;
  } | null>(null);
  const lensBlurMaterializeSeqRef = useRef(0);
  const handleOpenLensBlurExportRef = useRef<() => Promise<void>>(async () => {});
  const lensBlurRafRef = useRef<number | null>(null);
  const lensBlurDraggingRef = useRef(false);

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
  const [cutoutShadowStyle, setCutoutShadowStyle] = useState<CutoutDropShadowStyle>("soft");
  const [cutoutShadowBlur, setCutoutShadowBlur] = useState(CUTOUT_SHADOW_PRESETS.soft.blur);
  const [cutoutShadowOpacity, setCutoutShadowOpacity] = useState(CUTOUT_SHADOW_PRESETS.soft.opacity);
  const [cutoutShadowOffsetX, setCutoutShadowOffsetX] = useState(CUTOUT_SHADOW_PRESETS.soft.offsetX);
  const [cutoutShadowOffsetY, setCutoutShadowOffsetY] = useState(CUTOUT_SHADOW_PRESETS.soft.offsetY);
  const [cutoutShadowElevation, setCutoutShadowElevation] = useState(CUTOUT_SHADOW_PRESETS.soft.elevation);
  const [cutoutShadowSpread, setCutoutShadowSpread] = useState(CUTOUT_SHADOW_PRESETS.soft.spread);
  const [cutoutShadowColor, setCutoutShadowColor] = useState("#000000");

  const applyCutoutShadowPreset = useCallback((style: CutoutDropShadowStyle) => {
    const preset = CUTOUT_SHADOW_PRESETS[style];
    setCutoutShadowStyle(style);
    setCutoutShadowOpacity(preset.opacity);
    setCutoutShadowBlur(preset.blur);
    setCutoutShadowOffsetX(preset.offsetX);
    setCutoutShadowOffsetY(preset.offsetY);
    setCutoutShadowElevation(preset.elevation);
    setCutoutShadowSpread(preset.spread);
  }, []);
  const [cutoutMaskTarget, setCutoutMaskTarget] = useState<CutoutMaskTarget>("edit");
  const [cutoutFeather, setCutoutFeather] = useState(2);
  const [cutoutThreshold, setCutoutThreshold] = useState(50);
  const [cutoutShiftEdge, setCutoutShiftEdge] = useState(0);
  const [cutoutDecontaminate, setCutoutDecontaminate] = useState(0);
  const [cutoutBrushMode, setCutoutBrushMode] = useState<CutoutBrushMode>("keep");
  const [cutoutBrushSize, setCutoutBrushSize] = useState(24);
  const [cutoutInteractionMode, setCutoutInteractionMode] = useState<"transform" | "brush">("transform");
  const [cutoutCanvasCategory, setCutoutCanvasCategory] = useState<CutoutCanvasPresetCategory>("marketplace");
  const [cutoutCanvasPresetId, setCutoutCanvasPresetId] = useState<string>("original");
  const [cutoutCanvasWidth, setCutoutCanvasWidth] = useState<number>(0);
  const [cutoutCanvasHeight, setCutoutCanvasHeight] = useState<number>(0);
  const [cutoutCanvasWidthDraft, setCutoutCanvasWidthDraft] = useState<string>("");
  const [cutoutCanvasHeightDraft, setCutoutCanvasHeightDraft] = useState<string>("");
  const [cutoutTransform, setCutoutTransform] = useState<CutoutTransformOptions>(() => ({ ...DEFAULT_CUTOUT_TRANSFORM }));
  const [cutoutOutline, setCutoutOutline] = useState<CutoutOutlineOptions>(() => ({ ...DEFAULT_CUTOUT_OUTLINE }));
  const [cutoutTrim, setCutoutTrim] = useState<CutoutTrimOptions>(() => ({ ...DEFAULT_CUTOUT_TRIM }));
  const [cutoutTransformCursor, setCutoutTransformCursor] = useState<string>("grab");
  const [cutoutActive, setCutoutActive] = useState(false);
  const [cutoutHasTouchup, setCutoutHasTouchup] = useState(false);
  const [canUndoCutout, setCanUndoCutout] = useState(false);
  const [canRedoCutout, setCanRedoCutout] = useState(false);

  const cutoutTransformRef = useRef<CutoutTransformOptions>(cutoutTransform);
  cutoutTransformRef.current = cutoutTransform;
  const cutoutOutlineRef = useRef<CutoutOutlineOptions>(cutoutOutline);
  cutoutOutlineRef.current = cutoutOutline;
  const cutoutTrimRef = useRef<CutoutTrimOptions>(cutoutTrim);
  cutoutTrimRef.current = cutoutTrim;
  const cutoutSnapGuidesRef = useRef<{ x: boolean; y: boolean }>({ x: false, y: false });
  const cutoutTransformDragRef = useRef<{
    kind: "move" | "scale-tl" | "scale-tr" | "scale-br" | "scale-bl" | "rotate";
    startPt: Point;
    startTransform: CutoutTransformOptions;
    subjectCenter: Point;
    startVisualCenter: Point;
  } | null>(null);

  const cutoutOptionsRef = useRef<CutoutCompositeOptions>({
    backdrop: { mode: "transparent" },
    shadow: {
      enabled: false,
      style: "soft",
      opacity: CUTOUT_SHADOW_PRESETS.soft.opacity,
      blur: CUTOUT_SHADOW_PRESETS.soft.blur,
      offsetX: CUTOUT_SHADOW_PRESETS.soft.offsetX,
      offsetY: CUTOUT_SHADOW_PRESETS.soft.offsetY,
      elevation: CUTOUT_SHADOW_PRESETS.soft.elevation,
      spread: CUTOUT_SHADOW_PRESETS.soft.spread,
      color: "#000000"
    },
    transform: { ...DEFAULT_CUTOUT_TRANSFORM },
    outline: { ...DEFAULT_CUTOUT_OUTLINE },
    trim: { ...DEFAULT_CUTOUT_TRIM }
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
      style: cutoutShadowStyle,
      opacity: cutoutShadowOpacity,
      blur: cutoutShadowBlur,
      offsetX: cutoutShadowOffsetX,
      offsetY: cutoutShadowOffsetY,
      elevation: cutoutShadowElevation,
      spread: cutoutShadowSpread,
      color: cutoutShadowColor
    },
    transform: cutoutTransform,
    outline: cutoutOutline,
    trim: cutoutTrim,
    outputWidth: cutoutCanvasPresetId !== "original" && cutoutCanvasWidth > 0 ? cutoutCanvasWidth : undefined,
    outputHeight: cutoutCanvasPresetId !== "original" && cutoutCanvasHeight > 0 ? cutoutCanvasHeight : undefined
  };

  const [webGpuSupported, setWebGpuSupported] = useState(false);
  const [engine, setEngine] = useState<Engine>("wasm");
  const [status, setStatus] = useState<Status>("idle");
  const [messageState, setMessageState] = useState<{
    text: string;
    seq: number;
    showToast: boolean;
  }>({
    text: INITIAL_STATUS_MESSAGE,
    seq: 0,
    showToast: true
  });
  const message = messageState.text;
  const setMessage = useCallback(
    (next: string | ((prev: string) => string), options?: { showToast?: boolean }) => {
      const showToast = options?.showToast ?? true;
      setMessageState(prev => {
        const text = typeof next === "function" ? next(prev.text) : next;
        return { text, seq: prev.seq + 1, showToast };
      });
    },
    []
  );
  const [statusToast, setStatusToast] = useState<{
    id: number;
    message: string;
    tone: StatusToastTone;
  } | null>(null);
  const lastToastSeqRef = useRef(0);
  const [copyConfirmed, setCopyConfirmed] = useState(false);
  const copyConfirmTimerRef = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [inferenceError, setInferenceError] = useState<InferenceErrorState | null>(null);
  const [modelCacheRefreshToken, setModelCacheRefreshToken] = useState(0);
  const [generateCacheRefreshToken, setGenerateCacheRefreshToken] = useState(0);
  const [prefetchingModel, setPrefetchingModel] = useState(false);

  const [showResult, setShowResult] = useState(false);
  const [comparisonSource, setComparisonSource] = useState<ComparisonSource>(null);
  const comparisonSourceRef = useRef<ComparisonSource>(null);
  comparisonSourceRef.current = comparisonSource;
  const [snapshots, setSnapshots] = useState<ProjectSnapshot[]>([]);
  const snapshotsRef = useRef<ProjectSnapshot[]>([]);
  snapshotsRef.current = snapshots;
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [snapshotCompare, setSnapshotCompare] = useState<SnapshotCompareState | null>(null);
  const snapshotBeforeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const snapshotAfterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [discardedBranchTip, setDiscardedBranchTip] = useState<DiscardedBranchTip | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<{
    action: PendingDraftAction;
    draft: ActiveWorkspaceDraft;
  } | null>(null);
  const [compareLayout, setCompareLayout] = useState<CompareLayout>("slider");
  const [holdingOriginal, setHoldingOriginal] = useState(false);
  const [compareRevision, setCompareRevision] = useState(0);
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
  const [cropOverlayGuide, setCropOverlayGuide] = useState<CropOverlayGuide>(() => loadCropOverlayGuide());
  const [cropCursor, setCropCursor] = useState<string>("crosshair");
  const [cropWInput, setCropWInput] = useState("");
  const [cropHInput, setCropHInput] = useState("");
  const showMaskRef = useRef(showMask);
  showMaskRef.current = showMask;
  const cropOverlayGuideRef = useRef<CropOverlayGuide>(cropOverlayGuide);
  cropOverlayGuideRef.current = cropOverlayGuide;
  const lastActiveCropGuideRef = useRef<ActiveCropOverlayGuide>(
    cropOverlayGuide !== "none" ? cropOverlayGuide : DEFAULT_CROP_OVERLAY_GUIDE
  );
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
  const openImageUrlRef = useRef<(rawUrl: string) => Promise<void>>(async () => {});
  const copyActiveImageRef = useRef<(sourceLabel?: string) => Promise<void>>(async () => {});
  const applyCropRef = useRef<() => void>(() => {});
  const cancelCropRef = useRef<() => void>(() => {});
  const nudgeCropRef = useRef<(dx: number, dy: number) => void>(() => {});
  const swapCropOrientationRef = useRef<() => void>(() => {});
  const cycleCropGuideRef = useRef<(direction: 1 | -1) => void>(() => {});
  const toggleCropGuideRef = useRef<() => void>(() => {});
  const handleBackToEditorRef = useRef<() => void>(() => {});

  const syncHistoryFlags = useCallback(() => {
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

  const cancelPreviewFrame = useCallback(() => {
    if (previewRafRef.current !== null) {
      cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
  }, []);

  const disposePreviewContext = useCallback(() => {
    cancelPreviewFrame();
    overlayRenderSchedulerRef.current?.cancel();
    overlayBaseProxyRef.current = releaseOverlayBaseProxy(overlayBaseProxyRef.current);
    if (previewCtxRef.current) {
      previewCtxRef.current.dispose();
      previewCtxRef.current = null;
    }
    redactProxySourceRef.current = null;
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
    cutoutFullResScratchRef.current = null;
  }, []);

  const invalidateMaskProxy = useCallback(() => {
    previewCtxRef.current?.invalidateMask();
    setMaskVersion(v => v + 1);
  }, []);

  const getCommittedCanvas = useCallback((): HTMLCanvasElement | null => {
    return docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
  }, []);

  const restoreRetouchRegion = useCallback(
    (baseCanvas: HTMLCanvasElement, committedCanvas: HTMLCanvasElement, bounds: Rect | null) => {
      if (!bounds || bounds.w <= 0 || bounds.h <= 0) return;
      const x0 = Math.max(0, Math.floor(bounds.x));
      const y0 = Math.max(0, Math.floor(bounds.y));
      const x1 = Math.min(baseCanvas.width, Math.ceil(bounds.x + bounds.w));
      const y1 = Math.min(baseCanvas.height, Math.ceil(bounds.y + bounds.h));
      const rw = x1 - x0;
      const rh = y1 - y0;
      if (rw <= 0 || rh <= 0) return;
      const bctx = baseCanvas.getContext("2d");
      if (!bctx) return;
      bctx.clearRect(x0, y0, rw, rh);
      bctx.drawImage(committedCanvas, x0, y0, rw, rh, x0, y0, rw, rh);
    },
    []
  );

  const committedDims = useMemo(() => {
    if (!fileName) return null;
    void docVersion;
    const canvas = getCommittedCanvas();
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return null;
    return { width: canvas.width, height: canvas.height };
  }, [fileName, docVersion, getCommittedCanvas]);

  const upscaleScale = getUpscaleScale(enhanceMode);
  const upscalePlan = useMemo(() => {
    if (!committedDims || !upscaleScale) return null;
    const customWidth = upscaleCustomEnabled ? parseCustomUpscaleWidth(upscaleCustomWidthDraft) : null;
    return computeUpscalePlan({
      sourceWidth: committedDims.width,
      sourceHeight: committedDims.height,
      scale: upscaleScale,
      customWidth
    });
  }, [committedDims, upscaleScale, upscaleCustomEnabled, upscaleCustomWidthDraft]);

  useEffect(() => {
    if (!committedDims || !upscaleScale) return;
    const maxW = committedDims.width * upscaleScale;
    setUpscaleCustomWidthDraft(prev => {
      const parsed = parseCustomUpscaleWidth(prev);
      if (parsed === null) return prev;
      const clamped = Math.min(maxW, Math.max(1, Math.round(parsed)));
      return clamped === parsed ? prev : String(clamped);
    });
  }, [committedDims, upscaleScale]);

  const clearEditPreviewCanvas = useCallback(() => {
    geometryPreviewEpochRef.current += 1;
    pendingGeometryPreviewRef.current = null;
    editPreOverlayMetaRef.current = null;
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

  const releaseLensBlurExportCache = useCallback(() => {
    const cached = lensBlurExportCacheRef.current;
    if (cached) {
      releaseCanvas(cached.canvas);
      lensBlurExportCacheRef.current = null;
    }
    setLensBlurExportCanvas(null);
  }, []);

  const clearLensBlurDraft = useCallback(() => {
    if (lensBlurRafRef.current !== null) {
      cancelAnimationFrame(lensBlurRafRef.current);
      lensBlurRafRef.current = null;
    }
    lensBlurMaterializeSeqRef.current += 1;
    depthMapRef.current = null;
    lensBlurRefineMaskRef.current = null;
    lensBlurLastBrushPtRef.current = null;
    lensBlurProxyRef.current?.context.reset();
    lensBlurProxyRef.current = null;
    lensBlurDraggingRef.current = false;
    releaseLensBlurExportCache();
    setDepthMapReady(false);
    setLensBlurFocusPoint(null);
    setLensBlurShowDepthMap(false);
    setLensBlurShowBefore(false);
    setLensBlurTool("rack");
    setLensBlurHasRefinements(false);
    setLensBlurRefineVersion(0);
  }, [releaseLensBlurExportCache]);

  const invalidateSourceImageCache = useCallback(() => {
    sourceImageVersionRef.current += 1;
    workerImageVersionRef.current = -1;
    segmentEmbeddingVersionRef.current = null;
    segmentPointsRef.current = [];
    segmentPreviewPatchRef.current = null;
    segmentHoverPreviewRef.current = null;
    segmentHoverPendingRef.current = null;
    segmentHoverResultRef.current = null;
    segmentHoverLastPtRef.current = null;
    segmentMaterializePromiseRef.current = null;
    segmentPreviewCanvasCacheRef.current = null;
    setSegmentEmbeddingCached(false);
    setSegmentPoints([]);
    setSegmentPreviewPatch(null);
    detectedFacesRef.current = [];
    hoveredFaceIdRef.current = null;
    setDetectedFaces([]);
    setFaceDetectCompleted(false);
    setFocusedFaceId(null);
    setHoveredFaceId(null);
    setShowGlobalFaceDefaults(false);
    clearLensBlurDraft();
    setLensBlurAperture(DEFAULT_LENS_BLUR_PARAMS.aperturePct);
    setLensBlurFocusDepth(DEFAULT_LENS_BLUR_PARAMS.focusDepthPct);
    setLensBlurFocusRange(DEFAULT_LENS_BLUR_PARAMS.focusRangePct);
    setLensBlurBokehBoost(DEFAULT_LENS_BLUR_PARAMS.bokehBoostPct);
    requestControllerRef.current?.postNotification({ type: "clearSegmentEmbedding" });
    if (maskWorkerRef.current) {
      maskWorkerRef.current.postMessage({ type: "clearSourceImage" });
    }
    geometryWorkerSourceKeysRef.current = { preview: null, apply: null };
    geometryPreviewEpochRef.current += 1;
    pendingGeometryPreviewRef.current = null;
    if (geometryWorkerRef.current) {
      geometryWorkerRef.current.postMessage({ type: "clearSourceImage" });
    }
  }, [clearLensBlurDraft]);

  const setCheckpointMask = useCallback((next: HTMLCanvasElement | null, seededBlob?: Blob) => {
    checkpointMaskRef.current = next;
    checkpointBlobCacheRef.current.set(next, seededBlob);
  }, []);

  const invalidateCheckpointMaskBlob = useCallback(() => {
    checkpointBlobCacheRef.current.invalidate();
  }, []);

  const setResultCanvas = useCallback((next: HTMLCanvasElement | null, seededBlob?: Blob) => {
    resultCanvasRef.current = next;
    resultBlobCacheRef.current.set(next, seededBlob);
  }, []);

  const persistActiveSession = useCallback(
    async (seq: number): Promise<PersistedSession | undefined> => {
      if (seq !== autosaveSeqRef.current) return;
      if (drawingRef.current) {
        autosaveTimerRef.current = setTimeout(() => {
          autosaveTimerRef.current = null;
          void runTrackedPersist(autosaveRefs, seq, persistActiveSession);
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
        const record = await buildActivePersistedSession({
          isCancelled: () => seq !== autosaveSeqRef.current
        });
        if (!record || seq !== autosaveSeqRef.current) return;

        const res = await saveSessionRecord(record);
        if (seq !== autosaveSeqRef.current) return;
        pendingAutosaveRef.current = false;

        if (res.ok) {
          setActiveProjectId(doc.id);
          setSaveStatus("saved");
          await refreshProjectLibrary();
          if (res.trimmedHistoryCount > 0 || (res.trimmedSnapshotCount ?? 0) > 0) {
            const parts: string[] = [];
            if (res.trimmedHistoryCount > 0) {
              parts.push(
                `${res.trimmedHistoryCount} older edit state${res.trimmedHistoryCount > 1 ? "s" : ""}`
              );
            }
            if ((res.trimmedSnapshotCount ?? 0) > 0) {
              const sc = res.trimmedSnapshotCount ?? 0;
              parts.push(`${sc} unpinned checkpoint${sc > 1 ? "s" : ""}`);
            }
            setMessage(
              `Saved locally (trimmed ${parts.join(" and ")} to stay within browser storage budget).`
            );
          }
        } else {
          setSaveStatus(res.reason === "quota" ? "quota" : "unavailable");
          setMessage(res.message);
        }
        return record;
      } catch {
        if (seq !== autosaveSeqRef.current) return;
        pendingAutosaveRef.current = false;
        setSaveStatus("unavailable");
        setMessage("Local autosave unavailable; continuing in memory only.");
      }
    },
    [autosaveRefs, refreshProjectLibrary]
  );

  async function buildActivePersistedSession(options?: {
    isCancelled?: () => boolean;
  }): Promise<PersistedSession | null> {
    const isCancelled = options?.isCancelled;
    const doc = docRef.current;
    const states = docStatesRef.current;
    const stateIdx = docStateIdxRef.current;
    if (!doc || states.length === 0 || stateIdx < 0 || stateIdx >= states.length) {
      return null;
    }

    const persistedStates: PersistedEditState[] | null = await serializeDocEditStates(states, {
      encodeCanvas: canvasToBlob,
      isCancelled
    });
    if (!persistedStates || isCancelled?.()) return null;

    const activeEntry = states[stateIdx];
    if (!activeEntry.thumbBlob && activeEntry.canvas) {
      activeEntry.thumbBlob = await createThumbnailBlob(activeEntry.canvas, 96);
    }

    const checkpointBlob = await checkpointBlobCacheRef.current.getOrEncode("image/png");

    const resultCanvas = resultCanvasRef.current;
    const resultBlob = await resultBlobCacheRef.current.getOrEncode("image/png");

    if (isCancelled?.()) return null;

    return {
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
          format: doc.original.format,
          metadata: doc.original.metadata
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
      ...(snapshotsRef.current.length > 0 ? { snapshots: snapshotsRef.current } : {}),
      result:
        resultBlob && resultCanvas && resultCanvasRef.current === resultCanvas
          ? {
              blob: resultBlob,
              width: resultCanvas.width,
              height: resultCanvas.height,
              showResult: showResultRef.current && comparisonSourceRef.current !== "snapshot"
            }
          : undefined,
      thumbnailBlob: activeEntry.thumbBlob,
      imgInfo: imgInfoRef.current
    };
  }

  const flushActiveSession = useCallback(async (): Promise<PersistedSession | null> => {
    return flushSession(autosaveRefs, {
      canPersist: () =>
        Boolean(
          docRef.current && docStatesRef.current.length > 0 && !deletedActiveProjectRef.current
        ),
      persist: persistActiveSession,
      isDrawing: () => drawingRef.current
    });
  }, [autosaveRefs, persistActiveSession]);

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
        void runTrackedPersist(autosaveRefs, seq, persistActiveSession);
      }, debounceMs);
    },
    [autosaveRefs, persistActiveSession]
  );

  const setMaskBounds = useCallback((next: Rect | null) => {
    maskBoundsRef.current = next;
    const active = Boolean(next);
    setHasMask(active);
    if (!active) {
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
      const cappedCount = Math.max(0, Math.min(count, MAX_COMMANDS, commandsRef.current.length));
      const cmds = commandsRef.current.slice(0, cappedCount);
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
          setCheckpointMask(cp);
          checkpointBoundsRef.current = null;
        }
        const cpCtx = checkpointMaskRef.current!.getContext("2d", { willReadFrequently: true })!;
        const prevState =
          checkpointBoundsRef.current !== undefined
            ? { bounds: checkpointBoundsRef.current, known: true, needsRescan: false }
            : { bounds: null, known: false, needsRescan: true };
        const nextState = stepMaskCommand(cpCtx, overflow, w, h, prevState);
        invalidateCheckpointMaskBlob();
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
    [invalidateCheckpointMaskBlob, invalidateMaskProxy, scheduleAutosave, setCheckpointMask, syncHistoryFlags]
  );

  const clearDustDraft = useCallback(
    (restoreCanvas = true) => {
      maskReqIdRef.current += 1;
      dustPendingParamsRef.current = null;
      dustInFlightRef.current = false;
      dustInFlightReqIdRef.current = 0;
      if (dustRafRef.current !== null) {
        cancelAnimationFrame(dustRafRef.current);
        dustRafRef.current = null;
      }
      const preMask = dustPreMaskRef.current;
      const preBounds = dustPreBoundsRef.current;
      dustPreMaskRef.current = null;
      dustPreBoundsRef.current = null;
      dustPreviewPatchRef.current = null;
      dustLastPreviewRectRef.current = null;
      setDustHasPreview(false);
      setDustScanning(false);
      setDustRegionCount(0);
      setDustCanScopeToMask(false);
      if (restoreCanvas && preMask && maskCanvas.current) {
        const mctx = maskCanvas.current.getContext("2d", { willReadFrequently: true });
        if (mctx) {
          mctx.drawImage(preMask, 0, 0);
        }
        setMaskBounds(preBounds);
        paintOverlay(null);
      }
    },
    [paintOverlay, setMaskBounds]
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
    if (dustPreMaskRef.current || dustPreviewPatchRef.current || dustInFlightRef.current || dustRafRef.current !== null) {
      clearDustDraft(false);
    }
  }, [clearDustDraft]);

  const clearSegmentDraft = useCallback(() => {
    segmentPointsRef.current = [];
    segmentPreviewPatchRef.current = null;
    segmentHoverPreviewRef.current = null;
    segmentHoverPendingRef.current = null;
    segmentHoverResultRef.current = null;
    segmentHoverLastPtRef.current = null;
    segmentMaterializePromiseRef.current = null;
    segmentPreviewCanvasCacheRef.current = null;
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
      checkpointMask: checkpointMaskRef.current,
      checkpointBlob: checkpointBlobCacheRef.current.getCachedBlob()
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
          checkpointBlob?: Blob;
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
        setCheckpointMask(
          validCheckpoint,
          validCheckpoint ? savedMaskHistory.checkpointBlob : undefined
        );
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

        setCheckpointMask(null);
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
      // Reset dedicated Edit local mask to match working canvas dimensions (isolated from Restore mask)
      if (editMaskRafRef.current !== null) {
        cancelAnimationFrame(editMaskRafRef.current);
        editMaskRafRef.current = null;
      }
      editMaskBaseCanvasRef.current = null;
      editMaskCanvasRef.current = null;
      editMaskCheckpointRef.current = null;
      editMaskCheckpointBoundsRef.current = null;
      editMaskBaseBoundsRef.current = null;
      editMaskBoundsRef.current = null;
      editMaskProxyBaseCanvasRef.current = null;
      editMaskProxyCanvasRef.current = null;
      editMaskOverlayTintCanvasRef.current = null;
      editMaskOverlayTintImgRef.current = null;
      editMaskProxyBaseSyncedRef.current = false;
      editMaskFullResDirtyRef.current = false;
      editMaskCommandsRef.current = [];
      editMaskCommandIdxRef.current = 0;
      editLinearGradientRef.current = null;
      editRadialGradientRef.current = null;
      editMaskFeatherRef.current = 0;
      editMaskFeatherCommittedRef.current = 0;
      editMaskBaseBakedFeatherRef.current = false;
      editMaskDragRef.current = null;
      setEditLinearGradient(null);
      setEditRadialGradient(null);
      setEditMaskFeather(0);
      setHasEditMask(false);
      setEditMaskCanUndo(false);
      setEditMaskCanRedo(false);
      setEditMaskVersion(v => v + 1);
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
      cutoutFullResScratchRef.current = null;
      resetCutoutHistory();
      setCutoutActive(false);
      setCutoutHasTouchup(false);
      setCutoutShiftEdge(0);
      setCutoutDecontaminate(0);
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
      overlayDragRef.current = null;
      overlaySliderDirtyRef.current = false;
      overlayItemsRef.current = [];
      setOverlayItems([]);
      overlaySelectedIdRef.current = null;
      setOverlaySelectedId(null);
      overlayHistoryRef.current = [[]];
      overlayHistoryIdxRef.current = 0;
      setOverlayCanUndo(false);
      setOverlayCanRedo(false);
      for (const asset of overlayAssetsRef.current.values()) {
        releaseCanvas(asset.proxyCanvas);
        URL.revokeObjectURL(asset.thumbUrl);
      }
      overlayAssetsRef.current.clear();
      liveEditExportReqIdRef.current += 1;
      setLiveEditExportCanvas(prev => {
        if (prev) releaseCanvas(prev);
        return null;
      });
      annotateItemsRef.current = [];
      setAnnotateItems([]);
      annotateSelectedIdRef.current = null;
      setAnnotateSelectedId(null);
      annotateHistoryRef.current = [[]];
      annotateHistoryIdxRef.current = 0;
      setAnnotateCanUndo(false);
      setAnnotateCanRedo(false);
      annotateDragRef.current = null;
      annotateSliderDirtyRef.current = false;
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
    [cancelPreviewFrame, clearActiveSeed, disposeCutoutPreviewContext, invalidateMaskProxy, invalidateSourceImageCache, paintOverlay, recomputeBoundsFromMask, resetCutoutHistory, setCheckpointMask, setMaskBounds, syncHistoryFlags]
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

      invalidateHistoryNav(historyNavRef.current);
      const redoCount = docStatesRef.current.length - 1 - docStateIdxRef.current;
      if (redoCount >= 2 && snapshotsRef.current.length < MAX_PROJECT_SNAPSHOTS) {
        const redoTip = docStatesRef.current[docStatesRef.current.length - 1];
        if (redoTip?.canvas && redoTip.canvas.width > 0 && redoTip.canvas.height > 0) {
          const tipClone = document.createElement("canvas");
          tipClone.width = redoTip.canvas.width;
          tipClone.height = redoTip.canvas.height;
          tipClone.getContext("2d")!.drawImage(redoTip.canvas, 0, 0);
          setDiscardedBranchTip({
            canvas: tipClone,
            blob: redoTip.blob,
            width: tipClone.width,
            height: tipClone.height,
            crop: redoTip.crop,
            op: redoTip.op,
            redoCount
          });
        } else if (redoTip?.blob && redoTip.width > 0 && redoTip.height > 0) {
          setDiscardedBranchTip({
            canvas: null,
            blob: redoTip.blob,
            width: redoTip.width,
            height: redoTip.height,
            crop: redoTip.crop,
            op: redoTip.op,
            redoCount
          });
        }
      }

      const next = docStatesRef.current.slice(0, docStateIdxRef.current + 1);
      next.push({ canvas: snap, width: snap.width, height: snap.height, crop, op });
      if (next.length > MAX_EDIT_STATES) next.shift();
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

  const navigateEditHistory = useCallback(
    async (delta: -1 | 1) => {
      if (busy) return;
      const req = beginHistoryStep(
        historyNavRef.current,
        docStatesRef.current,
        docStateIdxRef.current,
        docIdRef.current,
        delta
      );
      if (!req) return;

      const applyState = (canvas: HTMLCanvasElement) => {
        saveActiveMaskHistory();
        docStateIdxRef.current = req.targetIdx;
        loadWorkingCanvas(canvas, req.targetState.crop, undefined, {
          preserveViewport: true,
          maskHistory: req.targetState.maskHistory
        });
        scheduleAutosave(250);
        setMessage(
          delta < 0
            ? `Reverted to ${req.targetState.op?.label ?? "original image"}.`
            : `Reapplied ${req.targetState.op?.label ?? "edit"}.`
        );
      };

      if (req.targetState.canvas) {
        applyState(req.targetState.canvas);
        return;
      }

      try {
        const decodedCanvas = await hydrateDocEditState(
          req.targetState,
          blobToCanvas,
          MAX_SOURCE_PIXELS
        );
        if (
          !isHistoryNavRequestCurrent(
            historyNavRef.current,
            req,
            docIdRef.current,
            docStatesRef.current
          )
        ) {
          return;
        }
        historyNavRef.current.pendingIdx = null;
        applyState(decodedCanvas);
      } catch (err) {
        if (
          isHistoryNavRequestCurrent(
            historyNavRef.current,
            req,
            docIdRef.current,
            docStatesRef.current
          )
        ) {
          historyNavRef.current.pendingIdx = null;
          setStatus("error");
          setMessage(
            err instanceof ImagePixelLimitError
              ? err.message
              : "Could not decode edit history state; its stored image data may be corrupted."
          );
        }
      }
    },
    [busy, loadWorkingCanvas, saveActiveMaskHistory, scheduleAutosave]
  );

  const undoEdit = useCallback(() => {
    void navigateEditHistory(-1);
  }, [navigateEditHistory]);

  const redoEdit = useCallback(() => {
    void navigateEditHistory(1);
  }, [navigateEditHistory]);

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
      selectEditCompareMode("off");
      return;
    }
    const state = docStatesRef.current[docStateIdxRef.current];
    const stage = stageRef.current;
    if (state?.canvas) {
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
      geometryProxySourceRef.current = null;
      redactProxySourceRef.current = null;
    };
  }, [workspace, showResult, fileName, docVersion, disposePreviewContext, clearEditPreviewCanvas]);

  const resetLensDraft = useCallback(() => {
    setLensDistortion(0);
    setLensEdgeCurvature(0);
    setLensCaRedCyan(0);
    setLensCaBlueYellow(0);
    setLensVignette(0);
    setGeometryShowBefore(false);
  }, []);

  const resetGeometryDraft = useCallback((keepModes = false) => {
    setStraightenDeg(0);
    setStraightenDraft("0");
    setPendingCardinalTransform(null);
    setVerticalKeystone(0);
    setHorizontalKeystone(0);
    setLensDistortion(0);
    setLensEdgeCurvature(0);
    setLensCaRedCyan(0);
    setLensCaBlueYellow(0);
    setLensVignette(0);
    setHorizonLine(null);
    setGeometryShowBefore(false);
    setGeometryError(null);
    geometryDragRef.current = null;
    if (!keepModes) {
      setHorizonMode(false);
      setDewarpEnabled(false);
      dewarpQuadRef.current = null;
      setDewarpQuad(null);
    } else {
      const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
      if (base) {
        const def = createDefaultDewarpQuad(base.width, base.height);
        dewarpQuadRef.current = def;
        setDewarpQuad(def);
      }
    }
  }, []);

  // Reset uncommitted geometry state when document changes or leaving Edit workspace
  useEffect(() => {
    resetGeometryDraft(false);
    geometryProxySourceRef.current = null;
  }, [fileName, docVersion, resetGeometryDraft]);

  const lensParams = useMemo<LensCorrectionParams>(
    () => ({
      distortion: lensDistortion,
      edgeCurvature: lensEdgeCurvature,
      caRedCyan: lensCaRedCyan,
      caBlueYellow: lensCaBlueYellow,
      vignette: lensVignette
    }),
    [lensDistortion, lensEdgeCurvature, lensCaRedCyan, lensCaBlueYellow, lensVignette]
  );
  const committedGeoCanvas = docStatesRef.current[docStateIdxRef.current]?.canvas ?? null;
  const hasModifiedDewarp =
    dewarpEnabled &&
    Boolean(committedGeoCanvas) &&
    isDewarpQuadModified(dewarpQuad, committedGeoCanvas!.width, committedGeoCanvas!.height);
  const hasRotatePerspectiveDraft =
    Boolean(fileName) &&
    (Math.abs(straightenDeg) > 1e-6 ||
      Math.abs(verticalKeystone) > 1e-6 ||
      Math.abs(horizontalKeystone) > 1e-6 ||
      hasModifiedDewarp);
  const hasLensDraft = Boolean(fileName) && hasLensCorrection(lensParams);
  const hasGeometryDraft = hasRotatePerspectiveDraft || hasLensDraft;
  const showLensAlignmentGrid = lensShowGrid && activeEditSection === "lens";
  const showGeometryOverlay =
    workspace === "edit" &&
    !showResult &&
    Boolean(fileName) &&
    !geometryShowBefore &&
    (hasGeometryDraft || dewarpEnabled || horizonMode || showLensAlignmentGrid);

  const getGeometryWorker = useCallback((): Worker => {
    if (!geometryWorkerRef.current) {
      geometryWorkerRef.current = new Worker(
        new URL("./worker/geometryWorker.ts", import.meta.url),
        { type: "module" }
      );
    }
    return geometryWorkerRef.current;
  }, []);

  const getGeometryPreviewScratch = useCallback((): WarpCanvasScratch => {
    if (!geometryPreviewScratchRef.current) {
      geometryPreviewScratchRef.current = {
        canvas: document.createElement("canvas"),
        imageData: null
      };
    }
    return geometryPreviewScratchRef.current;
  }, []);

  const syncGeometryWorkerSource = useCallback(
    (worker: Worker, slot: GeometrySourceSlot, canvas: HTMLCanvasElement, sourceKey: string) => {
      if (geometryWorkerSourceKeysRef.current[slot] === sourceKey) return;
      const imgData = canvas
        .getContext("2d", { willReadFrequently: true })!
        .getImageData(0, 0, canvas.width, canvas.height);
      const buffer = imgData.data.buffer;
      worker.postMessage(
        {
          type: "setSourceImage",
          slot,
          sourceKey,
          imageRgba: buffer,
          width: imgData.width,
          height: imgData.height
        },
        [buffer]
      );
      geometryWorkerSourceKeysRef.current[slot] = sourceKey;
    },
    []
  );

  const runGeometryWorkerWarp = useCallback(
    (
      slot: GeometrySourceSlot,
      sourceCanvas: HTMLCanvasElement,
      sourceKey: string,
      dstToSrc: Matrix3x3,
      outWidth: number,
      outHeight: number,
      requestId: number,
      recycleBuffer?: ArrayBuffer | null,
      lens?: LensCorrectionParams,
      retried = false
    ): Promise<{ rgba: ArrayBuffer; width: number; height: number }> => {
      return new Promise((resolve, reject) => {
        const worker = getGeometryWorker();
        syncGeometryWorkerSource(worker, slot, sourceCanvas, sourceKey);
        const onMessage = (event: MessageEvent<GeometryWorkerResponse>) => {
          const msg = event.data;
          if (msg.requestId !== requestId) return;
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
          if (msg.type === "warpResult") {
            resolve({ rgba: msg.rgba, width: msg.width, height: msg.height });
          } else if (msg.type === "error") {
            if (msg.code === "SOURCE_MISMATCH" && !retried) {
              geometryWorkerSourceKeysRef.current[slot] = null;
              const retryId = ++geometryReqIdRef.current;
              if (slot === "preview" && geometryPreviewActiveReqIdRef.current === requestId) {
                geometryPreviewActiveReqIdRef.current = retryId;
              }
              runGeometryWorkerWarp(
                slot,
                sourceCanvas,
                sourceKey,
                dstToSrc,
                outWidth,
                outHeight,
                retryId,
                null,
                lens,
                true
              ).then(resolve, reject);
            } else {
              reject(new Error(msg.message));
            }
          }
        };
        const onError = (err: ErrorEvent) => {
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onError);
          reject(new Error(err.message || "Geometry worker error"));
        };
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);

        const outW = Math.max(1, Math.round(outWidth));
        const outH = Math.max(1, Math.round(outHeight));
        const expectedBytes = outW * outH * 4;
        const canRecycle = Boolean(recycleBuffer && recycleBuffer.byteLength === expectedBytes);
        const payload = canRecycle
          ? {
              type: "warp" as const,
              requestId,
              slot,
              sourceKey,
              dstToSrc,
              outWidth: outW,
              outHeight: outH,
              ...(lens ? { lens } : {}),
              recycleBuffer: recycleBuffer!
            }
          : {
              type: "warp" as const,
              requestId,
              slot,
              sourceKey,
              dstToSrc,
              outWidth: outW,
              outHeight: outH,
              ...(lens ? { lens } : {})
            };
        if (canRecycle) {
          worker.postMessage(payload, [recycleBuffer!]);
        } else {
          worker.postMessage(payload);
        }
      });
    },
    [getGeometryWorker, syncGeometryWorkerSource]
  );

  const drawGeometryResultToPreview = useCallback(
    (finalPreview: HTMLCanvasElement, baseWidth: number, baseHeight: number, activeGeo: boolean) => {
      const currentPreview = previewCanvas.current;
      if (!currentPreview) return;
      if (currentPreview.width !== baseWidth || currentPreview.height !== baseHeight) {
        currentPreview.width = baseWidth;
        currentPreview.height = baseHeight;
      }

      // Layer 4: Apply active redactions on the proxy-resolution preview before overlays
      let preOverlaySource = finalPreview;
      const activeRedactRegions = editShowBeforeRef.current
        ? []
        : redactRegionsRef.current.filter(r => r.active);
      if (activeRedactRegions.length > 0 && finalPreview.width > 0 && finalPreview.height > 0) {
        const srcCtx = finalPreview.getContext("2d", { willReadFrequently: true });
        if (srcCtx) {
          const proxyW = finalPreview.width;
          const proxyH = finalPreview.height;
          let scratch = redactPreviewScratchRef.current;
          if (!scratch) {
            scratch = document.createElement("canvas");
            redactPreviewScratchRef.current = scratch;
          }
          if (scratch.width !== proxyW || scratch.height !== proxyH) {
            scratch.width = proxyW;
            scratch.height = proxyH;
          }
          const scratchCtx = scratch.getContext("2d", { willReadFrequently: true });
          if (scratchCtx) {
            const scaleX = proxyW / Math.max(1, baseWidth);
            const scaleY = proxyH / Math.max(1, baseHeight);
            const proxyScale = Math.min(scaleX, scaleY);
            const scaledRegions = scaleRedactionRegionsForProxy(
              activeRedactRegions,
              scaleX,
              scaleY,
              proxyW,
              proxyH
            );
            const scaledStrength = scaleRedactStrengthForProxy(
              redactStyleRef.current,
              redactStrengthRef.current,
              proxyScale
            );
            const srcRgba = srcCtx.getImageData(0, 0, proxyW, proxyH).data;
            const redacted = applyRedactionsToRgba(
              srcRgba,
              proxyW,
              proxyH,
              scaledRegions,
              redactStyleRef.current,
              scaledStrength
            );
            scratchCtx.putImageData(new ImageData(redacted, proxyW, proxyH), 0, 0);
            preOverlaySource = scratch;
          }
        }
      }

      // Cache the pre-overlay composite so 60fps overlay dragging does not recompute Color & Tone / Geometry / Redact
      let preCache = editPreOverlayCanvasRef.current;
      if (!preCache) {
        preCache = document.createElement("canvas");
        editPreOverlayCanvasRef.current = preCache;
      }
      if (preCache.width !== preOverlaySource.width || preCache.height !== preOverlaySource.height) {
        preCache.width = preOverlaySource.width;
        preCache.height = preOverlaySource.height;
      }
      const cacheCtx = preCache.getContext("2d");
      if (cacheCtx) {
        cacheCtx.clearRect(0, 0, preCache.width, preCache.height);
        cacheCtx.drawImage(preOverlaySource, 0, 0);
        editPreOverlayMetaRef.current = { baseWidth, baseHeight, activeGeo };
      } else {
        editPreOverlayMetaRef.current = null;
      }

      const pCtx = currentPreview.getContext("2d", { willReadFrequently: true })!;
      pCtx.imageSmoothingEnabled = true;
      pCtx.imageSmoothingQuality = "high";
      pCtx.clearRect(0, 0, currentPreview.width, currentPreview.height);

      if (activeGeo) {
        // Aspect-fit centered inside previewCanvas so non-uniform inscribed crops and expanded boxes never distort
        const fitScale = Math.min(
          currentPreview.width / Math.max(1, preOverlaySource.width),
          currentPreview.height / Math.max(1, preOverlaySource.height)
        );
        const drawW = preOverlaySource.width * fitScale;
        const drawH = preOverlaySource.height * fitScale;
        const drawX = (currentPreview.width - drawW) / 2;
        const drawY = (currentPreview.height - drawH) / 2;
        pCtx.drawImage(
          preOverlaySource,
          0,
          0,
          preOverlaySource.width,
          preOverlaySource.height,
          drawX,
          drawY,
          drawW,
          drawH
        );
      } else {
        pCtx.drawImage(
          preOverlaySource,
          0,
          0,
          preOverlaySource.width,
          preOverlaySource.height,
          0,
          0,
          currentPreview.width,
          currentPreview.height
        );
      }

      // Layer 5: Staged Image Overlays composited on top regardless of activeEditSection
      if (!editShowBeforeRef.current && overlayItemsRef.current.length > 0) {
        renderOverlaysToContext(
          pCtx,
          overlayItemsRef.current,
          item => overlayAssetsRef.current.get(item.id)?.proxyCanvas ?? null
        );
      }
    },
    []
  );

  const flushPendingGeometryPreview = useCallback(async () => {
    if (geometryPreviewInFlightRef.current) return;
    const job = pendingGeometryPreviewRef.current;
    if (!job) return;
    pendingGeometryPreviewRef.current = null;
    if (job.epoch !== geometryPreviewEpochRef.current) return;

    geometryPreviewInFlightRef.current = true;
    const requestId = ++geometryReqIdRef.current;
    geometryPreviewActiveReqIdRef.current = requestId;

    const recycleBuf = geometryPreviewRecycleBufRef.current;
    const expectedBytes =
      Math.max(1, Math.round(job.outWidth)) * Math.max(1, Math.round(job.outHeight)) * 4;
    const passedRecycle = recycleBuf && recycleBuf.byteLength === expectedBytes ? recycleBuf : null;
    if (passedRecycle) {
      geometryPreviewRecycleBufRef.current = null;
    }

    try {
      const res = await runGeometryWorkerWarp(
        "preview",
        job.sourceCanvas,
        job.sourceKey,
        job.dstToSrc,
        job.outWidth,
        job.outHeight,
        requestId,
        passedRecycle,
        job.lens
      );
      if (job.epoch !== geometryPreviewEpochRef.current) {
        geometryPreviewRecycleBufRef.current = res.rgba;
        return;
      }
      const scratch = getGeometryPreviewScratch();
      if (scratch.canvas.width !== res.width || scratch.canvas.height !== res.height) {
        scratch.canvas.width = res.width;
        scratch.canvas.height = res.height;
      }
      const sCtx = scratch.canvas.getContext("2d", { willReadFrequently: true })!;
      sCtx.putImageData(
        new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height),
        0,
        0
      );
      geometryPreviewRecycleBufRef.current = res.rgba;
      drawGeometryResultToPreview(scratch.canvas, job.baseWidth, job.baseHeight, true);
    } catch {
      // Ignore stale or transient worker preview errors
    } finally {
      geometryPreviewInFlightRef.current = false;
      if (pendingGeometryPreviewRef.current) {
        void flushPendingGeometryPreview();
      }
    }
  }, [drawGeometryResultToPreview, getGeometryPreviewScratch, runGeometryWorkerWarp]);

  const isEditSplitActive = workspace === "edit" && Boolean(fileName) && !showResult && editCompareMode === "split";
  const isEditSideActive = workspace === "edit" && Boolean(fileName) && !showResult && editCompareMode === "side";

  useEffect(() => {
    if (!isEditSideActive) return;
    const beforeEl = editSideBeforeCanvasRef.current;
    const src = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    if (!beforeEl || !src || src.width <= 0 || src.height <= 0) return;
    if (beforeEl.width !== src.width || beforeEl.height !== src.height) {
      beforeEl.width = src.width;
      beforeEl.height = src.height;
    }
    const ctx = beforeEl.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, beforeEl.width, beforeEl.height);
    ctx.drawImage(src, 0, 0);
  }, [isEditSideActive, docVersion, fileName]);

  // Unified deterministic Edit preview pass: Committed Base -> Color & Tone -> Geometry -> Redact -> Staged Image Overlays
  useEffect(() => {
    if (workspace !== "edit" || showResult || !fileName) {
      cancelPreviewFrame();
      clearEditPreviewCanvas();
      return;
    }
    const state = docStatesRef.current[docStateIdxRef.current];
    const previewEl = previewCanvas.current;
    if (!state?.canvas || !previewEl) return;

    cancelPreviewFrame();

    const activeAdj = !isDefaultAdj(adj) && !editShowBefore;
    const activeGeo = hasGeometryDraft && !geometryShowBefore;
    const activeRedact = !editShowBefore && redactRegions.some(r => r.active);
    const activeOverlay = !editShowBefore && overlayItems.length > 0;

    if (!activeAdj && !activeGeo && !activeRedact && !activeOverlay) {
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
      if (!currentState?.canvas || !currentPreview) return;

      const stage = stageRef.current;
      const { width, height } = computePreviewProxyDimensions(
        currentState.canvas.width,
        currentState.canvas.height,
        stage?.clientWidth,
        stage?.clientHeight,
        window.devicePixelRatio || 1
      );

      if (!activeAdj && !activeGeo && !activeRedact && activeOverlay) {
        geometryPreviewEpochRef.current += 1;
        pendingGeometryPreviewRef.current = null;
        editPreOverlayMetaRef.current = null;
        if (!previewCtxRef.current) {
          previewCtxRef.current = createPreviewAdjustmentContext();
        }
        previewCtxRef.current.syncSource(currentState.canvas, width, height);
        const baseBuf = previewCtxRef.current.baseBuffer;
        setHistogram(baseBuf ? computeHistogram(baseBuf) : null);

        const cached = ensureOverlayBaseProxy(
          overlayBaseProxyRef.current,
          currentState.canvas,
          docVersionRef.current,
          width,
          height
        );
        overlayBaseProxyRef.current = cached;
        if (cached) {
          renderOverlayPreviewToCanvas(
            currentPreview,
            currentState.canvas.width,
            currentState.canvas.height,
            cached.canvas,
            overlayItemsRef.current,
            item => overlayAssetsRef.current.get(item.id)?.proxyCanvas ?? null
          );
        }
        return;
      }

      let sourceForGeo: HTMLCanvasElement | null = null;
      let geoSourceKey = `preview:${docVersion}:${width}x${height}`;
      if (activeAdj) {
        if (!previewCtxRef.current) {
          previewCtxRef.current = createPreviewAdjustmentContext();
        }
        previewCtxRef.current.syncSource(currentState.canvas, width, height);
        const preview = previewCtxRef.current.render(
          adj,
          hasEditMask && editMaskBoundsRef.current
            ? (editMaskProxyCanvasRef.current ?? editMaskCanvasRef.current)
            : null
        );
        if (!preview) return;
        const outBuf = previewCtxRef.current.outputBuffer;
        if (outBuf) {
          setHistogram(computeHistogram(outBuf));
        }
        const prevMeta = geometryAdjSourceMetaRef.current;
        if (
          !prevMeta ||
          prevMeta.adj !== adj ||
          prevMeta.hasEditMask !== hasEditMask ||
          prevMeta.docVersion !== docVersion ||
          prevMeta.width !== width ||
          prevMeta.height !== height
        ) {
          const nextRev = (prevMeta?.rev ?? 0) + 1;
          geometryAdjSourceMetaRef.current = {
            adj,
            hasEditMask,
            docVersion,
            width,
            height,
            rev: nextRev
          };
          geoSourceKey = `preview-adj:${docVersion}:${maskVersion}:${lutCacheVersion}:${nextRev}:${width}x${height}`;
        } else {
          geoSourceKey = `preview-adj:${docVersion}:${maskVersion}:${lutCacheVersion}:${prevMeta.rev}:${width}x${height}`;
        }
        sourceForGeo = preview;
      } else {
        const cached = geometryProxySourceRef.current;
        if (
          cached &&
          cached.docVersion === docVersion &&
          cached.width === width &&
          cached.height === height
        ) {
          sourceForGeo = cached.canvas;
        } else {
          const proxyCanvas = document.createElement("canvas");
          proxyCanvas.width = width;
          proxyCanvas.height = height;
          const pCtx = proxyCanvas.getContext("2d", { willReadFrequently: true })!;
          pCtx.imageSmoothingEnabled = true;
          pCtx.imageSmoothingQuality = "high";
          pCtx.drawImage(currentState.canvas, 0, 0, width, height);
          geometryProxySourceRef.current = {
            docVersion,
            canvas: proxyCanvas,
            width,
            height
          };
          sourceForGeo = proxyCanvas;
        }
      }

      if (!sourceForGeo) return;

      if (activeGeo) {
        const scaleX = sourceForGeo.width / Math.max(1, currentState.canvas.width);
        const scaleY = sourceForGeo.height / Math.max(1, currentState.canvas.height);
        const proxyQuad = dewarpEnabled && dewarpQuad ? scaleQuad(dewarpQuad, scaleX, scaleY) : null;
        const activeLens = hasLensDraft ? lensParams : undefined;
        const composed = composeGeometryHomography(sourceForGeo.width, sourceForGeo.height, {
          straightenDeg,
          verticalKeystone,
          horizontalKeystone,
          dewarpEnabled,
          dewarpQuad: proxyQuad,
          edgeFill,
          lens: activeLens
        });
        if (!composed.valid) {
          setGeometryError(composed.error ?? "Invalid perspective corners.");
          return;
        }
        setGeometryError(null);

        const isPureAffine = isAffineHomography(composed.srcToDst) && !activeLens;
        if (isPureAffine || typeof Worker === "undefined") {
          // Cancel any stale projective worker preview before painting synchronously
          geometryPreviewEpochRef.current += 1;
          pendingGeometryPreviewRef.current = null;
          const warpedPreview = warpPerspectiveCanvas(
            sourceForGeo,
            composed.dstToSrc,
            composed.outWidth,
            composed.outHeight,
            {
              srcToDst: composed.srcToDst,
              scratch: getGeometryPreviewScratch(),
              lens: activeLens
            }
          );
          drawGeometryResultToPreview(
            warpedPreview,
            currentState.canvas.width,
            currentState.canvas.height,
            true
          );
          return;
        }

        // Projective or optical lens preview: coalesce in single-flight geometry worker
        pendingGeometryPreviewRef.current = {
          sourceCanvas: sourceForGeo,
          sourceKey: geoSourceKey,
          dstToSrc: composed.dstToSrc,
          outWidth: composed.outWidth,
          outHeight: composed.outHeight,
          lens: activeLens,
          baseWidth: currentState.canvas.width,
          baseHeight: currentState.canvas.height,
          epoch: geometryPreviewEpochRef.current
        };
        void flushPendingGeometryPreview();
        return;
      }

      geometryPreviewEpochRef.current += 1;
      pendingGeometryPreviewRef.current = null;
      drawGeometryResultToPreview(
        sourceForGeo,
        currentState.canvas.width,
        currentState.canvas.height,
        false
      );
    });

    return () => {
      cancelPreviewFrame();
    };
  }, [
    adj,
    hasEditMask,
    editMaskVersion,
    editShowBefore,
    hasGeometryDraft,
    hasLensDraft,
    lensParams,
    geometryShowBefore,
    straightenDeg,
    verticalKeystone,
    horizontalKeystone,
    dewarpEnabled,
    dewarpQuad,
    edgeFill,
    workspace,
    showResult,
    fileName,
    docVersion,
    maskVersion,
    lutCacheVersion,
    redactRegions,
    redactStyle,
    redactStrength,
    overlayItems,
    cancelPreviewFrame,
    clearEditPreviewCanvas,
    drawGeometryResultToPreview,
    flushPendingGeometryPreview,
    getGeometryPreviewScratch
  ]);

  // Cancel any in-flight live export materialization whenever staged overlays change
  useEffect(() => {
    liveEditExportReqIdRef.current += 1;
  }, [overlayItems]);

  // Load persistent IndexedDB 3D LUT metadata library on startup (payloads hydrate on demand)
  useEffect(() => {
    let cancelled = false;
    void hydrateLutCache().then(list => {
      if (cancelled) return;
      setLutLibrary(list);
      setLutCacheVersion(v => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Lazily hydrate the active 3D LUT payload on demand whenever adj.lut?.id changes
  const activeLutId = adj.lut?.id ?? null;
  useEffect(() => {
    if (!activeLutId) return;
    if (getCachedLut3D(activeLutId)) return;
    let cancelled = false;
    void ensureLutHydrated(activeLutId).then(record => {
      if (cancelled || !record) return;
      setLutCacheVersion(v => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [activeLutId]);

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
      cutoutFullResScratchRef.current = null;
      cutoutLastPtRef.current = null;
      cutoutTransformDragRef.current = null;
      cutoutSnapGuidesRef.current = { x: false, y: false };
      cutoutTransformManualRef.current = false;
      resetCutoutHistory();
      setCutoutCanvasPresetId("original");
      setCutoutCanvasWidth(0);
      setCutoutCanvasHeight(0);
      setCutoutCanvasWidthDraft("");
      setCutoutCanvasHeightDraft("");
      setCutoutTransform({ ...DEFAULT_CUTOUT_TRANSFORM });
      setCutoutActive(false);
      setCutoutHasTouchup(false);
      if (overlayCanvas.current) {
        const octx = overlayCanvas.current.getContext("2d");
        octx?.clearRect(0, 0, overlayCanvas.current.width, overlayCanvas.current.height);
      }
      setCutoutShiftEdge(0);
      setCutoutDecontaminate(0);
      if (restoreBase) {
        const state = docStatesRef.current[docStateIdxRef.current];
        const base = imageCanvas.current;
        if (state?.canvas && base) {
          base.width = state.canvas.width;
          base.height = state.canvas.height;
          const ctx = base.getContext("2d", { willReadFrequently: true })!;
          ctx.clearRect(0, 0, base.width, base.height);
          ctx.drawImage(state.canvas, 0, 0);
          if (overlayCanvas.current) {
            overlayCanvas.current.width = state.canvas.width;
            overlayCanvas.current.height = state.canvas.height;
          }
          invalidateSourceImageCache();
        }
        if (!preserveResult) {
          beforeCanvasRef.current = null;
          setResultCanvas(null);
          setCompareRevision(0);
        }
      }
    },
    [disposeCutoutPreviewContext, invalidateSourceImageCache, resetCutoutHistory, setResultCanvas]
  );

  const renderCutoutPreview = useCallback(
    (featherVal: number, thresholdVal: number, shiftEdgeVal = 0, decontaminateVal = 0) => {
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
        cutoutBgSourceRef.current,
        shiftEdgeVal,
        decontaminateVal
      );
      if (!preview) return;

      const currentOpts = cutoutOptionsRef.current;
      const targetW =
        currentOpts.outputWidth && currentOpts.outputWidth > 0 ? Math.round(currentOpts.outputWidth) : srcCanvas.width;
      const targetH =
        currentOpts.outputHeight && currentOpts.outputHeight > 0 ? Math.round(currentOpts.outputHeight) : srcCanvas.height;

      if (base.width !== targetW || base.height !== targetH) {
        base.width = targetW;
        base.height = targetH;
      }
      if (overlayCanvas.current && (overlayCanvas.current.width !== targetW || overlayCanvas.current.height !== targetH)) {
        overlayCanvas.current.width = targetW;
        overlayCanvas.current.height = targetH;
      }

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
    },
    []
  );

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
      renderCutoutPreview(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
    },
    [cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate, renderCutoutPreview]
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

  const materializeFullResCutout = useCallback(
    (featherVal: number, thresholdVal: number, shiftEdgeVal = 0, decontaminateVal = 0): HTMLCanvasElement | null => {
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

      const refinedMatte = refineAlphaMatte(rawAlpha, w, h, thresholdVal, featherVal, touchupRgba, shiftEdgeVal);
      const currentOptions = cutoutOptionsRef.current;
      const outW =
        currentOptions.outputWidth && currentOptions.outputWidth > 0
          ? Math.round(currentOptions.outputWidth)
          : w;
      const outH =
        currentOptions.outputHeight && currentOptions.outputHeight > 0
          ? Math.round(currentOptions.outputHeight)
          : h;
      let backgroundRgba: Uint8ClampedArray | undefined;

      if (currentOptions.backdrop.mode === "blur") {
        const blurRadius = currentOptions.backdrop.blurRadius ?? 14;
        const cached = cutoutBlurCacheRef.current;
        if (cached && cached.source === srcRgba && cached.radius === blurRadius && cached.w === outW && cached.h === outH) {
          backgroundRgba = cached.rgba;
        } else {
          let blurInput = srcRgba;
          if (outW !== w || outH !== h) {
            const fitted = document.createElement("canvas");
            fitted.width = outW;
            fitted.height = outH;
            const fctx = fitted.getContext("2d", { willReadFrequently: true })!;
            const coverScale = Math.max(outW / Math.max(1, w), outH / Math.max(1, h));
            const drawW = w * coverScale;
            const drawH = h * coverScale;
            const dx = (outW - drawW) / 2;
            const dy = (outH - drawH) / 2;
            fctx.imageSmoothingEnabled = true;
            fctx.imageSmoothingQuality = "high";
            fctx.drawImage(srcCanvas, dx, dy, drawW, drawH);
            blurInput = new Uint8ClampedArray(fctx.getImageData(0, 0, outW, outH).data);
          }
          backgroundRgba = blurRgba(blurInput, outW, outH, blurRadius);
          cutoutBlurCacheRef.current = { source: srcRgba, radius: blurRadius, w: outW, h: outH, rgba: backgroundRgba };
        }
      } else if (currentOptions.backdrop.mode === "image" && cutoutBgSourceRef.current) {
        const bgSrc = cutoutBgSourceRef.current;
        const cached = cutoutBgScaledRef.current;
        if (cached && cached.source === bgSrc && cached.w === outW && cached.h === outH) {
          backgroundRgba = cached.rgba;
        } else {
          const scaled = document.createElement("canvas");
          scaled.width = outW;
          scaled.height = outH;
          const sctx = scaled.getContext("2d", { willReadFrequently: true })!;
          // Cover-fit uploaded background image to working canvas dimensions
          const scale = Math.max(outW / Math.max(1, bgSrc.width), outH / Math.max(1, bgSrc.height));
          const drawW = bgSrc.width * scale;
          const drawH = bgSrc.height * scale;
          const dx = (outW - drawW) / 2;
          const dy = (outH - drawH) / 2;
          sctx.imageSmoothingEnabled = true;
          sctx.imageSmoothingQuality = "high";
          sctx.drawImage(bgSrc, dx, dy, drawW, drawH);
          backgroundRgba = new Uint8ClampedArray(sctx.getImageData(0, 0, outW, outH).data);
          cutoutBgScaledRef.current = { source: bgSrc, w: outW, h: outH, rgba: backgroundRgba };
        }
      }

      const fgRgba =
        decontaminateVal > 0 ? decontaminateForegroundRgba(srcRgba, refinedMatte, w, h, decontaminateVal) : srcRgba;
      const scratchW = currentOptions.outputWidth ?? w;
      const scratchH = currentOptions.outputHeight ?? h;
      let fullResEntry = cutoutFullResScratchRef.current;
      if (!fullResEntry || fullResEntry.w !== scratchW || fullResEntry.h !== scratchH) {
        fullResEntry = { w: scratchW, h: scratchH, scratch: {} };
        cutoutFullResScratchRef.current = fullResEntry;
      }
      const fullResScratch = fullResEntry.scratch;
      const total = scratchW * scratchH;
      const maxDim = Math.max(scratchW, scratchH);
      const outlineActive = Boolean(
        currentOptions.outline &&
        currentOptions.outline.enabled &&
        currentOptions.outline.width > 0 &&
        currentOptions.outline.opacity > 0
      );
      const shadowActive = Boolean(
        currentOptions.shadow &&
        currentOptions.shadow.enabled &&
        currentOptions.shadow.opacity > 0
      );
      const transformActive = !isIdentityCutoutTransform(currentOptions.transform);
      const isCustomOut = scratchW !== w || scratchH !== h;

      if (outlineActive) {
        if (!fullResScratch.edtGrid) fullResScratch.edtGrid = new Float32Array(total);
        if (!fullResScratch.edtTmp) fullResScratch.edtTmp = new Float32Array(total);
        if (!fullResScratch.edtV) fullResScratch.edtV = new Int32Array(maxDim);
        if (!fullResScratch.edtZ) fullResScratch.edtZ = new Float32Array(maxDim + 1);
        if (!fullResScratch.outlineAlpha) fullResScratch.outlineAlpha = new Uint8ClampedArray(total);
      }
      if (shadowActive) {
        if (!fullResScratch.shadowAlpha) fullResScratch.shadowAlpha = new Uint8ClampedArray(total);
        if (!fullResScratch.blurTmp) fullResScratch.blurTmp = new Uint8ClampedArray(total);
        if (!fullResScratch.blurDst) fullResScratch.blurDst = new Uint8ClampedArray(total);
        if (outlineActive && !fullResScratch.silhouetteMatte) {
          fullResScratch.silhouetteMatte = new Uint8ClampedArray(total);
        }
      }
      if (transformActive || isCustomOut) {
        if (!fullResScratch.transformedRgba) fullResScratch.transformedRgba = new Uint8ClampedArray(total * 4);
        if (!fullResScratch.transformedMatte) fullResScratch.transformedMatte = new Uint8ClampedArray(total);
      }

      const composited = compositeCutoutResult(
        fgRgba,
        refinedMatte,
        w,
        h,
        {
          backdrop: { ...currentOptions.backdrop, backgroundRgba },
          shadow: currentOptions.shadow,
          transform: currentOptions.transform,
          outline: currentOptions.outline,
          trim: currentOptions.trim,
          outputWidth: currentOptions.outputWidth,
          outputHeight: currentOptions.outputHeight
        },
        fullResScratch
      );
      const finalW = composited.width;
      const finalH = composited.height;
      const imgData = new ImageData(new Uint8ClampedArray(composited.rgba), finalW, finalH);

      if (!cutoutPreviewCanvasRef.current || cutoutPreviewCanvasRef.current.width !== finalW || cutoutPreviewCanvasRef.current.height !== finalH) {
        const preview = document.createElement("canvas");
        preview.width = finalW;
        preview.height = finalH;
        cutoutPreviewCanvasRef.current = preview;
      }
      cutoutPreviewCanvasRef.current.getContext("2d", { willReadFrequently: true })!.putImageData(imgData, 0, 0);
      setResultCanvas(cutoutPreviewCanvasRef.current);
      cutoutFullResDirtyRef.current = false;
      return cutoutPreviewCanvasRef.current;
    }, [setResultCanvas]);

  // Live update Cutout compositor preview on backdrop, drop shadow, or edge refinement changes
  useEffect(() => {
    if (workspace !== "cutout" || !cutoutActive) return;
    cutoutFullResDirtyRef.current = true;
    if (cutoutRafRef.current !== null) {
      cancelAnimationFrame(cutoutRafRef.current);
      cutoutRafRef.current = null;
    }
    cutoutRafRef.current = requestAnimationFrame(() => {
      cutoutRafRef.current = null;
      renderCutoutPreview(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
      if (showResult) {
        const fullRes = materializeFullResCutout(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
        if (fullRes) {
          setResultCanvas(fullRes);
          setCompareRevision(r => r + 1);
        }
      }
    });
    return () => {
      if (cutoutRafRef.current !== null) {
        cancelAnimationFrame(cutoutRafRef.current);
        cutoutRafRef.current = null;
      }
    };
  }, [
    cutoutFeather,
    cutoutThreshold,
    cutoutShiftEdge,
    cutoutDecontaminate,
    cutoutBackdrop,
    cutoutSolidColor,
    cutoutGradientType,
    cutoutGradientStart,
    cutoutGradientEnd,
    cutoutGradientAngle,
    cutoutBlurRadius,
    cutoutBgVersion,
    cutoutShadowEnabled,
    cutoutShadowStyle,
    cutoutShadowBlur,
    cutoutShadowOpacity,
    cutoutShadowOffsetX,
    cutoutShadowOffsetY,
    cutoutShadowElevation,
    cutoutShadowSpread,
    cutoutShadowColor,
    cutoutTransform,
    cutoutOutline,
    cutoutTrim,
    cutoutCanvasPresetId,
    cutoutCanvasWidth,
    cutoutCanvasHeight,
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
      if (dt.items && dt.items.length > 0) return true;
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
      void extractDroppedFiles(e.dataTransfer).then(result => {
        handleDroppedFilesRef.current(result.files, {
          fromDirectory: result.fromDirectory,
          truncated: result.truncated
        });
      });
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
  }, [showMask, fileName, paintOverlay, cropMode, cropOverlayGuide, zoom]);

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
    const persister = activeBatchRecipePersisterRef.current;
    if (!persister) return;
    return attachActiveBatchRecipeFlushListeners(persister);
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
      cancelPendingAutosave(autosaveRefs);
      batchAbortRef.current?.abort();
      requestControllerRef.current?.dispose();
      requestControllerRef.current = null;
      maskWorkerRef.current?.terminate();
      pendingGeometryPreviewRef.current = null;
      geometryPreviewInFlightRef.current = false;
      geometryPreviewEpochRef.current += 1;
      geometryPreviewRecycleBufRef.current = null;
      geometryPreviewScratchRef.current = null;
      geometryWorkerSourceKeysRef.current = { preview: null, apply: null };
      geometryWorkerRef.current?.terminate();
      geometryWorkerRef.current = null;
      beforeCanvasRef.current = null;
      setResultCanvas(null);
      liveEditExportReqIdRef.current += 1;
      if (liveEditExportCanvasRef.current) {
        releaseCanvas(liveEditExportCanvasRef.current);
        liveEditExportCanvasRef.current = null;
      }
      if (editPreOverlayCanvasRef.current) {
        releaseCanvas(editPreOverlayCanvasRef.current);
        editPreOverlayCanvasRef.current = null;
      }
      editPreOverlayMetaRef.current = null;
      if (redactPreviewScratchRef.current) {
        releaseCanvas(redactPreviewScratchRef.current);
        redactPreviewScratchRef.current = null;
      }
      for (const asset of overlayAssetsRef.current.values()) {
        releaseCanvas(asset.proxyCanvas);
        URL.revokeObjectURL(asset.thumbUrl);
      }
      overlayAssetsRef.current.clear();
      if (lensBlurExportCacheRef.current) {
        releaseCanvas(lensBlurExportCacheRef.current.canvas);
        lensBlurExportCacheRef.current = null;
      }
      for (const item of batchItemsRef.current) {
        if (item.thumbnailUrl) URL.revokeObjectURL(item.thumbnailUrl);
        if (item.outputThumbnailUrl) URL.revokeObjectURL(item.outputThumbnailUrl);
      }
      if (batchRemoveUndoTimerRef.current !== null) {
        window.clearTimeout(batchRemoveUndoTimerRef.current);
        batchRemoveUndoTimerRef.current = null;
      }
      if (batchRemoveUndoRef.current) {
        for (const entry of batchRemoveUndoRef.current.entries) {
          if (entry.item.thumbnailUrl) URL.revokeObjectURL(entry.item.thumbnailUrl);
          if (entry.item.outputThumbnailUrl) URL.revokeObjectURL(entry.item.outputThumbnailUrl);
        }
        batchRemoveUndoRef.current = null;
      }
      if (collageClearUndoTimerRef.current !== null) {
        window.clearTimeout(collageClearUndoTimerRef.current);
        collageClearUndoTimerRef.current = null;
      }
      if (collageClearUndoRef.current) {
        releaseCollageUndoSnapshot(collageClearUndoRef.current);
        collageClearUndoRef.current = null;
      }
      for (const proxy of collageProxiesRef.current.values()) {
        releaseCanvas(proxy);
      }
      collageProxiesRef.current.clear();
      for (const item of collageItemsRef.current) {
        if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
      }
    };
  }, [disposeCutoutPreviewContext, disposePreviewContext]);

  useEffect(() => {
    if (!showResult || showExport || Boolean(pendingSwitch)) {
      setHoldingOriginal(false);
    }
  }, [showResult, showExport, pendingSwitch]);

  const hasLensBlurPreview =
    workspace === "enhance" &&
    enhanceMode === "lens_blur" &&
    !showResult &&
    Boolean(fileName) &&
    depthMapReady;

  const isLensBlurOverlayActive = hasLensBlurPreview && !lensBlurShowBefore;

  const openExportModal = useCallback(() => {
    if (workspace === "collage") {
      void handleOpenCollageExportRef.current();
      return;
    }
    if (hasLensBlurPreview && !lensBlurShowBefore) {
      void handleOpenLensBlurExportRef.current();
      return;
    }
    if (workspace === "cutout" && cutoutActive) {
      materializeFullResCutout(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
    }
    if (workspace === "edit" && !showResult && hasGeometryDraft && !geometryShowBefore && edgeFill === "ai-fill") {
      setMessage("AI Fill corner inpainting requires clicking Apply in Rotate & Perspective first; direct export leaves exposed corners transparent.");
    }
    if (workspace === "edit" && !showResult && !editShowBeforeRef.current && overlayItemsRef.current.length > 0) {
      const reqId = ++liveEditExportReqIdRef.current;
      void (async () => {
        try {
          const result = await materializeLiveEditExportCanvasRef.current(
            () => liveEditExportReqIdRef.current !== reqId
          );
          if (liveEditExportReqIdRef.current !== reqId) {
            if (result?.owned) releaseCanvas(result.canvas);
            return;
          }
          if (!result) return;
          setLiveEditExportCanvas(prev => {
            if (prev && prev !== result.canvas) releaseCanvas(prev);
            return result.canvas;
          });
          setShowExport(true);
        } catch (error) {
          if (liveEditExportReqIdRef.current !== reqId) return;
          setStatus("error");
          setMessage(error instanceof Error ? error.message : "Could not prepare full-resolution overlay export.");
        }
      })();
      return;
    }
    liveEditExportReqIdRef.current += 1;
    setLiveEditExportCanvas(prev => {
      if (prev) releaseCanvas(prev);
      return null;
    });
    setShowExport(true);
  }, [
    workspace,
    hasLensBlurPreview,
    lensBlurShowBefore,
    cutoutActive,
    materializeFullResCutout,
    cutoutFeather,
    cutoutThreshold,
    cutoutShiftEdge,
    cutoutDecontaminate,
    showResult,
    hasGeometryDraft,
    geometryShowBefore,
    edgeFill
  ]);

  useEffect(() => {
    const resetSpacePan = () => {
      setSpaceDown(false);
      panningRef.current = false;
      setIsPanning(false);
    };
    const resetViewportHoldState = () => {
      resetSpacePan();
      slidingRef.current = false;
      editSlidingRef.current = false;
      setHoldingOriginal(false);
      setAltDown(false);
      overlayActionsRef.current.commitPendingKey();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (pendingSwitch) return;
      if (e.key === "Alt") {
        setAltDown(true);
      }
      const activeEl = document.activeElement;
      if (e.key === "Escape") {
        if (showExport || showProjectsDrawer) return;
        if (pendingCardinalTransform) {
          e.preventDefault();
          setPendingCardinalTransform(null);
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
        if (confirmDeletePresetId) {
          e.preventDefault();
          setConfirmDeletePresetId(null);
          return;
        }
        if (showResult && !busy) {
          e.preventDefault();
          handleBackToEditorRef.current();
          return;
        }
        if (
          workspace === "restore" &&
          tool === "object" &&
          !busy &&
          !showResult &&
          (segmentPointsRef.current.length > 0 || segmentPreviewPatchRef.current || segmentHoverPreviewRef.current)
        ) {
          e.preventDefault();
          clearSegmentDraft();
          setStatus("ready");
          setMessage("Object selection cancelled.");
          return;
        }
        if (statusToast) {
          e.preventDefault();
          setStatusToast(null);
          return;
        }
        return;
      }
      if (isExportShortcut(e)) {
        if (Boolean(fileName) || showExport) {
          e.preventDefault();
        }
        if (
          canTriggerExportShortcut({
            hasImage: Boolean(fileName),
            workspace,
            busy: busy || batchRunning,
            showExport,
            showProjectsDrawer,
            textActive,
            pendingSwitch: Boolean(pendingSwitch || pendingCardinalTransform)
          })
        ) {
          openExportModal();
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
        const cropAction = resolveCropShortcut(e, singleKeyShortcutMode);
        if (cropAction === "swap-orientation") {
          e.preventDefault();
          swapCropOrientationRef.current();
          return;
        }
        if (cropAction === "cycle-guide-next") {
          e.preventDefault();
          cycleCropGuideRef.current(1);
          return;
        }
        if (cropAction === "cycle-guide-prev") {
          e.preventDefault();
          cycleCropGuideRef.current(-1);
          return;
        }
        if (cropAction === "toggle-guide") {
          e.preventDefault();
          toggleCropGuideRef.current();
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
      const inActiveOverlay =
        workspace === "edit" &&
        activeEditSection === "overlay" &&
        Boolean(fileName) &&
        !(busy || batchRunning || overlayApplying) &&
        !showExport &&
        !showProjectsDrawer &&
        !(showResult || showResultRef.current) &&
        !textActive &&
        Boolean(overlaySelectedIdRef.current);
      if (inActiveOverlay) {
        const overlayAction = resolveOverlayKeyboardAction(e, activeEl);
        if (overlayAction) {
          e.preventDefault();
          if (overlayAction.type === "nudge") {
            overlayKeyActionsRef.current.nudge(overlayAction.dx, overlayAction.dy);
          } else if (overlayAction.type === "scale") {
            overlayKeyActionsRef.current.scaleByDelta(overlayAction.deltaPercent);
          } else if (overlayAction.type === "delete") {
            overlayKeyActionsRef.current.removeSelected();
          }
          return;
        }
      }
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isEditableTarget(activeEl) &&
        !(busy || batchRunning) &&
        !showExport &&
        !showProjectsDrawer &&
        !(showResult || showResultRef.current) &&
        workspace === "edit" &&
        Boolean(fileName)
      ) {
        if (activeEditSection === "overlay" && overlaySelectedIdRef.current && !overlayApplying) {
          e.preventDefault();
          overlayActionsRef.current.deleteOverlay();
          return;
        }
        if (activeEditSection === "annotate" && annotateSelectedIdRef.current) {
          e.preventDefault();
          annotateRedactActionsRef.current.deleteAnnotation();
          return;
        }
        if (activeEditSection === "redact" && redactSelectedIdRef.current) {
          e.preventDefault();
          annotateRedactActionsRef.current.deleteRedaction();
          return;
        }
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
        const isColorStage = workspace === "edit" && activeEditSection === "color" && !resultOpen && Boolean(fileName);
        const isOverlayStage = workspace === "edit" && activeEditSection === "overlay" && !resultOpen && Boolean(fileName);
        const isAnnotateStage = workspace === "edit" && activeEditSection === "annotate" && !resultOpen && Boolean(fileName);
        const isRedactStage = workspace === "edit" && activeEditSection === "redact" && !resultOpen && Boolean(fileName);
        const hasOverlayDrafts = overlayItemsRef.current.length > 0;
        const hasAnnotateDrafts = annotateItemsRef.current.length > 0;
        const hasRedactDrafts = redactRegionsRef.current.length > 0;
        const hasEditMaskNow = hasEditMask || Boolean(editMaskBoundsRef.current);
        const editMaskCount = isColorStage ? editMaskCommandsRef.current.length : 0;
        const editMaskIdx = isColorStage ? editMaskCommandIdxRef.current : 0;
        const action = resolveUndoRedoAction(direction, {
          workspace,
          tool,
          busy: busy || batchRunning || overlayApplying,
          showExport,
          showResult: resultOpen,
          commandIdx: commandIdxRef.current,
          commandCount: commandsRef.current.length,
          cutoutActive,
          cutoutCommandIdx: cutoutCommandIdxRef.current,
          cutoutCommandCount: cutoutCommandsRef.current.length,
          editMaskActive: isColorStage && editMaskTool !== null,
          editMaskCommandIdx: editMaskIdx,
          editMaskCommandCount: editMaskCount,
          editMaskHasMask: hasEditMaskNow,
          overlayActive: isOverlayStage,
          overlayHistoryIdx: overlayHistoryIdxRef.current,
          overlayHistoryCount: overlayHistoryRef.current.length,
          overlayHasDrafts: hasOverlayDrafts,
          annotateActive: isAnnotateStage,
          annotateHistoryIdx: annotateHistoryIdxRef.current,
          annotateHistoryCount: annotateHistoryRef.current.length,
          annotateHasDrafts: hasAnnotateDrafts,
          redactActive: isRedactStage,
          redactHistoryIdx: redactHistoryIdxRef.current,
          redactHistoryCount: redactHistoryRef.current.length,
          redactHasDrafts: hasRedactDrafts,
          docStateIdx: docStateIdxRef.current,
          docStateCount: docStatesRef.current.length,
          altKey: e.altKey
        });
        if (action !== "none") {
          e.preventDefault();
          if (action === "undo-mask") undo();
          else if (action === "redo-mask") redo();
          else if (action === "undo-edit-mask") undoEditMaskRef.current();
          else if (action === "redo-edit-mask") redoEditMaskRef.current();
          else if (action === "undo-cutout") undoCutoutTouchup();
          else if (action === "redo-cutout") redoCutoutTouchup();
          else if (action === "undo-overlay") overlayActionsRef.current.undoOverlay();
          else if (action === "redo-overlay") overlayActionsRef.current.redoOverlay();
          else if (action === "undo-annotate") annotateRedactActionsRef.current.undoAnnotate();
          else if (action === "redo-annotate") annotateRedactActionsRef.current.redoAnnotate();
          else if (action === "undo-redact") annotateRedactActionsRef.current.undoRedact();
          else if (action === "redo-redact") annotateRedactActionsRef.current.redoRedact();
          else if (action === "undo-edit") undoEdit();
          else if (action === "redo-edit") redoEdit();
        } else if (
          workspace === "edit" &&
          !e.altKey &&
          direction === "undo" &&
          !(busy || batchRunning || overlayApplying) &&
          !showExport &&
          !resultOpen &&
          (hasEditMaskNow || (isColorStage && (editMaskTool !== null || editMaskCount > 0))) &&
          !(isOverlayStage || isAnnotateStage || isRedactStage) &&
          docStateIdxRef.current > 0
        ) {
          e.preventDefault();
          setMessage("No more local mask steps to undo. Clear the local mask before undoing document edits.");
        } else if (
          workspace === "edit" &&
          !e.altKey &&
          direction === "undo" &&
          !(busy || batchRunning || overlayApplying) &&
          !showExport &&
          !resultOpen &&
          (hasOverlayDrafts || hasAnnotateDrafts || hasRedactDrafts) &&
          docStateIdxRef.current > 0
        ) {
          e.preventDefault();
          setMessage("No more stage steps to undo. Apply or cancel Overlay/Annotate/Redact drafts before undoing document edits.");
        } else if (
          workspace === "restore" &&
          !isRetouchEditorTool(tool) &&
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
      } else if (resolveHelpShortcut(e, singleKeyShortcutMode)) {
        e.preventDefault();
        setShowShortcuts(s => !s);
      } else if (e.key === "Escape") {
        if (retouchActiveRef.current) {
          cancelAccidentalStrokeRef.current();
          setMessage("Cancelled active retouch stroke.");
        }
        setEyedropperTarget(null);
        setPresetEditorMode(null);
      } else if (!showExport && !showProjectsDrawer && workspace !== "batch" && !textActive) {
        if (
          Boolean(fileName) &&
          !busy &&
          ((workspace === "edit" && !showResult) || hasLensBlurPreview || showResult) &&
          resolveBeforeAfterShortcut(e, singleKeyShortcutMode)
        ) {
          e.preventDefault();
          if (e.repeat) return;
          if (showResult) {
            setHoldingOriginal(v => !v);
          } else if (hasLensBlurPreview) {
            setLensBlurShowBefore(v => !v);
          } else {
            setEditCompareMode(prev => {
              if (prev !== "before") {
                preBeforeEditCompareRef.current = prev;
              }
              return toggleBeforeEditCompareMode(prev, preBeforeEditCompareRef.current);
            });
          }
          return;
        }
        if (workspace === "edit" && Boolean(fileName) && !busy && !showResult) {
          const editCompareAction = resolveEditCompareShortcut(e, singleKeyShortcutMode);
          if (editCompareAction) {
            e.preventDefault();
            if (e.repeat) return;
            if (editCompareAction === "toggle-live") {
              setEditCompareMode(prev => {
                const next = toggleLiveEditCompareMode(prev, lastLiveEditCompareRef.current);
                if (next === "split" || next === "side") {
                  lastLiveEditCompareRef.current = next;
                  preBeforeEditCompareRef.current = next;
                } else if (next === "off") {
                  preBeforeEditCompareRef.current = "off";
                }
                return next;
              });
            } else {
              setEditCompareMode(prev => {
                const next = cycleLiveEditCompareLayout(prev);
                lastLiveEditCompareRef.current = next;
                preBeforeEditCompareRef.current = next;
                return next;
              });
            }
            return;
          }
        }
        if (workspace === "restore" && Boolean(fileName) && !busy && !showResult) {
          const nextTool = resolveToolShortcut(e, singleKeyShortcutMode);
          if (nextTool) {
            e.preventDefault();
            if (nextTool !== "object" && (segmentPointsRef.current.length > 0 || segmentPreviewPatchRef.current || segmentHoverPreviewRef.current)) {
              clearSegmentDraft();
            }
            if (nextTool !== "dustScratch" && (dustPreMaskRef.current || dustPreviewPatchRef.current)) {
              clearDustDraft(true);
            }
            setTool(nextTool);
            setPickingRetouchSource(false);
            if (nextTool === "dustScratch") {
              clearActiveSeed();
              setDustScopeToMask(false);
              scheduleDustPreview({
                polarity: dustPolarity,
                sensitivity: dustSensitivity,
                maxSize: dustMaxSize,
                scratchBoost: dustScratchBoost,
                mode: selectionMode,
                scopeToMask: false
              });
            } else {
              clearActiveSeed();
            }
            return;
          }
          const brushDir = resolveBrushShortcut(e, singleKeyShortcutMode);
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
            } else if (isTonalBrushTool(tool)) {
              const activeTonal = tool;
              setTonalSettings(prev => ({
                ...prev,
                [activeTonal]: {
                  ...prev[activeTonal],
                  brush: adjustBrushSize(prev[activeTonal].brush, brushDir)
                }
              }));
            } else {
              setBrush(b => adjustBrushSize(b, brushDir));
            }
            return;
          }
        } else if (workspace === "cutout" && cutoutActive && Boolean(fileName) && !busy && !showResult) {
          const brushDir = resolveBrushShortcut(e, singleKeyShortcutMode);
          if (brushDir !== null) {
            e.preventDefault();
            setCutoutBrushSize(b =>
              adjustBrushSize(b, brushDir, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)
            );
            return;
          }
        }
        if (Boolean(fileName)) {
          const zoomAction = resolveZoomShortcut(e, singleKeyShortcutMode);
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
      } else if (e.key === "Alt") {
        setAltDown(false);
      } else if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "+" ||
        e.key === "=" ||
        e.key === "-"
      ) {
        overlayActionsRef.current.commitPendingKey();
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
    overlayApplying,
    fileName,
    textActive,
    showExport,
    pendingCardinalTransform,
    pendingSwitch,
    showProjectsDrawer,
    showShortcuts,
    singleKeyShortcutMode,
    cropMode,
    cropRect,
    workspace,
    activeEditSection,
    editMaskTool,
    hasEditMask,
    cutoutActive,
    hasLensBlurPreview,
    showResult,
    eyedropperTarget,
    presetEditorMode,
    confirmDeletePresetId,
    compareLayout,
    tool,
    pickingRetouchSource,
    clearActiveSeed,
    clearSegmentDraft,
    clearDustDraft,
    dustPolarity,
    dustSensitivity,
    dustMaxSize,
    dustScratchBoost,
    selectionMode,
    openExportModal,
    statusToast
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
        if (workspace === "edit" && activeEditSection === "overlay" && fileName && !showResult) {
          void addOverlayFilesRef.current([file]);
        } else {
          openImageRef.current(file);
        }
        return;
      }
      const imageUrl = extractImageUrlFromClipboardEvent(e);
      if (imageUrl) {
        e.preventDefault();
        void openImageUrlRef.current(imageUrl);
        return;
      }
      if (
        e.clipboardData &&
        (e.clipboardData.items?.length || e.clipboardData.files?.length || e.clipboardData.types?.length)
      ) {
        setStatus("error");
        setMessage("No image found on the clipboard.");
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [busy, textActive, showExport, workspace, activeEditSection, fileName, showResult]);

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
    mq.addEventListener("change", syncPointer);
    return () => mq.removeEventListener("change", syncPointer);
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
        editSlidingRef.current = false;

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

  function openImage(
    file?: File,
    bypassDraftGuard = false,
    targetTab?: WorkspaceTab,
    importOptions?: ImageImportOptions
  ): boolean {
    if (!file) return false;
    setUrlError(null);
    setPendingOversizedImage(null);
    if (isKromaArchiveFile(file)) {
      void importKromaArchive(file);
      return false;
    }
    const importKind = classifyImageFile(file);
    if (!importKind) {
      setStatus("error");
      setMessage(
        getUnsupportedFormatGuidance(file) ??
          "Please choose a supported image file or .kroma project archive."
      );
      return false;
    }
    const resolvedMime = resolveImageMimeType(file);
    const formatLabel = resolveImageFormatLabel(file);
    if (!bypassDraftGuard && activeDrafts.length > 0) {
      setShowProjectsDrawer(false);
      setPendingOpenGuard({ kind: "openImage", file, label: file.name, targetTab });
      return false;
    }
    setPendingOpenGuard(null);

    // Open format-adaptive Import Options modal for single-image RAW, TIFF, and SVG imports
    if (importKind !== "native" && !importOptions) {
      setPendingImportModal({ file, kind: importKind });
      return false;
    }

    setPendingImportModal(null);
    importDecodeAbortRef.current?.abort();
    const abortController = new AbortController();
    importDecodeAbortRef.current = abortController;

    if (importKind !== "native") {
      setStatus("loading");
      setMessage(`Decoding ${file.name} locally…`);
    }

    void decodeImageFile(file, {
      ...importOptions,
      maxPixels: MAX_SOURCE_PIXELS,
      signal: abortController.signal
    })
      .then(async decoded => {
        if (abortController.signal.aborted) {
          decoded.canvas.width = 0;
          decoded.canvas.height = 0;
          return;
        }

        // Flush pending autosave for the currently open project before replacing the canvas
        await flushActiveSession();
        if (abortController.signal.aborted) {
          decoded.canvas.width = 0;
          decoded.canvas.height = 0;
          return;
        }

        docIdRef.current += 1;
        setInferenceError(null);
        cancelEpochRef.current += 1;
        requestControllerRef.current?.cancel("Opened a new image.");
        disposePreviewContext();
        disposeCutoutPreviewContext();
        beforeCanvasRef.current = null;
        setResultCanvas(null);
        setCompareRevision(0);

        const docCanvas = decoded.canvas;

        const projectId = generateProjectId();
        deletedActiveProjectRef.current = false;
        setSourceMetadata(null);
        closeMetadataInspector(false);
        docRef.current = {
          id: projectId,
          original: {
            fileName: file.name,
            blob: file,
            width: docCanvas.width,
            height: docCanvas.height,
            format: resolvedMime
          },
          working: { width: docCanvas.width, height: docCanvas.height },
          operations: [],
          mask: { commands: [] }
        };
        setActiveProjectId(projectId);

        const loadDocId = docIdRef.current;
        void extractImageMetadata(file, resolvedMime)
          .then(extracted => {
            if (docIdRef.current !== loadDocId) return;
            const compacted = extracted ? compactMetadataForPersistence(extracted) : null;
            if (docRef.current && docRef.current.id === projectId) {
              docRef.current.original.metadata = compacted ?? undefined;
            }
            setSourceMetadata(compacted);
            if (compacted) {
              scheduleAutosave();
            }
          })
          .catch(() => {
            if (docIdRef.current !== loadDocId) return;
            setSourceMetadata(null);
          });

        const sizeStr =
          file.size >= 1048576
            ? `${(file.size / 1048576).toFixed(2)} MB`
            : `${Math.round(file.size / 1024)} KB`;
        const infoStr = `${formatLabel} · ${sizeStr} · ${docCanvas.width}×${docCanvas.height}`;
        imgInfoRef.current = infoStr;
        setImgInfo(infoStr);
        setExpandLeft(0);
        setExpandRight(0);
        setExpandTop(0);
        setExpandBottom(0);
        setTextActive(false);
        setUpscaleCustomEnabled(false);
        setUpscaleCustomWidthDraft("");
        setAdj(DEFAULT_ADJUSTMENTS);
        setStraightenDeg(0);
        setStraightenDraft("0");
        showResultRef.current = false;
        setShowResult(false);
        setComparisonSource(null);
        setSnapshotCompare(null);
        snapshotBeforeCanvasRef.current = null;
        snapshotAfterCanvasRef.current = null;
        snapshotsRef.current = [];
        setSnapshots([]);
        setSnapshotsOpen(false);
        setDiscardedBranchTip(null);
        invalidateHistoryNav(historyNavRef.current);
        docStatesRef.current = [];
        docStateIdxRef.current = -1;
        pushDocumentState(docCanvas);
        setFileName(file.name);
        setStatus("ready");
        setMessage("Image loaded.", { showToast: false });
      })
      .catch(err => {
        if (abortController.signal.aborted || isAbortError(err)) return;
        if (err instanceof OversizedImageError) {
          const fitted = computeFitDimensions(
            err.sourceWidth,
            err.sourceHeight,
            MAX_SOURCE_PIXELS
          );
          setPendingOversizedImage({
            file,
            width: err.sourceWidth,
            height: err.sourceHeight,
            targetWidth: fitted.width,
            targetHeight: fitted.height,
            importOptions
          });
          setStatus("error");
          setMessage(
            `Image (${err.sourceWidth.toLocaleString()} × ${err.sourceHeight.toLocaleString()}) exceeds the ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit. Click Resize and Open to downscale to ${fitted.width.toLocaleString()} × ${fitted.height.toLocaleString()}.`
          );
          return;
        }
        setStatus("error");
        setMessage(
          getUnsupportedFormatGuidance(file) ??
            (err instanceof Error && err.message ? err.message : "Could not decode this image.")
        );
      });
    return true;
  }

  async function handleResizeAndOpenOversized() {
    if (!pendingOversizedImage || resizingOversized || busy) return;
    const pending = pendingOversizedImage;
    const startDocId = docIdRef.current;
    setResizingOversized(true);
    setStatus("loading");
    setMessage(
      `Resizing ${pending.file.name} to ${pending.targetWidth.toLocaleString()} × ${pending.targetHeight.toLocaleString()}…`
    );

    try {
      const decoded = await decodeImageFile(pending.file, {
        ...pending.importOptions,
        maxPixels: MAX_RESIZE_DECODE_PIXELS,
        maxDim: Math.max(pending.targetWidth, pending.targetHeight)
      });

      if (docIdRef.current !== startDocId) {
        decoded.canvas.width = 0;
        decoded.canvas.height = 0;
        return;
      }

      const offscreen = document.createElement("canvas");
      offscreen.width = pending.targetWidth;
      offscreen.height = pending.targetHeight;
      const ctx = offscreen.getContext("2d");
      if (!ctx) {
        decoded.canvas.width = 0;
        decoded.canvas.height = 0;
        throw new Error("Could not allocate an offscreen canvas to resize this image.");
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(decoded.canvas, 0, 0, pending.targetWidth, pending.targetHeight);
      decoded.canvas.width = 0;
      decoded.canvas.height = 0;

      const sourceMime = resolveImageMimeType(pending.file);
      const outputMime =
        sourceMime === "image/jpeg" || sourceMime === "image/webp" ? sourceMime : "image/png";
      const blob = await new Promise<Blob | null>(resolve => {
        offscreen.toBlob(resolve, outputMime, outputMime === "image/png" ? undefined : 0.95);
      });
      offscreen.width = 0;
      offscreen.height = 0;
      if (!blob) {
        throw new Error("Could not encode resized image.");
      }
      if (docIdRef.current !== startDocId) return;

      const resizedFile = new File([blob], pending.file.name, {
        type: outputMime,
        lastModified: pending.file.lastModified
      });
      setPendingOversizedImage(null);
      openImage(resizedFile, true);
    } catch (err) {
      if (docIdRef.current === startDocId) {
        setStatus("error");
        setMessage(
          err instanceof OversizedImageError
            ? `${err.message} Try resizing it externally before opening.`
            : "Could not resize this image in the browser. Try resizing it externally before opening."
        );
      }
    } finally {
      setResizingOversized(false);
    }
  }

  async function handleOpenImageUrl(rawUrl: string) {
    const trimmed = rawUrl.trim();
    if (!trimmed || busy || loadingSampleId || loadingUrl) return;
    const startDocId = docIdRef.current;
    setLoadingUrl(true);
    setUrlError(null);
    setStatus("loading");
    setMessage("Fetching image from URL…");
    try {
      const fetchedFile = await fetchImageFromUrl(trimmed);
      if (docIdRef.current !== startDocId) return;
      openImageRef.current(fetchedFile);
    } catch (error) {
      if (docIdRef.current !== startDocId) return;
      const errorMessage = getClipboardErrorMessage(
        error,
        "Could not load image from URL. Copy or save the image directly instead."
      );
      setStatus("error");
      setMessage(errorMessage);
      setUrlError(errorMessage);
    } finally {
      setLoadingUrl(false);
    }
  }

  async function handleOpenSample(sample: SampleImage) {
    if (busy || loadingSampleId || loadingUrl) return;
    const startDocId = docIdRef.current;
    setUrlError(null);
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
      activeCanvas: HTMLCanvasElement;
      checkpoint: HTMLCanvasElement | null;
      result: HTMLCanvasElement | null;
    },
    successMessage: string
  ) {
    docIdRef.current += 1;
    cancelEpochRef.current += 1;
    invalidateHistoryNav(historyNavRef.current);
    requestControllerRef.current?.cancel("Loaded saved project.");
    disposePreviewContext();
    beforeCanvasRef.current = null;
    setResultCanvas(null);
    setCompareRevision(0);
    showResultRef.current = false;
    setShowResult(false);

    const { states: restoredStates, activeIdx: clampedStateIdx } = buildLazyDocEditStates(
      session,
      decoded.activeCanvas
    );
    const activeState = restoredStates[clampedStateIdx];

    docStatesRef.current = restoredStates;
    docStateIdxRef.current = clampedStateIdx;
    deletedActiveProjectRef.current = false;
    const restoredSnapshots = Array.isArray(session.snapshots) ? [...session.snapshots] : [];
    snapshotsRef.current = restoredSnapshots;
    setSnapshots(restoredSnapshots);
    setSnapshotCompare(null);
    snapshotBeforeCanvasRef.current = null;
    snapshotAfterCanvasRef.current = null;
    setDiscardedBranchTip(null);
    docRef.current = {
      id: session.id,
      original: {
        fileName: session.document.original.fileName,
        blob: session.editStates[0].imageBlob,
        width: session.document.original.width,
        height: session.document.original.height,
        format: session.document.original.format,
        metadata: session.document.original.metadata
      },
      working: { ...session.document.working },
      operations: [...session.document.operations],
      mask: { commands: [...session.document.mask.commands] }
    };
    setSourceMetadata(session.document.original.metadata ?? null);
    closeMetadataInspector(false);
    setActiveProjectId(session.id);

    loadWorkingCanvas(decoded.activeCanvas, activeState.crop);

    setCheckpointMask(
      decoded.checkpoint,
      decoded.checkpoint ? session.document.mask.checkpointBlob : undefined
    );
    checkpointBoundsRef.current = decoded.checkpoint
      ? scanMaskBoundsFromCanvas(
          decoded.checkpoint.getContext("2d", { willReadFrequently: true })!,
          decoded.checkpoint.width,
          decoded.checkpoint.height
        )
      : null;
    commandsRef.current = session.document.mask.commands.slice(0, MAX_COMMANDS);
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
    setStraightenDraft("0");

    setExpandLeft(0);
    setExpandRight(0);
    setExpandTop(0);
    setExpandBottom(0);
    setTextActive(false);
    setUpscaleCustomEnabled(false);
    setUpscaleCustomWidthDraft("");

    if (decoded.result && session.result) {
      setResultCanvas(decoded.result, session.result.blob);
      if (session.result.showResult && imageCanvas.current) {
        beforeCanvasRef.current = imageCanvas.current;
        setCompareRevision(r => r + 1);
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

  async function openSavedProject(
    id: string,
    bypassDraftGuard = false,
    targetSnapshotId?: string
  ) {
    if (busy || projectBusyId || importingArchive) return;
    if (id === docRef.current?.id) {
      setShowProjectsDrawer(false);
      if (targetSnapshotId) {
        void handleRestoreSnapshot(targetSnapshotId);
      }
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
      const { activeCanvas, checkpoint, result } = await decodeActiveSessionBlobs(
        session,
        blobToCanvas,
        MAX_SOURCE_PIXELS
      );
      await restorePersistedSession(
        session,
        { activeCanvas, checkpoint, result },
        `Opened project ${session.document.original.fileName}.`
      );
      setShowProjectsDrawer(false);
      if (targetSnapshotId) {
        await handleRestoreSnapshot(targetSnapshotId);
      }
    } catch (err) {
      setStatus("error");
      setMessage(
        err instanceof ImagePixelLimitError
          ? err.message
          : "Could not open saved project; its stored image data may be corrupted."
      );
    } finally {
      setProjectBusyId(null);
    }
  }

  function discardActiveDrafts() {
    if (!isDefaultAdj(adj)) {
      cancelPreviewFrame();
      clearEditPreviewCanvas();
      setAdj(DEFAULT_ADJUSTMENTS);
      selectEditCompareMode("off");
      setEyedropperTarget(null);
    }
    if (hasEditMask) {
      clearEditMask();
    }
    if (cropMode || cropRect) {
      cancelCrop();
    }
    if (hasGeometryDraft || dewarpEnabled || horizonMode) {
      resetGeometryDraft(false);
    }
    if (textActive) {
      setTextActive(false);
    }
    if (annotateItemsRef.current.length > 0) {
      resetAnnotateStage();
    }
    if (redactRegionsRef.current.length > 0) {
      resetRedactStage();
    }
    if (expandLeft + expandRight + expandTop + expandBottom > 0) {
      outpaintDragRef.current = null;
      setOutpaintDraftBorders(null);
      setOutpaintDragMode("idle");
      setOutpaintClamped(false);
      setExpandLeft(0);
      setExpandRight(0);
      setExpandTop(0);
      setExpandBottom(0);
      const committed = docStatesRef.current[docStateIdxRef.current];
      if (committed?.canvas) {
        loadWorkingCanvas(committed.canvas, committed.crop);
      }
    }
    if (cutoutActive) {
      clearCutoutState(true);
    }
    if (depthMapReady) {
      clearLensBlurDraft();
    }
  }

  function commitActiveDrafts() {
    const pendingAnnotations = [...annotateItemsRef.current];
    const pendingRedactions = [...redactRegionsRef.current];
    if (cutoutActive) {
      useResultAsInput();
    }
    if (!isDefaultAdj(adj)) {
      flushEditMaskFullResRef.current();
      const state = docStatesRef.current[docStateIdxRef.current];
      if (state?.canvas) {
        cancelPreviewFrame();
        clearEditPreviewCanvas();
        const mask = hasEditMask && editMaskBoundsRef.current ? editMaskCanvasRef.current : null;
        const out = applyCanvasAdjustments(state.canvas, adj, mask);
        pushDocumentState(out, { id: String(Date.now()), kind: "enhance", label: "Color/Tone adjustments", scale: 1 });
        setAdj(DEFAULT_ADJUSTMENTS);
        selectEditCompareMode("off");
        setEyedropperTarget(null);
      }
    }
    if (cropMode && cropRect && cropRect.w >= MIN_CROP_SIZE && cropRect.h >= MIN_CROP_SIZE) {
      applyCrop();
    } else if (cropMode || cropRect) {
      cancelCrop();
    }
    if (hasGeometryDraft) {
      void applyGeometry();
    }
    if (textActive && textInput.trim().length > 0) {
      applyText();
    } else if (textActive) {
      setTextActive(false);
    }
    if (pendingRedactions.some(r => r.active)) {
      redactRegionsRef.current = pendingRedactions;
      applyRedactions();
    } else if (pendingRedactions.length > 0) {
      resetRedactStage();
    }
    if (pendingAnnotations.length > 0) {
      annotateItemsRef.current = pendingAnnotations;
      applyAnnotations();
    }
    if (expandLeft + expandRight + expandTop + expandBottom > 0) {
      setExpandLeft(0);
      setExpandRight(0);
      setExpandTop(0);
      setExpandBottom(0);
    }
  }

  function applyWorkspaceHandoffTarget(targetTab: WorkspaceTab) {
    if (targetTab === "enhance") {
      setEnhanceMode(prev => (getUpscaleScale(prev) ? prev : "span2x"));
    }
    switchWorkspace(targetTab, { skipDraftCleanup: true });
  }

  async function handleConfirmPendingOpenGuard(mode: "commit" | "discard") {
    const target = pendingOpenGuard;
    if (!target) return;
    setPendingOpenGuard(null);
    if (mode === "commit") {
      if (depthMapReady) {
        const committed = await commitLensBlurDraft();
        if (!committed) return;
      }
      commitActiveDrafts();
    } else {
      discardActiveDrafts();
    }
    if (target.kind === "openImage") {
      openImage(target.file, true);
      if (target.targetTab) {
        applyWorkspaceHandoffTarget(target.targetTab);
      }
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
        cancelPendingAutosave(autosaveRefs);
        deletedActiveProjectRef.current = true;
        setActiveProjectId(null);
        setSaveStatus("paused");
      }
      const deleted = await deleteSessionById(id);
      await refreshProjectLibrary();
      if (deleted && existingRecord) {
        setDeletedProjectUndo({ record: existingRecord, wasActive });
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

  function handleDismissDeleteUndo() {
    setDeletedProjectUndo(null);
  }

  async function handleUndoDeleteProject() {
    const pending = deletedProjectUndo;
    if (!pending) return;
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
      const session = await resolveSessionForExport({
        id,
        activeDocId: docRef.current?.id,
        flushActive: flushActiveSession,
        buildActive: () => buildActivePersistedSession(),
        loadInactive: loadSessionById
      });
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
    await exportProjectArchiveById(docRef.current.id);
  }

  async function importKromaArchive(file?: File) {
    if (!file || importingArchive) return;
    setImportingArchive(true);
    try {
      // Validate headers/pixel budgets in deserializeProjectArchive and decode only
      // the active edit state plus auxiliary blobs concurrently BEFORE touching the active project.
      const session = await deserializeProjectArchive(file, MAX_SOURCE_PIXELS);
      const { activeCanvas, checkpoint, result, thumbnailBlob } = await decodeActiveArchiveBlobs(
        session,
        {
          decodeBlob: blobToCanvas,
          encodeThumbnail: createThumbnailBlob,
          maxPixels: MAX_SOURCE_PIXELS,
          maxTotalPixels: MAX_ARCHIVE_TOTAL_PIXELS
        }
      );

      // Now safe to flush the current project and switch to the imported project
      await flushActiveSession();

      session.thumbnailBlob = thumbnailBlob;

      await restorePersistedSession(
        session,
        { activeCanvas, checkpoint, result },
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
      cancelPendingAutosave(autosaveRefs);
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

  function getActiveStudioCanvas(): HTMLCanvasElement | null {
    if (workspace === "cutout" && cutoutActive) {
      return materializeFullResCutout(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
    }
    const target = resolveComparisonExportTarget({
      showResult,
      comparisonSource,
      snapshotAfterTarget: snapshotCompare?.afterTarget ?? null,
      hasResultCanvas: Boolean(resultCanvasRef.current),
      hasSnapshotAfterCanvas: Boolean(snapshotAfterCanvasRef.current)
    });
    if (target === "result") {
      return resultCanvasRef.current;
    }
    if (target === "snapshot-after") {
      return snapshotAfterCanvasRef.current;
    }
    if (hasLiveEditOutput) {
      return buildLiveEditExportCanvas();
    }
    return imageCanvas.current;
  }

  async function getActiveStudioCanvasAsync(
    lensBlurStatusMessage?: string
  ): Promise<MaterializedEditExportResult | null> {
    if (hasLensBlurPreview && !lensBlurShowBefore) {
      const targetCanvas = await materializeFullResLensBlur(lensBlurStatusMessage);
      return targetCanvas ? { canvas: targetCanvas, owned: false } : null;
    }
    if (workspace === "edit" && !showResult && !editShowBeforeRef.current && overlayItemsRef.current.length > 0) {
      return materializeLiveEditExportCanvasRef.current();
    }
    const targetCanvas = getActiveStudioCanvas();
    if (!targetCanvas) return null;
    const base = docStatesRef.current[docStateIdxRef.current]?.canvas;
    const owned =
      targetCanvas !== base &&
      targetCanvas !== imageCanvas.current &&
      targetCanvas !== resultCanvasRef.current &&
      targetCanvas !== snapshotAfterCanvasRef.current &&
      targetCanvas !== cutoutPreviewCanvasRef.current;
    return { canvas: targetCanvas, owned };
  }

  async function copyActiveImage(sourceLabel?: string) {
    if (busy || !fileName) return;
    let materialized: MaterializedEditExportResult | null = null;
    try {
      materialized = await getActiveStudioCanvasAsync(
        "Rendering full-resolution Lens Blur for clipboard…"
      );
      if (!materialized) return;
      await writeCanvasToClipboard(materialized.canvas);
      setStatus("ready");
      setMessage(sourceLabel ? `${sourceLabel} copied to clipboard as PNG.` : "Copied image to clipboard as PNG.");
      if (copyConfirmTimerRef.current !== null) {
        window.clearTimeout(copyConfirmTimerRef.current);
      }
      setCopyConfirmed(true);
      copyConfirmTimerRef.current = window.setTimeout(() => {
        copyConfirmTimerRef.current = null;
        setCopyConfirmed(false);
      }, 1500);
    } catch (error) {
      setStatus("error");
      setMessage(getClipboardErrorMessage(error, "Could not copy image to clipboard. Use Export to save a file."));
    } finally {
      if (materialized?.owned) {
        releaseCanvas(materialized.canvas);
      }
    }
  }

  async function handleAddStudioToBatch() {
    if (busy || batchRunning || addingToBatch || !fileName) return;
    setAddingToBatch(true);
    let materialized: MaterializedEditExportResult | null = null;
    try {
      materialized = await getActiveStudioCanvasAsync();
      if (!materialized || materialized.canvas.width === 0 || materialized.canvas.height === 0) return;
      const blob = await canvasToBlob(materialized.canvas, "image/png");
      const batchFile = new File([blob], buildStudioBatchFilename(fileName), {
        type: "image/png"
      });
      await addBatchFiles([batchFile]);
    } catch (error) {
      setStatus("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not add the current Studio image to the batch queue."
      );
    } finally {
      if (materialized?.owned) {
        releaseCanvas(materialized.canvas);
      }
      setAddingToBatch(false);
    }
  }

  async function addOverlayFiles(fileList: FileList | File[]) {
    const base = getCommittedCanvas();
    if (!base) return;
    const files = Array.from(fileList).filter(f =>
      /^image\/(png|jpeg|jpg|webp)$/i.test(f.type) || /\.(png|jpe?g|webp)$/i.test(f.name)
    );
    if (files.length === 0) {
      setStatus("error");
      setMessage("Please select PNG, WebP, or JPEG foreground images.");
      return;
    }

    const added: OverlayItem[] = [];
    const failedNames: string[] = [];
    let lastErrorMessage: string | null = null;
    for (const file of files) {
      let decoded: HTMLCanvasElement | null = null;
      try {
        decoded = await decodeBlobToCanvas(file);
        const natW = decoded.width;
        const natH = decoded.height;
        const proxyDims = computeOverlayProxyDimensions(natW, natH);
        const proxyCanvas = document.createElement("canvas");
        proxyCanvas.width = proxyDims.width;
        proxyCanvas.height = proxyDims.height;
        const pctx = proxyCanvas.getContext("2d");
        if (pctx) {
          pctx.imageSmoothingEnabled = true;
          pctx.imageSmoothingQuality = "high";
          pctx.drawImage(decoded, 0, 0, proxyDims.width, proxyDims.height);
        }
        releaseCanvas(decoded);
        decoded = null;

        const id = `ov-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const placement = createInitialOverlayPlacement(
          natW,
          natH,
          base.width,
          base.height,
          overlayItemsRef.current.length + added.length
        );
        const thumbUrl = URL.createObjectURL(file);
        overlayAssetsRef.current.set(id, { file, proxyCanvas, thumbUrl });
        added.push({
          id,
          name: file.name || "overlay.png",
          x: placement.x,
          y: placement.y,
          width: placement.width,
          height: placement.height,
          naturalWidth: natW,
          naturalHeight: natH,
          rotationDeg: 0,
          opacity: 100,
          blendMode: "normal",
          flipH: false,
          flipV: false
        });
      } catch (err) {
        if (decoded) releaseCanvas(decoded);
        failedNames.push(file.name || "overlay");
        lastErrorMessage = err instanceof Error ? err.message : `Could not decode overlay "${file.name}".`;
      }
    }

    if (added.length > 0) {
      const next = [...overlayItemsRef.current, ...added];
      const newestId = added[added.length - 1].id;
      commitOverlayStage(next, newestId);
    }

    const outcome = resolveOverlayImportOutcome(added.length, failedNames, lastErrorMessage);
    setStatus(outcome.status);
    setMessage(outcome.message);
  }

  const addOverlayFilesRef = useRef(addOverlayFiles);
  addOverlayFilesRef.current = addOverlayFiles;

  function syncOverlayHistoryFlags() {
    setOverlayCanUndo(overlayHistoryIdxRef.current > 0);
    setOverlayCanRedo(overlayHistoryIdxRef.current < overlayHistoryRef.current.length - 1);
  }

  function clearPendingOverlayKeyTimer() {
    if (overlayKeyCommitTimerRef.current !== null) {
      window.clearTimeout(overlayKeyCommitTimerRef.current);
      overlayKeyCommitTimerRef.current = null;
    }
  }

  function syncOverlaySliderDom(item: OverlayItem | null) {
    if (!item) return;
    const refs = overlaySliderDomRefs.current;
    const roundedX = Math.round(item.x);
    const roundedY = Math.round(item.y);
    const scalePct = getOverlayScalePercent(item);
    const roundedOpacity = Math.round(item.opacity);
    const roundedRotation = Math.round(item.rotationDeg);
    if (refs.xInput && refs.xInput.value !== String(roundedX)) {
      refs.xInput.value = String(roundedX);
    }
    if (refs.xLabel) {
      refs.xLabel.textContent = `${roundedX} px`;
    }
    if (refs.yInput && refs.yInput.value !== String(roundedY)) {
      refs.yInput.value = String(roundedY);
    }
    if (refs.yLabel) {
      refs.yLabel.textContent = `${roundedY} px`;
    }
    if (refs.scaleInput) {
      const minScale = Number(refs.scaleInput.min) || 1;
      const maxScale = Number(refs.scaleInput.max) || scalePct;
      const clampedScale = Math.max(minScale, Math.min(maxScale, scalePct));
      if (refs.scaleInput.value !== String(clampedScale)) {
        refs.scaleInput.value = String(clampedScale);
      }
    }
    if (refs.scaleLabel) {
      refs.scaleLabel.textContent = `${scalePct}%`;
    }
    if (refs.opacityInput && refs.opacityInput.value !== String(roundedOpacity)) {
      refs.opacityInput.value = String(roundedOpacity);
    }
    if (refs.opacityLabel) {
      refs.opacityLabel.textContent = `${roundedOpacity}%`;
    }
    if (refs.rotationInput && refs.rotationInput.value !== String(roundedRotation)) {
      refs.rotationInput.value = String(roundedRotation);
    }
    if (refs.rotationLabel) {
      refs.rotationLabel.textContent = `${roundedRotation}°`;
    }
  }

  function scheduleOverlayRenderFromRef(opts: OverlayRenderScheduleOptions) {
    if (!overlayRenderSchedulerRef.current) {
      overlayRenderSchedulerRef.current = createOverlayRenderScheduler(
        () => overlayRenderHandlersRef.current.preview(),
        () => overlayRenderHandlersRef.current.handles()
      );
    }
    overlayRenderSchedulerRef.current.schedule(opts);
  }

  function commitOverlayStage(nextItems: OverlayItem[], nextSelectedId: string | null) {
    overlaySliderDirtyRef.current = false;
    overlayKeyDirtyRef.current = false;
    clearPendingOverlayKeyTimer();
    const snapshot = nextItems.map(item => ({ ...item }));
    const nextStack = overlayHistoryRef.current.slice(0, overlayHistoryIdxRef.current + 1);
    nextStack.push(snapshot);
    if (nextStack.length > 50) nextStack.shift();
    overlayHistoryRef.current = nextStack;
    overlayHistoryIdxRef.current = nextStack.length - 1;
    overlayItemsRef.current = snapshot;
    setOverlayItems(snapshot);
    overlaySelectedIdRef.current = nextSelectedId;
    setOverlaySelectedId(nextSelectedId);
    syncOverlayHistoryFlags();
  }

  function commitPendingOverlaySlider() {
    if (!overlaySliderDirtyRef.current) return;
    overlaySliderDirtyRef.current = false;
    commitOverlayStage(overlayItemsRef.current, overlaySelectedIdRef.current);
  }

  function commitPendingOverlayKey() {
    clearPendingOverlayKeyTimer();
    if (!overlayKeyDirtyRef.current) return;
    overlayKeyDirtyRef.current = false;
    const selId = overlaySelectedIdRef.current;
    commitOverlayStage(overlayItemsRef.current, selId);
    const updated = selId ? overlayItemsRef.current.find(i => i.id === selId) : null;
    if (updated) {
      setOverlayAnnouncement(
        `Updated ${updated.name} to X ${Math.round(updated.x)} px, Y ${Math.round(updated.y)} px, scale ${getOverlayScalePercent(updated)}%.`
      );
    }
  }

  function undoOverlayStage() {
    if (overlayHistoryIdxRef.current <= 0) return;
    overlaySliderDirtyRef.current = false;
    overlayKeyDirtyRef.current = false;
    clearPendingOverlayKeyTimer();
    overlayHistoryIdxRef.current -= 1;
    const snap = (overlayHistoryRef.current[overlayHistoryIdxRef.current] ?? []).map(item => ({ ...item }));
    overlayItemsRef.current = snap;
    setOverlayItems(snap);
    const currentSel = overlaySelectedIdRef.current;
    const nextSel =
      currentSel && snap.some(i => i.id === currentSel)
        ? currentSel
        : snap.length > 0
        ? snap[snap.length - 1].id
        : null;
    overlaySelectedIdRef.current = nextSel;
    setOverlaySelectedId(nextSel);
    syncOverlayHistoryFlags();
  }

  function redoOverlayStage() {
    if (overlayHistoryIdxRef.current >= overlayHistoryRef.current.length - 1) return;
    overlaySliderDirtyRef.current = false;
    overlayKeyDirtyRef.current = false;
    clearPendingOverlayKeyTimer();
    overlayHistoryIdxRef.current += 1;
    const snap = (overlayHistoryRef.current[overlayHistoryIdxRef.current] ?? []).map(item => ({ ...item }));
    overlayItemsRef.current = snap;
    setOverlayItems(snap);
    const currentSel = overlaySelectedIdRef.current;
    const nextSel =
      currentSel && snap.some(i => i.id === currentSel)
        ? currentSel
        : snap.length > 0
        ? snap[snap.length - 1].id
        : null;
    overlaySelectedIdRef.current = nextSel;
    setOverlaySelectedId(nextSel);
    syncOverlayHistoryFlags();
  }

  function deleteSelectedOverlay() {
    const selId = overlaySelectedIdRef.current;
    if (!selId) return;
    removeOverlayItem(selId);
  }

  function nudgeSelectedOverlay(dx: number, dy: number) {
    const selId = overlaySelectedIdRef.current;
    if (!selId) return;
    const target = overlayItemsRef.current.find(i => i.id === selId);
    if (!target) return;
    const base = maskCanvas.current ?? docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    if (!base || base.width <= 0 || base.height <= 0) return;
    const moved = moveOverlayItem(target, dx, dy, base.width, base.height);
    if (moved.x === target.x && moved.y === target.y) return;
    const next = overlayItemsRef.current.map(i => (i.id === selId ? moved : i));
    overlayItemsRef.current = next;
    overlayKeyDirtyRef.current = true;
    syncOverlaySliderDom(moved);
    scheduleOverlayRenderFromRef({ preview: true, handles: true });
    clearPendingOverlayKeyTimer();
    overlayKeyCommitTimerRef.current = window.setTimeout(() => {
      overlayActionsRef.current.commitPendingKey();
    }, 350);
  }

  overlayActionsRef.current = {
    undoOverlay: undoOverlayStage,
    redoOverlay: redoOverlayStage,
    deleteOverlay: deleteSelectedOverlay,
    nudgeOverlay: nudgeSelectedOverlay,
    commitPendingKey: commitPendingOverlayKey
  };

  async function handlePasteOverlayImage() {
    if (busy || !fileName) return;
    try {
      const file = await readImageFromClipboard();
      await addOverlayFiles([file]);
    } catch (error) {
      setStatus("error");
      setMessage(getClipboardErrorMessage(error, "Could not read an image from the clipboard."));
    }
  }

  function getOverlayCanvasDimensions(): { width: number; height: number } {
    const base = getCommittedCanvas();
    const width = Math.max(1, base?.width || maskCanvas.current?.width || 1);
    const height = Math.max(1, base?.height || maskCanvas.current?.height || 1);
    return { width, height };
  }

  function selectOverlayItem(item: OverlayItem) {
    overlaySelectedIdRef.current = item.id;
    setOverlaySelectedId(item.id);
    setOverlayAnnouncement(`Selected overlay ${item.name}.`);
  }

  function transformSelectedOverlay(
    updater: (item: OverlayItem, canvasW: number, canvasH: number) => OverlayItem,
    announcement?: (updated: OverlayItem) => string,
    commit = true
  ) {
    const selId = overlaySelectedIdRef.current;
    if (!selId) return;
    const { width: canvasW, height: canvasH } = getOverlayCanvasDimensions();
    let updatedItem: OverlayItem | null = null;
    const next = overlayItemsRef.current.map(item => {
      if (item.id !== selId) return item;
      updatedItem = updater(item, canvasW, canvasH);
      return updatedItem;
    });
    if (!updatedItem) return;
    if (commit) {
      commitOverlayStage(next, selId);
      if (announcement) {
        setOverlayAnnouncement(announcement(updatedItem));
      }
    } else {
      overlayItemsRef.current = next;
      overlaySliderDirtyRef.current = true;
      syncOverlaySliderDom(updatedItem);
      scheduleOverlayRenderFromRef({ preview: true, handles: true });
    }
  }

  function updateSelectedOverlay(patch: Partial<OverlayItem>, commit = true) {
    const selId = overlaySelectedIdRef.current;
    if (!selId) return;
    let updatedItem: OverlayItem | null = null;
    const next = overlayItemsRef.current.map(item => {
      if (item.id !== selId) return item;
      updatedItem = { ...item, ...patch };
      return updatedItem;
    });
    if (!updatedItem) return;
    if (commit) {
      commitOverlayStage(next, selId);
    } else {
      overlayItemsRef.current = next;
      overlaySliderDirtyRef.current = true;
      syncOverlaySliderDom(updatedItem);
      const affectsHandles =
        patch.x !== undefined ||
        patch.y !== undefined ||
        patch.width !== undefined ||
        patch.height !== undefined ||
        patch.rotationDeg !== undefined;
      scheduleOverlayRenderFromRef({ preview: true, handles: affectsHandles });
    }
  }

  function removeOverlayItem(id: string) {
    const target = overlayItemsRef.current.find(i => i.id === id);
    const next = overlayItemsRef.current.filter(i => i.id !== id);
    if (next.length === overlayItemsRef.current.length) return;
    const nextSel =
      overlaySelectedIdRef.current === id
        ? next.length > 0
          ? next[next.length - 1].id
          : null
        : overlaySelectedIdRef.current;
    commitOverlayStage(next, nextSel);
    if (target) {
      setOverlayAnnouncement(`Removed overlay ${target.name}.`);
    }
  }

  function moveOverlayZOrder(id: string, direction: "up" | "down") {
    const prev = overlayItemsRef.current;
    const target = prev.find(i => i.id === id);
    const next = reorderOverlayItem(prev, id, direction);
    const changed = next.some((item, idx) => item.id !== prev[idx]?.id);
    if (!changed) return;
    commitOverlayStage(next, overlaySelectedIdRef.current);
    if (target) {
      setOverlayAnnouncement(
        direction === "up"
          ? `Brought ${target.name} forward.`
          : `Sent ${target.name} backward.`
      );
    }
  }

  const overlayKeyActionsRef = useRef({
    nudge: (_dx: number, _dy: number) => {},
    scaleByDelta: (_deltaPercent: number) => {},
    removeSelected: () => {}
  });
  overlayKeyActionsRef.current = {
    nudge: (dx, dy) => {
      nudgeSelectedOverlay(dx, dy);
    },
    scaleByDelta: deltaPercent => {
      const selId = overlaySelectedIdRef.current;
      if (!selId) return;
      const { width: canvasW, height: canvasH } = getOverlayCanvasDimensions();
      let updatedItem: OverlayItem | null = null;
      const next = overlayItemsRef.current.map(item => {
        if (item.id !== selId) return item;
        updatedItem = scaleOverlayItem(item, getOverlayScalePercent(item) + deltaPercent, canvasW, canvasH);
        return updatedItem;
      });
      if (!updatedItem) return;
      overlayItemsRef.current = next;
      overlayKeyDirtyRef.current = true;
      syncOverlaySliderDom(updatedItem);
      scheduleOverlayRenderFromRef({ preview: true, handles: true });
      clearPendingOverlayKeyTimer();
      overlayKeyCommitTimerRef.current = window.setTimeout(() => {
        overlayActionsRef.current.commitPendingKey();
      }, 350);
    },
    removeSelected: () => {
      const selId = overlaySelectedIdRef.current;
      if (selId) {
        removeOverlayItem(selId);
      }
    }
  };

  function cancelOverlayStage() {
    overlayDragRef.current = null;
    overlaySliderDirtyRef.current = false;
    liveEditExportReqIdRef.current += 1;
    setLiveEditExportCanvas(prev => {
      if (prev) releaseCanvas(prev);
      return null;
    });
    overlayKeyDirtyRef.current = false;
    clearPendingOverlayKeyTimer();
    overlayRenderSchedulerRef.current?.cancel();
    overlayBaseProxyRef.current = releaseOverlayBaseProxy(overlayBaseProxyRef.current);
    for (const asset of overlayAssetsRef.current.values()) {
      releaseCanvas(asset.proxyCanvas);
      URL.revokeObjectURL(asset.thumbUrl);
    }
    overlayAssetsRef.current.clear();
    overlayItemsRef.current = [];
    setOverlayItems([]);
    overlaySelectedIdRef.current = null;
    setOverlaySelectedId(null);
    overlayHistoryRef.current = [[]];
    overlayHistoryIdxRef.current = 0;
    syncOverlayHistoryFlags();
    if (isDefaultAdj(adj) && !hasGeometryDraft && !redactRegionsRef.current.some(r => r.active)) {
      clearEditPreviewCanvas();
      const pCanvas = previewCanvas.current;
      const base = getCommittedCanvas();
      if (pCanvas && base && base.width > 0 && base.height > 0) {
        if (pCanvas.width !== base.width || pCanvas.height !== base.height) {
          pCanvas.width = base.width;
          pCanvas.height = base.height;
        }
      }
    }
    const overlay = overlayCanvas.current;
    if (overlay) {
      overlay.getContext("2d")?.clearRect(0, 0, overlay.width, overlay.height);
    }
    setMessage("Image overlay stage cleared.");
  }

  function finalizeCollageClearUndo(releaseResources: boolean) {
    if (collageClearUndoTimerRef.current !== null) {
      window.clearTimeout(collageClearUndoTimerRef.current);
      collageClearUndoTimerRef.current = null;
    }
    const pending = collageClearUndoRef.current;
    if (pending && releaseResources) {
      releaseCollageUndoSnapshot(pending);
    }
    collageClearUndoRef.current = null;
    setCollageClearUndo(null);
  }

  async function addCollageFiles(fileList: FileList | File[]) {
    const existingCount = collageItemsRef.current.length;
    const remainingSlots = COLLAGE_MAX_IMAGES - existingCount;
    if (remainingSlots <= 0) {
      setMessage(`Collage tray is full (maximum ${COLLAGE_MAX_IMAGES} images). Remove an image to add more.`);
      return;
    }
    const candidates = Array.from(fileList).filter(isSupportedImageFile);
    if (candidates.length === 0) {
      setStatus("error");
      setMessage("Please add supported image files (PNG, JPG, WebP, BMP, RAW, TIFF, or SVG) to the collage.");
      return;
    }

    const toProcess = candidates.slice(0, remainingSlots);
    const totalAfter = existingCount + toProcess.length;
    const added: CollageWorkspaceItem[] = [];

    for (const file of toProcess) {
      let decodedCanvas: HTMLCanvasElement | null = null;
      let proxyCanvas: HTMLCanvasElement | null = null;
      try {
        const importKind = classifyImageFile(file) ?? "native";
        const decoded = await decodeImageFile(file, {
          ...getBatchDefaultImportOptions(importKind),
          maxPixels: MAX_SOURCE_PIXELS
        });
        decodedCanvas = decoded.canvas;
        const natW = decoded.sourceWidth;
        const natH = decoded.sourceHeight;
        const proxyDims = computeCollageProxyDimensions(natW, natH, totalAfter, MAX_SOURCE_PIXELS);
        proxyCanvas = document.createElement("canvas");
        proxyCanvas.width = proxyDims.width;
        proxyCanvas.height = proxyDims.height;
        const pctx = proxyCanvas.getContext("2d");
        if (pctx) {
          pctx.imageSmoothingEnabled = true;
          pctx.imageSmoothingQuality = "high";
          pctx.drawImage(decodedCanvas, 0, 0, proxyDims.width, proxyDims.height);
        }
        releaseCanvas(decodedCanvas);
        decodedCanvas = null;

        let thumbCanvas: HTMLCanvasElement | null = null;
        let thumbUrl: string;
        try {
          const thumbDims = computeCollageThumbDimensions(proxyCanvas.width, proxyCanvas.height);
          thumbCanvas = document.createElement("canvas");
          thumbCanvas.width = thumbDims.width;
          thumbCanvas.height = thumbDims.height;
          const tctx = thumbCanvas.getContext("2d");
          if (tctx) {
            tctx.imageSmoothingEnabled = true;
            tctx.imageSmoothingQuality = "high";
            tctx.drawImage(proxyCanvas, 0, 0, thumbDims.width, thumbDims.height);
          }
          const thumbBlob = await canvasToBlob(thumbCanvas, "image/png");
          thumbUrl = URL.createObjectURL(thumbBlob);
        } finally {
          if (thumbCanvas) releaseCanvas(thumbCanvas);
        }

        const id = `col-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        collageProxiesRef.current.set(id, proxyCanvas);
        proxyCanvas = null;
        added.push({
          id,
          name: file.name || "image.png",
          naturalWidth: natW,
          naturalHeight: natH,
          fit: "cover",
          zoom: 1,
          panX: 0,
          panY: 0,
          file,
          thumbUrl
        });
      } catch (err) {
        if (decodedCanvas) releaseCanvas(decodedCanvas);
        if (proxyCanvas) releaseCanvas(proxyCanvas);
        setStatus("error");
        setMessage(err instanceof Error ? err.message : `Could not decode "${file.name}" for collage.`);
      }
    }

    if (added.length > 0) {
      finalizeCollageClearUndo(true);
      const next = [...collageItemsRef.current, ...added];
      collageItemsRef.current = next;
      setCollageItems(next);
      const clipped = candidates.length > remainingSlots
        ? ` (capped at ${COLLAGE_MAX_IMAGES} images)`
        : "";
      setMessage(`Added ${added.length} ${added.length === 1 ? "image" : "images"} to Collage (${next.length}/${COLLAGE_MAX_IMAGES})${clipped}.`);
    }
  }

  async function handleAddStudioToCollage() {
    if (busy || addingToCollage || !fileName) return;
    const targetCanvas = getActiveStudioCanvas();
    if (!targetCanvas || targetCanvas.width === 0 || targetCanvas.height === 0) return;
    setAddingToCollage(true);
    try {
      const blob = await canvasToBlob(targetCanvas, "image/png");
      const collageFile = new File([blob], buildStudioBatchFilename(fileName), {
        type: "image/png"
      });
      await addCollageFiles([collageFile]);
    } catch (error) {
      setStatus("error");
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not add the current Studio image to Collage."
      );
    } finally {
      setAddingToCollage(false);
    }
  }

  const getCollageProxySource = useCallback((item: CollageItemMeta) => {
    const proxy = collageProxiesRef.current.get(item.id);
    if (!proxy || proxy.width === 0 || proxy.height === 0) return null;
    return { source: proxy, width: proxy.width, height: proxy.height };
  }, []);

  function removeCollageItem(id: string) {
    const proxy = collageProxiesRef.current.get(id);
    if (proxy) {
      releaseCanvas(proxy);
      collageProxiesRef.current.delete(id);
    }
    const target = collageItemsRef.current.find(i => i.id === id);
    if (target) {
      URL.revokeObjectURL(target.thumbUrl);
    }
    const next = collageItemsRef.current.filter(i => i.id !== id);
    collageItemsRef.current = next;
    setCollageItems(next);
  }

  function clearCollageItems() {
    const currentItems = collageItemsRef.current;
    if (currentItems.length === 0) return;

    finalizeCollageClearUndo(true);

    const snapshot: CollageClearUndoSnapshot<CollageWorkspaceItem> = {
      id: ++collageClearUndoIdRef.current,
      items: [...currentItems],
      proxies: new Map(collageProxiesRef.current)
    };
    collageProxiesRef.current.clear();
    collageItemsRef.current = [];
    setCollageItems([]);

    collageClearUndoRef.current = snapshot;
    setCollageClearUndo({ id: snapshot.id, count: snapshot.items.length });
    collageClearUndoTimerRef.current = window.setTimeout(() => {
      finalizeCollageClearUndo(true);
    }, COLLAGE_CLEAR_UNDO_MS);
  }

  function undoClearCollageItems() {
    const pending = collageClearUndoRef.current;
    if (!pending) return;
    finalizeCollageClearUndo(false);
    for (const [id, proxy] of pending.proxies.entries()) {
      collageProxiesRef.current.set(id, proxy);
    }
    collageItemsRef.current = pending.items;
    setCollageItems(pending.items);
    setStatus("ready");
    setMessage(
      `Restored ${pending.items.length} ${pending.items.length === 1 ? "photo" : "photos"} to Collage.`
    );
  }

  function dismissCollageClearUndo() {
    finalizeCollageClearUndo(true);
  }

  function handleSwapCollageItems(fromIndex: number, toIndex: number) {
    const next = swapCollageItems(collageItemsRef.current, fromIndex, toIndex);
    collageItemsRef.current = next;
    setCollageItems(next);
  }

  function handleUpdateCollageItem(
    id: string,
    patch: Partial<Pick<CollageItemMeta, "fit" | "zoom" | "panX" | "panY">>
  ) {
    const next = collageItemsRef.current.map(item =>
      item.id === id ? { ...item, ...patch } : item
    );
    collageItemsRef.current = next;
    setCollageItems(next);
  }

  const handleOpenCollageExport = useCallback(async () => {
    const items = collageItemsRef.current;
    if (items.length === 0 || collageExporting) return;
    setCollageExporting(true);
    try {
      const fullCanvas = await renderCollageFullResCanvas(
        items,
        collageOptions,
        COLLAGE_DEFAULT_EXPORT_LONG_EDGE,
        async meta => {
          const entry = items.find(i => i.id === meta.id);
          if (!entry) return null;
          const importKind = classifyImageFile(entry.file) ?? "native";
          const decoded = await decodeImageFile(entry.file, {
            ...getBatchDefaultImportOptions(importKind),
            maxPixels: MAX_SOURCE_PIXELS
          });
          return {
            source: decoded.canvas,
            width: decoded.width,
            height: decoded.height,
            tempCanvas: decoded.canvas
          };
        },
        MAX_SOURCE_PIXELS
      );
      setCollageExportCanvas(prev => {
        if (prev) releaseCanvas(prev);
        return fullCanvas;
      });
      setShowExport(true);
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Could not prepare collage for export.");
    } finally {
      setCollageExporting(false);
    }
  }, [collageExporting, collageOptions]);
  handleOpenCollageExportRef.current = handleOpenCollageExport;

  openImageRef.current = openImage;
  openImageUrlRef.current = handleOpenImageUrl;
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
    guide: CropOverlayGuide = cropOverlayGuideRef.current
  ) {
    const invScale = 1 / Math.max(0.01, renderedScale);
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 18, 0.62)";
    ctx.fillRect(0, 0, cw, ch);
    ctx.clearRect(r.x, r.y, r.w, r.h);

    const guideSegments = getCropGuideSegments(r, guide);
    if (guideSegments.length > 0) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.32)";
      ctx.lineWidth = Math.max(0.75, invScale);
      ctx.beginPath();
      for (const seg of guideSegments) {
        ctx.moveTo(seg.x1, seg.y1);
        ctx.lineTo(seg.x2, seg.y2);
      }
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

  function getOrRasterizeSegmentPreviewCanvas(patch: MaskPatch): HTMLCanvasElement | null {
    const cached = segmentPreviewCanvasCacheRef.current;
    if (cached && cached.patch === patch) {
      return cached.canvas;
    }
    const { rect, data } = patch;
    if (rect.w <= 0 || rect.h <= 0) {
      segmentPreviewCanvasCacheRef.current = null;
      return null;
    }
    const off = document.createElement("canvas");
    off.width = rect.w;
    off.height = rect.h;
    const octx = off.getContext("2d");
    if (!octx) return null;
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
    segmentPreviewCanvasCacheRef.current = { patch, canvas: off };
    return off;
  }

  function drawSegmentPreview(
    ctx: CanvasRenderingContext2D,
    cw: number,
    ch: number,
    preview: SegmentPreviewOverlay | null,
    points: readonly SegmentPromptPoint[],
    renderedScale: number = getOverlayRenderedScale()
  ) {
    if (preview && preview.patch.rect.w > 0 && preview.patch.rect.h > 0) {
      const off = getOrRasterizeSegmentPreviewCanvas(preview.patch);
      if (off) {
        const { destRect } = preview;
        ctx.drawImage(off, destRect.x, destRect.y, destRect.w, destRect.h);
      }
    } else {
      segmentPreviewCanvasCacheRef.current = null;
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
    const activePreview = segmentPreviewPatch ?? segmentHoverPreviewRef.current;
    if (segmentPoints.length === 0 && !activePreview) {
      segmentPreviewCanvasCacheRef.current = null;
      paintOverlay(null);
      return;
    }
    paintOverlay(null, (ctx, cw, ch) => {
      drawSegmentPreview(ctx, cw, ch, activePreview, segmentPoints);
    });
  }, [workspace, showResult, fileName, tool, segmentPoints, segmentPreviewPatch, zoom, showMask, paintOverlay]);

  const isFacePickerOverlayActive =
    workspace === "enhance" &&
    enhanceMode === "face_restore" &&
    !showResult &&
    Boolean(fileName) &&
    detectedFaces.length > 0;

  useEffect(() => {
    if (!hasLensBlurPreview) {
      setLensBlurShowBefore(false);
    }
  }, [hasLensBlurPreview]);

  useEffect(() => {
    const cached = lensBlurExportCacheRef.current;
    if (!cached) return;
    const currentKey = buildLensBlurCacheKey(
      docIdRef.current,
      sourceImageVersionRef.current,
      {
        aperturePct: lensBlurAperture,
        focusDepthPct: lensBlurFocusDepth,
        focusRangePct: lensBlurFocusRange,
        bokehBoostPct: lensBlurBokehBoost
      },
      lensBlurRefineVersion
    );
    if (!hasLensBlurPreview || cached.key !== currentKey) {
      releaseLensBlurExportCache();
    }
  }, [
    hasLensBlurPreview,
    lensBlurAperture,
    lensBlurFocusDepth,
    lensBlurFocusRange,
    lensBlurBokehBoost,
    lensBlurRefineVersion,
    releaseLensBlurExportCache
  ]);

  const isLensBlurBrushActive = isLensBlurOverlayActive && lensBlurTool !== "rack";

  const ensureLensBlurProxy = useCallback(() => {
    const baseCanvas = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    if (!baseCanvas) return null;
    const imgVer = sourceImageVersionRef.current;
    let proxy = lensBlurProxyRef.current;
    if (!proxy || proxy.imageVersion !== imgVer) {
      const longest = Math.max(baseCanvas.width, baseCanvas.height);
      const scale = longest > LENS_BLUR_PROXY_MAX_EDGE ? LENS_BLUR_PROXY_MAX_EDGE / longest : 1;
      const pw = Math.max(1, Math.round(baseCanvas.width * scale));
      const ph = Math.max(1, Math.round(baseCanvas.height * scale));
      const tmp = document.createElement("canvas");
      tmp.width = pw;
      tmp.height = ph;
      const tctx = tmp.getContext("2d", { willReadFrequently: true });
      if (!tctx) return null;
      tctx.drawImage(baseCanvas, 0, 0, pw, ph);
      proxy = {
        rgba: tctx.getImageData(0, 0, pw, ph).data,
        width: pw,
        height: ph,
        imageVersion: imgVer,
        context: createLensBlurContext(),
        outputImageData: null
      };
      lensBlurProxyRef.current = proxy;
    }
    return proxy;
  }, []);

  const clearLensBlurRefinements = useCallback(() => {
    const mask = lensBlurRefineMaskRef.current;
    if (mask) {
      mask.fill(0);
    }
    setLensBlurHasRefinements(false);
    setLensBlurRefineVersion(v => v + 1);
  }, []);

  useEffect(() => {
    if (!hasLensBlurPreview) {
      if (lensBlurRafRef.current !== null) {
        cancelAnimationFrame(lensBlurRafRef.current);
        lensBlurRafRef.current = null;
      }
      if (workspace === "enhance") {
        clearEditPreviewCanvas();
      }
      return;
    }

    const cachedDepth = depthMapRef.current;
    const committed = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    const previewEl = previewCanvas.current;
    if (!cachedDepth || !committed || !previewEl) return;

    if (lensBlurRafRef.current !== null) {
      cancelAnimationFrame(lensBlurRafRef.current);
    }

    lensBlurRafRef.current = requestAnimationFrame(() => {
      lensBlurRafRef.current = null;
      const depthSnap = depthMapRef.current;
      const currentPreview = previewCanvas.current;
      if (!depthSnap || !currentPreview) return;

      const proxy = ensureLensBlurProxy();
      if (!proxy) return;

      if (currentPreview.width !== proxy.width || currentPreview.height !== proxy.height) {
        currentPreview.width = proxy.width;
        currentPreview.height = proxy.height;
      }
      const pctx = currentPreview.getContext("2d");
      if (!pctx) return;

      const refineMask = lensBlurRefineMaskRef.current;
      if (lensBlurShowDepthMap) {
        const outRgba = renderDepthMapPreview(
          depthSnap.depth,
          depthSnap.width,
          depthSnap.height,
          proxy.width,
          proxy.height,
          {
            focusDepthPct: lensBlurFocusDepth,
            focusRangePct: lensBlurFocusRange
          },
          refineMask
        );
        pctx.putImageData(new ImageData(outRgba, proxy.width, proxy.height), 0, 0);
      } else {
        const outRgba = proxy.context.render(
          proxy.rgba,
          proxy.width,
          proxy.height,
          depthSnap.depth,
          depthSnap.width,
          depthSnap.height,
          {
            aperturePct: lensBlurAperture,
            focusDepthPct: lensBlurFocusDepth,
            focusRangePct: lensBlurFocusRange,
            bokehBoostPct: lensBlurBokehBoost
          },
          undefined,
          refineMask
        );
        if (!proxy.outputImageData || proxy.outputImageData.data !== outRgba) {
          proxy.outputImageData = new ImageData(outRgba, proxy.width, proxy.height);
        }
        pctx.putImageData(proxy.outputImageData, 0, 0);
      }
    });

    return () => {
      if (lensBlurRafRef.current !== null) {
        cancelAnimationFrame(lensBlurRafRef.current);
        lensBlurRafRef.current = null;
      }
    };
  }, [
    hasLensBlurPreview,
    workspace,
    docVersion,
    lensBlurAperture,
    lensBlurFocusDepth,
    lensBlurFocusRange,
    lensBlurBokehBoost,
    lensBlurShowDepthMap,
    lensBlurRefineVersion,
    ensureLensBlurProxy,
    clearEditPreviewCanvas
  ]);

  const maskExcludedFaceIds = useMemo(() => {
    const excluded = new Set<number>();
    if (!enhanceMaskOnly || !hasMask || detectedFaces.length === 0) return excluded;
    const mask = maskCanvas.current;
    if (!mask || mask.width <= 0 || mask.height <= 0) return excluded;
    const mctx = mask.getContext("2d", { willReadFrequently: true });
    if (!mctx) return excluded;

    const rawMaskBounds = maskBoundsRef.current;
    const maskRegion = rawMaskBounds
      ? clampRect(rawMaskBounds, mask.width, mask.height)
      : { x: 0, y: 0, w: mask.width, h: mask.height };
    if (!maskRegion) {
      for (const item of detectedFaces) {
        excluded.add(item.id);
      }
      return excluded;
    }

    const maskX0 = maskRegion.x;
    const maskY0 = maskRegion.y;
    const maskX1 = maskRegion.x + maskRegion.w - 1;
    const maskY1 = maskRegion.y + maskRegion.h - 1;

    for (const item of detectedFaces) {
      const srcToAligned = estimateSimilarityTransform(
        item.face.landmarks,
        FFHQ_TEMPLATE_512,
        item.face,
        FACE_RESTORE_INPUT_SIZE
      );
      const faceBounds = computeAlignedFaceBounds(
        srcToAligned,
        mask.width,
        mask.height,
        FACE_RESTORE_INPUT_SIZE
      );
      if (!faceBounds) {
        excluded.add(item.id);
        continue;
      }

      const rx = Math.max(faceBounds.x0, maskX0);
      const ry = Math.max(faceBounds.y0, maskY0);
      const rx1 = Math.min(faceBounds.x1, maskX1);
      const ry1 = Math.min(faceBounds.y1, maskY1);
      if (rx > rx1 || ry > ry1) {
        excluded.add(item.id);
        continue;
      }

      const rw = rx1 - rx + 1;
      const rh = ry1 - ry + 1;
      const maskRgba = mctx.getImageData(rx, ry, rw, rh).data;
      if (!doesAlignedFaceOverlapMask(srcToAligned, maskRgba, rw, rh, FACE_RESTORE_INPUT_SIZE, rx, ry)) {
        excluded.add(item.id);
      }
    }
    return excluded;
  }, [detectedFaces, enhanceMaskOnly, hasMask, maskVersion, docVersion]);

  const maskExcludedFaceIdsRef = useRef<Set<number>>(maskExcludedFaceIds);
  maskExcludedFaceIdsRef.current = maskExcludedFaceIds;

  const activeFaceRestoreItems = useMemo(
    () => detectedFaces.filter(item => item.selected && !maskExcludedFaceIds.has(item.id)),
    [detectedFaces, maskExcludedFaceIds]
  );

  const focusedFaceItem = useMemo(
    () => (focusedFaceId !== null ? detectedFaces.find(item => item.id === focusedFaceId) ?? null : null),
    [detectedFaces, focusedFaceId]
  );

  function drawFacePickerOverlay(
    ctx: CanvasRenderingContext2D,
    cw: number,
    ch: number,
    items: typeof detectedFaces,
    activeFocusedId: number | null,
    activeHoveredId: number | null,
    excludedByMask: ReadonlySet<number>,
    renderedScale: number = getOverlayRenderedScale()
  ) {
    if (items.length === 0) return;
    const invScale = 1 / Math.max(0.01, renderedScale);
    const borderW = Math.max(1.25, 1.75 * invScale);
    const focusBorderW = Math.max(1.5, 2.25 * invScale);
    const handleSize = Math.max(4, 6 * invScale);
    const halfHandle = handleSize / 2;
    const fontSize = Math.max(10, Math.round(11 * invScale));
    const badgePadX = Math.max(4, 5 * invScale);
    const badgeH = Math.max(16, 18 * invScale);

    ctx.save();
    // Draw unfocused/excluded boxes first, then focused box last so it stays on top
    const ordered = [...items].sort((a, b) => {
      if (a.id === activeFocusedId) return 1;
      if (b.id === activeFocusedId) return -1;
      return a.id - b.id;
    });

    for (const item of ordered) {
      const { x1, y1, x2, y2 } = item.face;
      const bw = Math.max(1, x2 - x1);
      const bh = Math.max(1, y2 - y1);
      const isMaskExcluded = excludedByMask.has(item.id);
      const isIncluded = item.selected && !isMaskExcluded;
      const isFocused = item.id === activeFocusedId;
      const isHovered = item.id === activeHoveredId;

      ctx.save();
      if (isIncluded) {
        ctx.strokeStyle = isFocused || isHovered ? "#8cebc9" : "#70dfb9";
        ctx.lineWidth = isFocused ? focusBorderW : borderW;
        if (isFocused) {
          ctx.shadowColor = "rgba(112, 223, 185, 0.45)";
          ctx.shadowBlur = 12 * invScale;
        }
        ctx.strokeRect(x1, y1, bw, bh);
        ctx.shadowBlur = 0;

        if (isFocused) {
          const corners = [
            { x: x1, y: y1 },
            { x: x2, y: y1 },
            { x: x1, y: y2 },
            { x: x2, y: y2 }
          ];
          ctx.fillStyle = "#0b0f15";
          ctx.strokeStyle = "#70dfb9";
          ctx.lineWidth = Math.max(1, 1.25 * invScale);
          for (const c of corners) {
            const hx = Math.max(0, Math.min(cw - handleSize, c.x - halfHandle));
            const hy = Math.max(0, Math.min(ch - handleSize, c.y - halfHandle));
            ctx.fillRect(hx, hy, handleSize, handleSize);
            ctx.strokeRect(hx, hy, handleSize, handleSize);
          }
        }
      } else {
        ctx.strokeStyle = isHovered ? "#bdc7d5" : "#8e9cb0";
        ctx.lineWidth = isFocused ? focusBorderW : borderW;
        ctx.setLineDash([5 * invScale, 4 * invScale]);
        ctx.strokeRect(x1, y1, bw, bh);
        ctx.setLineDash([]);
      }

      // Numbered badge anchored to top-left of face box
      const label = String(item.id + 1);
      ctx.font = `600 ${fontSize}px 'DM Mono', ui-monospace, monospace`;
      ctx.textBaseline = "middle";
      const textW = ctx.measureText(label).width;
      const badgeW = Math.max(badgeH, textW + badgePadX * 2);
      const badgeX = Math.max(0, Math.min(cw - badgeW, x1));
      const badgeY = y1 >= badgeH ? y1 - badgeH : Math.min(ch - badgeH, y1);

      if (isIncluded) {
        ctx.fillStyle = isFocused || isHovered ? "#8cebc9" : "#70dfb9";
        ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
        ctx.fillStyle = "#0a1914";
      } else {
        ctx.fillStyle = "#19222d";
        ctx.fillRect(badgeX, badgeY, badgeW, badgeH);
        ctx.strokeStyle = isFocused ? "#8e9cb0" : "#506176";
        ctx.lineWidth = Math.max(1, 1 * invScale);
        ctx.strokeRect(badgeX, badgeY, badgeW, badgeH);
        ctx.fillStyle = isHovered ? "#dce5ef" : "#9aa8b9";
      }
      ctx.fillText(label, badgeX + (badgeW - textW) / 2, badgeY + badgeH / 2 + 0.5 * invScale);
      ctx.restore();
    }
    ctx.restore();
  }

  function drawLensBlurOverlay(
    ctx: CanvasRenderingContext2D,
    cw: number,
    ch: number,
    focusPt: { x: number; y: number } | null,
    focusDepthPct: number,
    renderedScale: number = getOverlayRenderedScale()
  ) {
    if (!focusPt) return;
    const invScale = 1 / Math.max(0.01, renderedScale);
    const cx = Math.max(0, Math.min(cw, focusPt.x * cw));
    const cy = Math.max(0, Math.min(ch, focusPt.y * ch));
    const ringRadius = Math.max(12, 20 * invScale);
    const innerRadius = Math.max(2, 3 * invScale);
    const tickInner = ringRadius + Math.max(2, 3 * invScale);
    const tickOuter = ringRadius + Math.max(6, 9 * invScale);
    const lineW = Math.max(1.4, 2 * invScale);
    const haloW = lineW + Math.max(1.5, 2.2 * invScale);

    ctx.save();
    // Subtle dark outer halo for contrast on bright photos
    ctx.strokeStyle = "rgba(8, 14, 20, 0.78)";
    ctx.lineWidth = haloW;
    ctx.beginPath();
    ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
    ctx.moveTo(cx - tickOuter, cy);
    ctx.lineTo(cx - tickInner, cy);
    ctx.moveTo(cx + tickInner, cy);
    ctx.lineTo(cx + tickOuter, cy);
    ctx.moveTo(cx, cy - tickOuter);
    ctx.lineTo(cx, cy - tickInner);
    ctx.moveTo(cx, cy + tickInner);
    ctx.lineTo(cx, cy + tickOuter);
    ctx.stroke();

    // Crisp mint-teal crosshair ring and ticks
    ctx.strokeStyle = "#70dfb9";
    ctx.lineWidth = lineW;
    ctx.shadowColor = "rgba(112, 223, 185, 0.45)";
    ctx.shadowBlur = 10 * invScale;
    ctx.beginPath();
    ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
    ctx.moveTo(cx - tickOuter, cy);
    ctx.lineTo(cx - tickInner, cy);
    ctx.moveTo(cx + tickInner, cy);
    ctx.lineTo(cx + tickOuter, cy);
    ctx.moveTo(cx, cy - tickOuter);
    ctx.lineTo(cx, cy - tickInner);
    ctx.moveTo(cx, cy + tickInner);
    ctx.lineTo(cx, cy + tickOuter);
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Center focus dot
    ctx.fillStyle = "#70dfb9";
    ctx.beginPath();
    ctx.arc(cx, cy, innerRadius, 0, Math.PI * 2);
    ctx.fill();

    // Floating label pill ("Focus · Near" / "Focus · Mid" / "Focus · Far")
    const label = formatFocusDepthLabel(focusDepthPct);
    const fontSize = Math.max(10, Math.round(11 * invScale));
    ctx.font = `600 ${fontSize}px 'DM Sans', system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    const textW = ctx.measureText(label).width;
    const padX = Math.max(7, 9 * invScale);
    const pillH = Math.max(18, 22 * invScale);
    const pillW = textW + padX * 2;
    const gap = Math.max(8, 10 * invScale);
    const pillX = Math.max(4 * invScale, Math.min(cw - pillW - 4 * invScale, cx - pillW / 2));
    const preferBelowY = cy + tickOuter + gap;
    const pillY =
      preferBelowY + pillH <= ch - 4 * invScale
        ? preferBelowY
        : Math.max(4 * invScale, cy - tickOuter - gap - pillH);
    const r = pillH / 2;

    ctx.fillStyle = "rgba(11, 17, 24, 0.88)";
    ctx.strokeStyle = "rgba(112, 223, 185, 0.72)";
    ctx.lineWidth = Math.max(1, 1.25 * invScale);
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, r);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#dffaf0";
    ctx.fillText(label, pillX + padX, pillY + pillH / 2 + 0.5 * invScale);
    ctx.restore();
  }

  useEffect(() => {
    if (isFacePickerOverlayActive) {
      paintOverlay(null, (ctx, cw, ch) => {
        drawFacePickerOverlay(
          ctx,
          cw,
          ch,
          detectedFaces,
          focusedFaceId,
          hoveredFaceId,
          maskExcludedFaceIds
        );
      });
    } else if (isLensBlurOverlayActive) {
      paintOverlay(null, (ctx, cw, ch) => {
        if (lensBlurTool === "rack") {
          drawLensBlurOverlay(ctx, cw, ch, lensBlurFocusPoint, lensBlurFocusDepth);
        }
      });
    } else if (workspace === "enhance" && !showResult && fileName) {
      paintOverlay(null);
    }
  }, [
    isFacePickerOverlayActive,
    isLensBlurOverlayActive,
    lensBlurTool,
    lensBlurFocusPoint,
    lensBlurFocusDepth,
    workspace,
    showResult,
    fileName,
    detectedFaces,
    focusedFaceId,
    hoveredFaceId,
    maskExcludedFaceIds,
    zoom,
    canvasDisplayScale,
    showMask,
    dimensions,
    paintOverlay
  ]);

  function toggleFaceSelected(faceId: number) {
    if (maskExcludedFaceIds.has(faceId)) {
      setFocusedFaceId(faceId);
      setMessage(`Face ${faceId + 1} is outside the painted mask and will be skipped.`);
      return;
    }
    setDetectedFaces(prev =>
      prev.map(item => (item.id === faceId ? { ...item, selected: !item.selected } : item))
    );
  }

  function selectAllDetectedFaces() {
    setDetectedFaces(prev => prev.map(item => ({ ...item, selected: true })));
  }

  function clearDetectedFaceSelection() {
    setDetectedFaces(prev => prev.map(item => ({ ...item, selected: false })));
  }

  function updateFocusedFaceOverride(field: "fidelityOverride" | "blendOverride", value: number) {
    if (focusedFaceId === null) return;
    setDetectedFaces(prev =>
      prev.map(item => (item.id === focusedFaceId ? { ...item, [field]: value } : item))
    );
  }

  function resetFocusedFaceToGlobal() {
    if (focusedFaceId === null) return;
    setDetectedFaces(prev =>
      prev.map(item =>
        item.id === focusedFaceId
          ? { ...item, fidelityOverride: null, blendOverride: null }
          : item
      )
    );
  }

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

  function drawGeometryOverlay(
    ctx: CanvasRenderingContext2D,
    cw: number,
    ch: number,
    renderedScale: number = getOverlayRenderedScale()
  ) {
    const invScale = 1 / Math.max(0.01, renderedScale);
    const quad = dewarpEnabled ? dewarpQuadRef.current ?? dewarpQuad : null;
    const isQuadInvalid = Boolean(geometryError);
    const accent = isQuadInvalid ? "#ff6b72" : "#70dfb9";
    const gridColor = isQuadInvalid ? "rgba(255, 107, 114, 0.35)" : "rgba(112, 223, 185, 0.38)";
    const crossColor = isQuadInvalid ? "rgba(255, 107, 114, 0.2)" : "rgba(112, 223, 185, 0.22)";

    ctx.save();

    if (quad) {
      // Dim region outside the 4-corner quadrilateral
      ctx.fillStyle = "rgba(8, 12, 18, 0.45)";
      ctx.beginPath();
      ctx.rect(0, 0, cw, ch);
      ctx.moveTo(quad[0].x, quad[0].y);
      ctx.lineTo(quad[1].x, quad[1].y);
      ctx.lineTo(quad[2].x, quad[2].y);
      ctx.lineTo(quad[3].x, quad[3].y);
      ctx.closePath();
      ctx.fill("evenodd");

      // Rule-of-thirds + center crosshair inside the quad
      const lerpPt = (a: Point, b: Point, t: number): Point => ({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t
      });
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = Math.max(0.75, invScale);
      ctx.beginPath();
      for (const t of [1 / 3, 2 / 3]) {
        const top = lerpPt(quad[0], quad[1], t);
        const bot = lerpPt(quad[3], quad[2], t);
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(bot.x, bot.y);

        const left = lerpPt(quad[0], quad[3], t);
        const right = lerpPt(quad[1], quad[2], t);
        ctx.moveTo(left.x, left.y);
        ctx.lineTo(right.x, right.y);
      }
      ctx.stroke();

      ctx.strokeStyle = crossColor;
      ctx.beginPath();
      const topMid = lerpPt(quad[0], quad[1], 0.5);
      const botMid = lerpPt(quad[3], quad[2], 0.5);
      const leftMid = lerpPt(quad[0], quad[3], 0.5);
      const rightMid = lerpPt(quad[1], quad[2], 0.5);
      ctx.moveTo(topMid.x, topMid.y);
      ctx.lineTo(botMid.x, botMid.y);
      ctx.moveTo(leftMid.x, leftMid.y);
      ctx.lineTo(rightMid.x, rightMid.y);
      ctx.stroke();

      // Quad perimeter
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1.5, 1.75 * invScale);
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      ctx.lineTo(quad[1].x, quad[1].y);
      ctx.lineTo(quad[2].x, quad[2].y);
      ctx.lineTo(quad[3].x, quad[3].y);
      ctx.closePath();
      ctx.stroke();

      // 4 circular draggable corner handles
      const handleRadius = Math.max(4, 6.5 * invScale);
      const strokeW = Math.max(1.2, 2 * invScale);
      for (let i = 0; i < 4; i++) {
        const pt = quad[i];
        const hx = Math.max(handleRadius + strokeW, Math.min(cw - handleRadius - strokeW, pt.x));
        const hy = Math.max(handleRadius + strokeW, Math.min(ch - handleRadius - strokeW, pt.y));
        ctx.beginPath();
        ctx.arc(hx, hy, handleRadius, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = "#0b0f15";
        ctx.stroke();
      }
    } else if (showLensAlignmentGrid) {
      // Fine rectilinear alignment grid for optical lens distortion calibration
      const cols = Math.max(6, Math.min(16, Math.round(cw / 72)));
      const rows = Math.max(6, Math.min(16, Math.round(ch / 72)));
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = Math.max(0.75, invScale);
      ctx.beginPath();
      for (let i = 1; i < cols; i++) {
        const gx = (cw * i) / cols;
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, ch);
      }
      for (let j = 1; j < rows; j++) {
        const gy = (ch * j) / rows;
        ctx.moveTo(0, gy);
        ctx.lineTo(cw, gy);
      }
      ctx.stroke();

      ctx.strokeStyle = crossColor;
      ctx.beginPath();
      ctx.moveTo(cw / 2, 0);
      ctx.lineTo(cw / 2, ch);
      ctx.moveTo(0, ch / 2);
      ctx.lineTo(cw, ch / 2);
      ctx.stroke();
    } else if (hasGeometryDraft || horizonMode) {
      // Alignment grid over the canvas during live straighten/keystone/horizon leveling
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = Math.max(0.75, invScale);
      ctx.beginPath();
      for (let i = 1; i <= 2; i++) {
        const gx = (cw * i) / 3;
        const gy = (ch * i) / 3;
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, ch);
        ctx.moveTo(0, gy);
        ctx.lineTo(cw, gy);
      }
      ctx.stroke();

      // Fine center crosshair
      ctx.strokeStyle = crossColor;
      ctx.beginPath();
      ctx.moveTo(cw / 2, 0);
      ctx.lineTo(cw / 2, ch);
      ctx.moveTo(0, ch / 2);
      ctx.lineTo(cw, ch / 2);
      ctx.stroke();

      // Outer frame highlight
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1.25, 1.5 * invScale);
      const inset = ctx.lineWidth / 2;
      ctx.strokeRect(inset, inset, cw - ctx.lineWidth, ch - ctx.lineWidth);
    }

    // 2-point Horizon Line overlay
    if (horizonMode && horizonLine) {
      const { start, end } = horizonLine;
      ctx.strokeStyle = "#70dfb9";
      ctx.lineWidth = Math.max(1.5, 2 * invScale);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();

      const ptR = Math.max(4, 5.5 * invScale);
      for (const pt of [start, end]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, ptR, 0, Math.PI * 2);
        ctx.fillStyle = "#70dfb9";
        ctx.fill();
        ctx.lineWidth = Math.max(1, 1.8 * invScale);
        ctx.strokeStyle = "#0b0f15";
        ctx.stroke();
      }

      const midX = (start.x + end.x) / 2;
      const midY = (start.y + end.y) / 2 - 14 * invScale;
      const label = `${straightenDeg > 0 ? "+" : ""}${straightenDeg.toFixed(1)}°`;
      const fontSize = Math.max(10, 12 * invScale);
      ctx.font = `600 ${fontSize}px 'DM Mono', monospace`;
      const tw = ctx.measureText(label).width;
      const padX = 6 * invScale;
      const padY = 4 * invScale;
      const bx = Math.max(4, Math.min(cw - tw - padX * 2 - 4, midX - tw / 2 - padX));
      const by = Math.max(4, Math.min(ch - fontSize - padY * 2 - 4, midY - fontSize - padY));
      ctx.fillStyle = "rgba(11, 15, 21, 0.88)";
      ctx.fillRect(bx, by, tw + padX * 2, fontSize + padY * 2);
      ctx.strokeStyle = "#70dfb9";
      ctx.lineWidth = Math.max(1, invScale);
      ctx.strokeRect(bx, by, tw + padX * 2, fontSize + padY * 2);
      ctx.fillStyle = "#70dfb9";
      ctx.textBaseline = "top";
      ctx.fillText(label, bx + padX, by + padY);
    }

    ctx.restore();
  }

  const undoEditMaskRef = useRef<() => void>(() => {});
  const redoEditMaskRef = useRef<() => void>(() => {});

  const ensureEditMaskCanvases = useCallback((w: number, h: number) => {
    if (w <= 0 || h <= 0) return null;
    if (!editMaskBaseCanvasRef.current) {
      editMaskBaseCanvasRef.current = document.createElement("canvas");
    }
    if (!editMaskCanvasRef.current) {
      editMaskCanvasRef.current = document.createElement("canvas");
    }
    const base = editMaskBaseCanvasRef.current;
    const out = editMaskCanvasRef.current;
    if (base.width !== w || base.height !== h) {
      base.width = w;
      base.height = h;
      const bctx = base.getContext("2d", { willReadFrequently: true })!;
      bctx.fillStyle = "white";
      bctx.fillRect(0, 0, w, h);
    }
    if (out.width !== w || out.height !== h) {
      out.width = w;
      out.height = h;
      const octx = out.getContext("2d", { willReadFrequently: true })!;
      octx.fillStyle = "white";
      octx.fillRect(0, 0, w, h);
    }
    return { base, out };
  }, []);

  const getEditMaskProxyDims = useCallback((nativeW: number, nativeH: number) => {
    const stage = stageRef.current;
    return computePreviewProxyDimensions(
      nativeW,
      nativeH,
      stage?.clientWidth,
      stage?.clientHeight,
      window.devicePixelRatio || 1,
      EDIT_MASK_PROXY_MAX_EDGE
    );
  }, []);

  const ensureEditMaskProxyCanvases = useCallback((pw: number, ph: number) => {
    if (pw <= 0 || ph <= 0) return null;
    if (!editMaskProxyBaseCanvasRef.current) {
      editMaskProxyBaseCanvasRef.current = document.createElement("canvas");
    }
    if (!editMaskProxyCanvasRef.current) {
      editMaskProxyCanvasRef.current = document.createElement("canvas");
    }
    if (!editMaskOverlayTintCanvasRef.current) {
      editMaskOverlayTintCanvasRef.current = document.createElement("canvas");
    }
    const proxyBase = editMaskProxyBaseCanvasRef.current;
    const proxyOut = editMaskProxyCanvasRef.current;
    const tintCanvas = editMaskOverlayTintCanvasRef.current;
    if (proxyBase.width !== pw || proxyBase.height !== ph) {
      proxyBase.width = pw;
      proxyBase.height = ph;
      const pbctx = proxyBase.getContext("2d", { willReadFrequently: true })!;
      pbctx.fillStyle = "white";
      pbctx.fillRect(0, 0, pw, ph);
      editMaskProxyBaseSyncedRef.current = false;
    }
    if (proxyOut.width !== pw || proxyOut.height !== ph) {
      proxyOut.width = pw;
      proxyOut.height = ph;
      const poctx = proxyOut.getContext("2d", { willReadFrequently: true })!;
      poctx.fillStyle = "white";
      poctx.fillRect(0, 0, pw, ph);
    }
    if (tintCanvas.width !== pw || tintCanvas.height !== ph) {
      tintCanvas.width = pw;
      tintCanvas.height = ph;
      editMaskOverlayTintImgRef.current = null;
    }
    return { proxyBase, proxyOut, tintCanvas };
  }, []);

  const syncEditMaskProxyFromCanvas = useCallback(
    (srcCanvas: HTMLCanvasElement, nativeW: number, nativeH: number) => {
      const { width: pw, height: ph } = getEditMaskProxyDims(nativeW, nativeH);
      const proxies = ensureEditMaskProxyCanvases(pw, ph);
      if (!proxies) return null;
      const poctx = proxies.proxyOut.getContext("2d", { willReadFrequently: true })!;
      poctx.fillStyle = "white";
      poctx.fillRect(0, 0, pw, ph);
      poctx.imageSmoothingEnabled = true;
      poctx.imageSmoothingQuality = "high";
      poctx.drawImage(srcCanvas, 0, 0, srcCanvas.width, srcCanvas.height, 0, 0, pw, ph);
      return proxies.proxyOut;
    },
    [ensureEditMaskProxyCanvases, getEditMaskProxyDims]
  );

  const ensureEditMaskProxyBaseSynced = useCallback(
    (baseCanvas: HTMLCanvasElement, nativeW: number, nativeH: number) => {
      const { width: pw, height: ph } = getEditMaskProxyDims(nativeW, nativeH);
      const proxies = ensureEditMaskProxyCanvases(pw, ph);
      if (!proxies) return null;
      let didSync = false;
      if (!editMaskProxyBaseSyncedRef.current) {
        const pbctx = proxies.proxyBase.getContext("2d", { willReadFrequently: true })!;
        pbctx.fillStyle = "white";
        pbctx.fillRect(0, 0, pw, ph);
        pbctx.imageSmoothingEnabled = true;
        pbctx.imageSmoothingQuality = "high";
        pbctx.drawImage(baseCanvas, 0, 0, baseCanvas.width, baseCanvas.height, 0, 0, pw, ph);
        editMaskProxyBaseSyncedRef.current = true;
        didSync = true;
      }
      return { ...proxies, pw, ph, didSync };
    },
    [ensureEditMaskProxyCanvases, getEditMaskProxyDims]
  );

  const syncEditMaskHistoryFlags = useCallback(() => {
    setEditMaskCanUndo(editMaskCommandIdxRef.current > 0);
    setEditMaskCanRedo(editMaskCommandIdxRef.current < editMaskCommandsRef.current.length);
  }, []);

  const paintEditMaskOverlay = useCallback(() => {
    const overlay = overlayCanvas.current;
    if (!overlay) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    const w = overlay.width;
    const h = overlay.height;
    ctx.clearRect(0, 0, w, h);

    if (editMaskShowOverlayRef.current && !editShowBefore && editMaskBoundsRef.current) {
      let proxyMask = editMaskProxyCanvasRef.current;
      const fullMask = editMaskCanvasRef.current;
      if (!proxyMask && fullMask && fullMask.width === w && fullMask.height === h) {
        proxyMask = syncEditMaskProxyFromCanvas(fullMask, w, h);
      }
      if (proxyMask && proxyMask.width > 0 && proxyMask.height > 0) {
        const pw = proxyMask.width;
        const ph = proxyMask.height;
        const proxies = ensureEditMaskProxyCanvases(pw, ph);
        const mctx = proxyMask.getContext("2d", { willReadFrequently: true });
        if (proxies && mctx) {
          const tintCtx = proxies.tintCanvas.getContext("2d");
          if (tintCtx) {
            if (
              !editMaskOverlayTintImgRef.current ||
              editMaskOverlayTintImgRef.current.width !== pw ||
              editMaskOverlayTintImgRef.current.height !== ph
            ) {
              editMaskOverlayTintImgRef.current = tintCtx.createImageData(pw, ph);
            }
            const src = mctx.getImageData(0, 0, pw, ph);
            tintMaskRgbaToOverlay(src.data, editMaskOverlayTintImgRef.current.data);
            tintCtx.putImageData(editMaskOverlayTintImgRef.current, 0, 0);
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(proxies.tintCanvas, 0, 0, pw, ph, 0, 0, w, h);
            ctx.restore();
          }
        }
      }
    }

    const renderedScale = getOverlayRenderedScale();
    if (editLinearGradientRef.current) {
      drawLinearGradientOverlay(ctx, editLinearGradientRef.current, w, h, renderedScale);
    } else if (editRadialGradientRef.current) {
      drawRadialGradientOverlay(ctx, editRadialGradientRef.current, renderedScale);
    }
  }, [editShowBefore, ensureEditMaskProxyCanvases, syncEditMaskProxyFromCanvas]);

  const commitEditMaskProxyResult = useCallback(
    (nativeBounds: Rect | null) => {
      editMaskBoundsRef.current = nativeBounds;
      setHasEditMask(Boolean(nativeBounds));
      invalidateMaskProxy();
      setEditMaskVersion(v => v + 1);
      paintEditMaskOverlay();
    },
    [invalidateMaskProxy, paintEditMaskOverlay]
  );

  const renderRadialEditMaskProxyPreview = useCallback(
    (nativeW: number, nativeH: number, radial: RadialGradientSpec) => {
      const { width: pw, height: ph } = getEditMaskProxyDims(nativeW, nativeH);
      const proxies = ensureEditMaskProxyCanvases(pw, ph);
      if (!proxies) return;
      const poctx = proxies.proxyOut.getContext("2d", { willReadFrequently: true })!;
      const res = renderRadialGradientMaskProxy(
        poctx,
        nativeW,
        nativeH,
        pw,
        ph,
        radial.center,
        radial.radius,
        radial.feather,
        Boolean(radial.inverted),
        {
          radiusX: radial.radiusX,
          radiusY: radial.radiusY,
          rotationDeg: radial.rotationDeg
        }
      );
      commitEditMaskProxyResult(res.nativeBounds);
    },
    [commitEditMaskProxyResult, ensureEditMaskProxyCanvases, getEditMaskProxyDims]
  );

  const renderLinearEditMaskProxyPreview = useCallback(
    (nativeW: number, nativeH: number, linear: LinearGradientSpec, feather: number) => {
      const { width: pw, height: ph } = getEditMaskProxyDims(nativeW, nativeH);
      const proxies = ensureEditMaskProxyCanvases(pw, ph);
      if (!proxies) return;
      const poctx = proxies.proxyOut.getContext("2d", { willReadFrequently: true })!;
      const res = renderLinearGradientMaskProxy(
        poctx,
        nativeW,
        nativeH,
        pw,
        ph,
        linear.start,
        linear.end,
        feather,
        Boolean(linear.inverted)
      );
      commitEditMaskProxyResult(res.nativeBounds);
    },
    [commitEditMaskProxyResult, ensureEditMaskProxyCanvases, getEditMaskProxyDims]
  );

  const renderFeatheredEditMaskProxyPreview = useCallback(
    (baseCanvas: HTMLCanvasElement, nativeW: number, nativeH: number, feather: number) => {
      const synced = ensureEditMaskProxyBaseSynced(baseCanvas, nativeW, nativeH);
      if (!synced) return;
      const poctx = synced.proxyOut.getContext("2d", { willReadFrequently: true })!;
      const res = renderFeatheredMaskProxy(
        synced.proxyBase,
        poctx,
        nativeW,
        nativeH,
        synced.pw,
        synced.ph,
        feather,
        editMaskBaseBoundsRef.current
      );
      commitEditMaskProxyResult(res.nativeBounds);
    },
    [commitEditMaskProxyResult, ensureEditMaskProxyBaseSynced]
  );

  const syncEditMaskOutput = useCallback(
    (featherRadius: number, baseBounds?: Rect | null) => {
      const img = imageCanvas.current;
      if (!img || img.width <= 0 || img.height <= 0) return;
      const canvases = ensureEditMaskCanvases(img.width, img.height);
      if (!canvases) return;
      const { base, out } = canvases;
      const octx = out.getContext("2d", { willReadFrequently: true })!;
      octx.drawImage(base, 0, 0);

      if (baseBounds !== undefined) {
        editMaskBaseBoundsRef.current = baseBounds;
      }
      const effectiveBaseBounds =
        baseBounds !== undefined ? baseBounds : editMaskBaseBoundsRef.current;

      let nextBounds: Rect | null;
      if (featherRadius > 0) {
        if (effectiveBaseBounds === null) {
          nextBounds = null;
        } else {
          const res = applyFeatherToCanvas(
            octx,
            out.width,
            out.height,
            featherRadius,
            effectiveBaseBounds
          );
          nextBounds = res.nextBounds;
        }
      } else {
        nextBounds =
          effectiveBaseBounds !== undefined
            ? effectiveBaseBounds
            : scanMaskBoundsFromCanvas(octx, out.width, out.height);
      }

      editMaskFullResDirtyRef.current = false;
      editMaskBoundsRef.current = nextBounds;
      syncEditMaskProxyFromCanvas(out, out.width, out.height);
      setHasEditMask(Boolean(nextBounds));
      invalidateMaskProxy();
      setEditMaskVersion(v => v + 1);
      paintEditMaskOverlay();
    },
    [ensureEditMaskCanvases, invalidateMaskProxy, paintEditMaskOverlay, syncEditMaskProxyFromCanvas]
  );

  const flushPendingEditMaskFullResCommit = useCallback(() => {
    if (editMaskRafRef.current !== null) {
      cancelAnimationFrame(editMaskRafRef.current);
      editMaskRafRef.current = null;
    }
    if (!editMaskFullResDirtyRef.current) return;
    editMaskFullResDirtyRef.current = false;

    const img = imageCanvas.current;
    if (!img || img.width <= 0 || img.height <= 0) return;
    const canvases = ensureEditMaskCanvases(img.width, img.height);
    if (!canvases) return;

    if (editRadialGradientRef.current) {
      const rg = editRadialGradientRef.current;
      const geom = resolveRadialGeometry(rg);
      const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
      const res = applyRadialGradientToCanvas(
        bctx,
        canvases.base.width,
        canvases.base.height,
        rg.center,
        Math.max(geom.rx, geom.ry),
        geom.feather,
        Boolean(rg.inverted),
        {
          radiusX: geom.rx,
          radiusY: geom.ry,
          rotationDeg: geom.rotationDeg
        }
      );
      editMaskBaseBakedFeatherRef.current = rg.feather > 0;
      editMaskProxyBaseSyncedRef.current = false;
      syncEditMaskOutput(0, res.nextBounds);
      return;
    }

    if (editLinearGradientRef.current) {
      const lg = editLinearGradientRef.current;
      const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
      const res = applyLinearGradientToCanvas(
        bctx,
        canvases.base.width,
        canvases.base.height,
        lg.start,
        lg.end,
        editMaskFeatherRef.current,
        Boolean(lg.inverted)
      );
      editMaskBaseBakedFeatherRef.current = editMaskFeatherRef.current > 0;
      editMaskProxyBaseSyncedRef.current = false;
      syncEditMaskOutput(0, res.nextBounds);
      return;
    }

    const postFeather = editMaskBaseBakedFeatherRef.current ? 0 : editMaskFeatherRef.current;
    syncEditMaskOutput(postFeather, editMaskBaseBoundsRef.current);
  }, [ensureEditMaskCanvases, syncEditMaskOutput]);

  flushEditMaskFullResRef.current = flushPendingEditMaskFullResCommit;

  const pushEditMaskCommand = useCallback(
    (cmd: MaskCommand) => {
      const next = editMaskCommandsRef.current.slice(0, editMaskCommandIdxRef.current);
      next.push(cmd);
      const base = editMaskBaseCanvasRef.current;
      if (next.length > MAX_COMMANDS && base) {
        const overflow = next.shift()!;
        const w = base.width;
        const h = base.height;
        if (!editMaskCheckpointRef.current || editMaskCheckpointRef.current.width !== w || editMaskCheckpointRef.current.height !== h) {
          const cp = document.createElement("canvas");
          cp.width = w;
          cp.height = h;
          const cpCtx = cp.getContext("2d", { willReadFrequently: true })!;
          cpCtx.fillStyle = "white";
          cpCtx.fillRect(0, 0, w, h);
          editMaskCheckpointRef.current = cp;
          editMaskCheckpointBoundsRef.current = null;
        }
        if (overflow.kind !== "feather") {
          const cpCtx = editMaskCheckpointRef.current.getContext("2d", { willReadFrequently: true })!;
          drawCommand(cpCtx, overflow, w, h);
          editMaskCheckpointBoundsRef.current = undefined;
        }
      }
      editMaskCommandsRef.current = next;
      editMaskCommandIdxRef.current = next.length;
      syncEditMaskHistoryFlags();
    },
    [syncEditMaskHistoryFlags]
  );

  const replayEditMask = useCallback(
    (count: number) => {
      if (editMaskRafRef.current !== null) {
        cancelAnimationFrame(editMaskRafRef.current);
        editMaskRafRef.current = null;
      }
      editMaskFullResDirtyRef.current = false;
      editMaskProxyBaseSyncedRef.current = false;
      const img = imageCanvas.current;
      if (!img || img.width <= 0 || img.height <= 0) return;
      const canvases = ensureEditMaskCanvases(img.width, img.height);
      if (!canvases) return;
      const { base } = canvases;
      const bctx = base.getContext("2d", { willReadFrequently: true })!;
      const cappedCount = Math.max(0, Math.min(count, MAX_COMMANDS, editMaskCommandsRef.current.length));
      const cmds = editMaskCommandsRef.current.slice(0, cappedCount);

      const nonFeatherCmds: MaskCommand[] = [];
      let targetFeather = 0;
      let lastLinear = null as LinearGradientSpec | null;
      let lastRadial = null as RadialGradientSpec | null;
      let hasBakedGradientFeather = false;

      for (const cmd of cmds) {
        if (cmd.kind === "feather") {
          targetFeather = cmd.radius;
          hasBakedGradientFeather = false;
        } else {
          nonFeatherCmds.push(cmd);
          if (cmd.kind === "linearGradient") {
            const linFeather = cmd.feather ?? 0;
            lastLinear = { start: cmd.start, end: cmd.end, inverted: Boolean(cmd.inverted) };
            lastRadial = null;
            targetFeather = linFeather;
            hasBakedGradientFeather = linFeather > 0;
          } else if (cmd.kind === "radialGradient") {
            const rx = Math.max(MIN_RADIAL_RADIUS, cmd.radiusX ?? cmd.radius);
            const ry = Math.max(MIN_RADIAL_RADIUS, cmd.radiusY ?? cmd.radius);
            lastRadial = {
              center: cmd.center,
              radius: Math.max(rx, ry),
              radiusX: rx,
              radiusY: ry,
              rotationDeg: normalizeRotationDeg(cmd.rotationDeg ?? 0),
              feather: cmd.feather,
              inverted: Boolean(cmd.inverted)
            };
            lastLinear = null;
            targetFeather = cmd.feather;
            hasBakedGradientFeather = cmd.feather > 0;
          } else if (cmd.kind === "clear") {
            lastLinear = null;
            lastRadial = null;
            targetFeather = 0;
            hasBakedGradientFeather = false;
          } else if (cmd.kind === "replaceMask") {
            lastLinear = null;
            lastRadial = null;
            hasBakedGradientFeather = false;
          } else if (cmd.kind === "stroke") {
            lastLinear = null;
            lastRadial = null;
          } else if (cmd.kind === "invert") {
            const curLin: LinearGradientSpec | null = lastLinear;
            const curRad: RadialGradientSpec | null = lastRadial;
            if (curLin) lastLinear = { ...curLin, inverted: !curLin.inverted };
            if (curRad) lastRadial = { ...curRad, inverted: !curRad.inverted };
          }
        }
      }

      const baseBounds = replayMaskCommands(bctx, base.width, base.height, nonFeatherCmds, {
        checkpointMask: editMaskCheckpointRef.current,
        checkpointBounds: editMaskCheckpointRef.current ? editMaskCheckpointBoundsRef.current : null
      });

      editMaskBaseBoundsRef.current = baseBounds;
      editLinearGradientRef.current = lastLinear;
      editRadialGradientRef.current = lastRadial;
      editMaskBaseBakedFeatherRef.current = hasBakedGradientFeather;
      setEditLinearGradient(lastLinear);
      setEditRadialGradient(lastRadial);
      editMaskFeatherRef.current = targetFeather;
      editMaskFeatherCommittedRef.current = targetFeather;
      setEditMaskFeather(targetFeather);
      // Linear and radial gradients bake their own feather into canvases.base; skip post-blur to avoid double-feathering
      const postFeather = lastRadial || lastLinear || hasBakedGradientFeather ? 0 : targetFeather;
      syncEditMaskOutput(postFeather, baseBounds);
      syncEditMaskHistoryFlags();
    },
    [ensureEditMaskCanvases, syncEditMaskHistoryFlags, syncEditMaskOutput]
  );

  const undoEditMask = useCallback(() => {
    if (editMaskCommandIdxRef.current <= 0) return;
    editMaskCommandIdxRef.current -= 1;
    replayEditMask(editMaskCommandIdxRef.current);
  }, [replayEditMask]);

  const redoEditMask = useCallback(() => {
    if (editMaskCommandIdxRef.current >= editMaskCommandsRef.current.length) return;
    editMaskCommandIdxRef.current += 1;
    replayEditMask(editMaskCommandIdxRef.current);
  }, [replayEditMask]);

  undoEditMaskRef.current = undoEditMask;
  redoEditMaskRef.current = redoEditMask;

  const clearEditMask = useCallback(() => {
    if (editMaskRafRef.current !== null) {
      cancelAnimationFrame(editMaskRafRef.current);
      editMaskRafRef.current = null;
    }
    editMaskFullResDirtyRef.current = false;
    editMaskProxyBaseSyncedRef.current = false;
    editMaskBaseBoundsRef.current = null;
    editMaskCheckpointBoundsRef.current = null;
    const img = imageCanvas.current;
    if (!img || img.width <= 0 || img.height <= 0) return;
    const canvases = ensureEditMaskCanvases(img.width, img.height);
    if (!canvases) return;
    const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
    bctx.fillStyle = "white";
    bctx.fillRect(0, 0, canvases.base.width, canvases.base.height);
    editLinearGradientRef.current = null;
    editRadialGradientRef.current = null;
    editMaskBaseBakedFeatherRef.current = false;
    setEditLinearGradient(null);
    setEditRadialGradient(null);
    editMaskFeatherRef.current = 0;
    editMaskFeatherCommittedRef.current = 0;
    setEditMaskFeather(0);
    pushEditMaskCommand({ kind: "clear" });
    syncEditMaskOutput(0, null);
    setMessage("Local Edit mask cleared.");
  }, [ensureEditMaskCanvases, pushEditMaskCommand, syncEditMaskOutput]);

  const invertEditMask = useCallback(() => {
    flushPendingEditMaskFullResCommit();
    const img = imageCanvas.current;
    if (!img || img.width <= 0 || img.height <= 0) return;
    const canvases = ensureEditMaskCanvases(img.width, img.height);
    if (!canvases) return;
    const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
    const invRes = drawCommand(bctx, { kind: "invert" }, canvases.base.width, canvases.base.height);
    const nextBaseBounds = invRes.nextBounds ?? null;
    editMaskBaseBoundsRef.current = nextBaseBounds;
    editMaskProxyBaseSyncedRef.current = false;
    if (editLinearGradientRef.current) {
      const next = { ...editLinearGradientRef.current, inverted: !editLinearGradientRef.current.inverted };
      editLinearGradientRef.current = next;
      setEditLinearGradient(next);
    }
    if (editRadialGradientRef.current) {
      const next = { ...editRadialGradientRef.current, inverted: !editRadialGradientRef.current.inverted };
      editRadialGradientRef.current = next;
      setEditRadialGradient(next);
    }
    pushEditMaskCommand({ kind: "invert" });
    const postFeather =
      editRadialGradientRef.current || editLinearGradientRef.current || editMaskBaseBakedFeatherRef.current
        ? 0
        : editMaskFeatherRef.current;
    syncEditMaskOutput(postFeather, nextBaseBounds);
    setMessage("Local Edit mask inverted.");
  }, [ensureEditMaskCanvases, flushPendingEditMaskFullResCommit, pushEditMaskCommand, syncEditMaskOutput]);

  const copyRestoreMaskToEdit = useCallback(() => {
    if (editMaskRafRef.current !== null) {
      cancelAnimationFrame(editMaskRafRef.current);
      editMaskRafRef.current = null;
    }
    editMaskFullResDirtyRef.current = false;
    editMaskProxyBaseSyncedRef.current = false;
    const restoreMask = maskCanvas.current;
    const img = imageCanvas.current;
    if (!restoreMask || !img || !maskBoundsRef.current) return;
    const canvases = ensureEditMaskCanvases(img.width, img.height);
    if (!canvases) return;
    const w = img.width;
    const h = img.height;
    // Extract compact single-channel mask buffer from Restore mask so Edit never mutates Restore
    let srcData: Uint8ClampedArray;
    if (restoreMask.width === w && restoreMask.height === h) {
      srcData = restoreMask.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
    } else {
      const tmp = document.createElement("canvas");
      tmp.width = w;
      tmp.height = h;
      const tctx = tmp.getContext("2d", { willReadFrequently: true })!;
      tctx.drawImage(restoreMask, 0, 0, w, h);
      srcData = tctx.getImageData(0, 0, w, h).data;
    }
    const maskBytes = new Uint8Array(w * h);
    for (let i = 0; i < maskBytes.length; i++) {
      maskBytes[i] = srcData[i * 4];
    }
    editLinearGradientRef.current = null;
    editRadialGradientRef.current = null;
    editMaskBaseBakedFeatherRef.current = false;
    setEditLinearGradient(null);
    setEditRadialGradient(null);
    const cmd: MaskCommand = { kind: "replaceMask", width: w, height: h, data: maskBytes };
    const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
    const res = drawCommand(bctx, cmd, w, h);
    pushEditMaskCommand(cmd);
    syncEditMaskOutput(editMaskFeatherRef.current, res.nextBounds ?? null);
    setMessage("Copied Restore mask into Edit. Local mask edits stay isolated from Restore.");
  }, [ensureEditMaskCanvases, pushEditMaskCommand, syncEditMaskOutput]);

  const handleEditMaskFeatherChange = useCallback(
    (nextRadius: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(nextRadius)));
      editMaskFeatherRef.current = clamped;
      setEditMaskFeather(clamped);
      editMaskFullResDirtyRef.current = true;

      if (editMaskRafRef.current !== null) {
        cancelAnimationFrame(editMaskRafRef.current);
      }
      editMaskRafRef.current = requestAnimationFrame(() => {
        editMaskRafRef.current = null;
        const img = imageCanvas.current;
        if (!img || img.width <= 0 || img.height <= 0) return;

        if (editRadialGradientRef.current) {
          const nextRad: RadialGradientSpec = { ...editRadialGradientRef.current, feather: clamped };
          editRadialGradientRef.current = nextRad;
          setEditRadialGradient(nextRad);
          editMaskBaseBakedFeatherRef.current = nextRad.feather > 0;
          renderRadialEditMaskProxyPreview(img.width, img.height, nextRad);
          return;
        }

        if (editLinearGradientRef.current) {
          const lg = editLinearGradientRef.current;
          editMaskBaseBakedFeatherRef.current = clamped > 0;
          renderLinearEditMaskProxyPreview(img.width, img.height, lg, clamped);
          return;
        }

        if (editMaskBaseBoundsRef.current || editMaskBoundsRef.current) {
          editMaskBaseBakedFeatherRef.current = false;
          const canvases = ensureEditMaskCanvases(img.width, img.height);
          if (!canvases) return;
          renderFeatheredEditMaskProxyPreview(canvases.base, img.width, img.height, clamped);
        }
      });
    },
    [
      ensureEditMaskCanvases,
      renderFeatheredEditMaskProxyPreview,
      renderLinearEditMaskProxyPreview,
      renderRadialEditMaskProxyPreview
    ]
  );

  const commitEditMaskFeather = useCallback(() => {
    flushPendingEditMaskFullResCommit();
    const val = editMaskFeatherRef.current;
    if (val === editMaskFeatherCommittedRef.current) return;
    editMaskFeatherCommittedRef.current = val;
    if (editRadialGradientRef.current) {
      const rg = editRadialGradientRef.current;
      const geom = resolveRadialGeometry(rg);
      pushEditMaskCommand({
        kind: "radialGradient",
        center: rg.center,
        radius: Math.max(geom.rx, geom.ry),
        radiusX: geom.rx,
        radiusY: geom.ry,
        rotationDeg: geom.rotationDeg,
        feather: val,
        inverted: Boolean(rg.inverted)
      });
    } else if (editLinearGradientRef.current) {
      const lg = editLinearGradientRef.current;
      pushEditMaskCommand({
        kind: "linearGradient",
        start: lg.start,
        end: lg.end,
        feather: val,
        inverted: Boolean(lg.inverted)
      });
    } else if (editMaskBoundsRef.current) {
      pushEditMaskCommand({ kind: "feather", radius: val });
    }
  }, [flushPendingEditMaskFullResCommit, pushEditMaskCommand]);

  const resetEditRadialRotation = useCallback(() => {
    const cur = editRadialGradientRef.current;
    const img = imageCanvas.current;
    if (!cur || !img || img.width <= 0 || img.height <= 0) return;
    const geom = resolveRadialGeometry(cur);
    if (Math.abs(geom.rotationDeg) < 1e-4) return;
    const nextRad: RadialGradientSpec = {
      ...cur,
      radius: Math.max(geom.rx, geom.ry),
      radiusX: geom.rx,
      radiusY: geom.ry,
      rotationDeg: 0
    };
    editRadialGradientRef.current = nextRad;
    setEditRadialGradient(nextRad);
    const canvases = ensureEditMaskCanvases(img.width, img.height);
    if (!canvases) return;
    const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
    const res = applyRadialGradientToCanvas(
      bctx,
      canvases.base.width,
      canvases.base.height,
      nextRad.center,
      nextRad.radius,
      nextRad.feather,
      Boolean(nextRad.inverted),
      {
        radiusX: geom.rx,
        radiusY: geom.ry,
        rotationDeg: 0
      }
    );
    pushEditMaskCommand({
      kind: "radialGradient",
      center: nextRad.center,
      radius: nextRad.radius,
      radiusX: geom.rx,
      radiusY: geom.ry,
      rotationDeg: 0,
      feather: nextRad.feather,
      inverted: Boolean(nextRad.inverted)
    });
    editMaskBaseBakedFeatherRef.current = nextRad.feather > 0;
    editMaskProxyBaseSyncedRef.current = false;
    editMaskFullResDirtyRef.current = false;
    syncEditMaskOutput(0, res.nextBounds);
  }, [ensureEditMaskCanvases, pushEditMaskCommand, syncEditMaskOutput]);

  const showEditMaskOverlay =
    workspace === "edit" &&
    activeEditSection === "color" &&
    !showResult &&
    !cropMode &&
    !showGeometryOverlay &&
    ((editMaskShowOverlay && hasEditMask && !editShowBefore) ||
      Boolean(editLinearGradient) ||
      Boolean(editRadialGradient));

  useEffect(() => {
    editMaskShowOverlayRef.current = editMaskShowOverlay;
  }, [editMaskShowOverlay]);

  useEffect(() => {
    if (
      workspace !== "edit" ||
      showResult ||
      !fileName ||
      cropMode ||
      activeEditSection === "annotate" ||
      activeEditSection === "redact"
    ) {
      return;
    }
    const overlay = overlayCanvas.current;
    if (!overlay) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (showGeometryOverlay) {
      drawGeometryOverlay(ctx, overlay.width, overlay.height);
    } else if (showEditMaskOverlay) {
      paintEditMaskOverlay();
    }
  }, [
    workspace,
    activeEditSection,
    showResult,
    fileName,
    cropMode,
    activeEditSection,
    showGeometryOverlay,
    showEditMaskOverlay,
    editMaskShowOverlay,
    hasEditMask,
    editMaskVersion,
    editLinearGradient,
    editRadialGradient,
    editShowBefore,
    paintEditMaskOverlay,
    hasGeometryDraft,
    showLensAlignmentGrid,
    dewarpEnabled,
    dewarpQuad,
    horizonMode,
    horizonLine,
    straightenDeg,
    verticalKeystone,
    horizontalKeystone,
    geometryError,
    zoom,
    docVersion
  ]);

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

  function handleSelectCropOverlayGuide(next: CropOverlayGuide, announce = false) {
    cropOverlayGuideRef.current = next;
    if (next !== "none") {
      lastActiveCropGuideRef.current = next;
    }
    setCropOverlayGuide(next);
    saveCropOverlayGuide(next);
    const activeCrop = cropRectRef.current;
    if (cropMode && activeCrop) {
      renderCropOverlay(activeCrop);
    }
    if (announce) {
      setMessage(
        next === "none"
          ? "Crop guide hidden."
          : `Crop guide: ${getCropOverlayGuideLabel(next)}.`
      );
    }
  }

  function handleCycleCropOverlayGuide(direction: 1 | -1) {
    const next = cycleCropOverlayGuide(cropOverlayGuideRef.current, direction);
    handleSelectCropOverlayGuide(next, true);
  }

  function handleToggleCropOverlayGuide() {
    const toggled = toggleCropOverlayGuideVisibility(
      cropOverlayGuideRef.current,
      lastActiveCropGuideRef.current
    );
    lastActiveCropGuideRef.current = toggled.lastActive;
    handleSelectCropOverlayGuide(toggled.guide, true);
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

  const canTransformCutout =
    workspace === "cutout" && cutoutActive && !showResult && cutoutInteractionMode === "transform";
  const canPaintCutout =
    workspace === "cutout" && cutoutActive && !showResult && cutoutInteractionMode === "brush";
  const canEditMask =
    workspace === "edit" &&
    activeEditSection === "color" &&
    editMaskTool !== null &&
    !cropMode &&
    !showResult &&
    Boolean(fileName) &&
    !dewarpEnabled &&
    !horizonMode;
  const canPaint = workspace === "restore" || canPaintCutout || canEditMask;
  const canCrop = workspace === "edit" && cropMode && !showResult;
  const canOutpaint = workspace === "expand" && Boolean(fileName) && !showResult;
  const canOverlay = workspace === "edit" && activeEditSection === "overlay" && !showResult && Boolean(fileName);
  const hasActiveOverlayPreview =
    workspace === "edit" && !showResult && !editShowBefore && overlayItems.length > 0;
  const canAnnotate = workspace === "edit" && activeEditSection === "annotate" && !showResult && Boolean(fileName);
  const canRedact = workspace === "edit" && activeEditSection === "redact" && !showResult && Boolean(fileName);
  const canGeometry =
    workspace === "edit" &&
    !showResult &&
    Boolean(fileName) &&
    !cropMode &&
    !canOverlay &&
    !canAnnotate &&
    !canRedact &&
    (dewarpEnabled || horizonMode);
  const canInteractiveEdit = canCrop || canOverlay || canAnnotate || canRedact;
  const isHandPan =
    (workspace === "restore" && !showResult && tool === "hand") ||
    (workspace === "edit" && cropMode && !showResult && cropPanMode);

  const getCutoutSourceDimensions = useCallback((): { w: number; h: number } => {
    const srcCanvas = cutoutSourceCanvasRef.current;
    return {
      w: srcCanvas?.width ?? imageCanvas.current?.width ?? 1,
      h: srcCanvas?.height ?? imageCanvas.current?.height ?? 1
    };
  }, []);

  const getActiveCutoutCanvasDimensions = useCallback((): { w: number; h: number } => {
    const src = getCutoutSourceDimensions();
    const opts = cutoutOptionsRef.current;
    const outW = opts.outputWidth && opts.outputWidth > 0 ? Math.round(opts.outputWidth) : src.w;
    const outH = opts.outputHeight && opts.outputHeight > 0 ? Math.round(opts.outputHeight) : src.h;
    return { w: outW, h: outH };
  }, [getCutoutSourceDimensions]);

  const getCutoutSubjectBounds = useCallback((): CutoutBounds => {
    const { w, h } = getCutoutSourceDimensions();
    return cutoutPreviewCtxRef.current?.getSourceMatteBounds() ?? { x: 0, y: 0, width: w, height: h };
  }, [getCutoutSourceDimensions]);

  const applyCutoutCanvasSize = useCallback(
    (
      nextPresetId: string,
      nextW: number,
      nextH: number,
      opts?: { category?: CutoutCanvasPresetCategory; statusNote?: string }
    ) => {
      const { w: srcW, h: srcH } = getCutoutSourceDimensions();
      const bounds = getCutoutSubjectBounds();
      if (opts?.category) {
        setCutoutCanvasCategory(opts.category);
      }

      if (nextPresetId === "original") {
        setCutoutCanvasPresetId("original");
        setCutoutCanvasWidth(srcW);
        setCutoutCanvasHeight(srcH);
        setCutoutCanvasWidthDraft(String(srcW));
        setCutoutCanvasHeightDraft(String(srcH));
        if (!cutoutTransformManualRef.current) {
          setCutoutTransform({ ...DEFAULT_CUTOUT_TRANSFORM });
        } else {
          setCutoutTransform(prev => computeCenterTransform(bounds, srcW, srcH, prev, srcW, srcH));
        }
        if (opts?.statusNote) setMessage(opts.statusNote);
        return;
      }

      const clamped = clampCutoutCanvasDimensions(nextW, nextH, MAX_SOURCE_PIXELS);
      const wasOriginal = cutoutCanvasPresetId === "original";
      let trimResetNote = "";
      if (cutoutTrimRef.current.enabled) {
        setCutoutTrim(prev => (prev.enabled ? { ...prev, enabled: false } : prev));
        trimResetNote = " Trim to Subject disabled for fixed canvas size.";
      }

      setCutoutCanvasPresetId(nextPresetId);
      setCutoutCanvasWidth(clamped.width);
      setCutoutCanvasHeight(clamped.height);
      setCutoutCanvasWidthDraft(String(clamped.width));
      setCutoutCanvasHeightDraft(String(clamped.height));

      if (wasOriginal || !cutoutTransformManualRef.current) {
        cutoutTransformManualRef.current = false;
        setCutoutTransform(
          computeFitTransform(bounds, srcW, srcH, DEFAULT_CUTOUT_TRANSFORM, 0.88, clamped.width, clamped.height)
        );
      } else {
        setCutoutTransform(prev =>
          computeCenterTransform(bounds, srcW, srcH, prev, clamped.width, clamped.height)
        );
      }

      if (clamped.clamped) {
        setMessage(
          `Canvas size clamped to ${clamped.width.toLocaleString()} × ${clamped.height.toLocaleString()} px (max ${MAX_CUTOUT_CANVAS_EDGE}px per side).${trimResetNote}`
        );
      } else if (opts?.statusNote || trimResetNote) {
        setMessage(`${opts?.statusNote ?? ""}${trimResetNote}`.trim());
      }
    },
    [cutoutCanvasPresetId, getCutoutSourceDimensions, getCutoutSubjectBounds, setMessage]
  );

  const handleSelectCutoutCanvasPreset = useCallback(
    (preset: CutoutCanvasPresetDefinition) => {
      const { w: srcW, h: srcH } = getCutoutSourceDimensions();
      if (preset.width && preset.height) {
        applyCutoutCanvasSize(preset.id, preset.width, preset.height, { category: preset.category });
      } else if (preset.ratioW && preset.ratioH) {
        const resolved = resolveStandardRatioDimensions(
          preset.ratioW,
          preset.ratioH,
          srcW,
          srcH,
          MAX_SOURCE_PIXELS
        );
        applyCutoutCanvasSize(preset.id, resolved.width, resolved.height, { category: preset.category });
      }
    },
    [applyCutoutCanvasSize, getCutoutSourceDimensions]
  );

  const commitCustomCutoutCanvasDimensions = useCallback(
    (rawW: string, rawH: string) => {
      const active = getActiveCutoutCanvasDimensions();
      const parsedW = Number(rawW);
      const parsedH = Number(rawH);
      const nextW = Number.isFinite(parsedW) && parsedW > 0 ? parsedW : active.w;
      const nextH = Number.isFinite(parsedH) && parsedH > 0 ? parsedH : active.h;
      applyCutoutCanvasSize("custom", nextW, nextH, { category: "custom" });
    },
    [applyCutoutCanvasSize, getActiveCutoutCanvasDimensions]
  );

  const handleSwapCutoutCanvasOrientation = useCallback(() => {
    const active = getActiveCutoutCanvasDimensions();
    applyCutoutCanvasSize("custom", active.h, active.w, { category: "custom" });
  }, [applyCutoutCanvasSize, getActiveCutoutCanvasDimensions]);

  const handleToggleCutoutTrim = useCallback(() => {
    const nextEnabled = !cutoutTrimRef.current.enabled;
    setCutoutTrim(prev => ({ ...prev, enabled: nextEnabled }));
    if (nextEnabled && cutoutCanvasPresetId !== "original") {
      applyCutoutCanvasSize("original", 0, 0, {
        statusNote: "Canvas Size reset to Original while Trim to Subject is enabled."
      });
    }
  }, [applyCutoutCanvasSize, cutoutCanvasPresetId]);

  const computeCutoutOverlayMetrics = useCallback(
    (srcW: number, srcH: number, outW: number, outH: number, renderedScale: number) => {
      const bounds = getCutoutSubjectBounds();
      const t = cutoutTransformRef.current;
      const corners = computeTransformedSubjectCorners(bounds, srcW, srcH, t, outW, outH);
      const [tl, tr, br, bl] = corners;
      const center: Point = { x: (tl.x + br.x) / 2, y: (tl.y + br.y) / 2 };
      const topMid: Point = { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 };
      const nx = topMid.x - center.x;
      const ny = topMid.y - center.y;
      const nLen = Math.hypot(nx, ny) || 1;
      const stemPx = OVERLAY_ROTATION_STEM_PX / Math.max(0.05, renderedScale);
      const rotHandle: Point = {
        x: topMid.x + (nx / nLen) * stemPx,
        y: topMid.y + (ny / nLen) * stemPx
      };
      return { bounds, corners, tl, tr, br, bl, center, topMid, rotHandle };
    },
    [getCutoutSubjectBounds]
  );

  const hitTestCutoutTransform = useCallback(
    (p: Point, srcW: number, srcH: number, outW: number, outH: number, renderedScale: number) => {
      const { tl, tr, br, bl, rotHandle } = computeCutoutOverlayMetrics(srcW, srcH, outW, outH, renderedScale);
      const hitR = 13 / Math.max(0.05, renderedScale);
      const hitRSq = hitR * hitR;
      const distSq = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

      if (distSq(p, rotHandle) <= hitRSq) return "rotate" as const;
      if (distSq(p, tl) <= hitRSq) return "scale-tl" as const;
      if (distSq(p, tr) <= hitRSq) return "scale-tr" as const;
      if (distSq(p, br) <= hitRSq) return "scale-br" as const;
      if (distSq(p, bl) <= hitRSq) return "scale-bl" as const;
      return "move" as const;
    },
    [computeCutoutOverlayMetrics]
  );

  const drawCutoutOverlay = useCallback(() => {
    const overlay = overlayCanvas.current;
    if (!overlay || workspace !== "cutout" || !cutoutActive || showResult) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    const w = overlay.width;
    const h = overlay.height;
    const { w: srcW, h: srcH } = getCutoutSourceDimensions();
    ctx.clearRect(0, 0, w, h);

    const showTransformHandles = cutoutInteractionMode === "transform";
    const trim = cutoutTrimRef.current;
    if (!showTransformHandles && !trim.enabled) return;

    const renderedScale = Math.max(0.05, getOverlayRenderedScale());
    const invScale = 1 / renderedScale;
    const { corners, topMid, rotHandle } = computeCutoutOverlayMetrics(srcW, srcH, w, h, renderedScale);

    ctx.save();

    // 1. Dashed Trim to Subject preview frame
    if (trim.enabled) {
      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      for (const c of corners) {
        if (c.x < minX) minX = c.x;
        if (c.y < minY) minY = c.y;
        if (c.x > maxX) maxX = c.x;
        if (c.y > maxY) maxY = c.y;
      }
      const outlinePad = cutoutOutlineRef.current.enabled ? cutoutOutlineRef.current.width : 0;
      const pad = Math.max(0, trim.padding) + outlinePad;
      const x0 = Math.max(0, Math.floor(minX - pad));
      const y0 = Math.max(0, Math.floor(minY - pad));
      const x1 = Math.min(w, Math.ceil(maxX + pad));
      const y1 = Math.min(h, Math.ceil(maxY + pad));
      if (x1 > x0 && y1 > y0) {
        ctx.save();
        ctx.strokeStyle = "rgba(187, 202, 191, 0.78)";
        ctx.lineWidth = Math.max(1, 1.25 * invScale);
        ctx.setLineDash([6 * invScale, 4 * invScale]);
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        ctx.setLineDash([]);

        const fontSize = Math.max(10, Math.round(11 * invScale));
        ctx.font = `500 ${fontSize}px 'DM Mono', monospace`;
        const label = `Trim: ${trim.padding}px`;
        const textW = ctx.measureText(label).width;
        const padX = 6 * invScale;
        const padY = 3 * invScale;
        const boxH = fontSize + padY * 2;
        const lx = Math.max(2 * invScale, Math.min(w - textW - padX * 2 - 2 * invScale, x0));
        const ly = y0 - boxH - 4 * invScale >= 2 * invScale ? y0 - boxH - 4 * invScale : y0 + 4 * invScale;
        ctx.fillStyle = "rgba(18, 19, 22, 0.82)";
        ctx.fillRect(lx, ly, textW + padX * 2, boxH);
        ctx.fillStyle = "#bbcabf";
        ctx.textBaseline = "middle";
        ctx.fillText(label, lx + padX, ly + boxH / 2);
        ctx.restore();
      }
    }

    // 2. Transform bounding box, handles, and center snap guides
    if (showTransformHandles) {
      const snap = cutoutSnapGuidesRef.current;
      if (snap.x || snap.y) {
        ctx.save();
        ctx.strokeStyle = "rgba(16, 185, 129, 0.72)";
        ctx.lineWidth = Math.max(1, 1.25 * invScale);
        ctx.setLineDash([5 * invScale, 4 * invScale]);
        if (snap.x) {
          ctx.beginPath();
          ctx.moveTo(w / 2, 0);
          ctx.lineTo(w / 2, h);
          ctx.stroke();
        }
        if (snap.y) {
          ctx.beginPath();
          ctx.moveTo(0, h / 2);
          ctx.lineTo(w, h / 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      renderTransformSelectionHandles(ctx, { corners, topMid, rotHandle }, renderedScale, {
        strokeColor: "#10b981"
      });
    }

    ctx.restore();
  }, [computeCutoutOverlayMetrics, cutoutActive, cutoutInteractionMode, getCutoutSourceDimensions, showResult, workspace]);

  useEffect(() => {
    if (workspace === "cutout" && cutoutActive && !showResult) {
      drawCutoutOverlay();
    }
  }, [
    workspace,
    cutoutActive,
    showResult,
    cutoutInteractionMode,
    cutoutTransform,
    cutoutOutline,
    cutoutTrim,
    cutoutCanvasPresetId,
    cutoutCanvasWidth,
    cutoutCanvasHeight,
    cutoutFeather,
    cutoutThreshold,
    cutoutHasTouchup,
    zoom,
    drawCutoutOverlay
  ]);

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
    annotateSliderDirtyRef.current = false;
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

  const commitPendingAnnotateSlider = useCallback(() => {
    if (!annotateSliderDirtyRef.current) return;
    annotateSliderDirtyRef.current = false;
    commitAnnotateStage(annotateItemsRef.current, annotateSelectedIdRef.current);
  }, [commitAnnotateStage]);

  const undoAnnotateStage = useCallback(() => {
    if (annotateHistoryIdxRef.current <= 0) return;
    annotateSliderDirtyRef.current = false;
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
    annotateSliderDirtyRef.current = false;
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
    annotateSliderDirtyRef.current = false;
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

  annotateRedactActionsRef.current = {
    undoAnnotate: undoAnnotateStage,
    redoAnnotate: redoAnnotateStage,
    undoRedact: undoRedactStage,
    redoRedact: redoRedactStage,
    deleteAnnotation: deleteSelectedAnnotation,
    deleteRedaction: deleteSelectedRedaction
  };

  const cancelOverlayRenderFrame = useCallback(() => {
    overlayRenderSchedulerRef.current?.cancel();
  }, []);

  const releaseOverlayProxy = useCallback(() => {
    overlayBaseProxyRef.current = releaseOverlayBaseProxy(overlayBaseProxyRef.current);
  }, []);

  const renderOverlayPreview = useCallback((items: readonly OverlayItem[]) => {
    if (editShowBeforeRef.current) return;
    const pCanvas = previewCanvas.current;
    const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    if (!pCanvas || !base || base.width <= 0 || base.height <= 0) return;

    if (items.length === 0) {
      overlayBaseProxyRef.current = releaseOverlayBaseProxy(overlayBaseProxyRef.current);
      if (
        isDefaultAdj(adjRef.current) &&
        !editPreOverlayMetaRef.current &&
        !redactRegionsRef.current.some(r => r.active)
      ) {
        pCanvas.getContext("2d")?.clearRect(0, 0, pCanvas.width, pCanvas.height);
        if (pCanvas.width !== base.width || pCanvas.height !== base.height) {
          pCanvas.width = base.width;
          pCanvas.height = base.height;
        }
      }
      return;
    }

    const preCache = editPreOverlayCanvasRef.current;
    const preMeta = editPreOverlayMetaRef.current;
    if (
      preCache &&
      preMeta &&
      preMeta.baseWidth === base.width &&
      preMeta.baseHeight === base.height &&
      preCache.width > 0 &&
      preCache.height > 0
    ) {
      if (!preMeta.activeGeo) {
        renderOverlayPreviewToCanvas(
          pCanvas,
          base.width,
          base.height,
          preCache,
          items,
          item => overlayAssetsRef.current.get(item.id)?.proxyCanvas ?? null
        );
        return;
      }

      const stage = stageRef.current;
      const { width: proxyW, height: proxyH } = computePreviewProxyDimensions(
        base.width,
        base.height,
        stage?.clientWidth,
        stage?.clientHeight,
        window.devicePixelRatio || 1
      );
      if (pCanvas.width !== proxyW || pCanvas.height !== proxyH) {
        pCanvas.width = proxyW;
        pCanvas.height = proxyH;
      }
      const pctx = pCanvas.getContext("2d");
      if (!pctx) return;
      pctx.save();
      pctx.imageSmoothingEnabled = true;
      pctx.imageSmoothingQuality = "high";
      pctx.clearRect(0, 0, proxyW, proxyH);
      const fitScale = Math.min(
        proxyW / Math.max(1, preCache.width),
        proxyH / Math.max(1, preCache.height)
      );
      const drawW = preCache.width * fitScale;
      const drawH = preCache.height * fitScale;
      const drawX = (proxyW - drawW) / 2;
      const drawY = (proxyH - drawH) / 2;
      pctx.drawImage(preCache, 0, 0, preCache.width, preCache.height, drawX, drawY, drawW, drawH);
      pctx.scale(proxyW / base.width, proxyH / base.height);
      renderOverlaysToContext(
        pctx,
        items,
        item => overlayAssetsRef.current.get(item.id)?.proxyCanvas ?? null
      );
      pctx.restore();
      return;
    }

    const stage = stageRef.current;
    const { width: proxyW, height: proxyH } = computePreviewProxyDimensions(
      base.width,
      base.height,
      stage?.clientWidth,
      stage?.clientHeight,
      window.devicePixelRatio || 1
    );

    const cached = ensureOverlayBaseProxy(
      overlayBaseProxyRef.current,
      base,
      docVersionRef.current,
      proxyW,
      proxyH
    );
    overlayBaseProxyRef.current = cached;
    if (!cached) return;

    renderOverlayPreviewToCanvas(
      pCanvas,
      base.width,
      base.height,
      cached.canvas,
      items,
      item => overlayAssetsRef.current.get(item.id)?.proxyCanvas ?? null
    );
  }, []);

  const renderOverlayHandles = useCallback((items: readonly OverlayItem[], selectedId: string | null) => {
    if (!canOverlay) return;
    const overlay = overlayCanvas.current;
    if (!overlay) return;
    const octx = overlay.getContext("2d");
    if (!octx) return;
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (selectedId) {
      const sel = items.find(i => i.id === selectedId);
      if (sel) {
        renderOverlaySelectionHandles(octx, sel, getOverlayRenderedScale());
      }
    }
  }, [canOverlay, getOverlayRenderedScale]);

  overlayRenderHandlersRef.current = {
    preview: () => renderOverlayPreview(overlayItemsRef.current),
    handles: () => renderOverlayHandles(overlayItemsRef.current, overlaySelectedIdRef.current)
  };

  useEffect(() => {
    if (!hasActiveOverlayPreview) {
      cancelOverlayRenderFrame();
      releaseOverlayProxy();
      return;
    }
    return () => {
      cancelOverlayRenderFrame();
    };
  }, [hasActiveOverlayPreview, cancelOverlayRenderFrame, releaseOverlayProxy]);

  useEffect(() => {
    if (!canOverlay) return;
    renderOverlayHandles(overlayItemsRef.current, overlaySelectedId);
  }, [canOverlay, overlayItems, overlaySelectedId, canvasDisplayScale, zoom, renderOverlayHandles]);

  useEffect(() => {
    if (!canOverlay) return;
    const sel = overlayItems.find(i => i.id === overlaySelectedId) ?? null;
    syncOverlaySliderDom(sel);
  }, [canOverlay, overlayItems, overlaySelectedId]);

  useEffect(() => {
    if (canAnnotate) {
      renderAnnotateOverlay(annotateItems, annotateSelectedId);
    } else if (canRedact) {
      renderRedactOverlayCanvas(redactRegions, redactSelectedId);
    }
  }, [
    canAnnotate,
    canRedact,
    annotateItems,
    annotateSelectedId,
    redactRegions,
    redactSelectedId,
    canvasDisplayScale,
    zoom,
    renderAnnotateOverlay,
    renderRedactOverlayCanvas
  ]);

  cancelAccidentalStrokeRef.current = () => {
    drawingRef.current = false;
    if (outpaintDragRef.current) {
      outpaintDragRef.current = null;
      setOutpaintDraftBorders(null);
      setOutpaintDragMode("idle");
      setOutpaintClamped(false);
    }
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
    } else if (!canPaintCutout && isRetouchEditorTool(tool)) {
      const active = retouchActiveRef.current;
      retouchActiveRef.current = null;
      if (active && imageCanvas.current) {
        restoreRetouchRegion(imageCanvas.current, active.committedCanvas, active.strokeBounds);
      }
      if (tool === "clone" || tool === "heal") {
        renderRetouchOverlay();
      }
    }
  };

  const isSourceRetouchTool = workspace === "restore" && (tool === "clone" || tool === "heal");
  const isTonalRetouchTool = workspace === "restore" && isTonalBrushTool(tool);
  const isRetouchTool = isSourceRetouchTool || isTonalRetouchTool;
  const activeRetouchSettings = tool === "heal" ? retouchSettings.heal : retouchSettings.clone;
  const activeBrushSize =
    tool === "clone" || tool === "heal"
      ? activeRetouchSettings.brush
      : isTonalBrushTool(tool)
        ? tonalSettings[tool].brush
        : brush;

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
      const hasActiveSegmentDraft =
        tool === "object" &&
        (segmentPointsRef.current.length > 0 ||
          Boolean(segmentPreviewPatchRef.current) ||
          Boolean(segmentHoverPreviewRef.current));
      if (!hasActiveSegmentDraft) {
        paintOverlay(null);
      }
    }
  }, [docVersion, paintOverlay, renderRetouchOverlay, showResult, tool, workspace, retouchSource]);

  const brushCursorEnabled = shouldShowBrushCursor({
    workspace,
    tool,
    cutoutActive: cutoutActive && cutoutInteractionMode === "brush",
    editMaskTool: canEditMask ? editMaskTool : null,
    lensBlurBrushActive: isLensBlurBrushActive,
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
      cutoutActive: cutoutActive && cutoutInteractionMode === "brush",
      editMaskTool: canEditMask ? editMaskTool : null,
      lensBlurBrushActive: isLensBlurBrushActive,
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

    const activeBrushSize =
      workspace === "cutout"
        ? cutoutBrushSize
        : canEditMask
          ? editMaskBrushSize
          : isLensBlurBrushActive
            ? lensBlurBrushSize
            : brush;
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
  }, [altDown, brush, busy, canEditMask, cutoutActive, cutoutBrushSize, cutoutInteractionMode, editMaskBrushSize, editMaskTool, fileName, isLensBlurBrushActive, lensBlurBrushSize, pickingRetouchSource, showResult, spaceDown, tool, workspace]);

  syncBrushCursorRef.current = syncBrushCursor;

  useEffect(() => {
    syncBrushCursor();
  }, [syncBrushCursor, zoom, pan, dimensions]);

  const redrawComparisonCanvases = useCallback(() => {
    if (!showResult || compareRevision <= 0) return;
    const isSnapshotCompare = comparisonSource === "snapshot";
    const beforeSrc = isSnapshotCompare ? snapshotBeforeCanvasRef.current : beforeCanvasRef.current;
    const afterSrc = isSnapshotCompare ? snapshotAfterCanvasRef.current : resultCanvasRef.current;
    if (!beforeSrc || !afterSrc) return;
    const stage = stageRef.current;
    const stageW = stage?.clientWidth ?? 0;
    const stageH = stage?.clientHeight ?? 0;
    const dpr = window.devicePixelRatio || 1;
    const activeZoom = zoomRef.current;

    if (compareLayout === "slider") {
      drawComparisonCanvas(beforeSrc, compareBeforeCanvasRef.current, stageW, stageH, dpr, activeZoom);
      drawComparisonCanvas(afterSrc, compareAfterCanvasRef.current, stageW, stageH, dpr, activeZoom);
    } else if (compareLayout === "side") {
      if (holdingOriginal) {
        drawComparisonCanvas(beforeSrc, holdingOriginalCanvasRef.current, stageW, stageH, dpr, activeZoom);
      } else {
        const halfW = stageW > 10 ? (stageW - 10) / 2 : stageW;
        drawComparisonCanvas(beforeSrc, sideBeforeCanvasRef.current, halfW, stageH, dpr, activeZoom);
        drawComparisonCanvas(afterSrc, sideAfterCanvasRef.current, halfW, stageH, dpr, activeZoom);
      }
    }
  }, [showResult, compareRevision, compareLayout, holdingOriginal, comparisonSource]);

  redrawComparisonCanvasesRef.current = redrawComparisonCanvases;

  useLayoutEffect(() => {
    redrawComparisonCanvases();
  }, [redrawComparisonCanvases, zoom]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncBrushCursorRef.current();
      redrawComparisonCanvasesRef.current();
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

  function drawCutoutTouchupStroke(pts: Point[], brushSizeOverride?: number) {
    const tCanvas = cutoutTouchupCanvasRef.current;
    if (!tCanvas || pts.length === 0) return;
    const ctx = tCanvas.getContext("2d", { willReadFrequently: true })!;
    const isKeep = cutoutBrushMode === "keep";
    const size = brushSizeOverride ?? cutoutBrushSize;
    drawStrokePath(ctx, pts, size, isKeep, 75, 100);
    cutoutHasTouchupRef.current = true;
    cutoutFullResDirtyRef.current = true;
    cutoutPreviewCtxRef.current?.invalidateTouchup();
    if (!cutoutHasTouchup) setCutoutHasTouchup(true);
    if (cutoutRafRef.current === null) {
      cutoutRafRef.current = requestAnimationFrame(() => {
        cutoutRafRef.current = null;
        renderCutoutPreview(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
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
    requestId: number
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

    const worker = getMaskWorker();
    return sendMaskWorkerSourceRequest({
      worker,
      getCurrentImageVersion: () => sourceImageVersionRef.current,
      syncSourceImage: (_worker, imageVersion) => syncWorkerSourceImage(worker, base, imageVersion),
      onResetWorkerImageVersion: () => {
        workerImageVersionRef.current = -1;
      },
      buildRequest: imageVersion => ({
        type: isContiguous ? "floodFill" : "colorRange",
        requestId,
        imageVersion,
        seedX,
        seedY,
        tolerance: tol
      })
    }).then(msg => (msg.rect && msg.data ? { rect: msg.rect, data: new Uint8Array(msg.data) } : null));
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

  function computeDefectDetection(
    base: HTMLCanvasElement,
    options: DefectDetectionOptions,
    requestId: number
  ): Promise<DefectDetectionResult> {
    return executeDefectDetection({
      base,
      options,
      requestId,
      getMaskWorker,
      syncWorkerSourceImage,
      getSourceImageVersion: () => sourceImageVersionRef.current,
      resetWorkerImageVersion: () => {
        workerImageVersionRef.current = -1;
      }
    });
  }

  function ensureDustPreMaskSnapshot(): boolean {
    const mask = maskCanvas.current;
    if (!mask) return false;
    if (!dustPreMaskRef.current) {
      const snap = document.createElement("canvas");
      snap.width = mask.width;
      snap.height = mask.height;
      snap.getContext("2d")!.drawImage(mask, 0, 0);
      dustPreMaskRef.current = snap;
      const preBounds = maskBoundsRef.current ? { ...maskBoundsRef.current } : null;
      dustPreBoundsRef.current = preBounds;
      setDustCanScopeToMask(Boolean(preBounds));
      if (!showMaskRef.current) {
        showMaskRef.current = true;
        setShowMask(true);
      }
    }
    return true;
  }

  async function flushPendingDustPreview() {
    if (dustInFlightRef.current) return;
    const params = dustPendingParamsRef.current;
    if (!params) return;
    dustPendingParamsRef.current = null;

    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    if (!base || !mask || busyRef.current || showResultRef.current) {
      setDustScanning(false);
      return;
    }
    if (!ensureDustPreMaskSnapshot()) {
      setDustScanning(false);
      return;
    }
    const preMask = dustPreMaskRef.current!;
    const preBounds = dustPreBoundsRef.current;

    const requestId = ++maskReqIdRef.current;
    const activeDocId = docIdRef.current;
    dustInFlightRef.current = true;
    dustInFlightReqIdRef.current = requestId;
    setDustScanning(true);

    try {
      const scopeRect = params.scopeToMask && preBounds ? preBounds : null;
      const result = await computeDefectDetection(
        base,
        {
          polarity: params.polarity,
          sensitivity: params.sensitivity,
          maxSize: params.maxSize,
          scratchBoost: params.scratchBoost,
          scopeRect
        },
        requestId
      );
      if (
        requestId !== maskReqIdRef.current ||
        activeDocId !== docIdRef.current ||
        dustPreMaskRef.current !== preMask
      ) {
        return;
      }

      const mctx = mask.getContext("2d", { willReadFrequently: true })!;
      const prevRect = dustLastPreviewRectRef.current;
      const nextRect = result.patch ? clampRect(result.patch.rect, mask.width, mask.height) : null;
      const dirtyRect =
        prevRect && nextRect ? mergeBounds(prevRect, nextRect) : prevRect ?? nextRect;

      if (dirtyRect) {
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
      }

      let appliedRect: Rect | null = null;
      if (result.patch) {
        appliedRect = applyMaskPatchToCanvas(mctx, mask.width, mask.height, result.patch, params.mode);
      }
      dustPreviewPatchRef.current = result.patch;
      dustLastPreviewRectRef.current = appliedRect;
      setDustRegionCount(result.regionCount);
      setDustHasPreview(Boolean(result.patch));

      if (appliedRect) {
        if (params.mode === "add") {
          setMaskBounds(mergeBounds(preBounds, appliedRect));
        } else {
          recomputeBoundsFromMask(preBounds);
        }
      } else {
        setMaskBounds(preBounds);
      }
      paintOverlay(dirtyRect ?? null);
    } catch {
      // Ignore superseded or failed live-preview scans
    } finally {
      if (dustInFlightReqIdRef.current === requestId) {
        dustInFlightRef.current = false;
        dustInFlightReqIdRef.current = 0;
        setDustScanning(false);
      }
      if (dustPendingParamsRef.current !== null && activeDocId === docIdRef.current) {
        void flushPendingDustPreview();
      }
    }
  }

  function scheduleDustPreview(params: {
    polarity: DefectPolarity;
    sensitivity: number;
    maxSize: number;
    scratchBoost: boolean;
    mode: SelectionMode;
    scopeToMask: boolean;
  }) {
    if (!imageCanvas.current || !maskCanvas.current || busyRef.current || showResultRef.current) {
      return;
    }
    dustPendingParamsRef.current = params;
    setDustScanning(true);
    if (dustInFlightRef.current) {
      return;
    }
    if (dustRafRef.current === null) {
      dustRafRef.current = requestAnimationFrame(() => {
        dustRafRef.current = null;
        void flushPendingDustPreview();
      });
    }
  }

  function resetDustPreview() {
    if (busy) return;
    clearDustDraft(true);
    setDustPolarity("both");
    setDustSensitivity(62);
    setDustMaxSize(6);
    setDustScratchBoost(true);
    setDustScopeToMask(false);
    setMessage("Dust & Scratches preview reset.");
  }

  function applyDustPreviewMask() {
    const patch = dustPreviewPatchRef.current;
    const mask = maskCanvas.current;
    if (!patch || !mask || busy) return;
    const appliedRect = dustLastPreviewRectRef.current ?? clampRect(patch.rect, mask.width, mask.height);
    const preBounds = dustPreBoundsRef.current;
    const count = dustRegionCount;
    const mode = selectionMode;
    if (appliedRect) {
      if (mode === "add") {
        setMaskBounds(mergeBounds(preBounds, appliedRect));
      } else {
        recomputeBoundsFromMask(preBounds);
      }
    }
    pushCommand({ kind: "patch", rect: patch.rect, data: patch.data, mode });
    clearDustDraft(false);
    paintOverlay(null);
    setStatus("ready");
    setMessage(
      mode === "add"
        ? `Applied ${count} detected defect region${count === 1 ? "" : "s"} to mask · Ready for Restore or Eraser refinement.`
        : `Subtracted ${count} detected defect region${count === 1 ? "" : "s"} from mask.`
    );
  }

  async function runMorphOp(op: MorphOp) {
    const mask = maskCanvas.current;
    if (!mask || !fileName || busy || showResult) return;
    const currentBounds = maskBoundsRef.current;
    if (!currentBounds) {
      setMessage("Select a mask region first before refining.");
      return;
    }

    if (dustPreMaskRef.current || dustPreviewPatchRef.current) {
      clearDustDraft(true);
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
      const res = await sendMaskWorkerRequest(
        getMaskWorker(),
        {
          type: "morph",
          requestId,
          roiRgba: roiBuf,
          dirtyRect,
          op,
          radius: r
        },
        {
          transfer: [roiBuf],
          onWorkerError: () => {
            workerImageVersionRef.current = -1;
          }
        }
      );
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
        canOutpaint,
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
        exitEditBeforeMode();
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
    setConfirmDeletePresetId(null);
    setPresetEditorMode(null);
    setMessage(`Deleted custom preset "${target.name}".`);
  }

  function triggerTextFileDownload(content: string, filename: string, mimeType: string) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleImportLutFile(
    file: File,
    options?: { targetId?: string; target?: "edit" | "batch" }
  ) {
    setLutError(null);
    try {
      if (file.size > MAX_CUBE_LUT_FILE_BYTES) {
        throw new Error(
          `The .cube file is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum supported size is ${MAX_CUBE_LUT_FILE_BYTES / (1024 * 1024)} MB.`
        );
      }
      const text = await file.text();
      const parsed = parseCubeLut(text, file.name);
      const stored = await importCubeLutToStorage(parsed, { id: options?.targetId });
      const nextLibrary = await listLut3Ds();
      setLutLibrary(nextLibrary);
      setLutCacheVersion(v => v + 1);

      const target = options?.target ?? "edit";
      if (target === "batch") {
        const nextIntensity = batchRecipe.color.adjustments.lut?.intensity ?? 100;
        handleBatchRecipeChange({
          ...batchRecipe,
          color: {
            ...batchRecipe.color,
            enabled: true,
            adjustments: {
              ...batchRecipe.color.adjustments,
              lut: {
                id: stored.record.id,
                name: stored.record.name,
                contentHash: stored.record.contentHash,
                intensity: nextIntensity
              }
            }
          }
        });
      } else {
        setAdj(prev => ({
          ...prev,
          lut: {
            id: stored.record.id,
            name: stored.record.name,
            contentHash: stored.record.contentHash,
            intensity: prev.lut ? prev.lut.intensity : 100
          }
        }));
        exitEditBeforeMode();
      }

      setMessage(
        stored.warning
          ? `Loaded 3D LUT "${stored.record.name}" (${stored.record.size}³). ${stored.warning}`
          : stored.deduplicated
          ? `Applied existing 3D LUT "${stored.record.name}" (${stored.record.size}³).`
          : `Imported 3D LUT "${stored.record.name}" (${stored.record.size}³) into library.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to parse .cube 3D LUT file.";
      setLutError(msg);
      setMessage(msg);
      if (options?.target === "batch") {
        throw err;
      }
    }
  }

  async function handleDeleteLutFromLibrary(id: string) {
    const target = lutLibrary.find(item => item.id === id);
    await deleteLut3D(id);
    const nextLibrary = await listLut3Ds();
    setLutLibrary(nextLibrary);
    setLutCacheVersion(v => v + 1);
    if (adj.lut?.id === id) {
      setAdj(prev => {
        const next = { ...prev };
        delete next.lut;
        return next;
      });
    }
    if (target) {
      setMessage(`Deleted 3D LUT "${target.name}" from library.`);
    }
  }

  function handleExportCubeLut() {
    const baseName = matchedCustomPreset?.name || adj.lut?.name || "Kroma Studio Grade";
    const slug =
      baseName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "kroma-grade";
    const cubeText = exportAdjustmentsToCubeLut(adj, { title: baseName, size: 33 });
    triggerTextFileDownload(cubeText, `${slug}.cube`, "text/plain;charset=utf-8");
    setMessage(`Exported 33×33×33 .cube LUT "${slug}.cube".`);
  }

  async function handleExportColorPresetBundle() {
    setPresetTransferError(null);
    const presetsToExport =
      customPresets.length > 0
        ? customPresets
        : [createCustomPreset(matchedCustomPreset?.name || "Current Grade", adj)];
    const bundle = await exportColorPresetsBundle(presetsToExport);
    triggerTextFileDownload(
      JSON.stringify(bundle, null, 2),
      "kroma-color-presets.json",
      "application/json;charset=utf-8"
    );
    setMessage(
      `Exported ${bundle.presets.length} color preset${bundle.presets.length === 1 ? "" : "s"}${
        bundle.luts.length > 0 ? ` with ${bundle.luts.length} embedded 3D LUT${bundle.luts.length === 1 ? "" : "s"}` : ""
      }.`
    );
  }

  async function handleImportColorPresetBundle(file: File) {
    setPresetTransferError(null);
    try {
      if (file.size > MAX_PRESET_BUNDLE_BYTES) {
        throw new Error(
          `Color preset bundle is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum supported size is ${MAX_PRESET_BUNDLE_BYTES / (1024 * 1024)} MB.`
        );
      }
      const text = await file.text();
      const result = await importColorPresetsBundle(text, customPresets);
      setCustomPresets(result.presets);
      saveCustomPresets(result.presets);
      const nextLibrary = await listLut3Ds();
      setLutLibrary(nextLibrary);
      setLutCacheVersion(v => v + 1);
      if (result.importedPresets.length > 0) {
        setAdj(sanitizeAdjustments(result.importedPresets[0].adjustments));
        exitEditBeforeMode();
      }
      const missingNote =
        result.missingLutIds.length > 0
          ? ` (${result.missingLutIds.length} referenced LUT missing — re-attach in LUT tab)`
          : "";
      setMessage(
        `Imported ${result.importedPresets.length} preset${result.importedPresets.length === 1 ? "" : "s"}${
          result.importedLutCount > 0 ? ` and ${result.importedLutCount} 3D LUT${result.importedLutCount === 1 ? "" : "s"}` : ""
        }.${missingNote}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to import preset bundle.";
      setPresetTransferError(msg);
      setMessage(msg);
    }
  }

  function blitRetouchTilePatch(
    ctx: CanvasRenderingContext2D,
    tileCache: RetouchTileCache,
    dirty: Rect
  ) {
    const patch = new ImageData(dirty.w, dirty.h);
    tileCache.readWorkingRect(dirty, patch.data);
    ctx.putImageData(patch, dirty.x, dirty.y);
  }

  function beginRetouchStroke(
    e: React.PointerEvent<HTMLCanvasElement>,
    strokeTool: RetouchTool,
    p: Point,
    applyInitialDab: (tileCache: RetouchTileCache) => { dirty: Rect | null; offsetX?: number; offsetY?: number }
  ): boolean {
    const base = imageCanvas.current;
    if (!base) return false;
    const bctx = base.getContext("2d");
    if (!bctx) return false;

    const w = base.width;
    const h = base.height;
    if (w <= 0 || h <= 0) return false;

    let committedCanvas = getCommittedCanvas();
    if (!committedCanvas || committedCanvas === base) {
      const clone = document.createElement("canvas");
      clone.width = w;
      clone.height = h;
      clone.getContext("2d")!.drawImage(base, 0, 0);
      committedCanvas = clone;
    }
    const committedCtx = committedCanvas.getContext("2d", { willReadFrequently: true });
    if (!committedCtx) return false;

    clearActiveSeed();
    drawingRef.current = true;
    strokeStartTimeRef.current = performance.now();
    activeDrawingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);

    const tileCache = new RetouchTileCache(w, h, createCanvasTileReader(committedCtx));
    const { dirty, offsetX = 0, offsetY = 0 } = applyInitialDab(tileCache);
    if (dirty) {
      blitRetouchTilePatch(bctx, tileCache, dirty);
    }

    retouchActiveRef.current = {
      tool: strokeTool,
      width: w,
      height: h,
      offsetX,
      offsetY,
      committedCanvas,
      tileCache,
      strokeBounds: dirty,
      lastPt: p,
      docId: docIdRef.current
    };
    return true;
  }

  function continueRetouchStroke(
    p: Point,
    applySegment: (active: NonNullable<typeof retouchActiveRef.current>, prev: Point) => Rect | null,
    guard?: (active: NonNullable<typeof retouchActiveRef.current>) => boolean
  ): boolean {
    const active = retouchActiveRef.current;
    const base = imageCanvas.current;
    if (!active || !base || (guard && !guard(active))) return false;
    const prev = active.lastPt;
    const dx = p.x - prev.x;
    const dy = p.y - prev.y;
    if (dx * dx + dy * dy < 2) return false;

    const dirty = applySegment(active, prev);
    active.lastPt = p;
    if (dirty) {
      active.strokeBounds = mergeBounds(active.strokeBounds, dirty);
      const bctx = base.getContext("2d");
      if (bctx) {
        blitRetouchTilePatch(bctx, active.tileCache, dirty);
      }
    }
    return true;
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
    if (isFacePickerOverlayActive && !spaceDown && !isHandPan && e.button === 0) {
      const p = pointerPosition(e);
      const hitIdx = hitTestDetectedFace(
        p,
        detectedFacesRef.current.map(item => item.face),
        getOverlayRenderedScale()
      );
      if (hitIdx >= 0) {
        e.stopPropagation();
        const hitItem = detectedFacesRef.current[hitIdx];
        if (hitItem) {
          if (maskExcludedFaceIdsRef.current.has(hitItem.id)) {
            setFocusedFaceId(hitItem.id);
            setMessage(`Face ${hitItem.id + 1} is outside the painted mask and will be skipped.`);
          } else {
            const nextSelected = !hitItem.selected;
            setDetectedFaces(prev =>
              prev.map(item => (item.id === hitItem.id ? { ...item, selected: nextSelected } : item))
            );
            setFocusedFaceId(hitItem.id);
            setMessage(
              nextSelected
                ? `Face ${hitItem.id + 1} included and focused for tuning.`
                : `Face ${hitItem.id + 1} excluded from restoration.`
            );
          }
        }
        return;
      }
    }
    if (isLensBlurOverlayActive && !spaceDown && !isHandPan && e.button === 0) {
      e.stopPropagation();
      const p = pointerPosition(e);
      const cw = Math.max(1, maskCanvas.current.width);
      const ch = Math.max(1, maskCanvas.current.height);
      const normX = Math.max(0, Math.min(1, p.x / cw));
      const normY = Math.max(0, Math.min(1, p.y / ch));
      lensBlurDraggingRef.current = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors on synthetic events
      }
      const cached = depthMapRef.current;
      if (lensBlurTool === "rack") {
        setLensBlurFocusPoint({ x: normX, y: normY });
        if (cached) {
          const sampled = sampleDepthAt(cached.depth, cached.width, cached.height, normX, normY);
          setLensBlurFocusDepth(Math.round(sampled * 100));
        }
      } else if (cached) {
        let mask = lensBlurRefineMaskRef.current;
        if (!mask || mask.length !== cached.width * cached.height) {
          mask = new Float32Array(cached.width * cached.height);
          lensBlurRefineMaskRef.current = mask;
        }
        const proxy = lensBlurAutoMask ? ensureLensBlurProxy() : null;
        lensBlurLastBrushPtRef.current = { x: normX, y: normY };
        const changed = stampLensBlurRefinementDab(
          mask,
          cached.width,
          cached.height,
          cw,
          ch,
          normX,
          normY,
          lensBlurTool,
          {
            amountPct: lensBlurBrushAmount,
            sizePx: lensBlurBrushSize,
            featherPct: lensBlurBrushFeather,
            flowPct: lensBlurBrushFlow,
            autoMask: lensBlurAutoMask
          },
          proxy?.rgba,
          proxy?.width,
          proxy?.height
        );
        if (changed) {
          if (lensBlurTool !== "erase") {
            setLensBlurHasRefinements(true);
          }
          setLensBlurRefineVersion(v => v + 1);
        }
      }
      return;
    }
    if (spaceDown || e.button === 1 || isHandPan || (!canPaint && !canInteractiveEdit && !canOutpaint && !canGeometry && !canTransformCutout)) {
      return;
    }

    const p = pointerPosition(e);

    if (!canPaintCutout && !canEditMask && canPaint && tool === "object") {
      if (e.button !== 0 && e.button !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      const label: 0 | 1 =
        e.button === 2 || e.altKey ? 0 : segmentPromptMode === "include" ? 1 : 0;
      const hoverSnap = segmentHoverResultRef.current;
      if (
        label === 1 &&
        segmentPointsRef.current.length === 0 &&
        hoverSnap?.preview &&
        Math.hypot(p.x - hoverSnap.x, p.y - hoverSnap.y) <= 6
      ) {
        segmentHoverPendingRef.current = null;
        segmentHoverResultRef.current = null;
        segmentHoverPreviewRef.current = null;
        segmentHoverLastPtRef.current = null;
        const lockedPoints: SegmentPromptPoint[] = [{ x: p.x, y: p.y, label: 1 }];
        segmentPointsRef.current = lockedPoints;
        setSegmentPoints(lockedPoints);
        segmentPreviewPatchRef.current = hoverSnap.preview;
        setSegmentPreviewPatch(hoverSnap.preview);
        if (hoverSnap.preview.isPreview) {
          void startSegmentMaterialize(hoverSnap.preview);
        }
        setStatus("ready");
        setMessage("Object selected · Click ✦ Restore to remove, or click to refine.");
        return;
      }
      const nextPoints: SegmentPromptPoint[] = [...segmentPointsRef.current, { x: p.x, y: p.y, label }];
      void runSegmentForPoints(nextPoints);
      return;
    }

    if (!canPaintCutout && !canEditMask && canPaint && tool === "dustScratch") {
      return;
    }

    if (!canPaintCutout && !canEditMask && canPaint && (tool === "wand" || tool === "colorRange")) {
      const effectiveMode: SelectionMode = e.altKey ? "subtract" : selectionMode;
      void runSelectionAtPoint(p, tool, effectiveMode, tolerance, contiguous);
      return;
    }

    if (!canPaintCutout && !canEditMask && canPaint && (tool === "clone" || tool === "heal")) {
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

      const anchor = retouchSourceRef.current;
      const settings = tool === "heal" ? retouchSettings.heal : retouchSettings.clone;
      const started = beginRetouchStroke(e, tool, p, tileCache => {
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
        const dirty = applyCloneDabToTileCache(tileCache, {
          dstX: p.x,
          dstY: p.y,
          srcX: p.x + offsetX,
          srcY: p.y + offsetY,
          radius: Math.max(0.5, settings.brush / 2),
          hardness: settings.hardness,
          opacity: settings.opacity
        });
        return { dirty, offsetX, offsetY };
      });
      if (started) {
        retouchHoverPtRef.current = p;
        renderRetouchOverlay(p);
      }
      return;
    }

    if (!canPaintCutout && !canEditMask && canPaint && isTonalBrushTool(tool)) {
      beginRetouchStroke(e, tool, p, tileCache => ({
        dirty:
          tool === "sponge"
            ? applyTonalDabToTileCache(tileCache, {
                tool: "sponge",
                dstX: p.x,
                dstY: p.y,
                radius: Math.max(0.5, tonalSettings.sponge.brush / 2),
                hardness: tonalSettings.sponge.hardness,
                strength: tonalSettings.sponge.flow,
                spongeMode: tonalSettings.sponge.mode,
                vibrance: tonalSettings.sponge.vibrance
              })
            : applyTonalDabToTileCache(tileCache, {
                tool,
                dstX: p.x,
                dstY: p.y,
                radius: Math.max(0.5, tonalSettings[tool].brush / 2),
                hardness: tonalSettings[tool].hardness,
                strength: tonalSettings[tool].exposure,
                range: tonalSettings[tool].range,
                protectTones: tonalSettings[tool].protectTones
              })
      }));
      return;
    }

    clearActiveSeed();
    drawingRef.current = true;
    strokeStartTimeRef.current = performance.now();
    strokeStartCropRectRef.current = cropRectRef.current;
    activeDrawingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);

    if (canTransformCutout) {
      const { w: srcW, h: srcH } = getCutoutSourceDimensions();
      const cw = overlayCanvas.current?.width ?? getActiveCutoutCanvasDimensions().w;
      const ch = overlayCanvas.current?.height ?? getActiveCutoutCanvasDimensions().h;
      const renderedScale = getOverlayRenderedScale();
      const target = hitTestCutoutTransform(p, srcW, srcH, cw, ch, renderedScale);
      const bounds = getCutoutSubjectBounds();
      const subjectCenter: Point = {
        x: bounds.x + bounds.width / 2,
        y: bounds.y + bounds.height / 2
      };
      const startTransform = { ...cutoutTransformRef.current };
      const startVisualCenter = mapPointToCutoutCanvas(subjectCenter, srcW, srcH, startTransform, cw, ch);
      cutoutTransformManualRef.current = true;
      cutoutTransformDragRef.current = {
        kind: target,
        startPt: p,
        startTransform,
        subjectCenter,
        startVisualCenter
      };
      cutoutSnapGuidesRef.current = { x: false, y: false };
      setCutoutTransformCursor(target === "move" ? "grabbing" : target === "rotate" ? "grabbing" : "nwse-resize");
      return;
    }

    if (canPaintCutout) {
      const { w: srcW, h: srcH } = getCutoutSourceDimensions();
      const cw = overlayCanvas.current?.width ?? getActiveCutoutCanvasDimensions().w;
      const ch = overlayCanvas.current?.height ?? getActiveCutoutCanvasDimensions().h;
      const srcPt = mapPointToCutoutSource(p, srcW, srcH, cutoutTransformRef.current, cw, ch);
      const effectiveBrush = Math.max(1, cutoutBrushSize / Math.max(0.05, cutoutTransformRef.current.scale));
      cutoutLastPtRef.current = srcPt;
      cutoutActiveStrokeRef.current = [srcPt];
      drawCutoutTouchupStroke([srcPt], effectiveBrush);
      return;
    }

    if (canEditMask && editMaskTool) {
      const img = imageCanvas.current;
      if (!img) return;
      const canvases = ensureEditMaskCanvases(img.width, img.height);
      if (!canvases) return;
      const cw = canvases.base.width;
      const ch = canvases.base.height;
      const renderedScale = getOverlayRenderedScale();

      if (editMaskTool === "linear") {
        const hit = hitTestLinearGradientHandle(p, editLinearGradientRef.current, renderedScale);
        if (hit && editLinearGradientRef.current) {
          editMaskDragRef.current = {
            kind: "linear",
            target: hit,
            startPt: p,
            origGrad: {
              start: { ...editLinearGradientRef.current.start },
              end: { ...editLinearGradientRef.current.end },
              inverted: Boolean(editLinearGradientRef.current.inverted)
            }
          };
          setEditMaskCursor("grabbing");
        } else {
          const initial: LinearGradientSpec = { start: p, end: p, inverted: false };
          editLinearGradientRef.current = initial;
          editRadialGradientRef.current = null;
          setEditLinearGradient(initial);
          setEditRadialGradient(null);
          editMaskDragRef.current = { kind: "linear", target: "create", startPt: p, origGrad: initial };
          setEditMaskCursor("crosshair");
        }
        return;
      }

      if (editMaskTool === "radial") {
        const hit = hitTestRadialGradientHandle(p, editRadialGradientRef.current, renderedScale);
        if (hit && editRadialGradientRef.current) {
          const geom = resolveRadialGeometry(editRadialGradientRef.current);
          editMaskDragRef.current = {
            kind: "radial",
            target: hit,
            startPt: p,
            origGrad: {
              center: { ...editRadialGradientRef.current.center },
              radius: Math.max(geom.rx, geom.ry),
              radiusX: geom.rx,
              radiusY: geom.ry,
              rotationDeg: geom.rotationDeg,
              feather: geom.feather,
              inverted: Boolean(editRadialGradientRef.current.inverted)
            }
          };
          setEditMaskCursor("grabbing");
        } else {
          const initial: RadialGradientSpec = {
            center: p,
            radius: MIN_RADIAL_RADIUS,
            radiusX: MIN_RADIAL_RADIUS,
            radiusY: MIN_RADIAL_RADIUS,
            rotationDeg: 0,
            feather: editMaskFeatherRef.current,
            inverted: false
          };
          editRadialGradientRef.current = initial;
          editLinearGradientRef.current = null;
          setEditRadialGradient(initial);
          setEditLinearGradient(null);
          editMaskDragRef.current = { kind: "radial", target: "create", startPt: p, origGrad: initial };
          setEditMaskCursor("crosshair");
        }
        return;
      }

      // Brush or Eraser on dedicated Edit mask canvas
      flushPendingEditMaskFullResCommit();
      editLinearGradientRef.current = null;
      editRadialGradientRef.current = null;
      setEditLinearGradient(null);
      setEditRadialGradient(null);
      editMaskLastPtRef.current = p;
      editMaskStrokePtsRef.current = [p];
      const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
      const isEraser = editMaskTool === "eraser";
      const brushFlow = Math.max(1, Math.min(100, Math.round(editMaskFlow)));
      drawDab(bctx, p.x, p.y, editMaskBrushSize / 2, isEraser, 100, brushFlow);
      const r = Math.ceil(editMaskBrushSize / 2) + 2;
      const dirty = clampRect({ x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 }, cw, ch);
      if (!isEraser && dirty) {
        editMaskBaseBoundsRef.current = mergeBounds(editMaskBaseBoundsRef.current, dirty);
      }

      const synced = ensureEditMaskProxyBaseSynced(canvases.base, cw, ch);
      if (synced) {
        if (!synced.didSync) {
          const pbctx = synced.proxyBase.getContext("2d", { willReadFrequently: true })!;
          const pp = scalePointToProxy(p, cw, ch, synced.pw, synced.ph);
          const pr = Math.max(0.5, scaleRadiusToProxy(editMaskBrushSize / 2, cw, ch, synced.pw, synced.ph));
          drawDab(pbctx, pp.x, pp.y, pr, isEraser, 100, brushFlow);
        }
        editMaskFullResDirtyRef.current = true;
        const postFeather = editMaskBaseBakedFeatherRef.current ? 0 : editMaskFeatherRef.current;
        renderFeatheredEditMaskProxyPreview(canvases.base, cw, ch, postFeather);
      }
      return;
    }

    if (canGeometry) {
      if (horizonMode) {
        geometryDragRef.current = { mode: "horizon", start: p };
        setHorizonLine({ start: p, end: p });
        setGeometryCursor("crosshair");
      } else if (dewarpEnabled && dewarpQuadRef.current) {
        const hit = hitTestPerspectiveHandle(p, dewarpQuadRef.current, getOverlayRenderedScale());
        if (hit) {
          geometryDragRef.current = {
            mode: "corner",
            corner: hit,
            cornerIndex: PERSPECTIVE_CORNER_KEYS.indexOf(hit)
          };
          setGeometryCursor("grabbing");
        } else {
          drawingRef.current = false;
        }
      } else {
        drawingRef.current = false;
      }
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

    if (canOverlay) {
      const hit = hitTestOverlay(p, overlayItemsRef.current, getOverlayRenderedScale(), overlaySelectedIdRef.current);
      if (hit) {
        const targetItem = overlayItemsRef.current.find(i => i.id === hit.id);
        if (targetItem) {
          overlaySelectedIdRef.current = hit.id;
          setOverlaySelectedId(hit.id);
          if (hit.handle === "move") {
            overlayDragRef.current = { mode: "move", id: hit.id, startPoint: p, origItem: targetItem };
            setOverlayCursor("grabbing");
          } else if (hit.handle === "rotate") {
            overlayDragRef.current = { mode: "rotate", id: hit.id, startPoint: p, origItem: targetItem };
            setOverlayCursor("grabbing");
          } else {
            overlayDragRef.current = { mode: "resize", id: hit.id, handle: hit.handle, origItem: targetItem };
            setOverlayCursor(hit.handle === "nw" || hit.handle === "se" ? "nwse-resize" : "nesw-resize");
          }
          return;
        }
      }
      overlaySelectedIdRef.current = null;
      setOverlaySelectedId(null);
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
    if (lensBlurDraggingRef.current && isLensBlurOverlayActive && maskCanvas.current) {
      e.stopPropagation();
      const p = pointerPosition(e);
      const cw = Math.max(1, maskCanvas.current.width);
      const ch = Math.max(1, maskCanvas.current.height);
      const normX = Math.max(0, Math.min(1, p.x / cw));
      const normY = Math.max(0, Math.min(1, p.y / ch));
      const cached = depthMapRef.current;
      if (lensBlurTool === "rack") {
        setLensBlurFocusPoint({ x: normX, y: normY });
        if (cached) {
          const sampled = sampleDepthAt(cached.depth, cached.width, cached.height, normX, normY);
          setLensBlurFocusDepth(Math.round(sampled * 100));
        }
      } else if (cached) {
        let mask = lensBlurRefineMaskRef.current;
        if (!mask || mask.length !== cached.width * cached.height) {
          mask = new Float32Array(cached.width * cached.height);
          lensBlurRefineMaskRef.current = mask;
        }
        const prevPt = lensBlurLastBrushPtRef.current ?? { x: normX, y: normY };
        const proxy = lensBlurAutoMask ? ensureLensBlurProxy() : null;
        const changed = stampLensBlurRefinementStroke(
          mask,
          cached.width,
          cached.height,
          cw,
          ch,
          prevPt.x,
          prevPt.y,
          normX,
          normY,
          lensBlurTool,
          {
            amountPct: lensBlurBrushAmount,
            sizePx: lensBlurBrushSize,
            featherPct: lensBlurBrushFeather,
            flowPct: lensBlurBrushFlow,
            autoMask: lensBlurAutoMask
          },
          proxy?.rgba,
          proxy?.width,
          proxy?.height
        );
        lensBlurLastBrushPtRef.current = { x: normX, y: normY };
        if (changed) {
          if (lensBlurTool !== "erase") {
            setLensBlurHasRefinements(true);
          }
          setLensBlurRefineVersion(v => v + 1);
        }
      }
      return;
    }
    if (!drawingRef.current || !maskCanvas.current) {
      if (canGeometry && !spaceDown && maskCanvas.current) {
        const p = pointerPosition(e);
        if (horizonMode) {
          setGeometryCursor(prev => (prev === "crosshair" ? prev : "crosshair"));
        } else if (dewarpEnabled && dewarpQuadRef.current) {
          const hit = hitTestPerspectiveHandle(p, dewarpQuadRef.current, getOverlayRenderedScale());
          const nextCursor = hit ? "grab" : "default";
          setGeometryCursor(prev => (prev === nextCursor ? prev : nextCursor));
        }
      } else if (canTransformCutout && !spaceDown && overlayCanvas.current) {
        const p = pointerPosition(e);
        const { w: srcW, h: srcH } = getCutoutSourceDimensions();
        const target = hitTestCutoutTransform(
          p,
          srcW,
          srcH,
          overlayCanvas.current.width,
          overlayCanvas.current.height,
          getOverlayRenderedScale()
        );
        const nextCursor =
          target === "move"
            ? "grab"
            : target === "rotate"
              ? "crosshair"
              : target === "scale-tl" || target === "scale-br"
                ? "nwse-resize"
                : "nesw-resize";
        setCutoutTransformCursor(prev => (prev === nextCursor ? prev : nextCursor));
      } else if (canCrop && !spaceDown && maskCanvas.current) {
        const p = pointerPosition(e);
        const target = hitTestCrop(p, cropRectRef.current, getOverlayRenderedScale());
        const nextCursor = cursorForCropTarget(target, false);
        setCropCursor(prev => (prev === nextCursor ? prev : nextCursor));
      } else if (canOverlay && !spaceDown && maskCanvas.current) {
        const p = pointerPosition(e);
        const hit = hitTestOverlay(p, overlayItemsRef.current, getOverlayRenderedScale(), overlaySelectedIdRef.current);
        const nextCursor = !hit
          ? "default"
          : hit.handle === "move"
            ? "grab"
            : hit.handle === "rotate"
              ? "crosshair"
              : hit.handle === "nw" || hit.handle === "se"
                ? "nwse-resize"
                : "nesw-resize";
        setOverlayCursor(prev => (prev === nextCursor ? prev : nextCursor));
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
      } else if (canEditMask && !spaceDown && maskCanvas.current) {
        const p = pointerPosition(e);
        const renderedScale = getOverlayRenderedScale();
        if (editMaskTool === "linear") {
          const hit = hitTestLinearGradientHandle(p, editLinearGradientRef.current, renderedScale);
          const nextCursor = hit ? "grab" : "crosshair";
          setEditMaskCursor(prev => (prev === nextCursor ? prev : nextCursor));
        } else if (editMaskTool === "radial") {
          const hit = hitTestRadialGradientHandle(p, editRadialGradientRef.current, renderedScale);
          const nextCursor = hit ? "grab" : "crosshair";
          setEditMaskCursor(prev => (prev === nextCursor ? prev : nextCursor));
        } else {
          setEditMaskCursor(prev => (prev === "crosshair" ? prev : "crosshair"));
        }
      } else if (!canPaintCutout && !canEditMask && canPaint && (tool === "clone" || tool === "heal") && retouchSourceRef.current && maskCanvas.current) {
        const p = pointerPosition(e);
        retouchHoverPtRef.current = p;
        renderRetouchOverlay(p);
      } else if (
        !canPaintCutout &&
        !canEditMask &&
        canPaint &&
        tool === "object" &&
        !spaceDown &&
        !isHandPan &&
        segmentPointsRef.current.length === 0 &&
        segmentEmbeddingVersionRef.current === sourceImageVersionRef.current
      ) {
        const pt = pointerPosition(e);
        const baseW = imageCanvas.current?.width ?? 0;
        const baseH = imageCanvas.current?.height ?? 0;
        if (shouldTriggerSegmentHoverDecode(pt, segmentHoverLastPtRef.current, baseW, baseH)) {
          runSegmentHoverPreview(pt);
        }
      } else if (isFacePickerOverlayActive && !spaceDown && !isHandPan) {
        const p = pointerPosition(e);
        const hitIdx = hitTestDetectedFace(
          p,
          detectedFacesRef.current.map(item => item.face),
          getOverlayRenderedScale()
        );
        const nextHovered = hitIdx >= 0 ? (detectedFacesRef.current[hitIdx]?.id ?? null) : null;
        if (hoveredFaceIdRef.current !== nextHovered) {
          hoveredFaceIdRef.current = nextHovered;
          setHoveredFaceId(nextHovered);
        }
      }
      return;
    }
    const p = pointerPosition(e);

    if (!canPaintCutout && !canEditMask && (tool === "clone" || tool === "heal")) {
      const moved = continueRetouchStroke(p, (active, prev) => {
        const settings = active.tool === "heal" ? retouchSettings.heal : retouchSettings.clone;
        return applyCloneStrokeSegmentToTileCache(
          active.tileCache,
          prev.x,
          prev.y,
          p.x,
          p.y,
          active.offsetX,
          active.offsetY,
          settings.brush,
          settings.hardness,
          settings.opacity
        );
      });
      if (moved) {
        retouchHoverPtRef.current = p;
        renderRetouchOverlay(p);
      }
      return;
    }

    if (!canPaintCutout && !canEditMask && isTonalBrushTool(tool)) {
      continueRetouchStroke(
        p,
        (active, prev) => {
          if (!isTonalBrushTool(active.tool)) return null;
          return active.tool === "sponge"
            ? applyTonalStrokeSegmentToTileCache(active.tileCache, {
                tool: "sponge",
                x0: prev.x,
                y0: prev.y,
                x1: p.x,
                y1: p.y,
                brushDiameter: tonalSettings.sponge.brush,
                hardness: tonalSettings.sponge.hardness,
                strength: tonalSettings.sponge.flow,
                spongeMode: tonalSettings.sponge.mode,
                vibrance: tonalSettings.sponge.vibrance
              })
            : applyTonalStrokeSegmentToTileCache(active.tileCache, {
                tool: active.tool,
                x0: prev.x,
                y0: prev.y,
                x1: p.x,
                y1: p.y,
                brushDiameter: tonalSettings[active.tool].brush,
                hardness: tonalSettings[active.tool].hardness,
                strength: tonalSettings[active.tool].exposure,
                range: tonalSettings[active.tool].range,
                protectTones: tonalSettings[active.tool].protectTones
              });
        },
        active => isTonalBrushTool(active.tool)
      );
      return;
    }

    if (canTransformCutout) {
      const drag = cutoutTransformDragRef.current;
      if (!drag) return;
      const { w: srcW, h: srcH } = getCutoutSourceDimensions();
      const cw = overlayCanvas.current?.width ?? getActiveCutoutCanvasDimensions().w;
      const ch = overlayCanvas.current?.height ?? getActiveCutoutCanvasDimensions().h;
      const renderedScale = Math.max(0.05, getOverlayRenderedScale());

      if (drag.kind === "move") {
        let nextOx = Math.round(drag.startTransform.offsetX + (p.x - drag.startPt.x));
        let nextOy = Math.round(drag.startTransform.offsetY + (p.y - drag.startPt.y));
        const mapped = mapPointToCutoutCanvas(
          drag.subjectCenter,
          srcW,
          srcH,
          {
            ...drag.startTransform,
            offsetX: nextOx,
            offsetY: nextOy
          },
          cw,
          ch
        );
        const snapThreshold = 7 / renderedScale;
        let snapX = false;
        let snapY = false;
        if (Math.abs(mapped.x - cw / 2) <= snapThreshold) {
          nextOx = Math.round(nextOx + (cw / 2 - mapped.x));
          snapX = true;
        }
        if (Math.abs(mapped.y - ch / 2) <= snapThreshold) {
          nextOy = Math.round(nextOy + (ch / 2 - mapped.y));
          snapY = true;
        }
        cutoutSnapGuidesRef.current = { x: snapX, y: snapY };
        setCutoutTransform(prev =>
          prev.offsetX === nextOx && prev.offsetY === nextOy
            ? prev
            : { ...prev, offsetX: nextOx, offsetY: nextOy }
        );
      } else if (drag.kind === "rotate") {
        const a0 = Math.atan2(drag.startPt.y - drag.startVisualCenter.y, drag.startPt.x - drag.startVisualCenter.x);
        const a1 = Math.atan2(p.y - drag.startVisualCenter.y, p.x - drag.startVisualCenter.x);
        let rawDeg = drag.startTransform.rotationDeg + ((a1 - a0) * 180) / Math.PI;
        while (rawDeg > 180) rawDeg -= 360;
        while (rawDeg < -180) rawDeg += 360;
        let nextRot = Math.round(rawDeg);
        if (e.shiftKey) {
          nextRot = Math.round(rawDeg / 15) * 15;
        } else {
          for (const snapDeg of [-180, -90, 0, 90, 180]) {
            if (Math.abs(rawDeg - snapDeg) <= 3) {
              nextRot = snapDeg;
              break;
            }
          }
        }
        const candidate: CutoutTransformOptions = {
          ...drag.startTransform,
          rotationDeg: nextRot,
          offsetX: 0,
          offsetY: 0
        };
        const mapped = mapPointToCutoutCanvas(drag.subjectCenter, srcW, srcH, candidate, cw, ch);
        const nextOx = Math.round(drag.startVisualCenter.x - mapped.x);
        const nextOy = Math.round(drag.startVisualCenter.y - mapped.y);
        cutoutSnapGuidesRef.current = { x: false, y: false };
        setCutoutTransform({ ...candidate, offsetX: nextOx, offsetY: nextOy });
      } else {
        const startDist = Math.max(8, Math.hypot(drag.startPt.x - drag.startVisualCenter.x, drag.startPt.y - drag.startVisualCenter.y));
        const currDist = Math.max(4, Math.hypot(p.x - drag.startVisualCenter.x, p.y - drag.startVisualCenter.y));
        const nextScale = Math.round(Math.max(0.2, Math.min(4, drag.startTransform.scale * (currDist / startDist))) * 100) / 100;
        const candidate: CutoutTransformOptions = {
          ...drag.startTransform,
          scale: nextScale,
          offsetX: 0,
          offsetY: 0
        };
        const mapped = mapPointToCutoutCanvas(drag.subjectCenter, srcW, srcH, candidate, cw, ch);
        const nextOx = Math.round(drag.startVisualCenter.x - mapped.x);
        const nextOy = Math.round(drag.startVisualCenter.y - mapped.y);
        cutoutSnapGuidesRef.current = { x: false, y: false };
        setCutoutTransform({ ...candidate, offsetX: nextOx, offsetY: nextOy });
      }
      return;
    }

    if (canPaintCutout) {
      const { w: srcW, h: srcH } = getCutoutSourceDimensions();
      const cw = overlayCanvas.current?.width ?? getActiveCutoutCanvasDimensions().w;
      const ch = overlayCanvas.current?.height ?? getActiveCutoutCanvasDimensions().h;
      const srcPt = mapPointToCutoutSource(p, srcW, srcH, cutoutTransformRef.current, cw, ch);
      const prev = cutoutLastPtRef.current || srcPt;
      const dx = srcPt.x - prev.x;
      const dy = srcPt.y - prev.y;
      if (dx * dx + dy * dy < 2) return;
      const effectiveBrush = Math.max(1, cutoutBrushSize / Math.max(0.05, cutoutTransformRef.current.scale));
      cutoutLastPtRef.current = srcPt;
      cutoutActiveStrokeRef.current.push(srcPt);
      drawCutoutTouchupStroke([prev, srcPt], effectiveBrush);
      return;
    }

    if (canEditMask && editMaskTool) {
      const img = imageCanvas.current;
      if (!img) return;
      const canvases = ensureEditMaskCanvases(img.width, img.height);
      if (!canvases) return;
      const cw = canvases.base.width;
      const ch = canvases.base.height;

      if (editMaskTool === "linear") {
        const drag = editMaskDragRef.current;
        if (!drag || drag.kind !== "linear" || !drag.origGrad) return;
        let nextGrad: LinearGradientSpec;
        if (drag.target === "create" || drag.target === "end") {
          nextGrad = { ...drag.origGrad, end: p };
        } else if (drag.target === "start") {
          nextGrad = { ...drag.origGrad, start: p };
        } else {
          const dx = p.x - drag.startPt.x;
          const dy = p.y - drag.startPt.y;
          nextGrad = {
            ...drag.origGrad,
            start: { x: drag.origGrad.start.x + dx, y: drag.origGrad.start.y + dy },
            end: { x: drag.origGrad.end.x + dx, y: drag.origGrad.end.y + dy }
          };
        }
        editLinearGradientRef.current = nextGrad;
        setEditLinearGradient(nextGrad);
        editMaskFullResDirtyRef.current = true;
        if (editMaskRafRef.current === null) {
          editMaskRafRef.current = requestAnimationFrame(() => {
            editMaskRafRef.current = null;
            const cur = editLinearGradientRef.current;
            if (!cur) return;
            editMaskBaseBakedFeatherRef.current = editMaskFeatherRef.current > 0;
            renderLinearEditMaskProxyPreview(cw, ch, cur, editMaskFeatherRef.current);
          });
        }
        return;
      }

      if (editMaskTool === "radial") {
        const drag = editMaskDragRef.current;
        if (!drag || drag.kind !== "radial" || !drag.origGrad) return;
        const orig = drag.origGrad;
        const geom = resolveRadialGeometry(orig);
        const localPt = canvasToRadialLocal(p, orig.center, geom.rotationRad);
        let nextGrad: RadialGradientSpec;

        if (drag.target === "create") {
          if (e.shiftKey) {
            const r = Math.max(MIN_RADIAL_RADIUS, Math.hypot(p.x - orig.center.x, p.y - orig.center.y));
            nextGrad = { ...orig, radius: r, radiusX: r, radiusY: r, rotationDeg: 0 };
          } else {
            const rx = Math.max(MIN_RADIAL_RADIUS, Math.abs(p.x - orig.center.x));
            const ry = Math.max(MIN_RADIAL_RADIUS, Math.abs(p.y - orig.center.y));
            nextGrad = { ...orig, radius: Math.max(rx, ry), radiusX: rx, radiusY: ry, rotationDeg: 0 };
          }
        } else if (drag.target === "axis-left" || drag.target === "axis-right") {
          const nextRx = Math.max(MIN_RADIAL_RADIUS, Math.abs(localPt.x));
          const nextRy = e.shiftKey ? nextRx : geom.ry;
          nextGrad = {
            ...orig,
            radius: Math.max(nextRx, nextRy),
            radiusX: nextRx,
            radiusY: nextRy
          };
        } else if (drag.target === "axis-top" || drag.target === "axis-bottom") {
          const nextRy = Math.max(MIN_RADIAL_RADIUS, Math.abs(localPt.y));
          const nextRx = e.shiftKey ? nextRy : geom.rx;
          nextGrad = {
            ...orig,
            radius: Math.max(nextRx, nextRy),
            radiusX: nextRx,
            radiusY: nextRy
          };
        } else if (drag.target === "radius") {
          if (e.shiftKey) {
            const r = Math.max(MIN_RADIAL_RADIUS, Math.hypot(localPt.x, localPt.y));
            nextGrad = { ...orig, radius: r, radiusX: r, radiusY: r };
          } else {
            const startLocal = canvasToRadialLocal(drag.startPt, orig.center, geom.rotationRad);
            const startK = Math.max(0.05, Math.hypot(startLocal.x / geom.rx, startLocal.y / geom.ry));
            const curK = Math.hypot(localPt.x / geom.rx, localPt.y / geom.ry);
            const scale = curK / startK;
            const nextRx = Math.max(MIN_RADIAL_RADIUS, geom.rx * scale);
            const nextRy = Math.max(MIN_RADIAL_RADIUS, geom.ry * scale);
            nextGrad = {
              ...orig,
              radius: Math.max(nextRx, nextRy),
              radiusX: nextRx,
              radiusY: nextRy
            };
          }
        } else if (drag.target === "center") {
          const dx = p.x - drag.startPt.x;
          const dy = p.y - drag.startPt.y;
          nextGrad = {
            ...orig,
            center: { x: orig.center.x + dx, y: orig.center.y + dy }
          };
        } else if (drag.target === "rotate") {
          const startAngle = Math.atan2(drag.startPt.y - orig.center.y, drag.startPt.x - orig.center.x);
          const curAngle = Math.atan2(p.y - orig.center.y, p.x - orig.center.x);
          const deltaDeg = ((curAngle - startAngle) * 180) / Math.PI;
          let nextDeg = normalizeRotationDeg(geom.rotationDeg + deltaDeg);
          if (e.shiftKey) {
            nextDeg = normalizeRotationDeg(Math.round(nextDeg / 15) * 15);
          }
          nextGrad = {
            ...orig,
            rotationDeg: nextDeg
          };
        } else {
          // Dragging outer feather pin/ring updates radial feather span & slider in sync
          const dist = Math.hypot(localPt.x, localPt.y);
          const k = Math.hypot(localPt.x / geom.rx, localPt.y / geom.ry);
          const innerRayR = k > 1e-6 ? dist / k : Math.min(geom.rx, geom.ry);
          const nextFeather = Math.max(0, Math.min(100, Math.round(dist - innerRayR)));
          editMaskFeatherRef.current = nextFeather;
          setEditMaskFeather(nextFeather);
          nextGrad = { ...orig, feather: nextFeather };
        }

        editRadialGradientRef.current = nextGrad;
        setEditRadialGradient(nextGrad);
        editMaskFullResDirtyRef.current = true;
        if (editMaskRafRef.current === null) {
          editMaskRafRef.current = requestAnimationFrame(() => {
            editMaskRafRef.current = null;
            const cur = editRadialGradientRef.current;
            if (!cur) return;
            editMaskBaseBakedFeatherRef.current = cur.feather > 0;
            renderRadialEditMaskProxyPreview(cw, ch, cur);
          });
        }
        return;
      }

      // Brush or Eraser stroke
      const prev = editMaskLastPtRef.current || p;
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy < 4) return;
      editMaskLastPtRef.current = p;
      editMaskStrokePtsRef.current.push(p);
      const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
      const isEraser = editMaskTool === "eraser";
      const brushFlow = Math.max(1, Math.min(100, Math.round(editMaskFlow)));
      drawStrokePath(bctx, [prev, p], editMaskBrushSize, isEraser, 100, brushFlow, true);
      const pad = Math.ceil(editMaskBrushSize / 2) + 2;
      const dirty = clampRect(
        {
          x: Math.min(prev.x, p.x) - pad,
          y: Math.min(prev.y, p.y) - pad,
          w: Math.abs(p.x - prev.x) + pad * 2,
          h: Math.abs(p.y - prev.y) + pad * 2
        },
        cw,
        ch
      );
      if (!isEraser && dirty) {
        editMaskBaseBoundsRef.current = mergeBounds(editMaskBaseBoundsRef.current, dirty);
      }

      const synced = ensureEditMaskProxyBaseSynced(canvases.base, cw, ch);
      if (synced && !synced.didSync) {
        const pbctx = synced.proxyBase.getContext("2d", { willReadFrequently: true })!;
        const pPrev = scalePointToProxy(prev, cw, ch, synced.pw, synced.ph);
        const pCur = scalePointToProxy(p, cw, ch, synced.pw, synced.ph);
        const pBrush = Math.max(1, scaleRadiusToProxy(editMaskBrushSize, cw, ch, synced.pw, synced.ph));
        drawStrokePath(pbctx, [pPrev, pCur], pBrush, isEraser, 100, brushFlow, true);
      }
      editMaskFullResDirtyRef.current = true;
      if (editMaskRafRef.current === null) {
        editMaskRafRef.current = requestAnimationFrame(() => {
          editMaskRafRef.current = null;
          const postFeather = editMaskBaseBakedFeatherRef.current ? 0 : editMaskFeatherRef.current;
          renderFeatheredEditMaskProxyPreview(canvases.base, cw, ch, postFeather);
        });
      }
      return;
    }

    if (canGeometry) {
      const drag = geometryDragRef.current;
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      if (drag?.mode === "horizon") {
        setHorizonLine({ start: drag.start, end: p });
        const nextDeg = computeHorizonAngleDeg(drag.start, p);
        setStraightenDeg(nextDeg);
        setStraightenDraft(String(nextDeg));
      } else if (drag?.mode === "corner" && dewarpQuadRef.current) {
        const clampedPt: Point = {
          x: Math.max(0, Math.min(cw, p.x)),
          y: Math.max(0, Math.min(ch, p.y))
        };
        const prevQuad = dewarpQuadRef.current;
        const nextQuad: Quad = [
          drag.cornerIndex === 0 ? clampedPt : prevQuad[0],
          drag.cornerIndex === 1 ? clampedPt : prevQuad[1],
          drag.cornerIndex === 2 ? clampedPt : prevQuad[2],
          drag.cornerIndex === 3 ? clampedPt : prevQuad[3]
        ];
        dewarpQuadRef.current = nextQuad;
        setDewarpQuad(nextQuad);
        const check = validateQuad(nextQuad);
        setGeometryError(check.valid ? null : (check.reason ?? "Invalid perspective corners."));
      }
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

    if (canOverlay) {
      const drag = overlayDragRef.current;
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      if (!drag) return;
      let updated: OverlayItem;
      if (drag.mode === "move") {
        updated = moveOverlayItem(drag.origItem, p.x - drag.startPoint.x, p.y - drag.startPoint.y, cw, ch);
      } else if (drag.mode === "rotate") {
        updated = rotateOverlayItem(drag.origItem, drag.startPoint, p, e.shiftKey);
      } else {
        updated = resizeOverlayItem(drag.origItem, drag.handle, p, cw, ch);
      }
      const next = overlayItemsRef.current.map(i => (i.id === drag.id ? updated : i));
      overlayItemsRef.current = next;
      syncOverlaySliderDom(updated);
      scheduleOverlayRenderFromRef({ preview: true, handles: true });
      return;
    }

    if (canAnnotate) {
      const drag = annotateDragRef.current;
      const cw = maskCanvas.current.width;
      const ch = maskCanvas.current.height;
      if (!drag) return;
      const constrain = e.shiftKey;
      if (drag.mode === "create") {
        if (drag.item.kind === "highlighter") {
          const pts = drag.item.points ?? [drag.startPoint];
          const last = pts[pts.length - 1];
          if (!last || (p.x - last.x) ** 2 + (p.y - last.y) ** 2 >= 4) {
            pts.push(p);
          }
          drag.item = { ...drag.item, x2: p.x, y2: p.y, points: pts };
        } else if (drag.item.kind === "arrow" || drag.item.kind === "line") {
          const nextPt = constrain ? snapAnglePoint(drag.startPoint, p, cw, ch) : p;
          drag.item = { ...drag.item, x2: nextPt.x, y2: nextPt.y };
        } else if (drag.item.kind === "rect" || drag.item.kind === "ellipse") {
          const nextPt = constrain ? constrainSquarePoint(drag.startPoint, p, cw, ch) : p;
          drag.item = { ...drag.item, x2: nextPt.x, y2: nextPt.y };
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
        const resized = resizeAnnotation(drag.origItem, drag.handle, p, cw, ch, constrain);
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
      const constrain = e.shiftKey;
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
          drag.region = { ...drag.region, rect: normalizeBox(drag.startPoint, p, cw, ch, constrain) };
        }
        renderRedactOverlayCanvas([...redactRegionsRef.current, drag.region], drag.region.id);
      } else if (drag.mode === "move") {
        const moved = moveRedaction(drag.origRegion, p.x - drag.startPoint.x, p.y - drag.startPoint.y, cw, ch);
        const next = redactRegionsRef.current.map(r => (r.id === drag.id ? moved : r));
        redactRegionsRef.current = next;
        renderRedactOverlayCanvas(next, drag.id);
      } else if (drag.mode === "resize") {
        const resized = resizeRedaction(drag.origRegion, drag.handle, p, cw, ch, constrain);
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
    if (lensBlurDraggingRef.current) {
      lensBlurDraggingRef.current = false;
      lensBlurLastBrushPtRef.current = null;
      if (lensBlurTool === "erase") {
        setLensBlurHasRefinements(hasNonZeroRefinement(lensBlurRefineMaskRef.current));
      }
      return;
    }
    if (activeDrawingPointerIdRef.current === e.pointerId) {
      activeDrawingPointerIdRef.current = null;
    }
    if (e.pointerType === "touch" && (pinchActiveRef.current || suppressSingleTouchUntilAllUpRef.current)) {
      return;
    }
    if (!drawingRef.current || !maskCanvas.current) return;
    if (e.type === "pointercancel" && retouchActiveRef.current) {
      cancelAccidentalStrokeRef.current();
      return;
    }
    drawingRef.current = false;
    const p = pointerPosition(e);

    if (canTransformCutout) {
      cutoutTransformDragRef.current = null;
      cutoutSnapGuidesRef.current = { x: false, y: false };
      setCutoutTransformCursor("grab");
      drawCutoutOverlay();
      return;
    }

    if (canPaintCutout) {
      cutoutLastPtRef.current = null;
      const pts = cutoutActiveStrokeRef.current;
      cutoutActiveStrokeRef.current = [];
      if (pts.length > 0) {
        const effectiveBrush = Math.max(1, cutoutBrushSize / Math.max(0.05, cutoutTransformRef.current.scale));
        pushCutoutCommand({ kind: "stroke", mode: cutoutBrushMode, size: effectiveBrush, points: pts });
      }
      if (cutoutRafRef.current !== null) {
        cancelAnimationFrame(cutoutRafRef.current);
        cutoutRafRef.current = null;
      }
      renderCutoutPreview(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
      return;
    }

    if (canEditMask && editMaskTool) {
      if (editMaskRafRef.current !== null) {
        cancelAnimationFrame(editMaskRafRef.current);
        editMaskRafRef.current = null;
      }
      const img = imageCanvas.current;
      const canvases = img ? ensureEditMaskCanvases(img.width, img.height) : null;
      if (editMaskTool === "linear") {
        const drag = editMaskDragRef.current;
        editMaskDragRef.current = null;
        const cur = editLinearGradientRef.current;
        if (drag && cur && canvases) {
          const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
          const res = applyLinearGradientToCanvas(
            bctx,
            canvases.base.width,
            canvases.base.height,
            cur.start,
            cur.end,
            editMaskFeatherRef.current,
            Boolean(cur.inverted)
          );
          pushEditMaskCommand({
            kind: "linearGradient",
            start: cur.start,
            end: cur.end,
            feather: editMaskFeatherRef.current,
            inverted: Boolean(cur.inverted)
          });
          editMaskFeatherCommittedRef.current = editMaskFeatherRef.current;
          editMaskBaseBakedFeatherRef.current = editMaskFeatherRef.current > 0;
          editMaskProxyBaseSyncedRef.current = false;
          editMaskFullResDirtyRef.current = false;
          syncEditMaskOutput(0, res.nextBounds);
        }
        setEditMaskCursor("crosshair");
        return;
      }

      if (editMaskTool === "radial") {
        const drag = editMaskDragRef.current;
        editMaskDragRef.current = null;
        const cur = editRadialGradientRef.current;
        if (drag && cur && canvases) {
          const geom = resolveRadialGeometry(cur);
          const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
          const res = applyRadialGradientToCanvas(
            bctx,
            canvases.base.width,
            canvases.base.height,
            cur.center,
            Math.max(geom.rx, geom.ry),
            geom.feather,
            Boolean(cur.inverted),
            {
              radiusX: geom.rx,
              radiusY: geom.ry,
              rotationDeg: geom.rotationDeg
            }
          );
          pushEditMaskCommand({
            kind: "radialGradient",
            center: cur.center,
            radius: Math.max(geom.rx, geom.ry),
            radiusX: geom.rx,
            radiusY: geom.ry,
            rotationDeg: geom.rotationDeg,
            feather: geom.feather,
            inverted: Boolean(cur.inverted)
          });
          editMaskFeatherCommittedRef.current = geom.feather;
          editMaskBaseBakedFeatherRef.current = geom.feather > 0;
          editMaskProxyBaseSyncedRef.current = false;
          editMaskFullResDirtyRef.current = false;
          syncEditMaskOutput(0, res.nextBounds);
        }
        setEditMaskCursor("crosshair");
        return;
      }

      // Brush or Eraser stroke commit
      editMaskLastPtRef.current = null;
      const pts = editMaskStrokePtsRef.current;
      editMaskStrokePtsRef.current = [];
      if (pts.length > 0 && canvases) {
        const brushFlow = Math.max(1, Math.min(100, Math.round(editMaskFlow)));
        pushEditMaskCommand({
          kind: "stroke",
          eraser: editMaskTool === "eraser",
          brush: editMaskBrushSize,
          hardness: 100,
          opacity: brushFlow,
          points: pts
        });
        if (editMaskTool === "eraser") {
          const bctx = canvases.base.getContext("2d", { willReadFrequently: true })!;
          editMaskBaseBoundsRef.current = scanMaskBoundsFromCanvas(
            bctx,
            canvases.base.width,
            canvases.base.height,
            editMaskBaseBoundsRef.current
          );
        }
        editMaskFullResDirtyRef.current = false;
        const postFeather = editMaskBaseBakedFeatherRef.current ? 0 : editMaskFeatherRef.current;
        syncEditMaskOutput(postFeather, editMaskBaseBoundsRef.current);
      }
      return;
    }

    const mctx = maskCanvas.current.getContext("2d")!;

    if (canGeometry) {
      const drag = geometryDragRef.current;
      geometryDragRef.current = null;
      if (drag?.mode === "horizon") {
        const finalDeg = computeHorizonAngleDeg(drag.start, p);
        setStraightenDeg(finalDeg);
        setStraightenDraft(String(finalDeg));
        setHorizonLine(null);
        setHorizonMode(false);
        setMessage(`Horizon leveled to ${finalDeg > 0 ? "+" : ""}${finalDeg.toFixed(1)}°. Click Apply to commit.`);
      } else if (drag?.mode === "corner") {
        const hit = hitTestPerspectiveHandle(p, dewarpQuadRef.current, getOverlayRenderedScale());
        setGeometryCursor(hit ? "grab" : "default");
      }
      return;
    }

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

    if (canOverlay) {
      const drag = overlayDragRef.current;
      overlayDragRef.current = null;
      if (!drag) return;
      cancelOverlayRenderFrame();
      const finalItem = overlayItemsRef.current.find(i => i.id === drag.id);
      const changed = Boolean(
        finalItem &&
          (finalItem.x !== drag.origItem.x ||
            finalItem.y !== drag.origItem.y ||
            finalItem.width !== drag.origItem.width ||
            finalItem.height !== drag.origItem.height ||
            finalItem.rotationDeg !== drag.origItem.rotationDeg)
      );
      if (changed) {
        commitOverlayStage(overlayItemsRef.current, drag.id);
      }
      setOverlayCursor("default");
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

    if (!canPaintCutout && isRetouchEditorTool(tool)) {
      const active = retouchActiveRef.current;
      retouchActiveRef.current = null;
      if (!active || !active.strokeBounds) {
        if (tool === "clone" || tool === "heal") {
          renderRetouchOverlay(p);
        }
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
        if (imageCanvas.current) {
          pushDocumentState(
            imageCanvas.current,
            { id: String(Date.now()), kind: "retouch", label: "Clone Stamp", tool: "clone" },
            currentCrop,
            existingMaskCopy,
            { preserveViewport: true }
          );
          setMessage("Committed Clone Stamp stroke to Edit History.");
        }
        renderRetouchOverlay(p);
        return;
      }

      if (isTonalBrushTool(active.tool)) {
        if (imageCanvas.current) {
          const opLabel =
            active.tool === "dodge"
              ? "Dodge Brush"
              : active.tool === "burn"
                ? "Burn Brush"
                : "Sponge Brush";
          pushDocumentState(
            imageCanvas.current,
            { id: String(Date.now()), kind: "retouch", label: opLabel, tool: active.tool },
            currentCrop,
            existingMaskCopy,
            { preserveViewport: true }
          );
          setMessage(`Committed ${opLabel} stroke to Edit History.`);
        }
        return;
      }

      const roi = computeHealRoi(active.strokeBounds, active.width, active.height, HEAL_BOUNDARY_RING_PX);
      if (!roi) {
        renderRetouchOverlay(p);
        return;
      }
      const { targetRgba, sourceRgba, maskAlpha } = extractHealRoiBuffersFromTileCache(
        active.tileCache,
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
            if (active.docId === docIdRef.current && imageCanvas.current) {
              restoreRetouchRegion(imageCanvas.current, active.committedCanvas, active.strokeBounds);
            }
            return;
          }

          const scratch = document.createElement("canvas");
          scratch.width = active.width;
          scratch.height = active.height;
          const sctx = scratch.getContext("2d")!;
          sctx.drawImage(active.committedCanvas, 0, 0);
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
            restoreRetouchRegion(imageCanvas.current, active.committedCanvas, active.strokeBounds);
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

  async function resetCrop() {
    if (busy || docStatesRef.current.length === 0) return;
    const preCropIdx = findPreCropStateIndex(docStatesRef.current, docStateIdxRef.current);
    if (preCropIdx < 0) return;
    const preCropState = docStatesRef.current[preCropIdx];
    if (!preCropState) return;

    const navEpoch = invalidateHistoryNav(historyNavRef.current);
    const navDocId = docIdRef.current;

    let preCropCanvas = preCropState.canvas;
    if (!preCropCanvas) {
      try {
        preCropCanvas = await hydrateDocEditState(preCropState, blobToCanvas, MAX_SOURCE_PIXELS);
      } catch (err) {
        if (navEpoch === historyNavRef.current.epoch && navDocId === docIdRef.current) {
          setStatus("error");
          setMessage(
            err instanceof ImagePixelLimitError
              ? err.message
              : "Could not decode pre-crop image state; its stored image data may be corrupted."
          );
        }
        return;
      }
      if (
        navEpoch !== historyNavRef.current.epoch ||
        navDocId !== docIdRef.current ||
        docStatesRef.current[preCropIdx] !== preCropState
      ) {
        return;
      }
    }

    saveActiveMaskHistory();
    pushDocumentState(
      preCropCanvas,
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
  swapCropOrientationRef.current = handleSwapCropOrientation;
  cycleCropGuideRef.current = handleCycleCropOverlayGuide;
  toggleCropGuideRef.current = handleToggleCropOverlayGuide;

  function getActiveWorkspaceDraft(context: DraftGuardContext = "switch"): ActiveWorkspaceDraft | null {
    const committed = docStatesRef.current[docStateIdxRef.current];
    const base = imageCanvas.current;
    const outpaintCanvasModified = Boolean(
      workspace === "expand" &&
        committed &&
        base &&
        (base.width !== (committed.canvas?.width ?? committed.width) ||
          base.height !== (committed.canvas?.height ?? committed.height))
    );
    return inspectWorkspaceDraft({
      workspace,
      hasImage: Boolean(fileName),
      showResult: (showResult || showResultRef.current) && comparisonSourceRef.current !== "snapshot",
      comparisonSource: comparisonSourceRef.current === "snapshot" ? null : comparisonSourceRef.current,
      expandLeft,
      expandRight,
      expandTop,
      expandBottom,
      outpaintCanvasModified,
      cutoutActive,
      hasCropSelection: cropRect !== null,
      hasGeometryDraft,
      textActive,
      hasAnnotateDraft: annotateItems.length > 0,
      hasRedactDraft: redactRegions.length > 0,
      canApplyRedactDraft: redactRegions.some(r => r.active),
      overlayCount: overlayItems.length,
      hasSegmentDraft: segmentPointsRef.current.length > 0 || Boolean(segmentPreviewPatchRef.current),
      canApplySegmentDraft: Boolean(segmentPreviewPatchRef.current) && !busy,
      hasLensBlurDraft: depthMapReady,
      hasColorAdjustments: Boolean(fileName) && !isDefaultAdj(adj),
      modifiedAdjustmentCount: changedAdjCount,
      hasEditMask,
      context
    });
  }

  function requestWorkspaceSwitch(nextTab: WorkspaceTab) {
    if (nextTab === workspace) return;
    const activeDraft = getActiveWorkspaceDraft("switch");
    if (activeDraft) {
      setPendingSwitch({ action: { kind: "switch-tab", targetTab: nextTab }, draft: activeDraft });
      return;
    }
    switchWorkspace(nextTab);
  }

  function handleStayOnWorkspace() {
    setPendingSwitch(null);
  }

  function handleDiscardAndSwitch() {
    if (!pendingSwitch) return;
    const { action, draft } = pendingSwitch;
    setPendingSwitch(null);
    if (draft.kind === "color") {
      cancelPreviewFrame();
      clearEditPreviewCanvas();
      setAdj(DEFAULT_ADJUSTMENTS);
      selectEditCompareMode("off");
      setEyedropperTarget(null);
      setEditMaskTool(null);
    } else if (draft.kind === "editMask") {
      clearEditMask();
    } else if (draft.kind === "lensBlur") {
      clearLensBlurDraft();
    }
    if (action.kind === "switch-tab") {
      performWorkspaceSwitch(action.targetTab);
      return;
    }
    if (action.kind === "snapshot-compare") {
      if ((showResultRef.current || showResult) && comparisonSourceRef.current !== "snapshot") {
        showResultRef.current = false;
        setShowResult(false);
        setComparisonSource(null);
        setHoldingOriginal(false);
        beforeCanvasRef.current = null;
        setResultCanvas(null);
        setCompareRevision(0);
      }
      void performSnapshotCompare(action.beforeId, action.afterTarget);
      return;
    }
    void performRestoreSnapshot(action.snapshotId);
  }

  async function handleApplyAndSwitch() {
    if (!pendingSwitch) return;
    const { action, draft } = pendingSwitch;
    setPendingSwitch(null);
    await executeApplyAndSwitch(
      draft.kind,
      {
        applyComparisonOrCutout: useResultAsInput,
        applyLensBlur: commitLensBlurDraft,
        applyCrop,
        applyGeometry,
        applyText,
        applyAnnotate: applyAnnotations,
        applyRedact: applyRedactions,
        applyOverlay: applyOverlays,
        applySegment: applySegmentMask,
        applyColor: applyAdjustments
      },
      () => {
        if (action.kind === "switch-tab") {
          performWorkspaceSwitch(action.targetTab, { skipDraftCleanup: true });
          return;
        }
        if (action.kind === "snapshot-compare") {
          void performSnapshotCompare(action.beforeId, action.afterTarget);
          return;
        }
        void performRestoreSnapshot(action.snapshotId);
      }
    );
  }

  function performWorkspaceSwitch(nextTab: WorkspaceTab, options?: { skipDraftCleanup?: boolean }) {
    if (nextTab === workspace) return;

    setEyedropperTarget(null);
    setPresetEditorMode(null);
    if (nextTab !== "edit") selectEditCompareMode("off");
    if (nextTab !== "enhance") setLensBlurShowBefore(false);

    cancelPreviewFrame();
    clearEditPreviewCanvas();
    liveEditExportReqIdRef.current += 1;
    setLiveEditExportCanvas(prev => {
      if (prev) releaseCanvas(prev);
      return null;
    });

    if (!options?.skipDraftCleanup) {
      if (workspace === "expand" && nextTab !== "expand") {
        outpaintDragRef.current = null;
        setOutpaintDraftBorders(null);
        setOutpaintDragMode("idle");
        setOutpaintClamped(false);
        const committed = docStatesRef.current[docStateIdxRef.current];
        const base = imageCanvas.current;
        const hasOutpaintDraft =
          expandLeft + expandRight + expandTop + expandBottom > 0 ||
          Boolean(
            committed &&
              base &&
              (base.width !== (committed.canvas?.width ?? committed.width) ||
                base.height !== (committed.canvas?.height ?? committed.height))
          );
        if (hasOutpaintDraft) {
          setExpandLeft(0);
          setExpandRight(0);
          setExpandTop(0);
          setExpandBottom(0);
          if (committed?.canvas) {
            loadWorkingCanvas(committed.canvas, committed.crop);
          }
        }
      }

      if (workspace === "cutout" && nextTab !== "cutout" && cutoutActive) {
        clearCutoutState(true);
      }

      if (workspace === "enhance" && nextTab !== "enhance" && depthMapReady) {
        clearLensBlurDraft();
      }
    }

    if (
      showResultRef.current ||
      showResult ||
      snapshotCompare ||
      snapshotBeforeCanvasRef.current ||
      snapshotAfterCanvasRef.current
    ) {
      showResultRef.current = false;
      setShowResult(false);
      setComparisonSource(null);
      setHoldingOriginal(false);
      beforeCanvasRef.current = null;
      setResultCanvas(null);
      snapshotBeforeCanvasRef.current = null;
      snapshotAfterCanvasRef.current = null;
      setSnapshotCompare(null);
      setCompareRevision(0);
      const base = imageCanvas.current;
      if (base && base.width > 0 && base.height > 0) {
        setDimensions(`${base.width.toLocaleString()} × ${base.height.toLocaleString()}`);
      }
    }

    if (workspace === "restore" && nextTab !== "restore" && (segmentPointsRef.current.length > 0 || segmentPreviewPatchRef.current || segmentHoverPreviewRef.current)) {
      clearSegmentDraft();
    }
    if (workspace === "restore" && nextTab !== "restore" && (dustPreMaskRef.current || dustPreviewPatchRef.current)) {
      clearDustDraft(true);
    }
    if (!options?.skipDraftCleanup && workspace === "edit" && nextTab !== "edit") {
      discardEditDraftStages({
        hasAnnotate: annotateItemsRef.current.length > 0,
        resetAnnotate: resetAnnotateStage,
        hasRedact: redactRegionsRef.current.length > 0,
        resetRedact: resetRedactStage,
        hasOverlay: overlayItemsRef.current.length > 0 || overlayAssetsRef.current.size > 0,
        cancelOverlay: cancelOverlayStage,
        hasEditMask,
        clearEditMask
      });
    }

    setTextActive(false);
    resetGeometryDraft(false);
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
      getWorkspaceReadyMessage(nextTab, Boolean(fileName), Boolean(fileName) && !isDefaultAdj(adj)),
      { showToast: false }
    );
    if (docRef.current) scheduleAutosave(400);
  }

  function switchWorkspace(nextTab: WorkspaceTab, options?: { skipDraftCleanup?: boolean }) {
    if (nextTab === workspace) return;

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
    if (dustPreMaskRef.current || dustPreviewPatchRef.current) {
      clearDustDraft(true);
    }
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
    if (!isSupportedImageFile(file)) {
      setStatus("error");
      setMessage("Please choose a supported mask image file (PNG or WebP).");
      return;
    }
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
      setCheckpointMask(cp);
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

  function executeRotate(deg: number) {
    const base = getCommittedCanvas();
    if (!base) return;
    resetGeometryDraft(false);
    const rotated = rotateCanvas(base, deg);
    pushDocumentState(rotated, { id: String(Date.now()), kind: "crop", label: `Rotate ${deg}°`, crop: { x: 0, y: 0, w: rotated.width, h: rotated.height } });
    setMessage(`Rotated image by ${deg}°.`);
  }

  function executeFlip(h: boolean, v: boolean) {
    const base = getCommittedCanvas();
    if (!base) return;
    resetGeometryDraft(false);
    const flipped = flipCanvas(base, h, v);
    pushDocumentState(flipped, { id: String(Date.now()), kind: "crop", label: h ? "Flip horizontal" : "Flip vertical", crop: { x: 0, y: 0, w: flipped.width, h: flipped.height } });
    setMessage(`Flipped image ${h ? "horizontally" : "vertically"}.`);
  }

  function applyRotate(deg: number) {
    if (!getCommittedCanvas() || busy) return;
    if (hasGeometryDraft) {
      setPendingCardinalTransform({ kind: "rotate", deg, label: `Rotate ${deg}°` });
      return;
    }
    executeRotate(deg);
  }

  function applyFlip(h: boolean, v: boolean) {
    if (!getCommittedCanvas() || busy) return;
    if (hasGeometryDraft) {
      setPendingCardinalTransform({
        kind: "flip",
        h,
        v,
        label: h ? "Flip horizontal" : "Flip vertical"
      });
      return;
    }
    executeFlip(h, v);
  }

  function toggleDewarpMode() {
    if (cropMode) cancelCrop();
    setHorizonMode(false);
    setHorizonLine(null);
    setDewarpEnabled(prev => {
      const next = !prev;
      if (next) {
        const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
        if (base) {
          const quad = dewarpQuadRef.current ?? createDefaultDewarpQuad(base.width, base.height);
          dewarpQuadRef.current = quad;
          setDewarpQuad(quad);
        }
        setMessage("4-Corner Dewarp active: drag the four corner handles to rectify the print.");
      } else {
        setGeometryError(null);
      }
      return next;
    });
  }

  function toggleHorizonMode() {
    if (cropMode) cancelCrop();
    setHorizonMode(prev => {
      const next = !prev;
      if (next) {
        setHorizonLine(null);
        setMessage("Horizon Line active: drag across a tilted horizon or vertical edge to level.");
      } else {
        setHorizonLine(null);
      }
      return next;
    });
  }

  async function applyGeometry(): Promise<boolean> {
    const base = getCommittedCanvas();
    if (!base || !hasGeometryDraft || busy) return false;

    const activeLens = hasLensDraft ? lensParams : undefined;
    const composed = composeGeometryHomography(base.width, base.height, {
      straightenDeg,
      verticalKeystone,
      horizontalKeystone,
      dewarpEnabled,
      dewarpQuad,
      edgeFill,
      lens: activeLens
    });
    if (!composed.valid) {
      setGeometryError(composed.error ?? "Invalid perspective corners.");
      return false;
    }

    cancelPreviewFrame();
    clearEditPreviewCanvas();

    const activeDocId = docIdRef.current;
    const runCancelEpoch = cancelEpochRef.current;
    let warped: HTMLCanvasElement;
    let setBusyForWarp = false;

    if ((isAffineHomography(composed.srcToDst) && !activeLens) || typeof Worker === "undefined") {
      warped = warpPerspectiveCanvas(
        base,
        composed.dstToSrc,
        composed.outWidth,
        composed.outHeight,
        { srcToDst: composed.srcToDst, lens: activeLens }
      );
    } else {
      setBusyForWarp = true;
      setBusy(true);
      setStatus("loading");
      setProgress(null);
      setMessage(activeLens ? "Applying lens correction…" : "Applying geometry transform…");
      try {
        const applyKey = `apply:${sourceImageVersionRef.current}:${base.width}x${base.height}`;
        const reqId = ++geometryReqIdRef.current;
        const res = await runGeometryWorkerWarp(
          "apply",
          base,
          applyKey,
          composed.dstToSrc,
          composed.outWidth,
          composed.outHeight,
          reqId,
          null,
          activeLens
        );
        if (docIdRef.current !== activeDocId || cancelEpochRef.current !== runCancelEpoch) {
          setBusy(false);
          setStatus("idle");
          return false;
        }
        warped = document.createElement("canvas");
        warped.width = res.width;
        warped.height = res.height;
        warped.getContext("2d", { willReadFrequently: true })!.putImageData(
          new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height),
          0,
          0
        );
      } catch (err) {
        setBusy(false);
        setStatus("idle");
        setGeometryError(
          err instanceof Error ? err.message : "Failed to apply geometry transform."
        );
        return false;
      }
    }

    const parts: string[] = [];
    if (Math.abs(straightenDeg) > 1e-6) {
      parts.push(`Straighten ${straightenDeg > 0 ? "+" : ""}${straightenDeg.toFixed(1)}°`);
    }
    if (Math.abs(verticalKeystone) > 1e-6 || Math.abs(horizontalKeystone) > 1e-6) {
      parts.push("Keystone");
    }
    if (hasModifiedDewarp) {
      parts.push("4-Corner Dewarp");
    }
    if (hasLensDraft) {
      parts.push("Lens correction");
    }
    const opLabel = parts.length > 0 ? parts.join(" + ") : "Geometry transform";

    if (edgeFill === "ai-fill") {
      const { mask, hasTransparentPixels, bounds } = buildTransparentCornerMask(warped);
      if (hasTransparentPixels && bounds) {
        const clusters = extractRoiClusters(mask, bounds, Number(procRes));
        if (clusters.length > 0) {
          setInferenceError(null);
          if (!setBusyForWarp) {
            setBusy(true);
            setStatus("loading");
            setProgress(null);
          }

          const outCanvas = document.createElement("canvas");
          outCanvas.width = warped.width;
          outCanvas.height = warped.height;
          const outCtx = outCanvas.getContext("2d", { willReadFrequently: true })!;
          outCtx.drawImage(warped, 0, 0);

          const ortPath = new URL("ort/", window.location.href).href;
          let succeeded = false;

          await runSingleImageInference(
            activeDocId,
            {
              operation: "restore",
              defaultEngine: engine,
              defaultModelKey: "lama",
              procRes,
              formatFailureMessage: detail =>
                `AI Fill failed: ${detail}. Try Auto-crop or Transparent edge mode, or switch to WASM.`
            },
            async () => {
              for (let i = 0; i < clusters.length; i++) {
                if (docIdRef.current !== activeDocId || cancelEpochRef.current !== runCancelEpoch) return;
                const { roi, inferW, inferH } = clusters[i];
                const { width: txW, height: txH } = resolveInpaintTransferDimensions("lama", inferW, inferH);
                setMessage(`AI filling exposed corners (${i + 1} / ${clusters.length})…`);

                let roiImgCanvas: HTMLCanvasElement | null = null;
                let roiMaskCanvas: HTMLCanvasElement | null = null;
                let rawRoi: HTMLCanvasElement | null = null;
                let roiScaled: HTMLCanvasElement | null = null;
                try {
                  roiImgCanvas = document.createElement("canvas");
                  roiImgCanvas.width = txW;
                  roiImgCanvas.height = txH;
                  const roiImgCtx = roiImgCanvas.getContext("2d", { willReadFrequently: true })!;
                  roiImgCtx.drawImage(warped, roi.x, roi.y, roi.w, roi.h, 0, 0, txW, txH);

                  const roiImgData = roiImgCtx.getImageData(0, 0, txW, txH);
                  fillTransparentForInpaint(roiImgData, "edge");

                  roiMaskCanvas = document.createElement("canvas");
                  roiMaskCanvas.width = txW;
                  roiMaskCanvas.height = txH;
                  const rmCtx = roiMaskCanvas.getContext("2d", { willReadFrequently: true })!;
                  rmCtx.imageSmoothingEnabled = false;
                  rmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, txW, txH);

                  const imgBuf = roiImgData.data.buffer;
                  const maskBuf = rmCtx.getImageData(0, 0, txW, txH).data.buffer;

                  const res = await runWorkerTask(
                    { type: "run", ortPath, engine, modelKey: "lama", width: txW, height: txH, imageRgba: imgBuf, maskRgba: maskBuf },
                    [imgBuf, maskBuf]
                  );
                  if (docIdRef.current !== activeDocId) return;

                  rawRoi = document.createElement("canvas");
                  rawRoi.width = res.width;
                  rawRoi.height = res.height;
                  rawRoi.getContext("2d", { willReadFrequently: true })!.putImageData(
                    new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height),
                    0,
                    0
                  );

                  roiScaled = document.createElement("canvas");
                  roiScaled.width = roi.w;
                  roiScaled.height = roi.h;
                  roiScaled.getContext("2d", { willReadFrequently: true })!.drawImage(rawRoi, 0, 0, roi.w, roi.h);

                  const origRoi = outCtx.getImageData(roi.x, roi.y, roi.w, roi.h);
                  const repRoi = roiScaled.getContext("2d")!.getImageData(0, 0, roi.w, roi.h);
                  const rawMaskRoi = mask.getContext("2d")!.getImageData(roi.x, roi.y, roi.w, roi.h);

                  for (let p = 0; p < origRoi.data.length; p += 4) {
                    if (rawMaskRoi.data[p] < 128) {
                      origRoi.data[p] = repRoi.data[p];
                      origRoi.data[p + 1] = repRoi.data[p + 1];
                      origRoi.data[p + 2] = repRoi.data[p + 2];
                      origRoi.data[p + 3] = 255;
                    }
                  }
                  outCtx.putImageData(origRoi, roi.x, roi.y);
                } finally {
                  releaseCanvas(roiImgCanvas);
                  releaseCanvas(roiMaskCanvas);
                  releaseCanvas(rawRoi);
                  releaseCanvas(roiScaled);
                }
              }
              succeeded = true;
            }
          );

          setBusy(false);
          setProgress(null);
          if (succeeded && docIdRef.current === activeDocId) {
            setStatus("idle");
            resetGeometryDraft(false);
            pushDocumentState(outCanvas, {
              id: String(Date.now()),
              kind: "crop",
              label: `${opLabel} (AI Fill)`,
              crop: { x: 0, y: 0, w: outCanvas.width, h: outCanvas.height }
            });
            setMessage(`Applied ${opLabel} with AI corner fill (${outCanvas.width} × ${outCanvas.height} px).`);
            return true;
          }
          return false;
        }
      }
    }

    if (setBusyForWarp) {
      setBusy(false);
      setStatus("idle");
    }
    resetGeometryDraft(false);
    pushDocumentState(warped, {
      id: String(Date.now()),
      kind: "crop",
      label: opLabel,
      crop: { x: 0, y: 0, w: warped.width, h: warped.height }
    });
    setMessage(`Applied ${opLabel} (${warped.width} × ${warped.height} px).`);
    return true;
  }

  function handleAutoTone() {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state?.canvas) return;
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
    exitEditBeforeMode();
    setEyedropperTarget(null);
    setMessage("Auto tone & white balance applied. Refine in Levels or Basic, then click Apply.");
  }

  function applyAdjustments(): boolean {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state?.canvas) return false;
    flushPendingEditMaskFullResCommit();
    cancelPreviewFrame();
    clearEditPreviewCanvas();
    const activeEditMask =
      hasEditMask && editMaskBoundsRef.current ? editMaskCanvasRef.current : null;
    const out = applyCanvasAdjustments(state.canvas, adj, activeEditMask);
    pushDocumentState(out, { id: String(Date.now()), kind: "enhance", label: "Color/Tone adjustments", scale: 1 });
    setAdj(DEFAULT_ADJUSTMENTS);
    selectEditCompareMode("off");
    setEyedropperTarget(null);
    setEditMaskTool(null);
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

  async function applyOverlays(): Promise<boolean> {
    const base = getCommittedCanvas();
    const items = overlayItemsRef.current;
    if (!base || items.length === 0 || overlayApplying) return false;
    setOverlayApplying(true);
    try {
      const out = await compositeOverlaysSequentially(base, items, async item => {
        const asset = overlayAssetsRef.current.get(item.id);
        if (!asset) return null;
        try {
          const fullDecoded = await decodeBlobToCanvas(asset.file);
          return { source: fullDecoded, tempCanvas: fullDecoded };
        } catch {
          return { source: asset.proxyCanvas, tempCanvas: null };
        }
      });
      const count = items.length;
      liveEditExportReqIdRef.current += 1;
      clearPendingOverlayKeyTimer();
      overlayKeyDirtyRef.current = false;
      cancelOverlayRenderFrame();
      overlayBaseProxyRef.current = releaseOverlayBaseProxy(overlayBaseProxyRef.current);
      clearEditPreviewCanvas();
      const pCanvas = previewCanvas.current;
      if (pCanvas && (pCanvas.width !== base.width || pCanvas.height !== base.height)) {
        pCanvas.width = base.width;
        pCanvas.height = base.height;
      }
      for (const asset of overlayAssetsRef.current.values()) {
        releaseCanvas(asset.proxyCanvas);
        URL.revokeObjectURL(asset.thumbUrl);
      }
      overlayAssetsRef.current.clear();
      overlaySliderDirtyRef.current = false;
      overlayItemsRef.current = [];
      setOverlayItems([]);
      overlaySelectedIdRef.current = null;
      setOverlaySelectedId(null);
      overlayHistoryRef.current = [[]];
      overlayHistoryIdxRef.current = 0;
      syncOverlayHistoryFlags();
      const overlay = overlayCanvas.current;
      if (overlay) {
        overlay.getContext("2d")?.clearRect(0, 0, overlay.width, overlay.height);
      }
      pushDocumentState(
        out,
        { id: String(Date.now()), kind: "overlay", label: `Image Overlay (${count})`, count },
        docStatesRef.current[docStateIdxRef.current]?.crop,
        undefined,
        { preserveViewport: true }
      );
      setMessage(`Committed ${count} foreground ${count === 1 ? "overlay" : "overlays"} to Edit History.`);
      return true;
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Could not apply image overlays.");
      return false;
    } finally {
      setOverlayApplying(false);
    }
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

  async function handleDetectFaces(overrides?: { engine?: Engine }) {
    const base = getCommittedCanvas();
    if (!base || busy) return;
    const runEpoch = cancelEpochRef.current;
    const activeDocId = docIdRef.current;
    const activeEngine = overrides?.engine ?? engine;
    const ortPath = new URL("ort/", window.location.href).href;

    setBusy(true);
    setStatus("running");
    setProgress(null);
    setInferenceError(null);
    setMessage("Detecting faces locally with YuNet…");

    await runSingleImageInference(
      activeDocId,
      {
        operation: "face_detect",
        defaultEngine: activeEngine,
        defaultModelKey: "faceDetect",
        handleAbort: true,
        reportBannerError: true,
        formatFailureMessage: detail => detail
      },
      async () => {
        const bctx = base.getContext("2d", { willReadFrequently: true })!;
        const imgData = bctx.getImageData(0, 0, base.width, base.height);
        const rgbaCopy = new Uint8ClampedArray(imgData.data).buffer;
        const res = await runFaceDetectTask(
          {
            type: "faceDetect",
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
        setProgress(null);
        setMessage(
          count === 0
            ? "No faces detected. Draw manual Box, Ellipse, or Brush regions to redact."
            : `${summary}. Click any checkmark badge to include or exclude a face, then click Apply.`
        );
      }
    );
  }

  // Expand / Outpaint workspace (automatic transparent-border preview from committed state)
  const previewOutpaint = useCallback(
    (l: number, r: number, t: number, b: number): boolean => {
      const state = docStatesRef.current[docStateIdxRef.current];
      if (!state?.canvas) return false;
      const src = state.canvas;
      const left = Math.max(0, Math.round(Number.isFinite(l) ? l : 0));
      const right = Math.max(0, Math.round(Number.isFinite(r) ? r : 0));
      const top = Math.max(0, Math.round(Number.isFinite(t) ? t : 0));
      const bottom = Math.max(0, Math.round(Number.isFinite(b) ? b : 0));
      if (left === 0 && right === 0 && top === 0 && bottom === 0) {
        loadWorkingCanvas(src, state.crop);
        setStatus("ready");
        setMessage("Outpaint borders reset to 0 px.");
        return true;
      }
      const targetW = src.width + left + right;
      const targetH = src.height + top + bottom;
      if (targetW * targetH > MAX_SOURCE_PIXELS) {
        setStatus("error");
        setMessage(`Expanded canvas (${targetW} × ${targetH}) exceeds ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit.`);
        return false;
      }
      const { canvas, mask } = expandCanvasForOutpaint(src, { left, right, top, bottom });
      loadWorkingCanvas(canvas, state.crop, mask, { preserveViewport: true });
      setStatus("ready");
      setMessage(`Outpaint preview: ${targetW.toLocaleString()} × ${targetH.toLocaleString()} px. Click Generate Outpaint to fill.`);
      return true;
    },
    [loadWorkingCanvas]
  );

  function updateOutpaintBorderInput(side: keyof OutpaintBorders, rawValue: number) {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state?.canvas) return;
    const src = state.canvas;
    const requested = Math.max(0, Math.round(Number.isFinite(rawValue) ? rawValue : 0));
    const next: OutpaintBorders = {
      left: expandLeft,
      right: expandRight,
      top: expandTop,
      bottom: expandBottom,
      [side]: requested
    };
    let clamped = false;
    const targetW = src.width + next.left + next.right;
    const targetH = src.height + next.top + next.bottom;
    if (targetW * targetH > MAX_SOURCE_PIXELS) {
      clamped = true;
      if (side === "left" || side === "right") {
        const maxW = Math.max(src.width, Math.floor(MAX_SOURCE_PIXELS / Math.max(1, targetH)));
        const opposite = side === "left" ? next.right : next.left;
        next[side] = Math.max(0, maxW - src.width - opposite);
      } else {
        const maxH = Math.max(src.height, Math.floor(MAX_SOURCE_PIXELS / Math.max(1, targetW)));
        const opposite = side === "top" ? next.bottom : next.top;
        next[side] = Math.max(0, maxH - src.height - opposite);
      }
    }
    setExpandLeft(next.left);
    setExpandRight(next.right);
    setExpandTop(next.top);
    setExpandBottom(next.bottom);
    previewOutpaint(next.left, next.right, next.top, next.bottom);
    if (clamped) {
      const clampedW = src.width + next.left + next.right;
      const clampedH = src.height + next.top + next.bottom;
      setMessage(`Clamped to ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit (${clampedW.toLocaleString()} × ${clampedH.toLocaleString()} px).`);
    }
  }

  function applyOutpaintRatio(targetRatio: number, label: string) {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state?.canvas) return;
    const src = state.canvas;
    const curRatio = src.width / Math.max(1, src.height);
    let addW = 0;
    let addH = 0;
    if (curRatio < targetRatio) {
      addW = Math.max(0, Math.round(src.height * targetRatio) - src.width);
    } else if (curRatio > targetRatio) {
      addH = Math.max(0, Math.round(src.width / targetRatio) - src.height);
    }
    const { left: l, right: r, top: t, bottom: b } = distributeOutpaintByAnchor(addW, addH, anchorX, anchorY);
    if ((src.width + l + r) * (src.height + t + b) > MAX_SOURCE_PIXELS) {
      setStatus("error");
      setMessage(`Preset ${label} (${src.width + addW} × ${src.height + addH}) exceeds ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit.`);
      return;
    }
    setExpandLeft(l);
    setExpandRight(r);
    setExpandTop(t);
    setExpandBottom(b);
    previewOutpaint(l, r, t, b);
    setMessage(`Preset ${label}: ${src.width + addW} × ${src.height + addH} px ready.`);
  }

  function applyUniformExpand(px: number) {
    const state = docStatesRef.current[docStateIdxRef.current];
    if (state?.canvas) {
      const src = state.canvas;
      if ((src.width + px * 2) * (src.height + px * 2) > MAX_SOURCE_PIXELS) {
        setStatus("error");
        setMessage(`Expanded canvas (${src.width + px * 2} × ${src.height + px * 2}) exceeds ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit.`);
        return;
      }
    }
    outpaintDragRef.current = null;
    setOutpaintDraftBorders(null);
    setOutpaintDragMode("idle");
    setOutpaintClamped(false);
    setAnchorX(1);
    setAnchorY(1);
    setExpandLeft(px);
    setExpandRight(px);
    setExpandTop(px);
    setExpandBottom(px);
    previewOutpaint(px, px, px, px);
  }

  function startOutpaintDrag(
    e: React.PointerEvent<HTMLElement>,
    mode: "resize" | "move",
    handle?: OutpaintHandle
  ) {
    if (!canOutpaint || busy || spaceDown || Boolean(eyedropperTarget) || e.button !== 0) {
      return;
    }
    if (
      e.pointerType === "touch" &&
      (pinchActiveRef.current || suppressSingleTouchUntilAllUpRef.current || activeTouchPointersRef.current.size > 1)
    ) {
      return;
    }
    const state = docStatesRef.current[docStateIdxRef.current];
    if (!state?.canvas) return;
    const src = state.canvas;
    const startBorders: OutpaintBorders = {
      left: expandLeft,
      right: expandRight,
      top: expandTop,
      bottom: expandBottom
    };
    if (mode === "move" && !hasOutpaintPadding(startBorders)) {
      return;
    }

    e.stopPropagation();
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
    const renderedScale = getOverlayRenderedScale();
    drawingRef.current = true;
    strokeStartTimeRef.current = performance.now();
    activeDrawingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);

    outpaintDragRef.current = {
      mode,
      handle,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      renderedScale,
      startBorders,
      lastBorders: startBorders,
      srcW: src.width,
      srcH: src.height,
      clamped: false
    };
    setOutpaintDragMode(mode);
    setOutpaintDraftBorders(startBorders);
    setOutpaintClamped(false);
  }

  function moveOutpaintDrag(e: React.PointerEvent<HTMLElement>) {
    if (e.pointerType === "touch" && (pinchActiveRef.current || suppressSingleTouchUntilAllUpRef.current)) {
      return;
    }
    const drag = outpaintDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const dx = (e.clientX - drag.startClientX) / drag.renderedScale;
    const dy = (e.clientY - drag.startClientY) / drag.renderedScale;

    if (drag.mode === "move") {
      const next = moveOutpaintSource(drag.startBorders, dx, dy);
      drag.lastBorders = next;
      drag.clamped = false;
      setOutpaintDraftBorders(next);
      setOutpaintClamped(false);
      return;
    }

    if (drag.handle) {
      const res = resizeOutpaintBorders(
        drag.startBorders,
        drag.handle,
        dx,
        dy,
        drag.srcW,
        drag.srcH,
        MAX_SOURCE_PIXELS
      );
      drag.lastBorders = res.borders;
      drag.clamped = res.clamped;
      setOutpaintDraftBorders(res.borders);
      setOutpaintClamped(res.clamped);
    }
  }

  function endOutpaintDrag(e: React.PointerEvent<HTMLElement>) {
    const drag = outpaintDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    outpaintDragRef.current = null;
    drawingRef.current = false;
    if (activeDrawingPointerIdRef.current === e.pointerId) {
      activeDrawingPointerIdRef.current = null;
    }
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }
    const final = drag.lastBorders;
    setOutpaintDraftBorders(null);
    setOutpaintDragMode("idle");
    setOutpaintClamped(false);
    setExpandLeft(final.left);
    setExpandRight(final.right);
    setExpandTop(final.top);
    setExpandBottom(final.bottom);
    previewOutpaint(final.left, final.right, final.top, final.bottom);
    if (drag.clamped) {
      const clampedW = drag.srcW + final.left + final.right;
      const clampedH = drag.srcH + final.top + final.bottom;
      setMessage(`Clamped to ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit (${clampedW.toLocaleString()} × ${clampedH.toLocaleString()} px).`);
    }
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
      downloadLabelPrefix?: string;
      defaultDownloadLabel?: string;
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
            const fallbackLabel = config.defaultDownloadLabel ?? "model";
            const label = typeof msg.label === "string" && msg.label ? msg.label : fallbackLabel;
            if (total > 0) {
              const pct = Math.min(100, Math.round((loaded / total) * 100));
              const mbTotal = (total / 1048576).toFixed(1);
              const text = `Downloading ${label}… ${mbLoaded} / ${mbTotal} MB (${pct}%)`;
              if (options?.onProgress) {
                const prefix = config.downloadLabelPrefix ?? `Downloading ${fallbackLabel}`;
                options.onProgress(pct, `${prefix} · ${pct}%`);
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
    setGenerateCacheRefreshToken(t => t + 1);
    if (announce) {
      const label = modelKey ? MODEL_CATALOG[modelKey]?.name ?? modelKey : "All cached AI models";
      setMessage(modelKey ? `Cleared ${label} from local model cache.` : `${label} cleared from local cache.`);
    }
  }

  async function downloadModel(
    modelKey: ModelKey,
    onProgress?: (info: ModelDownloadProgress) => void,
    options?: ModelDownloadOptions
  ): Promise<number | null> {
    const ortPath = new URL("ort/", window.location.href).href;
    const modelName = MODEL_CATALOG[modelKey]?.displayName ?? MODEL_CATALOG[modelKey]?.name ?? modelKey;
    setPrefetchingModel(true);
    setStatus("running");
    setProgress(null);
    setMessage(formatModelDownloadStatus(modelName, 0, 0).message);
    try {
      const sizeBytes = await getRequestController().run<number | null>(
        { type: "prefetchModel", ortPath, modelKey },
        [],
        {
          onMessage: msg => {
            if (msg.type === "progress") {
              const loaded = Number(msg.loaded) || 0;
              const total = Number(msg.total) || 0;
              onProgress?.({ loaded, total });
              const nextStatus = formatModelDownloadStatus(modelName, loaded, total);
              setProgress(nextStatus.pct);
              setMessage(nextStatus.message);
              return undefined;
            }
            if (msg.type === "status" && typeof msg.message === "string") {
              onProgress?.({
                loaded: -1,
                total: -1,
                statusText: msg.message
              });
              setMessage(msg.message);
              return undefined;
            }
            if (msg.type === "modelPrefetched") {
              return typeof msg.sizeBytes === "number" && Number.isFinite(msg.sizeBytes) && msg.sizeBytes >= 0
                ? msg.sizeBytes
                : null;
            }
            return undefined;
          }
        }
      );
      if (!options?.suppressCacheRefresh) {
        setModelCacheRefreshToken(t => t + 1);
      }
      setGenerateCacheRefreshToken(t => t + 1);
      setStatus("ready");
      setMessage(`Cached ${modelName} for offline use.`);
      return sizeBytes;
    } catch (err) {
      if (isAbortError(err)) {
        setStatus("ready");
        setMessage("Model download cancelled.");
      } else {
        setStatus("error");
        setMessage(err instanceof Error ? err.message : `Failed to download ${modelName}.`);
      }
      setGenerateCacheRefreshToken(t => t + 1);
      throw err;
    } finally {
      setProgress(null);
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
  ): Promise<{
    rgba: ArrayBuffer;
    width: number;
    height: number;
    facesDetected?: number;
    facesRestored?: number;
    facesSkippedByMask?: number;
  }> {
    return runInferenceTask(payload, transfer, options, {
      downloadLabelPrefix: "Downloading model",
      handleTileProgress: true,
      extractResult: (msg) => {
        if (msg.type !== "result") return undefined;
        return {
          rgba: msg.rgba as ArrayBuffer,
          width: Number(msg.width),
          height: Number(msg.height),
          facesDetected: typeof msg.facesDetected === "number" ? msg.facesDetected : undefined,
          facesRestored: typeof msg.facesRestored === "number" ? msg.facesRestored : undefined,
          facesSkippedByMask: typeof msg.facesSkippedByMask === "number" ? msg.facesSkippedByMask : undefined
        };
      }
    });
  }

  function runFaceDetectTask(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (pct: number, label: string) => void;
      onStatus?: (msg: string) => void;
    }
  ): Promise<{ faces: DetectedFace[]; width: number; height: number; engine: Engine }> {
    return runInferenceTask(payload, transfer, options, {
      downloadLabelPrefix: "Downloading face detector",
      handleTileProgress: false,
      extractResult: (msg) => {
        if (msg.type !== "faceDetected") return undefined;
        return {
          faces: Array.isArray(msg.faces) ? (msg.faces as DetectedFace[]) : [],
          width: Number(msg.width),
          height: Number(msg.height),
          engine: msg.engine as Engine
        };
      }
    });
  }

  function runEstimateDepthTask(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (pct: number, label: string) => void;
      onStatus?: (msg: string) => void;
    }
  ): Promise<{ depth: ArrayBuffer; width: number; height: number; engine: Engine }> {
    return runInferenceTask(payload, transfer, options, {
      downloadLabelPrefix: "Downloading depth model",
      handleTileProgress: false,
      extractResult: (msg) => {
        if (msg.type !== "depthResult") return undefined;
        return {
          depth: msg.depth as ArrayBuffer,
          width: Number(msg.width),
          height: Number(msg.height),
          engine: msg.engine as Engine
        };
      }
    });
  }

  function runCutoutTask(
    payload: { type: "cutout"; postProcess: CutoutPostProcessOptions; [key: string]: unknown },
    transfer: Transferable[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (pct: number, label: string) => void;
      onStatus?: (msg: string) => void;
    }
  ): Promise<{ rgba: ArrayBuffer; width: number; height: number; engine: Engine }>;
  function runCutoutTask(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (pct: number, label: string) => void;
      onStatus?: (msg: string) => void;
    }
  ): Promise<{ alpha: ArrayBuffer; rgba?: ArrayBuffer; width: number; height: number; engine: Engine }>;
  function runCutoutTask(
    payload: Record<string, unknown>,
    transfer: Transferable[],
    options?: {
      signal?: AbortSignal;
      onProgress?: (pct: number, label: string) => void;
      onStatus?: (msg: string) => void;
    }
  ): Promise<{ alpha?: ArrayBuffer; rgba?: ArrayBuffer; width: number; height: number; engine: Engine }> {
    return runInferenceTask(payload, transfer, options, {
      downloadLabelPrefix: "Downloading cutout model",
      handleTileProgress: false,
      extractResult: (msg) => {
        if (msg.type !== "cutoutResult") return undefined;
        return {
          ...(msg.alpha !== undefined ? { alpha: msg.alpha as ArrayBuffer } : {}),
          ...(msg.rgba !== undefined ? { rgba: msg.rgba as ArrayBuffer } : {}),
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
    return runInferenceTask(payload, transfer, undefined, {
      defaultDownloadLabel: MODEL_CATALOG.samEncoder.displayName,
      handleTileProgress: false,
      extractResult: (msg) => {
        if (msg.type !== "segmentEncoded") return undefined;
        return {
          imageVersion: Number(msg.imageVersion),
          engine: msg.engine as Engine,
          cached: Boolean(msg.cached)
        };
      }
    });
  }

  function runSegmentDecodeTask(
    payload: Record<string, unknown>
  ): Promise<{
    imageVersion: number;
    patch: MaskPatch | null;
    destRect: Rect | null;
    isPreview: boolean;
    decodeId: number;
    iouScore: number;
    engine: Engine;
  }> {
    return runInferenceTask(payload, [], undefined, {
      defaultDownloadLabel: MODEL_CATALOG.samDecoder.displayName,
      handleTileProgress: false,
      extractResult: (msg) => {
        if (msg.type !== "segmentDecoded") return undefined;
        const rawPatch = msg.patch as { rect: Rect; data: ArrayBuffer } | null;
        const patch: MaskPatch | null = rawPatch
          ? { rect: rawPatch.rect, data: new Uint8Array(rawPatch.data) }
          : null;
        const rawDestRect = msg.destRect as Rect | null | undefined;
        return {
          imageVersion: Number(msg.imageVersion),
          patch,
          destRect: rawDestRect ?? (patch ? patch.rect : null),
          isPreview: Boolean(msg.isPreview),
          decodeId: Number(msg.decodeId) || 0,
          iouScore: Number(msg.iouScore) || 0,
          engine: msg.engine as Engine
        };
      }
    });
  }

  function startSegmentMaterialize(preview: SegmentPreviewOverlay): Promise<MaskPatch | null> {
    if (!preview.isPreview) {
      return Promise.resolve(preview.patch);
    }
    const imageVersion = preview.imageVersion ?? sourceImageVersionRef.current;
    const decodeId = preview.decodeId ?? 0;
    const existing = segmentMaterializePromiseRef.current;
    if (existing && existing.decodeId === decodeId && existing.imageVersion === imageVersion) {
      return existing.promise;
    }
    const promise = runSegmentDecodeTask({
      type: "segmentMaterialize",
      imageVersion,
      decodeId: decodeId > 0 ? decodeId : undefined
    })
      .then(decoded => {
        if (
          decoded.patch &&
          sourceImageVersionRef.current === imageVersion &&
          segmentPreviewPatchRef.current?.decodeId === decodeId
        ) {
          segmentPreviewPatchRef.current = {
            ...segmentPreviewPatchRef.current,
            patch: decoded.patch,
            destRect: decoded.patch.rect,
            isPreview: false
          };
        }
        return decoded.patch;
      })
      .catch(async () => {
        // Fallback: if worker logit cache was evicted by a concurrent hover, decode at full resolution.
        if (
          sourceImageVersionRef.current !== imageVersion ||
          segmentPointsRef.current.length === 0
        ) {
          return null;
        }
        try {
          const ortPath = new URL("ort/", window.location.href).href;
          const decoded = await runSegmentDecodeTask({
            type: "segmentDecode",
            ortPath,
            engine,
            imageVersion,
            points: segmentPointsRef.current
          });
          return decoded.patch;
        } catch {
          return null;
        }
      });

    segmentMaterializePromiseRef.current = { decodeId, imageVersion, promise };
    return promise;
  }

  async function encodeSegmentCanvas(params: {
    base: HTMLCanvasElement;
    ortPath: string;
    activeEngine: Engine;
    imageVersion: number;
    runEpoch: number;
    statusMessage: string;
  }): Promise<boolean> {
    const { base, ortPath, activeEngine, imageVersion, runEpoch, statusMessage } = params;
    setMessage(statusMessage);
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
    if (cancelEpochRef.current !== runEpoch || sourceImageVersionRef.current !== imageVersion) {
      return false;
    }
    segmentEmbeddingVersionRef.current = imageVersion;
    setSegmentEmbeddingCached(true);
    setModelCacheRefreshToken(t => t + 1);
    return true;
  }

  function reportSegmentError(
    err: unknown,
    activeEngine: Engine,
    defaultModelKey: ModelKey
  ) {
    const resolved = resolveInferenceError(err, {
      handleAbort: false,
      operation: "segment",
      defaultEngine: activeEngine,
      defaultModelKey,
      formatFailureMessage: detail => detail
    });
    setStatus("error");
    setMessage(resolved.message);
    setInferenceError(resolved.inferenceError);
  }

  async function ensureSegmentEncoded(overrides?: { engine?: Engine }) {
    const base = imageCanvas.current;
    if (!base || base.width <= 0 || base.height <= 0 || busyRef.current) return;
    const imageVersion = sourceImageVersionRef.current;
    if (segmentEmbeddingVersionRef.current === imageVersion) return;

    const activeEngine = overrides?.engine ?? engine;
    const runEpoch = cancelEpochRef.current;
    setBusy(true);
    setInferenceError(null);
    setProgress(null);
    setStatus("running");
    const ortPath = new URL("ort/", window.location.href).href;

    try {
      const encoded = await encodeSegmentCanvas({
        base,
        ortPath,
        activeEngine,
        imageVersion,
        runEpoch,
        statusMessage: "Preparing Object Select (encoding image)…"
      });
      if (!encoded) return;
      setStatus("ready");
      setMessage("Object Select ready · Hover over an object to preview, click to select.");
    } catch (err) {
      if (isAbortError(err) || cancelEpochRef.current !== runEpoch) {
        setStatus("ready");
        return;
      }
      reportSegmentError(err, activeEngine, "samEncoder");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  function runSegmentHoverPreview(pt: Point) {
    if (
      workspace !== "restore" ||
      tool !== "object" ||
      showResult ||
      busyRef.current ||
      segmentPointsRef.current.length > 0
    ) {
      return;
    }
    const imageVersion = sourceImageVersionRef.current;
    if (segmentEmbeddingVersionRef.current !== imageVersion) return;
    if (segmentHoverInFlightRef.current) {
      segmentHoverPendingRef.current = pt;
      return;
    }

    segmentHoverLastPtRef.current = pt;
    segmentHoverInFlightRef.current = true;
    const ortPath = new URL("ort/", window.location.href).href;
    void runSegmentDecodeTask({
      type: "segmentDecode",
      ortPath,
      engine,
      imageVersion,
      points: [{ x: pt.x, y: pt.y, label: 1 }],
      previewMode: true,
      maxDecodeDim: SAM_MASK_SIZE
    })
      .then(decoded => {
        if (
          workspace === "restore" &&
          tool === "object" &&
          !showResult &&
          segmentPointsRef.current.length === 0 &&
          sourceImageVersionRef.current === imageVersion
        ) {
          const preview: SegmentPreviewOverlay | null = decoded.patch
            ? {
                patch: decoded.patch,
                destRect: decoded.destRect ?? decoded.patch.rect,
                isPreview: decoded.isPreview,
                decodeId: decoded.decodeId,
                imageVersion: decoded.imageVersion
              }
            : null;
          segmentHoverResultRef.current = { x: pt.x, y: pt.y, preview };
          segmentHoverPreviewRef.current = preview;
          if (preview) {
            paintOverlay(null, (ctx, cw, ch) => {
              drawSegmentPreview(ctx, cw, ch, preview, segmentPointsRef.current);
            });
          } else {
            segmentPreviewCanvasCacheRef.current = null;
            paintOverlay(null);
          }
        }
      })
      .catch(() => {
        // Ignore hover preview cancellations or transient errors.
      })
      .finally(() => {
        segmentHoverInFlightRef.current = false;
        const pending = segmentHoverPendingRef.current;
        segmentHoverPendingRef.current = null;
        if (
          pending &&
          segmentPointsRef.current.length === 0 &&
          tool === "object" &&
          workspace === "restore" &&
          !showResult &&
          !busyRef.current
        ) {
          const baseW = imageCanvas.current?.width ?? 0;
          const baseH = imageCanvas.current?.height ?? 0;
          if (shouldTriggerSegmentHoverDecode(pending, segmentHoverLastPtRef.current, baseW, baseH)) {
            runSegmentHoverPreview(pending);
          }
        }
      });
  }

  useEffect(() => {
    if (workspace !== "restore" || tool !== "object" || !fileName || showResult) return;
    setSegmentPromptMode("include");
    const imageVersion = sourceImageVersionRef.current;
    if (
      segmentEmbeddingVersionRef.current !== imageVersion &&
      segmentAutoEncodeVersionRef.current !== imageVersion &&
      !busyRef.current
    ) {
      segmentAutoEncodeVersionRef.current = imageVersion;
      void ensureSegmentEncoded();
    }
  }, [workspace, tool, fileName, showResult, segmentEmbeddingCached]);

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

    segmentHoverPendingRef.current = null;
    segmentHoverResultRef.current = null;
    segmentHoverPreviewRef.current = null;
    segmentHoverLastPtRef.current = null;
    segmentMaterializePromiseRef.current = null;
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
        const encoded = await encodeSegmentCanvas({
          base,
          ortPath,
          activeEngine,
          imageVersion,
          runEpoch,
          statusMessage: "Encoding local SAM image embedding…"
        });
        if (!encoded) return;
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

      const nextPreview: SegmentPreviewOverlay | null = decoded.patch
        ? {
            patch: decoded.patch,
            destRect: decoded.destRect ?? decoded.patch.rect,
            isPreview: false,
            decodeId: decoded.decodeId,
            imageVersion: decoded.imageVersion
          }
        : null;
      segmentPreviewPatchRef.current = nextPreview;
      setSegmentPreviewPatch(nextPreview);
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
      reportSegmentError(err, activeEngine, activeModelKey);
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
    segmentHoverPendingRef.current = null;
    segmentHoverResultRef.current = null;
    clearSegmentDraft();
    setSegmentPromptMode("include");
    setStatus("ready");
    setMessage(
      segmentEmbeddingCached
        ? "Object selection reset · Hover over an object to preview, click to select."
        : "Object selection reset."
    );
  }

  async function applySegmentMask(): Promise<boolean> {
    const preview = segmentPreviewPatchRef.current;
    const mask = maskCanvas.current;
    if (!preview || !mask || busyRef.current || segmentApplyingRef.current) return false;
    segmentApplyingRef.current = true;
    try {
      const fullPatch = preview.isPreview ? await startSegmentMaterialize(preview) : preview.patch;
      if (!fullPatch || !maskCanvas.current) return false;
      const mctx = maskCanvas.current.getContext("2d", { willReadFrequently: true });
      if (!mctx) return false;
      const applied = applyMaskPatchToCanvas(
        mctx,
        maskCanvas.current.width,
        maskCanvas.current.height,
        fullPatch,
        selectionMode
      );
      if (applied) {
        if (selectionMode === "add") {
          const merged = mergeBounds(maskBoundsRef.current, applied);
          maskBoundsRef.current = merged;
          setMaskBounds(merged);
        } else {
          recomputeBoundsFromMask();
        }
        pushCommand({ kind: "patch", rect: fullPatch.rect, data: fullPatch.data, mode: selectionMode });
      }
      clearSegmentDraft();
      setStatus("ready");
      setMessage(
        selectionMode === "add"
          ? "Applied object mask to selection · Ready for Restore or refinement."
          : "Subtracted object mask from selection."
      );
      return true;
    } finally {
      segmentApplyingRef.current = false;
    }
  }

  async function addBatchFiles(
    fileList: FileList | readonly File[],
    extraSkippedCount = 0,
    options?: { fromDirectory?: boolean; truncated?: boolean; source?: "drop" | "picker" }
  ) {
    if (batchRunningRef.current || batchRunning) {
      setMessage("A batch job is currently running. Stop it before adding new files.");
      return;
    }
    const rawFiles = Array.from(fileList);
    const incoming = rawFiles.filter(isSupportedImageFile);
    const skippedCount = rawFiles.length - incoming.length + extraSkippedCount;
    if (incoming.length === 0) {
      setStatus("error");
      if (options?.fromDirectory) {
        setMessage(
          options.source === "picker"
            ? "No supported images were found in the selected folder (PNG, JPG, WebP, BMP, RAW, TIFF, or SVG)."
            : "No supported images were found in the dropped folder (PNG, JPG, WebP, BMP, RAW, TIFF, or SVG)."
        );
      } else {
        setMessage("Please choose supported image files (PNG, JPG, WebP, BMP, RAW, TIFF, or SVG).");
      }
      return;
    }

    const importGen = batchImportGenRef.current;
    const entries = incoming.map(file => ({
      id: `batch-${++batchIdRef.current}`,
      file
    }));

    await inspectFilesForQueue(entries, {
      isCancelled: () => batchImportGenRef.current !== importGen,
      onBatchReady: readyBatch => {
        if (batchImportGenRef.current !== importGen) {
          for (const item of readyBatch) {
            if (item.thumbnailUrl) URL.revokeObjectURL(item.thumbnailUrl);
          }
          return;
        }
        const activeBatch: BatchQueueItem[] = [];
        for (const item of readyBatch) {
          if (removedBatchIdsRef.current.has(item.id)) {
            if (item.thumbnailUrl) URL.revokeObjectURL(item.thumbnailUrl);
          } else {
            activeBatch.push(item);
          }
        }
        if (activeBatch.length === 0) return;
        setBatchItems(prev => {
          const existingIds = new Set(prev.map(item => item.id));
          const uniqueItems = activeBatch.filter(item => !existingIds.has(item.id));
          if (uniqueItems.length === 0) return prev;
          return [...prev, ...uniqueItems];
        });
      }
    });

    if (batchImportGenRef.current !== importGen) {
      return;
    }

    setStatus("ready");
    const skippedNote =
      skippedCount > 0
        ? ` (skipped ${skippedCount} unsupported ${skippedCount === 1 ? "file" : "files"})`
        : "";
    const truncatedNote = options?.truncated
      ? ` · Folder scan capped at ${MAX_DROP_FILES} files`
      : "";
    setMessage(
      `Added ${entries.length} ${entries.length === 1 ? "image" : "images"} to batch queue${skippedNote}${truncatedNote}.`
    );
  }

  function handleDroppedFiles(
    fileList: FileList | readonly File[] | null | undefined,
    options?: { fromDirectory?: boolean; truncated?: boolean }
  ) {
    const route = routeDroppedFiles(fileList, {
      busy: busyRef.current || busy,
      batchRunning: batchRunningRef.current || batchRunning,
      fromDirectory: options?.fromDirectory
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
    void addBatchFiles(route.files, route.skippedCount, {
      fromDirectory: options?.fromDirectory,
      truncated: options?.truncated,
      source: "drop"
    });
  }
  handleDroppedFilesRef.current = handleDroppedFiles;

  function handleBatchRecipeChange(nextRecipe: BatchRecipe) {
    setBatchRecipe(nextRecipe);
    setActiveBatchPresetId("");
    activeBatchRecipePersisterRef.current?.schedule(nextRecipe);
  }

  function handleSelectBatchPreset(presetId: string) {
    const found = allBatchPresets.find(p => p.id === presetId);
    if (!found) return;
    setActiveBatchPresetId(found.id);
    setBatchRecipe(found.recipe);
    activeBatchRecipePersisterRef.current?.saveNow(found.recipe);
    setMessage(`Loaded preset "${found.name}".`);
  }

  function handleSaveBatchPreset(name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    activeBatchRecipePersisterRef.current?.flush();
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

  async function handleExportBatchRecipeBundle() {
    const activePreset = allBatchPresets.find(p => p.id === activeBatchPresetId);
    const recipeName = activePreset?.name || "Batch Recipe";
    const bundle = await exportBatchRecipeBundle(recipeName, batchRecipe);
    const slug =
      recipeName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "batch-recipe";
    triggerTextFileDownload(
      JSON.stringify(bundle, null, 2),
      `${slug}.kroma-recipe.json`,
      "application/json;charset=utf-8"
    );
    setMessage(
      `Exported batch recipe "${bundle.name}"${
        bundle.luts.length > 0 ? ` with ${bundle.luts.length} embedded 3D LUT` : ""
      }.`
    );
  }

  async function handleImportBatchRecipeBundle(file: File) {
    try {
      if (file.size > MAX_PRESET_BUNDLE_BYTES) {
        throw new Error(
          `Batch recipe bundle is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum supported size is ${MAX_PRESET_BUNDLE_BYTES / (1024 * 1024)} MB.`
        );
      }
      const text = await file.text();
      const result = await importBatchRecipeBundle(text);
      const nextLibrary = await listLut3Ds();
      setLutLibrary(nextLibrary);
      setLutCacheVersion(v => v + 1);
      const { preset, userPresets } = upsertUserBatchPreset(result.name, result.recipe);
      setUserBatchPresets(userPresets);
      setActiveBatchPresetId(preset.id);
      setBatchRecipe(preset.recipe);
      activeBatchRecipePersisterRef.current?.saveNow(preset.recipe);
      const missingNote =
        result.missingLutIds.length > 0
          ? " (referenced 3D LUT missing — re-attach in Color & Tone card)"
          : "";
      setMessage(
        `Imported batch recipe "${preset.name}"${
          result.importedLutCount > 0 ? ` and ${result.importedLutCount} 3D LUT` : ""
        }.${missingNote}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to import batch recipe bundle.";
      setMessage(msg);
      throw err;
    }
  }

  function clearBatchRemoveUndo(revokeUrls: boolean) {
    if (batchRemoveUndoTimerRef.current !== null) {
      window.clearTimeout(batchRemoveUndoTimerRef.current);
      batchRemoveUndoTimerRef.current = null;
    }
    const pending = batchRemoveUndoRef.current;
    if (pending && revokeUrls) {
      for (const entry of pending.entries) {
        if (entry.item.thumbnailUrl) URL.revokeObjectURL(entry.item.thumbnailUrl);
        if (entry.item.outputThumbnailUrl) URL.revokeObjectURL(entry.item.outputThumbnailUrl);
      }
    }
    batchRemoveUndoRef.current = null;
    setBatchRemoveUndo(null);
  }

  function toggleBatchItemIncluded(id: string) {
    if (batchRunning) return;
    setBatchItems(prev =>
      prev.map(item =>
        item.id === id ? { ...item, included: !isBatchItemIncluded(item) } : item
      )
    );
  }

  function setBatchItemsIncluded(ids: string[], included: boolean) {
    if (batchRunning || ids.length === 0) return;
    const idSet = new Set(ids);
    setBatchItems(prev =>
      prev.map(item => (idSet.has(item.id) ? { ...item, included } : item))
    );
  }

  function removeSelectedBatchItems(ids: string[]) {
    if (batchRunning || ids.length === 0) return;
    const idSet = new Set(ids);
    const current = batchItemsRef.current;
    const removedEntries: BatchRemovedEntry[] = [];
    const remaining: BatchQueueItem[] = [];
    current.forEach((item, index) => {
      if (idSet.has(item.id)) {
        removedBatchIdsRef.current.add(item.id);
        removedEntries.push({ item, index });
      } else {
        remaining.push(item);
      }
    });
    if (removedEntries.length === 0) return;
    clearBatchRemoveUndo(true);
    batchItemsRef.current = remaining;
    setBatchItems(remaining);
    const nextUndo = {
      id: ++batchUndoIdRef.current,
      entries: removedEntries
    };
    batchRemoveUndoRef.current = nextUndo;
    setBatchRemoveUndo(nextUndo);
    batchRemoveUndoTimerRef.current = window.setTimeout(() => {
      clearBatchRemoveUndo(true);
    }, 8000);
  }

  function undoRemoveBatchItems() {
    if (batchRunning) return;
    const pending = batchRemoveUndoRef.current;
    if (!pending) return;
    clearBatchRemoveUndo(false);
    for (const entry of pending.entries) {
      removedBatchIdsRef.current.delete(entry.item.id);
    }
    setBatchItems(prev => restoreRemovedBatchItems(prev, pending.entries));
    setStatus("ready");
    setMessage(
      `Restored ${pending.entries.length} ${pending.entries.length === 1 ? "item" : "items"} to batch queue.`
    );
  }

  function dismissBatchRemoveUndo() {
    clearBatchRemoveUndo(true);
  }

  function removeBatchItem(id: string) {
    removeSelectedBatchItems([id]);
  }

  function clearBatchQueue() {
    if (batchRunning) return;
    batchImportGenRef.current += 1;
    removedBatchIdsRef.current.clear();
    clearBatchRemoveUndo(true);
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
    setBatchItems(prev => {
      let found = false;
      const next = prev.map(it => {
        if (it.id !== itemId) return it;
        found = true;
        let nextOutputThumb = it.outputThumbnailUrl;
        if ("outputThumbnailUrl" in patch) {
          if (it.outputThumbnailUrl && it.outputThumbnailUrl !== patch.outputThumbnailUrl) {
            URL.revokeObjectURL(it.outputThumbnailUrl);
          }
          nextOutputThumb = patch.outputThumbnailUrl;
        } else if (patch.outputBlob) {
          if (it.outputThumbnailUrl) {
            URL.revokeObjectURL(it.outputThumbnailUrl);
          }
          nextOutputThumb = undefined;
        }
        return { ...it, ...patch, outputThumbnailUrl: nextOutputThumb };
      });
      if (!found && patch.outputThumbnailUrl) {
        URL.revokeObjectURL(patch.outputThumbnailUrl);
      }
      return found ? next : prev;
    });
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
      runCutoutWorker: ({ width, height, imageRgba, postProcess, signal, onProgress }) =>
        runCutoutTask(
          {
            type: "cutout",
            ortPath,
            engine: activeEngine,
            width,
            height,
            imageRgba,
            ...(postProcess ? { postProcess } : {})
          },
          [imageRgba],
          {
            signal,
            onProgress: (pct, label) => onProgress(pct, label),
            onStatus: msg => setMessage(msg)
          }
        ),
      runEnhanceWorker: ({ modelKey, width, height, imageRgba, blendPct, fidelityPct, saturationPct, signal, onProgress }) =>
        runWorkerTask(
          modelKey === "colorize"
            ? {
                type: "colorize",
                ortPath,
                engine: activeEngine,
                width,
                height,
                saturationPct: saturationPct ?? 100,
                blendPct: blendPct ?? 90,
                imageRgba
              }
            : modelKey === "face_restore"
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
      const activePresetName = allBatchPresets.find(p => p.id === activeBatchPresetId)?.name;
      const summary = await runner.run(
        itemsToRun,
        batchRecipe,
        handleBatchItemUpdate,
        controller.signal,
        fullQueueSnapshot,
        { presetName: activePresetName }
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
    activeBatchRecipePersisterRef.current?.flush();
    const current = batchItemsRef.current;
    if (current.length === 0) return;
    const currentHash = computeRecipeHash(batchRecipe);
    const { includedItems, pendingItems, shouldResetIncluded } = getBatchRunCandidates(
      current,
      currentHash
    );
    if (includedItems.length === 0) return;
    if (pendingItems.length > 0) {
      void executeBatchRun(pendingItems, current);
    } else if (shouldResetIncluded) {
      const includedIds = new Set(includedItems.map(i => i.id));
      const reset = current.map(i => {
        if (!includedIds.has(i.id)) return i;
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
      const toRun = reset.filter(i => includedIds.has(i.id));
      setBatchItems(reset);
      void executeBatchRun(toRun, reset);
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
    if (!target || batchRunning || busy) return;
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

  function openBatchItemInStudio(id: string) {
    if (batchRunning || busy) return;
    const target = batchItemsRef.current.find(i => i.id === id);
    if (!target || target.status === "processing") return;
    const targetFile = resolveBatchItemStudioFile(target, computeRecipeHash(batchRecipe));
    openImage(targetFile);
    if (isSupportedImageFile(targetFile)) {
      switchWorkspace("restore", { skipDraftCleanup: true });
    }
  }

  function cancelBatch() {
    batchAbortRef.current?.abort();
  }

  function downloadSingleBatchItem(id: string) {
    const target = batchItemsRef.current.find(i => i.id === id);
    if (!target || !target.outputBlob) return;
    const activePresetName = allBatchPresets.find(p => p.id === activeBatchPresetId)?.name;
    const resolvedMap = resolveBatchOutputNames(
      batchItemsRef.current,
      [target],
      batchRecipe,
      { presetName: activePresetName }
    );
    const leafName = extractLeafFilename(
      resolvedMap.get(target.id) || target.outputName || target.name
    );
    const url = URL.createObjectURL(target.outputBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = leafName;
    a.click();
    URL.revokeObjectURL(url);
    setStatus("ready");
    setMessage(`Downloaded ${leafName} (${formatBytes(target.outputBlob.size)}).`);
  }

  async function downloadBatchZip() {
    const currentHash = computeRecipeHash(batchRecipe);
    const { hasOutdatedIncluded, readyItems: ready } = getBatchZipExportPlan(
      batchItemsRef.current,
      currentHash
    );
    if (hasOutdatedIncluded) {
      setStatus("error");
      setMessage("Recipe changed since the last run. Re-run outdated selected items before downloading ZIP.");
      return;
    }
    if (ready.length === 0 || batchZipping) return;
    setBatchZipping(true);
    try {
      const activePresetName = allBatchPresets.find(p => p.id === activeBatchPresetId)?.name;
      const resolvedNames = resolveBatchOutputNames(
        batchItemsRef.current,
        ready,
        batchRecipe,
        { presetName: activePresetName }
      );
      const zipBlob = await createZipBlob(
        ready.map(item => ({
          name: resolvedNames.get(item.id) || item.outputName || item.name,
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

  function showComparison(
    beforeCanvas: HTMLCanvasElement,
    afterCanvas: HTMLCanvasElement,
    doneMsg: string,
    source: ComparisonSource = null
  ) {
    beforeCanvasRef.current = beforeCanvas;
    setResultCanvas(afterCanvas);
    setCompareRevision(r => r + 1);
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

    if (dustPreviewPatchRef.current) {
      applyDustPreviewMask();
    }
    if (segmentPreviewPatchRef.current) {
      await applySegmentMask();
    }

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

    const isOutpaint = workspaceRef.current === "expand";
    const inpaintModelKey: "migan" | "lama" = isOutpaint ? "lama" : "migan";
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
        defaultModelKey: inpaintModelKey,
        procRes: activeProcRes,
        formatFailureMessage: () => formatRestoreFailureMessage()
      },
      async () => {
        for (let i = 0; i < clusters.length; i++) {
          if (docIdRef.current !== activeDocId || cancelEpochRef.current !== runCancelEpoch) return;
          const { roi, writeRect, inferW, inferH, downscaled } = clusters[i];
          const { width: txW, height: txH } = resolveInpaintTransferDimensions(inpaintModelKey, inferW, inferH);
          const effectiveDownscaled = downscaled || txW < roi.w || txH < roi.h;
          setMessage(
            `${isOutpaint ? "Outpainting" : "Restoring"} region ${i + 1} / ${clusters.length} (${roi.w}×${roi.h}${effectiveDownscaled ? ` → ${txW}×${txH} budget` : ""})…`
          );

          let roiImgCanvas: HTMLCanvasElement | null = null;
          let roiMaskCanvas: HTMLCanvasElement | null = null;
          let rawRoi: HTMLCanvasElement | null = null;
          let roiScaled: HTMLCanvasElement | null = null;
          let featherMaskCanvas: HTMLCanvasElement | null = null;
          try {
            roiImgCanvas = document.createElement("canvas");
            roiImgCanvas.width = txW;
            roiImgCanvas.height = txH;
            const roiImgCtx = roiImgCanvas.getContext("2d", { willReadFrequently: true })!;
            roiImgCtx.drawImage(image, roi.x, roi.y, roi.w, roi.h, 0, 0, txW, txH);

            const roiImgData = roiImgCtx.getImageData(0, 0, txW, txH);
            fillTransparentForInpaint(roiImgData, expandBg, expandSolid);

            roiMaskCanvas = document.createElement("canvas");
            roiMaskCanvas.width = txW;
            roiMaskCanvas.height = txH;
            const rmCtx = roiMaskCanvas.getContext("2d", { willReadFrequently: true })!;
            rmCtx.imageSmoothingEnabled = false;
            rmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, txW, txH);

            const imgBuf = roiImgData.data.buffer;
            const maskBuf = rmCtx.getImageData(0, 0, txW, txH).data.buffer;

            const res = await runWorkerTask(
              { type: "run", ortPath, engine: activeEngine, modelKey: inpaintModelKey, width: txW, height: txH, imageRgba: imgBuf, maskRgba: maskBuf },
              [imgBuf, maskBuf]
            );
            if (docIdRef.current !== activeDocId) return;

            rawRoi = document.createElement("canvas");
            rawRoi.width = res.width;
            rawRoi.height = res.height;
            rawRoi.getContext("2d", { willReadFrequently: true })!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);

            roiScaled = document.createElement("canvas");
            roiScaled.width = roi.w;
            roiScaled.height = roi.h;
            roiScaled.getContext("2d", { willReadFrequently: true })!.drawImage(rawRoi, 0, 0, roi.w, roi.h);

            featherMaskCanvas = document.createElement("canvas");
            featherMaskCanvas.width = roi.w;
            featherMaskCanvas.height = roi.h;
            const fmCtx = featherMaskCanvas.getContext("2d", { willReadFrequently: true })!;
            if (featherPx > 0) fmCtx.filter = `blur(${featherPx}px)`;
            fmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, roi.w, roi.h);
            fmCtx.filter = "none";

            const target = writeRect ?? roi;
            const localX = target.x - roi.x;
            const localY = target.y - roi.y;

            const origRoi = outCtx.getImageData(target.x, target.y, target.w, target.h);
            const repRoi = roiScaled.getContext("2d")!.getImageData(localX, localY, target.w, target.h);
            const rawMaskRoi = mask.getContext("2d")!.getImageData(target.x, target.y, target.w, target.h);
            const maskRoi = fmCtx.getImageData(localX, localY, target.w, target.h);
            // Keep 100% repair opacity everywhere inside the unfeathered mask so fake border pixels never bleed back in
            for (let p = 0; p < maskRoi.data.length; p += 4) {
              if (rawMaskRoi.data[p] < 128) maskRoi.data[p] = 0;
            }
            const blended = compositeMaskedRegion(origRoi.data, repRoi.data, maskRoi.data);
            outCtx.putImageData(new ImageData(blended, target.w, target.h), target.x, target.y);
          } finally {
            releaseCanvas(roiImgCanvas);
            releaseCanvas(roiMaskCanvas);
            releaseCanvas(rawRoi);
            releaseCanvas(roiScaled);
            releaseCanvas(featherMaskCanvas);
          }
        }

        if (docIdRef.current !== activeDocId || cancelEpochRef.current !== runCancelEpoch) return;
        setInferenceError(null);
        setModelCacheRefreshToken(t => t + 1);
        const cmpSrc: ComparisonSource = workspaceRef.current === "expand" ? "expand" : "restore";
        showComparison(
          image,
          outCanvas,
          `Restored ${clusters.length} region${clusters.length > 1 ? "s" : ""}. Compare or commit result.`,
          cmpSrc
        );
      }
    );
  }

  async function detectFaces(overrides?: { engine?: Engine }) {
    const source = getCommittedCanvas();
    if (!source || !fileName || busy) return;

    const activeEngine = overrides?.engine ?? engine;
    const activeDocId = docIdRef.current;
    const startImageVersion = sourceImageVersionRef.current;
    setInferenceError(null);
    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Detecting faces locally (~0.2 MB YuNet)…");

    const w = source.width;
    const h = source.height;
    const imgBuf = source.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
    const ortPath = new URL("ort/", window.location.href).href;

    await runSingleImageInference(
      activeDocId,
      {
        operation: "face_detect",
        defaultEngine: activeEngine,
        defaultModelKey: "faceDetect",
        handleAbort: true,
        reportBannerError: true,
        formatFailureMessage: detail => `Face detection failed: ${detail}`
      },
      async () => {
        const res = await runFaceDetectTask(
          {
            type: "faceDetect",
            ortPath,
            engine: activeEngine,
            width: w,
            height: h,
            imageRgba: imgBuf
          },
          [imgBuf]
        );
        if (docIdRef.current !== activeDocId || sourceImageVersionRef.current !== startImageVersion) {
          return;
        }

        const nextItems = res.faces.map((face, idx) => ({
          id: idx,
          face,
          selected: true,
          fidelityOverride: null as number | null,
          blendOverride: null as number | null
        }));
        detectedFacesRef.current = nextItems;
        hoveredFaceIdRef.current = null;
        setDetectedFaces(nextItems);
        setFaceDetectCompleted(true);
        setFocusedFaceId(nextItems.length > 0 ? 0 : null);
        setHoveredFaceId(null);
        setInferenceError(null);
        setModelCacheRefreshToken(t => t + 1);
        setStatus("ready");
        setProgress(null);

        if (nextItems.length === 0) {
          setMessage("No faces detected in this image. CodeFormer was not loaded.");
        } else if (nextItems.length === 1) {
          setMessage("Detected 1 face. Ready to restore in one click.");
        } else {
          setMessage(`Detected ${nextItems.length} faces. Click any face box or chip to toggle or tune.`);
        }
      }
    );
  }

  async function estimateDepth(overrides?: { engine?: Engine }) {
    const source = getCommittedCanvas();
    if (!source || !fileName || busy) return;

    const activeEngine = overrides?.engine ?? engine;
    const activeDocId = docIdRef.current;
    const startImageVersion = sourceImageVersionRef.current;
    setInferenceError(null);
    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Estimating scene depth locally (~26 MB)…");

    const w = source.width;
    const h = source.height;
    const imgBuf = source.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
    const ortPath = new URL("ort/", window.location.href).href;

    await runSingleImageInference(
      activeDocId,
      {
        operation: "enhance",
        defaultEngine: activeEngine,
        defaultModelKey: "depth",
        handleAbort: true,
        reportBannerError: true,
        formatFailureMessage: detail => `Depth estimation failed: ${detail}`
      },
      async () => {
        const res = await runEstimateDepthTask(
          {
            type: "estimateDepth",
            ortPath,
            engine: activeEngine,
            width: w,
            height: h,
            imageRgba: imgBuf
          },
          [imgBuf]
        );
        if (docIdRef.current !== activeDocId || sourceImageVersionRef.current !== startImageVersion) {
          return;
        }

        const depthArray = new Float32Array(res.depth);
        releaseLensBlurExportCache();
        depthMapRef.current = {
          depth: depthArray,
          width: res.width,
          height: res.height,
          imageVersion: startImageVersion
        };
        lensBlurRefineMaskRef.current = new Float32Array(res.width * res.height);
        lensBlurLastBrushPtRef.current = null;
        setLensBlurHasRefinements(false);
        setLensBlurRefineVersion(v => v + 1);
        const fg = findForegroundFocusPoint(depthArray, res.width, res.height);
        setLensBlurFocusPoint({ x: fg.x, y: fg.y });
        setLensBlurFocusDepth(Math.round(fg.depth * 100));
        setLensBlurShowBefore(false);
        setDepthMapReady(true);
        setInferenceError(null);
        setModelCacheRefreshToken(t => t + 1);
        setStatus("ready");
        setProgress(null);
        setMessage("Depth map ready. Click anywhere on the canvas to shift focus, then apply Lens Blur.");
      }
    );
  }

  async function materializeFullResLensBlur(
    statusMessage = "Rendering full-resolution Lens Blur…"
  ): Promise<HTMLCanvasElement | null> {
    const source = getCommittedCanvas();
    const cachedDepth = depthMapRef.current;
    if (!source || !fileName || !cachedDepth || cachedDepth.imageVersion !== sourceImageVersionRef.current) {
      return null;
    }

    const params = {
      aperturePct: lensBlurAperture,
      focusDepthPct: lensBlurFocusDepth,
      focusRangePct: lensBlurFocusRange,
      bokehBoostPct: lensBlurBokehBoost
    };
    const activeDocId = docIdRef.current;
    const startImageVersion = sourceImageVersionRef.current;
    const cacheKey = buildLensBlurCacheKey(activeDocId, startImageVersion, params, lensBlurRefineVersion);

    const existing = lensBlurExportCacheRef.current;
    if (existing && existing.key === cacheKey && existing.canvas.width > 0 && existing.canvas.height > 0) {
      setLensBlurExportCanvas(existing.canvas);
      return existing.canvas;
    }

    if (busy) return null;

    releaseLensBlurExportCache();
    const requestId = ++lensBlurMaterializeSeqRef.current;
    const startCancelEpoch = cancelEpochRef.current;

    setInferenceError(null);
    setBusy(true);
    setStatus("running");
    setProgress(null);
    setMessage(statusMessage);

    const w = source.width;
    const h = source.height;
    const imgBuf = source.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
    const depthCopy = new Float32Array(cachedDepth.depth);
    const activeRefine = lensBlurRefineMaskRef.current;
    const refineCopy =
      activeRefine &&
      activeRefine.length === cachedDepth.width * cachedDepth.height &&
      hasNonZeroRefinement(activeRefine)
        ? new Float32Array(activeRefine)
        : null;
    const transferables: Transferable[] = [imgBuf, depthCopy.buffer];
    if (refineCopy) {
      transferables.push(refineCopy.buffer);
    }
    let materializedCanvas: HTMLCanvasElement | null = null;

    await runSingleImageInference(
      activeDocId,
      {
        operation: "enhance",
        defaultEngine: "wasm",
        handleAbort: true,
        reportBannerError: true,
        formatFailureMessage: detail => `Lens Blur failed: ${detail}`
      },
      async () => {
        const res = await runWorkerTask(
          {
            type: "lensBlur",
            width: w,
            height: h,
            imageRgba: imgBuf,
            depthMap: depthCopy.buffer,
            depthWidth: cachedDepth.width,
            depthHeight: cachedDepth.height,
            aperturePct: params.aperturePct,
            focusDepthPct: params.focusDepthPct,
            focusRangePct: params.focusRangePct,
            bokehBoostPct: params.bokehBoostPct,
            ...(refineCopy ? { refineMask: refineCopy.buffer } : {})
          },
          transferables
        );
        if (
          docIdRef.current !== activeDocId ||
          sourceImageVersionRef.current !== startImageVersion ||
          lensBlurMaterializeSeqRef.current !== requestId ||
          cancelEpochRef.current !== startCancelEpoch
        ) {
          return;
        }

        const outCanvas = document.createElement("canvas");
        outCanvas.width = res.width;
        outCanvas.height = res.height;
        outCanvas
          .getContext("2d")!
          .putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);

        lensBlurExportCacheRef.current = { canvas: outCanvas, key: cacheKey };
        setLensBlurExportCanvas(outCanvas);
        setStatus("ready");
        setProgress(null);
        setMessage("Full-resolution Lens Blur ready.");
        materializedCanvas = outCanvas;
      }
    );

    return materializedCanvas;
  }

  async function handleOpenLensBlurExport() {
    const outCanvas = await materializeFullResLensBlur("Rendering full-resolution Lens Blur for export…");
    if (!outCanvas) return;
    setLensBlurExportCanvas(outCanvas);
    setShowExport(true);
  }
  handleOpenLensBlurExportRef.current = handleOpenLensBlurExport;

  async function commitLensBlurDraft(): Promise<boolean> {
    const outCanvas = await materializeFullResLensBlur("Applying full-resolution Lens Blur (Depth)…");
    if (!outCanvas) return false;
    // Detach ownership from the export cache before pushDocumentState invalidates caches.
    if (lensBlurExportCacheRef.current?.canvas === outCanvas) {
      lensBlurExportCacheRef.current = null;
    }
    setLensBlurExportCanvas(null);
    pushDocumentState(
      outCanvas,
      { id: String(Date.now()), kind: "enhance", label: "Lens Blur (Depth)", scale: 1 },
      undefined,
      undefined,
      { preserveViewport: true }
    );
    setMessage("Lens Blur (Depth) committed to document history.");
    return true;
  }

  function handleResetLensBlur() {
    setLensBlurAperture(DEFAULT_LENS_BLUR_PARAMS.aperturePct);
    setLensBlurFocusDepth(DEFAULT_LENS_BLUR_PARAMS.focusDepthPct);
    setLensBlurFocusRange(DEFAULT_LENS_BLUR_PARAMS.focusRangePct);
    setLensBlurBokehBoost(DEFAULT_LENS_BLUR_PARAMS.bokehBoostPct);
    setLensBlurFocusPoint(null);
    setLensBlurShowDepthMap(false);
  }

  async function enhance(overrides?: { engine?: Engine }) {
    const source = getCommittedCanvas();
    if (!source || !fileName || busy) return;

    const activeEngine = overrides?.engine ?? engine;

    if (enhanceMode === "lens_blur") {
      const cached = depthMapRef.current;
      if (!cached || cached.imageVersion !== sourceImageVersionRef.current) {
        await estimateDepth(overrides);
        return;
      }

      const activeDocId = docIdRef.current;
      setInferenceError(null);
      setBusy(true);
      setStatus("running");
      setProgress(null);
      setMessage("Applying full-resolution Lens Blur (Depth)…");

      const w = source.width;
      const h = source.height;
      const imgBuf = source.getContext("2d")!.getImageData(0, 0, w, h).data.buffer;
      const depthCopy = new Float32Array(cached.depth);
      const activeRefine = lensBlurRefineMaskRef.current;
      const refineCopy =
        activeRefine &&
        activeRefine.length === cached.width * cached.height &&
        hasNonZeroRefinement(activeRefine)
          ? new Float32Array(activeRefine)
          : null;
      const transferables: Transferable[] = [imgBuf, depthCopy.buffer];
      if (refineCopy) {
        transferables.push(refineCopy.buffer);
      }

      await runSingleImageInference(
        activeDocId,
        {
          operation: "enhance",
          defaultEngine: "wasm",
          handleAbort: true,
          reportBannerError: true,
          formatFailureMessage: detail => `Lens Blur failed: ${detail}`
        },
        async () => {
          const res = await runWorkerTask(
            {
              type: "lensBlur",
              width: w,
              height: h,
              imageRgba: imgBuf,
              depthMap: depthCopy.buffer,
              depthWidth: cached.width,
              depthHeight: cached.height,
              aperturePct: lensBlurAperture,
              focusDepthPct: lensBlurFocusDepth,
              focusRangePct: lensBlurFocusRange,
              bokehBoostPct: lensBlurBokehBoost,
              ...(refineCopy ? { refineMask: refineCopy.buffer } : {})
            },
            transferables
          );
          if (docIdRef.current !== activeDocId) return;

          const outCanvas = document.createElement("canvas");
          outCanvas.width = res.width;
          outCanvas.height = res.height;
          outCanvas
            .getContext("2d")!
            .putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);
          showComparison(
            source,
            outCanvas,
            "Lens Blur (Depth) complete. Compare or commit result.",
            "enhance"
          );
        }
      );
      return;
    }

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
          showComparison(
            source,
            outCanvas,
            `${mode === "sharpen" ? "Sharpen" : "Sharpen + Grain"} applied (CPU filter). Compare or commit result.`,
            "enhance"
          );
        }
      );
      return;
    }

    if (enhanceMode === "denoise" || enhanceMode === "face_restore" || enhanceMode === "colorize") {
      if (enhanceMaskOnly && !maskBoundsRef.current) {
        setStatus("error");
        setMessage("Paint a mask in Restore before applying mask-only enhancement.");
        return;
      }

      let faceTargets: FaceRestoreTarget[] | undefined;
      if (enhanceMode === "face_restore" && faceDetectCompleted) {
        faceTargets = activeFaceRestoreItems.map(item => ({
          face: item.face,
          fidelityPct: item.fidelityOverride ?? faceRestoreFidelity,
          blendPct: item.blendOverride ?? faceRestoreBlend
        }));
        if (faceTargets.length === 0) {
          setStatus("ready");
          setMessage(
            detectedFaces.length === 0
              ? "No faces detected in this image."
              : enhanceMaskOnly && maskExcludedFaceIds.size > 0
                ? "No selected faces overlap the painted mask."
                : "Select at least one face to restore."
          );
          return;
        }
      }

      const activeDocId = docIdRef.current;
      const mode = enhanceMode;
      setInferenceError(null);
      setBusy(true);
      setStatus("loading");
      setProgress(null);
      setMessage(
        mode === "colorize"
          ? "Starting AI colorization…"
          : mode === "denoise"
          ? "Starting 1× AI denoiser…"
          : "Starting AI face restoration…"
      );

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
          ...(mode === "colorize" ? { defaultModelKey: "colorize" as const } : {}),
          handleAbort: true,
          reportBannerError: true,
          formatFailureMessage: detail => `Enhancement failed: ${detail}`
        },
        async () => {
          const res = await runWorkerTask(
            mode === "colorize"
              ? {
                  type: "colorize",
                  ortPath,
                  engine: activeEngine,
                  width: w,
                  height: h,
                  saturationPct: colorizeSaturation,
                  blendPct: colorizeBlend,
                  imageRgba: imgBuf,
                  maskRgba: maskBuf
                }
              : mode === "denoise"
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
                  maskRgba: maskBuf,
                  faces: faceTargets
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

          if (mode === "face_restore" && res.facesRestored === 0 && (res.facesSkippedByMask ?? 0) > 0) {
            setStatus("ready");
            setProgress(null);
            setMessage("All selected faces are outside the painted mask. Image was left unchanged.");
            return;
          }

          const outCanvas = document.createElement("canvas");
          outCanvas.width = res.width;
          outCanvas.height = res.height;
          outCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);
          const restoredCount = res.facesRestored ?? res.facesDetected ?? 1;
          const doneMsg =
            mode === "colorize"
              ? "AI Colorize (1x) complete. Compare or commit result."
              : mode === "denoise"
              ? "AI Denoise (1x) complete. Compare or commit result."
              : `Restored ${restoredCount} ${restoredCount === 1 ? "face" : "faces"} (1x). Compare or commit result.`;
          showComparison(source, outCanvas, doneMsg, "enhance");
        }
      );
      return;
    }

    const upscaleScaleForRun = getUpscaleScale(enhanceMode);
    if (!upscaleScaleForRun) return;
    const w = source.width;
    const h = source.height;
    const plan = computeUpscalePlan({
      sourceWidth: w,
      sourceHeight: h,
      scale: upscaleScaleForRun,
      customWidth: upscaleCustomEnabled ? parseCustomUpscaleWidth(upscaleCustomWidthDraft) : null
    });
    if (plan.exceedsLimit) {
      setStatus("error");
      setMessage(formatUpscaleLimitError(plan));
      return;
    }

    const activeDocId = docIdRef.current;
    setInferenceError(null);
    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Starting AI upscaler…");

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
        const rawCanvas = document.createElement("canvas");
        rawCanvas.width = res.width;
        rawCanvas.height = res.height;
        rawCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);

        let outCanvas = rawCanvas;
        if (plan.needsDownscale && (plan.targetWidth < res.width || plan.targetHeight < res.height)) {
          const resized = document.createElement("canvas");
          resized.width = plan.targetWidth;
          resized.height = plan.targetHeight;
          const resizedCtx = resized.getContext("2d")!;
          resizedCtx.imageSmoothingEnabled = true;
          resizedCtx.imageSmoothingQuality = "high";
          resizedCtx.drawImage(rawCanvas, 0, 0, plan.targetWidth, plan.targetHeight);
          outCanvas = resized;
        }

        setInferenceError(null);
        setModelCacheRefreshToken(t => t + 1);
        const doneMsg = plan.needsDownscale
          ? `AI upscale complete (${outCanvas.width.toLocaleString()} × ${outCanvas.height.toLocaleString()}). Compare or export.`
          : "AI upscale complete. Compare or export.";
        showComparison(source, outCanvas, doneMsg, "enhance");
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
        cutoutTransformDragRef.current = null;
        cutoutSnapGuidesRef.current = { x: false, y: false };
        cutoutTransformManualRef.current = false;
        resetCutoutHistory();

        setCutoutCanvasPresetId("original");
        setCutoutCanvasWidth(w);
        setCutoutCanvasHeight(h);
        setCutoutCanvasWidthDraft(String(w));
        setCutoutCanvasHeightDraft(String(h));
        setCutoutTransform({ ...DEFAULT_CUTOUT_TRANSFORM });
        setCutoutHasTouchup(false);
        setShowResult(false);
        setCutoutActive(true);
        renderCutoutPreview(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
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
    } else if (inferenceError.operation === "face_detect") {
      if (workspace === "edit") {
        void handleDetectFaces({ engine: overrides?.engine });
      } else if (workspace === "enhance") {
        void detectFaces({ engine: overrides?.engine });
      }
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
    } else if (failedError.operation === "face_detect") {
      if (workspace === "edit") {
        void handleDetectFaces();
      } else if (workspace === "enhance") {
        void detectFaces();
      }
    } else if (failedError.operation === "enhance") {
      void enhance();
    } else if (failedError.operation === "cutout") {
      void runCutout();
    } else if (failedError.operation === "segment" && segmentPointsRef.current.length > 0) {
      void runSegmentForPoints(segmentPointsRef.current);
    }
  }

  function compareCutout() {
    if (!cutoutSourceCanvasRef.current || busy) return;
    const fullRes = materializeFullResCutout(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
    if (!fullRes) return;
    showComparison(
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
    renderCutoutPreview(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate);
    setMessage("Reset cutout touch-up strokes.");
  }

  function handleUploadCutoutBg(file?: File) {
    if (!file) return;
    if (!isSupportedImageFile(file)) {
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

    const refinedMatte = refineAlphaMatte(rawAlpha, w, h, cutoutThreshold, cutoutFeather, touchupRgba, cutoutShiftEdge);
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
    setCheckpointMask(cp);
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
      if (target === "edit") {
        copyRestoreMaskToEdit();
        setActiveEditSection("color");
      }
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
        ? materializeFullResCutout(cutoutFeather, cutoutThreshold, cutoutShiftEdge, cutoutDecontaminate)
        : workspace === "cutout" && cutoutPreviewCanvasRef.current
        ? cutoutPreviewCanvasRef.current
        : resultCanvasRef.current;
    if (!res) return;
    beforeCanvasRef.current = null;
    setResultCanvas(null);
    setCompareRevision(0);
    setExpandLeft(0);
    setExpandRight(0);
    setExpandTop(0);
    setExpandBottom(0);
    setComparisonSource(null);
    const op: EditOperation = isCutoutResult
      ? { id: String(Date.now()), kind: "cutout", label: "Background cutout" }
      : comparisonSource === "enhance" && enhanceMode === "lens_blur"
        ? { id: String(Date.now()), kind: "enhance", label: "Lens Blur (Depth)", scale: 1 }
        : { id: String(Date.now()), kind: "restore", label: "Applied AI result", regions: 1 };
    pushDocumentState(res, op, undefined, undefined, { preserveViewport: true });
    setMessage(isCutoutResult ? "Cutout committed to document history." : "Result committed to document history.");
  }

  function updateSplit(clientX: number, el: HTMLDivElement) {
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.max(0, Math.min(100, pct)));
  }

  function updateEditSplit(clientX: number) {
    const canvas = imageCanvas.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setEditSplit(Math.max(0, Math.min(100, pct)));
  }

  function zoomToActualPixels() {
    if (showResult) {
      const preferredCanvas = compareLayout === "side" ? sideAfterCanvasRef.current : compareAfterCanvasRef.current;
      const preferredRect = preferredCanvas?.getBoundingClientRect();
      const targetCanvas =
        preferredCanvas && preferredRect && preferredRect.width > 0
          ? preferredCanvas
          : holdingOriginalCanvasRef.current;
      if (!targetCanvas) return;
      const rect = targetCanvas.getBoundingClientRect();
      const intrinsicWidth = resultCanvasRef.current?.width || targetCanvas.width;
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
        hasEditMask,
        hasCropDraft: cropMode && Boolean(cropRect),
        hasGeometryDraft,
        hasTextDraft: textActive && textInput.trim().length > 0,
        hasAnnotateDraft: annotateItems.length > 0,
        hasRedactDraft: redactRegions.length > 0,
        hasOverlayDraft: overlayItems.length > 0,
        hasOutpaintDraft: expandLeft + expandRight + expandTop + expandBottom > 0,
        hasCutoutDraft: cutoutActive,
        hasLensBlurDraft: depthMapReady
      }),
    [fileName, adj, hasEditMask, cropMode, cropRect, hasGeometryDraft, textActive, textInput, annotateItems, redactRegions, overlayItems.length, expandLeft, expandRight, expandTop, expandBottom, cutoutActive, depthMapReady]
  );

  const hasUnsavedChanges = useMemo(
    () =>
      computeHasUnsavedChanges({
        hasDocument: Boolean(fileName),
        hasEditAdjustments: !isDefaultAdj(adj),
        hasEditMask,
        hasCropDraft: cropMode && Boolean(cropRect),
        hasGeometryDraft,
        hasTextDraft: textActive && textInput.trim().length > 0,
        hasAnnotateDraft: annotateItems.length > 0,
        hasRedactDraft: redactRegions.length > 0,
        hasOverlayDraft: overlayItems.length > 0,
        hasOutpaintDraft: expandLeft + expandRight + expandTop + expandBottom > 0,
        hasCutoutDraft: cutoutActive,
        hasLensBlurDraft: depthMapReady,
        busy,
        batchRunning,
        importingArchive,
        pendingAutosave: pendingAutosaveRef.current,
        saveStatus
      }),
    [
      fileName,
      adj,
      hasEditMask,
      cropMode,
      cropRect,
      hasGeometryDraft,
      textActive,
      textInput,
      annotateItems,
      redactRegions,
      overlayItems.length,
      expandLeft,
      expandRight,
      expandTop,
      expandBottom,
      cutoutActive,
      depthMapReady,
      busy,
      batchRunning,
      importingArchive,
      saveStatus
    ]
  );
  hasUnsavedChangesRef.current = hasUnsavedChanges;

  const hasPendingEditAdjustments = Boolean(fileName) && !isDefaultAdj(adj);
  const hasGeometryPreview = workspace === "edit" && !showResult && hasGeometryDraft && !geometryShowBefore;
  const hasActiveRedactRegions = redactRegions.some(r => r.active);
  const hasActiveRedactPreview =
    workspace === "edit" && !showResult && !editShowBefore && hasActiveRedactRegions;
  const hasEditPreview =
    (workspace === "edit" && !showResult && (hasPendingEditAdjustments || hasActiveOverlayPreview || hasActiveRedactPreview) && !editShowBefore) ||
    hasGeometryPreview;
  const hasLiveEditOutput =
    hasEditPreview ||
    (workspace === "edit" &&
      !showResult &&
      !editShowBefore &&
      (hasActiveRedactRegions || annotateItems.length > 0 || overlayItems.length > 0));

  const buildLiveEditExportCanvas = useCallback((): HTMLCanvasElement | null => {
    const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
    if (!base) return null;
    if (hasPendingEditAdjustments && !editShowBefore) {
      flushPendingEditMaskFullResCommit();
    }
    let output =
      hasPendingEditAdjustments && !editShowBefore
        ? applyCanvasAdjustments(
            base,
            adj,
            hasEditMask && editMaskBoundsRef.current ? editMaskCanvasRef.current : null
          )
        : base;
    if (hasGeometryPreview) {
      const activeLens = hasLensDraft ? lensParams : undefined;
      const composed = composeGeometryHomography(output.width, output.height, {
        straightenDeg,
        verticalKeystone,
        horizontalKeystone,
        dewarpEnabled,
        dewarpQuad,
        edgeFill,
        lens: activeLens
      });
      if (composed.valid) {
        const warped = warpPerspectiveCanvas(
          output,
          composed.dstToSrc,
          composed.outWidth,
          composed.outHeight,
          { srcToDst: composed.srcToDst, lens: activeLens }
        );
        if (output !== base) releaseCanvas(output);
        output = warped;
      }
    }
    if (editShowBefore) return output;
    const withAnnotateRedact = compositeAnnotateAndRedactOnCanvas(output, {
      redactRegions,
      redactStyle,
      redactStrength,
      annotateItems
    });
    if (withAnnotateRedact !== output && output !== base) {
      releaseCanvas(output);
    }
    return withAnnotateRedact;
  }, [
    hasPendingEditAdjustments,
    editShowBefore,
    hasGeometryPreview,
    adj,
    hasEditMask,
    editMaskVersion,
    straightenDeg,
    verticalKeystone,
    horizontalKeystone,
    dewarpEnabled,
    dewarpQuad,
    edgeFill,
    hasLensDraft,
    lensParams,
    redactRegions,
    redactStyle,
    redactStrength,
    annotateItems
  ]);

  const materializeLiveEditExportCanvas = useCallback(
    async (shouldCancel?: () => boolean): Promise<MaterializedEditExportResult | null> => {
      const base = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
      if (!base) return null;
      const items = editShowBeforeRef.current ? [] : overlayItemsRef.current;
      return materializeLiveEditExportWithOverlays({
        baseCanvas: base,
        buildBaseLayer: buildLiveEditExportCanvas,
        items,
        shouldCancel,
        loadOverlaySource: async item => {
          const asset = overlayAssetsRef.current.get(item.id);
          if (!asset) return null;
          try {
            const fullDecoded = await decodeBlobToCanvas(asset.file);
            return { source: fullDecoded, tempCanvas: fullDecoded };
          } catch {
            return { source: asset.proxyCanvas, tempCanvas: null };
          }
        }
      });
    },
    [buildLiveEditExportCanvas]
  );
  materializeLiveEditExportCanvasRef.current = materializeLiveEditExportCanvas;

  const exportSource = useMemo(() => {
    if (workspace === "collage" && collageExportCanvas) {
      return collageExportCanvas;
    }
    if (workspace === "cutout" && cutoutActive && cutoutPreviewCanvasRef.current) {
      return cutoutPreviewCanvasRef.current;
    }
    const target = resolveComparisonExportTarget({
      showResult,
      comparisonSource,
      snapshotAfterTarget: snapshotCompare?.afterTarget ?? null,
      hasResultCanvas: Boolean(resultCanvasRef.current),
      hasSnapshotAfterCanvas: Boolean(snapshotAfterCanvasRef.current)
    });
    if (target === "result") {
      return resultCanvasRef.current;
    }
    if (target === "snapshot-after") {
      return snapshotAfterCanvasRef.current;
    }
    if (workspace === "edit" && showExport && liveEditExportCanvas) {
      return liveEditExportCanvas;
    }
    if (showExport && hasLensBlurPreview && !lensBlurShowBefore && lensBlurExportCanvas) {
      return lensBlurExportCanvas;
    }
    if (showExport && hasLiveEditOutput) {
      return buildLiveEditExportCanvas();
    }
    return imageCanvas.current;
  }, [
    workspace,
    collageExportCanvas,
    cutoutActive,
    showResult,
    comparisonSource,
    snapshotCompare,
    compareRevision,
    showExport,
    liveEditExportCanvas,
    hasLensBlurPreview,
    lensBlurShowBefore,
    lensBlurExportCanvas,
    hasLiveEditOutput,
    docVersion,
    maskVersion,
    buildLiveEditExportCanvas
  ]);

  const cutoutIsTransparent =
    cutoutBackdrop === "transparent" ||
    (cutoutBackdrop === "image" && !cutoutBgSourceRef.current);

  const exportSourceHasTransparency =
    workspace === "cutout" && cutoutActive ? cutoutIsTransparent : true;

  const cutoutControlsDisabled = !fileName || !cutoutActive || busy;
  const cutoutModeTabList = useTabList({
    idPrefix: "cutout-mode",
    tabs: CUTOUT_MODE_TABS,
    activeId: cutoutInteractionMode,
    onSelect: setCutoutInteractionMode,
    disabled: cutoutControlsDisabled
  });
  const cutoutCanvasTabList = useTabList({
    idPrefix: "cutout-canvas",
    tabs: CUTOUT_CANVAS_CATEGORY_TABS,
    activeId: cutoutCanvasCategory,
    onSelect: setCutoutCanvasCategory,
    disabled: cutoutControlsDisabled
  });

  const anyBusy = busy || batchRunning || prefetchingModel;
  const batchTotalBytes = batchItems.reduce((sum, i) => sum + i.fileSize, 0);
  const batchIncludedCount = batchItems.filter(isBatchItemIncluded).length;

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

  const exitSnapshotCompare = useCallback(() => {
    snapshotBeforeCanvasRef.current = null;
    snapshotAfterCanvasRef.current = null;
    setSnapshotCompare(null);
    setHoldingOriginal(false);
    showResultRef.current = false;
    setShowResult(false);
    setComparisonSource(null);
    const base = imageCanvas.current;
    if (base && base.width > 0 && base.height > 0) {
      setDimensions(`${base.width.toLocaleString()} × ${base.height.toLocaleString()}`);
    }
  }, []);

  const createSnapshotFromCanvas = useCallback(
    async (
      sourceCanvas: HTMLCanvasElement,
      options: { name: string; pinned: boolean; note?: string; crop?: Rect; opLabel?: string }
    ) => {
      if (!docRef.current || snapshotsRef.current.length >= MAX_PROJECT_SNAPSHOTS) return;
      const imageBlob = await canvasToBlob(sourceCanvas, "image/png");
      const thumbnailBlob = await createThumbnailBlob(sourceCanvas, 96);
      const nextSnap: ProjectSnapshot = {
        id: generateSnapshotId(),
        name: options.name.trim() || `Checkpoint ${snapshotsRef.current.length + 1}`,
        createdAt: Date.now(),
        pinned: options.pinned,
        ...(options.note?.trim() ? { note: options.note.trim() } : {}),
        width: sourceCanvas.width,
        height: sourceCanvas.height,
        ...(options.crop ? { crop: options.crop } : {}),
        ...(options.opLabel ? { opLabel: options.opLabel } : {}),
        imageBlob,
        thumbnailBlob
      };
      const updated = [nextSnap, ...snapshotsRef.current];
      snapshotsRef.current = updated;
      setSnapshots(updated);
      scheduleAutosave(150);
      setMessage(
        `Saved ${nextSnap.pinned ? "pinned " : ""}checkpoint "${nextSnap.name}".`
      );
    },
    [scheduleAutosave]
  );

  const snapshotUncommittedPreview = useMemo(() => {
    if (!fileName) {
      return { hasUncommittedPreview: false, label: "", canApplyBeforeSave: false };
    }
    const labels: string[] = [];
    let canApply = false;
    const hasAiPreview =
      (showResult || showResultRef.current) && comparisonSource !== "snapshot";
    if (hasAiPreview) {
      const sourceLabel =
        comparisonSource === "enhance"
          ? "Enhance preview"
          : comparisonSource === "expand"
          ? "Outpaint preview"
          : comparisonSource === "restore"
          ? "Restore preview"
          : comparisonSource === "cutout"
          ? "Cutout preview"
          : "AI preview";
      labels.push(sourceLabel);
      canApply = true;
    }
    if (workspace === "cutout" && cutoutActive) {
      labels.push("Cutout matte");
      canApply = true;
    }
    if (workspace === "enhance" && depthMapReady) {
      labels.push("Lens Blur");
      canApply = true;
    }
    if (hasPendingEditAdjustments) {
      labels.push("Color & Tone");
      canApply = true;
    }
    if (hasEditMask) {
      labels.push("Local Mask");
    }
    if (hasGeometryDraft) {
      labels.push("Geometry");
      canApply = true;
    }
    if (overlayItems.length > 0) {
      labels.push("Overlays");
      canApply = true;
    }
    if (textActive) {
      labels.push("Text");
      canApply = true;
    }
    if (annotateItems.length > 0) {
      labels.push("Annotations");
      canApply = true;
    }
    if (hasActiveRedactRegions) {
      labels.push("Redactions");
      canApply = true;
    }
    if (cropRect !== null) {
      labels.push("Crop");
      canApply = true;
    }
    return {
      hasUncommittedPreview: labels.length > 0,
      label: labels.join(", "),
      canApplyBeforeSave: canApply
    };
  }, [
    fileName,
    showResult,
    comparisonSource,
    workspace,
    cutoutActive,
    depthMapReady,
    hasPendingEditAdjustments,
    hasEditMask,
    hasGeometryDraft,
    overlayItems.length,
    textActive,
    annotateItems.length,
    hasActiveRedactRegions,
    cropRect
  ]);

  const handleCreateSnapshot = async (options: {
    name: string;
    pinned: boolean;
    note?: string;
    applyLiveEditsFirst?: boolean;
  }) => {
    if (options.applyLiveEditsFirst) {
      if ((showResult || showResultRef.current) && comparisonSourceRef.current !== "snapshot") {
        useResultAsInput();
      } else if (workspace === "cutout" && cutoutActive) {
        useResultAsInput();
      } else if (workspace === "enhance" && depthMapReady) {
        const committed = await commitLensBlurDraft();
        if (!committed) return;
      } else {
        if (fileName && !isDefaultAdj(adj)) {
          applyAdjustments();
        }
        if (hasGeometryDraft) {
          await applyGeometry();
        }
        if (overlayItems.length > 0) {
          await applyOverlays();
        }
        if (textActive) {
          applyText();
        }
        if (annotateItems.length > 0) {
          applyAnnotations();
        }
        if (redactRegions.some(r => r.active)) {
          applyRedactions();
        }
        if (cropRect !== null) {
          applyCrop();
        }
      }
    }
    const currentEntry = docStatesRef.current[docStateIdxRef.current];
    const sourceCanvas = currentEntry?.canvas ?? imageCanvas.current;
    if (!sourceCanvas || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return;
    await createSnapshotFromCanvas(sourceCanvas, {
      name: options.name,
      pinned: options.pinned,
      note: options.note,
      crop: currentEntry?.crop,
      opLabel: currentEntry?.op?.label
    });
  };

  const handleSaveDiscardedBranch = useCallback(async () => {
    const tip = discardedBranchTip;
    if (!tip) return;
    setDiscardedBranchTip(null);
    const defaultName = tip.op?.label ? `Branch · ${tip.op.label}` : `Saved branch (${tip.redoCount} steps)`;
    let tipCanvas = tip.canvas;
    if (!tipCanvas && tip.blob) {
      try {
        tipCanvas = await blobToCanvas(tip.blob, MAX_SOURCE_PIXELS);
      } catch (err) {
        setStatus("error");
        setMessage(
          err instanceof ImagePixelLimitError
            ? err.message
            : "Could not decode discarded branch image; its stored image data may be corrupted."
        );
        return;
      }
    }
    if (!tipCanvas) return;
    await createSnapshotFromCanvas(tipCanvas, {
      name: defaultName,
      pinned: true,
      crop: tip.crop,
      opLabel: tip.op?.label
    });
  }, [createSnapshotFromCanvas, discardedBranchTip]);

  const handleRenameSnapshot = useCallback(
    (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const updated = snapshotsRef.current.map(s => (s.id === id ? { ...s, name: trimmed } : s));
      snapshotsRef.current = updated;
      setSnapshots(updated);
      setSnapshotCompare(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          beforeLabel: prev.beforeSnapshotId === id ? trimmed : prev.beforeLabel,
          afterLabel: prev.afterTarget === id ? trimmed : prev.afterLabel
        };
      });
      scheduleAutosave(200);
    },
    [scheduleAutosave]
  );

  const handleTogglePinSnapshot = useCallback(
    (id: string) => {
      let nextPinned = false;
      let snapName = "";
      const updated = snapshotsRef.current.map(s => {
        if (s.id !== id) return s;
        nextPinned = !s.pinned;
        snapName = s.name;
        return { ...s, pinned: nextPinned };
      });
      snapshotsRef.current = updated;
      setSnapshots(updated);
      scheduleAutosave(200);
      if (snapName) {
        setMessage(
          nextPinned
            ? `Pinned "${snapName}" (protected from storage trimming).`
            : `Unpinned "${snapName}".`
        );
      }
    },
    [scheduleAutosave]
  );

  const handleDeleteSnapshot = useCallback(
    (id: string) => {
      const target = snapshotsRef.current.find(s => s.id === id);
      const updated = snapshotsRef.current.filter(s => s.id !== id);
      snapshotsRef.current = updated;
      setSnapshots(updated);
      if (
        snapshotCompare &&
        (snapshotCompare.beforeSnapshotId === id || snapshotCompare.afterTarget === id)
      ) {
        exitSnapshotCompare();
      }
      scheduleAutosave(200);
      if (target) {
        setMessage(`Deleted checkpoint "${target.name}".`);
      }
    },
    [exitSnapshotCompare, scheduleAutosave, snapshotCompare]
  );

  const performSnapshotCompare = useCallback(
    async (beforeId: string, afterTarget: "current" | string = "current") => {
      const beforeSnap = snapshotsRef.current.find(s => s.id === beforeId);
      if (!beforeSnap) return;
      try {
        const beforeCanvas = await blobToCanvas(beforeSnap.imageBlob, MAX_SOURCE_PIXELS);
        let afterCanvas: HTMLCanvasElement;
        let afterLabel: string;

        if (afterTarget === "current") {
          const active = docStatesRef.current[docStateIdxRef.current]?.canvas ?? imageCanvas.current;
          if (!active || active.width <= 0 || active.height <= 0) return;
          afterCanvas = document.createElement("canvas");
          afterCanvas.width = active.width;
          afterCanvas.height = active.height;
          afterCanvas.getContext("2d")!.drawImage(active, 0, 0);
          afterLabel = "Current canvas";
        } else {
          const afterSnap = snapshotsRef.current.find(s => s.id === afterTarget);
          if (!afterSnap) return;
          afterCanvas = await blobToCanvas(afterSnap.imageBlob, MAX_SOURCE_PIXELS);
          afterLabel = afterSnap.name;
        }

        snapshotBeforeCanvasRef.current = beforeCanvas;
        snapshotAfterCanvasRef.current = afterCanvas;
        setSnapshotCompare({
          beforeSnapshotId: beforeSnap.id,
          beforeLabel: beforeSnap.name,
          afterTarget,
          afterLabel
        });
        setComparisonSource("snapshot");
        setHoldingOriginal(false);
        setSplit(50);
        showResultRef.current = true;
        setShowResult(true);
        setCompareRevision(r => r + 1);
        setDimensions(`${afterCanvas.width.toLocaleString()} × ${afterCanvas.height.toLocaleString()}`);
      } catch (err) {
        setStatus("error");
        setMessage(
          err instanceof Error ? err.message : "Could not decode checkpoint for comparison."
        );
      }
    },
    []
  );

  const startSnapshotCompare = async (
    beforeId: string,
    afterTarget: "current" | string = "current"
  ) => {
    const beforeSnap = snapshotsRef.current.find(s => s.id === beforeId);
    if (!beforeSnap) return;
    if ((showResult || showResultRef.current) && comparisonSourceRef.current !== "snapshot") {
      const draft = inspectWorkspaceDraft({
        workspace,
        hasImage: Boolean(fileName),
        showResult: true,
        comparisonSource: comparisonSourceRef.current,
        expandLeft: 0,
        expandRight: 0,
        expandTop: 0,
        expandBottom: 0,
        cutoutActive: false,
        hasCropSelection: false,
        textActive: false,
        context: "compare"
      });
      if (draft) {
        setSnapshotsOpen(false);
        setPendingSwitch({
          action: {
            kind: "snapshot-compare",
            beforeId,
            afterTarget,
            snapshotName: beforeSnap.name
          },
          draft
        });
        return;
      }
    }
    await performSnapshotCompare(beforeId, afterTarget);
  };

  const performRestoreSnapshot = async (id: string) => {
    const snap = snapshotsRef.current.find(s => s.id === id);
    if (!snap) return;
    try {
      const restoredCanvas = await blobToCanvas(snap.imageBlob, MAX_SOURCE_PIXELS);
      if (comparisonSourceRef.current === "snapshot") {
        exitSnapshotCompare();
      } else if (showResultRef.current || showResult) {
        showResultRef.current = false;
        setShowResult(false);
        setComparisonSource(null);
        setHoldingOriginal(false);
        beforeCanvasRef.current = null;
        setResultCanvas(null);
        setCompareRevision(0);
      }
      cancelPreviewFrame();
      clearEditPreviewCanvas();
      setAdj(DEFAULT_ADJUSTMENTS);
      selectEditCompareMode("off");
      setEyedropperTarget(null);
      setEditMaskTool(null);
      setTextActive(false);
      resetGeometryDraft(false);
      discardEditDraftStages({
        hasAnnotate: annotateItemsRef.current.length > 0,
        resetAnnotate: resetAnnotateStage,
        hasRedact: redactRegionsRef.current.length > 0,
        resetRedact: resetRedactStage,
        hasOverlay: overlayItemsRef.current.length > 0 || overlayAssetsRef.current.size > 0,
        cancelOverlay: cancelOverlayStage
      });
      if (depthMapReady) {
        clearLensBlurDraft();
      }
      setSnapshotsOpen(false);
      pushDocumentState(
        restoredCanvas,
        { id: String(Date.now()), kind: "snapshot", label: `Restore: ${snap.name}`, snapshotId: snap.id },
        snap.crop,
        undefined,
        { preserveViewport: true }
      );
      setMessage(`Restored checkpoint "${snap.name}" onto working canvas.`);
    } catch (err) {
      setStatus("error");
      setMessage(
        err instanceof Error ? err.message : "Could not restore checkpoint."
      );
    }
  };

  const handleRestoreSnapshot = async (id: string) => {
    const snap = snapshotsRef.current.find(s => s.id === id);
    if (!snap) return;
    const activeDraft = getActiveWorkspaceDraft("restore");
    if (activeDraft) {
      setSnapshotsOpen(false);
      setPendingSwitch({
        action: {
          kind: "snapshot-restore",
          snapshotId: id,
          snapshotName: snap.name
        },
        draft: activeDraft
      });
      return;
    }
    await performRestoreSnapshot(id);
  };

  const comparisonLabel =
    comparisonSource === "snapshot" && snapshotCompare
      ? `Comparing "${snapshotCompare.beforeLabel}" vs ${snapshotCompare.afterLabel}`
      : comparisonSource === "enhance"
      ? "Enhance preview · Uncommitted"
      : comparisonSource === "expand"
      ? "Outpaint preview · Uncommitted"
      : comparisonSource === "restore"
      ? "Restore preview · Uncommitted"
      : comparisonSource === "cutout"
      ? "Cutout preview · Uncommitted"
      : "Comparison preview · Uncommitted";

  const handleBackToEditor = () => {
    if (comparisonSourceRef.current === "snapshot") {
      exitSnapshotCompare();
      return;
    }
    showResultRef.current = false;
    setShowResult(false);
    setComparisonSource(null);
    setHoldingOriginal(false);
    beforeCanvasRef.current = null;
    setResultCanvas(null);
    setCompareRevision(0);
    const base = imageCanvas.current;
    if (base && base.width > 0 && base.height > 0) {
      setDimensions(`${base.width.toLocaleString()} × ${base.height.toLocaleString()}`);
    }
    scheduleAutosave(400);
  };
  handleBackToEditorRef.current = handleBackToEditor;

  const goHome = useCallback(() => {
    if (busyRef.current || batchRunningRef.current || prefetchingModel) return;
    void kickoffSessionFlush(autosaveRefs, {
      canPersist: () =>
        Boolean(
          docRef.current && docStatesRef.current.length > 0 && !deletedActiveProjectRef.current
        ),
      persist: persistActiveSession
    });
    disposePreviewContext();
    disposeCutoutPreviewContext();
    invalidateHistoryNav(historyNavRef.current);
    docRef.current = null;
    docStatesRef.current = [];
    docStateIdxRef.current = -1;
    setActiveProjectId(null);
    setFileName("");
    setDimensions("");
    setImgInfo("");
    setSourceMetadata(null);
    closeMetadataInspector(false);
    showResultRef.current = false;
    setShowResult(false);
    setComparisonSource(null);
    setSnapshotCompare(null);
    snapshotBeforeCanvasRef.current = null;
    snapshotAfterCanvasRef.current = null;
    snapshotsRef.current = [];
    setSnapshots([]);
    setSnapshotsOpen(false);
    setDiscardedBranchTip(null);
    beforeCanvasRef.current = null;
    setResultCanvas(null);
    setCompareRevision(0);
    setCropMode(false);
    setCropRect(null);
    setExpandLeft(0);
    setExpandRight(0);
    setExpandTop(0);
    setExpandBottom(0);
    setOutpaintDraftBorders(null);
    setWorkspace("restore");
    setStatus("idle");
    setProgress(null);
    setMessage("Open an image or choose a recent project.");
    if (typeof window !== "undefined") {
      const homeUrl = buildUrlForState(window.location.pathname, { home: true, workspace: "restore" });
      if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== homeUrl) {
        window.history.pushState(null, "", homeUrl);
      }
    }
  }, [autosaveRefs, disposeCutoutPreviewContext, disposePreviewContext, persistActiveSession, prefetchingModel, setResultCanvas]);

  const applyRouteCommand = useCallback(
    (cmd: RouteCommand) => {
      if (cmd.home) {
        goHome();
        return;
      }
      if (cmd.workspace) {
        setWorkspace(cmd.workspace);
      }
      if (cmd.tool) {
        setTool(cmd.tool);
      }
      if (cmd.editSection) {
        setActiveEditSection(cmd.editSection);
      }
      if (cmd.colorTab) {
        setColorTab(cmd.colorTab);
      }
      if (cmd.enhanceMode) {
        setEnhanceMode(cmd.enhanceMode);
      }
    },
    [goHome]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onRouteChange = () => {
      const cmd = parseUrlCommand(window.location.search, window.location.hash);
      if (cmd) {
        applyRouteCommand(cmd);
      }
    };
    window.addEventListener("popstate", onRouteChange);
    window.addEventListener("hashchange", onRouteChange);
    return () => {
      window.removeEventListener("popstate", onRouteChange);
      window.removeEventListener("hashchange", onRouteChange);
    };
  }, [applyRouteCommand]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const isHome = !fileName && workspace === "restore" && !urlSyncReadyRef.current && !initialRouteCmd;
    const seo = getSeoMetaForState({
      home: isHome || (!fileName && workspace === "restore" && tool === "brush" && !window.location.search && !window.location.hash),
      workspace,
      tool,
      editSection: activeEditSection,
      enhanceMode
    });
    document.title = seo.title;
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) {
      metaDesc.setAttribute("content", seo.description);
    }
    if (!urlSyncReadyRef.current) {
      urlSyncReadyRef.current = true;
      if (!initialRouteCmd) return;
    }
    const nextUrl = buildUrlForState(window.location.pathname, {
      home: !fileName && workspace === "restore" && tool === "brush",
      workspace,
      tool,
      editSection: activeEditSection,
      colorTab,
      enhanceMode
    });
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentUrl !== nextUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [workspace, tool, activeEditSection, colorTab, enhanceMode, fileName, initialRouteCmd]);

  const toggleEditSection = (section: EditSection) => {
    setActiveEditSection(prev => {
      const next = prev === section ? null : section;
      if (next === "overlay" || next === "annotate" || next === "redact") {
        setCropMode(false);
        setCropRect(null);
        cropDragRef.current = null;
        setDewarpEnabled(false);
        setHorizonMode(false);
        setHorizonLine(null);
        geometryDragRef.current = null;
      }
      if (next !== "overlay" && next !== "annotate" && next !== "redact" && !cropMode) {
        paintOverlay(null);
      }
      return next;
    });
  };

  useLayoutEffect(() => {
    if (workspace !== "edit" || !activeEditSection) return;
    const container = editInspScrollRef.current;
    const card = editSectionCardRefs.current[activeEditSection];
    if (!container || !card) return;
    if (container.scrollHeight <= container.clientHeight) return;
    if (activeEditSection === "crop") {
      container.scrollTop = 0;
      return;
    }
    const cardTop = card.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    container.scrollTop = Math.max(0, cardTop - 8);
  }, [workspace, activeEditSection, colorTab]);

  const workspaceChrome = WORKSPACE_CHROME_MANIFEST[workspace];
  const showUndoRedoActions = workspaceChrome.showUndoRedo && Boolean(fileName);
  const activeGenerateSizeLabel = formatCacheSize(
    activeGenerateModel === "minit2i" ? MINIT2I_TOTAL_BYTES : DL2_TOTAL_BYTES
  );
  const showToolbarActions =
    showUndoRedoActions ||
    workspaceChrome.showModelCachePopover ||
    workspaceChrome.showMobileOverflowMenu;
  const isObjectSelectBusy = workspace === "restore" && tool === "object" && status !== "error";
  const showStatusLine =
    (anyBusy && !isObjectSelectBusy) ||
    (progress !== null && !isObjectSelectBusy) ||
    status === "error";
  const compactSaveStatusLabel = saveStatus === "saved" ? "Saved" : saveStatusLabel;

  useEffect(() => {
    if (showStatusLine) {
      lastToastSeqRef.current = messageState.seq;
      setStatusToast(null);
      return;
    }
    if (messageState.seq === lastToastSeqRef.current) return;
    lastToastSeqRef.current = messageState.seq;
    if (shouldShowStatusToast(messageState.text, false, messageState.showToast)) {
      setStatusToast({
        id: messageState.seq,
        message: messageState.text,
        tone: classifyStatusToastTone(messageState.text)
      });
    } else {
      setStatusToast(null);
    }
  }, [messageState, showStatusLine]);

  useEffect(() => {
    return () => {
      if (copyConfirmTimerRef.current !== null) {
        window.clearTimeout(copyConfirmTimerRef.current);
      }
    };
  }, []);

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

  useEffect(() => {
    if (!secondaryToolbarMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (secondaryToolbarMenuRef.current && !secondaryToolbarMenuRef.current.contains(event.target as Node)) {
        setSecondaryToolbarMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSecondaryToolbarMenuOpen(false);
        secondaryToolbarTriggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [secondaryToolbarMenuOpen]);

  const updateNavScrollState = useCallback(() => {
    const el = navTabsRef.current;
    if (!el) return;
    const next = computeHorizontalScrollCueState({
      scrollLeft: el.scrollLeft,
      clientWidth: el.clientWidth,
      scrollWidth: el.scrollWidth
    });
    setNavScrollState(prev =>
      prev.canScrollLeft === next.canScrollLeft && prev.canScrollRight === next.canScrollRight
        ? prev
        : next
    );
  }, []);

  useEffect(() => {
    const el = navTabsRef.current;
    if (!el) return;
    updateNavScrollState();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(updateNavScrollState);
      observer.observe(el);
    }
    window.addEventListener("resize", updateNavScrollState);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateNavScrollState);
    };
  }, [updateNavScrollState]);

  useEffect(() => {
    const el = navTabsRef.current;
    if (!el) return;
    if (el.scrollWidth > el.clientWidth + 2) {
      const activeBtn = el.querySelector<HTMLButtonElement>(".nav-tab.active");
      activeBtn?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "center" });
    }
    updateNavScrollState();
  }, [workspace, updateNavScrollState]);

  return (
    <main className="app-shell">
      <header className="topbar">
        <button
          type="button"
          className="brand brand-home-btn"
          onClick={goHome}
          title="Go to homepage"
        >
          <img src="./logo.svg" alt="" className="brand-logo" aria-hidden="true" />
          <div>
            <strong>{APP_BRAND_UPPERCASE}</strong>
            <SrOnly>, go to homepage and recent projects</SrOnly>
            <span aria-hidden="true">LOCAL IMAGE EDITOR · ON-DEVICE AI</span>
          </div>
        </button>
        <div
          className="nav-tabs-wrap"
          data-scroll-left={navScrollState.canScrollLeft ? "true" : "false"}
          data-scroll-right={navScrollState.canScrollRight ? "true" : "false"}
        >
          <nav
            ref={navTabsRef}
            className="nav-tabs"
            aria-label="Workspace modes"
            onScroll={updateNavScrollState}
          >
            {(["restore", "edit", "expand", "enhance", "cutout", "generate", "batch", "collage"] as WorkspaceTab[]).map(tab => {
              const showEditPendingDot = tab === "edit" && hasPendingEditAdjustments;
              return (
                <button
                  key={tab}
                  className={`nav-tab ${workspace === tab ? "active" : ""}`}
                  onClick={() => requestWorkspaceSwitch(tab)}
                  onFocus={event => {
                    const nav = navTabsRef.current;
                    if (nav && nav.scrollWidth > nav.clientWidth + 2) {
                      event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" });
                      updateNavScrollState();
                    }
                  }}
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
          <span
            className={`nav-tabs-fade nav-tabs-fade--left${navScrollState.canScrollLeft ? " visible" : ""}`}
            aria-hidden="true"
          >
            ‹
          </span>
          <span
            className={`nav-tabs-fade nav-tabs-fade--right${navScrollState.canScrollRight ? " visible" : ""}`}
            aria-hidden="true"
          >
            ›
          </span>
        </div>
        <div className="topbar-right">
          {(() => {
            const helpHint = formatCharacterShortcutHint("?", singleKeyShortcutMode);
            return (
              <button
                type="button"
                className={`subtle small-btn${showShortcuts ? " active-shortcuts-btn" : ""}`}
                onClick={() => setShowShortcuts(s => !s)}
                aria-label="Toggle keyboard shortcuts"
                aria-expanded={showShortcuts}
                aria-controls="keyboard-shortcuts-bar"
                title={helpHint ? `Keyboard shortcuts (${helpHint})` : "Keyboard shortcuts"}
              >
                ?
              </button>
            );
          })()}
          {workspaceChrome.showTopbarCopy && (
            <button
              className={`subtle small-btn copy-action-btn${copyConfirmed ? " copied" : ""}`}
              onClick={() => void copyActiveImage()}
              disabled={!fileName || busy}
              title={`Copy image as PNG (${primaryMod}+C)`}
            >
              {copyConfirmed ? (
                <>
                  <svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path
                      fillRule="evenodd"
                      clipRule="evenodd"
                      d="M16.704 5.29a1 1 0 010 1.415l-7.25 7.25a1 1 0 01-1.414 0l-3.25-3.25a1 1 0 111.414-1.414l2.543 2.543 6.543-6.544a1 1 0 011.414 0z"
                    />
                  </svg>
                  <span>Copied</span>
                </>
              ) : (
                "Copy"
              )}
            </button>
          )}
          {workspaceChrome.showTopbarExport && (
            workspace === "collage" ? (
              <button
                className="primary small-btn"
                onClick={openExportModal}
                disabled={collageItems.length === 0 || busy || collageExporting}
                title={`Export collage (${primaryMod}+S)`}
              >
                {collageExporting ? "Preparing…" : "↓ Export"}
              </button>
            ) : (
              <button
                className="primary small-btn"
                onClick={openExportModal}
                disabled={!fileName || busy}
                title={`Export image (${primaryMod}+S)`}
              >
                ↓ Export
              </button>
            )
          )}
        </div>
      </header>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {shortcutModeAnnouncement}
      </div>

      {showShortcuts && (
        <div id="keyboard-shortcuts-bar" className="shortcuts-bar" role="region" aria-label="Keyboard shortcuts">
          <div className="shortcuts-bar-head">
            <div className="shortcuts-bar-title-group">
              <strong className="shortcuts-bar-title">Keyboard shortcuts</strong>
              <span className="shortcuts-bar-desc">
                Turn off or require Alt+Shift to prevent accidental single-key triggers.
              </span>
            </div>
            <div className="shortcuts-bar-controls">
              <div className="shortcuts-mode-control">
                <span className="shortcuts-mode-label" id="single-key-shortcuts-label">
                  Single-key shortcuts
                </span>
                <div
                  className="shortcuts-mode-group"
                  role="group"
                  aria-labelledby="single-key-shortcuts-label"
                >
                  {(
                    [
                      { value: "single", label: "Single key" },
                      { value: "alt-shift", label: "Alt+Shift" },
                      { value: "off", label: "Off" }
                    ] as const
                  ).map(opt => {
                    const active = singleKeyShortcutMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={`shortcuts-mode-btn${active ? " active" : ""}`}
                        aria-pressed={active}
                        onClick={() => {
                          if (opt.value === singleKeyShortcutMode) return;
                          setSingleKeyShortcutMode(opt.value);
                          saveSingleKeyShortcutMode(opt.value);
                          setShortcutModeAnnouncement(getSingleKeyShortcutModeAnnouncement(opt.value));
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="shortcuts-mode-control">
                <span className="shortcuts-mode-label" id="notification-timing-label">
                  Notifications
                </span>
                <div
                  className="shortcuts-mode-group"
                  role="group"
                  aria-labelledby="notification-timing-label"
                >
                  {(
                    [
                      { value: "off", label: "Stay open" },
                      { value: "extended", label: "50s" },
                      { value: "auto", label: "5s" }
                    ] as const
                  ).map(opt => {
                    const active = statusToastTimingMode === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={`shortcuts-mode-btn${active ? " active" : ""}`}
                        aria-pressed={active}
                        onClick={() => {
                          if (opt.value === statusToastTimingMode) return;
                          setStatusToastTimingMode(opt.value);
                          saveStatusToastTimingMode(opt.value);
                          setShortcutModeAnnouncement(getStatusToastTimingModeAnnouncement(opt.value));
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
          <div className="shortcuts-row">
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("O / W / B / E / M / L / C / H / D / S / J / G / U / P", singleKeyShortcutMode)}
              </b>{" "}
              Switch tools
            </span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("[ / ]", singleKeyShortcutMode)}
              </b>{" "}
              Brush size (Restore / Cutout)
            </span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("+ / -", singleKeyShortcutMode)}
              </b>{" "}
              Zoom
            </span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("1 / 0", singleKeyShortcutMode)}
              </b>{" "}
              Actual / Fit
            </span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("\\", singleKeyShortcutMode)}
              </b>{" "}
              Before / After (Edit / Compare)
            </span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {singleKeyShortcutMode === "single"
                  ? "Y / Shift+Y"
                  : formatShortcutBarCombo("Y", singleKeyShortcutMode)}
              </b>{" "}
              Split / Side-by-side (Edit)
            </span>
            <span><b>Space + Drag</b> Pan canvas</span>
            <span><b>Scroll</b> Zoom toward cursor</span>
          </div>
          <div className="shortcuts-row">
            <span><b>{primaryMod}+V</b> Paste image</span>
            <span><b>{primaryMod}+C</b> Copy image as PNG</span>
            <span><b>{primaryMod}+S / {primaryMod}+Shift+E</b> Export image</span>
            <span><b>{primaryMod}+Z / {primaryMod}+Y</b> Undo / Redo (mask, cutout, or edit)</span>
            <span><b>{primaryMod}+Alt+Z / {primaryMod}+Alt+Y</b> Undo / Redo image edit (Restore)</span>
            <span><b>Alt + Click</b> Subtract Wand / Color Range · Sample Clone / Heal source</span>
            <span><b>Enter / Esc</b> Apply / Cancel crop</span>
            <span><b>Arrows (+Shift)</b> Nudge crop 1px (10px)</span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("O", singleKeyShortcutMode)}
              </b>{" "}
              Cycle crop guide
            </span>
            <span><b>{primaryMod}+O</b> Show / Hide crop guide</span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("X", singleKeyShortcutMode)}
              </b>{" "}
              Swap crop orientation
            </span>
            <span><b>Esc</b> Exit comparison mode</span>
            <span>
              <b className={singleKeyShortcutMode === "off" ? "shortcut-key-off" : undefined}>
                {formatShortcutBarCombo("?", singleKeyShortcutMode)}
              </b>{" "}
              Toggle shortcuts
            </span>
          </div>
        </div>
      )}

      <section className="workspace">
        <div className={`toolbar${workspaceChrome.toolbarVariant === "generate" ? " toolbar--generate" : ""}`}>
          {workspaceChrome.toolbarVariant === "batch" ? (
            <div className="file-control">
              <button className="primary" onClick={() => batchFileRef.current?.click()} disabled={batchRunning}>＋ Add images</button>
              <button className="subtle" onClick={() => batchFolderRef.current?.click()} disabled={batchRunning}>Add folder</button>
              <HiddenFileInput
                ref={batchFileRef}
                multiple
                accept={SUPPORTED_RASTER_IMAGE_ACCEPT}
                onChange={e => {
                  if (e.target.files && e.target.files.length > 0) {
                    void addBatchFiles(e.target.files);
                  }
                  e.target.value = "";
                }}
              />
              <HiddenFileInput
                ref={batchFolderRef}
                multiple
                webkitdirectory=""
                onChange={e => {
                  if (e.target.files && e.target.files.length > 0) {
                    void addBatchFiles(e.target.files, 0, {
                      fromDirectory: true,
                      source: "picker"
                    });
                  }
                  e.target.value = "";
                }}
              />
              <div className="file-meta">
                <strong>
                  {batchItems.length > 0
                    ? `${batchItems.length} ${batchItems.length === 1 ? "image" : "images"} queued · ${batchIncludedCount} selected`
                    : "No images queued"}
                </strong>
                <span>
                  {batchItems.length > 0
                    ? `PNG · JPG · WEBP · BMP · RAW · TIFF · SVG · ${formatBytes(batchTotalBytes)}`
                    : "PNG · JPG · WEBP · BMP · RAW · TIFF · SVG"}
                </span>
              </div>
            </div>
          ) : workspaceChrome.toolbarVariant === "collage" ? (
            <div className="file-control">
              {collageItems.length > 0 && (
                <button
                  className="primary"
                  onClick={() => collageFileRef.current?.click()}
                  disabled={collageItems.length >= COLLAGE_MAX_IMAGES || collageExporting}
                >
                  ＋ Add images
                </button>
              )}
              <HiddenFileInput
                ref={collageFileRef}
                multiple
                accept={SUPPORTED_RASTER_IMAGE_ACCEPT}
                onChange={e => {
                  if (e.target.files && e.target.files.length > 0) {
                    void addCollageFiles(e.target.files);
                  }
                  e.target.value = "";
                }}
              />
              <div className="file-meta">
                <strong>
                  {collageItems.length > 0
                    ? `${collageItems.length} / ${COLLAGE_MAX_IMAGES} ${collageItems.length === 1 ? "image" : "images"} in collage`
                    : "Add 2 to 16 images"}
                </strong>
                <span>PNG · JPG · WEBP · BMP · RAW · TIFF · SVG · 100% Local</span>
              </div>
            </div>
          ) : workspaceChrome.toolbarVariant === "generate" ? (
            <div className="generate-toolbar-meta">
              <span>On-device · {activeGenerateSizeLabel}</span>
            </div>
          ) : (
            <div className="file-control">
              <button className="primary toolbar-open-btn" onClick={() => fileRef.current?.click()} disabled={busy}>＋ Open image</button>
              <div className="toolbar-secondary-wrap toolbar-desktop-only" ref={secondaryToolbarMenuRef}>
                <button
                  ref={secondaryToolbarTriggerRef}
                  type="button"
                  className={`subtle small-btn toolbar-secondary-btn${secondaryToolbarMenuOpen ? " active" : ""}`}
                  aria-haspopup="menu"
                  aria-expanded={secondaryToolbarMenuOpen}
                  aria-controls="toolbar-secondary-menu"
                  title="Paste image, Add to Batch, or Add to Collage"
                  onClick={() => setSecondaryToolbarMenuOpen(open => !open)}
                >
                  <span>More</span>
                  <span className="toolbar-secondary-caret" aria-hidden="true">▾</span>
                </button>
                {secondaryToolbarMenuOpen && (
                  <div
                    id="toolbar-secondary-menu"
                    className="toolbar-overflow-menu toolbar-secondary-menu"
                    role="menu"
                    aria-label="More file actions"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="toolbar-overflow-item"
                      disabled={busy}
                      title={`Paste image from clipboard (${primaryMod}+V)`}
                      onClick={() => {
                        setSecondaryToolbarMenuOpen(false);
                        void handlePasteImage();
                      }}
                    >
                      <span>Paste image</span>
                      <span className="toolbar-menu-kbd" aria-hidden="true">{primaryMod}+V</span>
                    </button>
                    {fileName && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="toolbar-overflow-item"
                          disabled={busy || batchRunning || addingToBatch}
                          title="Append current Studio image to the batch queue"
                          onClick={() => {
                            setSecondaryToolbarMenuOpen(false);
                            void handleAddStudioToBatch();
                          }}
                        >
                          <span>Add to Batch</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="toolbar-overflow-item"
                          disabled={busy || addingToCollage || collageItems.length >= COLLAGE_MAX_IMAGES}
                          title="Append current Studio canvas to the Collage tray"
                          onClick={() => {
                            setSecondaryToolbarMenuOpen(false);
                            void handleAddStudioToCollage();
                          }}
                        >
                          <span>Add to Collage</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <button className="subtle toolbar-desktop-only toolbar-wide-only" onClick={() => void handlePasteImage()} disabled={busy} title={`Paste image from clipboard (${primaryMod}+V)`}>Paste</button>
              {fileName && (
                <>
                  <button
                    type="button"
                    className="subtle toolbar-desktop-only toolbar-wide-only"
                    onClick={() => void handleAddStudioToBatch()}
                    disabled={busy || batchRunning || addingToBatch}
                    title="Append current Studio image to the batch queue"
                  >
                    Add to Batch
                  </button>
                  <button
                    type="button"
                    className="subtle toolbar-desktop-only toolbar-wide-only"
                    onClick={() => void handleAddStudioToCollage()}
                    disabled={busy || addingToCollage || collageItems.length >= COLLAGE_MAX_IMAGES}
                    title="Append current Studio canvas to the Collage tray"
                  >
                    Add to Collage
                  </button>
                </>
              )}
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
              <HiddenFileInput
                ref={fileRef}
                accept={`${SUPPORTED_RASTER_IMAGE_ACCEPT},.kroma`}
                onChange={e => {
                  openImage(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <HiddenFileInput
                ref={kromaFileRef}
                accept=".kroma"
                onChange={e => {
                  void importKromaArchive(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <div className="file-meta">
                <strong title={fileName || undefined}>{fileName || "No image selected"}</strong>
                <div className="file-meta-sub">
                  <span>{imgInfo || "PNG · JPG · WEBP · BMP · RAW · TIFF · SVG · .KROMA"}</span>
                  {fileName && (
                    <div className="metadata-popover-anchor" ref={metadataAnchorRef}>
                      <button
                        ref={metadataTriggerRef}
                        type="button"
                        className={`metadata-trigger-btn toolbar-desktop-only${showMetadataInspector ? " active" : ""}`}
                        aria-expanded={showMetadataInspector}
                        aria-controls="metadata-inspector-popover"
                        aria-label="Inspect image metadata"
                        onClick={() => setShowMetadataInspector(v => !v)}
                      >
                        {sourceMetadata?.summary.hasGps && (
                          <span className="metadata-trigger-dot" aria-hidden="true" />
                        )}
                        Metadata
                      </button>
                      {showMetadataInspector && (
                        <div
                          id="metadata-inspector-popover"
                          className="metadata-popover"
                          role="region"
                          aria-label="Image metadata inspector"
                        >
                          <MetadataInspector
                            metadata={sourceMetadata}
                            policy={metadataPolicy}
                            collapsible={false}
                            autoFocusClose
                            onClose={() => closeMetadataInspector(true)}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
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
          {showToolbarActions && (
            <div className="tool-actions">
              {showUndoRedoActions && (
              <>
                <button
                  className="subtle small-btn toolbar-desktop-only"
                  onClick={undoEdit}
                  disabled={!canUndoEdit || anyBusy}
                  title={formatEditHistoryTooltip("undo", undoEditLabel, workspace, tool)}
                  aria-label={formatEditHistoryTooltip("undo", undoEditLabel, workspace, tool)}
                >
                  ↶ Undo
                </button>
                <button
                  className="subtle small-btn toolbar-desktop-only"
                  onClick={redoEdit}
                  disabled={!canRedoEdit || anyBusy}
                  title={formatEditHistoryTooltip("redo", redoEditLabel, workspace, tool)}
                  aria-label={formatEditHistoryTooltip("redo", redoEditLabel, workspace, tool)}
                >
                  ↷ Redo
                </button>
                <SnapshotsPopover
                  snapshots={snapshots}
                  totalUsedBytes={storageUsage.totalBytes}
                  budgetBytes={storageUsage.budgetBytes}
                  disabled={anyBusy}
                  hasDocument={Boolean(fileName)}
                  defaultCheckpointName={
                    undoEditLabel ?? `Checkpoint ${snapshots.length + 1}`
                  }
                  activeCompareBeforeId={
                    comparisonSource === "snapshot" ? snapshotCompare?.beforeSnapshotId ?? null : null
                  }
                  activeCompareAfterId={
                    comparisonSource === "snapshot" &&
                    snapshotCompare &&
                    snapshotCompare.afterTarget !== "current"
                      ? snapshotCompare.afterTarget
                      : null
                  }
                  hasUncommittedPreview={snapshotUncommittedPreview.hasUncommittedPreview}
                  uncommittedPreviewLabel={snapshotUncommittedPreview.label}
                  canApplyBeforeSave={snapshotUncommittedPreview.canApplyBeforeSave}
                  open={snapshotsOpen}
                  fallbackTriggerRef={mobileToolbarTriggerRef}
                  onOpenChange={setSnapshotsOpen}
                  onCreateSnapshot={handleCreateSnapshot}
                  onRenameSnapshot={handleRenameSnapshot}
                  onTogglePinSnapshot={handleTogglePinSnapshot}
                  onCompareSnapshot={id => {
                    void startSnapshotCompare(id, "current");
                  }}
                  onRestoreSnapshot={id => {
                    void handleRestoreSnapshot(id);
                  }}
                  onDeleteSnapshot={handleDeleteSnapshot}
                />
              </>
            )}
              {workspaceChrome.showModelCachePopover && (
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
              )}
              {workspaceChrome.showMobileOverflowMenu && (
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
                    {fileName && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="toolbar-overflow-item"
                          disabled={busy || batchRunning || addingToBatch}
                          onClick={() => {
                            setMobileToolbarMenuOpen(false);
                            void handleAddStudioToBatch();
                          }}
                        >
                          Add to Batch
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="toolbar-overflow-item"
                          disabled={busy || addingToCollage || collageItems.length >= COLLAGE_MAX_IMAGES}
                          onClick={() => {
                            setMobileToolbarMenuOpen(false);
                            void handleAddStudioToCollage();
                          }}
                        >
                          Add to Collage
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="toolbar-overflow-item"
                      disabled={!fileName}
                      onClick={() => {
                        setMobileToolbarMenuOpen(false);
                        setShowMetadataInspector(true);
                      }}
                    >
                      <span className="toolbar-overflow-item-label">
                        {sourceMetadata?.summary.hasGps && (
                          <span className="metadata-trigger-dot" aria-hidden="true" />
                        )}
                        Metadata
                      </span>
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
                        <button
                          type="button"
                          role="menuitem"
                          className="toolbar-overflow-item"
                          disabled={!fileName}
                          onClick={() => {
                            setMobileToolbarMenuOpen(false);
                            setSnapshotsOpen(true);
                          }}
                        >
                          {snapshots.length > 0 ? `Snapshots (${snapshots.length})` : "Snapshots"}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            </div>
          )}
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
                onClick={openExportModal}
                disabled={!fileName || busy}
              >
                Export image
              </button>
            </div>
          </section>
        )}

        {pendingOversizedImage && workspace !== "batch" && (
          <section
            className="recovery-banner storage-warning oversized-image-banner"
            aria-label="Oversized image resize options"
            role="region"
          >
            <div className="recovery-info">
              <span className="storage-warning-dot" aria-hidden="true" />
              <div className="recovery-meta">
                <strong className="recovery-title">
                  Image exceeds {(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser limit
                </strong>
                <span className="recovery-details">
                  {pendingOversizedImage.file.name} ({pendingOversizedImage.width.toLocaleString()} ×{" "}
                  {pendingOversizedImage.height.toLocaleString()}) can be downscaled to{" "}
                  {pendingOversizedImage.targetWidth.toLocaleString()} ×{" "}
                  {pendingOversizedImage.targetHeight.toLocaleString()} to fit within memory limits.
                </span>
              </div>
            </div>
            <div className="recovery-actions">
              <button
                type="button"
                className="primary small-btn"
                onClick={() => { void handleResizeAndOpenOversized(); }}
                disabled={busy || resizingOversized}
              >
                {resizingOversized ? "Resizing…" : "Resize and Open"}
              </button>
              <button
                type="button"
                className="subtle small-btn"
                onClick={() => setPendingOversizedImage(null)}
                disabled={resizingOversized}
              >
                Cancel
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
                    : activeDrafts.includes("outpaint") && !activeDrafts.includes("editMask")
                      ? "Outpaint preview has not been generated yet — discard it to switch."
                      : "Discard your active draft to switch."}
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

        {projectSummaries.length > 0 && !fileName && workspace !== "batch" && workspace !== "generate" && workspace !== "collage" && (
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
            lutLibrary={lutLibrary}
            engine={engine}
            running={batchRunning}
            busy={busy}
            zipping={batchZipping}
            progressPct={batchTelemetry?.progressPct ?? null}
            etaLabel={formatBatchEta(batchTelemetry?.etaMs ?? null)}
            onAddFiles={(files, options) => { void addBatchFiles(files, 0, options); }}
            onToggleItemIncluded={toggleBatchItemIncluded}
            onSetItemsIncluded={setBatchItemsIncluded}
            onRemoveSelected={removeSelectedBatchItems}
            onRemoveItem={removeBatchItem}
            onRetryItem={retryBatchItem}
            onRetryFailed={() => retryFailedBatchItems()}
            onOpenInStudio={openBatchItemInStudio}
            onPreviewItem={previewBatchItem}
            onClearQueue={clearBatchQueue}
            onRecipeChange={handleBatchRecipeChange}
            onSelectPreset={handleSelectBatchPreset}
            onSavePreset={handleSaveBatchPreset}
            onDeletePreset={handleDeleteBatchPreset}
            onExportRecipeBundle={handleExportBatchRecipeBundle}
            onImportRecipeBundle={handleImportBatchRecipeBundle}
            onImportLutFile={(file, opts) =>
              handleImportLutFile(file, { targetId: opts?.targetId, target: "batch" })
            }
            onDownloadItem={downloadSingleBatchItem}
            onRunBatch={runBatch}
            onCancelBatch={cancelBatch}
            onDownloadZip={() => { void downloadBatchZip(); }}
            onOpenFilePicker={() => batchFileRef.current?.click()}
            onOpenFolderPicker={() => batchFolderRef.current?.click()}
          />
        )}

        {workspace === "collage" && (
          <CollageWorkspace
            items={collageItems}
            options={collageOptions}
            getProxySource={getCollageProxySource}
            onAddFiles={files => { void addCollageFiles(files); }}
            onRemoveItem={removeCollageItem}
            onClearAll={clearCollageItems}
            onSwapItems={handleSwapCollageItems}
            onUpdateItem={handleUpdateCollageItem}
            onOptionsChange={patch => setCollageOptions(prev => ({ ...prev, ...patch }))}
            onOpenFilePicker={() => collageFileRef.current?.click()}
          />
        )}

        {(generateVisited || workspace === "generate") && (
          <div
            className="generate-workspace-host"
            data-testid="generate-workspace-host"
            style={{ display: workspace === "generate" ? "contents" : "none" }}
            inert={workspace !== "generate" || showProjectsDrawer}
          >
            <GenerateWorkspace
              engine={engine}
              onModelChange={setActiveGenerateModel}
              webGpuSupported={webGpuSupported}
              onEngineChange={setEngine}
              refreshToken={generateCacheRefreshToken}
              externalBusy={anyBusy}
              onDownloadModel={downloadModel}
              onCancelDownload={cancelModelDownload}
              onModelCacheUpdated={() => {
                setModelCacheRefreshToken(t => t + 1);
                setGenerateCacheRefreshToken(t => t + 1);
              }}
              onHandoffToWorkspace={(file, targetTab) => {
                if (openImage(file, false, targetTab)) {
                  applyWorkspaceHandoffTarget(targetTab);
                }
              }}
            />
          </div>
        )}

        {/* Main Studio Grid: Canvas (left) + Inspector Sidebar (right) — kept mounted to preserve single-image refs */}
        <div
          className={`studio-body${!fileName ? " studio-body--empty" : ""}`}
          style={{ display: workspace === "batch" || workspace === "collage" || workspace === "generate" ? "none" : undefined }}
        >
          <div className="studio-main" inert={showProjectsDrawer}>
            <div className="canvas-frame">
              <div className="canvas-head">
                <span>
                  {!fileName
                    ? `${getWorkspaceTabLabel(workspace).toUpperCase()} · READY`
                    : showResult
                    ? "COMPARISON"
                    : eyedropperTarget
                    ? `${getWorkspaceTabLabel(workspace).toUpperCase()} · EYEDROPPER`
                    : workspace === "edit" && editCompareMode === "before"
                    ? "EDIT · BEFORE"
                    : workspace === "edit" && editCompareMode === "split"
                    ? "EDIT · SPLIT"
                    : workspace === "edit" && editCompareMode === "side"
                    ? "EDIT · SIDE-BY-SIDE"
                    : hasLensBlurPreview && lensBlurShowBefore
                    ? "ENHANCE · BEFORE"
                    : workspace === "cutout"
                    ? "CUTOUT · PREVIEW"
                    : canEditMask && editMaskTool
                    ? `${getWorkspaceTabLabel(workspace).toUpperCase()} · ${editMaskTool.toUpperCase()}`
                    : `${getWorkspaceTabLabel(workspace).toUpperCase()} · ${canPaint ? (tool === "colorRange" ? "COLOR RANGE" : tool === "dustScratch" ? "DUST & SCRATCHES" : tool.toUpperCase()) : canCrop ? (cropPanMode ? "CROP · PAN" : "CROP") : "PREVIEW"}`}
                </span>
                <div className="head-right">
                  {workspace === "edit" && fileName && !showResult && (() => {
                    const liveToggleHint = formatCharacterShortcutHint("Y", singleKeyShortcutMode);
                    const cycleLayoutHint = singleKeyShortcutMode === "single" ? "Shift+Y" : null;
                    const beforeAfterHint = formatCharacterShortcutHint("\\", singleKeyShortcutMode);
                    return (
                      <div className="zoom-pill" role="group" aria-label="Edit comparison mode">
                        <button
                          type="button"
                          className={editCompareMode === "off" ? "active-mini" : ""}
                          aria-pressed={editCompareMode === "off"}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => selectEditCompareMode("off")}
                          disabled={busy}
                          title="Single live preview"
                        >
                          Single
                        </button>
                        <button
                          type="button"
                          className={editCompareMode === "split" ? "active-mini" : ""}
                          aria-pressed={editCompareMode === "split"}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => selectEditCompareMode("split")}
                          disabled={busy}
                          title={
                            liveToggleHint
                              ? `Live split-wipe comparison (${liveToggleHint})`
                              : "Live split-wipe comparison"
                          }
                        >
                          Split
                        </button>
                        <button
                          type="button"
                          className={editCompareMode === "side" ? "active-mini" : ""}
                          aria-pressed={editCompareMode === "side"}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => selectEditCompareMode("side")}
                          disabled={busy}
                          title={
                            cycleLayoutHint
                              ? `Live side-by-side comparison (${cycleLayoutHint})`
                              : "Live side-by-side comparison"
                          }
                        >
                          Side-by-side
                        </button>
                        <button
                          type="button"
                          className={editCompareMode === "before" ? "active-mini" : ""}
                          aria-pressed={editCompareMode === "before"}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => selectEditCompareMode("before")}
                          disabled={busy}
                          title={
                            beforeAfterHint
                              ? `Show full-frame original committed image (${beforeAfterHint})`
                              : "Show full-frame original committed image"
                          }
                        >
                          Before
                          {beforeAfterHint && <kbd className="zoom-key-hint" aria-hidden="true">{beforeAfterHint}</kbd>}
                        </button>
                      </div>
                    );
                  })()}
                  {hasLensBlurPreview && fileName && !showResult && (() => {
                    const beforeAfterHint = formatCharacterShortcutHint("\\", singleKeyShortcutMode);
                    return (
                      <button
                        type="button"
                        className={`subtle small-btn header-toggle-btn ${lensBlurShowBefore ? "active" : ""}`}
                        aria-pressed={lensBlurShowBefore}
                        onClick={() => setLensBlurShowBefore(v => !v)}
                        disabled={busy}
                        title={
                          beforeAfterHint
                            ? `Toggle between original committed image and live preview (${beforeAfterHint})`
                            : "Toggle between original committed image and live preview"
                        }
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M8 7h12m0 0-4-4m4 4-4 4m0 6H4m0 0 4 4m-4-4 4-4" />
                        </svg>
                        Before / After
                        {beforeAfterHint && <kbd className="zoom-key-hint" aria-hidden="true">{beforeAfterHint}</kbd>}
                      </button>
                    );
                  })()}
                  {workspace === "cutout" && cutoutActive && !showResult && (
                    <button className="subtle small-btn" onClick={compareCutout} disabled={busy}>Compare</button>
                  )}
                  {showResult && (() => {
                    const beforeAfterHint = formatCharacterShortcutHint("\\", singleKeyShortcutMode);
                    return (
                      <div className="zoom-pill">
                        <button
                          type="button"
                          className={compareLayout === "slider" && !holdingOriginal ? "active-mini" : ""}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => {
                            setHoldingOriginal(false);
                            setCompareLayout("slider");
                          }}
                        >
                          Slider
                        </button>
                        <button
                          type="button"
                          className={compareLayout === "side" && !holdingOriginal ? "active-mini" : ""}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => {
                            setHoldingOriginal(false);
                            setCompareLayout("side");
                          }}
                        >
                          Side-by-side
                        </button>
                        <button
                          type="button"
                          className={`hold-original-btn ${holdingOriginal ? "active-mini" : ""}`}
                          aria-pressed={holdingOriginal}
                          title={
                            beforeAfterHint
                              ? `Hold to view original image (Space or Enter when focused, or press ${beforeAfterHint} to toggle)`
                              : "Hold to view original image (Space or Enter when focused)"
                          }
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
                          {beforeAfterHint && <kbd className="zoom-key-hint" aria-hidden="true">{beforeAfterHint}</kbd>}
                        </button>
                      </div>
                    );
                  })()}
                  {fileName && (() => {
                    const zoomOutHint = formatCharacterShortcutHint("-", singleKeyShortcutMode);
                    const zoomInHint = formatCharacterShortcutHint("+", singleKeyShortcutMode);
                    const actualHint = formatCharacterShortcutHint("1", singleKeyShortcutMode);
                    const fitHint = formatCharacterShortcutHint("0", singleKeyShortcutMode);
                    return (
                      <div className="zoom-pill">
                        <button onMouseDown={e => e.preventDefault()} onClick={() => setZoom(z => Math.max(0.25, Number((z / 1.2).toFixed(2))))} title={zoomOutHint ? `Zoom out (${zoomOutHint})` : "Zoom out"} aria-label="Zoom out">−</button>
                        <span>{Math.round(zoom * 100)}%</span>
                        <button onMouseDown={e => e.preventDefault()} onClick={() => setZoom(z => Math.min(6, Number((z * 1.2).toFixed(2))))} title={zoomInHint ? `Zoom in (${zoomInHint})` : "Zoom in"} aria-label="Zoom in">+</button>
                        <button onMouseDown={e => e.preventDefault()} onClick={zoomToActualPixels} title={actualHint ? `Actual size (${actualHint})` : "Actual size"}>
                          1:1{actualHint && <kbd className="zoom-key-hint" aria-hidden="true">{actualHint}</kbd>}
                        </button>
                        <button onMouseDown={e => e.preventDefault()} onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} title={fitHint ? `Fit to screen (${fitHint})` : "Fit to screen"}>
                          Fit{fitHint && <kbd className="zoom-key-hint" aria-hidden="true">{fitHint}</kbd>}
                        </button>
                      </div>
                    );
                  })()}
                  {dimensions && (
                    <span>
                      {canOutpaint && outpaintDraftBorders && docStatesRef.current[docStateIdxRef.current]
                        ? `${((docStatesRef.current[docStateIdxRef.current].canvas?.width ?? docStatesRef.current[docStateIdxRef.current].width) + outpaintDraftBorders.left + outpaintDraftBorders.right).toLocaleString()} × ${((docStatesRef.current[docStateIdxRef.current].canvas?.height ?? docStatesRef.current[docStateIdxRef.current].height) + outpaintDraftBorders.top + outpaintDraftBorders.bottom).toLocaleString()}`
                        : workspace === "cutout" && cutoutActive && !showResult
                          ? `${getActiveCutoutCanvasDimensions().w.toLocaleString()} × ${getActiveCutoutCanvasDimensions().h.toLocaleString()}`
                          : dimensions}
                    </span>
                  )}
                </div>
              </div>

              <div
                ref={stageRef}
                className={`canvas-stage${fileName ? " has-image" : ""}${stageDragOver ? " drag-over" : ""}${fileName && (spaceDown || isHandPan || (!showResult && !canPaint && !canCrop && !canOutpaint && !isLensBlurOverlayActive)) ? " panning" : ""}${isPanning ? " is-panning" : ""}`}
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
                  void extractDroppedFiles(e.dataTransfer).then(result => {
                    handleDroppedFiles(result.files, {
                      fromDirectory: result.fromDirectory,
                      truncated: result.truncated
                    });
                  });
                }}
              >
                <div
                  className={`canvas-viewport${isEditSideActive ? " is-edit-side" : ""}`}
                  style={
                    {
                      transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                      "--stage-zoom": zoom
                    } as React.CSSProperties
                  }
                >
                  <canvas ref={maskCanvas} hidden />
                  <div
                    className={`live-stage-grid${isEditSideActive ? " is-side-by-side" : ""}`}
                    style={{ display: fileName && !showResult ? undefined : "none" }}
                  >
                    {isEditSideActive && (
                      <div className="edit-side-pane edit-side-before">
                        <canvas
                          ref={editSideBeforeCanvasRef}
                          className="base-canvas"
                          role="img"
                          aria-label="Before"
                        />
                        <span className="compare-tag left">BEFORE</span>
                      </div>
                    )}
                    <div className={`live-canvas-pane${isEditSideActive ? " edit-side-pane edit-side-after" : ""}`}>
                      <canvas
                        ref={imageCanvas}
                        className="base-canvas"
                        style={{
                          display: fileName && !showResult ? "block" : "none",
                          clipPath: isEditSplitActive && hasEditPreview ? `inset(0 ${100 - editSplit}% 0 0)` : undefined
                        }}
                      />
                      <canvas
                        ref={previewCanvas}
                        className="preview-canvas"
                        style={{
                          display: hasEditPreview || (hasLensBlurPreview && !lensBlurShowBefore) ? "block" : "none",
                          clipPath: isEditSplitActive ? `inset(0 0 0 ${editSplit}%)` : undefined
                        }}
                      />
                      <canvas
                        ref={overlayCanvas}
                    className={`overlay-canvas ${
                      (eyedropperTarget || (isSourceRetouchTool && (pickingRetouchSource || altDown))) && !spaceDown
                        ? "eyedropper"
                        : spaceDown || isHandPan || (!canPaint && !canInteractiveEdit && !canOutpaint && !canGeometry && !canTransformCutout && !isLensBlurOverlayActive)
                          ? "panning"
                          : brushCursorEnabled
                            ? "brush-cursor-active"
                            : ""
                    }`}
                    style={{
                      display: fileName && !showResult ? "block" : "none",
                      opacity:
                        workspace === "cutout"
                          ? cutoutActive && (cutoutInteractionMode === "transform" || cutoutTrim.enabled)
                            ? 1
                            : 0
                          : showMask ||
                              Boolean(cropRect) ||
                              showGeometryOverlay ||
                              showEditMaskOverlay ||
                              canOverlay ||
                              canAnnotate ||
                              canRedact ||
                              isRetouchTool ||
                              isFacePickerOverlayActive ||
                              isLensBlurOverlayActive ||
                              (workspace === "restore" &&
                                tool === "object" &&
                                (segmentPoints.length > 0 || Boolean(segmentPreviewPatch)))
                            ? 1
                            : 0,
                      cursor:
                        isLensBlurOverlayActive && !isLensBlurBrushActive && !spaceDown && !isHandPan
                          ? "crosshair"
                          : isFacePickerOverlayActive && !spaceDown && !isHandPan && hoveredFaceId !== null
                            ? "pointer"
                            : spaceDown || isHandPan || (!canPaint && !canInteractiveEdit && !canOutpaint && !canGeometry && !canTransformCutout)
                              ? undefined
                              : canCrop
                                ? cropCursor
                                : canOverlay
                                  ? overlayCursor
                                  : canAnnotate
                                    ? annotateCursor
                                    : canRedact
                                      ? redactCursor
                                      : canTransformCutout
                                        ? cutoutTransformCursor
                                        : canGeometry
                                          ? geometryCursor
                                          : canEditMask && (editMaskTool === "linear" || editMaskTool === "radial")
                                            ? editMaskCursor
                                            : canOutpaint
                                              ? "default"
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
                      if (isSourceRetouchTool && !drawingRef.current) {
                        retouchHoverPtRef.current = null;
                        renderRetouchOverlay(null);
                      }
                      if (hoveredFaceIdRef.current !== null) {
                        hoveredFaceIdRef.current = null;
                        setHoveredFaceId(null);
                      }
                      if (tool === "object" && segmentPointsRef.current.length === 0) {
                        segmentHoverPendingRef.current = null;
                        segmentHoverResultRef.current = null;
                        segmentHoverPreviewRef.current = null;
                        segmentHoverLastPtRef.current = null;
                        segmentPreviewCanvasCacheRef.current = null;
                        if (segmentPreviewPatchRef.current) {
                          segmentPreviewPatchRef.current = null;
                          setSegmentPreviewPatch(null);
                        }
                        paintOverlay(null);
                      }
                    }}
                  />
                  {canOutpaint && (() => {
                    const committed = docStatesRef.current[docStateIdxRef.current];
                    if (!committed) return null;
                    const srcW = committed.canvas?.width ?? committed.width;
                    const srcH = committed.canvas?.height ?? committed.height;
                    const baseBorders: OutpaintBorders = {
                      left: expandLeft,
                      right: expandRight,
                      top: expandTop,
                      bottom: expandBottom
                    };
                    const activeBorders = outpaintDraftBorders ?? baseBorders;
                    const box = computeOutpaintOverlayBox(baseBorders, activeBorders, srcW, srcH, outpaintDragMode);
                    const interactive = !spaceDown && !eyedropperTarget && !busy;
                    const canMoveSource = interactive && hasOutpaintPadding(activeBorders);
                    const totalW = srcW + activeBorders.left + activeBorders.right;
                    const totalH = srcH + activeBorders.top + activeBorders.bottom;
                    const edgeHandles: readonly OutpaintHandle[] = ["n", "s", "e", "w"];
                    const allHandles: readonly OutpaintHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
                    return (
                      <div
                        className={`outpaint-overlay${interactive ? "" : " passthrough"}${outpaintDragMode !== "idle" ? " is-dragging" : ""}`}
                        data-testid="outpaint-overlay"
                      >
                        <div
                          className={`outpaint-frame${outpaintClamped ? " is-clamped" : ""}`}
                          style={{
                            left: `${box.frame.leftPct}%`,
                            top: `${box.frame.topPct}%`,
                            width: `${box.frame.widthPct}%`,
                            height: `${box.frame.heightPct}%`
                          }}
                        >
                          {edgeHandles.map(handle => (
                            <div
                              key={`edge-${handle}`}
                              className={`outpaint-edge outpaint-edge-${handle}`}
                              data-outpaint-edge={handle}
                              style={{ cursor: cursorForOutpaintTarget(handle, outpaintDragMode === "resize") }}
                              onPointerDown={e => startOutpaintDrag(e, "resize", handle)}
                              onPointerMove={moveOutpaintDrag}
                              onPointerUp={endOutpaintDrag}
                              onPointerCancel={endOutpaintDrag}
                              onLostPointerCapture={endOutpaintDrag}
                            />
                          ))}
                          {allHandles.map(handle => (
                            <div
                              key={`handle-${handle}`}
                              className={`outpaint-handle outpaint-handle-${handle}`}
                              data-outpaint-handle={handle}
                              role="slider"
                              aria-label={`Resize outpaint ${handle} border`}
                              style={{ cursor: cursorForOutpaintTarget(handle, outpaintDragMode === "resize") }}
                              onPointerDown={e => startOutpaintDrag(e, "resize", handle)}
                              onPointerMove={moveOutpaintDrag}
                              onPointerUp={endOutpaintDrag}
                              onPointerCancel={endOutpaintDrag}
                              onLostPointerCapture={endOutpaintDrag}
                            >
                              <span className="outpaint-handle-knob" />
                            </div>
                          ))}
                          {outpaintDragMode !== "idle" && (
                            <div className={`outpaint-readout${outpaintClamped ? " is-clamped" : ""}`}>
                              {outpaintDragMode === "move"
                                ? `L ${activeBorders.left} · R ${activeBorders.right} · T ${activeBorders.top} · B ${activeBorders.bottom}`
                                : `${totalW.toLocaleString()} × ${totalH.toLocaleString()} px${outpaintClamped ? ` · Max ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP` : ""}`}
                            </div>
                          )}
                        </div>
                        <div
                          className={`outpaint-source-box${hasOutpaintPadding(activeBorders) ? " has-padding" : ""}${outpaintDragMode === "move" ? " is-moving" : ""}`}
                          data-testid="outpaint-source-box"
                          style={{
                            left: `${box.source.leftPct}%`,
                            top: `${box.source.topPct}%`,
                            width: `${box.source.widthPct}%`,
                            height: `${box.source.heightPct}%`,
                            pointerEvents: canMoveSource ? "auto" : "none",
                            cursor: canMoveSource ? cursorForOutpaintTarget("move", outpaintDragMode === "move") : "default"
                          }}
                          onPointerDown={e => startOutpaintDrag(e, "move")}
                          onPointerMove={moveOutpaintDrag}
                          onPointerUp={endOutpaintDrag}
                          onPointerCancel={endOutpaintDrag}
                          onLostPointerCapture={endOutpaintDrag}
                        />
                      </div>
                    );
                  })()}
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
                  {isEditSplitActive && (() => {
                    const dividerInteractive = !spaceDown && !isHandPan && !busy && !eyedropperTarget;
                    return (
                      <div className="edit-split-overlay" data-testid="edit-split-overlay">
                        <span className="compare-tag left">BEFORE</span>
                        <span className="compare-tag right">AFTER</span>
                        <div
                          className={`edit-split-divider${dividerInteractive ? "" : " passthrough"}`}
                          data-testid="edit-split-divider"
                          role="slider"
                          tabIndex={0}
                          aria-label="Before and after split position"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(editSplit)}
                          style={{ left: `${editSplit}%` }}
                          onPointerDown={e => {
                            if (e.button !== 0 || !dividerInteractive) return;
                            e.stopPropagation();
                            editSlidingRef.current = true;
                            e.currentTarget.setPointerCapture(e.pointerId);
                            updateEditSplit(e.clientX);
                          }}
                          onPointerMove={e => {
                            if (!editSlidingRef.current) return;
                            e.stopPropagation();
                            updateEditSplit(e.clientX);
                          }}
                          onPointerUp={e => {
                            if (!editSlidingRef.current) return;
                            e.stopPropagation();
                            editSlidingRef.current = false;
                          }}
                          onPointerCancel={() => { editSlidingRef.current = false; }}
                          onLostPointerCapture={() => { editSlidingRef.current = false; }}
                          onKeyDown={e => {
                            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                              e.preventDefault();
                              e.stopPropagation();
                              const step = e.shiftKey ? 10 : 2;
                              setEditSplit(v => Math.max(0, Math.min(100, v + (e.key === "ArrowRight" ? step : -step))));
                            }
                          }}
                        >
                          <div className="edit-split-line" aria-hidden="true" />
                          <div className="compare-handle" aria-hidden="true">⇄</div>
                        </div>
                      </div>
                    );
                  })()}
                  {isEditSideActive && <span className="compare-tag left">AFTER</span>}
                    </div>
                  </div>
                  {showResult && compareRevision > 0 && compareLayout === "slider" && (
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
                      <canvas
                        ref={compareBeforeCanvasRef}
                        className="result-image"
                        role="img"
                        aria-label="Original"
                        style={{ clipPath: holdingOriginal ? "none" : `inset(0 ${100 - split}% 0 0)` }}
                      />
                      <canvas
                        ref={compareAfterCanvasRef}
                        className="result-image compare-after"
                        role="img"
                        aria-label="Processed"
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
                      <span className="compare-tag left">
                        {holdingOriginal
                          ? "ORIGINAL"
                          : comparisonSource === "snapshot" && snapshotCompare
                          ? `BEFORE · ${snapshotCompare.beforeLabel}`
                          : "BEFORE"}
                      </span>
                      {!holdingOriginal && (
                        <span className="compare-tag right">
                          {comparisonSource === "snapshot" && snapshotCompare
                            ? `AFTER · ${snapshotCompare.afterLabel}`
                            : "AFTER"}
                        </span>
                      )}
                    </div>
                  )}
                  {showResult && compareRevision > 0 && compareLayout === "side" && (
                    <>
                      <div className="side-by-side" style={{ display: holdingOriginal ? "none" : undefined }}>
                        <div>
                          <canvas ref={sideBeforeCanvasRef} className="result-image" role="img" aria-label="Before" />
                          <span>
                            {comparisonSource === "snapshot" && snapshotCompare
                              ? `BEFORE · ${snapshotCompare.beforeLabel}`
                              : "BEFORE"}
                          </span>
                        </div>
                        <div>
                          <canvas ref={sideAfterCanvasRef} className="result-image" role="img" aria-label="After" />
                          <span>
                            {comparisonSource === "snapshot" && snapshotCompare
                              ? `AFTER · ${snapshotCompare.afterLabel}`
                              : "AFTER"}
                          </span>
                        </div>
                      </div>
                      {holdingOriginal && (
                        <div className="compare-box holding-original">
                          <canvas ref={holdingOriginalCanvasRef} className="result-image" role="img" aria-label="Original" />
                          <span className="compare-tag left">ORIGINAL</span>
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div
                  ref={brushCursorRef}
                  className={`brush-cursor-ring ${
                    (workspace === "cutout"
                      ? cutoutBrushMode === "remove"
                      : isLensBlurBrushActive
                        ? lensBlurTool === "erase"
                        : tool === "eraser")
                      ? "eraser"
                      : "brush"
                  }`}
                  aria-hidden="true"
                  style={{ display: "none" }}
                />
                {isLensBlurOverlayActive && (
                  <div
                    className="depth-legend-pill"
                    data-testid="depth-legend-pill"
                    aria-label="Depth overlay legend"
                  >
                    <span className="depth-legend-item">
                      <span className="depth-legend-dot near" aria-hidden="true" />
                      Near
                    </span>
                    <span className="depth-legend-item">
                      <span className="depth-legend-dot focus" aria-hidden="true" />
                      In Focus
                    </span>
                    <span className="depth-legend-item">
                      <span className="depth-legend-dot far" aria-hidden="true" />
                      Far
                    </span>
                  </div>
                )}
                {workspace === "restore" &&
                  fileName &&
                  !showResult &&
                  tool === "object" &&
                  busy && (
                  <div
                    className="segment-loading-pill"
                    role="status"
                    aria-live="polite"
                    onPointerDown={e => e.stopPropagation()}
                  >
                    <span className="segment-spinner" aria-hidden="true" />
                    <span className="segment-loading-text">
                      {progress !== null
                        ? `Preparing Object Select (${Math.round(progress * 100)}%)…`
                        : message || "Preparing object selection…"}
                    </span>
                    <button
                      type="button"
                      className="segment-pill-btn"
                      onClick={cancelInference}
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {workspace === "restore" &&
                  fileName &&
                  !showResult &&
                  tool === "object" &&
                  !busy &&
                  segmentPoints.length === 0 &&
                  !segmentPreviewPatch && (
                  <div
                    className="segment-hint-pill"
                    role="note"
                    onPointerDown={e => e.stopPropagation()}
                  >
                    Hover over any object to preview · Left-click to select, right-click to exclude
                  </div>
                )}
                {workspace === "restore" &&
                  fileName &&
                  !showResult &&
                  tool === "object" &&
                  (segmentPoints.length > 0 || Boolean(segmentPreviewPatch)) && (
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
                      + Include
                    </button>
                    <button
                      type="button"
                      className={`segment-pill-btn ${segmentPromptMode === "exclude" ? "active-exclude" : ""}`}
                      aria-pressed={segmentPromptMode === "exclude"}
                      onClick={() => setSegmentPromptMode("exclude")}
                      disabled={busy}
                    >
                      − Exclude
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
                      className="segment-pill-btn"
                      onClick={() => void applySegmentMask()}
                      disabled={busy || !segmentPreviewPatch}
                      title="Keep this object in the repair mask so you can select more areas"
                    >
                      + Add to mask
                    </button>
                    <button
                      type="button"
                      className="primary small-btn segment-apply-btn"
                      onClick={() => void restore()}
                      disabled={busy || !segmentPreviewPatch}
                      title="Apply object mask and remove immediately"
                    >
                      ✦ Restore
                    </button>
                  </div>
                )}
                {!fileName && (
                  <EmptyCanvasDropzone
                    samples={SAMPLE_IMAGES}
                    dragOver={stageDragOver}
                    disabled={busy || Boolean(loadingSampleId) || loadingUrl}
                    loadingSampleId={loadingSampleId}
                    loadingUrl={loadingUrl}
                    urlError={urlError}
                    onBrowse={() => {
                      if (!busy && !loadingSampleId && !loadingUrl) fileRef.current?.click();
                    }}
                    onSelectSample={handleOpenSample}
                    onOpenUrl={handleOpenImageUrl}
                    onClearUrlError={() => setUrlError(null)}
                  />
                )}
              </div>

              {showResult && comparisonSource === "snapshot" && snapshotCompare && (
                <div
                  className="snapshot-compare-pill"
                  role="region"
                  aria-label="Version comparison controls"
                >
                  <div className="snapshot-compare-seg">
                    <button
                      type="button"
                      className={compareLayout === "slider" ? "active" : ""}
                      aria-pressed={compareLayout === "slider"}
                      onClick={() => setCompareLayout("slider")}
                    >
                      Split
                    </button>
                    <button
                      type="button"
                      className={compareLayout === "side" ? "active" : ""}
                      aria-pressed={compareLayout === "side"}
                      onClick={() => setCompareLayout("side")}
                    >
                      Side by side
                    </button>
                  </div>
                  {snapshots.length >= 2 && (
                    <>
                      <span className="snapshot-compare-sep" aria-hidden="true" />
                      <label className="snapshot-compare-target">
                        <span className="sr-only">Compare right side against</span>
                        <select
                          aria-label="Compare against"
                          value={snapshotCompare.afterTarget}
                          onChange={e => {
                            const nextTarget = e.target.value;
                            void startSnapshotCompare(
                              snapshotCompare.beforeSnapshotId,
                              nextTarget === "current" ? "current" : nextTarget
                            );
                          }}
                        >
                          <option value="current">vs Current canvas</option>
                          {snapshots
                            .filter(s => s.id !== snapshotCompare.beforeSnapshotId)
                            .map(s => (
                              <option key={s.id} value={s.id}>
                                vs {s.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    </>
                  )}
                  <span className="snapshot-compare-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="snapshot-compare-restore-btn"
                    onClick={() => void handleRestoreSnapshot(snapshotCompare.beforeSnapshotId)}
                    disabled={busy}
                  >
                    Restore checkpoint
                  </button>
                  <span className="snapshot-compare-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="primary small-btn snapshot-compare-done-btn"
                    onClick={exitSnapshotCompare}
                  >
                    Done comparing
                  </button>
                </div>
              )}

              {showResult && comparisonSource !== "snapshot" && (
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
                      ? "Scroll to zoom toward cursor · Space + drag to pan · Esc to exit comparison"
                      : canPaintCutout
                        ? "Touch-up ready · [ / ] brush size · Ctrl+Z undo stroke · Space + drag to pan"
                        : workspace === "edit" && cropMode
                          ? (() => {
                              const guideKey = formatCharacterShortcutHint("O", singleKeyShortcutMode);
                              const swapKey = formatCharacterShortcutHint("X", singleKeyShortcutMode);
                              if (guideKey && swapKey) {
                                return `Scroll to zoom · Space + drag to pan · ${guideKey} cycle guide · ${swapKey} swap orientation`;
                              }
                              return `Scroll to zoom toward cursor · Space + drag to pan · ${primaryMod}+O toggle guide`;
                            })()
                          : "Scroll to zoom toward cursor · Space + drag to pan"}
                </span>
                <span className="canvas-foot-status">
                  {showResult
                    ? compareLayout === "slider"
                      ? "Drag divider to compare · Viewport preserved on commit"
                      : "Space + drag to pan both views · Viewport preserved on commit"
                    : workspace === "cutout" && cutoutActive && cutoutCanvasPresetId !== "original"
                      ? (() => {
                          const activeDims = getActiveCutoutCanvasDimensions();
                          const activePreset = CUTOUT_CANVAS_PRESETS.find(p => p.id === cutoutCanvasPresetId);
                          const label = activePreset ? activePreset.stageLabel : "Custom Canvas";
                          return `${label} · ${activeDims.w} × ${activeDims.h}`;
                        })()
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
                <div className="insp-scroll" tabIndex={0} role="region" aria-label="Restore inspector controls">
                <div className="insp-section">
                  <div className="insp-title">Tools</div>
                  <div className="tool-pills tool-grid-compact">
                    {RESTORE_TOOLS.map(meta => {
                      const keyHint = formatCharacterShortcutHint(TOOL_SHORTCUT_KEYS[meta.id], singleKeyShortcutMode);
                      const isModHint = singleKeyShortcutMode === "alt-shift" && Boolean(keyHint);
                      return (
                        <button
                          key={meta.id}
                          type="button"
                          className={`tool-btn tool-btn-compact ${tool === meta.id ? "active" : ""}`}
                          aria-label={meta.fullName}
                          aria-pressed={tool === meta.id}
                          onClick={() => {
                            if (meta.id !== "object" && (segmentPointsRef.current.length > 0 || segmentPreviewPatchRef.current || segmentHoverPreviewRef.current)) {
                              clearSegmentDraft();
                            }
                            if (meta.id !== "dustScratch" && (dustPreMaskRef.current || dustPreviewPatchRef.current)) {
                              clearDustDraft(true);
                            }
                            setTool(meta.id);
                            setPickingRetouchSource(false);
                            clearActiveSeed();
                            if (meta.id === "dustScratch") {
                              setDustScopeToMask(false);
                              scheduleDustPreview({
                                polarity: dustPolarity,
                                sensitivity: dustSensitivity,
                                maxSize: dustMaxSize,
                                scratchBoost: dustScratchBoost,
                                mode: selectionMode,
                                scopeToMask: false
                              });
                            }
                          }}
                          disabled={!fileName || busy || showResult}
                          title={`${meta.fullName}${keyHint ? ` (${keyHint})` : ""} — ${meta.hint}`}
                        >
                          <RestoreToolIcon tool={meta.id} />
                          <span className="tool-btn-compact-label">{meta.label}</span>
                          {keyHint && (
                            <kbd className={`tool-key-badge${isModHint ? " is-mod" : ""}`} aria-hidden="true">
                              {keyHint}
                            </kbd>
                          )}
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
                    {(() => {
                      const brushHint = formatCharacterShortcutHint("[ / ]", singleKeyShortcutMode);
                      return (
                        <label className="slider-field" title={brushHint ? `Brush size (${brushHint})` : "Brush size"}>
                          <span>
                            <span className="slider-label-text">
                              Brush size {brushHint && <kbd className="slider-key-hint" aria-hidden="true">{brushHint}</kbd>}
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
                      );
                    })()}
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
                ) : tool === "dodge" || tool === "burn" ? (
                  <div className="insp-section">
                    <div className="insp-title">{tool === "dodge" ? "Dodge Brush Options" : "Burn Brush Options"}</div>
                    {(() => {
                      const brushHint = formatCharacterShortcutHint("[ / ]", singleKeyShortcutMode);
                      const activeTonal = tonalSettings[tool];
                      return (
                        <label className="slider-field" title={brushHint ? `Brush size (${brushHint})` : "Brush size"}>
                          <span>
                            <span className="slider-label-text">
                              Brush size {brushHint && <kbd className="slider-key-hint" aria-hidden="true">{brushHint}</kbd>}
                            </span>
                            <b>{activeTonal.brush}px</b>
                          </span>
                          <input
                            aria-label="Tonal Brush size"
                            type="range"
                            min={4}
                            max={160}
                            value={activeTonal.brush}
                            onChange={e => {
                              const val = Number(e.target.value);
                              setTonalSettings(prev => ({ ...prev, [tool]: { ...prev[tool], brush: val } }));
                            }}
                            disabled={!fileName || busy || showResult}
                          />
                        </label>
                      );
                    })()}
                    <label className="slider-field">
                      <span>Hardness <b>{tonalSettings[tool].hardness}%</b></span>
                      <input
                        aria-label="Tonal Brush Hardness"
                        type="range"
                        min={0}
                        max={100}
                        value={tonalSettings[tool].hardness}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setTonalSettings(prev => ({ ...prev, [tool]: { ...prev[tool], hardness: val } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <label className="slider-field">
                      <span>Exposure <b>{tonalSettings[tool].exposure}%</b></span>
                      <input
                        aria-label="Tonal Brush Exposure"
                        type="range"
                        min={1}
                        max={100}
                        value={tonalSettings[tool].exposure}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setTonalSettings(prev => ({ ...prev, [tool]: { ...prev[tool], exposure: val } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <div className="insp-sub">
                      <div className="insp-subtitle">Range</div>
                      <div className="seg-toggle seg-toggle-3" role="group" aria-label="Tonal range">
                        {(
                          [
                            { id: "shadows", label: "Shadows" },
                            { id: "midtones", label: "Midtones" },
                            { id: "highlights", label: "Highlights" }
                          ] as const
                        ).map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            className={tonalSettings[tool].range === opt.id ? "active" : ""}
                            aria-pressed={tonalSettings[tool].range === opt.id}
                            onClick={() =>
                              setTonalSettings(prev => ({ ...prev, [tool]: { ...prev[tool], range: opt.id } }))
                            }
                            disabled={!fileName || busy || showResult}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="check-inline">
                      <input
                        type="checkbox"
                        checked={tonalSettings[tool].protectTones}
                        onChange={e => {
                          const checked = e.target.checked;
                          setTonalSettings(prev => ({ ...prev, [tool]: { ...prev[tool], protectTones: checked } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                      <span>Protect tones</span>
                    </label>
                  </div>
                ) : tool === "sponge" ? (
                  <div className="insp-section">
                    <div className="insp-title">Sponge Brush Options</div>
                    {(() => {
                      const brushHint = formatCharacterShortcutHint("[ / ]", singleKeyShortcutMode);
                      return (
                        <label className="slider-field" title={brushHint ? `Brush size (${brushHint})` : "Brush size"}>
                          <span>
                            <span className="slider-label-text">
                              Brush size {brushHint && <kbd className="slider-key-hint" aria-hidden="true">{brushHint}</kbd>}
                            </span>
                            <b>{tonalSettings.sponge.brush}px</b>
                          </span>
                          <input
                            aria-label="Sponge Brush size"
                            type="range"
                            min={4}
                            max={160}
                            value={tonalSettings.sponge.brush}
                            onChange={e => {
                              const val = Number(e.target.value);
                              setTonalSettings(prev => ({ ...prev, sponge: { ...prev.sponge, brush: val } }));
                            }}
                            disabled={!fileName || busy || showResult}
                          />
                        </label>
                      );
                    })()}
                    <label className="slider-field">
                      <span>Hardness <b>{tonalSettings.sponge.hardness}%</b></span>
                      <input
                        aria-label="Sponge Brush Hardness"
                        type="range"
                        min={0}
                        max={100}
                        value={tonalSettings.sponge.hardness}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setTonalSettings(prev => ({ ...prev, sponge: { ...prev.sponge, hardness: val } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <label className="slider-field">
                      <span>Flow <b>{tonalSettings.sponge.flow}%</b></span>
                      <input
                        aria-label="Sponge Brush Flow"
                        type="range"
                        min={1}
                        max={100}
                        value={tonalSettings.sponge.flow}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setTonalSettings(prev => ({ ...prev, sponge: { ...prev.sponge, flow: val } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <div className="insp-sub">
                      <div className="insp-subtitle">Mode</div>
                      <div className="seg-toggle" role="group" aria-label="Sponge mode">
                        <button
                          type="button"
                          className={tonalSettings.sponge.mode === "desaturate" ? "active" : ""}
                          aria-pressed={tonalSettings.sponge.mode === "desaturate"}
                          onClick={() =>
                            setTonalSettings(prev => ({ ...prev, sponge: { ...prev.sponge, mode: "desaturate" } }))
                          }
                          disabled={!fileName || busy || showResult}
                        >
                          Desaturate
                        </button>
                        <button
                          type="button"
                          className={tonalSettings.sponge.mode === "saturate" ? "active" : ""}
                          aria-pressed={tonalSettings.sponge.mode === "saturate"}
                          onClick={() =>
                            setTonalSettings(prev => ({ ...prev, sponge: { ...prev.sponge, mode: "saturate" } }))
                          }
                          disabled={!fileName || busy || showResult}
                        >
                          Saturate
                        </button>
                      </div>
                    </div>
                    <label className="check-inline">
                      <input
                        type="checkbox"
                        checked={tonalSettings.sponge.vibrance}
                        onChange={e => {
                          const checked = e.target.checked;
                          setTonalSettings(prev => ({ ...prev, sponge: { ...prev.sponge, vibrance: checked } }));
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                      <span>Vibrance</span>
                    </label>
                  </div>
                ) : tool === "object" ? (
                  <div className="insp-section">
                    <div className="insp-title">Object Select</div>
                    <div className="seg-toggle" role="group" aria-label="Object point mode">
                      <button
                        type="button"
                        className={segmentPromptMode === "include" ? "active" : ""}
                        onClick={() => setSegmentPromptMode("include")}
                        disabled={!fileName || busy || showResult}
                      >
                        + Include
                      </button>
                      <button
                        type="button"
                        className={segmentPromptMode === "exclude" ? "active" : ""}
                        onClick={() => setSegmentPromptMode("exclude")}
                        disabled={!fileName || busy || showResult}
                      >
                        − Exclude
                      </button>
                    </div>
                    {hasMask && (
                      <div className="seg-toggle" role="group" aria-label="Merge with existing repair mask">
                        <button
                          type="button"
                          className={selectionMode === "add" ? "active" : ""}
                          onClick={() => setSelectionMode("add")}
                          disabled={!fileName || busy || showResult}
                          title="Add object selection to existing repair mask"
                        >
                          Add to existing
                        </button>
                        <button
                          type="button"
                          className={selectionMode === "subtract" ? "active" : ""}
                          onClick={() => setSelectionMode("subtract")}
                          disabled={!fileName || busy || showResult}
                          title="Subtract object selection from existing repair mask"
                        >
                          Subtract from existing
                        </button>
                      </div>
                    )}
                    <p className="hint-text" style={{ margin: 0 }}>
                      {segmentEmbeddingCached
                        ? "Left-click object to include · Right-click to exclude · Click Apply mask when ready."
                        : "Click an object to select it with local AI · Right-click excludes areas."}
                    </p>
                  </div>
                ) : tool === "dustScratch" ? (
                  <div className="insp-section">
                    <div className="dust-options-head">
                      <div className="insp-title">Dust &amp; Scratches Options</div>
                      <span className="dust-region-count">
                        {dustScanning ? "Scanning…" : `${dustRegionCount} region${dustRegionCount === 1 ? "" : "s"}`}
                      </span>
                    </div>
                    <div className="dust-polarity-row">
                      <span className="dust-polarity-label">Polarity</span>
                      <div className="seg-toggle seg-toggle-3" role="group" aria-label="Defect polarity">
                        {(["both", "bright", "dark"] as DefectPolarity[]).map(pol => (
                          <button
                            key={pol}
                            type="button"
                            className={dustPolarity === pol ? "active" : ""}
                            onClick={() => {
                              setDustPolarity(pol);
                              scheduleDustPreview({
                                polarity: pol,
                                sensitivity: dustSensitivity,
                                maxSize: dustMaxSize,
                                scratchBoost: dustScratchBoost,
                                mode: selectionMode,
                                scopeToMask: dustScopeToMask
                              });
                            }}
                            disabled={!fileName || busy || showResult}
                          >
                            {pol === "both" ? "Both" : pol === "bright" ? "Bright" : "Dark"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <label className="slider-field">
                      <span>Sensitivity <b>{dustSensitivity}%</b></span>
                      <input
                        aria-label="Sensitivity"
                        type="range"
                        min={0}
                        max={100}
                        value={dustSensitivity}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setDustSensitivity(val);
                          scheduleDustPreview({
                            polarity: dustPolarity,
                            sensitivity: val,
                            maxSize: dustMaxSize,
                            scratchBoost: dustScratchBoost,
                            mode: selectionMode,
                            scopeToMask: dustScopeToMask
                          });
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <label className="slider-field">
                      <span>Max defect size <b>{dustMaxSize}px</b></span>
                      <input
                        aria-label="Max defect size"
                        type="range"
                        min={1}
                        max={16}
                        value={dustMaxSize}
                        onChange={e => {
                          const val = Number(e.target.value);
                          setDustMaxSize(val);
                          scheduleDustPreview({
                            polarity: dustPolarity,
                            sensitivity: dustSensitivity,
                            maxSize: val,
                            scratchBoost: dustScratchBoost,
                            mode: selectionMode,
                            scopeToMask: dustScopeToMask
                          });
                        }}
                        disabled={!fileName || busy || showResult}
                      />
                    </label>
                    <div className="dust-boost-row">
                      <label className="check-inline">
                        <input
                          type="checkbox"
                          checked={dustScratchBoost}
                          onChange={e => {
                            const checked = e.target.checked;
                            setDustScratchBoost(checked);
                            scheduleDustPreview({
                              polarity: dustPolarity,
                              sensitivity: dustSensitivity,
                              maxSize: dustMaxSize,
                              scratchBoost: checked,
                              mode: selectionMode,
                              scopeToMask: dustScopeToMask
                            });
                          }}
                          disabled={!fileName || busy || showResult}
                        />
                        <span>Scratch boost</span>
                      </label>
                      <div className="seg-toggle" role="group" aria-label="Mask action">
                        <button
                          type="button"
                          className={selectionMode === "add" ? "active" : ""}
                          onClick={() => {
                            setSelectionMode("add");
                            scheduleDustPreview({
                              polarity: dustPolarity,
                              sensitivity: dustSensitivity,
                              maxSize: dustMaxSize,
                              scratchBoost: dustScratchBoost,
                              mode: "add",
                              scopeToMask: dustScopeToMask
                            });
                          }}
                          disabled={!fileName || busy || showResult}
                        >
                          Add
                        </button>
                        <button
                          type="button"
                          className={selectionMode === "subtract" ? "active" : ""}
                          onClick={() => {
                            setSelectionMode("subtract");
                            scheduleDustPreview({
                              polarity: dustPolarity,
                              sensitivity: dustSensitivity,
                              maxSize: dustMaxSize,
                              scratchBoost: dustScratchBoost,
                              mode: "subtract",
                              scopeToMask: dustScopeToMask
                            });
                          }}
                          disabled={!fileName || busy || showResult}
                        >
                          Subtract
                        </button>
                      </div>
                    </div>
                    {dustCanScopeToMask && (
                      <label className="check-inline">
                        <input
                          type="checkbox"
                          checked={dustScopeToMask}
                          onChange={e => {
                            const checked = e.target.checked;
                            setDustScopeToMask(checked);
                            scheduleDustPreview({
                              polarity: dustPolarity,
                              sensitivity: dustSensitivity,
                              maxSize: dustMaxSize,
                              scratchBoost: dustScratchBoost,
                              mode: selectionMode,
                              scopeToMask: checked
                            });
                          }}
                          disabled={!fileName || busy || showResult}
                        />
                        <span>Limit to active region</span>
                      </label>
                    )}
                    <div className="dust-actions-row">
                      <button
                        type="button"
                        className="subtle small-btn"
                        onClick={resetDustPreview}
                        disabled={!fileName || busy || showResult}
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        className="primary small-btn"
                        onClick={applyDustPreviewMask}
                        disabled={!fileName || busy || showResult || !dustHasPreview}
                      >
                        Apply to mask
                      </button>
                    </div>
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
                    {(() => {
                      const brushHint = formatCharacterShortcutHint("[ / ]", singleKeyShortcutMode);
                      return (
                        <label className="slider-field" title={brushHint ? `Brush size (${brushHint})` : "Brush size"}>
                          <span>
                            <span className="slider-label-text">
                              Brush size {brushHint && <kbd className="slider-key-hint" aria-hidden="true">{brushHint}</kbd>}
                            </span>
                            <b>{brush}px</b>
                          </span>
                          <input type="range" min="4" max="160" value={brush} onChange={e => setBrush(Number(e.target.value))} disabled={!fileName || busy || showResult} />
                        </label>
                      );
                    })()}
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

                {!isRetouchEditorTool(tool) && (
                <>
                <div className="insp-section">
                  <label className="slider-field">
                    <span>Edge feather <b>{featherPx}px</b></span>
                    <input type="range" min="0" max="16" value={featherPx} onChange={e => setFeatherPx(Number(e.target.value))} disabled={busy} />
                  </label>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Mask</div>
                  <div className="row-inputs">
                    <button className="subtle small-btn" onClick={clearMask} disabled={!fileName || !hasMask || busy || showResult}>Clear mask</button>
                    <button className="subtle small-btn" onClick={() => setShowMask(v => !v)} disabled={!fileName || !hasMask || showResult}>{showMask ? "Hide mask" : "Show mask"}</button>
                  </div>
                  <button type="button" className="link-btn" onClick={() => setShowMaskMore(v => !v)}>
                    {showMaskMore ? "▾ Hide refine & extra mask tools" : "▸ Refine, Invert & Save/Load mask"}
                  </button>
                  {showMaskMore && (
                    <>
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
                  <div className="row-inputs">
                      <button className="subtle small-btn" onClick={invertMask} disabled={!fileName || !hasMask || busy || showResult}>Invert</button>
                      <button className="subtle small-btn" onClick={selectAllMask} disabled={!fileName || busy || showResult}>Select all</button>
                      <button className="subtle small-btn" onClick={saveMaskPng} disabled={!fileName || !hasMask || busy}>Save PNG</button>
                      <button className="subtle small-btn" onClick={() => maskFileRef.current?.click()} disabled={!fileName || busy || showResult}>Load PNG</button>
                      <HiddenFileInput
                        ref={maskFileRef}
                        accept="image/png,image/webp"
                        onChange={e => {
                          loadMaskPng(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </div>
                  </>
                  )}
                </div>
                </>
                )}
                </div>

                <InspectorActions>
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : isRetouchEditorTool(tool) ? (
                    <div className="retouch-footer-note">Strokes commit directly to Edit History</div>
                  ) : (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void restore()}
                        disabled={!fileName || (!hasMask && !(tool === "object" && Boolean(segmentPreviewPatch)))}
                      >
                        {showResult ? "Re-run Restore" : "✦ Restore selection"}
                      </button>
                    </>
                  )}
                </InspectorActions>
              </>
            )}

            {workspace === "edit" && (
              <>
                {showPinnedHistogram && (
                  <div className="insp-pinned-head">
                    <HistogramView data={histogram} />
                  </div>
                )}
                <div className="insp-scroll" ref={editInspScrollRef} tabIndex={0} role="region" aria-label="Edit inspector controls">
                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.crop = el; }}>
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
                            {(() => {
                              const swapHint = formatCharacterShortcutHint("X", singleKeyShortcutMode);
                              const guideHint = formatCharacterShortcutHint("O", singleKeyShortcutMode);
                              return (
                                <>
                                  <button
                                    type="button"
                                    className="subtle small-btn crop-swap-btn"
                                    onClick={handleSwapCropOrientation}
                                    disabled={!cropRect || busy || showResult}
                                    title={swapHint ? `Swap crop width and height (${swapHint})` : "Swap crop width and height"}
                                  >
                                    <span>⇄ Swap</span>
                                    {swapHint && (
                                      <kbd className="kbd-hint" aria-hidden="true">
                                        {swapHint}
                                      </kbd>
                                    )}
                                  </button>
                                  <label
                                    className={`crop-guide-control${busy ? " disabled" : ""}`}
                                    title={
                                      guideHint
                                        ? `Crop overlay guide (${guideHint} to cycle, ${primaryMod}+O to show/hide)`
                                        : `Crop overlay guide (${primaryMod}+O to show/hide)`
                                    }
                                  >
                                    <span className="crop-guide-label">Guide</span>
                                    <select
                                      className="crop-guide-select"
                                      aria-label="Crop overlay guide"
                                      value={cropOverlayGuide}
                                      onChange={e =>
                                        handleSelectCropOverlayGuide(e.target.value as CropOverlayGuide)
                                      }
                                      disabled={busy}
                                    >
                                      {CROP_OVERLAY_GUIDES.map(option => (
                                        <option key={option.id} value={option.id}>
                                          {option.label}
                                        </option>
                                      ))}
                                    </select>
                                    {guideHint && (
                                      <kbd className="kbd-hint" aria-hidden="true">
                                        {guideHint}
                                      </kbd>
                                    )}
                                  </label>
                                </>
                              );
                            })()}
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

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.resize = el; }}>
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

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.rotate = el; }}>
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "rotate"}
                    onClick={() => toggleEditSection("rotate")}
                  >
                    <span className="insp-title">
                      Rotate &amp; Perspective
                      {hasRotatePerspectiveDraft && <span className="edit-unsaved-dot" style={{ display: "inline-block", marginLeft: 6 }} aria-hidden="true" />}
                    </span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "rotate" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "rotate" && (
                    <div className="accordion-body">
                      <div className="geo-cardinal-grid">
                        <button type="button" className="subtle small-btn" onClick={() => applyRotate(90)} disabled={!fileName || busy}>90°</button>
                        <button type="button" className="subtle small-btn" onClick={() => applyRotate(180)} disabled={!fileName || busy}>180°</button>
                        <button type="button" className="subtle small-btn" onClick={() => applyRotate(270)} disabled={!fileName || busy}>270°</button>
                        <button type="button" className="subtle small-btn" onClick={() => applyFlip(true, false)} disabled={!fileName || busy}>Flip H</button>
                        <button type="button" className="subtle small-btn" onClick={() => applyFlip(false, true)} disabled={!fileName || busy}>Flip V</button>
                      </div>

                      <div className="slider-field">
                        <div className="geo-slider-head">
                          <label htmlFor="straighten-slider">Straighten</label>
                          <span className="geo-num-wrap">
                            <input
                              id="straighten-number"
                              aria-label="Straighten degrees"
                              type="text"
                              inputMode="decimal"
                              className="geo-num-input"
                              style={{ width: 58 }}
                              value={straightenDraft}
                              disabled={!fileName || busy}
                              onChange={e => {
                                const raw = e.target.value;
                                setStraightenDraft(raw);
                                const parsed = parseStraightenDraft(raw);
                                if (parsed !== null) {
                                  setStraightenDeg(parsed);
                                }
                              }}
                              onBlur={() => {
                                const committed = commitStraightenDraft(straightenDraft, straightenDeg);
                                setStraightenDeg(committed.value);
                                setStraightenDraft(committed.draft);
                              }}
                              onKeyDown={e => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  const committed = commitStraightenDraft(straightenDraft, straightenDeg);
                                  setStraightenDeg(committed.value);
                                  setStraightenDraft(committed.draft);
                                } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                                  e.preventDefault();
                                  const step = e.shiftKey ? 1 : 0.1;
                                  const delta = e.key === "ArrowUp" ? step : -step;
                                  const next = clampStraightenDeg(straightenDeg + delta);
                                  setStraightenDeg(next);
                                  setStraightenDraft(String(next));
                                }
                              }}
                            />
                            <span className="geo-num-unit">°</span>
                          </span>
                        </div>
                        <input
                          id="straighten-slider"
                          type="range"
                          min={-45}
                          max={45}
                          step={0.1}
                          value={straightenDeg}
                          disabled={!fileName || busy}
                          onChange={e => {
                            const next = clampStraightenDeg(parseFloat(e.target.value));
                            setStraightenDeg(next);
                            setStraightenDraft(String(next));
                          }}
                        />
                        <button
                          type="button"
                          className={`geo-toggle-btn ${horizonMode ? "active" : ""}`}
                          aria-pressed={horizonMode}
                          disabled={!fileName || busy}
                          onClick={toggleHorizonMode}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M2 12h20" />
                            <path d="M6 9v6" />
                            <path d="M12 8v8" />
                            <path d="M18 9v6" />
                          </svg>
                          <span>Horizon Line</span>
                        </button>
                      </div>

                      <EdgeFillControl
                        ariaLabel="Edge Fill mode"
                        value={edgeFill}
                        disabled={!fileName || busy}
                        showAiFillHint={hasGeometryDraft}
                        onChange={setEdgeFill}
                      />

                      <div className="geo-subgroup">
                        <span className="geo-subgroup-title">Perspective</span>
                        <label className="slider-field">
                          <span>
                            Vertical Keystone
                            <b>{formatSignedValue(verticalKeystone)}</b>
                          </span>
                          <input
                            id="v-keystone-slider"
                            type="range"
                            min={-45}
                            max={45}
                            step={1}
                            value={verticalKeystone}
                            disabled={!fileName || busy}
                            onChange={e => setVerticalKeystone(Number(e.target.value))}
                          />
                        </label>
                        <label className="slider-field">
                          <span>
                            Horizontal Keystone
                            <b>{formatSignedValue(horizontalKeystone)}</b>
                          </span>
                          <input
                            id="h-keystone-slider"
                            type="range"
                            min={-45}
                            max={45}
                            step={1}
                            value={horizontalKeystone}
                            disabled={!fileName || busy}
                            onChange={e => setHorizontalKeystone(Number(e.target.value))}
                          />
                        </label>
                        <button
                          type="button"
                          className={`geo-toggle-btn ${dewarpEnabled ? "active" : ""}`}
                          aria-pressed={dewarpEnabled}
                          disabled={!fileName || busy}
                          onClick={toggleDewarpMode}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M5 4l14 3-2 13-14-2z" />
                            <circle cx="5" cy="4" r="1.5" fill="currentColor" />
                            <circle cx="19" cy="7" r="1.5" fill="currentColor" />
                            <circle cx="17" cy="20" r="1.5" fill="currentColor" />
                            <circle cx="3" cy="18" r="1.5" fill="currentColor" />
                          </svg>
                          <span>4-Corner Dewarp</span>
                        </button>
                        <GeometryErrorAlert error={geometryError} />
                      </div>

                      <div className="geo-action-bar">
                        <GeometryBeforeButton
                          active={geometryShowBefore}
                          disabled={!fileName || busy || !hasGeometryDraft}
                          onShowBeforeChange={setGeometryShowBefore}
                        />
                        <div className="geo-action-right">
                          <button
                            type="button"
                            className="subtle small-btn"
                            disabled={!fileName || busy || (!hasGeometryDraft && !dewarpEnabled && !horizonMode)}
                            onClick={() => resetGeometryDraft(false)}
                          >
                            Reset
                          </button>
                          <GeometryApplyButton
                            disabled={!fileName || busy || !hasGeometryDraft || Boolean(geometryError)}
                            onApply={() => { void applyGeometry(); }}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.lens = el; }}>
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "lens"}
                    onClick={() => toggleEditSection("lens")}
                  >
                    <span className="insp-title">
                      Lens Correction
                      {hasLensDraft && <span className="edit-unsaved-dot" style={{ display: "inline-block", marginLeft: 6 }} aria-hidden="true" />}
                    </span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "lens" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "lens" && (
                    <div className="accordion-body">
                      <div className="lens-grid-toggle-row">
                        <button
                          type="button"
                          className={`geo-toggle-btn lens-grid-toggle ${lensShowGrid ? "active" : ""}`}
                          aria-pressed={lensShowGrid}
                          disabled={!fileName || busy}
                          onClick={() => setLensShowGrid(prev => !prev)}
                        >
                          Show Grid
                        </button>
                      </div>

                      <label className="slider-field">
                        <span title="Double-click to reset" onDoubleClick={() => setLensDistortion(0)}>
                          Distortion
                          <b className={lensDistortion !== 0 ? "changed" : ""}>{formatSignedValue(lensDistortion)}</b>
                        </span>
                        <input
                          id="lens-distortion-slider"
                          type="range"
                          min={-100}
                          max={100}
                          step={1}
                          value={lensDistortion}
                          disabled={!fileName || busy}
                          title="Double-click to reset"
                          onChange={e => setLensDistortion(Number(e.target.value))}
                          onDoubleClick={() => setLensDistortion(0)}
                        />
                      </label>

                      <label className="slider-field">
                        <span title="Double-click to reset" onDoubleClick={() => setLensEdgeCurvature(0)}>
                          Edge Curvature
                          <b className={lensEdgeCurvature !== 0 ? "changed" : ""}>{formatSignedValue(lensEdgeCurvature)}</b>
                        </span>
                        <input
                          id="lens-curvature-slider"
                          type="range"
                          min={-100}
                          max={100}
                          step={1}
                          value={lensEdgeCurvature}
                          disabled={!fileName || busy}
                          title="Double-click to reset"
                          onChange={e => setLensEdgeCurvature(Number(e.target.value))}
                          onDoubleClick={() => setLensEdgeCurvature(0)}
                        />
                      </label>

                      <label className="slider-field">
                        <span title="Double-click to reset" onDoubleClick={() => setLensCaRedCyan(0)}>
                          Red / Cyan
                          <b className={lensCaRedCyan !== 0 ? "changed" : ""}>{formatSignedValue(lensCaRedCyan)}</b>
                        </span>
                        <input
                          id="lens-ca-red-cyan-slider"
                          type="range"
                          min={-100}
                          max={100}
                          step={1}
                          value={lensCaRedCyan}
                          disabled={!fileName || busy}
                          title="Double-click to reset"
                          onChange={e => setLensCaRedCyan(Number(e.target.value))}
                          onDoubleClick={() => setLensCaRedCyan(0)}
                        />
                      </label>

                      <label className="slider-field">
                        <span title="Double-click to reset" onDoubleClick={() => setLensCaBlueYellow(0)}>
                          Blue / Yellow
                          <b className={lensCaBlueYellow !== 0 ? "changed" : ""}>{formatSignedValue(lensCaBlueYellow)}</b>
                        </span>
                        <input
                          id="lens-ca-blue-yellow-slider"
                          type="range"
                          min={-100}
                          max={100}
                          step={1}
                          value={lensCaBlueYellow}
                          disabled={!fileName || busy}
                          title="Double-click to reset"
                          onChange={e => setLensCaBlueYellow(Number(e.target.value))}
                          onDoubleClick={() => setLensCaBlueYellow(0)}
                        />
                      </label>

                      <label className="slider-field">
                        <span title="Double-click to reset" onDoubleClick={() => setLensVignette(0)}>
                          Optical Vignette
                          <b className={lensVignette !== 0 ? "changed" : ""}>{formatSignedValue(lensVignette)}</b>
                        </span>
                        <input
                          id="lens-vignette-slider"
                          type="range"
                          min={-100}
                          max={100}
                          step={1}
                          value={lensVignette}
                          disabled={!fileName || busy}
                          title="Double-click to reset"
                          onChange={e => setLensVignette(Number(e.target.value))}
                          onDoubleClick={() => setLensVignette(0)}
                        />
                      </label>

                      <EdgeFillControl
                        ariaLabel="Lens Edge Fill mode"
                        value={edgeFill}
                        disabled={!fileName || busy}
                        showAiFillHint={hasGeometryDraft}
                        onChange={setEdgeFill}
                      />

                      <GeometryErrorAlert error={geometryError} />

                      <div className="geo-action-bar">
                        <div className="geo-action-left">
                          <GeometryBeforeButton
                            active={geometryShowBefore}
                            disabled={!fileName || busy || !hasGeometryDraft}
                            onShowBeforeChange={setGeometryShowBefore}
                          />
                          <button
                            type="button"
                            className="subtle small-btn"
                            disabled={!fileName || busy || !hasLensDraft}
                            onClick={resetLensDraft}
                          >
                            Reset
                          </button>
                        </div>
                        <GeometryApplyButton
                          disabled={!fileName || busy || !hasGeometryDraft || Boolean(geometryError)}
                          onApply={() => { void applyGeometry(); }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.color = el; }}>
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
                              exitEditBeforeMode();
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
                          {confirmDeletePresetId === matchedCustomPreset.id ? (
                            <div className="batch-confirm-group">
                              <button
                                type="button"
                                className="confirm-danger-btn"
                                onClick={() => {
                                  setConfirmDeletePresetId(null);
                                  handleDeleteCustomPreset(matchedCustomPreset.id);
                                }}
                              >
                                Confirm delete
                              </button>
                              <button
                                type="button"
                                className="batch-text-btn"
                                onClick={() => setConfirmDeletePresetId(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="row-inputs">
                              <button
                                type="button"
                                className="link-btn"
                                onClick={() => {
                                  setConfirmDeletePresetId(null);
                                  setPresetEditorMode("rename");
                                  setPresetNameDraft(matchedCustomPreset.name);
                                }}
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                className="link-btn danger-link"
                                onClick={() => setConfirmDeletePresetId(matchedCustomPreset.id)}
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="preset-transfer-row">
                        <HiddenFileInput
                          ref={presetBundleInputRef}
                          accept=".json,application/json"
                          aria-label="Import color preset JSON bundle"
                          onChange={e => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (file) {
                              void handleImportColorPresetBundle(file);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="subtle small-btn"
                          onClick={() => presetBundleInputRef.current?.click()}
                          title="Import custom color presets and embedded 3D LUTs from a JSON bundle"
                        >
                          Import Presets
                        </button>
                        <button
                          type="button"
                          className="subtle small-btn"
                          onClick={() => { void handleExportColorPresetBundle(); }}
                          title="Export custom color presets (and referenced 3D LUTs) as a portable JSON bundle"
                        >
                          Export Presets
                        </button>
                      </div>

                      {presetTransferError && (
                        <div className="lut-error-banner" role="alert">
                          {presetTransferError}
                        </div>
                      )}

                      <div className="color-tab-bar" role="tablist" aria-label="Color & Tone sub-tools">
                        {(
                          [
                            { id: "basic", label: "Basic" },
                            { id: "levels", label: "Levels" },
                            { id: "curves", label: "Curves" },
                            { id: "hsl", label: "HSL" },
                            { id: "lut", label: "LUT" }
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
                          <div className="row-inputs">
                            <label className="check-pill"><input type="checkbox" checked={adj.grayscale} onChange={e => setAdj(a => ({ ...a, grayscale: e.target.checked }))} />Grayscale</label>
                          </div>

                          <div className="local-mask-card" aria-label="Local Mask controls">
                            <div className="local-mask-header">
                              <span className="tone-group-label">Local Mask</span>
                              <div className="local-mask-header-actions">
                                <button
                                  type="button"
                                  className={`local-mask-btn ${editMaskShowOverlay ? "active" : ""}`}
                                  aria-pressed={editMaskShowOverlay}
                                  disabled={!fileName || busy || showResult}
                                  onClick={() => {
                                    setEditMaskShowOverlay(prev => {
                                      const next = !prev;
                                      editMaskShowOverlayRef.current = next;
                                      return next;
                                    });
                                  }}
                                >
                                  Overlay
                                </button>
                                <button
                                  type="button"
                                  className="local-mask-btn"
                                  disabled={!fileName || busy || (!hasEditMask && !editLinearGradient && !editRadialGradient)}
                                  onClick={clearEditMask}
                                >
                                  Clear
                                </button>
                              </div>
                            </div>

                            <div className="seg-toggle seg-toggle-4" role="group" aria-label="Local mask tool">
                              {(
                                [
                                  { id: "brush", label: "Brush" },
                                  { id: "eraser", label: "Eraser" },
                                  { id: "linear", label: "Linear" },
                                  { id: "radial", label: "Radial" }
                                ] as const
                              ).map(item => (
                                <button
                                  key={item.id}
                                  type="button"
                                  className={editMaskTool === item.id ? "active" : ""}
                                  aria-pressed={editMaskTool === item.id}
                                  disabled={!fileName || busy || showResult}
                                  onClick={() => {
                                    if (cropMode) cancelCrop();
                                    setEditMaskTool(prev => (prev === item.id ? null : item.id));
                                  }}
                                >
                                  {item.label}
                                </button>
                              ))}
                            </div>

                            {(editMaskTool === "brush" || editMaskTool === "eraser") && (
                              <>
                                <label className="slider-field">
                                  <span>
                                    Brush Size <b>{editMaskBrushSize} px</b>
                                  </span>
                                  <input
                                    type="range"
                                    min={4}
                                    max={200}
                                    value={editMaskBrushSize}
                                    disabled={!fileName || busy}
                                    onChange={e => setEditMaskBrushSize(Number(e.target.value))}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>
                                    Flow <b className={editMaskFlow < 100 ? "changed" : ""}>{editMaskFlow}%</b>
                                  </span>
                                  <input
                                    type="range"
                                    min={1}
                                    max={100}
                                    value={editMaskFlow}
                                    disabled={!fileName || busy}
                                    onChange={e => {
                                      const next = Number(e.target.value);
                                      setEditMaskFlow(Number.isFinite(next) ? Math.max(1, Math.min(100, Math.round(next))) : 100);
                                    }}
                                  />
                                </label>
                              </>
                            )}

                            <label className="slider-field">
                              <span>
                                Feather <b className={editMaskFeather > 0 ? "changed" : ""}>{editMaskFeather} px</b>
                              </span>
                              <input
                                type="range"
                                min={0}
                                max={100}
                                value={editMaskFeather}
                                disabled={!fileName || busy}
                                onChange={e => handleEditMaskFeatherChange(Number(e.target.value))}
                                onPointerUp={commitEditMaskFeather}
                                onKeyUp={commitEditMaskFeather}
                                onBlur={commitEditMaskFeather}
                              />
                            </label>

                            {editMaskTool === "radial" && (() => {
                              const rawDeg = editRadialGradient?.rotationDeg ?? 0;
                              const roundedDeg = Math.round(rawDeg);
                              const displayDeg = Object.is(roundedDeg, -0) ? 0 : roundedDeg;
                              const isRotated = Math.abs(rawDeg) >= 0.01;
                              return (
                                <div className="local-mask-angle-row" aria-label="Radial mask rotation angle">
                                  <span className="local-mask-angle-label">Angle</span>
                                  <span className={`local-mask-angle-value ${isRotated ? "changed" : ""}`}>
                                    {displayDeg}&deg;
                                  </span>
                                  <button
                                    type="button"
                                    className="local-mask-btn local-mask-angle-reset"
                                    disabled={!fileName || busy || !editRadialGradient || !isRotated}
                                    onClick={resetEditRadialRotation}
                                  >
                                    Reset
                                  </button>
                                </div>
                              );
                            })()}

                            <div className="local-mask-actions">
                              <button
                                type="button"
                                className="local-mask-btn"
                                disabled={!fileName || busy || !hasEditMask}
                                onClick={invertEditMask}
                              >
                                Invert
                              </button>
                              <button
                                type="button"
                                className="local-mask-btn"
                                disabled={!fileName || busy || !hasMask}
                                title={hasMask ? "Copy Restore mask into Edit (changes stay isolated)" : "No Restore mask to copy"}
                                onClick={copyRestoreMaskToEdit}
                              >
                                Copy Restore
                              </button>
                              <button
                                type="button"
                                className="local-mask-icon-btn"
                                title="Undo local mask edit"
                                aria-label="Undo local mask edit"
                                disabled={!fileName || busy || !editMaskCanUndo}
                                onClick={undoEditMask}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M9 14 4 9l5-5" />
                                  <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                className="local-mask-icon-btn"
                                title="Redo local mask edit"
                                aria-label="Redo local mask edit"
                                disabled={!fileName || busy || !editMaskCanRedo}
                                onClick={redoEditMask}
                              >
                                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="m15 14 5-5-5-5" />
                                  <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
                                </svg>
                              </button>
                            </div>
                          </div>

                          <div className="tone-group">
                            <div className="tone-group-label">Tone Recovery</div>
                            <div className="adj-sliders-col">
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("shadows")}>Shadows <b className={adj.shadows !== 0 ? "changed" : ""}>{formatSignedValue(adj.shadows)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.shadows} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, shadows: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("shadows")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("highlights")}>Highlights <b className={adj.highlights !== 0 ? "changed" : ""}>{formatSignedValue(adj.highlights)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.highlights} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, highlights: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("highlights")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("whites")}>Whites <b className={adj.whites !== 0 ? "changed" : ""}>{formatSignedValue(adj.whites)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.whites} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, whites: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("whites")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("blacks")}>Blacks <b className={adj.blacks !== 0 ? "changed" : ""}>{formatSignedValue(adj.blacks)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.blacks} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, blacks: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("blacks")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("vibrance")}>Vibrance <b className={adj.vibrance !== 0 ? "changed" : ""}>{formatSignedValue(adj.vibrance)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.vibrance} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, vibrance: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("vibrance")} />
                              </label>
                            </div>
                          </div>

                          <div className={`tone-group tone-group-presence ${adj.clarity !== 0 || adj.dehaze !== 0 ? "is-active" : ""}`}>
                            <div className="tone-group-head">
                              <div className="tone-group-label">Presence</div>
                              {(adj.clarity !== 0 || adj.dehaze !== 0) && (
                                <span className="tone-group-badge">Active</span>
                              )}
                            </div>
                            <div className="adj-sliders-col">
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("clarity")}>Clarity <b className={adj.clarity !== 0 ? "changed" : ""}>{formatSignedValue(adj.clarity)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.clarity} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, clarity: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("clarity")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("dehaze")}>Dehaze <b className={adj.dehaze !== 0 ? "changed" : ""}>{formatSignedValue(adj.dehaze)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.dehaze} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, dehaze: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("dehaze")} />
                              </label>
                            </div>
                          </div>

                          <div className="tone-group">
                            <div className="adj-sliders-col">
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("brightness")}>Brightness <b className={adj.brightness !== 0 ? "changed" : ""}>{formatSignedValue(adj.brightness)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.brightness} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, brightness: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("brightness")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("contrast")}>Contrast <b className={adj.contrast !== 0 ? "changed" : ""}>{formatSignedValue(adj.contrast)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.contrast} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, contrast: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("contrast")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("saturation")}>Saturation <b className={adj.saturation !== 0 ? "changed" : ""}>{formatSignedValue(adj.saturation)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.saturation} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, saturation: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("saturation")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("exposure")}>Exposure <b className={adj.exposure !== 0 ? "changed" : ""}>{formatSignedValue(adj.exposure)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.exposure} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, exposure: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("exposure")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("temperature")}>Temp <b className={adj.temperature !== 0 ? "changed" : ""}>{formatSignedValue(adj.temperature)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.temperature} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, temperature: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("temperature")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("tint")}>Tint <b className={adj.tint !== 0 ? "changed" : ""}>{formatSignedValue(adj.tint)}</b></span>
                                <input type="range" min={-100} max={100} value={adj.tint} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, tint: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("tint")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("vignette")}>Vignette <b className={adj.vignette !== 0 ? "changed" : ""}>{formatSignedValue(adj.vignette)}%</b></span>
                                <input type="range" min={-100} max={100} value={adj.vignette} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, vignette: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("vignette")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("blur")}>Blur <b className={adj.blur !== 0 ? "changed" : ""}>{adj.blur}px</b></span>
                                <input type="range" min={0} max={20} value={adj.blur} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, blur: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("blur")} />
                              </label>
                              <label className="slider-field">
                                <span title="Double-click to reset" onDoubleClick={() => resetAdjSlider("pixelate")}>Pixelate <b className={adj.pixelate > 1 ? "changed" : ""}>{adj.pixelate}px</b></span>
                                <input type="range" min={1} max={40} value={adj.pixelate} title="Double-click to reset" onChange={e => setAdj(a => ({ ...a, pixelate: Number(e.target.value) }))} onDoubleClick={() => resetAdjSlider("pixelate")} />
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
                            exitEditBeforeMode();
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
                            exitEditBeforeMode();
                          }}
                        />
                      )}

                      {colorTab === "hsl" && (
                        <HslPanel
                          hsl={adj.hsl}
                          onHslChange={hsl => {
                            setAdj(a => ({ ...a, hsl }));
                            exitEditBeforeMode();
                          }}
                        />
                      )}

                      {colorTab === "lut" && (() => {
                        const activeLutRef = adj.lut;
                        const activeLutRecord = activeLutRef
                          ? lutLibrary.find(item => item.id === activeLutRef.id) ?? null
                          : null;
                        const isMissingLut = Boolean(activeLutRef?.id && !activeLutRecord);
                        return (
                          <div
                            className={`lut-panel ${lutDragOver ? "drag-over" : ""}`}
                            onDragOver={e => {
                              e.preventDefault();
                              setLutDragOver(true);
                            }}
                            onDragLeave={() => setLutDragOver(false)}
                            onDrop={e => {
                              e.preventDefault();
                              setLutDragOver(false);
                              const file = e.dataTransfer.files?.[0];
                              if (file) {
                                void handleImportLutFile(file, { target: "edit" });
                              }
                            }}
                          >
                            <HiddenFileInput
                              ref={lutFileInputRef}
                              accept=".cube"
                              aria-label="Import .cube 3D LUT file"
                              onChange={e => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (file) {
                                  void handleImportLutFile(file, { target: "edit" });
                                }
                              }}
                            />
                            <HiddenFileInput
                              ref={lutReattachInputRef}
                              accept=".cube"
                              aria-label="Re-attach missing .cube 3D LUT file"
                              onChange={e => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (file && activeLutRef?.id) {
                                  void handleImportLutFile(file, {
                                    targetId: activeLutRef.id,
                                    target: "edit"
                                  });
                                }
                              }}
                            />

                            <div className="tone-group-label">Saved LUTs</div>
                            <div className="lut-select-row">
                              <select
                                aria-label="Saved 3D LUTs"
                                value={activeLutRecord ? activeLutRecord.id : ""}
                                onChange={e => {
                                  const nextId = e.target.value;
                                  setLutError(null);
                                  if (!nextId) {
                                    setAdj(prev => {
                                      const next = { ...prev };
                                      delete next.lut;
                                      return next;
                                    });
                                    return;
                                  }
                                  const chosen = lutLibrary.find(item => item.id === nextId);
                                  if (chosen) {
                                    setAdj(prev => ({
                                      ...prev,
                                      lut: {
                                        id: chosen.id,
                                        name: chosen.name,
                                        contentHash: chosen.contentHash,
                                        intensity: prev.lut ? prev.lut.intensity : 100
                                      }
                                    }));
                                    exitEditBeforeMode();
                                  }
                                }}
                              >
                                <option value="">
                                  {lutLibrary.length === 0 ? "None (import a .cube LUT)" : "None"}
                                </option>
                                {lutLibrary.map(item => (
                                  <option key={item.id} value={item.id}>
                                    {item.name} ({item.size}³)
                                  </option>
                                ))}
                              </select>
                              {activeLutRecord && (
                                <button
                                  type="button"
                                  className="subtle small-btn danger-link"
                                  onClick={() => { void handleDeleteLutFromLibrary(activeLutRecord.id); }}
                                  title={`Delete "${activeLutRecord.name}" from saved LUT library`}
                                >
                                  Delete
                                </button>
                              )}
                            </div>

                            {isMissingLut && activeLutRef && (
                              <div className="lut-warning-badge" role="status">
                                <span>Missing LUT: {activeLutRef.name}</span>
                                <button
                                  type="button"
                                  className="link-btn"
                                  onClick={() => lutReattachInputRef.current?.click()}
                                >
                                  Re-attach .cube
                                </button>
                              </div>
                            )}

                            <button
                              type="button"
                              className="subtle small-btn lut-import-btn"
                              onClick={() => lutFileInputRef.current?.click()}
                            >
                              Import .cube LUT
                            </button>

                            {lutError && (
                              <div className="lut-error-banner" role="alert">
                                {lutError}
                              </div>
                            )}

                            <label className="slider-field">
                              <span>
                                Intensity{" "}
                                <b className={activeLutRef && activeLutRef.intensity > 0 ? "changed" : ""}>
                                  {activeLutRef ? `${activeLutRef.intensity}%` : "0%"}
                                </b>
                              </span>
                              <input
                                type="range"
                                aria-label="LUT Intensity"
                                min={0}
                                max={100}
                                value={activeLutRef ? activeLutRef.intensity : 0}
                                disabled={!activeLutRef}
                                onChange={e => {
                                  const nextVal = Number(e.target.value);
                                  setAdj(prev =>
                                    prev.lut
                                      ? { ...prev, lut: { ...prev.lut, intensity: nextVal } }
                                      : prev
                                  );
                                  exitEditBeforeMode();
                                }}
                              />
                            </label>

                            <div className="lut-actions-row">
                              <button
                                type="button"
                                className="subtle small-btn"
                                disabled={!activeLutRef}
                                onClick={() => {
                                  setAdj(prev => {
                                    const next = { ...prev };
                                    delete next.lut;
                                    return next;
                                  });
                                }}
                              >
                                Clear LUT
                              </button>
                              <button
                                type="button"
                                className="primary small-btn"
                                onClick={handleExportCubeLut}
                                title="Bake current Color & Tone grade into a 33×33×33 .cube 3D LUT file"
                              >
                                Export .cube
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.text = el; }}>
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

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.overlay = el; }}>
                  <button
                    type="button"
                    className="accordion-trigger"
                    aria-expanded={activeEditSection === "overlay"}
                    onClick={() => toggleEditSection("overlay")}
                  >
                    <span className="insp-title">
                      Image Overlay{overlayItems.length > 0 ? ` (${overlayItems.length})` : ""}
                    </span>
                    <span className="accordion-chevron" aria-hidden="true">{activeEditSection === "overlay" ? "▾" : "▸"}</span>
                  </button>
                  {activeEditSection === "overlay" && (() => {
                    const selectedOverlay = overlayItems.find(i => i.id === overlaySelectedId) ?? null;
                    return (
                      <div className="accordion-body">
                        <HiddenFileInput
                          ref={overlayFileInputRef}
                          multiple
                          accept="image/png,image/jpeg,image/webp"
                          aria-label="Import foreground overlay image"
                          onChange={e => {
                            if (e.target.files && e.target.files.length > 0) {
                              void addOverlayFiles(e.target.files);
                            }
                            e.target.value = "";
                          }}
                        />
                        <div className="row-inputs overlay-import-row">
                          <button
                            type="button"
                            className="primary small-btn"
                            onClick={() => overlayFileInputRef.current?.click()}
                            disabled={!fileName || busy || showResult || overlayApplying}
                          >
                            + Add Image
                          </button>
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={() => void handlePasteOverlayImage()}
                            disabled={!fileName || busy || showResult || overlayApplying}
                            title={`Paste foreground image from clipboard (${primaryMod}+V)`}
                          >
                            Paste
                          </button>
                        </div>

                        {overlayItems.length > 0 ? (
                          <div className="overlay-layer-list" role="list" aria-label="Staged image overlays">
                            {[...overlayItems].reverse().map((item, revIdx) => {
                              const actualIdx = overlayItems.length - 1 - revIdx;
                              const thumb = overlayAssetsRef.current.get(item.id)?.thumbUrl;
                              const isSelected = item.id === overlaySelectedId;
                              return (
                                <AccessibleSelectableRow
                                  key={item.id}
                                  selected={isSelected}
                                  onSelect={() => selectOverlayItem(item)}
                                  selectTitle={`Select overlay ${item.name}`}
                                  className="overlay-layer-row"
                                  selectButtonClassName="overlay-layer-select"
                                  actionsClassName="overlay-layer-actions"
                                  actions={
                                    <>
                                      <button
                                        type="button"
                                        className="subtle icon-btn"
                                        title="Bring forward"
                                        aria-label={`Bring ${item.name} forward`}
                                        disabled={actualIdx >= overlayItems.length - 1}
                                        onClick={() => moveOverlayZOrder(item.id, "up")}
                                      >
                                        ↑
                                      </button>
                                      <button
                                        type="button"
                                        className="subtle icon-btn"
                                        title="Send backward"
                                        aria-label={`Send ${item.name} backward`}
                                        disabled={actualIdx <= 0}
                                        onClick={() => moveOverlayZOrder(item.id, "down")}
                                      >
                                        ↓
                                      </button>
                                      <button
                                        type="button"
                                        className="subtle icon-btn"
                                        title={`Remove ${item.name}`}
                                        aria-label={`Remove ${item.name}`}
                                        onClick={() => removeOverlayItem(item.id)}
                                      >
                                        ×
                                      </button>
                                    </>
                                  }
                                >
                                  {thumb && (
                                    <img src={thumb} alt="" className="overlay-layer-thumb" aria-hidden="true" />
                                  )}
                                  <span className="overlay-layer-name" title={item.name}>
                                    {item.name}
                                  </span>
                                </AccessibleSelectableRow>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="hint-text">
                            Import a PNG, WebP, or JPEG logo or paste from clipboard to position directly on the canvas.
                          </p>
                        )}

                        {selectedOverlay && (() => {
                          const { width: canvasW, height: canvasH } = getOverlayCanvasDimensions();
                          const bounds = getOverlayBounds(selectedOverlay, canvasW, canvasH);
                          const scalePct = getOverlayScalePercent(selectedOverlay);
                          const scaleRange = getOverlayScaleRange(selectedOverlay, canvasW, canvasH);
                          const clampedScale = Math.max(scaleRange.min, Math.min(scaleRange.max, scalePct));
                          return (
                            <>
                              <div className="adj-sliders-col">
                                <label className="slider-field">
                                  <span>Position X <b ref={el => { overlaySliderDomRefs.current.xLabel = el; }}>{Math.round(selectedOverlay.x)} px</b></span>
                                  <input
                                    key={`overlay-x-${selectedOverlay.id}`}
                                    ref={el => { overlaySliderDomRefs.current.xInput = el; }}
                                    type="range"
                                    min={bounds.minX}
                                    max={bounds.maxX}
                                    defaultValue={Math.round(selectedOverlay.x)}
                                    onChange={e => {
                                      const nextX = Number(e.target.value);
                                      transformSelectedOverlay(
                                        (item, cw, ch) => setOverlayPosition(item, nextX, item.y, cw, ch),
                                        updated => `Moved ${updated.name} to X ${Math.round(updated.x)} px, Y ${Math.round(updated.y)} px.`,
                                        false
                                      );
                                    }}
                                    onPointerUp={commitPendingOverlaySlider}
                                    onPointerCancel={commitPendingOverlaySlider}
                                    onKeyUp={commitPendingOverlaySlider}
                                    onBlur={commitPendingOverlaySlider}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>Position Y <b ref={el => { overlaySliderDomRefs.current.yLabel = el; }}>{Math.round(selectedOverlay.y)} px</b></span>
                                  <input
                                    key={`overlay-y-${selectedOverlay.id}`}
                                    ref={el => { overlaySliderDomRefs.current.yInput = el; }}
                                    type="range"
                                    min={bounds.minY}
                                    max={bounds.maxY}
                                    defaultValue={Math.round(selectedOverlay.y)}
                                    onChange={e => {
                                      const nextY = Number(e.target.value);
                                      transformSelectedOverlay(
                                        (item, cw, ch) => setOverlayPosition(item, item.x, nextY, cw, ch),
                                        updated => `Moved ${updated.name} to X ${Math.round(updated.x)} px, Y ${Math.round(updated.y)} px.`,
                                        false
                                      );
                                    }}
                                    onPointerUp={commitPendingOverlaySlider}
                                    onPointerCancel={commitPendingOverlaySlider}
                                    onKeyUp={commitPendingOverlaySlider}
                                    onBlur={commitPendingOverlaySlider}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>Scale <b ref={el => { overlaySliderDomRefs.current.scaleLabel = el; }}>{scalePct}%</b></span>
                                  <input
                                    key={`overlay-scale-${selectedOverlay.id}`}
                                    ref={el => { overlaySliderDomRefs.current.scaleInput = el; }}
                                    type="range"
                                    min={scaleRange.min}
                                    max={scaleRange.max}
                                    defaultValue={clampedScale}
                                    onChange={e => {
                                      const nextScale = Number(e.target.value);
                                      transformSelectedOverlay(
                                        (item, cw, ch) => scaleOverlayItem(item, nextScale, cw, ch),
                                        updated => `Scaled ${updated.name} to ${getOverlayScalePercent(updated)}%.`,
                                        false
                                      );
                                    }}
                                    onPointerUp={commitPendingOverlaySlider}
                                    onPointerCancel={commitPendingOverlaySlider}
                                    onKeyUp={commitPendingOverlaySlider}
                                    onBlur={commitPendingOverlaySlider}
                                  />
                                </label>
                              </div>

                              <div className="row-inputs overlay-quick-actions">
                                <button
                                  type="button"
                                  className="subtle small-btn"
                                  onClick={() =>
                                    transformSelectedOverlay(
                                      (item, cw, ch) => centerOverlayItem(item, cw, ch),
                                      updated => `Centered ${updated.name} at X ${Math.round(updated.x)} px, Y ${Math.round(updated.y)} px.`
                                    )
                                  }
                                >
                                  Center
                                </button>
                                <button
                                  type="button"
                                  className="subtle small-btn"
                                  onClick={() =>
                                    transformSelectedOverlay(
                                      (item, cw, ch) => resetOverlaySize(item, cw, ch),
                                      updated => `Reset ${updated.name} size to ${getOverlayScalePercent(updated)}%.`
                                    )
                                  }
                                >
                                  Reset Size
                                </button>
                              </div>

                              <div className="adj-sliders-col">
                                <label className="slider-field">
                                  <span>Opacity <b ref={el => { overlaySliderDomRefs.current.opacityLabel = el; }}>{Math.round(selectedOverlay.opacity)}%</b></span>
                                  <input
                                    key={`overlay-opacity-${selectedOverlay.id}`}
                                    ref={el => { overlaySliderDomRefs.current.opacityInput = el; }}
                                    type="range"
                                    min={0}
                                    max={100}
                                    defaultValue={Math.round(selectedOverlay.opacity)}
                                    onChange={e => updateSelectedOverlay({ opacity: Number(e.target.value) }, false)}
                                    onPointerUp={commitPendingOverlaySlider}
                                    onPointerCancel={commitPendingOverlaySlider}
                                    onKeyUp={commitPendingOverlaySlider}
                                    onBlur={commitPendingOverlaySlider}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>Rotation <b ref={el => { overlaySliderDomRefs.current.rotationLabel = el; }}>{Math.round(selectedOverlay.rotationDeg)}°</b></span>
                                  <input
                                    key={`overlay-rotation-${selectedOverlay.id}`}
                                    ref={el => { overlaySliderDomRefs.current.rotationInput = el; }}
                                    type="range"
                                    min={-180}
                                    max={180}
                                    defaultValue={Math.round(selectedOverlay.rotationDeg)}
                                    onChange={e => updateSelectedOverlay({ rotationDeg: Number(e.target.value) }, false)}
                                    onPointerUp={commitPendingOverlaySlider}
                                    onPointerCancel={commitPendingOverlaySlider}
                                    onKeyUp={commitPendingOverlaySlider}
                                    onBlur={commitPendingOverlaySlider}
                                  />
                                </label>
                              </div>

                              <div className="row-inputs overlay-blend-row">
                                <label className="engine-select overlay-blend-field">
                                  Blend mode
                                  <select
                                    value={selectedOverlay.blendMode}
                                    onChange={e => updateSelectedOverlay({ blendMode: e.target.value as OverlayBlendMode })}
                                  >
                                    {OVERLAY_BLEND_MODES.map(m => (
                                      <option key={m.id} value={m.id}>{m.label}</option>
                                    ))}
                                  </select>
                                </label>
                                <button
                                  type="button"
                                  className={`subtle small-btn${selectedOverlay.flipH ? " active" : ""}`}
                                  aria-pressed={selectedOverlay.flipH}
                                  onClick={() => updateSelectedOverlay({ flipH: !selectedOverlay.flipH })}
                                >
                                  Flip H
                                </button>
                                <button
                                  type="button"
                                  className={`subtle small-btn${selectedOverlay.flipV ? " active" : ""}`}
                                  aria-pressed={selectedOverlay.flipV}
                                  onClick={() => updateSelectedOverlay({ flipV: !selectedOverlay.flipV })}
                                >
                                  Flip V
                                </button>
                              </div>
                            </>
                          );
                        })()}

                        <div role="status" aria-live="polite" aria-atomic="true">
                          <SrOnly>{overlayAnnouncement}</SrOnly>
                        </div>

                        <div className="row-inputs">
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={undoOverlayStage}
                            disabled={!overlayCanUndo || busy || overlayApplying}
                            title={`Undo overlay change (${primaryMod}+Z)`}
                          >
                            Undo
                          </button>
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={redoOverlayStage}
                            disabled={!overlayCanRedo || busy || overlayApplying}
                            title={`Redo overlay change (${primaryMod}+Y)`}
                          >
                            Redo
                          </button>
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={deleteSelectedOverlay}
                            disabled={!overlaySelectedId || busy || overlayApplying}
                            title="Delete selected overlay (Delete / Backspace)"
                          >
                            Delete
                          </button>
                        </div>

                        {overlayItems.length > 0 && (
                          <p className="hint-text" style={{ margin: 0 }}>
                            Arrows nudge 1px (Shift: 10px) · Shift+rotate snaps 15° · Del removes
                          </p>
                        )}

                        <div className="row-inputs overlay-footer-row">
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={cancelOverlayStage}
                            disabled={overlayItems.length === 0 || overlayApplying}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="primary small-btn"
                            onClick={() => void applyOverlays()}
                            disabled={overlayItems.length === 0 || overlayApplying || busy}
                          >
                            {overlayApplying ? "Applying…" : "Apply Overlay"}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.frame = el; }}>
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

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.annotate = el; }}>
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
                      <p className="hint-text" style={{ margin: 0 }}>
                        Hold Shift while dragging to snap lines/arrows to 15° or lock boxes/ellipses to 1:1.
                      </p>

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
                              annotateItemsRef.current = next;
                              setAnnotateItems(next);
                              annotateSliderDirtyRef.current = true;
                            }
                          }}
                          onPointerUp={commitPendingAnnotateSlider}
                          onPointerCancel={commitPendingAnnotateSlider}
                          onKeyUp={commitPendingAnnotateSlider}
                          onBlur={commitPendingAnnotateSlider}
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
                              annotateItemsRef.current = next;
                              setAnnotateItems(next);
                              annotateSliderDirtyRef.current = true;
                            }
                          }}
                          onPointerUp={commitPendingAnnotateSlider}
                          onPointerCancel={commitPendingAnnotateSlider}
                          onKeyUp={commitPendingAnnotateSlider}
                          onBlur={commitPendingAnnotateSlider}
                        />
                      </label>

                      <div className="row-inputs">
                        <button type="button" className="subtle small-btn" onClick={undoAnnotateStage} disabled={!annotateCanUndo || busy}>Undo</button>
                        <button type="button" className="subtle small-btn" onClick={redoAnnotateStage} disabled={!annotateCanRedo || busy}>Redo</button>
                        <button type="button" className="subtle small-btn" onClick={deleteSelectedAnnotation} disabled={!annotateSelectedId || busy}>Delete</button>
                      </div>

                      <div className="edit-split-actions">
                        <button type="button" className="subtle small-btn" onClick={resetAnnotateStage} disabled={annotateItems.length === 0 || busy}>Cancel</button>
                        <button type="button" className="primary small-btn" onClick={applyAnnotations} disabled={annotateItems.length === 0 || busy}>Apply</button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="insp-section accordion-card" ref={el => { editSectionCardRefs.current.redact = el; }}>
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
                      <p className="hint-text" style={{ margin: 0 }}>
                        Hold Shift while dragging to lock Box or Ellipse regions to 1:1.
                      </p>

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
                  <InspectorActions className="edit-insp-actions">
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
                          selectEditCompareMode("off");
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
                  </InspectorActions>
                )}
              </>
            )}

            {workspace === "expand" && (() => {
              const activeBorders: OutpaintBorders = outpaintDraftBorders ?? {
                left: expandLeft,
                right: expandRight,
                top: expandTop,
                bottom: expandBottom
              };
              const activeOutpaintAnchor = inferOutpaintAnchor(activeBorders, { x: anchorX, y: anchorY });
              const hasAnyExpand = hasOutpaintPadding(activeBorders);
              return (
              <>
                <div className="insp-scroll insp-scroll--outpaint" tabIndex={0} role="region" aria-label="Outpaint inspector controls">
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
                  <div className="outpaint-border-grid">
                    <label>Left<input type="number" min={0} max={2048} value={activeBorders.left} disabled={!fileName || busy} onChange={e => updateOutpaintBorderInput("left", Number(e.target.value))} /></label>
                    <label>Right<input type="number" min={0} max={2048} value={activeBorders.right} disabled={!fileName || busy} onChange={e => updateOutpaintBorderInput("right", Number(e.target.value))} /></label>
                    <label>Top<input type="number" min={0} max={2048} value={activeBorders.top} disabled={!fileName || busy} onChange={e => updateOutpaintBorderInput("top", Number(e.target.value))} /></label>
                    <label>Bottom<input type="number" min={0} max={2048} value={activeBorders.bottom} disabled={!fileName || busy} onChange={e => updateOutpaintBorderInput("bottom", Number(e.target.value))} /></label>
                  </div>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Anchor & Context Fill</div>
                  <div className="row-inputs">
                    <div className="anchor-grid">
                      {[0, 1, 2].map(ay => [0, 1, 2].map(ax => {
                        const isActiveAnchor = activeOutpaintAnchor !== null && activeOutpaintAnchor.x === ax && activeOutpaintAnchor.y === ay;
                        return (
                        <button
                          key={`${ax}-${ay}`}
                          className={`anchor-cell ${isActiveAnchor ? "active" : ""}`}
                          aria-pressed={isActiveAnchor}
                          onClick={() => {
                            const nx = ax as 0 | 1 | 2;
                            const ny = ay as 0 | 1 | 2;
                            setAnchorX(nx);
                            setAnchorY(ny);
                            const addW = expandLeft + expandRight;
                            const addH = expandTop + expandBottom;
                            const { left: l, right: r, top: t, bottom: b } = distributeOutpaintByAnchor(addW, addH, nx, ny);
                            setExpandLeft(l); setExpandRight(r); setExpandTop(t); setExpandBottom(b);
                            previewOutpaint(l, r, t, b);
                          }}
                          title={`Anchor (${ax},${ay})`}
                        />
                        );
                      }))}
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
                  <small className="hint-text">Preview stays clean transparent; context fill is applied during AI outpaint generation.</small>
                </div>
                </div>

                <InspectorActions>
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void restore()}
                        disabled={!fileName || !hasAnyExpand}
                      >
                        {showResult ? "Re-run Outpaint" : "✦ Generate Outpaint"}
                      </button>
                    </>
                  )}
                </InspectorActions>
              </>
              );
            })()}

            {workspace === "enhance" && (
              <>
                <div className="insp-scroll" tabIndex={0} role="region" aria-label="Enhance inspector controls">
                <div className="insp-section">
                  <div className="face-picker-mode-head">
                    <div className="insp-title">Enhancement Mode</div>
                    {enhanceMode === "face_restore" && faceDetectCompleted && (
                      <button
                        type="button"
                        className="subtle small-btn face-detect-trigger"
                        onClick={() => void detectFaces()}
                        disabled={!fileName || busy}
                        title="Run fast local YuNet face detection (~0.2 MB) without loading CodeFormer"
                      >
                        Re-detect
                      </button>
                    )}
                    {enhanceMode === "lens_blur" && depthMapReady && (
                      <button
                        type="button"
                        className="subtle small-btn face-detect-trigger"
                        onClick={() => void estimateDepth()}
                        disabled={!fileName || busy}
                        title="Re-run local depth estimation on the committed image"
                      >
                        Re-estimate
                      </button>
                    )}
                  </div>
                  <select className="full-select" aria-label="Enhancement Mode" value={enhanceMode} onChange={e => setEnhanceMode(e.target.value as EnhanceMode)} disabled={busy}>
                    {ENHANCE_MODE_ORDER.map(mode => (
                      <option key={mode} value={mode}>
                        {getEnhanceModeLabel(mode)}
                      </option>
                    ))}
                  </select>
                  <small className="hint-text">{getEnhanceModeDescription(enhanceMode)}</small>
                  {enhanceMode === "face_restore" && (
                    <small className="hint-text">
                      {faceDetectCompleted
                        ? "Click a face box on the canvas to toggle, or select a chip below to tune."
                        : "Detect faces first (~0.2 MB YuNet) to preview, toggle, and tune faces before loading CodeFormer."}
                    </small>
                  )}
                  {(enhanceMode === "span2x" || enhanceMode === "span4x") && (
                    <div className="insp-sub">
                      {upscalePlan ? (
                        <>
                          <div className="upscale-preview-card" data-testid="upscale-size-preview">
                            <div className="upscale-preview-row">
                              <span className="upscale-preview-label">Output</span>
                              <strong className="upscale-preview-dims">
                                {upscalePlan.sourceWidth.toLocaleString()} × {upscalePlan.sourceHeight.toLocaleString()} → {upscalePlan.targetWidth.toLocaleString()} × {upscalePlan.targetHeight.toLocaleString()}
                              </strong>
                            </div>
                            <div className="upscale-preview-meta">
                              <span>
                                {upscalePlan.targetMegapixels.toFixed(1)} MP
                                {upscalePlan.needsDownscale ? ` (${upscalePlan.effectiveScale.toFixed(2)}×)` : ` (${upscalePlan.scale}×)`}
                              </span>
                              {upscalePlan.needsDownscale && (
                                <span>Model {upscalePlan.modelOutMegapixels.toFixed(1)} MP</span>
                              )}
                            </div>
                          </div>

                          <label className={`check-pill ${!fileName || busy ? "disabled" : ""}`}>
                            <input
                              type="checkbox"
                              checked={upscaleCustomEnabled}
                              disabled={!fileName || busy}
                              onChange={e => {
                                const checked = e.target.checked;
                                setUpscaleCustomEnabled(checked);
                                if (checked) {
                                  const parsed = parseCustomUpscaleWidth(upscaleCustomWidthDraft);
                                  if (parsed === null || parsed > upscalePlan.modelOutWidth || parsed < 1) {
                                    setUpscaleCustomWidthDraft(String(upscalePlan.modelOutWidth));
                                  }
                                }
                              }}
                            />
                            Custom output width
                          </label>

                          {upscaleCustomEnabled && (
                            <div className="upscale-custom-row">
                              <label className="upscale-width-field">
                                <span>Width (px)</span>
                                <input
                                  type="number"
                                  min={1}
                                  max={upscalePlan.modelOutWidth}
                                  step={1}
                                  value={upscaleCustomWidthDraft}
                                  disabled={!fileName || busy}
                                  aria-label="Custom output width (px)"
                                  onChange={e => setUpscaleCustomWidthDraft(e.target.value)}
                                  onBlur={() => setUpscaleCustomWidthDraft(String(upscalePlan.targetWidth))}
                                />
                              </label>
                              <div className="upscale-locked-meta">
                                <span>Height: <b>{upscalePlan.targetHeight.toLocaleString()} px</b></span>
                                <span>Max: {upscalePlan.modelOutWidth.toLocaleString()} px</span>
                              </div>
                            </div>
                          )}

                          {upscalePlan.exceedsLimit && (
                            <div className="upscale-limit-warning" role="alert">
                              <div className="upscale-limit-warning-title">
                                Exceeds {(MAX_OUTPUT_PIXELS / 1_000_000).toFixed(0)} MP memory guard
                              </div>
                              <p className="upscale-limit-warning-body">
                                {upscalePlan.scale}× native output ({upscalePlan.modelOutWidth.toLocaleString()} × {upscalePlan.modelOutHeight.toLocaleString()} · {upscalePlan.modelOutMegapixels.toFixed(1)} MP) exceeds the {(MAX_OUTPUT_PIXELS / 1_000_000).toFixed(0)} MP limit.
                                {upscalePlan.canFallbackTo2x
                                  ? " Switch to 2× or crop the image first."
                                  : " Crop the image first to reduce its dimensions."}
                              </p>
                              {upscalePlan.canFallbackTo2x && (
                                <button
                                  type="button"
                                  className="subtle small-btn upscale-fallback-btn"
                                  onClick={() => setEnhanceMode("span2x")}
                                  disabled={busy}
                                >
                                  Switch to 2× ({(upscalePlan.sourceWidth * 2).toLocaleString()} × {(upscalePlan.sourceHeight * 2).toLocaleString()})
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      ) : (
                        <small className="hint-text">Load an image to preview output dimensions.</small>
                      )}
                    </div>
                  )}
                  {enhanceMode === "lens_blur" && (
                    <div className="insp-sub">
                      {!depthMapReady ? (
                        <small className="hint-text">
                          Estimate scene depth locally (~26 MB) to unlock click-to-focus lens blur and bokeh controls.
                        </small>
                      ) : (
                        <>
                          <label className="slider-field">
                            <span>Aperture Blur <b>{lensBlurAperture}%</b></span>
                            <input
                              type="range"
                              aria-label="Aperture Blur"
                              min={0}
                              max={100}
                              value={lensBlurAperture}
                              disabled={busy}
                              onChange={e => setLensBlurAperture(Number(e.target.value))}
                            />
                          </label>
                          <label className="slider-field">
                            <span>Focus Depth <b>{lensBlurFocusDepth}%</b></span>
                            <input
                              type="range"
                              aria-label="Focus Depth"
                              min={0}
                              max={100}
                              value={lensBlurFocusDepth}
                              disabled={busy}
                              onChange={e => setLensBlurFocusDepth(Number(e.target.value))}
                            />
                          </label>
                          <label className="slider-field">
                            <span>Focus Range <b>{lensBlurFocusRange}%</b></span>
                            <input
                              type="range"
                              aria-label="Focus Range"
                              min={0}
                              max={100}
                              value={lensBlurFocusRange}
                              disabled={busy}
                              onChange={e => setLensBlurFocusRange(Number(e.target.value))}
                            />
                          </label>
                          <label className="slider-field">
                            <span>Bokeh Boost <b>{lensBlurBokehBoost}%</b></span>
                            <input
                              type="range"
                              aria-label="Bokeh Boost"
                              min={0}
                              max={100}
                              value={lensBlurBokehBoost}
                              disabled={busy}
                              onChange={e => setLensBlurBokehBoost(Number(e.target.value))}
                            />
                          </label>
                          <div className="face-picker-mode-head">
                            <span className="lens-blur-section-title">Lens Controls</span>
                            <button
                              type="button"
                              className="subtle small-btn"
                              onClick={handleResetLensBlur}
                              disabled={!fileName || busy}
                              title="Reset Lens Blur sliders and focus point without clearing the cached depth map"
                            >
                              Reset
                            </button>
                          </div>
                          <div className="lens-blur-toggle-row">
                            <div className="lens-blur-toggle-copy">
                              <span className="lens-blur-toggle-title">Visualize Depth</span>
                              <span className="lens-blur-toggle-sub">Preview depth map overlay</span>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-label="Visualize Depth"
                              aria-checked={lensBlurShowDepthMap}
                              className={`lens-blur-switch ${lensBlurShowDepthMap ? "on" : ""}`}
                              disabled={!fileName || busy}
                              onClick={() => setLensBlurShowDepthMap(v => !v)}
                            >
                              <span className="lens-blur-switch-thumb" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="lens-blur-refine" data-testid="lens-blur-refine">
                            <span className="lens-blur-section-title">Refine</span>
                            <div
                              className="lens-blur-segmented"
                              role="group"
                              aria-label="Lens Blur refinement tools"
                            >
                              {(
                                [
                                  { id: "rack", label: "Rack Focus" },
                                  { id: "focus", label: "Focus" },
                                  { id: "blur", label: "Blur" },
                                  { id: "erase", label: "Erase" }
                                ] as const
                              ).map(opt => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  aria-pressed={lensBlurTool === opt.id}
                                  className={`lens-blur-seg-btn ${lensBlurTool === opt.id ? "active" : ""}`}
                                  disabled={busy}
                                  onClick={() => setLensBlurTool(opt.id)}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                            {lensBlurTool === "rack" ? (
                              <small className="hint-text">Click anywhere on the canvas to rack focus</small>
                            ) : (
                              <>
                                <label className="slider-field">
                                  <span>Amount <b>{lensBlurBrushAmount}%</b></span>
                                  <input
                                    type="range"
                                    aria-label="Brush Amount"
                                    min={0}
                                    max={100}
                                    value={lensBlurBrushAmount}
                                    disabled={busy}
                                    onChange={e => setLensBlurBrushAmount(Number(e.target.value))}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>Size <b>{lensBlurBrushSize} px</b></span>
                                  <input
                                    type="range"
                                    aria-label="Brush Size"
                                    min={4}
                                    max={200}
                                    value={lensBlurBrushSize}
                                    disabled={busy}
                                    onChange={e => setLensBlurBrushSize(Number(e.target.value))}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>Feather <b>{lensBlurBrushFeather}%</b></span>
                                  <input
                                    type="range"
                                    aria-label="Brush Feather"
                                    min={0}
                                    max={100}
                                    value={lensBlurBrushFeather}
                                    disabled={busy}
                                    onChange={e => setLensBlurBrushFeather(Number(e.target.value))}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>Flow <b>{lensBlurBrushFlow}%</b></span>
                                  <input
                                    type="range"
                                    aria-label="Brush Flow"
                                    min={1}
                                    max={100}
                                    value={lensBlurBrushFlow}
                                    disabled={busy}
                                    onChange={e => setLensBlurBrushFlow(Number(e.target.value))}
                                  />
                                </label>
                                <div className="lens-blur-toggle-row compact">
                                  <span className="lens-blur-toggle-title">Auto Mask</span>
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-label="Auto Mask"
                                    aria-checked={lensBlurAutoMask}
                                    className={`lens-blur-switch ${lensBlurAutoMask ? "on" : ""}`}
                                    disabled={busy}
                                    onClick={() => setLensBlurAutoMask(v => !v)}
                                  >
                                    <span className="lens-blur-switch-thumb" aria-hidden="true" />
                                  </button>
                                </div>
                                <button
                                  type="button"
                                  className="lens-blur-clear-btn"
                                  disabled={busy || !lensBlurHasRefinements}
                                  onClick={clearLensBlurRefinements}
                                >
                                  Clear Refinements
                                </button>
                              </>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  {(enhanceMode === "sharpen" || enhanceMode === "sharpen_grain" || enhanceMode === "colorize" || enhanceMode === "denoise" || enhanceMode === "face_restore") && (
                    <div className="insp-sub">
                      {(enhanceMode === "sharpen" || enhanceMode === "sharpen_grain") && (
                        <>
                          <label className="slider-field"><span>Strength <b>{detailAmount}%</b></span><input type="range" min={0} max={100} value={detailAmount} onChange={e => setDetailAmount(Number(e.target.value))} /></label>
                          {enhanceMode === "sharpen_grain" && (
                            <label className="slider-field"><span>Grain <b>{grainAmount}%</b></span><input type="range" min={0} max={100} value={grainAmount} onChange={e => setGrainAmount(Number(e.target.value))} /></label>
                          )}
                        </>
                      )}
                      {enhanceMode === "colorize" && (
                        <>
                          <label className="slider-field"><span>Saturation <b>{colorizeSaturation}%</b></span><input type="range" aria-label="Saturation" min={0} max={150} value={colorizeSaturation} onChange={e => setColorizeSaturation(Number(e.target.value))} /></label>
                          <label className="slider-field"><span>Blend <b>{colorizeBlend}%</b></span><input type="range" aria-label="Blend" min={0} max={100} value={colorizeBlend} onChange={e => setColorizeBlend(Number(e.target.value))} /></label>
                        </>
                      )}
                      {enhanceMode === "denoise" && (
                        <label className="slider-field"><span>Blend <b>{denoiseBlend}%</b></span><input type="range" min={0} max={100} value={denoiseBlend} onChange={e => setDenoiseBlend(Number(e.target.value))} /></label>
                      )}
                      {enhanceMode === "face_restore" && (
                        <>
                          {faceDetectCompleted && detectedFaces.length === 0 && (
                            <div className="face-picker-empty-notice" role="status">
                              No faces detected in this image. CodeFormer (~180 MB) was not loaded.
                            </div>
                          )}

                          {detectedFaces.length > 0 && (
                            <div className="face-picker-block">
                              <div className="face-picker-header">
                                <span className="face-picker-count">
                                  Detected faces ({activeFaceRestoreItems.length} of {detectedFaces.length} selected)
                                </span>
                                <div className="face-picker-bulk-actions">
                                  <button
                                    type="button"
                                    className="link-btn"
                                    onClick={selectAllDetectedFaces}
                                    disabled={busy}
                                  >
                                    Select all
                                  </button>
                                  <span className="face-picker-sep" aria-hidden="true">·</span>
                                  <button
                                    type="button"
                                    className="link-btn face-picker-clear-btn"
                                    onClick={clearDetectedFaceSelection}
                                    disabled={busy}
                                  >
                                    Clear
                                  </button>
                                </div>
                              </div>

                              <div className="face-chip-grid" role="list" aria-label="Detected faces">
                                {detectedFaces.map(item => {
                                  const isMaskExcluded = maskExcludedFaceIds.has(item.id);
                                  const isIncluded = item.selected && !isMaskExcluded;
                                  const isFocused = focusedFaceId === item.id;
                                  const hasOverride = item.fidelityOverride !== null || item.blendOverride !== null;
                                  const statusLabel = isMaskExcluded
                                    ? "Mask"
                                    : isFocused
                                      ? "Focus"
                                      : isIncluded
                                        ? "Incl."
                                        : "Skip";
                                  return (
                                    <div
                                      key={item.id}
                                      role="listitem"
                                      className={`face-chip ${isFocused ? "is-focused" : ""} ${!isIncluded ? "is-excluded" : ""} ${isMaskExcluded ? "is-masked-out" : ""}`}
                                    >
                                      <input
                                        type="checkbox"
                                        className="face-chip-check"
                                        aria-label={`Include Face ${item.id + 1}`}
                                        checked={isIncluded}
                                        disabled={busy || isMaskExcluded}
                                        onChange={() => toggleFaceSelected(item.id)}
                                      />
                                      <button
                                        type="button"
                                        className="face-chip-focus-btn"
                                        aria-label={`Focus Face ${item.id + 1} (${statusLabel})`}
                                        aria-pressed={isFocused}
                                        disabled={busy}
                                        onClick={() => setFocusedFaceId(item.id)}
                                      >
                                        <span className="face-chip-num">
                                          {item.id + 1}
                                          {hasOverride && <span className="face-chip-custom-dot" aria-hidden="true" />}
                                        </span>
                                        <span className="face-chip-status">{statusLabel}</span>
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {focusedFaceItem ? (() => {
                            const isFocusedFaceSkipped =
                              maskExcludedFaceIds.has(focusedFaceItem.id) || !focusedFaceItem.selected;
                            return (
                            <>
                              <div className="face-override-card">
                                <div className="face-override-head">
                                  <span className="face-override-title">
                                    Face {focusedFaceItem.id + 1} overrides
                                  </span>
                                  <button
                                    type="button"
                                    className="link-btn"
                                    onClick={resetFocusedFaceToGlobal}
                                    disabled={
                                      busy ||
                                      isFocusedFaceSkipped ||
                                      (focusedFaceItem.fidelityOverride === null &&
                                        focusedFaceItem.blendOverride === null)
                                    }
                                  >
                                    Reset to global
                                  </button>
                                </div>
                                {maskExcludedFaceIds.has(focusedFaceItem.id) ? (
                                  <small className="face-override-note">
                                    Outside painted mask — CodeFormer inference will be skipped.
                                  </small>
                                ) : !focusedFaceItem.selected ? (
                                  <small className="face-override-note">
                                    Excluded — re-enable this face to include it in restoration.
                                  </small>
                                ) : null}
                                <label className="slider-field">
                                  <span>
                                    Fidelity{" "}
                                    <b>{focusedFaceItem.fidelityOverride ?? faceRestoreFidelity}%</b>
                                  </span>
                                  <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    aria-label={`Face ${focusedFaceItem.id + 1} Fidelity`}
                                    value={focusedFaceItem.fidelityOverride ?? faceRestoreFidelity}
                                    onChange={e =>
                                      updateFocusedFaceOverride("fidelityOverride", Number(e.target.value))
                                    }
                                    disabled={busy || isFocusedFaceSkipped}
                                  />
                                </label>
                                <label className="slider-field">
                                  <span>
                                    Blend{" "}
                                    <b>{focusedFaceItem.blendOverride ?? faceRestoreBlend}%</b>
                                  </span>
                                  <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    aria-label={`Face ${focusedFaceItem.id + 1} Blend`}
                                    value={focusedFaceItem.blendOverride ?? faceRestoreBlend}
                                    onChange={e =>
                                      updateFocusedFaceOverride("blendOverride", Number(e.target.value))
                                    }
                                    disabled={busy || isFocusedFaceSkipped}
                                  />
                                </label>
                              </div>

                              <div className="face-global-summary-wrap">
                                <button
                                  type="button"
                                  className="face-global-summary"
                                  aria-expanded={showGlobalFaceDefaults}
                                  onClick={() => setShowGlobalFaceDefaults(v => !v)}
                                >
                                  <span className="face-global-label">Global defaults</span>
                                  <span className="face-global-values">
                                    Fidelity {faceRestoreFidelity}% · Blend {faceRestoreBlend}%
                                  </span>
                                </button>
                                {showGlobalFaceDefaults && (
                                  <div className="face-global-sliders">
                                    <label className="slider-field">
                                      <span>Global Fidelity <b>{faceRestoreFidelity}%</b></span>
                                      <input
                                        type="range"
                                        min={0}
                                        max={100}
                                        value={faceRestoreFidelity}
                                        onChange={e => setFaceRestoreFidelity(Number(e.target.value))}
                                        disabled={busy}
                                      />
                                    </label>
                                    <label className="slider-field">
                                      <span>Global Blend <b>{faceRestoreBlend}%</b></span>
                                      <input
                                        type="range"
                                        min={0}
                                        max={100}
                                        value={faceRestoreBlend}
                                        onChange={e => setFaceRestoreBlend(Number(e.target.value))}
                                        disabled={busy}
                                      />
                                    </label>
                                  </div>
                                )}
                              </div>
                            </>
                            );
                          })() : (
                            <>
                              <label className="slider-field"><span>Fidelity <b>{faceRestoreFidelity}%</b></span><input type="range" min={0} max={100} value={faceRestoreFidelity} onChange={e => setFaceRestoreFidelity(Number(e.target.value))} /></label>
                              <label className="slider-field"><span>Blend <b>{faceRestoreBlend}%</b></span><input type="range" min={0} max={100} value={faceRestoreBlend} onChange={e => setFaceRestoreBlend(Number(e.target.value))} /></label>
                            </>
                          )}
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

                <InspectorActions>
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : enhanceMode === "lens_blur" && !depthMapReady ? (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void estimateDepth()}
                        disabled={!fileName}
                      >
                        Estimate Depth
                      </button>
                    </>
                  ) : enhanceMode === "lens_blur" ? (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void enhance()}
                        disabled={!fileName}
                      >
                        {showResult ? "Re-apply Lens Blur" : "Apply Lens Blur"}
                      </button>
                    </>
                  ) : enhanceMode === "face_restore" && !faceDetectCompleted ? (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void detectFaces()}
                        disabled={!fileName}
                      >
                        Detect faces
                      </button>
                    </>
                  ) : enhanceMode === "face_restore" ? (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void enhance()}
                        disabled={!fileName || activeFaceRestoreItems.length === 0}
                      >
                        {showResult
                          ? "Re-run Face Restore"
                          : activeFaceRestoreItems.length === 1
                            ? "✨ Restore 1 face"
                            : `✨ Restore ${activeFaceRestoreItems.length} faces`}
                      </button>
                    </>
                  ) : (
                    <>
                      {showResult && <span className="insp-rerun-hint">Computes from committed image</span>}
                      <button
                        className={`${showResult ? "subtle" : "primary"} full-btn`}
                        onClick={() => void enhance()}
                        disabled={!fileName || Boolean(upscalePlan?.exceedsLimit)}
                      >
                        {showResult ? "Re-run Enhance" : "✨ Run Enhance"}
                      </button>
                    </>
                  )}
                </InspectorActions>
              </>
            )}

            {workspace === "cutout" && (
              <>
                <div className="insp-scroll" tabIndex={0} role="region" aria-label="Cutout inspector controls">
                {!cutoutActive ? (
                  <div className="insp-section cutout-prerun-card">
                    <div className="insp-title">Ready to Remove Background</div>
                    <p className="cutout-prerun-desc">
                      Isolate the subject on-device to unlock post-cutout editing controls:
                    </p>
                    <ul className="cutout-prerun-list">
                      <li><strong>Backdrop</strong> — Transparent, solid, gradient, image, or blur</li>
                      <li><strong>Drop Shadow</strong> — Soft, Hard, Floating &amp; Drop presets with custom tint</li>
                      <li><strong>Edge Refinement</strong> — Edge feather and alpha threshold</li>
                      <li><strong>Touch-up Brush</strong> — Paint to keep or remove details</li>
                      <li><strong>Use as Mask</strong> — Send subject or background to Edit, Restore, or Enhance</li>
                    </ul>
                    <small className="hint-text">
                      Click Remove background below to get started.
                    </small>
                  </div>
                ) : (
                  <>
                <div
                  className="cutout-mode-toggle"
                  {...cutoutModeTabList.tabListProps}
                  aria-label="Cutout canvas interaction mode"
                >
                  <button
                    type="button"
                    {...cutoutModeTabList.getTabProps("transform")}
                    className={`cutout-mode-btn ${cutoutInteractionMode === "transform" ? "active" : ""}`}
                  >
                    Transform
                  </button>
                  <button
                    type="button"
                    {...cutoutModeTabList.getTabProps("brush")}
                    className={`cutout-mode-btn ${cutoutInteractionMode === "brush" ? "active" : ""}`}
                  >
                    Touch-up Brush
                  </button>
                </div>
                <div
                  className="cutout-mode-panel-wrap"
                  {...cutoutModeTabList.getPanelProps(cutoutInteractionMode)}
                >
                <div
                  className="insp-section"
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="insp-title">Canvas Size</div>
                  <div
                    className="cutout-canvas-tabs"
                    {...cutoutCanvasTabList.tabListProps}
                    aria-label="Canvas size preset category"
                  >
                    {CUTOUT_CANVAS_CATEGORY_TABS.map(tab => (
                      <button
                        key={tab.id}
                        type="button"
                        {...cutoutCanvasTabList.getTabProps(tab.id)}
                        className={`cutout-canvas-tab ${cutoutCanvasCategory === tab.id ? "active" : ""}`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  {(() => {
                    const srcDims = getCutoutSourceDimensions();
                    const activeDims = getActiveCutoutCanvasDimensions();
                    const categoryPresets =
                      cutoutCanvasCategory === "marketplace"
                        ? MARKETPLACE_CANVAS_PRESETS
                        : cutoutCanvasCategory === "social"
                          ? SOCIAL_CANVAS_PRESETS
                          : cutoutCanvasCategory === "standard"
                            ? STANDARD_CANVAS_PRESETS
                            : [];
                    return (
                      <>
                        {cutoutCanvasCategory !== "custom" && (
                          <div
                            className="cutout-canvas-grid"
                            {...cutoutCanvasTabList.getPanelProps(cutoutCanvasCategory)}
                          >
                            <button
                              type="button"
                              className={`cutout-canvas-preset ${cutoutActive && cutoutCanvasPresetId === "original" ? "active" : ""}`}
                              aria-pressed={cutoutActive && cutoutCanvasPresetId === "original"}
                              onClick={() => applyCutoutCanvasSize("original", srcDims.w, srcDims.h)}
                              disabled={cutoutControlsDisabled}
                            >
                              <span>Original</span>
                              <span className="cutout-canvas-preset-dims">
                                {srcDims.w}×{srcDims.h}
                              </span>
                            </button>
                            {categoryPresets.map(preset => {
                              const resolvedDims =
                                preset.width && preset.height
                                  ? { width: preset.width, height: preset.height }
                                  : resolveStandardRatioDimensions(
                                      preset.ratioW ?? 1,
                                      preset.ratioH ?? 1,
                                      srcDims.w,
                                      srcDims.h,
                                      MAX_SOURCE_PIXELS
                                    );
                              const isActive = cutoutActive && cutoutCanvasPresetId === preset.id;
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  className={`cutout-canvas-preset ${isActive ? "active" : ""}`}
                                  aria-pressed={isActive}
                                  onClick={() => handleSelectCutoutCanvasPreset(preset)}
                                  disabled={cutoutControlsDisabled}
                                >
                                  <span>{preset.shortLabel}</span>
                                  <span className="cutout-canvas-preset-dims">
                                    {resolvedDims.width}×{resolvedDims.height}
                                  </span>
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              className={`cutout-canvas-preset muted-preset ${cutoutActive && cutoutCanvasPresetId === "custom" ? "active" : ""}`}
                              aria-pressed={cutoutActive && cutoutCanvasPresetId === "custom"}
                              onClick={() => {
                                setCutoutCanvasCategory("custom");
                                applyCutoutCanvasSize("custom", activeDims.w, activeDims.h, { category: "custom" });
                              }}
                              disabled={cutoutControlsDisabled}
                            >
                              <span>Custom…</span>
                            </button>
                          </div>
                        )}
                        {cutoutCanvasCategory === "custom" && (
                          <div
                            className="cutout-canvas-grid"
                            {...cutoutCanvasTabList.getPanelProps("custom")}
                          >
                            <button
                              type="button"
                              className={`cutout-canvas-preset ${cutoutActive && cutoutCanvasPresetId === "original" ? "active" : ""}`}
                              aria-pressed={cutoutActive && cutoutCanvasPresetId === "original"}
                              onClick={() => applyCutoutCanvasSize("original", srcDims.w, srcDims.h)}
                              disabled={cutoutControlsDisabled}
                            >
                              <span>Original</span>
                              <span className="cutout-canvas-preset-dims">
                                {srcDims.w}×{srcDims.h}
                              </span>
                            </button>
                            <button
                              type="button"
                              className={`cutout-canvas-preset ${cutoutActive && cutoutCanvasPresetId === "custom" ? "active" : ""}`}
                              aria-pressed={cutoutActive && cutoutCanvasPresetId === "custom"}
                              onClick={() => applyCutoutCanvasSize("custom", activeDims.w, activeDims.h, { category: "custom" })}
                              disabled={cutoutControlsDisabled}
                            >
                              <span>Custom</span>
                              <span className="cutout-canvas-preset-dims">
                                {activeDims.w}×{activeDims.h}
                              </span>
                            </button>
                          </div>
                        )}
                        <div className="cutout-canvas-dims-row">
                          <label className="cutout-canvas-dim-field">
                            <span>Width</span>
                            <input
                              type="number"
                              aria-label="Canvas width in pixels"
                              min={MIN_CUTOUT_CANVAS_EDGE}
                              max={MAX_CUTOUT_CANVAS_EDGE}
                              value={cutoutCanvasWidthDraft || String(activeDims.w)}
                              onChange={e => setCutoutCanvasWidthDraft(e.target.value)}
                              onBlur={() =>
                                commitCustomCutoutCanvasDimensions(
                                  cutoutCanvasWidthDraft,
                                  cutoutCanvasHeightDraft || String(activeDims.h)
                                )
                              }
                              onKeyDown={e => {
                                if (e.key === "Enter") {
                                  commitCustomCutoutCanvasDimensions(
                                    cutoutCanvasWidthDraft,
                                    cutoutCanvasHeightDraft || String(activeDims.h)
                                  );
                                }
                              }}
                              disabled={cutoutControlsDisabled}
                            />
                          </label>
                          <button
                            type="button"
                            className="cutout-canvas-swap-btn"
                            aria-label="Swap canvas width and height"
                            title="Swap width and height"
                            onClick={handleSwapCutoutCanvasOrientation}
                            disabled={cutoutControlsDisabled}
                          >
                            ⇄
                          </button>
                          <label className="cutout-canvas-dim-field">
                            <span>Height</span>
                            <input
                              type="number"
                              aria-label="Canvas height in pixels"
                              min={MIN_CUTOUT_CANVAS_EDGE}
                              max={MAX_CUTOUT_CANVAS_EDGE}
                              value={cutoutCanvasHeightDraft || String(activeDims.h)}
                              onChange={e => setCutoutCanvasHeightDraft(e.target.value)}
                              onBlur={() =>
                                commitCustomCutoutCanvasDimensions(
                                  cutoutCanvasWidthDraft || String(activeDims.w),
                                  cutoutCanvasHeightDraft
                                )
                              }
                              onKeyDown={e => {
                                if (e.key === "Enter") {
                                  commitCustomCutoutCanvasDimensions(
                                    cutoutCanvasWidthDraft || String(activeDims.w),
                                    cutoutCanvasHeightDraft
                                  );
                                }
                              }}
                              disabled={cutoutControlsDisabled}
                            />
                          </label>
                        </div>
                      </>
                    );
                  })()}
                </div>
                <div
                  className="insp-section"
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
                      <HiddenFileInput
                        ref={cutoutBgFileRef}
                        accept={SUPPORTED_RASTER_IMAGE_ACCEPT}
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
                          aria-label="Bokeh blur radius"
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
                  className="insp-section"
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="insp-title">Subject Transform</div>
                  <div className="cutout-transform-actions">
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => {
                        const { w: srcW, h: srcH } = getCutoutSourceDimensions();
                        const { w: outW, h: outH } = getActiveCutoutCanvasDimensions();
                        const bounds = getCutoutSubjectBounds();
                        cutoutTransformManualRef.current = true;
                        setCutoutTransform(prev => computeCenterTransform(bounds, srcW, srcH, prev, outW, outH));
                      }}
                      disabled={cutoutControlsDisabled}
                      title="Center subject on canvas"
                    >
                      Center
                    </button>
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => {
                        const { w: srcW, h: srcH } = getCutoutSourceDimensions();
                        const { w: outW, h: outH } = getActiveCutoutCanvasDimensions();
                        const bounds = getCutoutSubjectBounds();
                        cutoutTransformManualRef.current = false;
                        setCutoutTransform(prev => computeFitTransform(bounds, srcW, srcH, prev, 0.88, outW, outH));
                      }}
                      disabled={cutoutControlsDisabled}
                      title="Scale and center subject to fit canvas"
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      className={`tool-btn ${cutoutActive && cutoutTransform.flipH ? "active" : ""}`}
                      onClick={() => {
                        cutoutTransformManualRef.current = true;
                        setCutoutTransform(prev => ({ ...prev, flipH: !prev.flipH }));
                      }}
                      disabled={cutoutControlsDisabled}
                      title="Flip subject horizontally"
                    >
                      Flip H
                    </button>
                    <button
                      type="button"
                      className={`tool-btn ${cutoutActive && cutoutTransform.flipV ? "active" : ""}`}
                      onClick={() => {
                        cutoutTransformManualRef.current = true;
                        setCutoutTransform(prev => ({ ...prev, flipV: !prev.flipV }));
                      }}
                      disabled={cutoutControlsDisabled}
                      title="Flip subject vertically"
                    >
                      Flip V
                    </button>
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => {
                        cutoutTransformManualRef.current = false;
                        setCutoutTransform({ ...DEFAULT_CUTOUT_TRANSFORM });
                      }}
                      disabled={cutoutControlsDisabled}
                      title="Reset subject transform"
                    >
                      Reset
                    </button>
                  </div>
                  <div className="cutout-mode-panel">
                    <label className="slider-field">
                      <span>Scale <b>{Math.round(cutoutTransform.scale * 100)}%</b></span>
                      <input
                        type="range"
                        aria-label="Subject scale"
                        min={20}
                        max={400}
                        value={Math.round(cutoutTransform.scale * 100)}
                        onChange={e => {
                          cutoutTransformManualRef.current = true;
                          setCutoutTransform(prev => ({ ...prev, scale: Number(e.target.value) / 100 }));
                        }}
                        disabled={cutoutControlsDisabled}
                      />
                    </label>
                    <label className="slider-field">
                      <span>Rotation <b>{Math.round(cutoutTransform.rotationDeg)}°</b></span>
                      <input
                        type="range"
                        aria-label="Subject rotation"
                        min={-180}
                        max={180}
                        value={Math.round(cutoutTransform.rotationDeg)}
                        onChange={e => {
                          cutoutTransformManualRef.current = true;
                          setCutoutTransform(prev => ({ ...prev, rotationDeg: Number(e.target.value) }));
                        }}
                        disabled={cutoutControlsDisabled}
                      />
                    </label>
                    {(() => {
                      const activeDims = getActiveCutoutCanvasDimensions();
                      const maxOffX = Math.max(200, Math.round(activeDims.w));
                      const maxOffY = Math.max(200, Math.round(activeDims.h));
                      const ox = Math.round(cutoutTransform.offsetX);
                      const oy = Math.round(cutoutTransform.offsetY);
                      return (
                        <div className="cutout-offset-grid">
                          <label className="slider-field">
                            <span>Offset X <b>{ox > 0 ? `+${ox}` : ox}px</b></span>
                            <input
                              type="range"
                              aria-label="Subject Offset X"
                              min={-maxOffX}
                              max={maxOffX}
                              value={Math.max(-maxOffX, Math.min(maxOffX, ox))}
                              onChange={e => {
                                cutoutTransformManualRef.current = true;
                                setCutoutTransform(prev => ({ ...prev, offsetX: Number(e.target.value) }));
                              }}
                              disabled={cutoutControlsDisabled}
                            />
                          </label>
                          <label className="slider-field">
                            <span>Offset Y <b>{oy > 0 ? `+${oy}` : oy}px</b></span>
                            <input
                              type="range"
                              aria-label="Subject Offset Y"
                              min={-maxOffY}
                              max={maxOffY}
                              value={Math.max(-maxOffY, Math.min(maxOffY, oy))}
                              onChange={e => {
                                cutoutTransformManualRef.current = true;
                                setCutoutTransform(prev => ({ ...prev, offsetY: Number(e.target.value) }));
                              }}
                              disabled={cutoutControlsDisabled}
                            />
                          </label>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                <div
                  className={`insp-section ${!cutoutActive ? "insp-section--locked" : ""}`}
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="cutout-card-head">
                    <div className="insp-title">Sticker Outline</div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={cutoutOutline.enabled}
                      aria-label="Toggle Sticker Outline"
                      className={`batch-switch ${cutoutOutline.enabled ? "on" : ""}`}
                      onClick={() => setCutoutOutline(prev => ({ ...prev, enabled: !prev.enabled }))}
                      disabled={cutoutControlsDisabled}
                    >
                      <span className="batch-switch-knob" />
                    </button>
                  </div>
                  {cutoutOutline.enabled && (
                    <div className="cutout-mode-panel">
                      <label className="slider-field">
                        <span>Width <b>{cutoutOutline.width}px</b></span>
                        <input
                          type="range"
                          aria-label="Sticker outline width"
                          min={1}
                          max={64}
                          value={cutoutOutline.width}
                          onChange={e =>
                            setCutoutOutline(prev => ({ ...prev, width: Number(e.target.value) }))
                          }
                          disabled={cutoutControlsDisabled}
                        />
                      </label>
                      <div className="cutout-solid-presets">
                        <button
                          type="button"
                          className={`tool-btn ${cutoutActive && cutoutOutline.color.toLowerCase() === "#ffffff" ? "active" : ""}`}
                          onClick={() => setCutoutOutline(prev => ({ ...prev, color: "#ffffff" }))}
                          disabled={cutoutControlsDisabled}
                        >
                          White
                        </button>
                        <button
                          type="button"
                          className={`tool-btn ${cutoutActive && cutoutOutline.color.toLowerCase() === "#000000" ? "active" : ""}`}
                          onClick={() => setCutoutOutline(prev => ({ ...prev, color: "#000000" }))}
                          disabled={cutoutControlsDisabled}
                        >
                          Black
                        </button>
                        <label className="cutout-swatch-field" title="Custom sticker outline color">
                          <span>Color</span>
                          <span className="cutout-swatch-val">
                            <code>{cutoutOutline.color.toUpperCase()}</code>
                            <input
                              type="color"
                              aria-label="Custom sticker outline color"
                              value={cutoutOutline.color}
                              onChange={e =>
                                setCutoutOutline(prev => ({ ...prev, color: e.target.value }))
                              }
                              disabled={cutoutControlsDisabled}
                            />
                          </span>
                        </label>
                      </div>
                      <label className="slider-field">
                        <span>Opacity <b>{cutoutOutline.opacity}%</b></span>
                        <input
                          type="range"
                          aria-label="Sticker outline opacity"
                          min={0}
                          max={100}
                          value={cutoutOutline.opacity}
                          onChange={e =>
                            setCutoutOutline(prev => ({ ...prev, opacity: Number(e.target.value) }))
                          }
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
                    <div className="insp-title">Trim to Subject</div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={cutoutTrim.enabled}
                      aria-label="Toggle Trim to Subject"
                      className={`batch-switch ${cutoutTrim.enabled ? "on" : ""}`}
                      onClick={handleToggleCutoutTrim}
                      disabled={cutoutControlsDisabled}
                    >
                      <span className="batch-switch-knob" />
                    </button>
                  </div>
                  {cutoutTrim.enabled && (
                    <div className="cutout-mode-panel">
                      <label className="slider-field">
                        <span>Padding <b>{cutoutTrim.padding}px</b></span>
                        <input
                          type="range"
                          aria-label="Trim to subject padding"
                          min={0}
                          max={128}
                          value={cutoutTrim.padding}
                          onChange={e =>
                            setCutoutTrim(prev => ({ ...prev, padding: Number(e.target.value) }))
                          }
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
                      <div className="cutout-shadow-styles" role="group" aria-label="Shadow style preset">
                        {(["soft", "hard", "floating", "drop"] as CutoutDropShadowStyle[]).map(styleId => (
                          <button
                            key={styleId}
                            type="button"
                            className={`cutout-shadow-style-btn ${cutoutShadowStyle === styleId ? "active" : ""}`}
                            aria-pressed={cutoutShadowStyle === styleId}
                            onClick={() => applyCutoutShadowPreset(styleId)}
                            disabled={cutoutControlsDisabled}
                          >
                            {CUTOUT_SHADOW_PRESETS[styleId].label}
                          </button>
                        ))}
                      </div>

                      <div className="cutout-shadow-color-row">
                        <span className="cutout-shadow-color-label">Tint</span>
                        <div className="cutout-shadow-swatches" role="group" aria-label="Shadow color presets">
                          {CUTOUT_SHADOW_COLOR_SWATCHES.map(swatch => {
                            const isSelected = cutoutShadowColor.toLowerCase() === swatch.hex.toLowerCase();
                            return (
                              <button
                                key={swatch.hex}
                                type="button"
                                className={`cutout-shadow-swatch ${isSelected ? "active" : ""}`}
                                style={{ backgroundColor: swatch.hex }}
                                title={`${swatch.label} (${swatch.hex})`}
                                aria-label={`Shadow color ${swatch.label}`}
                                aria-pressed={isSelected}
                                onClick={() => setCutoutShadowColor(swatch.hex)}
                                disabled={cutoutControlsDisabled}
                              />
                            );
                          })}
                          <label className="cutout-shadow-color-picker" title={`Custom shadow color (${cutoutShadowColor.toUpperCase()})`}>
                            <input
                              type="color"
                              aria-label="Custom shadow color"
                              value={cutoutShadowColor}
                              onChange={e => setCutoutShadowColor(e.target.value)}
                              disabled={cutoutControlsDisabled}
                            />
                          </label>
                        </div>
                      </div>

                      {cutoutShadowStyle === "drop" ? (
                        <>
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
                                aria-label="Drop shadow Offset X"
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
                                aria-label="Drop shadow Offset Y"
                                min={-48}
                                max={48}
                                value={cutoutShadowOffsetY}
                                onChange={e => setCutoutShadowOffsetY(Number(e.target.value))}
                                disabled={cutoutControlsDisabled}
                              />
                            </label>
                          </div>
                        </>
                      ) : (
                        <>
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
                          {cutoutShadowStyle === "floating" && (
                            <label className="slider-field">
                              <span>Elevation <b>{cutoutShadowElevation}px</b></span>
                              <input
                                type="range"
                                aria-label="Floor shadow elevation"
                                min={4}
                                max={80}
                                value={cutoutShadowElevation}
                                onChange={e => setCutoutShadowElevation(Number(e.target.value))}
                                disabled={cutoutControlsDisabled}
                              />
                            </label>
                          )}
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
                            <span>Spread <b>{cutoutShadowSpread > 0 ? `+${cutoutShadowSpread}` : cutoutShadowSpread}px</b></span>
                            <input
                              type="range"
                              aria-label="Floor shadow spread"
                              min={cutoutShadowStyle === "floating" ? -32 : -24}
                              max={cutoutShadowStyle === "floating" ? 32 : 48}
                              value={cutoutShadowSpread}
                              onChange={e => setCutoutShadowSpread(Number(e.target.value))}
                              disabled={cutoutControlsDisabled}
                            />
                          </label>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div
                  className="insp-section"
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
                  <label className="slider-field">
                    <span>
                      Shift edge <b>{cutoutShiftEdge > 0 ? `+${cutoutShiftEdge}px` : `${cutoutShiftEdge}px`}</b>
                    </span>
                    <input
                      type="range"
                      aria-label="Shift edge"
                      min={-10}
                      max={10}
                      step={1}
                      value={cutoutShiftEdge}
                      onChange={e => setCutoutShiftEdge(Number(e.target.value))}
                      disabled={cutoutControlsDisabled}
                    />
                  </label>
                  <label className="slider-field">
                    <span>Decontaminate colors <b>{cutoutDecontaminate}%</b></span>
                    <input
                      type="range"
                      aria-label="Decontaminate colors"
                      min={0}
                      max={100}
                      step={1}
                      value={cutoutDecontaminate}
                      onChange={e => setCutoutDecontaminate(Number(e.target.value))}
                      disabled={cutoutControlsDisabled}
                    />
                  </label>
                </div>

                <div
                  className="insp-section"
                  aria-disabled={cutoutControlsDisabled || undefined}
                >
                  <div className="insp-title">Touch-up Brush</div>
                  <div className="cutout-brush-grid">
                    <button
                      type="button"
                      className={`tool-btn ${cutoutActive && cutoutInteractionMode === "brush" && cutoutBrushMode === "keep" ? "active" : ""}`}
                      onClick={() => {
                        setCutoutBrushMode("keep");
                        setCutoutInteractionMode("brush");
                      }}
                      disabled={cutoutControlsDisabled}
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      className={`tool-btn ${cutoutActive && cutoutInteractionMode === "brush" && cutoutBrushMode === "remove" ? "active" : ""}`}
                      onClick={() => {
                        setCutoutBrushMode("remove");
                        setCutoutInteractionMode("brush");
                      }}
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
                  className="insp-section"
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
                  </>
                )}
                </div>

                <InspectorActions>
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
                </InspectorActions>
              </>
            )}
          </aside>
          )}
        </div>
      </section>

      <footer>{APP_FOOTER_COPY} {formatStudioFooterMetadataStatus(metadataPolicy)}</footer>

      {pendingCardinalTransform && (
        <div
          className="modal-backdrop"
          onClick={() => setPendingCardinalTransform(null)}
        >
          <div
            className="modal-card confirm-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="uncommitted-geometry-title"
            onClick={e => e.stopPropagation()}
          >
            <div className="modal-head">
              <strong id="uncommitted-geometry-title">Uncommitted Rotate &amp; Perspective draft</strong>
              <button
                type="button"
                className="subtle small-btn"
                onClick={() => setPendingCardinalTransform(null)}
                aria-label="Close dialog"
              >
                ✕
              </button>
            </div>
            <div className="confirm-modal-body">
              <p>
                You have uncommitted geometry changes. Apply them before running {pendingCardinalTransform.label}, or discard the draft?
              </p>
            </div>
            <div className="modal-foot">
              <div className="confirm-modal-actions">
                <button
                  type="button"
                  className="subtle small-btn"
                  onClick={() => setPendingCardinalTransform(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="subtle small-btn danger-link"
                  onClick={() => {
                    const pending = pendingCardinalTransform;
                    setPendingCardinalTransform(null);
                    if (pending.kind === "rotate") {
                      executeRotate(pending.deg);
                    } else {
                      executeFlip(pending.h, pending.v);
                    }
                  }}
                >
                  {pendingCardinalTransform.kind === "rotate" ? "Discard & rotate" : "Discard & flip"}
                </button>
                <button
                  type="button"
                  className="primary small-btn"
                  disabled={busy || Boolean(geometryError)}
                  onClick={() => {
                    const pending = pendingCardinalTransform;
                    setPendingCardinalTransform(null);
                    void (async () => {
                      const applied = await applyGeometry();
                      if (!applied) return;
                      if (pending.kind === "rotate") {
                        executeRotate(pending.deg);
                      } else {
                        executeFlip(pending.h, pending.v);
                      }
                    })();
                  }}
                >
                  {pendingCardinalTransform.kind === "rotate" ? "Apply & rotate" : "Apply & flip"}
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
        deletedProjectName={deletedProjectUndo?.record.document.original.fileName ?? null}
        onUndoDeleteProject={() => { void handleUndoDeleteProject(); }}
        onDismissDeleteUndo={handleDismissDeleteUndo}
        onClose={closeProjectsDrawer}
        onOpenProject={id => { void openSavedProject(id); }}
        onOpenProjectSnapshot={(projectId, snapshotId) => {
          void openSavedProject(projectId, false, snapshotId);
        }}
        onExportProject={id => { void exportProjectArchiveById(id); }}
        onDeleteProject={id => { void deleteSavedProject(id); }}
        onImportClick={() => kromaFileRef.current?.click()}
      />
      {((!showStatusLine && statusToast) ||
        (deletedProjectUndo && !showProjectsDrawer) ||
        Boolean(discardedBranchTip) ||
        (batchRemoveUndo && workspace === "batch") ||
        (collageClearUndo && workspace === "collage")) && (
        <div className="toast-stack">
          {discardedBranchTip && (
            <div
              className="branch-save-banner"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <div className="undo-toast-body">
                <div className="undo-toast-msg">
                  <span className="undo-toast-name">
                    Replaced {discardedBranchTip.redoCount} redo steps
                    {discardedBranchTip.op?.label ? ` (“${discardedBranchTip.op.label}”)` : ""}. Save previous branch tip?
                  </span>
                </div>
                <div className="undo-toast-actions">
                  <button
                    type="button"
                    className="undo-toast-btn"
                    onClick={() => void handleSaveDiscardedBranch()}
                  >
                    Save branch
                  </button>
                  <button
                    type="button"
                    className="undo-toast-dismiss-btn"
                    onClick={() => setDiscardedBranchTip(null)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}
          {!showStatusLine && statusToast && (
            <StatusToast
              id={statusToast.id}
              message={statusToast.message}
              tone={statusToast.tone}
              timingMode={statusToastTimingMode}
              onDismiss={() => setStatusToast(null)}
            />
          )}
          {batchRemoveUndo && workspace === "batch" && (
            <div
              className="undo-toast batch-undo-toast"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <div className="undo-toast-body">
                <div className="undo-toast-msg">
                  <span className="batch-undo-icon" aria-hidden="true">i</span>
                  <span className="undo-toast-name">
                    Removed {batchRemoveUndo.entries.length}{" "}
                    {batchRemoveUndo.entries.length === 1 ? "item" : "items"}
                  </span>
                </div>
                <div className="undo-toast-actions">
                  <button
                    type="button"
                    className="undo-toast-btn"
                    onClick={undoRemoveBatchItems}
                    disabled={batchRunning}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="status-toast-close"
                    aria-label="Dismiss notification"
                    onClick={dismissBatchRemoveUndo}
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          )}
          {collageClearUndo && workspace === "collage" && (
            <div
              className="undo-toast batch-undo-toast"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <div className="undo-toast-body">
                <div className="undo-toast-msg">
                  <span className="batch-undo-icon" aria-hidden="true">i</span>
                  <span className="undo-toast-name">
                    Cleared {collageClearUndo.count}{" "}
                    {collageClearUndo.count === 1 ? "photo" : "photos"} from Collage
                  </span>
                </div>
                <div className="undo-toast-actions">
                  <button
                    type="button"
                    className="undo-toast-btn"
                    onClick={undoClearCollageItems}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="status-toast-close"
                    aria-label="Dismiss notification"
                    onClick={dismissCollageClearUndo}
                  >
                    ×
                  </button>
                </div>
              </div>
            </div>
          )}
          {deletedProjectUndo && !showProjectsDrawer && (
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
                <div className="undo-toast-actions">
                  <button
                    type="button"
                    className="undo-toast-btn"
                    onClick={() => void handleUndoDeleteProject()}
                  >
                    Undo
                  </button>
                  <button
                    type="button"
                    className="undo-toast-dismiss-btn"
                    onClick={handleDismissDeleteUndo}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {showExport && exportSource && (
        <>
          <ExportModal
            sourceCanvas={exportSource}
            originalBlob={workspace === "collage" ? null : (docRef.current?.original.blob ?? null)}
            initialCompareActive={workspace === "collage" ? false : showResult}
            initialCompareLayout={compareLayout}
            initialSplitPct={split}
            defaultName={workspace === "collage" ? `collage-${collageOptions.preset}.png` : fileName}
            sourceHasTransparency={workspace === "collage" ? false : exportSourceHasTransparency}
            metadata={workspace === "collage" ? null : sourceMetadata}
            metadataPolicy={metadataPolicy}
            onMetadataPolicyChange={setMetadataPolicy}
            onClose={() => {
              setShowExport(false);
              liveEditExportReqIdRef.current += 1;
              setLiveEditExportCanvas(prev => {
                if (prev) releaseCanvas(prev);
                return null;
              });
              releaseLensBlurExportCache();
              setCollageExportCanvas(prev => {
                if (prev) releaseCanvas(prev);
                return null;
              });
            }}
            onSaveProjectArchive={workspace === "collage" ? undefined : exportCurrentProjectArchive}
          />
          {workspace !== "collage" && hasGeometryPreview && edgeFill === "ai-fill" && (
            <div
              className="status-toast status-toast--warning"
              role="alert"
              style={{
                position: "fixed",
                top: 16,
                left: "50%",
                transform: "translateX(-50%)",
                zIndex: 60
              }}
            >
              <div className="status-toast-body">
                <span className="status-toast-msg">
                  AI Fill corner inpainting requires clicking Apply in Rotate &amp; Perspective first; exposed corners remain transparent in this export.
                </span>
              </div>
            </div>
          )}
        </>
      )}

      {pendingSwitch && (
        <DraftSwitchModal
          draft={pendingSwitch.draft}
          currentTab={workspace}
          action={pendingSwitch.action}
          onStay={handleStayOnWorkspace}
          onDiscardAndSwitch={handleDiscardAndSwitch}
          onApplyAndSwitch={() => {
            void handleApplyAndSwitch();
          }}
        />
      )}

      {pendingImportModal && (
        <Suspense fallback={null}>
          <ImportOptionsModal
            file={pendingImportModal.file}
            kind={pendingImportModal.kind}
            onCancel={() => setPendingImportModal(null)}
            onConfirm={options => {
              const targetFile = pendingImportModal.file;
              setPendingImportModal(null);
              openImage(targetFile, true, undefined, options);
            }}
          />
        </Suspense>
      )}
    </main>
  );
}
