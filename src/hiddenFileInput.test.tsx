import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HiddenFileInput } from "./components/HiddenFileInput";

const srcDir = dirname(fileURLToPath(import.meta.url));
const hiddenFileInputRelPath = "components/HiddenFileInput.tsx";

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
 * Replaces JS/TS block and line comments with spaces while preserving newlines
 * so line numbers remain accurate when scanning JSX tags.
 */
function stripCommentsPreserveLines(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, match => " ".repeat(match.length));
}

/**
 * Extracts every `<input ...>` JSX tag from a TSX source file, handling `>`
 * inside JSX expression attributes (such as `onChange={e => ...}`).
 */
function extractJsxInputs(source: string): Array<{ line: number; tag: string }> {
  const sanitized = stripCommentsPreserveLines(source);
  const inputs: Array<{ line: number; tag: string }> = [];
  const openRe = /<input\b/g;
  let match: RegExpExecArray | null;

  while ((match = openRe.exec(sanitized)) !== null) {
    const start = match.index;
    let i = start + "<input".length;
    let braceDepth = 0;
    let quote: string | null = null;
    let tagEnd = -1;

    while (i < sanitized.length) {
      const ch = sanitized[i];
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
          tagEnd = i;
          break;
        }
      }
      i++;
    }

    if (tagEnd === -1) continue;
    const tag = sanitized.slice(start, tagEnd + 1);
    const line = sanitized.slice(0, start).split("\n").length;
    inputs.push({ line, tag });
  }

  return inputs;
}

function isFileInputTag(tag: string): boolean {
  return /\btype\s*=\s*(?:"file"|'file'|\{\s*["'`]file["'`]\s*\})/.test(tag);
}

/**
 * Validates a `<input type="file">` JSX tag for WCAG 2.2 SC 2.4.7 & SC 2.4.3
 * compliance: it must not use `.sr-only` and must include `hidden`,
 * `tabIndex={-1}`, and `aria-hidden="true"`.
 */
export function findFileInputViolations(source: string, relPath: string): string[] {
  const violations: string[] = [];

  for (const input of extractJsxInputs(source)) {
    if (!isFileInputTag(input.tag)) continue;

    if (/\bclassName\s*=\s*["'{][^"'}]*\bsr-only\b/.test(input.tag)) {
      violations.push(`${relPath}:${input.line} — file input uses .sr-only instead of HiddenFileInput`);
    }

    if (!/\bhidden(?:\s*=\s*\{true\}|\b)/.test(input.tag)) {
      violations.push(`${relPath}:${input.line} — file input lacks the hidden attribute`);
    }

    if (!/\btabIndex\s*=\s*\{\s*-1\s*\}/.test(input.tag)) {
      violations.push(`${relPath}:${input.line} — file input lacks tabIndex={-1}`);
    }

    if (!/\baria-hidden\s*=\s*(?:"true"|\{\s*true\s*\})/.test(input.tag)) {
      violations.push(`${relPath}:${input.line} — file input lacks aria-hidden="true"`);
    }

    if (relPath !== hiddenFileInputRelPath) {
      violations.push(`${relPath}:${input.line} — raw <input type="file"> should use <HiddenFileInput>`);
    }
  }

  return violations;
}

describe("HiddenFileInput standardization (WCAG 2.4.7 Focus Visible & 2.4.3 Focus Order)", () => {
  it("renders <input type='file'> with hidden, tabIndex=-1, aria-hidden=true, and preserves file picker props", () => {
    const html = renderToStaticMarkup(
      <HiddenFileInput
        accept=".cube"
        multiple
        disabled
        aria-label="Import .cube 3D LUT file"
      />
    );

    expect(html).toContain('type="file"');
    expect(html).toContain("hidden");
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('accept=".cube"');
    expect(html).toContain("multiple");
    expect(html).toContain("disabled");
    expect(html).not.toContain("sr-only");
  });

  it("detects .sr-only, missing hidden, missing tabIndex, and raw file inputs", () => {
    const srOnlySample = `<input type="file" accept=".cube" className="sr-only" onChange={e => { e.target.value = ""; }} />`;
    const srOnlyViolations = findFileInputViolations(srOnlySample, "App.tsx");
    expect(srOnlyViolations.some(v => v.includes(".sr-only"))).toBe(true);
    expect(srOnlyViolations.some(v => v.includes("lacks the hidden attribute"))).toBe(true);

    const bareHiddenSample = `<input type="file" hidden />`;
    const bareHiddenViolations = findFileInputViolations(bareHiddenSample, "App.tsx");
    expect(bareHiddenViolations.some(v => v.includes("tabIndex={-1}"))).toBe(true);
    expect(bareHiddenViolations.some(v => v.includes('aria-hidden="true"'))).toBe(true);
    expect(bareHiddenViolations.some(v => v.includes("<HiddenFileInput>"))).toBe(true);

    const validSharedSample = `<input {...props} type="file" hidden tabIndex={-1} aria-hidden="true" />`;
    expect(findFileInputViolations(validSharedSample, hiddenFileInputRelPath)).toEqual([]);
  });

  it("has zero <input type='file'> elements using sr-only, lacking hidden, or bypassing HiddenFileInput across src/**/*.tsx", () => {
    const violations: string[] = [];

    for (const file of collectTsxFiles(srcDir)) {
      const relPath = relative(srcDir, file).replace(/\\/g, "/");
      const source = readFileSync(file, "utf8");
      violations.push(...findFileInputViolations(source, relPath));
    }

    expect(violations).toEqual([]);
  });

  it("uses HiddenFileInput for all programmatic upload inputs in App.tsx and BatchWorkspace.tsx", () => {
    const appSource = readFileSync(resolve(srcDir, "App.tsx"), "utf8");
    const batchSource = readFileSync(resolve(srcDir, "components/BatchWorkspace.tsx"), "utf8");

    const appCount = (appSource.match(/<HiddenFileInput\b/g) ?? []).length;
    const batchCount = (batchSource.match(/<HiddenFileInput\b/g) ?? []).length;

    expect(appCount).toBe(11);
    expect(batchCount).toBe(4);
  });
});
