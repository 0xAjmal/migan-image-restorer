import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultStorage, resolveStorage, type StorageLike } from "./localStorage";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    }
  };
}

describe("localStorage resolver", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("getDefaultStorage", () => {
    it("returns window.localStorage when available", () => {
      const mockStorage = createMemoryStorage() as Storage;
      vi.stubGlobal("window", { localStorage: mockStorage });

      expect(getDefaultStorage()).toBe(mockStorage);
    });

    it("returns null when window is undefined", () => {
      vi.stubGlobal("window", undefined);

      expect(getDefaultStorage()).toBeNull();
    });

    it("returns null when window.localStorage is unavailable", () => {
      vi.stubGlobal("window", { localStorage: undefined });

      expect(getDefaultStorage()).toBeNull();
    });

    it("returns null when accessing window.localStorage throws", () => {
      const restrictedWindow = {};
      Object.defineProperty(restrictedWindow, "localStorage", {
        get() {
          throw new DOMException("Storage access denied", "SecurityError");
        }
      });
      vi.stubGlobal("window", restrictedWindow);

      expect(getDefaultStorage()).toBeNull();
    });
  });

  describe("resolveStorage", () => {
    it("returns the injected storage without accessing window.localStorage", () => {
      const getterSpy = vi.fn(() => {
        throw new Error("Should not access window.localStorage");
      });
      const fakeWindow = {};
      Object.defineProperty(fakeWindow, "localStorage", { get: getterSpy });
      vi.stubGlobal("window", fakeWindow);

      const injected = createMemoryStorage();
      expect(resolveStorage(injected)).toBe(injected);
      expect(getterSpy).not.toHaveBeenCalled();
    });

    it("returns null when explicitly passed null without accessing window.localStorage", () => {
      const getterSpy = vi.fn(() => {
        throw new Error("Should not access window.localStorage");
      });
      const fakeWindow = {};
      Object.defineProperty(fakeWindow, "localStorage", { get: getterSpy });
      vi.stubGlobal("window", fakeWindow);

      expect(resolveStorage(null)).toBeNull();
      expect(getterSpy).not.toHaveBeenCalled();
    });

    it("falls back to window.localStorage when storage is omitted or undefined", () => {
      const mockStorage = createMemoryStorage() as Storage;
      vi.stubGlobal("window", { localStorage: mockStorage });

      expect(resolveStorage()).toBe(mockStorage);
      expect(resolveStorage(undefined)).toBe(mockStorage);
    });

    it("returns null when window is undefined and no storage is injected", () => {
      vi.stubGlobal("window", undefined);

      expect(resolveStorage()).toBeNull();
    });

    it("returns null when window.localStorage getter throws and no storage is injected", () => {
      const restrictedWindow = {};
      Object.defineProperty(restrictedWindow, "localStorage", {
        get() {
          throw new DOMException("Storage access denied", "SecurityError");
        }
      });
      vi.stubGlobal("window", restrictedWindow);

      expect(resolveStorage()).toBeNull();
    });
  });
});
