import { describe, expect, it, vi } from "vitest";
import {
  COLLAGE_CLEAR_UNDO_MS,
  releaseCollageUndoSnapshot,
  type CollageClearUndoSnapshot
} from "./collageUndo";

describe("collageUndo", () => {
  it("uses an 8-second recovery window matching the Batch workspace undo pattern", () => {
    expect(COLLAGE_CLEAR_UNDO_MS).toBe(8000);
  });

  it("releases all retained proxy canvases and revokes all thumbnail URLs on cleanup", () => {
    const proxyA = { width: 512, height: 384 } as HTMLCanvasElement;
    const proxyB = { width: 768, height: 512 } as HTMLCanvasElement;
    const snapshot: CollageClearUndoSnapshot = {
      id: 1,
      items: [
        { id: "a", thumbUrl: "blob:collage-thumb-a" },
        { id: "b", thumbUrl: "blob:collage-thumb-b" }
      ],
      proxies: new Map([
        ["a", proxyA],
        ["b", proxyB]
      ])
    };

    const revoked: string[] = [];
    releaseCollageUndoSnapshot(snapshot, url => {
      revoked.push(url);
    });

    expect(proxyA.width).toBe(0);
    expect(proxyA.height).toBe(0);
    expect(proxyB.width).toBe(0);
    expect(proxyB.height).toBe(0);
    expect(snapshot.proxies.size).toBe(0);
    expect(revoked).toEqual(["blob:collage-thumb-a", "blob:collage-thumb-b"]);
  });

  it("supports timer-based expiry releasing retained resources after 8 seconds", () => {
    vi.useFakeTimers();
    try {
      const proxy = { width: 640, height: 480 } as HTMLCanvasElement;
      const snapshot: CollageClearUndoSnapshot = {
        id: 2,
        items: [{ id: "c", thumbUrl: "blob:collage-thumb-c" }],
        proxies: new Map([["c", proxy]])
      };
      const revokeSpy = vi.fn();

      const timer = setTimeout(() => {
        releaseCollageUndoSnapshot(snapshot, revokeSpy);
      }, COLLAGE_CLEAR_UNDO_MS);

      vi.advanceTimersByTime(7999);
      expect(proxy.width).toBe(640);
      expect(revokeSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(proxy.width).toBe(0);
      expect(proxy.height).toBe(0);
      expect(revokeSpy).toHaveBeenCalledWith("blob:collage-thumb-c");
      clearTimeout(timer);
    } finally {
      vi.useRealTimers();
    }
  });
});
