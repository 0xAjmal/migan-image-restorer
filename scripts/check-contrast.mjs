import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cssPath = path.resolve(__dirname, "../src/style.css");
const css = fs.readFileSync(cssPath, "utf8");

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

function parseRootTokens(source) {
  const cleaned = stripComments(source);
  const rootBlocks = [...cleaned.matchAll(/:root\s*\{([\s\S]*?)\}/g)];
  if (rootBlocks.length === 0) {
    throw new Error("Could not find :root block in src/style.css");
  }
  const tokens = {};
  const propRegex = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const rootMatch of rootBlocks) {
    for (const match of rootMatch[1].matchAll(propRegex)) {
      tokens[match[1].trim()] = match[2].trim();
    }
  }
  return tokens;
}

function findUndefinedTokenRefs(source, definedTokens) {
  const cleaned = stripComments(source);
  const lines = cleaned.split("\n");
  const missing = [];
  const varRegex = /var\(\s*(--[a-z0-9-]+)\b/gi;
  for (let i = 0; i < lines.length; i++) {
    for (const match of lines[i].matchAll(varRegex)) {
      const tokenName = match[1];
      if (!(tokenName in definedTokens)) {
        missing.push({ line: i + 1, token: tokenName });
      }
    }
  }
  return missing;
}

function findRawHexOutsideRoot(source) {
  const cleaned = stripComments(source);
  const withoutRoot = cleaned.replace(/:root\s*\{[\s\S]*?\}/g, (match) =>
    match.replace(/[^\n]/g, " ")
  );
  const lines = withoutRoot.split("\n");
  const findings = [];
  const hexRegex = /#[0-9a-f]{3,8}\b/gi;
  for (let i = 0; i < lines.length; i++) {
    for (const match of lines[i].matchAll(hexRegex)) {
      findings.push({ line: i + 1, value: match[0] });
    }
  }
  return findings;
}

function findBatchCardOffOpacityViolations(source, definedTokens) {
  const cleaned = stripComments(source);
  const violations = [];
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  const selectorRegex = /\.batch-card-off(?![a-z0-9_-])/i;
  for (const match of cleaned.matchAll(ruleRegex)) {
    const rawSelector = match[1];
    const declarations = match[2];
    const trimmedSelector = rawSelector.trim();
    if (!selectorRegex.test(trimmedSelector)) continue;
    const leadingOffset = rawSelector.length - rawSelector.trimStart().length;
    const ruleLine = cleaned.slice(0, match.index + leadingOffset).split("\n").length;
    for (const decl of declarations.split(";")) {
      const propMatch = decl.match(/^\s*opacity\s*:\s*([^!]+?)(?:\s*!important)?\s*$/i);
      if (!propMatch) continue;
      const rawValue = propMatch[1].trim();
      let resolvedValue = rawValue;
      const varMatch = rawValue.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i);
      if (varMatch && varMatch[1] in definedTokens) {
        resolvedValue = definedTokens[varMatch[1]].trim();
      }
      const isPercent = resolvedValue.endsWith("%");
      const numeric = isPercent
        ? Number.parseFloat(resolvedValue.slice(0, -1)) / 100
        : Number.parseFloat(resolvedValue);
      if (Number.isNaN(numeric) || numeric < 1) {
        violations.push({
          line: ruleLine,
          selector: trimmedSelector.replace(/\s+/g, " "),
          value: rawValue,
        });
      }
    }
  }
  return violations;
}

function findDuplicateColorDeclarations(source) {
  const cleaned = stripComments(source);
  const violations = [];
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  const targetProps = new Set(["color", "background", "background-color"]);
  const progressiveFallbackRegex =
    /(?:^|[\s,(])(?:color-mix|oklch|oklab|lab|lch|hwb|light-dark)\(|(?:^|\s)-(?:webkit|moz)-/i;

  for (const match of cleaned.matchAll(ruleRegex)) {
    const rawSelector = match[1];
    const declarations = match[2];
    const trimmedSelector = rawSelector.trim().replace(/\s+/g, " ");
    const braceIndex = match[0].indexOf("{");
    const declBlockStart = match.index + braceIndex + 1;
    const seen = new Map();

    let offset = 0;
    for (const part of declarations.split(";")) {
      const partStart = declBlockStart + offset;
      offset += part.length + 1;
      const propMatch = part.match(/^\s*([a-z-]+)\s*:\s*([\s\S]+?)\s*$/i);
      if (!propMatch) continue;
      const prop = propMatch[1].toLowerCase();
      if (!targetProps.has(prop)) continue;
      const value = propMatch[2].trim();
      const leadingWs = part.length - part.trimStart().length;
      const declLine = cleaned.slice(0, partStart + leadingWs).split("\n").length;

      if (seen.has(prop)) {
        const previous = seen.get(prop);
        // Allow intentional progressive-enhancement fallback pairs (e.g. legacy color then color-mix/oklch)
        if (!progressiveFallbackRegex.test(previous.value) && progressiveFallbackRegex.test(value)) {
          seen.set(prop, { line: declLine, value });
          continue;
        }
        violations.push({
          line: declLine,
          previousLine: previous.line,
          selector: trimmedSelector,
          property: prop,
          previousValue: previous.value,
          value,
        });
      }
      seen.set(prop, { line: declLine, value });
    }
  }
  return violations;
}

function hexToRgb(hex) {
  const clean = hex.replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function compositeHexOver(fgHex, bgHex) {
  const clean = fgHex.replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(clean)) return `#${clean}`;
  if (!/^[0-9a-f]{8}$/i.test(clean)) {
    throw new Error(`Expected 6- or 8-digit hex color, got "${fgHex}"`);
  }
  const [fr, fg, fb] = hexToRgb(`#${clean.slice(0, 6)}`);
  const alpha = parseInt(clean.slice(6, 8), 16) / 255;
  const [br, bg, bb] = hexToRgb(bgHex);
  const r = Math.round(fr * alpha + br * (1 - alpha));
  const g = Math.round(fg * alpha + bg * (1 - alpha));
  const b = Math.round(fb * alpha + bb * (1 - alpha));
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const tokens = parseRootTokens(css);

const checks = [
  // WCAG 1.4.3 Contrast (Minimum) — Normal text >= 4.5:1
  { label: "footer (--text-muted on --surface-bg)", fg: "--text-muted", bg: "--surface-bg", min: 4.5 },
  { label: ".est-meta small (--text-muted on --surface-panel)", fg: "--text-muted", bg: "--surface-panel", min: 4.5 },
  { label: ".brand span (--text-muted on --surface-gradient-top)", fg: "--text-muted", bg: "--surface-gradient-top", min: 4.5 },
  { label: ".canvas-head/.canvas-foot (--text-muted on --surface-canvas)", fg: "--text-muted", bg: "--surface-canvas", min: 4.5 },
  { label: ".hint-text (--text-muted on --surface-card)", fg: "--text-muted", bg: "--surface-card", min: 4.5 },
  { label: ".empty-state (--text-muted on --surface-stage-checker)", fg: "--text-muted", bg: "--surface-stage-checker", min: 4.5 },
  { label: "secondary text (--text-secondary on --surface-panel)", fg: "--text-secondary", bg: "--surface-panel", min: 4.5 },
  { label: "secondary text (--text-secondary on --surface-card)", fg: "--text-secondary", bg: "--surface-card", min: 4.5 },
  { label: "secondary text (--text-secondary on --surface-tool)", fg: "--text-secondary", bg: "--surface-tool", min: 4.5 },
  { label: "secondary text (--text-secondary on --surface-status)", fg: "--text-secondary", bg: "--surface-status", min: 4.5 },
  { label: "control text (--text-control on --surface-subtle)", fg: "--text-control", bg: "--surface-subtle", min: 4.5 },
  { label: "control text (--text-control on --surface-subtle-hover)", fg: "--text-control", bg: "--surface-subtle-hover", min: 4.5 },
  { label: "input text (--text-bright on --surface-input)", fg: "--text-bright", bg: "--surface-input", min: 4.5 },
  { label: "primary button (--text-on-accent on --accent-primary)", fg: "--text-on-accent", bg: "--accent-primary", min: 4.5 },
  { label: "primary button hover (--text-on-accent on --accent-primary-hover)", fg: "--text-on-accent", bg: "--accent-primary-hover", min: 4.5 },
  { label: "error text (--status-error-text on --surface-status)", fg: "--status-error-text", bg: "--surface-status", min: 4.5 },

  // .seg-toggle, .save-status-badge, .recovery-banner, and Batch Workspace text (>= 4.5:1)
  { label: ".seg-toggle button (--text-muted on --surface-panel)", fg: "--text-muted", bg: "--surface-panel", min: 4.5 },
  { label: ".seg-toggle button.active (--accent-primary on --accent-primary-soft over --surface-panel)", fg: "--accent-primary", bg: "--accent-primary-soft", bgBase: "--surface-panel", min: 4.5 },
  { label: ".save-status-badge (--text-secondary on --surface-pill)", fg: "--text-secondary", bg: "--surface-pill", min: 4.5 },
  { label: ".save-status-badge.saving (--status-saving-text on --surface-pill)", fg: "--status-saving-text", bg: "--surface-pill", min: 4.5 },
  { label: ".save-status-badge.saved (--status-saved-text on --surface-pill)", fg: "--status-saved-text", bg: "--surface-pill", min: 4.5 },
  { label: ".save-status-badge.warning (--status-warning-text on --status-warning-bg)", fg: "--status-warning-text", bg: "--status-warning-bg", min: 4.5 },
  { label: ".recovery-title (--text-primary on --surface-panel)", fg: "--text-primary", bg: "--surface-panel", min: 4.5 },
  { label: ".recovery-details (--text-muted on --surface-panel)", fg: "--text-muted", bg: "--surface-panel", min: 4.5 },
  { label: ".batch-stage-head/.batch-empty (--text-muted on --surface-canvas)", fg: "--text-muted", bg: "--surface-canvas", min: 4.5 },
  { label: ".batch-thumb-placeholder (--text-muted on --surface-stage)", fg: "--text-muted", bg: "--surface-stage", min: 4.5 },
  { label: ".batch-row-dims/.batch-status.queued/.batch-remove-btn (--text-muted on --surface-panel)", fg: "--text-muted", bg: "--surface-panel", min: 4.5 },
  { label: ".batch-row-name (--text-primary on --surface-panel)", fg: "--text-primary", bg: "--surface-panel", min: 4.5 },
  { label: ".batch-row.active status (--accent-primary on --surface-batch-active)", fg: "--accent-primary", bg: "--surface-batch-active", min: 4.5 },
  { label: ".batch-row.error status (--status-error-text on --surface-batch-error)", fg: "--status-error-text", bg: "--surface-batch-error", min: 4.5 },
  { label: ".batch-recipe-heading (--text-muted on --surface-subbar)", fg: "--text-muted", bg: "--surface-subbar", min: 4.5 },
  { label: ".batch-kv span (--text-muted on --surface-card)", fg: "--text-muted", bg: "--surface-card", min: 4.5 },
  { label: ".batch-card-summary (--text-secondary on --surface-card)", fg: "--text-secondary", bg: "--surface-card", min: 4.5 },
  { label: ".batch-card-off .insp-title (--text-secondary on --surface-panel)", fg: "--text-secondary", bg: "--surface-panel", min: 4.5 },
  { label: ".batch-card-off .batch-card-summary (--text-muted on --surface-panel)", fg: "--text-muted", bg: "--surface-panel", min: 4.5 },
  { label: ".batch-kv b (--text-heading on --surface-card)", fg: "--text-heading", bg: "--surface-card", min: 4.5 },

  // WCAG 1.4.11 Non-text Contrast — Interactive control borders >= 3.0:1
  { label: "inputs/selects (--border-control vs --surface-input)", fg: "--border-control", bg: "--surface-input", min: 3.0 },
  { label: "cards (--border-control vs --surface-card)", fg: "--border-control", bg: "--surface-card", min: 3.0 },
  { label: "modal/panel/.seg-toggle (--border-control vs --surface-panel)", fg: "--border-control", bg: "--surface-panel", min: 3.0 },
  { label: ".tool-btn (--border-control vs --surface-tool)", fg: "--border-control", bg: "--surface-tool", min: 3.0 },
  { label: ".zoom-pill/.check-pill (--border-control vs --surface-pill)", fg: "--border-control", bg: "--surface-pill", min: 3.0 },
  { label: ".subtle/.anchor-cell (--border-control vs --surface-subtle)", fg: "--border-control", bg: "--surface-subtle", min: 3.0 },
  { label: ".subtle:hover (--border-control vs --surface-subtle-hover)", fg: "--border-control", bg: "--surface-subtle-hover", min: 3.0 },
  { label: ".batch-empty border (--border-control vs --surface-canvas)", fg: "--border-control", bg: "--surface-canvas", min: 3.0 },
  { label: ".batch-switch off border (--border-control vs --surface-card)", fg: "--border-control", bg: "--surface-card", min: 3.0 },
  { label: ".batch-card-off .batch-switch off border (--border-control vs --surface-panel)", fg: "--border-control", bg: "--surface-panel", min: 3.0 },
  { label: ".batch-switch-knob off (--text-heading vs --surface-pill-active)", fg: "--text-heading", bg: "--surface-pill-active", min: 3.0 },
  { label: ".batch-switch-knob on (--text-on-accent vs --accent-primary)", fg: "--text-on-accent", bg: "--accent-primary", min: 3.0 },

  // WCAG 2.4.7 / 1.4.11 Focus Visible — Two-color focus ring >= 3.0:1
  { label: "focus ring on offset (--focus-ring vs --focus-offset-bg)", fg: "--focus-ring", bg: "--focus-offset-bg", min: 3.0 },
  { label: "focus ring on panel (--focus-ring vs --surface-panel)", fg: "--focus-ring", bg: "--surface-panel", min: 3.0 },
  { label: "focus ring on card (--focus-ring vs --surface-card)", fg: "--focus-ring", bg: "--surface-card", min: 3.0 },
  { label: "focus offset on primary (--focus-offset-bg vs --accent-primary)", fg: "--focus-offset-bg", bg: "--accent-primary", min: 3.0 },

  // Generate Workspace (.generate-*) text & control contrast
  { label: ".generate-view-btn (--text-muted on --surface-bg)", fg: "--text-muted", bg: "--surface-bg", min: 4.5 },
  { label: ".generate-view-btn.active (--accent-primary on --accent-primary-soft over --surface-bg)", fg: "--accent-primary", bg: "--accent-primary-soft", bgBase: "--surface-bg", min: 4.5 },
  { label: ".generate-tile-badge (--text-bright on --surface-overlay over --surface-card)", fg: "--text-bright", bg: "--surface-overlay", bgBase: "--surface-card", min: 4.5 },
  { label: ".generate-tile.active .generate-tile-badge (--accent-primary on --surface-overlay over --surface-card)", fg: "--accent-primary", bg: "--surface-overlay", bgBase: "--surface-card", min: 4.5 },
  { label: ".generate-tile-pending-title (--text-secondary on --surface-card)", fg: "--text-secondary", bg: "--surface-card", min: 4.5 },
  { label: ".generate-empty-state (--text-muted on --surface-canvas)", fg: "--text-muted", bg: "--surface-canvas", min: 4.5 },
  { label: ".generate-empty-title (--text-heading on --surface-canvas)", fg: "--text-heading", bg: "--surface-canvas", min: 4.5 },
  { label: ".generate-progress-text (--text-primary on --surface-overlay over --surface-panel)", fg: "--text-primary", bg: "--surface-overlay", bgBase: "--surface-panel", min: 4.5 },
  { label: ".generate-history-title (--text-muted on --surface-subbar)", fg: "--text-muted", bg: "--surface-subbar", min: 4.5 },
  { label: ".generate-history-reuse (--accent-primary on --accent-primary-soft over --surface-subbar)", fg: "--accent-primary", bg: "--accent-primary-soft", bgBase: "--surface-subbar", min: 4.5 },
  { label: ".generate-history-remove (--text-primary on --surface-panel)", fg: "--text-primary", bg: "--surface-panel", min: 4.5 },
  { label: ".generate-history-remove:hover (--text-on-danger on --surface-danger)", fg: "--text-on-danger", bg: "--surface-danger", min: 4.5 },
  { label: ".generate-variations-btn (--text-muted on --surface-bg)", fg: "--text-muted", bg: "--surface-bg", min: 4.5 },
  { label: ".generate-variations-btn.active (--accent-primary on --accent-primary-soft over --surface-bg)", fg: "--accent-primary", bg: "--accent-primary-soft", bgBase: "--surface-bg", min: 4.5 },
  { label: ".generate-bundle-list (--text-muted on --surface-card)", fg: "--text-muted", bg: "--surface-card", min: 4.5 },
  { label: ".generate-bundle-cache (--text-secondary on --surface-card)", fg: "--text-secondary", bg: "--surface-card", min: 4.5 },
  { label: ".generate-error-text (--status-error-text on --surface-card)", fg: "--status-error-text", bg: "--surface-card", min: 4.5 },
  { label: ".gen-shortcut-badge (--text-on-accent on --surface-accent-badge over --accent-primary)", fg: "--text-on-accent", bg: "--surface-accent-badge", bgBase: "--accent-primary", min: 4.5 },
  { label: ".gen-shortcut-badge:hover (--text-on-accent on --surface-accent-badge over --accent-primary-hover)", fg: "--text-on-accent", bg: "--surface-accent-badge", bgBase: "--accent-primary-hover", min: 4.5 },

  // Overlay controls (.overlay-*) & Collage Workspace (.collage-*) contrast
  { label: ".overlay-layer-name (--text-primary on --surface-input)", fg: "--text-primary", bg: "--surface-input", min: 4.5 },
  { label: ".overlay-layer-row.active .overlay-layer-name (--text-primary on --surface-pill-active)", fg: "--text-primary", bg: "--surface-pill-active", min: 4.5 },
  { label: ".overlay-blend-row .subtle.active (--accent-primary on --accent-primary-soft over --surface-card)", fg: "--accent-primary", bg: "--accent-primary-soft", bgBase: "--surface-card", min: 4.5 },
  { label: ".collage-mode-toggle .seg-btn (--text-secondary on --surface-pill)", fg: "--text-secondary", bg: "--surface-pill", min: 4.5 },
  { label: ".collage-mode-toggle .seg-btn.active (--accent-primary on --accent-primary-soft over --surface-pill)", fg: "--accent-primary", bg: "--accent-primary-soft", bgBase: "--surface-pill", min: 4.5 },
  { label: ".collage-empty-dropzone strong (--text-heading on --surface-card)", fg: "--text-heading", bg: "--surface-card", min: 4.5 },
  { label: ".collage-empty-dropzone span (--text-secondary on --surface-card)", fg: "--text-secondary", bg: "--surface-card", min: 4.5 },
  { label: ".collage-empty-dropzone border (--border-control vs --surface-card)", fg: "--border-control", bg: "--surface-card", min: 3.0 },
];

export {
  checks,
  compositeHexOver,
  contrastRatio,
  findBatchCardOffOpacityViolations,
  findDuplicateColorDeclarations,
  findRawHexOutsideRoot,
  findUndefinedTokenRefs,
  parseRootTokens,
  stripComments,
};

function runAudit() {
  let failures = 0;

  // 1. Audit undefined var(--...) references across src/style.css
  const undefinedRefs = findUndefinedTokenRefs(css, tokens);
  if (undefinedRefs.length > 0) {
    for (const ref of undefinedRefs) {
      console.error(`FAIL  src/style.css:${ref.line} references undefined CSS token "${ref.token}"`);
      failures++;
    }
  } else {
    console.log("PASS  All CSS var(--...) references resolve to :root tokens.");
  }

  // 2. Audit raw hex color literals outside :root blocks
  const rawHexes = findRawHexOutsideRoot(css);
  if (rawHexes.length > 0) {
    for (const finding of rawHexes) {
      console.error(`FAIL  src/style.css:${finding.line} contains raw hex literal "${finding.value}" outside :root`);
      failures++;
    }
  } else {
    console.log("PASS  Zero raw hex color literals outside :root.");
  }

  // 3. Audit .batch-card-off rules for container/descendant opacity below 1
  const batchCardOffOpacityViolations = findBatchCardOffOpacityViolations(css, tokens);
  if (batchCardOffOpacityViolations.length > 0) {
    for (const violation of batchCardOffOpacityViolations) {
      console.error(
        `FAIL  src/style.css:${violation.line} "${violation.selector}" sets opacity "${violation.value}" (< 1), which dims text/controls below WCAG contrast thresholds`
      );
      failures++;
    }
  } else {
    console.log("PASS  Zero .batch-card-off rules reduce opacity below 1.");
  }

  // 4. Audit CSS rules for duplicate color/background declarations
  const duplicateColorDecls = findDuplicateColorDeclarations(css);
  if (duplicateColorDecls.length > 0) {
    for (const violation of duplicateColorDecls) {
      console.error(
        `FAIL  src/style.css:${violation.line} "${violation.selector}" duplicates "${violation.property}" ("${violation.previousValue}" at line ${violation.previousLine} overridden by "${violation.value}")`
      );
      failures++;
    }
  } else {
    console.log("PASS  Zero duplicate color/background declarations in CSS rules.");
  }

  // 5. Audit WCAG contrast ratios for token pairs
  for (const check of checks) {
    const fgHex = tokens[check.fg];
    let bgHex = tokens[check.bg];
    if (!fgHex || !bgHex) {
      console.error(`FAIL  Missing token(s) for ${check.label}: ${check.fg}=${fgHex}, ${check.bg}=${bgHex}`);
      failures++;
      continue;
    }
    if (check.bgBase) {
      const baseHex = tokens[check.bgBase];
      if (!baseHex) {
        console.error(`FAIL  Missing base token for ${check.label}: ${check.bgBase}=${baseHex}`);
        failures++;
        continue;
      }
      bgHex = compositeHexOver(bgHex, baseHex);
    }
    const ratio = contrastRatio(fgHex, bgHex);
    const passed = ratio >= check.min;
    const status = passed ? "PASS" : "FAIL";
    console.log(`${status}  ${ratio.toFixed(2)}:1 (min ${check.min.toFixed(1)}:1)  ${check.label} [${fgHex} / ${bgHex}]`);
    if (!passed) failures++;
  }

  if (failures > 0) {
    console.error(`\nContrast check failed with ${failures} violation(s).`);
    process.exit(1);
  }

  console.log(`\nAll ${checks.length} WCAG contrast checks and token integrity audits passed.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runAudit();
}
