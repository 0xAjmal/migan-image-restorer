import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ImportOptionsModal } from "./ImportOptionsModal";

describe("ImportOptionsModal", () => {
  it("renders dialog markup for RAW, TIFF, and SVG import options", () => {
    const rawHtml = renderToStaticMarkup(
      <ImportOptionsModal
        file={new File([new Uint8Array(16)], "sample.dng", { type: "image/x-adobe-dng" })}
        kind="raw"
        onCancel={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(rawHtml).toContain('role="dialog"');
    expect(rawHtml).toContain("Import Camera RAW");
    expect(rawHtml).toContain("Open Image");

    const tiffHtml = renderToStaticMarkup(
      <ImportOptionsModal
        file={new File([new Uint8Array(16)], "scan.tif", { type: "image/tiff" })}
        kind="tiff"
        onCancel={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(tiffHtml).toContain("Import TIFF Image");

    const svgHtml = renderToStaticMarkup(
      <ImportOptionsModal
        file={new File(["<svg></svg>"], "vector.svg", { type: "image/svg+xml" })}
        kind="svg"
        onCancel={() => {}}
        onConfirm={() => {}}
      />
    );
    expect(svgHtml).toContain("Import SVG Vector");
  });

  it("reuses shared focusTrap helpers without a local FOCUSABLE_SELECTOR", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/ImportOptionsModal.tsx"),
      "utf8"
    );

    expect(source).not.toContain("FOCUSABLE_SELECTOR");
    expect(source).toContain('from "../utils/focusTrap"');
    expect(source).toContain("trapFocusOnTab");
    expect(source).toContain("resolveReturnFocusTarget");
  });
});
