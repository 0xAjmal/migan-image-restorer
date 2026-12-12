import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDefaultHsl, HSL_BAND_KEYS } from "../utils/imageOps";
import { HslPanel, resetHslBandMode } from "./HslPanel";

describe("HslPanel double-click reset", () => {
  it("renders double-click reset tooltips on all 8 band labels and range inputs", () => {
    const hsl = createDefaultHsl();
    hsl.red.s = 35;
    hsl.blue.s = -20;

    const html = renderToStaticMarkup(
      <HslPanel hsl={hsl} onHslChange={() => {}} />
    );

    const spanMatches = html.match(/<span\b[^>]*title="Double-click to reset"[^>]*>/g) ?? [];
    const inputMatches = html.match(/<input\b[^>]*type="range"[^>]*title="Double-click to reset"[^>]*>/g) ?? [];

    expect(spanMatches).toHaveLength(HSL_BAND_KEYS.length);
    expect(inputMatches).toHaveLength(HSL_BAND_KEYS.length);
  });

  it("resets only the targeted band and active mode while leaving other modes and bands intact", () => {
    const hsl = createDefaultHsl();
    hsl.red = { h: 15, s: 40, l: -12 };
    hsl.green = { h: -10, s: 25, l: 8 };

    const afterSatReset = resetHslBandMode(hsl, "red", "s");
    expect(afterSatReset).not.toBeNull();
    expect(afterSatReset!.red).toEqual({ h: 15, s: 0, l: -12 });
    expect(afterSatReset!.green).toEqual({ h: -10, s: 25, l: 8 });

    const afterHueReset = resetHslBandMode(afterSatReset!, "red", "h");
    expect(afterHueReset).not.toBeNull();
    expect(afterHueReset!.red).toEqual({ h: 0, s: 0, l: -12 });
    expect(afterHueReset!.green).toEqual({ h: -10, s: 25, l: 8 });

    const afterLumReset = resetHslBandMode(afterHueReset!, "red", "l");
    expect(afterLumReset).not.toBeNull();
    expect(afterLumReset!.red).toEqual({ h: 0, s: 0, l: 0 });
    expect(afterLumReset!.green).toEqual({ h: -10, s: 25, l: 8 });
  });

  it("returns null when the targeted band is already at its default value", () => {
    const hsl = createDefaultHsl();
    hsl.blue.s = 30;

    expect(resetHslBandMode(hsl, "red", "s")).toBeNull();
    expect(resetHslBandMode(hsl, "blue", "h")).toBeNull();
    expect(resetHslBandMode(hsl, "blue", "l")).toBeNull();
  });
});
