import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import swSource from "../../public/sw.js?raw";
import { SAMPLE_IMAGES, fetchSampleAsFile } from "./sampleImages";

const MAX_SAMPLE_BYTES = 150 * 1024;
const PUBLIC_DIR = path.resolve(process.cwd(), "public");

const VALID_WORKSPACES = new Set(["restore", "edit", "expand", "enhance", "cutout", "batch"]);

describe("SAMPLE_IMAGES manifest and bundled assets", () => {
  it("registers five sample images using relative ./samples/ WebP paths with valid workspaces", () => {
    expect(SAMPLE_IMAGES).toHaveLength(5);
    const ids = new Set<string>();
    const workspaces = new Set<string>();
    for (const sample of SAMPLE_IMAGES) {
      expect(ids.has(sample.id)).toBe(false);
      ids.add(sample.id);
      expect(sample.label.trim().length).toBeGreaterThan(0);
      expect(sample.alt.trim().length).toBeGreaterThan(0);
      expect(sample.src).toMatch(/^\.\/samples\/[a-z0-9-]+\.webp$/);
      expect(sample.mimeType).toBe("image/webp");
      expect(VALID_WORKSPACES.has(sample.workspace)).toBe(true);
      workspaces.add(sample.workspace);
    }
    expect(workspaces.has("restore")).toBe(true);
    expect(workspaces.has("expand")).toBe(true);
    expect(workspaces.has("enhance")).toBe(true);
    expect(workspaces.has("cutout")).toBe(true);
  });

  it("bundles every sample WebP asset locally under 150 KB", () => {
    for (const sample of SAMPLE_IMAGES) {
      const relPath = sample.src.replace(/^\.\//, "");
      const absPath = path.join(PUBLIC_DIR, relPath);
      expect(fs.existsSync(absPath), `Missing sample file: ${relPath}`).toBe(true);
      const stat = fs.statSync(absPath);
      expect(stat.size).toBeGreaterThan(0);
      expect(stat.size).toBeLessThan(MAX_SAMPLE_BYTES);
      // Verify WebP RIFF/WEBP file header
      const header = fs.readFileSync(absPath).subarray(0, 12);
      expect(header.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(header.subarray(8, 12).toString("ascii")).toBe("WEBP");
    }
  });

  it("caches /samples/ GET requests in public/sw.js SHELL_CACHE", () => {
    expect(swSource).toContain('url.pathname.includes("/samples/")');
  });
});

describe("fetchSampleAsFile", () => {
  const sample = SAMPLE_IMAGES[0];

  it("wraps a fetched WebP blob into a File with expected name and MIME type", async () => {
    const bytes = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]);
    const mockFetch: typeof fetch = async input => {
      expect(input).toBe(sample.src);
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": "image/webp" }
      });
    };

    const file = await fetchSampleAsFile(sample, mockFetch);
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe(sample.fileName);
    expect(file.type).toBe("image/webp");
    expect(file.size).toBe(bytes.byteLength);
  });

  it("reports a clear offline error when service worker returns 503", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response("Offline and not cached", { status: 503 });

    await expect(fetchSampleAsFile(sample, mockFetch)).rejects.toThrow(
      /not cached for offline use/i
    );
  });

  it("rejects HTML fallback responses with a clear error", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response("<!doctype html><html></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });

    await expect(fetchSampleAsFile(sample, mockFetch)).rejects.toThrow(
      /unexpected response/i
    );
  });

  it("rejects network errors with a clear error", async () => {
    const mockFetch: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };

    await expect(fetchSampleAsFile(sample, mockFetch)).rejects.toThrow(
      /Could not load sample/i
    );
  });
});
