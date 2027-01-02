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

export const MAX_SVG_INPUT_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_SVG_ELEMENT_COUNT = 10_000;
export const MAX_SVG_DOM_DEPTH = 64;
export const MAX_SVG_USE_DEPTH = 4;
export const MAX_SVG_EXPANDED_USE_INSTANCES = 2_000;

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

function getUtf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
        continue;
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function assertSvgByteSizeWithinLimit(byteLength: number): void {
  if (byteLength > MAX_SVG_INPUT_BYTES) {
    throw new Error(
      `SVG file exceeds the maximum allowed size of ${Math.round(MAX_SVG_INPUT_BYTES / (1024 * 1024))} MB.`
    );
  }
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&(amp|lt|gt|quot|apos);/gi, (full, name: string) => {
      switch (name.toLowerCase()) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return full;
      }
    });
}

function extractLocalFragmentId(rawValue: string): string | null {
  const decoded = decodeXmlEntities(rawValue).replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
  if (!decoded.startsWith("#")) return null;
  const id = decoded.slice(1);
  return id.length > 0 ? id : null;
}

function isUnsafeUrl(value: string): boolean {
  const decoded = decodeXmlEntities(value)
    .replace(/[\u0000-\u0020]+/g, "")
    .trim()
    .toLowerCase();

  if (decoded.length === 0) return false;
  // Allow only same-document fragment references (#id)
  if (decoded.startsWith("#")) return false;
  return true;
}

interface UseSubtreeMetrics {
  maxUseDepth: number;
  expandedNodes: number;
}

function validateUseGraph<T>(
  allUseNodes: T[],
  getUseTargets: (node: T) => string[],
  getChildren: (node: T) => T[],
  idToNodes: Map<string, T[]>
): void {
  if (allUseNodes.length === 0) return;

  const memo = new Map<T, UseSubtreeMetrics>();
  const visiting = new Set<T>();

  const measureNode = (node: T): UseSubtreeMetrics => {
    if (visiting.has(node)) {
      throw new Error("SVG contains a cyclic <use> reference.");
    }
    const cached = memo.get(node);
    if (cached) return cached;

    visiting.add(node);
    let maxUseDepth = 0;
    let expandedNodes = 1;

    const targets = getUseTargets(node);
    for (const targetId of targets) {
      const candidates = idToNodes.get(targetId);
      if (!candidates || candidates.length === 0) continue;
      for (const candidate of candidates) {
        const sub = measureNode(candidate);
        const depth = 1 + sub.maxUseDepth;
        if (depth > MAX_SVG_USE_DEPTH) {
          throw new Error(
            `SVG exceeds the maximum allowed <use> nesting depth of ${MAX_SVG_USE_DEPTH}.`
          );
        }
        if (depth > maxUseDepth) {
          maxUseDepth = depth;
        }
        expandedNodes += sub.expandedNodes;
        if (expandedNodes > MAX_SVG_EXPANDED_USE_INSTANCES) {
          throw new Error(
            `SVG exceeds the maximum allowed expanded <use> instance count of ${MAX_SVG_EXPANDED_USE_INSTANCES.toLocaleString()}.`
          );
        }
      }
    }

    for (const child of getChildren(node)) {
      const sub = measureNode(child);
      if (sub.maxUseDepth > maxUseDepth) {
        maxUseDepth = sub.maxUseDepth;
      }
      expandedNodes += sub.expandedNodes;
      if (expandedNodes > MAX_SVG_EXPANDED_USE_INSTANCES) {
        throw new Error(
          `SVG exceeds the maximum allowed expanded <use> instance count of ${MAX_SVG_EXPANDED_USE_INSTANCES.toLocaleString()}.`
        );
      }
    }

    visiting.delete(node);
    const metrics: UseSubtreeMetrics = { maxUseDepth, expandedNodes };
    memo.set(node, metrics);
    return metrics;
  };

  let totalExpandedInstances = 0;
  for (const useNode of allUseNodes) {
    const metrics = measureNode(useNode);
    totalExpandedInstances += Math.max(0, metrics.expandedNodes - 1);
    if (totalExpandedInstances > MAX_SVG_EXPANDED_USE_INSTANCES) {
      throw new Error(
        `SVG exceeds the maximum allowed expanded <use> instance count of ${MAX_SVG_EXPANDED_USE_INSTANCES.toLocaleString()}.`
      );
    }
  }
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
  let elementCount = 1; // root <svg>
  const idToElements = new Map<string, Element[]>();
  const useElements: Element[] = [];

  const registerElementId = (el: Element): void => {
    const id = el.getAttribute("id");
    if (!id) return;
    const list = idToElements.get(id);
    if (list) {
      list.push(el);
    } else {
      idToElements.set(id, [el]);
    }
  };

  const getElementUseTargets = (el: Element): string[] => {
    if (el.localName.toLowerCase() !== "use") return [];
    const targets = new Set<string>();
    for (const attr of Array.from(el.attributes)) {
      if (getAttributeLocalName(attr) !== "href" || !attr.value) continue;
      const frag = extractLocalFragmentId(attr.value);
      if (frag) targets.add(frag);
    }
    return Array.from(targets);
  };

  const sanitizeNode = (el: Element, depth: number): void => {
    const children = Array.from(el.children);
    for (const child of children) {
      elementCount += 1;
      if (elementCount > MAX_SVG_ELEMENT_COUNT) {
        throw new Error(
          `SVG exceeds the maximum allowed element count of ${MAX_SVG_ELEMENT_COUNT.toLocaleString()}.`
        );
      }

      const childDepth = depth + 1;
      if (childDepth > MAX_SVG_DOM_DEPTH) {
        throw new Error(
          `SVG exceeds the maximum allowed nesting depth of ${MAX_SVG_DOM_DEPTH}.`
        );
      }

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
      registerElementId(child);
      if (tag === "use") {
        useElements.push(child);
      }
      sanitizeNode(child, childDepth);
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
  registerElementId(root);
  sanitizeNode(root, 1);

  validateUseGraph(
    useElements,
    getElementUseTargets,
    el => Array.from(el.children),
    idToElements
  );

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

interface FallbackSvgNode {
  tag: string;
  id: string | null;
  useTargets: string[];
  children: FallbackSvgNode[];
}

function validateSvgStructureFromString(markup: string): void {
  // Strip comments, CDATA sections, processing instructions, and declarations on a scratch copy
  // so tags inside comments/CDATA do not affect element counts or <use> graph validation.
  const scanMarkup = markup
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<![^>]*>/g, "");

  const tagRe = /<(\/?)\s*([a-zA-Z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  const idAttrRe = /(?:^|[\s/])id\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i;
  const hrefAttrRe =
    /(?:^|[\s/])(?:[a-z0-9_-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/gi;

  const stack: FallbackSvgNode[] = [];
  const idToNodes = new Map<string, FallbackSvgNode[]>();
  const useNodes: FallbackSvgNode[] = [];
  let elementCount = 0;

  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(scanMarkup)) !== null) {
    const isClosing = match[1] === "/";
    const rawTag = match[2];
    const colonIdx = rawTag.lastIndexOf(":");
    const localTag = (colonIdx >= 0 ? rawTag.slice(colonIdx + 1) : rawTag).toLowerCase();

    if (isClosing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === localTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    elementCount += 1;
    if (elementCount > MAX_SVG_ELEMENT_COUNT) {
      throw new Error(
        `SVG exceeds the maximum allowed element count of ${MAX_SVG_ELEMENT_COUNT.toLocaleString()}.`
      );
    }

    const currentDepth = stack.length + 1;
    if (currentDepth > MAX_SVG_DOM_DEPTH) {
      throw new Error(
        `SVG exceeds the maximum allowed nesting depth of ${MAX_SVG_DOM_DEPTH}.`
      );
    }

    let rawAttrs = match[3] ?? "";
    const trimmedEnd = rawAttrs.trimEnd();
    const isSelfClosing = trimmedEnd.endsWith("/");
    if (isSelfClosing) {
      rawAttrs = trimmedEnd.slice(0, -1);
    }

    const idMatch = rawAttrs.match(idAttrRe);
    const rawId = idMatch?.[1] ?? idMatch?.[2] ?? idMatch?.[3] ?? "";
    const id = rawId ? decodeXmlEntities(rawId) : null;

    const useTargets: string[] = [];
    if (localTag === "use") {
      const seenTargets = new Set<string>();
      hrefAttrRe.lastIndex = 0;
      let hrefMatch: RegExpExecArray | null;
      while ((hrefMatch = hrefAttrRe.exec(rawAttrs)) !== null) {
        const rawHref = hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? "";
        const frag = extractLocalFragmentId(rawHref);
        if (frag && !seenTargets.has(frag)) {
          seenTargets.add(frag);
          useTargets.push(frag);
        }
      }
    }

    const node: FallbackSvgNode = {
      tag: localTag,
      id,
      useTargets,
      children: []
    };

    if (id) {
      const existing = idToNodes.get(id);
      if (existing) {
        existing.push(node);
      } else {
        idToNodes.set(id, [node]);
      }
    }

    if (localTag === "use") {
      useNodes.push(node);
    }

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    }

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  validateUseGraph(
    useNodes,
    node => node.useTargets,
    node => node.children,
    idToNodes
  );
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

  validateSvgStructureFromString(markup);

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
  if (!rawSvg) {
    throw new Error("Empty SVG file.");
  }
  if (rawSvg.length > MAX_SVG_INPUT_BYTES || getUtf8ByteLength(rawSvg) > MAX_SVG_INPUT_BYTES) {
    assertSvgByteSizeWithinLimit(MAX_SVG_INPUT_BYTES + 1);
  }
  if (!rawSvg.trim()) {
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
