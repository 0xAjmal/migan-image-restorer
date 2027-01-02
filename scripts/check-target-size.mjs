import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIN_TARGET_PX = 24;
const COARSE_MIN_TARGET_PX = 28;

const REQUIRED_TOKEN_SELECTORS = [
  { selector: ".generate-history-remove", props: ["width", "height", "min-width", "min-height"] },
  { selector: ".collage-tray-action-btn", props: ["width", "height", "min-width", "min-height"] },
  { selector: ".unit-toggle button", props: ["min-width", "min-height"] },
  { selector: ".cutout-canvas-tab", props: ["min-height"] },
  { selector: ".local-mask-btn", props: ["min-height"] },
  { selector: ".snapshot-compare-seg button", props: ["min-height"] },
  { selector: ".generate-view-btn", props: ["min-height"] },
  { selector: ".collage-swatch-btn", props: ["width", "height", "min-width", "min-height"] },
];

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

function parseRootTokens(cleaned) {
  const tokens = {};
  const rootBlocks = [...cleaned.matchAll(/:root\s*\{([\s\S]*?)\}/g)];
  const propRegex = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const rootMatch of rootBlocks) {
    // Skip :root blocks inside @media (pointer: coarse) for base token table
    const prefix = cleaned.slice(0, rootMatch.index);
    const openAt = prefix.lastIndexOf("{");
    const closeAt = prefix.lastIndexOf("}");
    if (openAt > closeAt) continue;
    for (const match of rootMatch[1].matchAll(propRegex)) {
      tokens[match[1].trim()] = match[2].trim();
    }
  }
  return tokens;
}

function parsePxValue(rawValue, tokens) {
  const trimmed = rawValue.replace(/\s*!important\s*$/i, "").trim();
  let resolved = trimmed;
  const varMatch = trimmed.match(/^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\s*\)$/i);
  if (varMatch) {
    if (varMatch[1] in tokens) {
      resolved = tokens[varMatch[1]].trim();
    } else if (varMatch[2]) {
      resolved = varMatch[2].trim();
    }
  }
  const pxMatch = resolved.match(/^(-?\d+(?:\.\d+)?)(px)?$/i);
  if (!pxMatch) return null;
  const num = Number.parseFloat(pxMatch[1]);
  if (!pxMatch[2] && num !== 0) return null;
  return num;
}

/**
 * Extract all CSS style rules (including rules nested inside @media/@supports blocks).
 */
function parseStyleRules(cleaned) {
  const rules = [];
  let i = 0;
  const len = cleaned.length;

  function parseBlock(endAtBrace) {
    while (i < len) {
      // Skip whitespace
      while (i < len && /\s/.test(cleaned[i])) i += 1;
      if (i >= len) break;
      if (endAtBrace && cleaned[i] === "}") {
        i += 1;
        return;
      }

      const headerStart = i;
      while (i < len && cleaned[i] !== "{" && cleaned[i] !== ";" && cleaned[i] !== "}") {
        i += 1;
      }
      if (i >= len) break;

      if (cleaned[i] === ";") {
        i += 1;
        continue;
      }
      if (cleaned[i] === "}") {
        if (endAtBrace) i += 1;
        return;
      }

      const header = cleaned.slice(headerStart, i).trim();
      const line = cleaned.slice(0, headerStart).split("\n").length;
      i += 1; // consume '{'

      if (header.startsWith("@")) {
        // @keyframes or @font-face don't contain interactive button rules; skip @keyframes
        if (/^@(?:media|supports|layer|container)\b/i.test(header)) {
          parseBlock(true);
        } else {
          let depth = 1;
          while (i < len && depth > 0) {
            if (cleaned[i] === "{") depth += 1;
            else if (cleaned[i] === "}") depth -= 1;
            i += 1;
          }
        }
      } else {
        const bodyStart = i;
        let depth = 1;
        while (i < len && depth > 0) {
          if (cleaned[i] === "{") depth += 1;
          else if (cleaned[i] === "}") depth -= 1;
          i += 1;
        }
        const body = cleaned.slice(bodyStart, i - 1);
        rules.push({
          selector: header.replace(/\s+/g, " "),
          body,
          line,
        });
      }
    }
  }

  parseBlock(false);
  return rules;
}

function parseDeclarations(body) {
  const decls = new Map();
  for (const part of body.split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (prop && val) {
      decls.set(prop, val);
    }
  }
  return decls;
}

/**
 * Determine whether a single selector targets an interactive button control
 * (rather than a decorative child like ::before, svg, .dot, -sep, or a layout container).
 */
function isInteractiveButtonSelector(singleSelector) {
  const trimmed = singleSelector.trim();
  if (!trimmed) return false;
  // Ignore pseudo-elements
  if (/::?[a-z-]+/i.test(trimmed) && /::?(?:before|after|placeholder|backdrop|scrollbar)/i.test(trimmed)) {
    return false;
  }

  // Isolate the subject (last compound selector after combinators)
  const parts = trimmed.split(/[\s>+~]+/).filter(Boolean);
  const subject = parts[parts.length - 1] || "";
  // Strip pseudo-classes like :hover, :focus-visible, :not(...)
  const baseSubject = subject.replace(/:[a-z-]+(?:\([^)]*\))?/gi, "");
  if (!baseSubject) return false;

  // Exclude non-button child elements
  if (/^(?:svg|path|circle|rect|line|img|span|small|strong|b|i|label|input|select|textarea)$/i.test(baseSubject)) {
    return false;
  }

  // Exact button element subject (e.g., `.unit-toggle button`, `button.foo`)
  if (/^button(?=$|[.#\[])/i.test(baseSubject)) {
    return true;
  }

  // Exclude known non-button suffixes (decorative dots, separators, wrappers, labels)
  if (/(?:-(?:dot|sep|separator|icon|img|thumb|label|title|text|badge|row|list|group|bar|grid|col|field|val|anchor|wrap|wrapper|container|check|checkbox|card|panel|header|head|foot|body))$/i.test(baseSubject)) {
    return false;
  }

  // Match button-like class names on the subject
  return /\.(?:[a-z0-9_-]*(?:-(?:btn|button|remove|dismiss|close|swatch|tab)|^btn$)|(?:btn|button|remove|dismiss|close|swatch|tab))(?:$|[.#\[])/i.test(
    baseSubject
  );
}

export function checkTargetSizes(cssSource, options = {}) {
  const { checkRequiredSelectors = true } = options;
  const cleaned = stripComments(cssSource);
  const tokens = parseRootTokens(cleaned);
  const violations = [];

  // 1. Verify --target-min-size token in :root and @media (pointer: coarse)
  const baseTokenVal = tokens["--target-min-size"];
  const basePx = baseTokenVal ? parsePxValue(baseTokenVal, tokens) : null;
  if (basePx === null || basePx < MIN_TARGET_PX) {
    violations.push({
      line: 1,
      selector: ":root",
      message: `--target-min-size must be defined in :root and >= ${MIN_TARGET_PX}px (found: ${baseTokenVal ?? "missing"})`,
    });
  }

  const coarseMatch = cleaned.match(/@media\s*\(\s*pointer\s*:\s*coarse\s*\)\s*\{[\s\S]*?:root\s*\{([\s\S]*?)\}/i);
  if (coarseMatch) {
    const coarseTokenMatch = coarseMatch[1].match(/--target-min-size\s*:\s*([^;]+);/i);
    const coarsePx = coarseTokenMatch ? parsePxValue(coarseTokenMatch[1], tokens) : null;
    if (coarsePx === null || coarsePx < COARSE_MIN_TARGET_PX) {
      violations.push({
        line: cleaned.slice(0, coarseMatch.index).split("\n").length,
        selector: "@media (pointer: coarse) :root",
        message: `--target-min-size under @media (pointer: coarse) must be >= ${COARSE_MIN_TARGET_PX}px (found: ${coarseTokenMatch?.[1]?.trim() ?? "missing"})`,
      });
    }
  } else if (checkRequiredSelectors) {
    violations.push({
      line: 1,
      selector: "@media (pointer: coarse)",
      message: `Missing @media (pointer: coarse) :root { --target-min-size: ${COARSE_MIN_TARGET_PX}px; } block`,
    });
  }

  // 2. Scan all interactive button rules for undersized dimensions or min-width/min-height resets
  const rules = parseStyleRules(cleaned);
  const rulesBySelector = new Map();

  for (const rule of rules) {
    const decls = parseDeclarations(rule.body);
    const selectorList = rule.selector.split(",").map((s) => s.trim()).filter(Boolean);

    for (const sel of selectorList) {
      if (!rulesBySelector.has(sel)) {
        rulesBySelector.set(sel, []);
      }
      rulesBySelector.get(sel).push({ line: rule.line, decls });

      if (!isInteractiveButtonSelector(sel)) continue;

      const widthPx = decls.has("width") ? parsePxValue(decls.get("width"), tokens) : null;
      const heightPx = decls.has("height") ? parsePxValue(decls.get("height"), tokens) : null;
      const minWidthPx = decls.has("min-width") ? parsePxValue(decls.get("min-width"), tokens) : null;
      const minHeightPx = decls.has("min-height") ? parsePxValue(decls.get("min-height"), tokens) : null;

      if (minWidthPx === 0 && minHeightPx === 0) {
        violations.push({
          line: rule.line,
          selector: sel,
          message: "resets both min-width: 0 and min-height: 0 on an interactive button",
        });
        continue;
      }

      if (widthPx !== null && widthPx < MIN_TARGET_PX) {
        violations.push({
          line: rule.line,
          selector: sel,
          message: `width: ${decls.get("width")} is below ${MIN_TARGET_PX}px (use var(--target-min-size))`,
        });
      }
      if (heightPx !== null && heightPx < MIN_TARGET_PX) {
        violations.push({
          line: rule.line,
          selector: sel,
          message: `height: ${decls.get("height")} is below ${MIN_TARGET_PX}px (use var(--target-min-size))`,
        });
      }
      if (minWidthPx !== null && minWidthPx > 0 && minWidthPx < MIN_TARGET_PX) {
        violations.push({
          line: rule.line,
          selector: sel,
          message: `min-width: ${decls.get("min-width")} is below ${MIN_TARGET_PX}px (use var(--target-min-size))`,
        });
      }
      if (minHeightPx !== null && minHeightPx < MIN_TARGET_PX) {
        violations.push({
          line: rule.line,
          selector: sel,
          message: `min-height: ${decls.get("min-height")} is below ${MIN_TARGET_PX}px (use var(--target-min-size))`,
        });
      }
    }
  }

  // 3. Verify required selectors adopt var(--target-min-size)
  if (checkRequiredSelectors) {
    for (const req of REQUIRED_TOKEN_SELECTORS) {
      const matchedRules = rulesBySelector.get(req.selector) || [];
      for (const prop of req.props) {
        const hasToken = matchedRules.some((r) => {
          const val = r.decls.get(prop);
          return typeof val === "string" && /var\(\s*--target-min-size\s*\)/i.test(val);
        });
        if (!hasToken) {
          violations.push({
            line: matchedRules[0]?.line ?? 1,
            selector: req.selector,
            message: `missing ${prop}: var(--target-min-size)`,
          });
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    ruleCount: rules.length,
    checkedRequiredCount: checkRequiredSelectors ? REQUIRED_TOKEN_SELECTORS.length : 0,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const cssPath = path.resolve(__dirname, "../src/style.css");
  const cssSource = fs.readFileSync(cssPath, "utf8");
  const result = checkTargetSizes(cssSource);

  if (!result.ok) {
    console.error(`FAIL: Found ${result.violations.length} target-size violation(s) in src/style.css:`);
    for (const v of result.violations) {
      console.error(`  L${v.line} [${v.selector}] ${v.message}`);
    }
    process.exit(1);
  }

  console.log(
    `PASS: src/style.css target-size audit passed (${result.ruleCount} rules scanned, ${result.checkedRequiredCount} required controls verified against --target-min-size).`
  );
}
