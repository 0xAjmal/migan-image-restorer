import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { COLOR_SLIDER_GROUPS, formatSignedValue } from "../utils/colorSliders";
import { DEFAULT_ADJUSTMENTS, type AdjustmentValues } from "../utils/imageOps";
import { ColorToneControls } from "./ColorToneControls";

describe("colorSliders metadata and formatSignedValue", () => {
  it("defines all 14 numeric sliders across Tone Recovery and Basic/Effects groups", () => {
    expect(COLOR_SLIDER_GROUPS).toHaveLength(2);
    expect(COLOR_SLIDER_GROUPS[0].label).toBe("Tone Recovery");
    expect(COLOR_SLIDER_GROUPS[0].sliders.map(s => s.key)).toEqual([
      "shadows",
      "highlights",
      "whites",
      "blacks",
      "vibrance"
    ]);
    expect(COLOR_SLIDER_GROUPS[1].label).toBeUndefined();
    expect(COLOR_SLIDER_GROUPS[1].sliders.map(s => s.key)).toEqual([
      "brightness",
      "contrast",
      "saturation",
      "exposure",
      "temperature",
      "tint",
      "vignette",
      "blur",
      "pixelate"
    ]);
  });

  it("formats signed values with + for positive numbers only", () => {
    expect(formatSignedValue(12)).toBe("+12");
    expect(formatSignedValue(0)).toBe("0");
    expect(formatSignedValue(-18)).toBe("-18");
  });
});

describe("ColorToneControls", () => {
  const modifiedAdj: AdjustmentValues = {
    ...DEFAULT_ADJUSTMENTS,
    shadows: 15,
    highlights: -10,
    temperature: 25,
    vignette: 30,
    blur: 4,
    pixelate: 8
  };

  it("renders single-image column layout with signed values, Temp label, and .changed highlights", () => {
    const html = renderToStaticMarkup(
      <ColorToneControls
        adjustments={modifiedAdj}
        onChange={() => {}}
        layout="column"
        showChangedHighlight
        formatSigned
      />
    );

    expect(html.match(/class="tone-group"/g)).toHaveLength(2);
    expect(html.match(/class="adj-sliders-col"/g)).toHaveLength(2);
    expect(html.match(/class="tone-group-label"/g)).toHaveLength(1);
    expect(html).toContain('<div class="tone-group-label">Tone Recovery</div>');
    expect(html.match(/class="slider-field"/g)).toHaveLength(14);
    expect(html.match(/<input type="range"/g)).toHaveLength(14);

    // Signed formatting and .changed highlights
    expect(html).toContain('<span>Shadows <b class="changed">+15</b></span>');
    expect(html).toContain('<span>Highlights <b class="changed">-10</b></span>');
    expect(html).toContain("<span>Whites <b>0</b></span>");
    expect(html).toContain('<span>Temp <b class="changed">+25</b></span>');
    expect(html).toContain('<span>Vignette <b class="changed">30%</b></span>');
    expect(html).toContain('<span>Blur <b class="changed">4px</b></span>');
    expect(html).toContain('<span>Pixelate <b class="changed">8px</b></span>');
    expect(html).not.toContain("Warmth");
    expect(html).not.toContain("disabled");

    // Bounds for non-standard sliders
    expect(html).toContain('min="0" max="100" value="30"');
    expect(html).toContain('min="0" max="20" value="4"');
    expect(html).toContain('min="1" max="40" value="8"');
  });

  it("does not highlight pixelate at its default value of 1", () => {
    const html = renderToStaticMarkup(
      <ColorToneControls
        adjustments={DEFAULT_ADJUSTMENTS}
        onChange={() => {}}
        layout="column"
        showChangedHighlight
        formatSigned
      />
    );

    expect(html).toContain("<span>Pixelate <b>1px</b></span>");
    expect(html).not.toContain('class="changed"');
  });

  it("renders batch grid layout with Warmth override, raw numbers, no .changed, and disabled propagation", () => {
    const html = renderToStaticMarkup(
      <ColorToneControls
        adjustments={modifiedAdj}
        onChange={() => {}}
        layout="grid"
        disabled
        showChangedHighlight={false}
        formatSigned={false}
        labelOverrides={{ temperature: "Warmth" }}
      />
    );

    expect(html).not.toContain('class="tone-group"');
    expect(html).not.toContain('class="adj-sliders-col"');
    expect(html).not.toContain('class="slider-field"');
    expect(html).not.toContain('class="changed"');
    expect(html.match(/class="tone-group-label"/g)).toHaveLength(1);
    expect(html).toContain('<div class="tone-group-label">Tone Recovery</div>');
    expect(html.match(/class="adj-sliders"/g)).toHaveLength(2);
    expect(html.match(/<input type="range"/g)).toHaveLength(14);
    expect(html.match(/disabled=""/g)).toHaveLength(14);

    // Unformatted values, Warmth label, and units preserved
    expect(html).toContain("Shadows <b>15</b>");
    expect(html).toContain("Highlights <b>-10</b>");
    expect(html).toContain("Warmth <b>25</b>");
    expect(html).toContain("Vignette <b>30%</b>");
    expect(html).toContain("Blur <b>4px</b>");
    expect(html).toContain("Pixelate <b>8px</b>");
    expect(html).not.toContain(">+15<");
    expect(html).not.toContain(">+25<");
    expect(html).not.toContain("Temp ");
  });
});
