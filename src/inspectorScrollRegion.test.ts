import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = dirname(fileURLToPath(import.meta.url));
const appTsx = readFileSync(resolve(srcDir, "App.tsx"), "utf8");
const styleCss = readFileSync(resolve(srcDir, "style.css"), "utf8");

const EXPECTED_INSPECTOR_LABELS = [
  "Restore inspector controls",
  "Edit inspector controls",
  "Outpaint inspector controls",
  "Enhance inspector controls",
  "Cutout inspector controls"
];

describe("Inspector scroll region keyboard accessibility", () => {
  it("makes every .insp-scroll container a keyboard-focusable named region", () => {
    const matches = Array.from(
      appTsx.matchAll(/<div\b[^>]*className="[^"]*\binsp-scroll\b[^"]*"[^>]*>/g),
      m => m[0]
    );

    expect(matches).toHaveLength(EXPECTED_INSPECTOR_LABELS.length);

    const labels: string[] = [];
    for (const tag of matches) {
      expect(tag).toContain("tabIndex={0}");
      expect(tag).toContain('role="region"');
      const labelMatch = tag.match(/aria-label="([^"]+)"/);
      expect(labelMatch).not.toBeNull();
      labels.push(labelMatch![1]);
    }

    expect(labels).toEqual(EXPECTED_INSPECTOR_LABELS);
  });

  it("overrides .insp-scroll:focus-visible with an inset two-color focus indicator", () => {
    const globalRuleIdx = styleCss.indexOf("[tabindex]:focus-visible");
    const overrideMatch = styleCss.match(/\.insp-scroll:focus-visible\s*\{([^}]+)\}/);

    expect(globalRuleIdx).toBeGreaterThan(-1);
    expect(overrideMatch).not.toBeNull();
    expect(overrideMatch!.index!).toBeGreaterThan(globalRuleIdx);

    const declarations = overrideMatch![1];
    expect(declarations).toMatch(/outline:\s*2px\s+solid\s+var\(--focus-ring\)/);
    expect(declarations).toMatch(/outline-offset:\s*-\d+px/);
    expect(declarations).toMatch(/box-shadow:\s*inset\s+0\s+0\s+0\s+2px\s+var\(--focus-offset-bg\)/);
  });
});
