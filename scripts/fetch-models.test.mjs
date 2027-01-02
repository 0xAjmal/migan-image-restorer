import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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

  it("downloads and verifies every asset in a multi-asset bundle entry", async () => {
    const dir = await makeTempDir();
    const graphPayload = Buffer.from("graph-bytes");
    const vocabPayload = Buffer.from('{"vocab":true}');
    const graphDigest = createHash("sha256").update(graphPayload).digest("hex");
    const vocabDigest = createHash("sha256").update(vocabPayload).digest("hex");

    const manifestPath = path.join(dir, "manifest.json");
    const outDir = path.join(dir, "public", "models");
    await writeFile(
      manifestPath,
      JSON.stringify({
        bundleModel: {
          assets: [
            {
              localFile: "bundle.onnx",
              url: "https://example.com/bundle.onnx",
              sha256: graphDigest
            },
            {
              localFile: "bundle_vocab.json",
              url: "https://example.com/bundle_vocab.json",
              sha256: vocabDigest
            }
          ]
        }
      })
    );

    const fetchImpl = vi.fn(async (url) => {
      if (url.endsWith("bundle.onnx")) {
        return new Response(graphPayload, { status: 200 });
      }
      return new Response(vocabPayload, { status: 200 });
    });

    await fetchModels({ manifestPath, outDir, fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect((await readFile(path.join(outDir, "bundle.onnx"))).equals(graphPayload)).toBe(true);
    expect((await readFile(path.join(outDir, "bundle_vocab.json"))).equals(vocabPayload)).toBe(true);
  });

  it("skips remoteOnly models and bundles without fetching and deletes any stale local files", async () => {
    const dir = await makeTempDir();
    const payload = Buffer.from("bundled-model-payload");
    const digest = createHash("sha256").update(payload).digest("hex");

    const manifestPath = path.join(dir, "manifest.json");
    const outDir = path.join(dir, "public", "models");
    await mkdir(outDir, { recursive: true });
    const stalePath = path.join(outDir, "remote-only.onnx");
    const staleBundlePath = path.join(outDir, "remote-bundle.onnx");
    await writeFile(stalePath, Buffer.from("stale-local-copy"));
    await writeFile(staleBundlePath, Buffer.from("stale-bundle-copy"));

    await writeFile(
      manifestPath,
      JSON.stringify({
        remoteModel: {
          localFile: "remote-only.onnx",
          url: "https://example.com/remote-only.onnx",
          sha256: "b".repeat(64),
          remoteOnly: true
        },
        remoteBundle: {
          remoteOnly: true,
          assets: [
            {
              localFile: "remote-bundle.onnx",
              url: "https://example.com/remote-bundle.onnx",
              sha256: "c".repeat(64)
            }
          ]
        },
        bundledModel: {
          localFile: "bundled.onnx",
          url: "https://example.com/bundled.onnx",
          sha256: digest
        }
      })
    );

    const fetchImpl = vi.fn(async () => new Response(payload, { status: 200 }));

    await fetchModels({ manifestPath, outDir, fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith("https://example.com/bundled.onnx");
    await expect(stat(stalePath)).rejects.toThrow();
    await expect(stat(staleBundlePath)).rejects.toThrow();
    const written = await readFile(path.join(outDir, "bundled.onnx"));
    expect(written.equals(payload)).toBe(true);
  });
});
