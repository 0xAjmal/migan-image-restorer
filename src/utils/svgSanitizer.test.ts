import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_SVG_DOM_DEPTH,
  MAX_SVG_ELEMENT_COUNT,
  MAX_SVG_EXPANDED_USE_INSTANCES,
  MAX_SVG_INPUT_BYTES,
  MAX_SVG_USE_DEPTH,
  parseSvgLength,
  parseSvgViewBox,
  prepareSvgForRasterization,
  sanitizeSvgMarkup
} from "./svgSanitizer";

interface MockAttr {
  name: string;
  localName: string;
  namespaceURI: string | null;
  value: string;
}

class MockElement {
  localName: string;
  attributes: MockAttr[];
  children: MockElement[];
  textContent: string | null = null;
  parent: MockElement | null = null;
  removedNS: Array<{ ns: string; localName: string }> = [];

  constructor(localName: string, attributes: MockAttr[] = [], children: MockElement[] = []) {
    this.localName = localName;
    this.attributes = attributes.map((a) => ({ ...a }));
    this.children = children;
    for (const child of this.children) {
      child.parent = this;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.find((a) => a.name === name)?.value ?? null;
  }

  setAttribute(name: string, value: string): void {
    const existing = this.attributes.find((a) => a.name === name);
    if (existing) {
      existing.value = value;
    } else {
      const colonIdx = name.lastIndexOf(":");
      this.attributes.push({
        name,
        localName: colonIdx >= 0 ? name.slice(colonIdx + 1) : name,
        namespaceURI: null,
        value
      });
    }
  }

  removeAttribute(name: string): void {
    this.attributes = this.attributes.filter((a) => a.name !== name);
  }

  removeAttributeNS(ns: string | null, localName: string): void {
    if (ns) {
      this.removedNS.push({ ns, localName });
    }
    this.attributes = this.attributes.filter(
      (a) => !(a.namespaceURI === ns && a.localName === localName)
    );
  }

  appendChild(child: MockElement): void {
    child.parent = this;
    this.children.push(child);
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }

  serialize(): string {
    const attrs = this.attributes.map((a) => ` ${a.name}="${a.value}"`).join("");
    if (this.children.length === 0) {
      return `<${this.localName}${attrs}/>`;
    }
    return `<${this.localName}${attrs}>${this.children.map((c) => c.serialize()).join("")}</${this.localName}>`;
  }
}

describe("svgSanitizer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("strips script elements, inline event handlers, and javascript: URLs", () => {
    const malicious = `
      <!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" onload="window.__xss=1">
        <script>window.__xss = 2;</script>
        <a href="javascript:alert(1)">
          <rect width="120" height="80" fill="#22c55e" onclick="alert(2)" />
        </a>
        <foreignObject width="50" height="50"><div>injected</div></foreignObject>
      </svg>
    `;

    const res = sanitizeSvgMarkup(malicious);
    expect(res.sanitizedSvg).not.toMatch(/<script/i);
    expect(res.sanitizedSvg).not.toMatch(/onload=/i);
    expect(res.sanitizedSvg).not.toMatch(/onclick=/i);
    expect(res.sanitizedSvg).not.toMatch(/javascript:/i);
    expect(res.sanitizedSvg).not.toMatch(/<foreignObject/i);
    expect(res.sanitizedSvg).not.toMatch(/<!DOCTYPE/i);
    expect(res.sanitizedSvg).toContain("<rect");
    expect(res.width).toBe(120);
    expect(res.height).toBe(80);
    expect(res.strippedCount).toBeGreaterThan(0);
  });

  it("strips external <image>, external <use>, and CSS @import rules while keeping local <use href='#id'>", () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100">
        <style>
          @import url("https://evil.example/a.css");
          .box { fill: #5eead4; background-image: url(https://evil.example/bg.png); }
        </style>
        <defs>
          <circle id="dot" cx="10" cy="10" r="8" />
        </defs>
        <image href="https://evil.example/tracker.png" width="20" height="20" />
        <use xlink:href="https://evil.example/sprites.svg#icon" />
        <use href="#dot" x="20" />
      </svg>
    `;

    const res = sanitizeSvgMarkup(svg);
    expect(res.sanitizedSvg).not.toMatch(/<image\b/i);
    expect(res.sanitizedSvg).not.toMatch(/evil\.example/i);
    expect(res.sanitizedSvg).not.toMatch(/@import/i);
    expect(res.sanitizedSvg).toContain('href="#dot"');
    expect(res.width).toBe(200);
    expect(res.height).toBe(100);
  });

  it("parses viewBox, physical units, and prepares target raster dimensions", () => {
    expect(parseSvgLength("100px")).toBe(100);
    expect(parseSvgLength("2in")).toBe(192);
    expect(parseSvgLength("50%")).toBeNull();
    expect(parseSvgViewBox("0 0 640 480")).toEqual({ minX: 0, minY: 0, width: 640, height: 480 });

    const clean = sanitizeSvgMarkup('<svg viewBox="0 0 400 200"><rect width="400" height="200" /></svg>');
    expect(clean.width).toBe(400);
    expect(clean.height).toBe(200);
    expect(clean.sanitizedSvg).toContain('xmlns="http://www.w3.org/2000/svg"');

    const scaled = prepareSvgForRasterization(clean.sanitizedSvg, 800, 400);
    expect(scaled).toContain('width="800"');
    expect(scaled).toContain('height="400"');
  });

  it("blocks animation by/to/from/values javascript URLs, slash-delimited handlers, CSS escapes/comments, external fill url(), and math elements", () => {
    const byRes = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="href" by="javascript:alert(1)" to="javascript:alert(2)" /></svg>'
    );
    expect(byRes.sanitizedSvg).not.toMatch(/javascript:/i);
    expect(byRes.strippedCount).toBeGreaterThanOrEqual(2);

    const slashRes = sanitizeSvgMarkup('<svg/onload=alert(1) xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(slashRes.sanitizedSvg).not.toMatch(/onload/i);
    expect(slashRes.strippedCount).toBeGreaterThanOrEqual(1);

    const cssEscRes = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg"><style>rect{fill:u\\72 l(https://evil.test/x)} @im/**/port url(https://evil.test/a.css);</style></svg>'
    );
    expect(cssEscRes.sanitizedSvg).not.toMatch(/evil\.test/i);
    expect(cssEscRes.sanitizedSvg).not.toMatch(/@import/i);

    const fillRes = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://evil.test/grad#a)" style=background:url(https://evil.test/x) /></svg>'
    );
    expect(fillRes.sanitizedSvg).not.toMatch(/evil\.test/i);

    const mathRes = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg"><math><mi>x</mi></math></svg>'
    );
    expect(mathRes.sanitizedSvg).not.toMatch(/<math\b/i);
    expect(mathRes.strippedCount).toBeGreaterThanOrEqual(1);
  });

  it("strips custom-prefixed XLink URL attributes on <a> and <use> in string fallback while preserving safe #id fragments", () => {
    const anchorUnsafe = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" width="100" height="100"><a x:href="https://example.invalid/inert-marker"><rect width="10" height="10"/></a></svg>'
    );
    expect(anchorUnsafe.sanitizedSvg).not.toContain("example.invalid/inert-marker");
    expect(anchorUnsafe.strippedCount).toBeGreaterThanOrEqual(1);

    const anchorMixed = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" width="100" height="100"><a href="#safe" x:href="https://example.invalid/inert-marker"><rect width="10" height="10"/></a></svg>'
    );
    expect(anchorMixed.sanitizedSvg).not.toContain("example.invalid/inert-marker");
    expect(anchorMixed.sanitizedSvg).toContain('href="#safe"');
    expect(anchorMixed.strippedCount).toBeGreaterThanOrEqual(1);

    const useMixed = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" width="100" height="100"><defs><circle id="safe" r="5"/></defs><use href="#safe" x:href="https://example.invalid/inert-marker"/></svg>'
    );
    expect(useMixed.sanitizedSvg).not.toContain("example.invalid/inert-marker");
    expect(useMixed.sanitizedSvg).not.toMatch(/<use\b/i);
    expect(useMixed.strippedCount).toBeGreaterThanOrEqual(1);

    const safeFragments = sanitizeSvgMarkup(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" width="100" height="100"><defs><circle id="safe" r="5"/></defs><a x:href="#safe"><rect width="10" height="10"/></a><use href="#safe" x:href="#safe"/></svg>'
    );
    expect(safeFragments.sanitizedSvg).toContain('x:href="#safe"');
    expect(safeFragments.sanitizedSvg).toMatch(/<use\b[^>]*href="#safe"[^>]*x:href="#safe"/i);
    expect(safeFragments.strippedCount).toBe(0);
  });

  it("strips custom-prefixed XLink URL attributes on <a> and <use> in DOMParser path using localName and removeAttributeNS", () => {
    const XLINK_NS = "http://www.w3.org/1999/xlink";
    const stubDom = (root: MockElement) => {
      vi.stubGlobal(
        "DOMParser",
        class {
          parseFromString() {
            return {
              documentElement: root,
              querySelector: () => null
            };
          }
        }
      );
      vi.stubGlobal(
        "XMLSerializer",
        class {
          serializeToString(node: MockElement) {
            return node.serialize();
          }
        }
      );
    };

    const unsafeAnchor = new MockElement(
      "a",
      [
        {
          name: "href",
          localName: "href",
          namespaceURI: null,
          value: "#safe"
        },
        {
          name: "x:href",
          localName: "href",
          namespaceURI: XLINK_NS,
          value: "https://example.invalid/inert-marker"
        }
      ],
      [new MockElement("rect")]
    );
    const unsafeUse = new MockElement("use", [
      {
        name: "href",
        localName: "href",
        namespaceURI: null,
        value: "#safe"
      },
      {
        name: "x:href",
        localName: "href",
        namespaceURI: XLINK_NS,
        value: "https://example.invalid/inert-marker"
      }
    ]);
    const safeAnchor = new MockElement("a", [
      {
        name: "x:href",
        localName: "href",
        namespaceURI: XLINK_NS,
        value: "#safe"
      }
    ]);
    const safeUse = new MockElement("use", [
      {
        name: "href",
        localName: "href",
        namespaceURI: null,
        value: "#safe"
      },
      {
        name: "x:href",
        localName: "href",
        namespaceURI: XLINK_NS,
        value: "#also-safe"
      }
    ]);

    const root = new MockElement(
      "svg",
      [
        { name: "xmlns", localName: "xmlns", namespaceURI: null, value: "http://www.w3.org/2000/svg" },
        { name: "xmlns:x", localName: "x", namespaceURI: null, value: XLINK_NS },
        { name: "width", localName: "width", namespaceURI: null, value: "100" },
        { name: "height", localName: "height", namespaceURI: null, value: "100" }
      ],
      [unsafeAnchor, unsafeUse, safeAnchor, safeUse]
    );
    stubDom(root);

    const res = sanitizeSvgMarkup("<svg/>");
    expect(res.sanitizedSvg).not.toContain("example.invalid/inert-marker");
    expect(res.strippedCount).toBe(2);
    expect(unsafeAnchor.removedNS).toEqual([{ ns: XLINK_NS, localName: "href" }]);
    expect(unsafeAnchor.getAttribute("href")).toBe("#safe");
    expect(root.children).not.toContain(unsafeUse);
    expect(root.children).toContain(safeAnchor);
    expect(root.children).toContain(safeUse);
    expect(res.sanitizedSvg).toContain('x:href="#safe"');
    expect(res.sanitizedSvg).toContain('x:href="#also-safe"');
  });

  it("allows benign shallow local <use> chains within depth and expansion limits", () => {
    const benign = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">
        <defs>
          <circle id="dot" cx="5" cy="5" r="4" />
          <g id="pair">
            <use href="#dot" x="0" />
            <use xlink:href="#dot" x="10" />
          </g>
        </defs>
        <use href="#pair" y="0" />
        <use href="#pair" y="20" />
        <use href="#missing-id" />
      </svg>
    `;
    const res = sanitizeSvgMarkup(benign);
    expect(res.sanitizedSvg).toContain('href="#pair"');
    expect(res.width).toBe(100);
    expect(res.height).toBe(100);
  });

  it("rejects oversized SVG input exceeding MAX_SVG_INPUT_BYTES", () => {
    const padding = "a".repeat(MAX_SVG_INPUT_BYTES + 64);
    const oversized = `<svg xmlns="http://www.w3.org/2000/svg"><!--${padding}--></svg>`;
    expect(() => sanitizeSvgMarkup(oversized)).toThrow(/maximum allowed size/i);
  });

  it("rejects SVGs exceeding MAX_SVG_ELEMENT_COUNT", () => {
    const rects = "<rect/>".repeat(MAX_SVG_ELEMENT_COUNT + 1);
    const huge = `<svg xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
    expect(() => sanitizeSvgMarkup(huge)).toThrow(/maximum allowed element count/i);
  });

  it("rejects SVGs exceeding MAX_SVG_DOM_DEPTH", () => {
    const open = "<g>".repeat(MAX_SVG_DOM_DEPTH);
    const close = "</g>".repeat(MAX_SVG_DOM_DEPTH);
    const deep = `<svg xmlns="http://www.w3.org/2000/svg">${open}<rect/>${close}</svg>`;
    expect(() => sanitizeSvgMarkup(deep)).toThrow(/maximum allowed nesting depth/i);
  });

  it("rejects cyclic <use> references (mutual, ancestor, direct, xlink:href, entity-encoded, duplicate id)", () => {
    const mutual = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <g id="c1"><use href="#c2"/></g>
        <g id="c2"><use href="#c1"/></g>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(mutual)).toThrow(/cyclic <use>/i);

    const ancestor = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <g id="outer"><g><use href="#outer"/></g></g>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(ancestor)).toThrow(/cyclic <use>/i);

    const selfRef = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <use id="self" href="#self"/>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(selfRef)).toThrow(/cyclic <use>/i);

    const entityAndXlink = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
        <g id="c1"><use xlink:href="  &#x23;c2  "/></g>
        <g id="c2"><use href="&#35;c1"/></g>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(entityAndXlink)).toThrow(/cyclic <use>/i);

    const duplicateId = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <rect id="dup" width="10" height="10"/>
        <g id="dup"><use href="#dup"/></g>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(duplicateId)).toThrow(/cyclic <use>/i);
  });

  it("rejects nested <use> chains exceeding MAX_SVG_USE_DEPTH", () => {
    const layers: string[] = ['<circle id="l0" r="2"/>'];
    for (let i = 1; i <= MAX_SVG_USE_DEPTH; i++) {
      layers.push(`<g id="l${i}"><use href="#l${i - 1}"/></g>`);
    }
    const tooDeepUse = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <defs>${layers.join("")}</defs>
        <use href="#l${MAX_SVG_USE_DEPTH}"/>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(tooDeepUse)).toThrow(/<use> nesting depth/i);
  });

  it("rejects high fan-out <use> expansion exceeding MAX_SVG_EXPANDED_USE_INSTANCES", () => {
    // 3 levels of fan-out (depth <= MAX_SVG_USE_DEPTH) producing > 2,000 expanded nodes
    const fan10 = (target: string) => `<use href="#${target}"/>`.repeat(10);
    const bomb = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <defs>
          <g id="g0"><rect width="1" height="1"/></g>
          <g id="g1">${fan10("g0")}</g>
          <g id="g2">${fan10("g1")}</g>
          <g id="g3">${fan10("g2")}</g>
        </defs>
        <use href="#g3"/>
      </svg>
    `;
    expect(MAX_SVG_EXPANDED_USE_INSTANCES).toBeLessThan(10_000);
    expect(() => sanitizeSvgMarkup(bomb)).toThrow(/expanded <use> instance count/i);
  });
});

function parseSimpleSvgToMockDoc(markup: string): {
  documentElement: MockElement | null;
  querySelector: (selector: string) => null;
} {
  const tagRe = /<(\/?)\s*([a-zA-Z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  const attrRe = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const stack: MockElement[] = [];
  let root: MockElement | null = null;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(markup)) !== null) {
    const isClosing = match[1] === "/";
    const rawTag = match[2];
    const localTag = rawTag.includes(":") ? rawTag.slice(rawTag.lastIndexOf(":") + 1) : rawTag;
    if (isClosing) {
      if (stack.length > 0) stack.pop();
      continue;
    }
    let rawAttrs = match[3] ?? "";
    const trimmed = rawAttrs.trimEnd();
    const isSelfClosing = trimmed.endsWith("/");
    if (isSelfClosing) rawAttrs = trimmed.slice(0, -1);

    const attrs: MockAttr[] = [];
    attrRe.lastIndex = 0;
    let aMatch: RegExpExecArray | null;
    while ((aMatch = attrRe.exec(rawAttrs)) !== null) {
      const name = aMatch[1];
      const colonIdx = name.lastIndexOf(":");
      attrs.push({
        name,
        localName: colonIdx >= 0 ? name.slice(colonIdx + 1) : name,
        namespaceURI: name.startsWith("xlink:") ? "http://www.w3.org/1999/xlink" : null,
        value: aMatch[2] ?? aMatch[3] ?? ""
      });
    }
    const el = new MockElement(localTag, attrs);
    if (stack.length > 0) {
      stack[stack.length - 1].appendChild(el);
    } else {
      root = el;
    }
    if (!isSelfClosing) {
      stack.push(el);
    }
  }
  return {
    documentElement: root,
    querySelector: () => null
  };
}

describe("svgSanitizer (DOMParser path)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function installMockDomGlobals(): void {
    vi.stubGlobal(
      "DOMParser",
      class {
        parseFromString(str: string) {
          return parseSimpleSvgToMockDoc(str);
        }
      }
    );

    vi.stubGlobal(
      "XMLSerializer",
      class {
        serializeToString(node: MockElement): string {
          return node.serialize();
        }
      }
    );
  }

  it("allows benign local <use> and rejects element count, depth, cyclic <use>, and fan-out bombs via DOMParser", () => {
    installMockDomGlobals();

    const benign = `
      <svg xmlns="http://www.w3.org/2000/svg" width="120" height="60">
        <defs><circle id="dot" cx="5" cy="5" r="4"/></defs>
        <use href="#dot" x="10"/>
      </svg>
    `;
    const ok = sanitizeSvgMarkup(benign);
    expect(ok.sanitizedSvg).toContain('href="#dot"');
    expect(ok.width).toBe(120);
    expect(ok.height).toBe(60);

    const tooMany = `<svg xmlns="http://www.w3.org/2000/svg">${"<rect/>".repeat(MAX_SVG_ELEMENT_COUNT + 1)}</svg>`;
    expect(() => sanitizeSvgMarkup(tooMany)).toThrow(/maximum allowed element count/i);

    const tooDeep = `<svg xmlns="http://www.w3.org/2000/svg">${"<g>".repeat(MAX_SVG_DOM_DEPTH)}<rect/>${"</g>".repeat(MAX_SVG_DOM_DEPTH)}</svg>`;
    expect(() => sanitizeSvgMarkup(tooDeep)).toThrow(/maximum allowed nesting depth/i);

    const cyclic = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <g id="c1"><use href="#c2"/></g>
        <g id="c2"><use href="#c1"/></g>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(cyclic)).toThrow(/cyclic <use>/i);

    const fan10 = (target: string) => `<use href="#${target}"/>`.repeat(10);
    const bomb = `
      <svg xmlns="http://www.w3.org/2000/svg">
        <defs>
          <g id="g0"><rect width="1" height="1"/></g>
          <g id="g1">${fan10("g0")}</g>
          <g id="g2">${fan10("g1")}</g>
          <g id="g3">${fan10("g2")}</g>
        </defs>
        <use href="#g3"/>
      </svg>
    `;
    expect(() => sanitizeSvgMarkup(bomb)).toThrow(/expanded <use> instance count/i);
  });
});
