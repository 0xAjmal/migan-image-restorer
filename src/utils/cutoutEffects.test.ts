import { describe, expect, it, vi } from "vitest";
import {
  resolveCompareZoomMetrics,
  runCutoutCompareEffect,
  runCutoutMatteEffect,
  type CutoutDirtyFlag,
  type CutoutEffectRafState
} from "./cutoutEffects";

/**
 * Harness simulating the two split useEffects in App.tsx:
 * - Matte effect depends ONLY on (cutoutFeather, cutoutThreshold, cutoutHasTouchup, workspace, cutoutActive, showResult)
 * - Compare effect depends on all 15 cutout states + (workspace, cutoutActive, showResult, compareLayout)
 */
interface CutoutUiState {
  workspace: string;
  cutoutActive: boolean;
  showResult: boolean;
  compareLayout: "slider" | "side";
  cutoutFeather: number;
  cutoutThreshold: number;
  cutoutHasTouchup: boolean;
  // The 13 backdrop & shadow states:
  cutoutBackdrop: string;
  cutoutSolidColor: string;
  cutoutGradientType: string;
  cutoutGradientStart: string;
  cutoutGradientEnd: string;
  cutoutGradientAngle: number;
  cutoutBlurRadius: number;
  cutoutBgVersion: number;
  cutoutShadowEnabled: boolean;
  cutoutShadowBlur: number;
  cutoutShadowOpacity: number;
  cutoutShadowOffsetX: number;
  cutoutShadowOffsetY: number;
}

function createInitialState(): CutoutUiState {
  return {
    workspace: "cutout",
    cutoutActive: true,
    showResult: false,
    compareLayout: "slider",
    cutoutFeather: 2,
    cutoutThreshold: 50,
    cutoutHasTouchup: false,
    cutoutBackdrop: "transparent",
    cutoutSolidColor: "#ffffff",
    cutoutGradientType: "linear",
    cutoutGradientStart: "#fdf3e7",
    cutoutGradientEnd: "#e0916d",
    cutoutGradientAngle: 135,
    cutoutBlurRadius: 14,
    cutoutBgVersion: 0,
    cutoutShadowEnabled: false,
    cutoutShadowBlur: 16,
    cutoutShadowOpacity: 35,
    cutoutShadowOffsetX: 0,
    cutoutShadowOffsetY: 12
  };
}

function createSplitEffectHarness(initial: CutoutUiState) {
  let state = { ...initial };
  let prevMatteDeps: unknown[] | null = null;
  let prevCompareDeps: unknown[] | null = null;
  let matteCleanup: (() => void) | undefined;
  let compareCleanup: (() => void) | undefined;

  const dirtyFlag: CutoutDirtyFlag = { current: false };
  const matteRaf: CutoutEffectRafState = { current: null };
  const compareRaf: CutoutEffectRafState = { current: null };
  let nextRafId = 1;
  const pendingFrames = new Map<number, () => void>();

  const scheduleFrame = (cb: () => void) => {
    const id = nextRafId++;
    pendingFrames.set(id, cb);
    return id;
  };
  const cancelFrame = (id: number) => {
    pendingFrames.delete(id);
  };

  const renderCutoutPreview = vi.fn();
  const renderCutoutComparePreview = vi.fn();
  const materializeFullResCutout = vi.fn(() => {
    dirtyFlag.current = false;
    return { width: 3840, height: 2160 };
  });
  const canvasToObjectUrl = vi.fn(async () => "blob:mock");

  function depsChanged(prev: unknown[] | null, next: unknown[]): boolean {
    if (!prev || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i++) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  function flushEffects() {
    const matteDeps = [
      state.cutoutFeather,
      state.cutoutThreshold,
      state.cutoutHasTouchup,
      state.workspace,
      state.cutoutActive,
      state.showResult
    ];
    if (depsChanged(prevMatteDeps, matteDeps)) {
      matteCleanup?.();
      prevMatteDeps = matteDeps;
      matteCleanup = runCutoutMatteEffect({
        workspace: state.workspace,
        cutoutActive: state.cutoutActive,
        showResult: state.showResult,
        dirtyFlag,
        rafRef: matteRaf,
        scheduleFrame,
        cancelFrame,
        renderMattePreview: () => renderCutoutPreview(state.cutoutFeather, state.cutoutThreshold)
      });
    }

    const compareDeps = [
      state.cutoutFeather,
      state.cutoutThreshold,
      state.cutoutHasTouchup,
      state.cutoutBackdrop,
      state.cutoutSolidColor,
      state.cutoutGradientType,
      state.cutoutGradientStart,
      state.cutoutGradientEnd,
      state.cutoutGradientAngle,
      state.cutoutBlurRadius,
      state.cutoutBgVersion,
      state.cutoutShadowEnabled,
      state.cutoutShadowBlur,
      state.cutoutShadowOpacity,
      state.cutoutShadowOffsetX,
      state.cutoutShadowOffsetY,
      state.workspace,
      state.cutoutActive,
      state.showResult,
      state.compareLayout
    ];
    if (depsChanged(prevCompareDeps, compareDeps)) {
      compareCleanup?.();
      prevCompareDeps = compareDeps;
      compareCleanup = runCutoutCompareEffect({
        workspace: state.workspace,
        cutoutActive: state.cutoutActive,
        showResult: state.showResult,
        dirtyFlag,
        rafRef: compareRaf,
        scheduleFrame,
        cancelFrame,
        renderComparePreview: () => renderCutoutComparePreview(state.cutoutFeather, state.cutoutThreshold)
      });
    }
  }

  function flushFrames() {
    const entries = Array.from(pendingFrames.entries());
    pendingFrames.clear();
    for (const [, cb] of entries) cb();
  }

  function setState(patch: Partial<CutoutUiState>) {
    state = { ...state, ...patch };
    flushEffects();
  }

  function triggerExportOrCopyOrCommit() {
    if (state.workspace === "cutout" && state.cutoutActive) {
      if (dirtyFlag.current) {
        return materializeFullResCutout();
      }
    }
    return null;
  }

  // Initial mount
  flushEffects();
  flushFrames();
  renderCutoutPreview.mockClear();
  renderCutoutComparePreview.mockClear();
  dirtyFlag.current = false;

  return {
    dirtyFlag,
    renderCutoutPreview,
    renderCutoutComparePreview,
    materializeFullResCutout,
    canvasToObjectUrl,
    setState,
    flushFrames,
    triggerExportOrCopyOrCommit
  };
}

describe("cutout split effects & Compare mode proxy orchestration", () => {
  it("does not invoke renderCutoutPreview when any of the 13 backdrop or shadow states change while showResult is false", () => {
    const harness = createSplitEffectHarness(createInitialState());

    const backdropAndShadowMutations: Array<Partial<CutoutUiState>> = [
      { cutoutBackdrop: "solid" },
      { cutoutSolidColor: "#112233" },
      { cutoutGradientType: "radial" },
      { cutoutGradientStart: "#123456" },
      { cutoutGradientEnd: "#654321" },
      { cutoutGradientAngle: 90 },
      { cutoutBlurRadius: 24 },
      { cutoutBgVersion: 1 },
      { cutoutShadowEnabled: true },
      { cutoutShadowBlur: 22 },
      { cutoutShadowOpacity: 60 },
      { cutoutShadowOffsetX: 8 },
      { cutoutShadowOffsetY: 18 }
    ];

    expect(backdropAndShadowMutations).toHaveLength(13);

    for (const mutation of backdropAndShadowMutations) {
      harness.dirtyFlag.current = false;
      harness.setState(mutation);
      harness.flushFrames();
      expect(harness.renderCutoutPreview).toHaveBeenCalledTimes(0);
      expect(harness.renderCutoutComparePreview).toHaveBeenCalledTimes(0);
      expect(harness.dirtyFlag.current).toBe(true);
    }

    // Edge/touch-up changes while showResult is false DO invoke renderCutoutPreview
    harness.setState({ cutoutFeather: 5 });
    harness.flushFrames();
    expect(harness.renderCutoutPreview).toHaveBeenCalledTimes(1);

    harness.setState({ cutoutThreshold: 62 });
    harness.flushFrames();
    expect(harness.renderCutoutPreview).toHaveBeenCalledTimes(2);

    harness.setState({ cutoutHasTouchup: true });
    harness.flushFrames();
    expect(harness.renderCutoutPreview).toHaveBeenCalledTimes(3);
  });

  it("triggers zero canvasToObjectUrl and materializeFullResCutout calls while dragging sliders in Compare mode, then materializes on Export/Copy/Commit", () => {
    const harness = createSplitEffectHarness({ ...createInitialState(), showResult: true });

    // Simulate rapid slider drags across edge, backdrop, and shadow controls in Compare mode
    const sliderDrags: Array<Partial<CutoutUiState>> = [
      { cutoutBackdrop: "blur" },
      { cutoutBlurRadius: 10 },
      { cutoutBlurRadius: 18 },
      { cutoutBlurRadius: 26 },
      { cutoutBackdrop: "gradient" },
      { cutoutGradientAngle: 45 },
      { cutoutGradientAngle: 180 },
      { cutoutShadowEnabled: true },
      { cutoutShadowBlur: 12 },
      { cutoutShadowOpacity: 55 },
      { cutoutShadowOffsetX: 6 },
      { cutoutShadowOffsetY: 14 },
      { cutoutFeather: 4 },
      { cutoutThreshold: 58 },
      { compareLayout: "side" }
    ];

    for (const drag of sliderDrags) {
      harness.setState(drag);
      harness.flushFrames();
    }

    expect(harness.renderCutoutComparePreview).toHaveBeenCalledTimes(sliderDrags.length);
    expect(harness.renderCutoutPreview).toHaveBeenCalledTimes(0);
    expect(harness.canvasToObjectUrl).toHaveBeenCalledTimes(0);
    expect(harness.materializeFullResCutout).toHaveBeenCalledTimes(0);
    expect(harness.dirtyFlag.current).toBe(true);

    // Export triggers full-res materialization and clears dirty flag
    const exported = harness.triggerExportOrCopyOrCommit();
    expect(exported).toEqual({ width: 3840, height: 2160 });
    expect(harness.materializeFullResCutout).toHaveBeenCalledTimes(1);
    expect(harness.dirtyFlag.current).toBe(false);

    // Subsequent slider drag re-marks dirty so Copy / Commit materializes fresh pixels
    harness.setState({ cutoutShadowOpacity: 70 });
    harness.flushFrames();
    expect(harness.dirtyFlag.current).toBe(true);
    expect(harness.materializeFullResCutout).toHaveBeenCalledTimes(1);

    harness.triggerExportOrCopyOrCommit();
    expect(harness.materializeFullResCutout).toHaveBeenCalledTimes(2);
    expect(harness.dirtyFlag.current).toBe(false);
  });

  it("resolves zoomToActualPixels metrics from live Compare canvas for cutout and from img for non-cutout", () => {
    const liveCanvas = {
      width: 1280,
      getBoundingClientRect: () => ({ width: 640 })
    };
    const sideCanvas = {
      width: 1280,
      getBoundingClientRect: () => ({ width: 480 })
    };
    const holdingImg = {
      naturalWidth: 3840,
      getBoundingClientRect: () => ({ width: 640 })
    };

    // Cutout Compare slider layout: measures live canvas bounds against full-res source width
    expect(
      resolveCompareZoomMetrics({
        isLiveCutoutCompare: true,
        compareLayout: "slider",
        compareAfterImg: null,
        sideAfterImg: null,
        compareAfterCanvas: liveCanvas,
        sideAfterCanvas: null,
        holdingOriginalImg: holdingImg,
        cutoutSourceWidth: 3840
      })
    ).toEqual({ renderedWidth: 640, intrinsicWidth: 3840 });

    // Cutout Compare side layout: measures side canvas bounds
    expect(
      resolveCompareZoomMetrics({
        isLiveCutoutCompare: true,
        compareLayout: "side",
        compareAfterImg: null,
        sideAfterImg: null,
        compareAfterCanvas: null,
        sideAfterCanvas: sideCanvas,
        holdingOriginalImg: holdingImg,
        cutoutSourceWidth: 3840
      })
    ).toEqual({ renderedWidth: 480, intrinsicWidth: 3840 });

    // Non-cutout Compare (Restore/Enhance/Edit): uses existing <img> refs
    const compareImg = {
      naturalWidth: 2048,
      getBoundingClientRect: () => ({ width: 512 })
    };
    expect(
      resolveCompareZoomMetrics({
        isLiveCutoutCompare: false,
        compareLayout: "slider",
        compareAfterImg: compareImg,
        sideAfterImg: null,
        compareAfterCanvas: null,
        sideAfterCanvas: null,
        holdingOriginalImg: holdingImg,
        resultCanvasWidth: 2048
      })
    ).toEqual({ renderedWidth: 512, intrinsicWidth: 2048 });
  });
});
