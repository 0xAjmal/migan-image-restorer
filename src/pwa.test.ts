import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";
import swSource from "../public/sw.js?raw";

const ROOT = path.resolve(import.meta.dirname, "..");

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

describe("PWA manifest, icons, and service worker source", () => {
  it("declares 192x192, 512x512, and 512x512 maskable PNG icons with relative paths in manifest.webmanifest", () => {
    const manifestPath = path.join(ROOT, "public/manifest.webmanifest");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    expect(manifest.start_url).toBe("./");

    const icon192 = manifest.icons.find(
      i => i.type === "image/png" && i.sizes === "192x192" && (i.purpose ?? "any").includes("any")
    );
    const icon512 = manifest.icons.find(
      i => i.type === "image/png" && i.sizes === "512x512" && (i.purpose ?? "any").includes("any")
    );
    const icon512Maskable = manifest.icons.find(
      i => i.type === "image/png" && i.sizes === "512x512" && i.purpose === "maskable"
    );

    expect(icon192).toBeDefined();
    expect(icon512).toBeDefined();
    expect(icon512Maskable).toBeDefined();

    for (const icon of [icon192!, icon512!, icon512Maskable!]) {
      expect(icon.src.startsWith("./")).toBe(true);
      const diskPath = path.join(ROOT, "public", icon.src.replace(/^\.\//, ""));
      expect(fs.existsSync(diskPath), `${icon.src} exists`).toBe(true);
      const [expectedW, expectedH] = icon.sizes.split("x").map(Number);
      expect(readPngDimensions(diskPath)).toEqual({ width: expectedW, height: expectedH });
    }
  });

  it("links a 180x180 apple-touch-icon in index.html", () => {
    const match = indexHtml.match(/<link\b[^>]*rel=["']apple-touch-icon["'][^>]*>/i);
    expect(match).not.toBeNull();
    const hrefMatch = match![0].match(/href=["']([^"']+)["']/i);
    expect(hrefMatch).not.toBeNull();
    expect(hrefMatch![1]).toBe("./icons/apple-touch-icon.png");

    const diskPath = path.join(ROOT, "public/icons/apple-touch-icon.png");
    expect(fs.existsSync(diskPath)).toBe(true);
    expect(readPngDimensions(diskPath)).toEqual({ width: 180, height: 180 });
  });

  it("configures build-injected precache placeholders, cache cleanup, and .onnx exclusion in public/sw.js", () => {
    expect(swSource).toContain("__BUILD_HASH__");
    expect(swSource).toContain("/* __PRECACHE_MANIFEST__ */");
    expect(swSource).toContain('k.startsWith("migan-shell-") && k !== SHELL_CACHE');
    expect(swSource).toContain('url.pathname.endsWith(".onnx")');
  });
});
