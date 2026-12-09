import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

describe("ErrorBoundary", () => {
  it("transitions to error state when a child throws", () => {
    const nextState = ErrorBoundary.getDerivedStateFromError();
    expect(nextState).toEqual({ hasError: true });
  });

  it("renders children normally when no error has occurred", () => {
    const html = renderToStaticMarkup(
      React.createElement(ErrorBoundary, null, React.createElement("div", null, "Studio OK"))
    );
    expect(html).toContain("Studio OK");
    expect(html).not.toContain("Reload studio");
  });

  it("renders fallback recovery UI with Reload studio button when in error state", () => {
    const boundary = new ErrorBoundary({ children: React.createElement("div") });
    boundary.state = { hasError: true };
    const html = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Reload studio");
  });

  it("logs caught errors via console.error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const boundary = new ErrorBoundary({ children: React.createElement("div") });
    const err = new Error("Test render crash");
    boundary.componentDidCatch(err, { componentStack: "in App" });
    expect(spy).toHaveBeenCalledWith(
      "Kroma Studio encountered an unexpected rendering error:",
      err,
      { componentStack: "in App" }
    );
    spy.mockRestore();
  });
});
