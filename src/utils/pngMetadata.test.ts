import { describe, expect, it } from "vitest";
import {
  crc32,
  embedPngParametersBlob,
  embedPngTextChunks,
  formatAutomatic1111Parameters,
  isValidPngSignature,
  parseAutomatic1111Parameters,
  readPngTextChunks,
  sanitizePngTextKeyword,
  sanitizePngTextValue
} from "./pngMetadata";

function buildChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length), false);
  return out;
}

function buildMinimalPng(): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, 1, false); // width = 1
  ihdrView.setUint32(4, 1, false); // height = 1
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // RGBA
  const ihdr = buildChunk("IHDR", ihdrData);
  const idat = buildChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = buildChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let off = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function listChunkTypes(png: Uint8Array): Array<{ type: string; crcValid: boolean }> {
  const chunks: Array<{ type: string; crcValid: boolean }> = [];
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = view.getUint32(offset, false);
    const type =
      String.fromCharCode(png[offset + 4]) +
      String.fromCharCode(png[offset + 5]) +
      String.fromCharCode(png[offset + 6]) +
      String.fromCharCode(png[offset + 7]);
    const expectedCrc = view.getUint32(offset + 8 + length, false);
    const actualCrc = crc32(png, offset + 4, offset + 8 + length);
    chunks.push({ type, crcValid: expectedCrc === actualCrc });
    offset += 12 + length;
    if (type === "IEND") break;
  }
  return chunks;
}

describe("pngMetadata", () => {
  it("computes standard IEEE 802.3 CRC-32 values", () => {
    const sample = new TextEncoder().encode("123456789");
    expect(crc32(sample)).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0x00000000);
  });

  it("embeds tEXt chunks immediately before IEND with valid CRCs", () => {
    const png = buildMinimalPng();
    const params = formatAutomatic1111Parameters({
      prompt: "a futuristic greenhouse inside a misty pine forest, photorealistic",
      steps: 4,
      seed: 482917,
      width: 512,
      height: 512,
      model: "ajmalpy575/dreamlite2-mobile-webgpu-onnx"
    });

    const embedded = embedPngTextChunks(png, {
      parameters: params,
      Software: "Kroma Studio"
    });

    const chunks = listChunkTypes(embedded);
    expect(chunks.map(c => c.type)).toEqual(["IHDR", "IDAT", "tEXt", "tEXt", "IEND"]);
    expect(chunks.every(c => c.crcValid)).toBe(true);

    const parsed = readPngTextChunks(embedded);
    expect(parsed.parameters).toBe(params);
    expect(parsed.Software).toBe("Kroma Studio");
  });

  it("falls back to original buffer when input is not a valid PNG or lacks IEND", () => {
    const notPng = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(embedPngTextChunks(notPng, { parameters: "test" })).toBe(notPng);

    const truncatedPng = buildMinimalPng().slice(0, 20);
    expect(embedPngTextChunks(truncatedPng, { parameters: "test" })).toBe(truncatedPng);
  });

  it("sanitizes non-Latin-1 characters and NUL bytes in tEXt chunks", () => {
    expect(sanitizePngTextKeyword("  param\u0000eters  ")).toBe("parameters");
    expect(sanitizePngTextValue("sun\u0000set — café 🌸")).toBe("sunset - café ?");

    const png = buildMinimalPng();
    const embedded = embedPngTextChunks(png, {
      parameters: "aurora corgi 🐾 — night"
    });
    const parsed = readPngTextChunks(embedded);
    expect(parsed.parameters).toBe("aurora corgi ? - night");
  });

  it("embeds Automatic1111 parameters into a PNG Blob and falls back gracefully on invalid blobs", async () => {
    const png = buildMinimalPng();
    const blob = new Blob([png.buffer as ArrayBuffer], { type: "image/png" });
    const withMeta = await embedPngParametersBlob(blob, {
      prompt: "a ceramic teacup beside fresh lavender",
      steps: 4,
      seed: 12345,
      width: 512,
      height: 512,
      model: "ajmalpy575/dreamlite2-mobile-webgpu-onnx"
    });

    const bytes = new Uint8Array(await withMeta.arrayBuffer());
    const parsed = readPngTextChunks(bytes);
    expect(parsed.parameters).toContain("a ceramic teacup beside fresh lavender");
    expect(parsed.parameters).toContain("Steps: 4, Seed: 12345, Size: 512x512");

    const invalidBlob = new Blob(["not a png"], { type: "image/png" });
    const fallback = await embedPngParametersBlob(invalidBlob, {
      prompt: "test",
      steps: 4,
      seed: 1,
      width: 512,
      height: 512,
      model: "test-model"
    });
    expect(fallback).toBe(invalidBlob);
  });

  it("validates PNG file signatures locally", () => {
    expect(isValidPngSignature(buildMinimalPng())).toBe(true);
    expect(isValidPngSignature(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]))).toBe(false);
    expect(isValidPngSignature(new Uint8Array([0x89, 0x50, 0x4e]))).toBe(false);
  });

  it("round-trips Kroma Studio parameters formatted by formatAutomatic1111Parameters", async () => {
    const meta = {
      prompt: "a coastal lighthouse on rocky cliffs at golden sunset, dramatic sky",
      steps: 4,
      seed: 482910,
      width: 512,
      height: 512,
      model: "cfahlgren1/MiniT2I-B-16-MF-compact-webgpu-int8"
    };

    const blob = new Blob([buildMinimalPng().buffer as ArrayBuffer], { type: "image/png" });
    const embeddedBlob = await embedPngParametersBlob(blob, meta);
    const bytes = new Uint8Array(await embeddedBlob.arrayBuffer());
    const chunks = readPngTextChunks(bytes);
    const parsed = parseAutomatic1111Parameters(chunks.parameters);

    expect(parsed).toEqual({
      prompt: meta.prompt,
      steps: 4,
      seed: 482910,
      width: 512,
      height: 512,
      model: meta.model
    });
  });

  it("parses standard Automatic1111 WebUI parameters with negative prompts, multi-line prompts, and quoted commas", () => {
    const raw = [
      "a cozy cabin in the snow,",
      "warm lantern light in the window",
      "Negative prompt: blurry, lowres, watermark",
      'Steps: 20, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 0, Size: 768x512, Model hash: abcd1234, Model: dreamshaper_8, Lora hashes: "detail: 123, lighting: 456"'
    ].join("\r\n");

    const parsed = parseAutomatic1111Parameters(raw);
    expect(parsed).toEqual({
      prompt: "a cozy cabin in the snow,\nwarm lantern light in the window",
      negativePrompt: "blurry, lowres, watermark",
      steps: 20,
      seed: 0,
      width: 768,
      height: 512,
      model: "dreamshaper_8",
      extras: {
        Sampler: "DPM++ 2M Karras",
        "CFG scale": "7",
        "Model hash": "abcd1234",
        "Lora hashes": "detail: 123, lighting: 456"
      }
    });
  });

  it("returns null for empty or unrecognized parameters text and ignores negative seeds", () => {
    expect(parseAutomatic1111Parameters("")).toBeNull();
    expect(parseAutomatic1111Parameters("just some random comment without parameters")).toBeNull();

    const parsed = parseAutomatic1111Parameters("sunset beach\nSteps: 6, Seed: -1, Model: custom_v1");
    expect(parsed).toEqual({
      prompt: "sunset beach",
      steps: 6,
      model: "custom_v1"
    });
  });
});
