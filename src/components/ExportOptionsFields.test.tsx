import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatMetadataPolicyDescription } from "../utils/imageMetadata";
import {
  AVIF_SPEED_OPTIONS,
  EXPORT_FORMAT_OPTIONS,
  EXPORT_TARGET_SIZE_OPTIONS,
  ExportFormatField,
  ExportOptionsFields,
  METADATA_POLICY_OPTIONS,
  type ExportOptionsFieldsProps
} from "./ExportOptionsFields";

function renderOptions(overrides: Partial<ExportOptionsFieldsProps> = {}): string {
  return renderToStaticMarkup(
    <ExportOptionsFields
      format="image/webp"
      quality={90}
      onQualityChange={() => {}}
      avifSpeed="balanced"
      onAvifSpeedChange={() => {}}
      avifBackend={null}
      targetKb=""
      onTargetKbChange={() => {}}
      bgMode="transparent"
      onBgModeChange={() => {}}
      customBg="#ffffff"
      onCustomBgChange={() => {}}
      metadataPolicy="strip_gps"
      onMetadataPolicyChange={() => {}}
      {...overrides}
    />
  );
}

describe("ExportFormatField", () => {
  it("renders all four format options and omits WebP print hint by default", () => {
    const html = renderToStaticMarkup(
      <ExportFormatField format="image/png" onChange={() => {}} />
    );

    expect(html).toContain('class="field"');
    for (const option of EXPORT_FORMAT_OPTIONS) {
      expect(html).toContain(`value="${option.value}"`);
      expect(html).toContain(option.label);
    }
    expect(html).not.toContain("WebP has no native DPI header");
  });

  it("renders WebP print hint, aria-label, and disabled state when configured", () => {
    const html = renderToStaticMarkup(
      <ExportFormatField
        format="image/webp"
        disabled
        showWebpPrintHint
        ariaLabel="Export format"
        onChange={() => {}}
      />
    );

    expect(html).toContain('aria-label="Export format"');
    expect(html).toContain("disabled");
    expect(html).toContain(
      "WebP has no native DPI header and relies on optional EXIF metadata. Use JPEG or PNG for print labs."
    );
  });

  it("renders capability-driven print DPI hint when printDpiHint is provided", () => {
    const html = renderToStaticMarkup(
      <ExportFormatField
        format="image/avif"
        printDpiHint="AVIF has no embedded DPI header. Use JPEG or PNG for print labs."
        onChange={() => {}}
      />
    );

    expect(html).toContain(
      "AVIF has no embedded DPI header. Use JPEG or PNG for print labs."
    );
  });
});

describe("ExportOptionsFields", () => {
  it("omits quality slider and disables target file size for lossless PNG", () => {
    const html = renderOptions({ format: "image/png", targetKb: "500" });

    expect(html).not.toContain('type="range"');
    expect(html).toContain('class="field field-disabled"');
    expect(html).toContain(
      "Lossless PNG does not support size limits. Switch to JPEG, WebP, or AVIF."
    );
    const targetSelect = html.match(/<select[^>]*>[\s\S]*?No limit[\s\S]*?<\/select>/);
    expect(targetSelect?.[0]).toContain("disabled");
    for (const option of EXPORT_TARGET_SIZE_OPTIONS) {
      expect(html).toContain(option.label);
    }
  });

  it("renders quality slider in field or slider variant and disables transparency for JPEG", () => {
    const fieldHtml = renderOptions({
      format: "image/jpeg",
      quality: 84,
      bgMode: "white",
      qualityVariant: "field",
      sourceHasTransparency: false
    });
    expect(fieldHtml).toContain('class="field full"');
    expect(fieldHtml).toContain("Quality (84%)");
    expect(fieldHtml).toContain("Keep rendered backdrop");
    expect(fieldHtml).toContain(
      '<option value="transparent" disabled="">Keep rendered backdrop</option>'
    );
    expect(fieldHtml).toContain(
      "JPEG does not support transparency. Transparent areas use a solid fill."
    );

    const sliderHtml = renderOptions({
      format: "image/jpeg",
      quality: 76,
      bgMode: "white",
      qualityVariant: "slider",
      sourceHasTransparency: true
    });
    expect(sliderHtml).toContain('class="slider-field"');
    expect(sliderHtml).toContain("<span>Quality <b>76%</b></span>");
    expect(sliderHtml).toContain(
      '<option value="transparent" disabled="">Preserve transparency</option>'
    );

    const jpegTransparentFallbackHtml = renderOptions({
      format: "image/jpeg",
      bgMode: "transparent"
    });
    expect(jpegTransparentFallbackHtml).toContain(
      '<option value="white" selected="">White</option>'
    );
  });

  it("propagates disabled state to range, select, button, and custom color controls", () => {
    const html = renderOptions({
      format: "image/avif",
      avifBackend: "wasm",
      bgMode: "custom",
      disabled: true
    });
    expect(html).toContain('type="range" min="10" max="100" disabled=""');
    expect(html).toContain('type="color" disabled=""');
    const buttons = Array.from(html.matchAll(/<button\b[^>]*>/g), m => m[0]);
    expect(buttons).toHaveLength(3);
    for (const btn of buttons) {
      expect(btn).toContain("disabled");
    }
    const selects = Array.from(html.matchAll(/<select\b[^>]*>/g), m => m[0]);
    expect(selects).toHaveLength(3);
    for (const sel of selects) {
      expect(sel).toContain("disabled");
    }
  });

  it("renders AVIF encoder speed controls and backend hints for wasm, native, and detecting states", () => {
    const wasmHtml = renderOptions({
      format: "image/avif",
      avifBackend: "wasm",
      avifSpeed: "smallest",
      avifSpeedAriaLabel: "Batch AVIF encoding speed"
    });
    expect(wasmHtml).toContain('class="avif-encoder-panel"');
    expect(wasmHtml).toContain('aria-label="Batch AVIF encoding speed"');
    expect(wasmHtml).toContain("On-device WASM encoder · runs in background worker");
    for (const speed of AVIF_SPEED_OPTIONS) {
      expect(wasmHtml).toContain(`>${speed.label}</button>`);
    }
    expect(wasmHtml).toContain('class="active" aria-pressed="true">Smallest</button>');
    expect(wasmHtml).toContain('aria-pressed="false">Fast</button>');
    expect(wasmHtml).toContain('aria-pressed="false">Balanced</button>');

    const nativeHtml = renderOptions({ format: "image/avif", avifBackend: "native" });
    expect(nativeHtml).toContain("Native browser encoder");
    expect(nativeHtml).not.toContain("avif-speed-row");

    const detectingHtml = renderOptions({ format: "image/avif", avifBackend: null });
    expect(detectingHtml).toContain("Detecting AVIF encoder…");
    expect(detectingHtml).not.toContain("avif-speed-row");
  });

  it("renders default custom color input or custom render slot when bgMode is custom", () => {
    const defaultHtml = renderOptions({ bgMode: "custom", customBg: "#123456" });
    expect(defaultHtml).toContain("Custom color");
    expect(defaultHtml).toContain('type="color"');
    expect(defaultHtml).toContain('value="#123456"');

    const slotHtml = renderOptions({
      bgMode: "custom",
      renderCustomColor: () => (
        <div className="row-inputs">
          <input type="text" aria-label="Custom backdrop hex input" value="#abcdef" readOnly />
        </div>
      )
    });
    expect(slotHtml).toContain('class="row-inputs"');
    expect(slotHtml).toContain('aria-label="Custom backdrop hex input"');
    expect(slotHtml).not.toContain('type="color"');
  });

  it("derives the Background / Alpha select accessible name from its visible label without an aria-label override", () => {
    const html = renderOptions({ bgMode: "white" });
    const bgLabelMatch = html.match(
      /<label class="field">Background \/ Alpha<select([^>]*)>/
    );
    expect(bgLabelMatch).not.toBeNull();
    expect(bgLabelMatch?.[1]).not.toContain("aria-label=");
  });

  it("renders metadata policy options and format-specific policy hints", () => {
    for (const policy of METADATA_POLICY_OPTIONS) {
      const html = renderOptions({
        format: "image/jpeg",
        metadataPolicy: policy.value,
        metadataAriaLabel: "Batch metadata policy",
        metadataFieldClassName: "field"
      });
      expect(html).toContain('aria-label="Batch metadata policy"');
      expect(html).toContain(policy.label);
      expect(html).toContain(formatMetadataPolicyDescription(policy.value, "image/jpeg"));
    }
  });
});
