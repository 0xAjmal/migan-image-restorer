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
  it("fetches an https:// image with mode: cors, credentials: omit, and an AbortSignal", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://images.example.com/gallery/cat.webp");
      expect(init?.mode).toBe("cors");
      expect(init?.credentials).toBe("omit");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "image/webp" }
      });
    });

    const file = await fetchImageFromUrl("https://images.example.com/gallery/cat.webp", fetchMock);
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("cat.webp");
    expect(file.type).toBe("image/webp");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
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

  it("rejects image/svg+xml responses with credentials: omit and cancels the stream before reading", async () => {
    let capturedInit: RequestInit | undefined;
    let pullCalls = 0;
    let cancelCalls = 0;
    const svgStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pullCalls += 1;
          controller.enqueue(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
          controller.close();
        },
        cancel() {
          cancelCalls += 1;
        }
      },
      { highWaterMark: 0 }
    );

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedInit = init;
      return new Response(svgStream, {
        status: 200,
        headers: { "content-type": "image/svg+xml; charset=utf-8" }
      });
    });

    await expect(fetchImageFromUrl("https://example.test/vector.svg", fetchMock)).rejects.toMatchObject({
      name: "ClipboardError",
      code: "no-image"
    });
    expect(capturedInit?.credentials).toBe("omit");
    expect(cancelCalls).toBe(1);
    expect(pullCalls).toBe(0);
  });

  it("rejects image/svg+xml URLs reached via readImageFromClipboard fallback", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.credentials).toBe("omit");
      return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
        status: 200,
        headers: { "content-type": "image/svg+xml" }
      });
    });
    const nav: NavigatorClipboardLike = {
      clipboard: {
        read: async () => [
          {
            types: ["text/plain"],
            getType: async () => new Blob(["https://cdn.example.com/vector.svg"], { type: "text/plain" })
          }
        ]
      }
    };

    await expect(readImageFromClipboard(nav, fetchMock)).rejects.toMatchObject({
      name: "ClipboardError",
      code: "no-image"
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized Content-Length responses before reading the body", async () => {
    let capturedSignal: AbortSignal | undefined;
    let pullCalls = 0;
    let cancelCalls = 0;
    const oversizedStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pullCalls += 1;
          controller.enqueue(new Uint8Array(1024));
        },
        cancel() {
          cancelCalls += 1;
        }
      },
      { highWaterMark: 0 }
    );

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Response(oversizedStream, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(110 * 1024 * 1024)
        }
      });
    });

    await expect(fetchImageFromUrl("https://example.test/oversized.png", fetchMock)).rejects.toMatchObject({
      name: "ClipboardError",
      code: "fetch-failed",
      message: expect.stringMatching(/maximum allowed size/i)
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelCalls).toBe(1);
    expect(pullCalls).toBe(0);
  });

  it("loads all allowed raster MIME types under the byte limit", async () => {
    const allowedTypes = [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/bmp",
      "image/gif",
      "image/avif"
    ] as const;

    for (const mimeType of allowedTypes) {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.credentials).toBe("omit");
        return new Response(new Uint8Array([10, 20, 30]), {
          status: 200,
          headers: { "content-type": `${mimeType}; charset=binary` }
        });
      });
      const file = await fetchImageFromUrl("https://example.test/sample", fetchMock);
      expect(file.type).toBe(mimeType);
      expect(file.size).toBe(3);
    }
  });

  it("aborts and cancels oversized chunked streams without buffering the full payload", async () => {
    let capturedSignal: AbortSignal | undefined;
    let chunksPulled = 0;
    let cancelCalls = 0;
    const chunkSize = 1024 * 1024; // 1 MiB per chunk, total would be 110 MiB
    const totalChunks = 110;
    const chunkedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksPulled >= totalChunks) {
          controller.close();
          return;
        }
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(chunkSize));
      },
      cancel() {
        cancelCalls += 1;
      }
    });

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal ?? undefined;
      return new Response(chunkedStream, {
        status: 200,
        headers: {
          "content-type": "image/png",
          // Spoofed small Content-Length must not bypass streaming byte cap
          "content-length": "1024"
        }
      });
    });

    await expect(fetchImageFromUrl("https://example.test/chunked-110mib.png", fetchMock)).rejects.toMatchObject({
      name: "ClipboardError",
      code: "fetch-failed",
      message: expect.stringMatching(/maximum allowed size/i)
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(cancelCalls).toBe(1);
    // Should abort at 51 MiB (51 chunks), well before 110 chunks
    expect(chunksPulled).toBeLessThan(60);
  });

  it("enforces maxBytes on Response mocks without a body stream via arrayBuffer()", async () => {
    const fetchMock = vi.fn(async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "image/png" }),
        body: null,
        arrayBuffer: async () => new Uint8Array(2048).buffer
      };
      return mockResponse as unknown as Response;
    });

    await expect(
      fetchImageFromUrl("https://example.test/no-body.png", fetchMock, { maxBytes: 1024 })
    ).rejects.toMatchObject({
      name: "ClipboardError",
      code: "fetch-failed",
      message: expect.stringMatching(/maximum allowed size/i)
    });
  });

  it("aborts and throws a clear ClipboardError when the request exceeds timeoutMs", async () => {
    vi.useFakeTimers();
    try {
      let capturedSignal: AbortSignal | undefined;
      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
          });
        });
      });

      const pending = fetchImageFromUrl("https://slow.example.test/photo.png", fetchMock, {
        timeoutMs: 500
      });
      const assertion = expect(pending).rejects.toMatchObject({
        name: "ClipboardError",
        code: "fetch-failed",
        message: expect.stringMatching(/timed out/i)
      });

      await vi.advanceTimersByTimeAsync(500);
      await assertion;
      expect(capturedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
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
