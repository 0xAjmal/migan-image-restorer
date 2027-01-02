import { describe, expect, it } from "vitest";
import manifest from "./manifest.json";

const REQUIRED_MODELS = [
  "migan",
  "lama",
  "span2x",
  "span4x",
  "cutout",
  "denoise",
  "faceDetect",
  "faceRestore",
  "samEncoder",
  "samDecoder",
  "colorize",
  "depth",
  "minit2i",
  "dreamlite2"
] as const;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const ALLOWED_ASSET_EXTENSIONS = [".onnx", ".onnx.data", ".bin", ".json"] as const;

type ManifestAsset = {
  localFile: string;
  url: string;
  sha256: string;
  maxBytes?: number;
  remoteOnly?: boolean;
};

type ManifestEntry = ManifestAsset | { remoteOnly?: boolean; assets: readonly ManifestAsset[] };

describe("model manifest", () => {
  it("defines all required model and bundle entries", () => {
    expect(Object.keys(manifest).sort()).toEqual([...REQUIRED_MODELS].sort());
    expect(manifest.minit2i.assets).toHaveLength(3);
    expect(manifest.dreamlite2.assets).toHaveLength(6);
  });

  it("has valid required fields, HTTPS URLs, and 64-char lowercase hex SHA-256 digests", () => {
    const seenLocalFiles = new Set<string>();

    for (const [key, rawEntry] of Object.entries(manifest) as Array<[string, ManifestEntry]>) {
      if ("remoteOnly" in rawEntry && rawEntry.remoteOnly !== undefined) {
        expect(typeof rawEntry.remoteOnly, `${key}.remoteOnly`).toBe("boolean");
      }

      const assets = "assets" in rawEntry ? rawEntry.assets : [rawEntry];
      expect(assets.length, `${key} has assets`).toBeGreaterThan(0);

      for (const asset of assets) {
        expect(typeof asset.localFile, `${key}.localFile`).toBe("string");
        expect(asset.localFile.length, `${key}.localFile non-empty`).toBeGreaterThan(0);
        const hasValidExt = ALLOWED_ASSET_EXTENSIONS.some(ext => asset.localFile.endsWith(ext));
        expect(hasValidExt, `${key}.${asset.localFile} extension`).toBe(true);
        expect(
          asset.localFile.includes("/") || asset.localFile.includes("\\"),
          `${key}.${asset.localFile} path`
        ).toBe(false);
        expect(seenLocalFiles.has(asset.localFile), `${key}.${asset.localFile} unique`).toBe(false);
        seenLocalFiles.add(asset.localFile);

        expect(typeof asset.url, `${key}.${asset.localFile}.url`).toBe("string");
        const parsed = new URL(asset.url);
        expect(parsed.protocol, `${key}.${asset.localFile}.url protocol`).toBe("https:");

        expect(typeof asset.sha256, `${key}.${asset.localFile}.sha256`).toBe("string");
        expect(asset.sha256, `${key}.${asset.localFile}.sha256 format`).toMatch(SHA256_HEX_RE);

        if ("assets" in rawEntry) {
          expect(typeof asset.maxBytes, `${key}.${asset.localFile}.maxBytes`).toBe("number");
          expect(asset.maxBytes, `${key}.${asset.localFile}.maxBytes positive`).toBeGreaterThan(0);
        }

        if ("remoteOnly" in asset && asset.remoteOnly !== undefined) {
          expect(typeof asset.remoteOnly, `${key}.${asset.localFile}.remoteOnly`).toBe("boolean");
        }
      }
    }

    expect(manifest.minit2i.remoteOnly).toBe(true);
    expect(manifest.dreamlite2.remoteOnly).toBe(true);
  });
});
