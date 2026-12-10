import { describe, expect, it } from "vitest";
import {
  formatPrimaryShortcut,
  getPrimaryModifierLabel,
  isApplePlatform
} from "./platform";

describe("platform modifier detection", () => {
  it("returns ⌘ for macOS and iOS platforms", () => {
    expect(isApplePlatform({ platform: "MacIntel" })).toBe(true);
    expect(getPrimaryModifierLabel({ platform: "MacIntel" })).toBe("⌘");
    expect(formatPrimaryShortcut("V", { platform: "MacIntel" })).toBe("⌘+V");

    expect(getPrimaryModifierLabel({ userAgentData: { platform: "macOS" } })).toBe("⌘");
    expect(getPrimaryModifierLabel({ platform: "iPhone" })).toBe("⌘");
    expect(getPrimaryModifierLabel({ platform: "iPad" })).toBe("⌘");
    expect(
      getPrimaryModifierLabel({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
      })
    ).toBe("⌘");
  });

  it("returns Ctrl for Windows, Linux, Android, and undefined navigator", () => {
    expect(isApplePlatform(undefined)).toBe(false);
    expect(getPrimaryModifierLabel(undefined)).toBe("Ctrl");
    expect(formatPrimaryShortcut("V", undefined)).toBe("Ctrl+V");

    expect(getPrimaryModifierLabel({ platform: "Win32" })).toBe("Ctrl");
    expect(getPrimaryModifierLabel({ platform: "Linux x86_64" })).toBe("Ctrl");
    expect(
      getPrimaryModifierLabel({
        userAgentData: { platform: "Windows" },
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
      })
    ).toBe("Ctrl");
    expect(
      getPrimaryModifierLabel({
        userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)"
      })
    ).toBe("Ctrl");
  });
});
