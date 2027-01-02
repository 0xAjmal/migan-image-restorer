export interface HorizontalScrollMetrics {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}

export interface HorizontalScrollCueState {
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

/**
 * Determines whether a horizontally scrollable container has hidden overflow
 * to the left and/or right beyond a small sub-pixel tolerance.
 */
export function computeHorizontalScrollCueState(
  metrics: HorizontalScrollMetrics,
  thresholdPx = 2
): HorizontalScrollCueState {
  const safeThreshold = Math.max(0, thresholdPx);
  const maxScroll = Math.max(0, metrics.scrollWidth - metrics.clientWidth);
  if (maxScroll <= safeThreshold) {
    return { canScrollLeft: false, canScrollRight: false };
  }
  const clampedScrollLeft = Math.max(0, Math.min(metrics.scrollLeft, maxScroll));
  return {
    canScrollLeft: clampedScrollLeft > safeThreshold,
    canScrollRight: clampedScrollLeft < maxScroll - safeThreshold
  };
}
