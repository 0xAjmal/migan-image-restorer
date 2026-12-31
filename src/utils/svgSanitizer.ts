export interface SvgViewBox {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

export interface SanitizedSvgResult {
  sanitizedSvg: string;
  width: number;
  height: number;
  viewBox: SvgViewBox | null;
  strippedCount: number;
}

const DEFAULT_SVG_WIDTH = 300;
const DEFAULT_SVG_HEIGHT = 150;
const XLINK_NS = "http://www.w3.org/1999/xlink";

const FORBIDDEN_ELEMENTS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "audio",
  "video",
  "link",
  "meta",
  "base",
  "handler",
  "image",
  "feimage",
  "math"
]);

const URL_ATTRS = new Set([
  "href",
  "xlink:href",
  "src",
  "action",
  "formaction",
  "from",
  "to",
  "by",
  "values",
  "poster"
]);

const UNIT_TO_PX: Record<string, number> = {
  "": 1,
  px: 1,
  pt: 96 / 72,
  pc: 16,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96
};

export function parseSvgLength(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const match = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z]*)$/i);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(value) || value <= 0) return null;
  const factor = UNIT_TO_PX[unit];
  if (!factor) return null;
  return Math.max(1, Math.round(value * factor));
}

export function parseSvgViewBox(raw: string | null | undefined): SvgViewBox | null {
  if (!raw) return null;
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return null;
  const [minX, minY, width, height] = parts;
  if (width <= 0 || height <= 0) return null;
  return { minX, minY, width, height };
}

function isUnsafeUrl(value: string): boolean {
  const decoded = value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16) || 0)
    )
    .replace(/&#(\d+);?/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10) || 0)
    )
    .replace(/[\u0000-\u0020]+/g, "")
    .trim()
    .toLowerCase();

  if (decoded.length === 0) return false;
  // Allow only same-document fragment references (#id)
  if (decoded.startsWith("#")) return false;
  return true;
}

function decodeCssEscapes(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/\\([^\n\r\f])/g, "$1");
}

function sanitizeCssText(css: string): { css: string; stripped: number } {
  let stripped = 0;
  let cleaned = decodeCssEscapes(css);
  cleaned = cleaned.replace(/@import\b[^;]*(?:;|$)/gi, () => {
    stripped += 1;
    return "";
  });
  cleaned = cleaned.replace(/expression\s*\([^)]*\)/gi, () => {
    stripped += 1;
    return "";
  });
  cleaned = cleaned.replace(/(?:behavior|-moz-binding)\s*:[^;]*(?:;|$)/gi, () => {
    stripped += 1;
    return "";
  });
  cleaned = cleaned.replace(/url\s*\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, _q, target: string) => {
    if (isUnsafeUrl(target)) {
      stripped += 1;
      return "none";
    }
    return full;
  });
  return { css: cleaned, stripped };
}

function getAttributeLocalName(attr: Attr): string {
  const raw = attr.localName || attr.name;
  const colonIdx = raw.lastIndexOf(":");
  return (colonIdx >= 0 ? raw.slice(colonIdx + 1) : raw).toLowerCase();
}

function removeAttributeSafely(el: Element, attr: Attr): void {
  if (attr.namespaceURI) {
    el.removeAttributeNS(attr.namespaceURI, attr.localName);
  } else {
    el.removeAttribute(attr.name);
  }
}

function sanitizeSvgWithDomParser(rawSvg: string): SanitizedSvgResult | null {
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") {
    return null;
  }

  // Pre-strip DOCTYPE / ENTITY declarations, <script> blocks, and inline on* event attributes
  // before DOMParser so strict-CSP browsers do not emit inline-handler console warnings on parse.
  let preStrippedCount = 0;
  const preCleaned = rawSvg
    .replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\])?\s*>/gi, () => {
      preStrippedCount += 1;
      return "";
    })
    .replace(/<!ENTITY[\s\S]*?>/gi, () => {
      preStrippedCount += 1;
      return "";
    })
    .replace(/<\s*(?:[a-z0-9_-]+:)?script\b[^>]*>[\s\S]*?<\/\s*(?:[a-z0-9_-]+:)?script\s*>/gi, () => {
      preStrippedCount += 1;
      return "";
    })
    .replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, () => {
      preStrippedCount += 1;
      return "";
    });

  const parser = new DOMParser();
  const doc = parser.parseFromString(preCleaned, "image/svg+xml");
  if (doc.querySelector("parsererror")) {
    return null;
  }
  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== "svg") {
    return null;
  }

  let strippedCount = preStrippedCount;

  const sanitizeNode = (el: Element): void => {
    const children = Array.from(el.children);
    for (const child of children) {
      const tag = child.localName.toLowerCase();
      if (FORBIDDEN_ELEMENTS.has(tag)) {
        child.remove();
        strippedCount += 1;
        continue;
      }

      if (tag === "use") {
        let hasUnsafeHref = false;
        for (const attr of Array.from(child.attributes)) {
          const attrLocalName = getAttributeLocalName(attr);
          if (attrLocalName === "href" || attr.namespaceURI === XLINK_NS) {
            if (attr.value && isUnsafeUrl(attr.value)) {
              hasUnsafeHref = true;
              break;
            }
          }
        }
        if (hasUnsafeHref) {
          child.remove();
          strippedCount += 1;
          continue;
        }
      }

      if (tag === "style") {
        const res = sanitizeCssText(child.textContent ?? "");
        child.textContent = res.css;
        strippedCount += res.stripped;
      }

      sanitizeAttributes(child);
      sanitizeNode(child);
    }
  };

  const sanitizeAttributes = (el: Element): void => {
    for (const attr of Array.from(el.attributes)) {
      const nameLower = attr.name.toLowerCase();
      const val = attr.value;

      if (nameLower.startsWith("on")) {
        el.removeAttribute(attr.name);
        strippedCount += 1;
        continue;
      }

      if (nameLower === "style") {
        const res = sanitizeCssText(val);
        if (res.stripped > 0) {
          strippedCount += res.stripped;
          el.setAttribute(attr.name, res.css);
        }
        continue;
      }

      const localName = getAttributeLocalName(attr);
      if (URL_ATTRS.has(localName)) {
        if (isUnsafeUrl(val)) {
          removeAttributeSafely(el, attr);
          strippedCount += 1;
        }
        continue;
      }

      if (/url\s*\(/i.test(val)) {
        const res = sanitizeCssText(val);
        if (res.stripped > 0) {
          strippedCount += res.stripped;
          el.setAttribute(attr.name, res.css);
        }
      }
    }
  };

  sanitizeAttributes(root);
  sanitizeNode(root);

  const viewBox = parseSvgViewBox(root.getAttribute("viewBox"));
  const attrW = parseSvgLength(root.getAttribute("width"));
  const attrH = parseSvgLength(root.getAttribute("height"));

  let width = attrW ?? (viewBox ? Math.max(1, Math.round(viewBox.width)) : DEFAULT_SVG_WIDTH);
  let height = attrH ?? (viewBox ? Math.max(1, Math.round(viewBox.height)) : DEFAULT_SVG_HEIGHT);

  if (attrW && !attrH && viewBox) {
    height = Math.max(1, Math.round((attrW * viewBox.height) / viewBox.width));
  } else if (!attrW && attrH && viewBox) {
    width = Math.max(1, Math.round((attrH * viewBox.width) / viewBox.height));
  }

  if (!root.getAttribute("xmlns")) {
    root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  if (!viewBox) {
    root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));

  const serializer = new XMLSerializer();
  const sanitizedSvg = serializer.serializeToString(root);

  return {
    sanitizedSvg,
    width,
    height,
    viewBox: viewBox ?? { minX: 0, minY: 0, width, height },
    strippedCount
  };
}

function sanitizeSvgWithStringFallback(rawSvg: string): SanitizedSvgResult {
  let strippedCount = 0;
  let markup = rawSvg.trim();

  // Strip XML DOCTYPE / ENTITY
  markup = markup.replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\])?\s*>/gi, () => {
    strippedCount += 1;
    return "";
  });
  markup = markup.replace(/<!ENTITY[\s\S]*?>/gi, () => {
    strippedCount += 1;
    return "";
  });

  // Remove forbidden paired elements and self-closing elements
  const forbiddenPattern = Array.from(FORBIDDEN_ELEMENTS).join("|");
  const pairedRe = new RegExp(
    `<\\s*(?:[a-z0-9_-]+:)?(?:${forbiddenPattern})\\b[^>]*>[\\s\\S]*?<\\/\\s*(?:[a-z0-9_-]+:)?(?:${forbiddenPattern})\\s*>`,
    "gi"
  );
  const selfClosingRe = new RegExp(
    `<\\s*(?:[a-z0-9_-]+:)?(?:${forbiddenPattern})\\b[^>]*\\/?>`,
    "gi"
  );
  markup = markup.replace(pairedRe, () => {
    strippedCount += 1;
    return "";
  });
  markup = markup.replace(selfClosingRe, () => {
    strippedCount += 1;
    return "";
  });

  // Strip <use> elements referencing external URLs (non-# href or any namespaced *:href)
  markup = markup.replace(
    /<\s*(?:[a-z0-9_-]+:)?use\b([^>]*)>(?:[\s\S]*?<\/\s*(?:[a-z0-9_-]+:)?use\s*>)?/gi,
    (full, attrs: string) => {
      const hrefMatches = attrs.matchAll(
        /(?:^|[\s/])(?:[a-z0-9_-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
      );
      for (const hrefMatch of hrefMatches) {
        const hrefVal = hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "";
        if (hrefVal && isUnsafeUrl(hrefVal)) {
          strippedCount += 1;
          return "";
        }
      }
      return full;
    }
  );

  // Sanitize <style> blocks
  markup = markup.replace(
    /(<\s*style\b[^>]*>)([\s\S]*?)(<\/\s*style\s*>)/gi,
    (_full, open: string, body: string, close: string) => {
      const res = sanitizeCssText(body);
      strippedCount += res.stripped;
      return `${open}${res.css}${close}`;
    }
  );

  // Strip inline event handler attributes (supports whitespace or slash delimiters like <svg/onload=...>)
  markup = markup.replace(/[\s/]+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, () => {
    strippedCount += 1;
    return " ";
  });

  // Strip unsafe href / namespaced href / src / action / animation URL attributes
  markup = markup.replace(
    /[\s/]+((?:[a-z0-9_-]+:)?(?:href|src|action|formaction|from|to|by|values|poster))\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (full, _attr: string, dq?: string, sq?: string, uq?: string) => {
      const val = dq ?? sq ?? uq ?? "";
      if (isUnsafeUrl(val)) {
        strippedCount += 1;
        return " ";
      }
      return full;
    }
  );

  // Strip unsafe url(...) references in quoted SVG presentation attributes (e.g. fill="url(https://...)")
  markup = markup.replace(
    /([\s/]+[a-z0-9_:-]+\s*=\s*)(?:"([^"]*url\s*\([^"]*)"|'([^']*url\s*\([^']*)')/gi,
    (full, prefix: string, dq?: string, sq?: string) => {
      const val = dq ?? sq ?? "";
      if (/url\s*\(/i.test(val)) {
        const res = sanitizeCssText(val);
        if (res.stripped > 0) {
          strippedCount += res.stripped;
          return `${prefix}"${res.css.replace(/"/g, "&quot;")}"`;
        }
      }
      return full;
    }
  );

  // Sanitize inline style="..." or unquoted style=... attributes
  markup = markup.replace(
    /[\s/]+style\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (_full, dq?: string, sq?: string, uq?: string) => {
      const val = dq ?? sq ?? uq ?? "";
      const res = sanitizeCssText(val);
      strippedCount += res.stripped;
      return ` style="${res.css.replace(/"/g, "&quot;")}"`;
    }
  );

  const svgTagMatch = markup.match(/<svg\b([^>]*)>/i);
  if (!svgTagMatch) {
    throw new Error("Invalid SVG file: missing root <svg> element.");
  }

  const rootAttrs = svgTagMatch[1];
  const viewBoxMatch = rootAttrs.match(/\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const widthMatch = rootAttrs.match(/\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const heightMatch = rootAttrs.match(/\bheight\s*=\s*(?:"([^"]*)"|'([^']*)')/i);

  const viewBox = parseSvgViewBox(viewBoxMatch?.[1] ?? viewBoxMatch?.[2]);
  const attrW = parseSvgLength(widthMatch?.[1] ?? widthMatch?.[2]);
  const attrH = parseSvgLength(heightMatch?.[1] ?? heightMatch?.[2]);

  let width = attrW ?? (viewBox ? Math.max(1, Math.round(viewBox.width)) : DEFAULT_SVG_WIDTH);
  let height = attrH ?? (viewBox ? Math.max(1, Math.round(viewBox.height)) : DEFAULT_SVG_HEIGHT);

  if (attrW && !attrH && viewBox) {
    height = Math.max(1, Math.round((attrW * viewBox.height) / viewBox.width));
  } else if (!attrW && attrH && viewBox) {
    width = Math.max(1, Math.round((attrH * viewBox.width) / viewBox.height));
  }

  // Normalize root <svg> tag to ensure xmlns, viewBox, width, height
  let normalizedAttrs = rootAttrs
    .replace(/\s+\bwidth\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
    .replace(/\s+\bheight\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");

  if (!/\bxmlns\s*=/i.test(normalizedAttrs)) {
    normalizedAttrs += ' xmlns="http://www.w3.org/2000/svg"';
  }
  if (!viewBox) {
    normalizedAttrs += ` viewBox="0 0 ${width} ${height}"`;
  }
  normalizedAttrs += ` width="${width}" height="${height}"`;

  markup = markup.replace(/<svg\b[^>]*>/i, `<svg${normalizedAttrs}>`);

  return {
    sanitizedSvg: markup,
    width,
    height,
    viewBox: viewBox ?? { minX: 0, minY: 0, width, height },
    strippedCount
  };
}

/**
 * Strictly sanitizes SVG markup before rasterization so no scripts, event handlers,
 * javascript: URLs, or external resource references can execute or load under CSP.
 */
export function sanitizeSvgMarkup(rawSvg: string): SanitizedSvgResult {
  if (!rawSvg || !rawSvg.trim()) {
    throw new Error("Empty SVG file.");
  }
  const domResult = sanitizeSvgWithDomParser(rawSvg);
  if (domResult) {
    return domResult;
  }
  return sanitizeSvgWithStringFallback(rawSvg);
}

/**
 * Rewrites the root <svg> width/height attributes for crisp rasterization at target dimensions.
 */
export function prepareSvgForRasterization(
  sanitizedSvg: string,
  targetWidth: number,
  targetHeight: number
): string {
  const w = Math.max(1, Math.round(targetWidth));
  const h = Math.max(1, Math.round(targetHeight));
  return sanitizedSvg.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    const cleaned = attrs
      .replace(/\s+\bwidth\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
      .replace(/\s+\bheight\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
    return `<svg${cleaned} width="${w}" height="${h}">`;
  });
}
