import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = dirname(fileURLToPath(import.meta.url));
const appTsx = readFileSync(resolve(srcDir, "App.tsx"), "utf8");
const batchWorkspaceTsx = readFileSync(resolve(srcDir, "components/BatchWorkspace.tsx"), "utf8");

function collectTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsxFiles(fullPath));
    } else if (entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Normalizes text for WCAG 2.5.3 Label in Name comparison: lowercases,
 * strips non-alphanumeric symbol punctuation, and collapses whitespace.
 */
function normalizeLabelText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Returns true when an explicit aria-label satisfies WCAG 2.5.3 Label in Name
 * for the given visible button text (visible words appear contiguously in order).
 */
export function ariaLabelMatchesVisibleText(ariaLabel: string, visibleText: string): boolean {
  const normVisible = normalizeLabelText(visibleText);
  if (!normVisible) return true; // icon-only or symbol-only button
  const normAria = normalizeLabelText(ariaLabel);
  return normAria.includes(normVisible);
}

/**
 * Extracts the opening tag and inner JSX of every `<button ...>...</button>` in
 * a TSX source file, handling `>` inside JSX expression attributes (such as
 * arrow functions `onClick={() => ...}`).
 */
function extractJsxButtons(source: string): Array<{ line: number; openTag: string; inner: string }> {
  const buttons: Array<{ line: number; openTag: string; inner: string }> = [];
  const openRe = /<button\b/g;
  let match: RegExpExecArray | null;

  while ((match = openRe.exec(source)) !== null) {
    const start = match.index;
    let i = start + "<button".length;
    let braceDepth = 0;
    let quote: string | null = null;
    let openTagEnd = -1;

    while (i < source.length) {
      const ch = source[i];
      if (quote) {
        if (ch === "\\" && quote !== "`") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else {
        if (ch === '"' || ch === "'" || ch === "`") {
          quote = ch;
        } else if (ch === "{") {
          braceDepth++;
        } else if (ch === "}") {
          braceDepth = Math.max(0, braceDepth - 1);
        } else if (ch === ">" && braceDepth === 0) {
          openTagEnd = i;
          break;
        }
      }
      i++;
    }

    if (openTagEnd === -1) continue;
    const openTag = source.slice(start, openTagEnd + 1);
    if (openTag.endsWith("/>")) continue;

    const closeIdx = source.indexOf("</button>", openTagEnd + 1);
    if (closeIdx === -1) continue;

    const inner = source.slice(openTagEnd + 1, closeIdx);
    const line = source.slice(0, start).split("\n").length;
    buttons.push({ line, openTag, inner });
  }

  return buttons;
}

function extractStaticVisibleText(innerJsx: string): string {
  // Strip aria-hidden subtrees, SrOnly / .sr-only subtrees, JSX comments, and JSX expressions
  const stripped = innerJsx
    .replace(/<SrOnly\b[^>]*>[\s\S]*?<\/SrOnly>/g, " ")
    .replace(/<span\b[^>]*className="[^"]*\bsr-only\b[^"]*"[^>]*>[\s\S]*?<\/span>/g, " ")
    .replace(/<([a-zA-Z0-9]+)\b[^>]*aria-hidden="true"[^>]*\/>/g, " ")
    .replace(/<([a-zA-Z0-9]+)\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, " ")
    .replace(/<svg\b[\s\S]*?<\/svg>/g, " ")
    .replace(/\{[^}]*\}/g, " ")
    .replace(/<[^>]+>/g, " ");

  return stripped.replace(/\s+/g, " ").trim();
}

function extractStaticAriaLabel(openTag: string): string | null {
  const doubleQuoted = openTag.match(/\baria-label="([^"]+)"/);
  if (doubleQuoted) return doubleQuoted[1];

  const templateLiteral = openTag.match(/\baria-label=\{`([^`]+)`\}/);
  if (templateLiteral) {
    // Replace `${...}` interpolations with a placeholder token so split visible labels are still caught
    return templateLiteral[1].replace(/\$\{[^}]+\}/g, " PLACEHOLDER ");
  }

  return null;
}

describe("WCAG 2.5.3 Label in Name button accessibility", () => {
  it("derives .brand.brand-home-btn accessible name from DOM text with SrOnly context", () => {
    const brandButtons = extractJsxButtons(appTsx).filter(b =>
      b.openTag.includes("brand-home-btn")
    );
    expect(brandButtons).toHaveLength(1);

    const [btn] = brandButtons;
    expect(btn.openTag).not.toContain("aria-label=");
    expect(btn.inner).toContain("<strong>{APP_BRAND_UPPERCASE}</strong>");
    expect(btn.inner).toContain("<SrOnly>, go to homepage and recent projects</SrOnly>");
    expect(btn.inner).toContain('<span aria-hidden="true">LOCAL IMAGE EDITOR · ON-DEVICE AI</span>');
  });

  it("derives .batch-studio-btn accessible name from DOM text with SrOnly filename suffix", () => {
    const studioButtons = extractJsxButtons(batchWorkspaceTsx).filter(b =>
      b.openTag.includes("batch-studio-btn")
    );
    expect(studioButtons).toHaveLength(1);

    const [btn] = studioButtons;
    expect(btn.openTag).not.toContain("aria-label=");
    expect(btn.inner).toContain("Open in Studio<SrOnly>: {item.name}</SrOnly>");
  });

  it("detects label-content-name-mismatch violations accurately", () => {
    expect(ariaLabelMatchesVisibleText("Open done.png in Studio", "Open in Studio")).toBe(false);
    expect(ariaLabelMatchesVisibleText("Go to homepage and recent projects", "KROMA STUDIO")).toBe(false);
    expect(ariaLabelMatchesVisibleText("Preview photo.png", "Preview")).toBe(true);
    expect(ariaLabelMatchesVisibleText("Cancel model download", "Cancel")).toBe(true);
    expect(ariaLabelMatchesVisibleText("Close dialog", "✕")).toBe(true);
  });

  it("has zero buttons across src/**/*.tsx whose static aria-label omits or splits visible text", () => {
    const mismatches: string[] = [];

    for (const file of collectTsxFiles(srcDir)) {
      const source = readFileSync(file, "utf8");
      for (const btn of extractJsxButtons(source)) {
        const ariaLabel = extractStaticAriaLabel(btn.openTag);
        if (!ariaLabel) continue;

        const visibleText = extractStaticVisibleText(btn.inner);
        if (!visibleText) continue;

        if (!ariaLabelMatchesVisibleText(ariaLabel, visibleText)) {
          mismatches.push(
            `${relative(srcDir, file)}:${btn.line} — visible "${visibleText}" not contained in aria-label "${ariaLabel}"`
          );
        }
      }
    }

    expect(mismatches).toEqual([]);
  });
});
