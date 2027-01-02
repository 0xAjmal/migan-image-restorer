import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkTargetSizes } from "./check-target-size.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const realCssPath = path.resolve(__dirname, "../src/style.css");

const BASE_TOKENS = `
:root {
  --target-min-size: 24px;
}
@media (pointer: coarse) {
  :root {
    --target-min-size: 28px;
  }
}
`;

describe("check-target-size", () => {
  it("passes on the production src/style.css", () => {
    const css = fs.readFileSync(realCssPath, "utf8");
    const result = checkTargetSizes(css);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("rejects hardcoded undersized width/height/min-height/min-width on buttons", () => {
    const css = `
      ${BASE_TOKENS}
      .compact-btn { min-height: 22px; }
      .tiny-remove { width: 18px; height: 18px; }
      .seg button { min-width: 20px; }
    `;
    const result = checkTargetSizes(css, { checkRequiredSelectors: false });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(4);
    expect(result.violations.map((v) => v.selector)).toEqual([
      ".compact-btn",
      ".tiny-remove",
      ".tiny-remove",
      ".seg button",
    ]);
  });

  it("rejects resetting min-width: 0 and min-height: 0 on interactive buttons", () => {
    const css = `
      ${BASE_TOKENS}
      .tray-remove { min-width: 0; min-height: 0; width: var(--target-min-size); height: var(--target-min-size); }
    `;
    const result = checkTargetSizes(css, { checkRequiredSelectors: false });
    expect(result.ok).toBe(false);
    expect(result.violations[0].message).toContain("min-width: 0 and min-height: 0");
  });

  it("allows flex-truncating min-width: 0 on full-width text buttons that set min-height", () => {
    const css = `
      ${BASE_TOKENS}
      .row-title-btn { flex: 1; min-width: 0; min-height: var(--target-min-size); }
      .nav-tab-dot { width: 6px; height: 6px; }
      .segment-pill-sep { width: 1px; height: 18px; }
    `;
    const result = checkTargetSizes(css, { checkRequiredSelectors: false });
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("catches undersized rules inside @media blocks", () => {
    const css = `
      ${BASE_TOKENS}
      @media (max-width: 768px) {
        .mobile-tab { min-height: 20px; }
      }
    `;
    const result = checkTargetSizes(css, { checkRequiredSelectors: false });
    expect(result.ok).toBe(false);
    expect(result.violations[0].selector).toBe(".mobile-tab");
  });
});
