import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchModels } from "./fetch-models.mjs";

const tempDirs = [];

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "fetch-models-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    await rm(dir, { recursive: true, force: true });
  }
});

describe("fetchModels", () => {
  it("downloads models, verifies SHA-256, and skips already-verified files", async () => {
    const dir = await makeTempDir();
    const payload = Buffer.from("fake-onnx-binary-payload");
    const digest = createHash("sha256").update(payload).digest("hex");

    const manifestPath = path.join(dir, "manifest.json");
    const outDir = path.join(dir, "public", "models");
    await writeFile(
      manifestPath,
      JSON.stringify({
        testModel: {
          localFile: "test-model.onnx",
          url: "https://example.com/test-model.onnx",
          sha256: digest
        }
      })
    );

    const fetchImpl = vi.fn(async () => new Response(payload, { status: 200 }));

    await fetchModels({ manifestPath, outDir, fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const written = await readFile(path.join(outDir, "test-model.onnx"));
    expect(written.equals(payload)).toBe(true);

    // Second run should detect existing verified file and skip re-downloading
    await fetchModels({ manifestPath, outDir, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("deletes the file and throws when SHA-256 verification fails", async () => {
    const dir = await makeTempDir();
    const manifestPath = path.join(dir, "manifest.json");
    const outDir = path.join(dir, "public", "models");
    await writeFile(
      manifestPath,
      JSON.stringify({
        badModel: {
          localFile: "bad-model.onnx",
          url: "https://example.com/bad-model.onnx",
          sha256: "0".repeat(64)
        }
      })
    );

    const fetchImpl = vi.fn(async () => new Response(Buffer.from("corrupted"), { status: 200 }));

    await expect(fetchModels({ manifestPath, outDir, fetchImpl })).rejects.toThrow(
      /SHA-256 mismatch/
    );
    await expect(stat(path.join(outDir, "bad-model.onnx"))).rejects.toThrow();
  });

  it("throws on non-OK HTTP responses without writing a file", async () => {
    const dir = await makeTempDir();
    const manifestPath = path.join(dir, "manifest.json");
    const outDir = path.join(dir, "public", "models");
    await writeFile(
      manifestPath,
      JSON.stringify({
        missingModel: {
          localFile: "missing.onnx",
          url: "https://example.com/missing.onnx",
          sha256: "a".repeat(64)
        }
      })
    );

    const fetchImpl = vi.fn(async () => new Response("Not Found", { status: 404 }));

    await expect(fetchModels({ manifestPath, outDir, fetchImpl })).rejects.toThrow(/HTTP 404/);
    await expect(stat(path.join(outDir, "missing.onnx"))).rejects.toThrow();
  });
});
