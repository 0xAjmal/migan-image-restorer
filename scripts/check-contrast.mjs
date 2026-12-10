import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cssPath = path.resolve(__dirname, "../src/style.css");
const css = fs.readFileSync(cssPath, "utf8");

function parseRootTokens(source) {
  const rootMatch = source.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootMatch) {
    throw new Error("Could not find :root block in src/style.css");
  }
  const tokens = {};
  const propRegex = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const match of rootMatch[1].matchAll(propRegex)) {
    tokens[match[1].trim()] = match[2].trim();
  }
  return tokens;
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

  // WCAG 1.4.11 Non-text Contrast — Interactive control borders >= 3.0:1
  { label: "inputs/selects (--border-control vs --surface-input)", fg: "--border-control", bg: "--surface-input", min: 3.0 },
  { label: "cards (--border-control vs --surface-card)", fg: "--border-control", bg: "--surface-card", min: 3.0 },
  { label: "modal/panel (--border-control vs --surface-panel)", fg: "--border-control", bg: "--surface-panel", min: 3.0 },
  { label: ".tool-btn (--border-control vs --surface-tool)", fg: "--border-control", bg: "--surface-tool", min: 3.0 },
  { label: ".zoom-pill/.check-pill (--border-control vs --surface-pill)", fg: "--border-control", bg: "--surface-pill", min: 3.0 },
  { label: ".subtle/.anchor-cell (--border-control vs --surface-subtle)", fg: "--border-control", bg: "--surface-subtle", min: 3.0 },
  { label: ".subtle:hover (--border-control vs --surface-subtle-hover)", fg: "--border-control", bg: "--surface-subtle-hover", min: 3.0 },

  // WCAG 2.4.7 / 1.4.11 Focus Visible — Two-color focus ring >= 3.0:1
  { label: "focus ring on offset (--focus-ring vs --focus-offset-bg)", fg: "--focus-ring", bg: "--focus-offset-bg", min: 3.0 },
  { label: "focus ring on panel (--focus-ring vs --surface-panel)", fg: "--focus-ring", bg: "--surface-panel", min: 3.0 },
  { label: "focus ring on card (--focus-ring vs --surface-card)", fg: "--focus-ring", bg: "--surface-card", min: 3.0 },
  { label: "focus offset on primary (--focus-offset-bg vs --accent-primary)", fg: "--focus-offset-bg", bg: "--accent-primary", min: 3.0 },
];

let failures = 0;

for (const check of checks) {
  const fgHex = tokens[check.fg];
  const bgHex = tokens[check.bg];
  if (!fgHex || !bgHex) {
    console.error(`FAIL  Missing token(s) for ${check.label}: ${check.fg}=${fgHex}, ${check.bg}=${bgHex}`);
    failures++;
    continue;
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

console.log(`\nAll ${checks.length} WCAG contrast checks passed.`);
