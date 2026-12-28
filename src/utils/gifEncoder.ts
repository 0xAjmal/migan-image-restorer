/**
 * Pure TypeScript GIF89a encoder with 5-bit median-cut palette quantization
 * and variable-width LZW compression. Designed to run inside a Web Worker.
 */

const PALETTE_SIZE = 256;
const HIST_BITS = 5;
const HIST_SIZE = 1 << (HIST_BITS * 3); // 32,768 buckets
const SHIFT = 8 - HIST_BITS; // 3

interface ColorBox {
  colors: number[]; // indices into non-empty histogram buckets
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
  totalCount: number;
}

class ByteBuffer {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.buf.length) return;
    let nextCap = this.buf.length * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  writeByte(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b & 0xff;
  }

  writeUint16LE(v: number): void {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
  }

  writeBytes(bytes: Uint8Array | ReadonlyArray<number>): void {
    const count = bytes.length;
    this.ensure(count);
    for (let i = 0; i < count; i++) {
      this.buf[this.len++] = bytes[i] & 0xff;
    }
  }

  writeAscii(text: string): void {
    this.ensure(text.length);
    for (let i = 0; i < text.length; i++) {
      this.buf[this.len++] = text.charCodeAt(i) & 0xff;
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

function makeColorBox(
  colors: number[],
  counts: Uint32Array
): ColorBox {
  let rMin = 31;
  let rMax = 0;
  let gMin = 31;
  let gMax = 0;
  let bMin = 31;
  let bMax = 0;
  let totalCount = 0;

  for (let i = 0; i < colors.length; i++) {
    const idx = colors[i];
    const r = (idx >>> 10) & 31;
    const g = (idx >>> 5) & 31;
    const b = idx & 31;
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
    totalCount += counts[idx];
  }

  return { colors, rMin, rMax, gMin, gMax, bMin, bMax, totalCount };
}

/**
 * Builds a 256-color RGB palette (768 bytes) from one or more RGBA buffers
 * using 5-bit histogram median-cut quantization.
 */
export function buildGlobalPalette(rgbaFrames: ReadonlyArray<Uint8Array>): Uint8Array {
  const counts = new Uint32Array(HIST_SIZE);
  const sumR = new Float64Array(HIST_SIZE);
  const sumG = new Float64Array(HIST_SIZE);
  const sumB = new Float64Array(HIST_SIZE);

  for (let f = 0; f < rgbaFrames.length; f++) {
    const rgba = rgbaFrames[f];
    const len = rgba.length;
    // Subsample large frames slightly for speed while preserving color distribution
    const stride = len > 400_000 ? 8 : 4;
    for (let i = 0; i < len; i += stride) {
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const idx = ((r >>> SHIFT) << 10) | ((g >>> SHIFT) << 5) | (b >>> SHIFT);
      counts[idx]++;
      sumR[idx] += r;
      sumG[idx] += g;
      sumB[idx] += b;
    }
  }

  const nonEmpty: number[] = [];
  for (let idx = 0; idx < HIST_SIZE; idx++) {
    if (counts[idx] > 0) {
      nonEmpty.push(idx);
    }
  }

  const palette = new Uint8Array(PALETTE_SIZE * 3);
  if (nonEmpty.length === 0) {
    return palette;
  }

  if (nonEmpty.length <= PALETTE_SIZE) {
    for (let i = 0; i < nonEmpty.length; i++) {
      const idx = nonEmpty[i];
      const c = counts[idx];
      palette[i * 3] = Math.round(sumR[idx] / c);
      palette[i * 3 + 1] = Math.round(sumG[idx] / c);
      palette[i * 3 + 2] = Math.round(sumB[idx] / c);
    }
    return palette;
  }

  const boxes: ColorBox[] = [makeColorBox(nonEmpty, counts)];

  while (boxes.length < PALETTE_SIZE) {
    // Pick splittable box with largest population * color-span score
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.colors.length <= 1) continue;
      const span = Math.max(box.rMax - box.rMin, box.gMax - box.gMin, box.bMax - box.bMin);
      if (span === 0) continue;
      const score = box.totalCount * span;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;

    const box = boxes[bestIdx];
    const rRange = box.rMax - box.rMin;
    const gRange = box.gMax - box.gMin;
    const bRange = box.bMax - box.bMin;

    if (rRange >= gRange && rRange >= bRange) {
      box.colors.sort((a, b) => ((a >>> 10) & 31) - ((b >>> 10) & 31));
    } else if (gRange >= rRange && gRange >= bRange) {
      box.colors.sort((a, b) => ((a >>> 5) & 31) - ((b >>> 5) & 31));
    } else {
      box.colors.sort((a, b) => (a & 31) - (b & 31));
    }

    const half = box.totalCount / 2;
    let acc = 0;
    let splitAt = 1;
    for (let i = 0; i < box.colors.length - 1; i++) {
      acc += counts[box.colors[i]];
      if (acc >= half) {
        splitAt = Math.max(1, i + 1);
        break;
      }
    }

    const left = box.colors.slice(0, splitAt);
    const right = box.colors.slice(splitAt);
    boxes[bestIdx] = makeColorBox(left, counts);
    boxes.push(makeColorBox(right, counts));
  }

  for (let i = 0; i < boxes.length && i < PALETTE_SIZE; i++) {
    const box = boxes[i];
    let rTot = 0;
    let gTot = 0;
    let bTot = 0;
    let cTot = 0;
    for (let j = 0; j < box.colors.length; j++) {
      const idx = box.colors[j];
      rTot += sumR[idx];
      gTot += sumG[idx];
      bTot += sumB[idx];
      cTot += counts[idx];
    }
    if (cTot > 0) {
      palette[i * 3] = Math.round(rTot / cTot);
      palette[i * 3 + 1] = Math.round(gTot / cTot);
      palette[i * 3 + 2] = Math.round(bTot / cTot);
    }
  }

  return palette;
}

/**
 * Maps RGBA pixels to 8-bit palette indices using a lazily populated 5-bit RGB LUT.
 */
export function quantizeFrameWithLut(
  rgba: Uint8Array,
  palette: Uint8Array,
  lut: Int16Array
): Uint8Array {
  const pixelCount = rgba.length >>> 2;
  const indices = new Uint8Array(pixelCount);

  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const bucket = ((r >>> SHIFT) << 10) | ((g >>> SHIFT) << 5) | (b >>> SHIFT);
    let colorIdx = lut[bucket];
    if (colorIdx === -1) {
      // Find nearest palette entry for the bucket center
      const cr = ((bucket >>> 10) & 31) * 8 + 4;
      const cg = ((bucket >>> 5) & 31) * 8 + 4;
      const cb = (bucket & 31) * 8 + 4;
      let bestDist = 0x7fffffff;
      let best = 0;
      for (let c = 0; c < PALETTE_SIZE; c++) {
        const dr = cr - palette[c * 3];
        const dg = cg - palette[c * 3 + 1];
        const db = cb - palette[c * 3 + 2];
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
          if (dist === 0) break;
        }
      }
      colorIdx = best;
      lut[bucket] = colorIdx;
    }
    indices[p] = colorIdx;
  }

  return indices;
}

/**
 * Compresses 8-bit palette indices using GIF LZW (minCodeSize = 8)
 * and writes sub-blocks directly into the target ByteBuffer.
 */
function writeLzwImageData(out: ByteBuffer, indices: Uint8Array): void {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1; // 257
  const maxTableSize = 4096;

  out.writeByte(minCodeSize);

  const subBlock = new Uint8Array(255);
  let subLen = 0;

  let bitBuffer = 0;
  let bitCount = 0;

  const flushSubBlock = () => {
    if (subLen > 0) {
      out.writeByte(subLen);
      out.writeBytes(subBlock.subarray(0, subLen));
      subLen = 0;
    }
  };

  const emitCode = (code: number, codeSize: number) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitBuffer & 0xff;
      bitBuffer >>>= 8;
      bitCount -= 8;
      if (subLen === 255) {
        flushSubBlock();
      }
    }
  };

  // Open-addressing hash table for (prefix << 8) | suffix -> code
  const HASH_SIZE = 8192; // power of 2 > 4096
  const HASH_MASK = HASH_SIZE - 1;
  const hashKeys = new Int32Array(HASH_SIZE);
  const hashVals = new Int16Array(HASH_SIZE);
  hashKeys.fill(-1);

  let codeSize = minCodeSize + 1; // 9
  let nextCode = eoiCode + 1; // 258

  emitCode(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0];

    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let slot = ((key * 2654435761) >>> 19) & HASH_MASK;
      let found = -1;

      while (true) {
        const existing = hashKeys[slot];
        if (existing === -1) break;
        if (existing === key) {
          found = hashVals[slot];
          break;
        }
        slot = (slot + 1) & HASH_MASK;
      }

      if (found !== -1) {
        prefix = found;
      } else {
        emitCode(prefix, codeSize);
        if (nextCode < maxTableSize) {
          hashKeys[slot] = key;
          hashVals[slot] = nextCode;
          nextCode++;
          if (nextCode > (1 << codeSize) && codeSize < 12) {
            codeSize++;
          }
        } else {
          emitCode(clearCode, codeSize);
          hashKeys.fill(-1);
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
        }
        prefix = k;
      }
    }

    emitCode(prefix, codeSize);
  }

  emitCode(eoiCode, codeSize);

  if (bitCount > 0) {
    subBlock[subLen++] = bitBuffer & 0xff;
    if (subLen === 255) {
      flushSubBlock();
    }
  }
  flushSubBlock();
  out.writeByte(0x00); // Block terminator
}

/**
 * Stateful streaming GIF89a encoder. Allows adding frames incrementally
 * without holding all RGBA frames in memory at once.
 */
export class StreamingGifEncoder {
  private readonly width: number;
  private readonly height: number;
  private readonly palette: Uint8Array;
  private readonly lut: Int16Array;
  private readonly out: ByteBuffer;
  private finished = false;

  constructor(
    width: number,
    height: number,
    sampleRgbaFrames: ReadonlyArray<Uint8Array>,
    loopCount = 0
  ) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    this.palette = buildGlobalPalette(sampleRgbaFrames);
    this.lut = new Int16Array(HIST_SIZE);
    this.lut.fill(-1);
    this.out = new ByteBuffer(Math.max(65536, this.width * this.height));

    // GIF89a Header
    this.out.writeAscii("GIF89a");

    // Logical Screen Descriptor
    this.out.writeUint16LE(this.width);
    this.out.writeUint16LE(this.height);
    // Packed: GCT flag=1, color res=7 (8-bit), sort=0, size of GCT=7 (256 colors) -> 0xF7
    this.out.writeByte(0xf7);
    this.out.writeByte(0x00); // Background color index
    this.out.writeByte(0x00); // Pixel aspect ratio

    // Global Color Table (256 * 3 = 768 bytes)
    this.out.writeBytes(this.palette);

    // NETSCAPE2.0 Application Extension for looping
    this.out.writeBytes([
      0x21, 0xff, 0x0b,
      0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, // "NETSCAPE2.0"
      0x03, 0x01
    ]);
    this.out.writeUint16LE(Math.max(0, Math.min(65535, loopCount)));
    this.out.writeByte(0x00);
  }

  addFrame(rgba: Uint8Array, delayCentiseconds: number): void {
    if (this.finished) {
      throw new Error("Cannot add frames after GIF encoder has finished.");
    }
    const delay = Math.max(2, Math.min(65535, Math.round(delayCentiseconds)));

    // Graphic Control Extension
    this.out.writeBytes([0x21, 0xf9, 0x04, 0x04]); // Disposal=1 (do not dispose), no transparency
    this.out.writeUint16LE(delay);
    this.out.writeByte(0x00); // Transparent color index (unused)
    this.out.writeByte(0x00); // Block terminator

    // Image Descriptor
    this.out.writeByte(0x2c);
    this.out.writeUint16LE(0); // left
    this.out.writeUint16LE(0); // top
    this.out.writeUint16LE(this.width);
    this.out.writeUint16LE(this.height);
    this.out.writeByte(0x00); // Packed: no local color table, not interlaced

    // Quantize and LZW compress
    const indices = quantizeFrameWithLut(rgba, this.palette, this.lut);
    writeLzwImageData(this.out, indices);
  }

  finish(): Uint8Array {
    if (!this.finished) {
      this.out.writeByte(0x3b); // GIF Trailer
      this.finished = true;
    }
    return this.out.toUint8Array();
  }
}
