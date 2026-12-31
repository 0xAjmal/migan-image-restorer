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
  "nitroDit",
  "nitroVae"
] as const;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

describe("model manifest", () => {
  it("defines all required model entries", () => {
    expect(Object.keys(manifest).sort()).toEqual([...REQUIRED_MODELS].sort());
  });

  it("has valid required fields, HTTPS URLs, and 64-char lowercase hex SHA-256 digests", () => {
    const seenLocalFiles = new Set<string>();

    for (const [key, entry] of Object.entries(manifest)) {
      expect(typeof entry.localFile, `${key}.localFile`).toBe("string");
      expect(entry.localFile.length, `${key}.localFile non-empty`).toBeGreaterThan(0);
      expect(entry.localFile.endsWith(".onnx"), `${key}.localFile extension`).toBe(true);
      expect(entry.localFile.includes("/") || entry.localFile.includes("\\"), `${key}.localFile path`).toBe(false);
      expect(seenLocalFiles.has(entry.localFile), `${key}.localFile unique`).toBe(false);
      seenLocalFiles.add(entry.localFile);

      expect(typeof entry.url, `${key}.url`).toBe("string");
      const parsed = new URL(entry.url);
      expect(parsed.protocol, `${key}.url protocol`).toBe("https:");

      expect(typeof entry.sha256, `${key}.sha256`).toBe("string");
      expect(entry.sha256, `${key}.sha256 format`).toMatch(SHA256_HEX_RE);

      if ("remoteOnly" in entry && entry.remoteOnly !== undefined) {
        expect(typeof entry.remoteOnly, `${key}.remoteOnly`).toBe("boolean");
      }
    }

    expect(manifest.nitroDit.remoteOnly).toBe(true);
    expect(manifest.nitroVae.remoteOnly).toBe(true);
  });
});
