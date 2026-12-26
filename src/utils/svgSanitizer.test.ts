import { describe, expect, it } from "vitest";
import {
  parseSvgLength,
  parseSvgViewBox,
  prepareSvgForRasterization,
  sanitizeSvgMarkup
} from "./svgSanitizer";

describe("svgSanitizer", () => {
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
});
