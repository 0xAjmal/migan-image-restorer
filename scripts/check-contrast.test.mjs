import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compositeHexOver,
  contrastRatio,
  findDuplicateColorDeclarations,
  parseRootTokens,
} from "./check-contrast.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const styleCssPath = path.resolve(__dirname, "../src/style.css");

describe("findDuplicateColorDeclarations", () => {
  it("flags duplicate color, background, and background-color declarations in a rule block", () => {
    const css = `
.gen-shortcut-badge {
  background: var(--surface-accent-badge);
  color: var(--text-on-accent);
  color: var(--text-secondary);
}

.card {
  background: var(--surface-card);
  background: var(--surface-panel);
  background-color: var(--surface-card);
  background-color: var(--surface-tool);
}
`;
    const violations = findDuplicateColorDeclarations(css);
    expect(violations).toEqual([
      {
        line: 5,
        previousLine: 4,
        selector: ".gen-shortcut-badge",
        property: "color",
        previousValue: "var(--text-on-accent)",
        value: "var(--text-secondary)",
      },
      {
        line: 10,
        previousLine: 9,
        selector: ".card",
        property: "background",
        previousValue: "var(--surface-card)",
        value: "var(--surface-panel)",
      },
      {
        line: 12,
        previousLine: 11,
        selector: ".card",
        property: "background-color",
        previousValue: "var(--surface-card)",
        value: "var(--surface-tool)",
      },
    ]);
  });

  it("ignores commented-out color and background declarations", () => {
    const css = `
.badge {
  /* color: var(--text-secondary); */
  color: var(--text-on-accent);
  /*
    background: var(--surface-panel);
  */
  background: var(--surface-accent-badge);
}
`;
    expect(findDuplicateColorDeclarations(css)).toEqual([]);
  });

  it("allows progressive-enhancement fallback pairs using modern CSS color functions", () => {
    const css = `
.modern-chip {
  background-color: var(--surface-card);
  background-color: color-mix(in srgb, var(--accent-primary) 20%, transparent);
  color: var(--text-primary);
  color: oklch(0.92 0.02 250);
}
`;
    expect(findDuplicateColorDeclarations(css)).toEqual([]);
  });

  it("does not allow a second progressive-enhancement override or legacy override after a modern value", () => {
    const css = `
.broken-chip {
  color: color-mix(in srgb, var(--text-primary) 80%, transparent);
  color: var(--text-secondary);
}
`;
    const violations = findDuplicateColorDeclarations(css);
    expect(violations).toHaveLength(1);
    expect(violations[0].property).toBe("color");
  });

  it("passes with zero violations on src/style.css", () => {
    const css = fs.readFileSync(styleCssPath, "utf8");
    expect(findDuplicateColorDeclarations(css)).toEqual([]);
  });
});

describe(".gen-shortcut-badge contrast tokens", () => {
  it("meets WCAG 2.2 SC 1.4.3 (>= 4.5:1) at rest and on hover", () => {
    const css = fs.readFileSync(styleCssPath, "utf8");
    const tokens = parseRootTokens(css);

    const restBg = compositeHexOver(tokens["--surface-accent-badge"], tokens["--accent-primary"]);
    const hoverBg = compositeHexOver(tokens["--surface-accent-badge"], tokens["--accent-primary-hover"]);

    expect(contrastRatio(tokens["--text-on-accent"], restBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens["--text-on-accent"], hoverBg)).toBeGreaterThanOrEqual(4.5);
  });
});
