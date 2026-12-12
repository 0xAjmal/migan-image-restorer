import { describe, expect, it, vi } from "vitest";
import {
  canReadClipboardImage,
  canWriteClipboardImage,
  canvasToPngBlob,
  ClipboardError,
  extractImageFromClipboardEvent,
  extractImageUrlFromClipboardEvent,
  fetchImageFromUrl,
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

describe("extractImageUrlFromClipboardEvent", () => {
  function makeTextEvent(values: Record<string, string>): ClipboardEventLike {
    return {
      clipboardData: {
        getData: (format: string) => values[format] ?? ""
      }
    };
  }

  it("extracts valid https:// URLs from text/uri-list (skipping comments) and text/plain", () => {
    expect(
      extractImageUrlFromClipboardEvent(
        makeTextEvent({
          "text/uri-list": "# comment line\nhttps://cdn.example.com/photo.png\nhttps://cdn.example.com/second.png"
        })
      )
    ).toBe("https://cdn.example.com/photo.png");

    expect(
      extractImageUrlFromClipboardEvent(
        makeTextEvent({
          "text/plain": "  https://example.com/assets/hero.webp?w=1200  "
        })
      )
    ).toBe("https://example.com/assets/hero.webp?w=1200");
  });

  it("rejects non-HTTPS URLs and plain text", () => {
    expect(
      extractImageUrlFromClipboardEvent(makeTextEvent({ "text/plain": "http://example.com/photo.png" }))
    ).toBeNull();
    expect(
      extractImageUrlFromClipboardEvent(makeTextEvent({ "text/plain": "data:image/png;base64,AAAA" }))
    ).toBeNull();
    expect(
      extractImageUrlFromClipboardEvent(makeTextEvent({ "text/plain": "javascript:alert(1)" }))
    ).toBeNull();
    expect(
      extractImageUrlFromClipboardEvent(makeTextEvent({ "text/plain": "Check https://example.com/photo.png" }))
    ).toBeNull();
    expect(extractImageUrlFromClipboardEvent({ clipboardData: null })).toBeNull();
  });
});

describe("fetchImageFromUrl and readImageFromClipboard URL fallback", () => {
  it("fetches an https:// image with mode: cors and returns a named File", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://images.example.com/gallery/cat.webp");
      expect(init?.mode).toBe("cors");
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "image/webp" }
      });
    });

    const file = await fetchImageFromUrl("https://images.example.com/gallery/cat.webp", fetchMock);
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("cat.webp");
    expect(file.type).toBe("image/webp");
  });

  it("rejects non-HTTPS URLs without calling fetch", async () => {
    const fetchMock = vi.fn();
    await expect(fetchImageFromUrl("http://example.com/a.png", fetchMock)).rejects.toMatchObject({
      code: "no-image"
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects non-image HTTP responses", async () => {
    const fetchMock = vi.fn(async () =>
      new Response("<html>not an image</html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      })
    );

    await expect(fetchImageFromUrl("https://example.com/page", fetchMock)).rejects.toMatchObject({
      code: "no-image",
      message: expect.stringContaining("did not return an image")
    });
  });

  it("throws a CORS/network guidance ClipboardError when fetch rejects", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });

    await expect(
      fetchImageFromUrl("https://blocked.example.com/photo.jpg", fetchMock)
    ).rejects.toMatchObject({
      code: "fetch-failed",
      message: expect.stringMatching(/CORS.*copy or save/i)
    });
  });

  it("falls back to fetching an https:// URL from clipboard text when no binary image exists", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "content-type": "image/png" }
      })
    );
    const nav: NavigatorClipboardLike = {
      clipboard: {
        read: async () => [
          {
            types: ["text/plain"],
            getType: async () => new Blob(["https://cdn.example.com/remote.png"], { type: "text/plain" })
          }
        ]
      }
    };

    const file = await readImageFromClipboard(nav, fetchMock);
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("remote.png");
    expect(file.type).toBe("image/png");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
