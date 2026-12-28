import { describe, expect, it } from "vitest";
import { buildUrlForState, getSeoMetaForState, parseUrlCommand } from "./urlCommands";

describe("parseUrlCommand", () => {
  it("returns null for empty root URLs", () => {
    expect(parseUrlCommand("", "")).toBeNull();
  });

  it("parses workspace, tool, editSection, colorTab, and enhanceMode query commands", () => {
    expect(parseUrlCommand("?workspace=cutout", "")).toEqual({ workspace: "cutout" });
    expect(parseUrlCommand("?workspace=edit&section=color&color=curves", "")).toEqual({
      workspace: "edit",
      editSection: "color",
      colorTab: "curves"
    });
    expect(parseUrlCommand("?enhance=span4x", "")).toEqual({
      workspace: "enhance",
      enhanceMode: "span4x"
    });
    expect(parseUrlCommand("?tool=dust-scratches", "")).toEqual({
      workspace: "restore",
      tool: "dustScratch"
    });
  });

  it("parses SEO-friendly ?go= and #hash commands", () => {
    expect(parseUrlCommand("?go=remove-background", "")).toEqual({ workspace: "cutout" });
    expect(parseUrlCommand("?go=upscale-4x", "")).toEqual({
      workspace: "enhance",
      enhanceMode: "span4x"
    });
    expect(parseUrlCommand("?go=lens-blur", "")).toEqual({
      workspace: "enhance",
      enhanceMode: "lens_blur"
    });
    expect(parseUrlCommand("", "#outpaint")).toEqual({ workspace: "expand" });
    expect(parseUrlCommand("", "#blur-redact")).toEqual({
      workspace: "edit",
      editSection: "redact"
    });
    expect(parseUrlCommand("?go=warp", "")).toEqual({
      workspace: "edit",
      editSection: "warp"
    });
    expect(parseUrlCommand("", "#liquify")).toEqual({
      workspace: "edit",
      editSection: "warp"
    });
    expect(parseUrlCommand("?workspace=edit&section=warp", "")).toEqual({
      workspace: "edit",
      editSection: "warp"
    });
    expect(parseUrlCommand("?go=home", "")).toEqual({ home: true, workspace: "restore" });
  });
});

describe("buildUrlForState and getSeoMetaForState", () => {
  it("preserves GitHub Pages base pathname and builds clean query URLs", () => {
    expect(
      buildUrlForState("/migan-image-restorer/", { home: true, workspace: "restore" })
    ).toBe("/migan-image-restorer/");

    expect(
      buildUrlForState("/migan-image-restorer/", {
        workspace: "edit",
        editSection: "color",
        colorTab: "lut"
      })
    ).toBe("/migan-image-restorer/?workspace=edit&section=color&color=lut");

    expect(
      buildUrlForState("/migan-image-restorer/", {
        workspace: "enhance",
        enhanceMode: "colorize"
      })
    ).toBe("/migan-image-restorer/?workspace=enhance&enhance=colorize");
  });

  it("returns accurate non-misleading SEO titles and descriptions", () => {
    const homeSeo = getSeoMetaForState({ home: true, workspace: "restore" });
    expect(homeSeo.title).toContain("Kroma Studio");
    expect(homeSeo.description).not.toMatch(/old photo/i);

    const upscaleSeo = getSeoMetaForState({ workspace: "enhance", enhanceMode: "span4x" });
    expect(upscaleSeo.title).toContain("4× AI Image Upscaler");

    const generateSeo = getSeoMetaForState({ workspace: "generate" });
    expect(generateSeo.title).toContain("MiniT2I");
    expect(generateSeo.title).toContain("Nitro-E");
    expect(generateSeo.title).not.toMatch(/Object Removal/i);
  });
});
