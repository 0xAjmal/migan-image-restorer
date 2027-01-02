import { afterEach, describe, expect, it, vi } from "vitest";
import { createAbortError, throwIfAborted } from "./abortError";

describe("createAbortError", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns a DOMException with name AbortError when DOMException is available", () => {
    const err = createAbortError();
    expect(err).toBeInstanceOf(DOMException);
    expect(err.name).toBe("AbortError");
    expect(err.message).toBe("The operation was aborted.");
  });

  it("falls back to an Error with name AbortError when DOMException is undefined", () => {
    vi.stubGlobal("DOMException", undefined);

    const err = createAbortError();
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("AbortError");
    expect(err.message).toBe("The operation was aborted.");
  });
});

describe("throwIfAborted", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not throw when signal is undefined", () => {
    expect(() => throwIfAborted()).not.toThrow();
    expect(() => throwIfAborted(undefined)).not.toThrow();
  });

  it("does not throw when signal is active", () => {
    const controller = new AbortController();
    expect(() => throwIfAborted(controller.signal)).not.toThrow();
  });

  it("throws an AbortError when signal is aborted", () => {
    const controller = new AbortController();
    controller.abort();

    let caught: unknown;
    try {
      throwIfAborted(controller.signal);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(DOMException);
    expect((caught as Error).name).toBe("AbortError");
    expect((caught as Error).message).toBe("The operation was aborted.");
  });
});
