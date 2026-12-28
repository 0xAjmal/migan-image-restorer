import { describe, expect, it } from "vitest";
import { computeHorizontalScrollCueState } from "./navScrollCue";

describe("computeHorizontalScrollCueState", () => {
  it("returns false for both cues when content fits without overflow", () => {
    expect(
      computeHorizontalScrollCueState({
        scrollLeft: 0,
        clientWidth: 600,
        scrollWidth: 600
      })
    ).toEqual({ canScrollLeft: false, canScrollRight: false });

    expect(
      computeHorizontalScrollCueState({
        scrollLeft: 0,
        clientWidth: 600,
        scrollWidth: 601.5
      })
    ).toEqual({ canScrollLeft: false, canScrollRight: false });
  });

  it("shows only right cue when overflow exists at scroll start", () => {
    expect(
      computeHorizontalScrollCueState({
        scrollLeft: 0,
        clientWidth: 374,
        scrollWidth: 560
      })
    ).toEqual({ canScrollLeft: false, canScrollRight: true });
  });

  it("shows both cues when scrolled into the middle", () => {
    expect(
      computeHorizontalScrollCueState({
        scrollLeft: 80,
        clientWidth: 374,
        scrollWidth: 560
      })
    ).toEqual({ canScrollLeft: true, canScrollRight: true });
  });

  it("shows only left cue when scrolled to the end within threshold", () => {
    expect(
      computeHorizontalScrollCueState({
        scrollLeft: 185,
        clientWidth: 374,
        scrollWidth: 560
      })
    ).toEqual({ canScrollLeft: true, canScrollRight: false });
  });
});
