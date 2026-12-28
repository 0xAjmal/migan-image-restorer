import { describe, expect, it } from "vitest";
import {
  StreamingGifEncoder,
  buildGlobalPalette,
  quantizeFrameWithLut
} from "./gifEncoder";

function makeSolidFrame(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  return buf;
}

function makeGradientFrame(width: number, height: number, offset = 0): Uint8Array {
  const buf = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = (Math.round((x / Math.max(1, width - 1)) * 255) + offset) & 255;
      buf[idx + 1] = (Math.round((y / Math.max(1, height - 1)) * 255) + offset) & 255;
      buf[idx + 2] = ((x + y) * 3 + offset) & 255;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

describe("gifEncoder", () => {
  it("builds a 256-color RGB palette from multi-frame RGBA samples", () => {
    const f1 = makeSolidFrame(16, 16, 20, 40, 200);
    const f2 = makeSolidFrame(16, 16, 220, 120, 30);
    const palette = buildGlobalPalette([f1, f2]);
    expect(palette.length).toBe(256 * 3);

    const lut = new Int16Array(32768).fill(-1);
    const idx1 = quantizeFrameWithLut(f1, palette, lut);
    const idx2 = quantizeFrameWithLut(f2, palette, lut);
    expect(idx1.length).toBe(16 * 16);
    expect(idx1[0]).not.toBe(idx2[0]);
  });

  it("handles gradient frames with more than 256 unique colors via median-cut", () => {
    const grad = makeGradientFrame(64, 64);
    const palette = buildGlobalPalette([grad]);
    expect(palette.length).toBe(768);
    // Palette should contain diverse non-zero entries
    let nonZero = 0;
    for (let i = 0; i < 256; i++) {
      if (palette[i * 3] > 0 || palette[i * 3 + 1] > 0 || palette[i * 3 + 2] > 0) {
        nonZero++;
      }
    }
    expect(nonZero).toBeGreaterThan(32);
  });

  it("produces a valid looping GIF89a binary with NETSCAPE2.0 extension and trailer", () => {
    const w = 32;
    const h = 24;
    const frameA = makeGradientFrame(w, h, 0);
    const frameB = makeGradientFrame(w, h, 40);

    const encoder = new StreamingGifEncoder(w, h, [frameA, frameB], 0);
    encoder.addFrame(frameA, 7);
    encoder.addFrame(frameB, 7);
    const bytes = encoder.finish();

    // Header "GIF89a"
    const header = String.fromCharCode(...bytes.subarray(0, 6));
    expect(header).toBe("GIF89a");

    // Logical Screen Descriptor dimensions (little-endian)
    expect(bytes[6] | (bytes[7] << 8)).toBe(w);
    expect(bytes[8] | (bytes[9] << 8)).toBe(h);
    expect(bytes[10]).toBe(0xf7); // GCT present, 256 colors

    // NETSCAPE2.0 application extension starts right after 13-byte header+LSD + 768-byte GCT = offset 781
    const netscapeOffset = 13 + 768;
    expect(bytes[netscapeOffset]).toBe(0x21);
    expect(bytes[netscapeOffset + 1]).toBe(0xff);
    expect(bytes[netscapeOffset + 2]).toBe(0x0b);
    const appId = String.fromCharCode(...bytes.subarray(netscapeOffset + 3, netscapeOffset + 14));
    expect(appId).toBe("NETSCAPE2.0");

    // Loop count = 0 (infinite)
    expect(bytes[netscapeOffset + 16]).toBe(0x00);
    expect(bytes[netscapeOffset + 17]).toBe(0x00);

    // Trailer 0x3B
    expect(bytes[bytes.length - 1]).toBe(0x3b);
    expect(bytes.length).toBeGreaterThan(900);
  });

  it("throws if frames are added after finish()", () => {
    const frame = makeSolidFrame(4, 4, 128, 128, 128);
    const encoder = new StreamingGifEncoder(4, 4, [frame]);
    encoder.addFrame(frame, 10);
    encoder.finish();
    expect(() => encoder.addFrame(frame, 10)).toThrow();
  });
});
