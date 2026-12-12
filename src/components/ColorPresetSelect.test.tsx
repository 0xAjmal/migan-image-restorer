import type { ChangeEvent, ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BUILT_IN_PRESETS, type ColorPreset } from "../utils/colorPresets";
import { DEFAULT_ADJUSTMENTS, type AdjustmentValues } from "../utils/imageOps";
import { ColorPresetSelect } from "./ColorPresetSelect";

const CUSTOM_PRESET: ColorPreset = {
  id: "custom-warm-film",
  name: "Warm Film",
  builtIn: false,
  adjustments: {
    ...DEFAULT_ADJUSTMENTS,
    temperature: 14,
    contrast: 8
  }
};

describe("ColorPresetSelect", () => {
  it("renders single-image mode with Default label and Built-in Presets only when no saved presets exist", () => {
    const html = renderToStaticMarkup(
      <ColorPresetSelect
        adjustments={DEFAULT_ADJUSTMENTS}
        presets={[...BUILT_IN_PRESETS]}
        value=""
        ariaLabel="Color preset"
        defaultLabel="Default"
        customLabel="Custom"
        onSelectDefault={() => {}}
        onSelectPreset={() => {}}
      />
    );

    expect(html).toContain('aria-label="Color preset"');
    expect(html).not.toContain("class=");
    expect(html).not.toContain("disabled");
    expect(html).toContain('<option value="" selected="">Default</option>');
    expect(html).toContain('<optgroup label="Built-in Presets">');
    expect(html).toContain(`<option value="${BUILT_IN_PRESETS[0].id}">${BUILT_IN_PRESETS[0].name}</option>`);
    expect(html).not.toContain("Saved Presets");
  });

  it("renders Custom label and Saved Presets optgroup when custom presets exist", () => {
    const customAdj: AdjustmentValues = { ...DEFAULT_ADJUSTMENTS, brightness: 17 };
    const html = renderToStaticMarkup(
      <ColorPresetSelect
        adjustments={customAdj}
        presets={[...BUILT_IN_PRESETS, CUSTOM_PRESET]}
        value=""
        ariaLabel="Color preset"
        defaultLabel="Default"
        customLabel="Custom"
        onSelectDefault={() => {}}
        onSelectPreset={() => {}}
      />
    );

    expect(html).toContain('<option value="" selected="">Custom</option>');
    expect(html).toContain('<optgroup label="Built-in Presets">');
    expect(html).toContain('<optgroup label="Saved Presets">');
    expect(html).toContain('<option value="custom-warm-film">Warm Film</option>');
  });

  it("renders batch mode with full-select class, disabled state, batch labels, and auto-matched preset value", () => {
    const presets = [...BUILT_IN_PRESETS, CUSTOM_PRESET];

    const defaultHtml = renderToStaticMarkup(
      <ColorPresetSelect
        adjustments={DEFAULT_ADJUSTMENTS}
        presets={presets}
        ariaLabel="Batch color preset"
        className="full-select"
        disabled
        defaultLabel="Preset: Default"
        customLabel="Preset: Custom"
        onSelectDefault={() => {}}
        onSelectPreset={() => {}}
      />
    );

    expect(defaultHtml).toContain('aria-label="Batch color preset"');
    expect(defaultHtml).toContain('class="full-select"');
    expect(defaultHtml).toContain('disabled=""');
    expect(defaultHtml).toContain('<option value="" selected="">Preset: Default</option>');

    const matchedHtml = renderToStaticMarkup(
      <ColorPresetSelect
        adjustments={CUSTOM_PRESET.adjustments}
        presets={presets}
        ariaLabel="Batch color preset"
        className="full-select"
        disabled={false}
        defaultLabel="Preset: Default"
        customLabel="Preset: Custom"
        onSelectDefault={() => {}}
        onSelectPreset={() => {}}
      />
    );

    expect(matchedHtml).not.toContain("disabled");
    expect(matchedHtml).toContain('<option value="">Preset: Custom</option>');
    expect(matchedHtml).toContain('<option value="custom-warm-film" selected="">Warm Film</option>');
  });

  it("sanitizes preset adjustments on selection and invokes onSelectDefault on empty value", () => {
    const onSelectDefault = vi.fn();
    const onSelectPreset = vi.fn();
    const outOfRangePreset: ColorPreset = {
      id: "custom-clamped",
      name: "Out of Range",
      builtIn: false,
      adjustments: {
        ...DEFAULT_ADJUSTMENTS,
        brightness: 999,
        pixelate: 0
      }
    };

    const selectEl = ColorPresetSelect({
      adjustments: DEFAULT_ADJUSTMENTS,
      presets: [...BUILT_IN_PRESETS, outOfRangePreset],
      ariaLabel: "Color preset",
      defaultLabel: "Default",
      customLabel: "Custom",
      onSelectDefault,
      onSelectPreset
    }) as ReactElement<{ onChange: (e: ChangeEvent<HTMLSelectElement>) => void }>;

    selectEl.props.onChange({ target: { value: "" } } as ChangeEvent<HTMLSelectElement>);
    expect(onSelectDefault).toHaveBeenCalledTimes(1);
    expect(onSelectPreset).not.toHaveBeenCalled();

    selectEl.props.onChange({ target: { value: "custom-clamped" } } as ChangeEvent<HTMLSelectElement>);
    expect(onSelectPreset).toHaveBeenCalledTimes(1);
    const [sanitized, preset] = onSelectPreset.mock.calls[0];
    expect(preset).toBe(outOfRangePreset);
    expect(sanitized.brightness).toBe(100);
    expect(sanitized.pixelate).toBe(1);
  });
});
