import { describe, expect, it } from "vitest";
import {
  applyAlphaMatteToRgba,
  blurRgba,
  compositeCutoutRgba,
  createDropShadowAlpha,
  generateGradientBackdrop,
  hasTransparency,
  matteToMaskCanvasRgba,
  parseHexColor,
  refineAlphaMatte,
  resizeAlphaFloat32ToUint8,
  resizeRgbaToRgbNchwFloat32,
  sampleUpscaledAlpha
} from "./cutout";

describe("cutout utilities", () => {
  it("resizes RGBA into normalized NCHW float32 RGB", () => {
    const rgba = new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 255
    ]);
    const tensor = resizeRgbaToRgbNchwFloat32(rgba, 2, 2, 2, 2);
    expect(tensor.length).toBe(12);
    expect(tensor[0]).toBeCloseTo(1, 5); // R(0,0)
    expect(tensor[4 + 1]).toBeCloseTo(1, 5); // G(1,0)
    expect(tensor[8 + 2]).toBeCloseTo(1, 5); // B(0,1)
    expect(tensor[3]).toBeCloseTo(1, 5); // R(1,1)
  });

  it("resizes float32 alpha matte back to full-resolution uint8", () => {
    const src = new Float32Array([0, 1, 0, 1]);
    const dst = resizeAlphaFloat32ToUint8(src, 2, 2, 4, 2);
    expect(dst.length).toBe(8);
    expect(dst[0]).toBe(0);
    expect(dst[3]).toBe(255);
    expect(dst[1]).toBeGreaterThan(0);
    expect(dst[1]).toBeLessThan(255);
  });

  it("refines alpha matte with identity at 50%/0px, threshold choke/expand, feather, and Keep/Remove touch-ups", () => {
    const raw = new Uint8ClampedArray([0, 64, 128, 192, 255]);

    const identity = refineAlphaMatte(raw, 5, 1, 50, 0);
    expect(Array.from(identity)).toEqual([0, 64, 128, 192, 255]);

    const choked = refineAlphaMatte(raw, 5, 1, 75, 0);
    expect(choked[0]).toBe(0);
    expect(choked[1]).toBe(0);
    expect(choked[2]).toBeLessThan(128);
    expect(choked[4]).toBe(255);

    const expanded = refineAlphaMatte(raw, 5, 1, 25, 0);
    expect(expanded[0]).toBe(0);
    expect(expanded[2]).toBeGreaterThan(128);
    expect(expanded[3]).toBe(255);
    expect(expanded[4]).toBe(255);

    const feathered = refineAlphaMatte(new Uint8ClampedArray([0, 0, 255, 255, 255]), 5, 1, 50, 2);
    expect(feathered[1]).toBeGreaterThan(0);
    expect(feathered[2]).toBeLessThan(255);

    // Touch-up: keep pixel 0 (R=255, A=255), remove pixel 4 (R=0, A=255)
    const touchup = new Uint8ClampedArray(5 * 4);
    touchup[0] = 255; touchup[3] = 255;
    touchup[16] = 0; touchup[19] = 255;
    const touched = refineAlphaMatte(raw, 5, 1, 50, 0, touchup);
    expect(touched[0]).toBe(255);
    expect(touched[4]).toBe(0);
    expect(touched[2]).toBe(128);
  });

  it("applies matte to RGBA while preserving RGB and multiplying source alpha", () => {
    const src = new Uint8ClampedArray([
      10, 20, 30, 255,
      40, 50, 60, 128
    ]);
    const matte = new Uint8ClampedArray([0, 255]);
    const out = applyAlphaMatteToRgba(src, matte);
    expect(Array.from(out.slice(0, 4))).toEqual([10, 20, 30, 0]);
    expect(Array.from(out.slice(4, 8))).toEqual([40, 50, 60, 128]);
  });

  it("detects transparency and scales alpha cleanly for 2x and 4x upscaling", () => {
    const opaque = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
    expect(hasTransparency(opaque)).toBe(false);

    const cutout = new Uint8ClampedArray([
      10, 20, 30, 0,
      40, 50, 60, 255
    ]);
    expect(hasTransparency(cutout)).toBe(true);

    // 2x upscale of 2x1 -> 4x2: left edge stays 0, right edge stays 255, interior interpolates
    expect(sampleUpscaledAlpha(cutout, 2, 1, 0, 0, 2)).toBe(0);
    expect(sampleUpscaledAlpha(cutout, 2, 1, 3, 0, 2)).toBe(255);
    const midLeft = sampleUpscaledAlpha(cutout, 2, 1, 1, 0, 2);
    const midRight = sampleUpscaledAlpha(cutout, 2, 1, 2, 0, 2);
    expect(midLeft).toBeGreaterThan(0);
    expect(midLeft).toBeLessThan(midRight);
    expect(midRight).toBeLessThan(255);

    // 4x upscale preserves 0 at outer left and 255 at outer right
    expect(sampleUpscaledAlpha(cutout, 2, 1, 0, 0, 4)).toBe(0);
    expect(sampleUpscaledAlpha(cutout, 2, 1, 7, 0, 4)).toBe(255);
  });

  it("parses 3-digit and 6-digit hex colors with safe fallback", () => {
    expect(parseHexColor("#fff")).toEqual([255, 255, 255]);
    expect(parseHexColor("#0f8")).toEqual([0, 255, 136]);
    expect(parseHexColor("#1e293b")).toEqual([30, 41, 59]);
    expect(parseHexColor("invalid", [12, 34, 56])).toEqual([12, 34, 56]);
  });

  it("keeps transparent backdrop without drop shadow identical to applyAlphaMatteToRgba", () => {
    const src = new Uint8ClampedArray([
      200, 100, 50, 255,
      10, 20, 30, 200,
      90, 80, 70, 255,
      15, 25, 35, 128
    ]);
    const matte = new Uint8ClampedArray([0, 128, 255, 64]);
    const expected = applyAlphaMatteToRgba(src, matte);
    const actual = compositeCutoutRgba(src, matte, 2, 2, {
      backdrop: { mode: "transparent" },
      shadow: { enabled: false, opacity: 35, blur: 8, offsetX: 0, offsetY: 8 }
    });
    expect(Array.from(actual)).toEqual(Array.from(expected));
  });

  it("composites subject over solid white, black, and custom color backdrops", () => {
    const src = new Uint8ClampedArray([
      255, 0, 0, 255, // subject pixel
      0, 255, 0, 255  // background pixel
    ]);
    const matte = new Uint8ClampedArray([255, 0]);

    const overWhite = compositeCutoutRgba(src, matte, 2, 1, {
      backdrop: { mode: "solid", solidColor: "#ffffff" }
    });
    expect(Array.from(overWhite.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(overWhite.slice(4, 8))).toEqual([255, 255, 255, 255]);

    const overBlack = compositeCutoutRgba(src, matte, 2, 1, {
      backdrop: { mode: "solid", solidColor: "#000000" }
    });
    expect(Array.from(overBlack.slice(4, 8))).toEqual([0, 0, 0, 255]);

    const overCustom = compositeCutoutRgba(src, matte, 2, 1, {
      backdrop: { mode: "solid", solidColor: "#102030" }
    });
    expect(Array.from(overCustom.slice(4, 8))).toEqual([16, 32, 48, 255]);
  });

  it("generates and composites linear and radial gradient backdrops", () => {
    const linear = generateGradientBackdrop(3, 1, "#000000", "#ffffff", "linear", 90);
    expect(Array.from(linear.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(linear[4]).toBeGreaterThan(100);
    expect(linear[4]).toBeLessThan(155);
    expect(Array.from(linear.slice(8, 12))).toEqual([255, 255, 255, 255]);

    const radial = generateGradientBackdrop(3, 3, "#ff0000", "#0000ff", "radial", 0);
    // Center pixel (1,1) = index 4 should be start color (#ff0000)
    expect(Array.from(radial.slice(16, 20))).toEqual([255, 0, 0, 255]);
    // Corner pixel (0,0) = index 0 should be end color (#0000ff)
    expect(Array.from(radial.slice(0, 4))).toEqual([0, 0, 255, 255]);

    const src = new Uint8ClampedArray(3 * 4).fill(255);
    const matte = new Uint8ClampedArray([0, 255, 0]);
    const comp = compositeCutoutRgba(src, matte, 3, 1, {
      backdrop: { mode: "gradient", gradientType: "linear", gradientStart: "#000000", gradientEnd: "#ffffff", gradientAngle: 90 }
    });
    expect(Array.from(comp.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(comp.slice(4, 8))).toEqual([255, 255, 255, 255]);
    expect(Array.from(comp.slice(8, 12))).toEqual([255, 255, 255, 255]);
  });

  it("composites subject over uploaded background image and blurred-original bokeh", () => {
    // 4x1 image: bright red subject at x=1, blue background elsewhere
    const src = new Uint8ClampedArray([
      0, 0, 200, 255,
      240, 20, 20, 255,
      0, 0, 200, 255,
      0, 0, 200, 255
    ]);
    const matte = new Uint8ClampedArray([0, 255, 0, 0]);
    const bgImg = new Uint8ClampedArray([
      10, 20, 30, 255,
      40, 50, 60, 255,
      70, 80, 90, 255,
      100, 110, 120, 255
    ]);

    const overImage = compositeCutoutRgba(src, matte, 4, 1, {
      backdrop: { mode: "image", backgroundRgba: bgImg }
    });
    expect(Array.from(overImage.slice(0, 4))).toEqual([10, 20, 30, 255]);
    expect(Array.from(overImage.slice(4, 8))).toEqual([240, 20, 20, 255]);
    expect(Array.from(overImage.slice(12, 16))).toEqual([100, 110, 120, 255]);

    const blurred = blurRgba(src, 4, 1, 2);
    expect(blurred[0]).toBeGreaterThan(0); // red bled into neighbor
    const overBokeh = compositeCutoutRgba(src, matte, 4, 1, {
      backdrop: { mode: "blur", blurRadius: 2 }
    });
    // Subject stays crisp red, background pixel (x=0) gets blurred original
    expect(Array.from(overBokeh.slice(4, 8))).toEqual([240, 20, 20, 255]);
    expect(overBokeh[0]).toBeGreaterThan(0);
    expect(overBokeh[3]).toBe(255);
  });

  it("renders offset blurred drop shadow behind subject on both transparent and opaque backdrops", () => {
    // 5x5 canvas with single subject pixel at (1, 1)
    const w = 5;
    const h = 5;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = 255;
      src[i * 4 + 1] = 255;
      src[i * 4 + 2] = 255;
      src[i * 4 + 3] = 255;
    }
    const matte = new Uint8ClampedArray(w * h);
    matte[1 * w + 1] = 255;

    const shadow = { enabled: true, opacity: 50, blur: 0, offsetX: 2, offsetY: 1, color: "#000000" };
    const shadowAlpha = createDropShadowAlpha(matte, w, h, shadow);
    // Offset (+2, +1) moves (1,1) to (3,2)
    expect(shadowAlpha[2 * w + 3]).toBe(128);
    expect(shadowAlpha[1 * w + 1]).toBe(0);

    // Transparent backdrop with drop shadow
    const onTransparent = compositeCutoutRgba(src, matte, w, h, {
      backdrop: { mode: "transparent" },
      shadow
    });
    // Subject pixel remains white & opaque
    expect(Array.from(onTransparent.slice((1 * w + 1) * 4, (1 * w + 1) * 4 + 4))).toEqual([255, 255, 255, 255]);
    // Shadow pixel at (3,2) is semi-transparent black
    expect(Array.from(onTransparent.slice((2 * w + 3) * 4, (2 * w + 3) * 4 + 4))).toEqual([0, 0, 0, 128]);

    // Opaque white backdrop with drop shadow
    const onWhite = compositeCutoutRgba(src, matte, w, h, {
      backdrop: { mode: "solid", solidColor: "#ffffff" },
      shadow
    });
    // Shadow pixel at (3,2) darkens white backdrop to ~127 while staying fully opaque
    const shIdx = (2 * w + 3) * 4;
    expect(onWhite[shIdx]).toBeLessThan(140);
    expect(onWhite[shIdx]).toBeGreaterThan(115);
    expect(onWhite[shIdx + 3]).toBe(255);
  });

  it("converts refined matte into black-and-white maskCanvas convention for subject and background", () => {
    const matte = new Uint8ClampedArray([255, 128, 0]);

    const subjectMask = matteToMaskCanvasRgba(matte, "subject");
    // Subject (255) -> black (0,0,0,255); feathered (128) -> (127,127,127,255); background (0) -> white (255,255,255,255)
    expect(Array.from(subjectMask.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(subjectMask.slice(4, 8))).toEqual([127, 127, 127, 255]);
    expect(Array.from(subjectMask.slice(8, 12))).toEqual([255, 255, 255, 255]);

    const bgMask = matteToMaskCanvasRgba(matte, "background");
    // Subject (255) -> white (255,255,255,255); feathered (128) -> (128,128,128,255); background (0) -> black (0,0,0,255)
    expect(Array.from(bgMask.slice(0, 4))).toEqual([255, 255, 255, 255]);
    expect(Array.from(bgMask.slice(4, 8))).toEqual([128, 128, 128, 255]);
    expect(Array.from(bgMask.slice(8, 12))).toEqual([0, 0, 0, 255]);
  });
});
