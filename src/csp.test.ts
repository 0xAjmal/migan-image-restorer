import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";
import styleCss from "./style.css?raw";

function parseCspDirectives(html: string): Map<string, string[]> {
  const metaMatch = html.match(
    /<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i
  );
  if (!metaMatch) {
    throw new Error("Missing Content-Security-Policy meta tag in index.html");
  }
  const contentMatch = metaMatch[0].match(/content="([^"]+)"|content='([^']+)'/i);
  const contentValue = contentMatch?.[1] ?? contentMatch?.[2];
  if (!contentValue) {
    throw new Error("Content-Security-Policy meta tag is missing a content attribute");
  }

  const directives = new Map<string, string[]>();
  for (const part of contentValue.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...values] = tokens;
    directives.set(name.toLowerCase(), values);
  }
  return directives;
}

describe("Content Security Policy in index.html", () => {
  it("defines a CSP meta tag inside <head> before script tags", () => {
    const headMatch = indexHtml.match(/<head>([\s\S]*?)<\/head>/i);
    expect(headMatch).not.toBeNull();
    const head = headMatch![1];
    expect(head).toMatch(/<meta\b[^>]*http-equiv=["']Content-Security-Policy["']/i);
    const cspIdx = indexHtml.search(/http-equiv=["']Content-Security-Policy["']/i);
    const scriptIdx = indexHtml.search(/<script\b/i);
    expect(cspIdx).toBeGreaterThan(-1);
    expect(scriptIdx).toBeGreaterThan(cspIdx);
  });

  it("enforces required strict CSP directives", () => {
    const directives = parseCspDirectives(indexHtml);

    expect(directives.get("default-src")).toEqual(["'self'"]);
    expect(directives.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(directives.get("worker-src")).toEqual(["'self'", "blob:"]);
    expect(directives.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directives.get("font-src")).toEqual(["'self'"]);
    expect(directives.get("img-src")).toEqual(["'self'", "blob:", "data:"]);
    expect(directives.get("connect-src")).toEqual([
      "'self'",
      "blob:",
      "https://huggingface.co",
      "https://*.hf.co"
    ]);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
  });

  it("omits directives unsupported in CSP meta elements", () => {
    const directives = parseCspDirectives(indexHtml);
    expect(directives.has("frame-ancestors")).toBe(false);
    expect(directives.has("report-uri")).toBe(false);
  });

  it("does not import unpinned external stylesheets in src/style.css", () => {
    expect(styleCss).not.toMatch(/fonts\.googleapis\.com/i);
  });
});
