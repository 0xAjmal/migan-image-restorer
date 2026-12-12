import { describe, expect, it } from "vitest";
import { computeScrollTopForCard, shouldShowPinnedEditHistogram } from "./editInspector";

describe("shouldShowPinnedEditHistogram", () => {
  it("shows pinned histogram when Color & Tone is active on Basic or HSL", () => {
    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "color",
        colorTab: "basic",
        hasUncommittedAdj: false
      })
    ).toBe(true);

    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "color",
        colorTab: "hsl",
        hasUncommittedAdj: false
      })
    ).toBe(true);
  });

  it("hides pinned histogram when Color & Tone is active on Levels or Curves", () => {
    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "color",
        colorTab: "levels",
        hasUncommittedAdj: false
      })
    ).toBe(false);

    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "color",
        colorTab: "levels",
        hasUncommittedAdj: true
      })
    ).toBe(false);

    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "color",
        colorTab: "curves",
        hasUncommittedAdj: false
      })
    ).toBe(false);

    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "color",
        colorTab: "curves",
        hasUncommittedAdj: true
      })
    ).toBe(false);
  });

  it("keeps pinned histogram visible when uncommitted edits exist under another Edit section", () => {
    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "crop",
        colorTab: "levels",
        hasUncommittedAdj: true
      })
    ).toBe(true);

    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "resize",
        colorTab: "curves",
        hasUncommittedAdj: true
      })
    ).toBe(true);

    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: null,
        colorTab: "basic",
        hasUncommittedAdj: true
      })
    ).toBe(true);
  });

  it("hides pinned histogram when another Edit section is open with no uncommitted edits", () => {
    expect(
      shouldShowPinnedEditHistogram({
        activeEditSection: "crop",
        colorTab: "basic",
        hasUncommittedAdj: false
      })
    ).toBe(false);
  });
});

describe("computeScrollTopForCard", () => {
  it("aligns the card top to the scroll container top padding", () => {
    // Container starts at y=200 with 14px padding; card is at y=364 while scrollTop=0
    expect(computeScrollTopForCard(0, 364, 200, 14)).toBe(150);
  });

  it("accounts for existing scrollTop offset", () => {
    // Already scrolled by 40px, card is at y=324, container at y=200, padding 14
    expect(computeScrollTopForCard(40, 324, 200, 14)).toBe(150);
  });

  it("clamps negative targets to 0", () => {
    expect(computeScrollTopForCard(0, 205, 200, 14)).toBe(0);
  });
});
