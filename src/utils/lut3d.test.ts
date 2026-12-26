import { describe, expect, it, afterEach, vi } from "vitest";
import {
  applyPixelAdjustments,
  countModifiedAdjustments,
  DEFAULT_ADJUSTMENTS,
  isDefaultAdjustments,
  type AdjustmentValues
} from "./imageOps";
import {
  computeLutContentHash,
  decodeLutDataBase64,
  encodeLutDataBase64,
  exportAdjustmentsToCubeLut,
  MAX_CUBE_LUT_FILE_BYTES,
  MAX_LUT_3D_ROWS,
  parseCubeLut,
  sampleLut3DTetrahedral,
  serializeCubeLut,
  type Lut3DSize
} from "./lut3d";
import { clearLutMemoryCache, setCachedLut3D } from "./lutStorage";

function buildCubeText(
  size: Lut3DSize,
  fn: (r: number, g: number, b: number) => [number, number, number],
  options?: {
    title?: string;
    crlf?: boolean;
    domainMin?: [number, number, number];
    domainMax?: [number, number, number];
  }
): string {
  const nl = options?.crlf ? "\r\n" : "\n";
  const lines: string[] = [
    "# Synthetic test LUT",
    `TITLE "${options?.title ?? `Test ${size}`}"`,
    `LUT_3D_SIZE ${size}`
  ];
  if (options?.domainMin) {
    lines.push(`DOMAIN_MIN ${options.domainMin.join(" ")}`);
  }
  if (options?.domainMax) {
    lines.push(`DOMAIN_MAX ${options.domainMax.join(" ")}`);
  }
  lines.push("");

  const maxIdx = size - 1;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const [or, og, ob] = fn(r / maxIdx, g / maxIdx, b / maxIdx);
        lines.push(`${or.toFixed(6)} ${og.toFixed(6)} ${ob.toFixed(6)}`);
      }
    }
  }
  return lines.join(nl) + nl;
}

afterEach(() => {
  clearLutMemoryCache();
});

describe("parseCubeLut", () => {
  it.each<Lut3DSize>([17, 33, 65])("parses valid %i³ .cube files with deterministic hash", size => {
    const text = buildCubeText(size, (r, g, b) => [r, g, b], {
      title: `Identity ${size}`,
      crlf: size === 33
    });
    const parsed = parseCubeLut(text);
    expect(parsed.size).toBe(size);
    expect(parsed.name).toBe(`Identity ${size}`);
    expect(parsed.data.length).toBe(size * size * size * 3);
    expect(parsed.domainMin).toEqual([0, 0, 0]);
    expect(parsed.domainMax).toEqual([1, 1, 1]);
    expect(parsed.contentHash).toMatch(/^[0-9a-f]{16}$/);

    // Deterministic across repeated parses
    const parsedAgain = parseCubeLut(text);
    expect(parsedAgain.contentHash).toBe(parsed.contentHash);
  });

  it("respects DOMAIN_MIN, DOMAIN_MAX, inline comments, and fallback filename", () => {
    const text = buildCubeText(17, (r, g, b) => [r, g, b], {
      title: "",
      domainMin: [0.1, 0.1, 0.1],
      domainMax: [0.9, 0.9, 0.9]
    }).replace('TITLE ""', "# no title header");
    const parsed = parseCubeLut(text, "Kodak_2383.cube");
    expect(parsed.name).toBe("Kodak_2383");
    expect(parsed.domainMin).toEqual([0.1, 0.1, 0.1]);
    expect(parsed.domainMax).toEqual([0.9, 0.9, 0.9]);
  });

  it("rejects LUT_1D_SIZE with a clear error message", () => {
    const text = "TITLE \"1D\"\nLUT_1D_SIZE 256\n0.0 0.0 0.0\n";
    expect(() => parseCubeLut(text)).toThrow(/LUT_1D_SIZE/i);
  });

  it("rejects unsupported LUT_3D_SIZE values", () => {
    const text = "LUT_3D_SIZE 9\n0 0 0\n";
    expect(() => parseCubeLut(text)).toThrow(/Unsupported LUT_3D_SIZE/i);
  });

  it("rejects mismatched row counts with expected vs actual details", () => {
    const text = "LUT_3D_SIZE 17\n0 0 0\n1 1 1\n";
    expect(() => parseCubeLut(text)).toThrow(/Row count mismatch.*4913.*2/i);
  });

  it("rejects missing LUT_3D_SIZE and malformed RGB rows", () => {
    expect(() => parseCubeLut("0 0 0\n1 1 1\n")).toThrow(/Missing LUT_3D_SIZE/i);
    expect(() => parseCubeLut("LUT_3D_SIZE 17\n0.5 0.5\n")).toThrow(/Malformed .cube RGB row/i);
    expect(() => parseCubeLut("LUT_3D_SIZE 17\n0.5 NaN 0.5\n")).toThrow(/non-numeric/i);
  });

  it("rejects inverted DOMAIN_MIN / DOMAIN_MAX", () => {
    const text = buildCubeText(17, (r, g, b) => [r, g, b], {
      domainMin: [1, 0, 0],
      domainMax: [0, 1, 1]
    });
    expect(() => parseCubeLut(text)).toThrow(/DOMAIN_MAX must be greater than DOMAIN_MIN/i);
  });

  it("handles CRLF, standalone CR, and mixed line endings identically", () => {
    const lfText = buildCubeText(17, (r, g, b) => [r, g, b], { title: "Line Endings" });
    const crlfText = lfText.replace(/\n/g, "\r\n");
    const crText = lfText.replace(/\n/g, "\r");
    // Mix \r\n, \r, and \n across lines
    let idx = 0;
    const mixedText = lfText.replace(/\n/g, () => {
      const sep = idx % 3 === 0 ? "\r\n" : idx % 3 === 1 ? "\r" : "\n";
      idx++;
      return sep;
    });

    const parsedLf = parseCubeLut(lfText);
    const parsedCrlf = parseCubeLut(crlfText);
    const parsedCr = parseCubeLut(crText);
    const parsedMixed = parseCubeLut(mixedText);

    expect(parsedCrlf.contentHash).toBe(parsedLf.contentHash);
    expect(parsedCr.contentHash).toBe(parsedLf.contentHash);
    expect(parsedMixed.contentHash).toBe(parsedLf.contentHash);
    expect(parsedCr.data).toEqual(parsedLf.data);
    expect(parsedMixed.data).toEqual(parsedLf.data);
  });

  it("preserves quoted TITLE values containing '#' and strips inline '#' comments on RGB rows", () => {
    const lines: string[] = [
      "# Header comment",
      'TITLE "Film #1 — Kodak #2383"',
      "LUT_3D_SIZE 17 # cube size",
      "DOMAIN_MIN 0 0 0 # min",
      "DOMAIN_MAX 1 1 1 # max"
    ];
    const maxIdx = 16;
    for (let b = 0; b < 17; b++) {
      for (let g = 0; g < 17; g++) {
        for (let r = 0; r < 17; r++) {
          const row = `${(r / maxIdx).toFixed(6)} ${(g / maxIdx).toFixed(6)} ${(b / maxIdx).toFixed(6)}`;
          if (r === 0 && g === 0 && b === 0) {
            lines.push(`${row} # black point`);
          } else if (r === 16 && g === 16 && b === 16) {
            lines.push(`${row}#white point`);
          } else {
            lines.push(row);
          }
        }
      }
    }

    const parsed = parseCubeLut(lines.join("\n"));
    expect(parsed.name).toBe("Film #1 — Kodak #2383");
    expect(parsed.title).toBe("Film #1 — Kodak #2383");
    expect(parsed.data[0]).toBe(0);
    expect(parsed.data[parsed.data.length - 1]).toBe(1);
  });

  it("parses scientific notation, signed decimals, leading dots, and high-precision floats accurately", () => {
    const lines: string[] = ["LUT_3D_SIZE 17"];
    const total = 17 * 17 * 17;
    lines.push("1e-3 +2.5E-1 .5");
    lines.push("-0.0 0.1234567890123456789 1.000000");
    for (let i = 2; i < total; i++) {
      lines.push("0.25 0.5 0.75");
    }

    const parsed = parseCubeLut(lines.join("\n"));
    expect(parsed.data[0]).toBe(Math.fround(1e-3));
    expect(parsed.data[1]).toBe(Math.fround(0.25));
    expect(parsed.data[2]).toBe(Math.fround(0.5));
    expect(parsed.data[3]).toBeCloseTo(0, 6);
    expect(parsed.data[4]).toBe(Math.fround(0.1234567890123456789));
    expect(parsed.data[5]).toBe(1);
  });

  it("supports RGB rows appearing before LUT_3D_SIZE via pendingRows", () => {
    const total = 17 * 17 * 17;
    const rows: string[] = [];
    for (let i = 0; i < total; i++) {
      const v = (i / (total - 1)).toFixed(6);
      rows.push(`${v} ${v} ${v}`);
    }
    const text = [...rows.slice(0, 5), "LUT_3D_SIZE 17", ...rows.slice(5)].join("\n");
    const parsed = parseCubeLut(text);
    expect(parsed.size).toBe(17);
    expect(parsed.data[0]).toBe(0);
    expect(parsed.data[parsed.data.length - 1]).toBe(1);
  });

  it("reports exact line numbers and token counts for malformed RGB rows across mixed line endings", () => {
    // Line 1: comment (\r\n), Line 2: LUT_3D_SIZE (\r), Line 3: empty (\n), Line 4: valid (\r\n), Line 5: malformed
    expect(() =>
      parseCubeLut("# c\r\nLUT_3D_SIZE 17\r\n\n0 0 0\r\n0.1 0.2 0.3 0.4\n")
    ).toThrow("Malformed .cube RGB row on line 5: expected 3 values, found 4.");

    expect(() =>
      parseCubeLut("LUT_3D_SIZE 17\r0 0 0\r0.1 0.2 # only two\r")
    ).toThrow("Malformed .cube RGB row on line 3: expected 3 values, found 2.");

    expect(() =>
      parseCubeLut("LUT_3D_SIZE 17\n\n0.1\n")
    ).toThrow("Malformed .cube RGB row on line 3: expected 3 values, found 1.");

    expect(() =>
      parseCubeLut("LUT_3D_SIZE 17\r\n0.1 0.2abc 0.3\r\n")
    ).toThrow("Malformed .cube RGB row on line 2: non-numeric value.");
  });

  it("rejects oversized .cube text before splitting lines", () => {
    const oversized = "0".repeat(MAX_CUBE_LUT_FILE_BYTES + 1);
    expect(() => parseCubeLut(oversized, "huge.cube")).toThrow(/too large.*16 MB/i);
  });

  it("fails fast on more than 65^3 RGB rows before LUT_3D_SIZE is declared", () => {
    const unbounded = "0 0 0\n".repeat(MAX_LUT_3D_ROWS + 375);
    expect(() => parseCubeLut(unbounded, "unbounded.cube")).toThrow(/row limit exceeded/i);
  });

  it("fails fast on excess RGB rows when LUT_3D_SIZE is already known", () => {
    const text = `LUT_3D_SIZE 17\n${"0 0 0\n".repeat(17 * 17 * 17 + 5)}`;
    expect(() => parseCubeLut(text, "extra-rows.cube")).toThrow(
      /Row count mismatch: expected 4913 RGB entries for 17×17×17 LUT, found more/i
    );
  });
});

describe("sampleLut3DTetrahedral & applyPixelAdjustments", () => {
  it("reproduces an affine 3D color transform accurately across all 6 tetrahedra", () => {
    const transform = (r: number, g: number, b: number): [number, number, number] => [
      0.15 + 0.65 * r + 0.1 * g,
      0.08 + 0.12 * r + 0.72 * g + 0.05 * b,
      0.05 + 0.85 * b
    ];
    const parsed = parseCubeLut(buildCubeText(17, transform));

    // Sample interior points covering all 6 orderings of (fr, fg, fb)
    const testPoints: Array<[number, number, number]> = [
      [0.83, 0.52, 0.21], // fr >= fg >= fb
      [0.83, 0.21, 0.52], // fr >= fb > fg
      [0.52, 0.21, 0.83], // fb > fr >= fg
      [0.21, 0.52, 0.83], // fb >= fg > fr
      [0.21, 0.83, 0.52], // fg > fb >= fr
      [0.52, 0.83, 0.21], // fg > fr > fb
      [0.37, 0.37, 0.37]  // neutral gray diagonal
    ];

    const out: [number, number, number] = [0, 0, 0];
    for (const [r, g, b] of testPoints) {
      sampleLut3DTetrahedral(parsed, r, g, b, out);
      const [er, eg, eb] = transform(r, g, b);
      expect(Math.abs(out[0] - er)).toBeLessThan(1e-4);
      expect(Math.abs(out[1] - eg)).toBeLessThan(1e-4);
      expect(Math.abs(out[2] - eb)).toBeLessThan(1e-4);
    }
  });

  it("applies cached 3D LUT in applyPixelAdjustments blended by intensity and never crashes when missing", () => {
    const swapRb = parseCubeLut(buildCubeText(17, (r, g, b) => [b, g, r], { title: "Swap RB" }));
    setCachedLut3D({
      id: "lut-swap-rb",
      name: swapRb.name,
      size: swapRb.size,
      domainMin: swapRb.domainMin,
      domainMax: swapRb.domainMax,
      data: swapRb.data,
      contentHash: swapRb.contentHash,
      createdAt: 1
    });

    const src = new Uint8ClampedArray([200, 100, 40, 255]);

    const fullAdj: AdjustmentValues = {
      ...DEFAULT_ADJUSTMENTS,
      lut: { id: "lut-swap-rb", name: "Swap RB", contentHash: swapRb.contentHash, intensity: 100 }
    };
    expect(isDefaultAdjustments(fullAdj)).toBe(false);
    expect(countModifiedAdjustments(fullAdj)).toBe(1);

    const outFull = applyPixelAdjustments(src, 1, 1, fullAdj);
    expect(outFull[0]).toBe(40);
    expect(outFull[1]).toBe(100);
    expect(outFull[2]).toBe(200);
    expect(outFull[3]).toBe(255);

    const halfAdj: AdjustmentValues = {
      ...DEFAULT_ADJUSTMENTS,
      lut: { id: "lut-swap-rb", name: "Swap RB", contentHash: swapRb.contentHash, intensity: 50 }
    };
    const outHalf = applyPixelAdjustments(src, 1, 1, halfAdj);
    expect(outHalf[0]).toBe(120);
    expect(outHalf[1]).toBe(100);
    expect(outHalf[2]).toBe(120);

    // Missing LUT ID does not throw and leaves pixels unchanged
    const missingAdj: AdjustmentValues = {
      ...DEFAULT_ADJUSTMENTS,
      lut: { id: "lut-does-not-exist", name: "Missing", contentHash: "0000000000000000", intensity: 100 }
    };
    const outMissing = applyPixelAdjustments(src, 1, 1, missingAdj);
    expect(Array.from(outMissing)).toEqual([200, 100, 40, 255]);
  });
});

describe("exportAdjustmentsToCubeLut & base64 encoding", () => {
  it("exports a valid 33×33×33 .cube file that round-trips with matching color output and excludes spatial effects", () => {
    const grade: AdjustmentValues = {
      ...DEFAULT_ADJUSTMENTS,
      exposure: 15,
      contrast: 22,
      saturation: -18,
      temperature: 14,
      clarity: 45,
      dehaze: 55,
      blur: 8,
      pixelate: 10,
      vignette: 65
    };

    const cubeText = exportAdjustmentsToCubeLut(grade, { title: "Warm Film", size: 33 });
    const parsed = parseCubeLut(cubeText);
    expect(parsed.size).toBe(33);
    expect(parsed.name).toBe("Warm Film");
    expect(parsed.data.length).toBe(33 * 33 * 33 * 3);

    setCachedLut3D({
      id: "lut-baked",
      name: parsed.name,
      size: parsed.size,
      domainMin: parsed.domainMin,
      domainMax: parsed.domainMax,
      data: parsed.data,
      contentHash: parsed.contentHash,
      createdAt: 1
    });

    // Compare color-only pipeline vs baked 3D LUT across varied pixels
    const samplePixels = new Uint8ClampedArray([
      0, 0, 0, 255,
      255, 255, 255, 255,
      180, 95, 60, 255,
      45, 130, 210, 255
    ]);
    const colorOnlyGrade: AdjustmentValues = { ...grade, clarity: 0, dehaze: 0, blur: 0, pixelate: 1, vignette: 0 };
    const directOut = applyPixelAdjustments(samplePixels, 4, 1, colorOnlyGrade);
    const bakedOut = applyPixelAdjustments(samplePixels, 4, 1, {
      ...DEFAULT_ADJUSTMENTS,
      lut: { id: "lut-baked", name: parsed.name, contentHash: parsed.contentHash, intensity: 100 }
    });

    for (let i = 0; i < samplePixels.length; i++) {
      expect(Math.abs(bakedOut[i] - directOut[i])).toBeLessThanOrEqual(2);
    }

    // Re-serializing parsed LUT preserves content hash
    const reserialized = serializeCubeLut(parsed, parsed.name);
    const reparsed = parseCubeLut(reserialized);
    expect(reparsed.contentHash).toBe(parsed.contentHash);
  });

  it("round-trips Float32Array payloads via base64 without data loss", () => {
    const data = new Float32Array(17 * 17 * 17 * 3);
    for (let i = 0; i < data.length; i++) {
      data[i] = (i % 97) / 96;
    }
    const encoded = encodeLutDataBase64(data);
    const decoded = decodeLutDataBase64(encoded, data.length);
    expect(decoded.length).toBe(data.length);
    expect(computeLutContentHash(17, [0, 0, 0], [1, 1, 1], decoded)).toBe(
      computeLutContentHash(17, [0, 0, 0], [1, 1, 1], data)
    );

    // Also accepts valid base64 wrapped with optional newlines
    const wrapped = encoded.replace(/(.{76})/g, "$1\n");
    const decodedWrapped = decodeLutDataBase64(wrapped, data.length);
    expect(decodedWrapped.length).toBe(data.length);
  });

  it("rejects oversized or mismatched base64 strings before calling atob()", () => {
    const atobSpy = vi.spyOn(globalThis, "atob");
    try {
      expect(() => decodeLutDataBase64("A".repeat(200_000), 17 * 17 * 17 * 3)).toThrow(
        /Invalid embedded LUT payload size/i
      );
      expect(() => decodeLutDataBase64("AAAA", 17 * 17 * 17 * 3)).toThrow(
        /Invalid embedded LUT payload size/i
      );
      expect(atobSpy).toHaveBeenCalledTimes(0);
    } finally {
      atobSpy.mockRestore();
    }
  });

  it("round-trips 65×65×65 Float32Array payloads via base64 with exact byte parity", () => {
    const data = new Float32Array(65 * 65 * 65 * 3);
    for (let i = 0; i < data.length; i++) {
      data[i] = (i % 251) / 250;
    }
    const encoded = encodeLutDataBase64(data);
    const expected = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
    expect(encoded).toBe(expected);

    const decoded = decodeLutDataBase64(encoded, data.length);
    expect(decoded.length).toBe(data.length);
    expect(computeLutContentHash(65, [0, 0, 0], [1, 1, 1], decoded)).toBe(
      computeLutContentHash(65, [0, 0, 0], [1, 1, 1], data)
    );
  });

  it("respects non-zero byteOffset and byteLength on Float32Array views and falls back when btoa is absent", () => {
    const backing = new ArrayBuffer((12 + 24 + 8) * 4);
    const full = new Float32Array(backing);
    for (let i = 0; i < full.length; i++) {
      full[i] = (i + 1) * 0.125;
    }
    const view = new Float32Array(backing, 12 * 4, 24);
    const expected = Buffer.from(backing, 12 * 4, 24 * 4).toString("base64");

    const encoded = encodeLutDataBase64(view);
    expect(encoded).toBe(expected);
    const decoded = decodeLutDataBase64(encoded, view.length);
    expect(Array.from(decoded)).toEqual(Array.from(view));

    // Verify Buffer fallback when globalThis.btoa is unavailable
    const originalBtoa = globalThis.btoa;
    try {
      (globalThis as { btoa?: typeof btoa }).btoa = undefined;
      expect(encodeLutDataBase64(view)).toBe(expected);
    } finally {
      globalThis.btoa = originalBtoa;
    }
  });
});
