export type ColorInspectorTab = "basic" | "levels" | "curves" | "hsl";

export interface PinnedEditHistogramState {
  activeEditSection: string | null;
  colorTab: ColorInspectorTab;
  hasUncommittedAdj: boolean;
}

/**
 * Determines whether the Edit inspector's pinned top RGB histogram
 * (`.insp-pinned-head`) should be shown.
 *
 * Levels and Curves render their own channel-aware histograms inline, so the
 * pinned histogram hides when Color & Tone is active on those tabs. It remains
 * visible for Basic and HSL, and whenever uncommitted color adjustments exist
 * while another Edit accordion is open.
 */
export function shouldShowPinnedEditHistogram({
  activeEditSection,
  colorTab,
  hasUncommittedAdj
}: PinnedEditHistogramState): boolean {
  const showEditColorChrome = activeEditSection === "color" || hasUncommittedAdj;
  if (!showEditColorChrome) return false;
  if (activeEditSection === "color" && (colorTab === "levels" || colorTab === "curves")) {
    return false;
  }
  return true;
}

/**
 * Computes the target `scrollTop` for `.insp-scroll` so the given accordion
 * card aligns to the top inset of the scroll viewport.
 */
export function computeScrollTopForCard(
  currentScrollTop: number,
  cardTop: number,
  containerTop: number,
  containerPaddingTop: number
): number {
  const raw = currentScrollTop + (cardTop - containerTop) - containerPaddingTop;
  return Math.max(0, Math.round(raw));
}
