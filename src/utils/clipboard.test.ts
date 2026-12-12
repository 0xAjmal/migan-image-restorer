import { describe, expect, it, vi } from "vitest";
import {
  canReadClipboardImage,
  canWriteClipboardImage,
  canvasToPngBlob,
  ClipboardError,
  extractImageFromClipboardEvent,
  getClipboardErrorMessage,
  readImageFromClipboard,
  writeCanvasToClipboard,
  type ClipboardEventLike,
  type ClipboardItemLike,
  type NavigatorClipboardLike
} from "./clipboard";

class MockClipboardItem {
  readonly data: Record<string, Blob | PromiseLike<Blob>>;
  constructor(data: Record<string, Blob | PromiseLike<Blob>>) {
    this.data = data;
  }
}

describe("clipboard feature detection", () => {
  it("detects read support based on navigator.clipboard.read", () => {
    expect(canReadClipboardImage(undefined)).toBe(false);
    expect(canReadClipboardImage({})).toBe(false);
    expect(canReadClipboardImage({ clipboard: {} })).toBe(false);
    expect(canReadClipboardImage({ clipboard: { read: async () => [] } })).toBe(true);
  });

  it("detects write support based on navigator.clipboard.write and ClipboardItem", () => {
    const navWithWrite: NavigatorClipboardLike = { clipboard: { write: async () => {} } };
    expect(canWriteClipboardImage(undefined, MockClipboardItem)).toBe(false);
    expect(canWriteClipboardImage({}, MockClipboardItem)).toBe(false);
    expect(canWriteClipboardImage(navWithWrite, undefined)).toBe(false);
    expect(canWriteClipboardImage(navWithWrite, MockClipboardItem)).toBe(true);
  });
});

describe("extractImageFromClipboardEvent", () => {
  it("extracts an image File from clipboardData.items", () => {
    const imgFile = new File([new Uint8Array([1, 2, 3])], "screenshot.png", { type: "image/png" });
    const event: ClipboardEventLike = {
      clipboardData: {
        items: [
          { kind: "string", type: "text/plain", getAsFile: () => null },
          { kind: "file", type: "image/png", getAsFile: () => imgFile }
        ]
      }
    };

    const result = extractImageFromClipboardEvent(event);
    expect(result).toBe(imgFile);
    expect(result?.name).toBe("screenshot.png");
    expect(result?.type).toBe("image/png");
  });

  it("assigns a fallback filename when the pasted image File has an empty name", () => {
    const unnamed = new File([new Uint8Array([1, 2, 3])], "", { type: "image/jpeg" });
    const event: ClipboardEventLike = {
      clipboardData: {
        items: [{ kind: "file", type: "image/jpeg", getAsFile: () => unnamed }]
      }
    };

    const result = extractImageFromClipboardEvent(event);
    expect(result).not.toBeNull();
    expect(result?.name).toBe("pasted-image.jpg");
    expect(result?.type).toBe("image/jpeg");
  });

  it("falls back to clipboardData.files when items does not contain an image", () => {
    const imgFile = new File([new Uint8Array([4, 5])], "photo.webp", { type: "image/webp" });
    const event: ClipboardEventLike = {
      clipboardData: {
        items: [],
        files: [imgFile]
      }
    };

    const result = extractImageFromClipboardEvent(event);
    expect(result).toBe(imgFile);
  });

  it("returns null when clipboardData has no image items or is null", () => {
    expect(extractImageFromClipboardEvent({ clipboardData: null })).toBeNull();
    expect(
      extractImageFromClipboardEvent({
        clipboardData: {
          items: [{ kind: "string", type: "text/plain", getAsFile: () => null }],
          files: [new File(["hello"], "notes.txt", { type: "text/plain" })]
        }
      })
    ).toBeNull();
  });

  it("rejects image/svg+xml in clipboardData.items and clipboardData.files even with .png filename", () => {
    const svgMarkup =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#000"/></svg>';
    const svgNamedSvg = new File([svgMarkup], "sample.svg", { type: "image/svg+xml" });
    const svgNamedPng = new File([svgMarkup], "sample.png", { type: "image/svg+xml" });

    expect(
      extractImageFromClipboardEvent({
        clipboardData: {
          items: [{ kind: "file", type: "image/svg+xml", getAsFile: () => svgNamedSvg }],
          files: [svgNamedSvg]
        }
      })
    ).toBeNull();

    expect(
      extractImageFromClipboardEvent({
        clipboardData: {
          items: [{ kind: "file", type: "image/svg+xml; charset=utf-8", getAsFile: () => svgNamedPng }],
          files: [svgNamedPng]
        }
      })
    ).toBeNull();

    // Also rejects mismatched item type ("image/png") wrapping an SVG File
    expect(
      extractImageFromClipboardEvent({
        clipboardData: {
          items: [{ kind: "file", type: "image/png", getAsFile: () => svgNamedPng }],
          files: [svgNamedPng]
        }
      })
    ).toBeNull();

    // Skips SVG item and extracts a valid raster image when both are present
    const validPng = new File([new Uint8Array([1, 2, 3])], "safe.png", { type: "image/png" });
    const extracted = extractImageFromClipboardEvent({
      clipboardData: {
        items: [
          { kind: "file", type: "image/svg+xml", getAsFile: () => svgNamedSvg },
          { kind: "file", type: "image/png", getAsFile: () => validPng }
        ]
      }
    });
    expect(extracted).toBe(validPng);
  });
});

describe("readImageFromClipboard", () => {
  it("reads the preferred image MIME type and returns a named File", async () => {
    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const getType = vi.fn(async (type: string) => {
      expect(type).toBe("image/png");
      return pngBlob;
    });
    const item: ClipboardItemLike = {
      types: ["text/plain", "image/jpeg", "image/png"],
      getType
    };
    const nav: NavigatorClipboardLike = {
      clipboard: { read: async () => [item] }
    };

    const file = await readImageFromClipboard(nav);
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("pasted-image.png");
    expect(file.type).toBe("image/png");
    expect(getType).toHaveBeenCalledWith("image/png");
  });

  it("throws unsupported with Ctrl+V guidance when clipboard.read is unavailable", async () => {
    await expect(readImageFromClipboard({})).rejects.toMatchObject({
      name: "ClipboardError",
      code: "unsupported",
      message: expect.stringContaining("Press Ctrl+V to paste")
    });
  });

  it("throws unsupported with ⌘+V guidance on Apple platforms", async () => {
    await expect(readImageFromClipboard({ platform: "MacIntel" })).rejects.toMatchObject({
      name: "ClipboardError",
      code: "unsupported",
      message: expect.stringContaining("Press ⌘+V to paste")
    });
  });

  it("throws no-image when clipboard contains only non-image items", async () => {
    const nav: NavigatorClipboardLike = {
      clipboard: {
        read: async () => [{ types: ["text/plain"], getType: async () => new Blob(["hi"]) }]
      }
    };

    await expect(readImageFromClipboard(nav)).rejects.toMatchObject({
      code: "no-image"
    });
  });

  it("rejects image/svg+xml clipboard items and prefers valid raster types when available", async () => {
    const svgBlob = new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], {
      type: "image/svg+xml"
    });
    const svgOnlyNav: NavigatorClipboardLike = {
      clipboard: {
        read: async () => [
          {
            types: ["image/svg+xml", "image/svg+xml; charset=utf-8"],
            getType: async () => svgBlob
          }
        ]
      }
    };

    await expect(readImageFromClipboard(svgOnlyNav)).rejects.toMatchObject({
      code: "no-image"
    });

    const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const getType = vi.fn(async (type: string) => {
      expect(type).toBe("image/png");
      return pngBlob;
    });
    const mixedNav: NavigatorClipboardLike = {
      clipboard: {
        read: async () => [
          {
            types: ["image/svg+xml", "image/png"],
            getType
          }
        ]
      }
    };

    const file = await readImageFromClipboard(mixedNav);
    expect(file.type).toBe("image/png");
    expect(file.name).toBe("pasted-image.png");
    expect(getType).toHaveBeenCalledWith("image/png");
  });

  it("maps NotAllowedError to permission-denied with Ctrl+V guidance", async () => {
    const denied = Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
    const nav: NavigatorClipboardLike = {
      clipboard: {
        read: async () => {
          throw denied;
        }
      }
    };

    await expect(readImageFromClipboard(nav)).rejects.toMatchObject({
      code: "permission-denied",
      message: expect.stringContaining("Press Ctrl+V to paste")
    });
  });
});

describe("canvasToPngBlob and writeCanvasToClipboard", () => {
  it("encodes canvas as image/png and writes a ClipboardItem", async () => {
    const encodedBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" });
    const toBlob = vi.fn((cb: BlobCallback, type?: string) => {
      expect(type).toBe("image/png");
      cb(encodedBlob);
    });
    const write = vi.fn(async (_items: unknown[]) => {});
    const nav: NavigatorClipboardLike = { clipboard: { write } };

    await writeCanvasToClipboard({ toBlob }, nav, MockClipboardItem);

    expect(toBlob).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(1);
    const writtenItems = write.mock.calls[0][0] as MockClipboardItem[];
    expect(writtenItems).toHaveLength(1);
    expect(writtenItems[0]).toBeInstanceOf(MockClipboardItem);
    expect(writtenItems[0].data["image/png"]).toBe(encodedBlob);
  });

  it("throws encode-failed when canvas.toBlob yields null", async () => {
    const canvas = { toBlob: (cb: BlobCallback) => cb(null) };
    await expect(canvasToPngBlob(canvas)).rejects.toMatchObject({
      code: "encode-failed"
    });
  });

  it("throws unsupported when clipboard.write or ClipboardItem is unavailable", async () => {
    const canvas = { toBlob: (cb: BlobCallback) => cb(new Blob(["x"], { type: "image/png" })) };
    await expect(writeCanvasToClipboard(canvas, {}, MockClipboardItem)).rejects.toMatchObject({
      code: "unsupported"
    });
    await expect(
      writeCanvasToClipboard(canvas, { clipboard: { write: async () => {} } }, undefined)
    ).rejects.toMatchObject({
      code: "unsupported"
    });
  });

  it("maps SecurityError and NotAllowedError on write to permission-denied", async () => {
    const canvas = { toBlob: (cb: BlobCallback) => cb(new Blob(["x"], { type: "image/png" })) };
    const securityErr = Object.assign(new Error("Blocked"), { name: "SecurityError" });
    const nav: NavigatorClipboardLike = {
      clipboard: {
        write: async () => {
          throw securityErr;
        }
      }
    };

    await expect(writeCanvasToClipboard(canvas, nav, MockClipboardItem)).rejects.toMatchObject({
      code: "permission-denied"
    });
  });

  it("formats ClipboardError and generic errors via getClipboardErrorMessage", () => {
    expect(getClipboardErrorMessage(new ClipboardError("no-image", "Nothing to paste"))).toBe(
      "Nothing to paste"
    );
    expect(
      getClipboardErrorMessage(Object.assign(new Error("x"), { name: "NotAllowedError" }))
    ).toBe("Clipboard permission was denied.");
    expect(getClipboardErrorMessage("unknown", "Fallback msg")).toBe("Fallback msg");
  });
});
