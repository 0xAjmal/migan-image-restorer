import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = dirname(fileURLToPath(import.meta.url));
const appTsx = readFileSync(resolve(srcDir, "App.tsx"), "utf8");
const batchWorkspaceTsx = readFileSync(resolve(srcDir, "components/BatchWorkspace.tsx"), "utf8");
const exportModalTsx = readFileSync(resolve(srcDir, "components/ExportModal.tsx"), "utf8");
const importOptionsModalTsx = readFileSync(
  resolve(srcDir, "components/ImportOptionsModal.tsx"),
  "utf8"
);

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
 * for the given visible text (visible words appear contiguously in order).
 */
export function ariaLabelMatchesVisibleText(ariaLabel: string, visibleText: string): boolean {
  const normVisible = normalizeLabelText(visibleText);
  if (!normVisible) return true; // icon-only or symbol-only control
  const normAria = normalizeLabelText(ariaLabel);
  return normAria.includes(normVisible);
}

/**
 * Finds the closing `>` of a JSX opening tag starting after `<tagName`,
 * handling `>` inside JSX expression attributes (such as arrow functions
 * `onClick={() => ...}`) and quoted string literals.
 */
function findOpenTagEnd(source: string, startIndex: number): number {
  let i = startIndex;
  let braceDepth = 0;
  let quote: string | null = null;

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
        return i;
      }
    }
    i++;
  }

  return -1;
}

interface ExtractedJsxElement {
  line: number;
  start: number;
  end: number;
  openTag: string;
  inner: string;
}

/**
 * Extracts every non-self-closing `<tagName ...>...</tagName>` block in a TSX
 * source file, handling `>` inside JSX expression attributes.
 */
function extractJsxElements(source: string, tagName: string): ExtractedJsxElement[] {
  const elements: ExtractedJsxElement[] = [];
  const openRe = new RegExp(`<${tagName}\\b`, "g");
  const closeTag = `</${tagName}>`;
  let match: RegExpExecArray | null;

  while ((match = openRe.exec(source)) !== null) {
    const start = match.index;
    const openTagEnd = findOpenTagEnd(source, start + tagName.length + 1);
    if (openTagEnd === -1) continue;

    const openTag = source.slice(start, openTagEnd + 1);
    if (openTag.endsWith("/>")) continue;

    const closeIdx = source.indexOf(closeTag, openTagEnd + 1);
    if (closeIdx === -1) continue;

    const inner = source.slice(openTagEnd + 1, closeIdx);
    const line = source.slice(0, start).split("\n").length;
    elements.push({ line, start, end: closeIdx + closeTag.length, openTag, inner });
  }

  return elements;
}

/**
 * Extracts the opening tag and inner JSX of every `<button ...>...</button>` in
 * a TSX source file, handling `>` inside JSX expression attributes (such as
 * arrow functions `onClick={() => ...}`).
 */
function extractJsxButtons(source: string): ExtractedJsxElement[] {
  return extractJsxElements(source, "button");
}

function extractJsxLabels(source: string): ExtractedJsxElement[] {
  return extractJsxElements(source, "label");
}

function extractWrappedFormControls(
  innerJsx: string
): Array<{ tag: "input" | "select" | "textarea"; openTag: string }> {
  const controls: Array<{ tag: "input" | "select" | "textarea"; openTag: string }> = [];
  const controlRe = /<(input|select|textarea)\b/g;
  let match: RegExpExecArray | null;

  while ((match = controlRe.exec(innerJsx)) !== null) {
    const openTagEnd = findOpenTagEnd(innerJsx, match.index + match[0].length);
    if (openTagEnd === -1) continue;
    controls.push({
      tag: match[1] as "input" | "select" | "textarea",
      openTag: innerJsx.slice(match.index, openTagEnd + 1)
    });
  }

  return controls;
}

function stripTagBlocks(source: string, tagPattern: RegExp): string {
  let out = "";
  let i = 0;

  while (i < source.length) {
    tagPattern.lastIndex = i;
    const match = tagPattern.exec(source);
    if (!match) {
      out += source.slice(i);
      break;
    }

    out += source.slice(i, match.index) + " ";
    const openTagEnd = findOpenTagEnd(source, match.index + match[0].length);
    if (openTagEnd === -1) {
      out += source.slice(match.index);
      break;
    }

    const openTag = source.slice(match.index, openTagEnd + 1);
    if (openTag.endsWith("/>")) {
      i = openTagEnd + 1;
      continue;
    }

    const closeTag = `</${match[1]}>`;
    const closeIdx = source.indexOf(closeTag, openTagEnd + 1);
    if (closeIdx === -1) {
      i = openTagEnd + 1;
      continue;
    }

    i = closeIdx + closeTag.length;
  }

  return out;
}

function stripJsxExpressions(source: string): string {
  let out = "";
  let i = 0;

  while (i < source.length) {
    if (source[i] === "{") {
      let depth = 1;
      let quote: string | null = null;
      i++;
      while (i < source.length && depth > 0) {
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
            depth++;
          } else if (ch === "}") {
            depth--;
          }
        }
        i++;
      }
      out += " ";
    } else {
      out += source[i++];
    }
  }

  return out;
}

function stripRemainingTags(source: string): string {
  let out = "";
  let i = 0;

  while (i < source.length) {
    if (source[i] === "<") {
      const end = findOpenTagEnd(source, i + 1);
      if (end !== -1) {
        out += " ";
        i = end + 1;
        continue;
      }
    }
    out += source[i++];
  }

  return out;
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

/**
 * Extracts visible static label text from a `<label>` body, ignoring wrapped
 * form controls, visually hidden `SrOnly` text, `.field-hint` helper text,
 * `aria-hidden` decorations, and dynamic numeric value readouts (`<b>{val} px</b>`).
 */
export function extractLabelVisibleText(innerJsx: string): string {
  let stripped = stripTagBlocks(innerJsx, /<(input|select|textarea|SrOnly|svg)\b/g);
  stripped = stripped
    .replace(/<span\b[^>]*className="[^"]*\b(sr-only|field-hint)\b[^"]*"[^>]*>[\s\S]*?<\/span>/g, " ")
    .replace(/<([a-zA-Z0-9]+)\b[^>]*aria-hidden="true"[^>]*\/>/g, " ")
    .replace(/<([a-zA-Z0-9]+)\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, " ")
    // Strip dynamic readout elements (e.g. `<b>{val} px</b>`, `<code>{hex}</code>`)
    .replace(/<(b|code)\b[^>]*>[\s\S]*?\{[\s\S]*?\}[\s\S]*?<\/\1>/g, " ");

  stripped = stripJsxExpressions(stripped);
  stripped = stripRemainingTags(stripped);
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

export function findFormControlLabelMismatches(source: string, fileLabel = "source.tsx"): string[] {
  const mismatches: string[] = [];

  for (const label of extractJsxLabels(source)) {
    const visibleText = extractLabelVisibleText(label.inner);
    if (!visibleText) continue;

    for (const control of extractWrappedFormControls(label.inner)) {
      const ariaLabel = extractStaticAriaLabel(control.openTag);
      if (!ariaLabel) continue;

      if (!ariaLabelMatchesVisibleText(ariaLabel, visibleText)) {
        mismatches.push(
          `${fileLabel}:${label.line} — <${control.tag}> visible "${visibleText}" not contained in aria-label "${ariaLabel}"`
        );
      }
    }
  }

  return mismatches;
}

export function findMultiControlLabels(source: string, fileLabel = "source.tsx"): string[] {
  const violations: string[] = [];

  for (const label of extractJsxLabels(source)) {
    const controls = extractWrappedFormControls(label.inner);
    if (controls.length > 1) {
      violations.push(
        `${fileLabel}:${label.line} — <label> wraps ${controls.length} controls (${controls.map(c => `<${c.tag}>`).join(", ")})`
      );
    }
  }

  return violations;
}

/**
 * Checks whether `targetIndex` sits inside a JSX conditional expression
 * (`{cond ? ... : ...}` or `{cond && ...}`) that opened *after* `labelEnd`.
 */
function isTargetInDeeperConditionalBlock(
  source: string,
  labelEnd: number,
  targetIndex: number
): boolean {
  if (targetIndex < labelEnd) return false;

  const between = source.slice(labelEnd, targetIndex);
  let braceDepth = 0;
  let quote: string | null = null;
  let openedConditionalAtPositiveDepth = false;

  for (let i = 0; i < between.length; i++) {
    const ch = between[i];
    if (quote) {
      if (ch === "\\" && quote !== "`") {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      braceDepth++;
      if (braceDepth > 0) {
        const rest = between.slice(i + 1);
        if (rest.includes("?") || rest.includes("&&")) {
          openedConditionalAtPositiveDepth = true;
        }
      }
    } else if (ch === "}") {
      braceDepth--;
      if (braceDepth <= 0) {
        braceDepth = 0;
        openedConditionalAtPositiveDepth = false;
      }
    }
  }

  return braceDepth > 0 && openedConditionalAtPositiveDepth;
}

export function findDanglingHtmlForIssues(source: string, fileLabel = "source.tsx"): string[] {
  const issues: string[] = [];

  for (const label of extractJsxLabels(source)) {
    const htmlForMatch = label.openTag.match(/\bhtmlFor="([^"]+)"/);
    if (!htmlForMatch) continue;

    const targetId = htmlForMatch[1];
    const escapedId = targetId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idMatches = Array.from(source.matchAll(new RegExp(`\\bid="${escapedId}"`, "g")));

    if (idMatches.length === 0) {
      issues.push(`${fileLabel}:${label.line} — dangling htmlFor="${targetId}" has no matching id`);
      continue;
    }

    const hasSameBranchTarget = idMatches.some(
      m => !isTargetInDeeperConditionalBlock(source, label.end, m.index ?? 0)
    );
    if (!hasSameBranchTarget) {
      issues.push(
        `${fileLabel}:${label.line} — unconditional htmlFor="${targetId}" points to a conditional target`
      );
    }
  }

  return issues;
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

describe("WCAG 2.2 form label, multi-control, and htmlFor accessibility", () => {
  it("strips dynamic slider value readouts while detecting wrapped form-control Label in Name mismatches", () => {
    const sample = `
      <label className="slider-field">
        <span>Feather <b>{feather.toFixed(1)} px</b></span>
        <input type="range" aria-label="Cutout feather radius" onChange={e => setFeather(e)} />
      </label>
      <label className="field">
        Start at
        <input type="number" aria-label="Sequence start" />
      </label>
      <label className="field">
        Background / Alpha
        <select aria-label="Background fill"><option value="white">White</option></select>
      </label>
    `;

    expect(extractLabelVisibleText('<span>Feather <b>{feather.toFixed(1)} px</b></span>')).toBe(
      "Feather"
    );
    const mismatches = findFormControlLabelMismatches(sample, "Sample.tsx");
    expect(mismatches).toHaveLength(2);
    expect(mismatches[0]).toContain("Sequence start");
    expect(mismatches[1]).toContain("Background fill");
  });

  it("detects <label> elements wrapping multiple labelable controls", () => {
    const bad = `
      <label className="field">
        Resolution (DPI)
        <select aria-label="Resolution (DPI)"><option value="300">300</option></select>
        {isCustom && <input type="number" aria-label="Custom DPI" />}
      </label>
    `;
    const good = `
      <div className="field">
        <label htmlFor="dpi-select">Resolution (DPI)</label>
        <select id="dpi-select"><option value="300">300</option></select>
        {isCustom && (
          <>
            <label htmlFor="dpi-custom" className="sr-only">Custom DPI</label>
            <input id="dpi-custom" type="number" />
          </>
        )}
      </div>
    `;

    expect(findMultiControlLabels(bad, "Bad.tsx")).toHaveLength(1);
    expect(findMultiControlLabels(good, "Good.tsx")).toEqual([]);
  });

  it("detects missing and unguarded conditional htmlFor targets", () => {
    const missing = `
      <div>
        <label htmlFor="nonexistent-id">Page</label>
      </div>
    `;
    const unguardedConditional = `
      <div className="import-field">
        <label htmlFor="import-tiff-page">TIFF Page</label>
        {pages.length > 1 ? (
          <select id="import-tiff-page"><option value="0">1</option></select>
        ) : (
          <div>Single-page TIFF</div>
        )}
      </div>
    `;
    const guardedConditional = `
      <div className="import-field">
        {pages.length > 1 ? (
          <>
            <label htmlFor="import-tiff-page">TIFF Page</label>
            <select id="import-tiff-page"><option value="0">1</option></select>
          </>
        ) : (
          <>
            <span>TIFF Page</span>
            <div>Single-page TIFF</div>
          </>
        )}
      </div>
    `;

    expect(findDanglingHtmlForIssues(missing, "Missing.tsx")).toHaveLength(1);
    expect(findDanglingHtmlForIssues(unguardedConditional, "Unguarded.tsx")).toHaveLength(1);
    expect(findDanglingHtmlForIssues(guardedConditional, "Guarded.tsx")).toEqual([]);
  });

  it("has zero wrapped form controls across src/**/*.tsx whose static aria-label violates WCAG 2.5.3", () => {
    const mismatches: string[] = [];

    for (const file of collectTsxFiles(srcDir)) {
      const source = readFileSync(file, "utf8");
      mismatches.push(...findFormControlLabelMismatches(source, relative(srcDir, file)));
    }

    expect(mismatches).toEqual([]);
  });

  it("has zero <label> elements wrapping multiple labelable controls across src/**/*.tsx", () => {
    const violations: string[] = [];

    for (const file of collectTsxFiles(srcDir)) {
      const source = readFileSync(file, "utf8");
      violations.push(...findMultiControlLabels(source, relative(srcDir, file)));
    }

    expect(violations).toEqual([]);
  });

  it("has zero dangling or unguarded conditional htmlFor attributes across src/**/*.tsx", () => {
    const issues: string[] = [];

    for (const file of collectTsxFiles(srcDir)) {
      const source = readFileSync(file, "utf8");
      issues.push(...findDanglingHtmlForIssues(source, relative(srcDir, file)));
    }

    expect(issues).toEqual([]);
  });

  it("binds ExportModal DPI select and conditional custom DPI input to separate labels", () => {
    expect(exportModalTsx).toContain('<label htmlFor="export-dpi-select">Resolution (DPI)</label>');
    expect(exportModalTsx).toContain('id="export-dpi-select"');
    expect(exportModalTsx).toContain('<label htmlFor="export-custom-dpi" className="sr-only">');
    expect(exportModalTsx).toContain('id="export-custom-dpi"');
  });

  it("conditionally renders ImportOptionsModal TIFF page label and announces errors with role=alert", () => {
    expect(importOptionsModalTsx).toContain('<div role="alert" aria-atomic="true">');
    expect(importOptionsModalTsx).toContain('<span className="import-field-label">TIFF Page</span>');
    expect(findDanglingHtmlForIssues(importOptionsModalTsx, "components/ImportOptionsModal.tsx")).toEqual([]);
  });
});
