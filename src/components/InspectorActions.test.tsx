import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  InspectorActions,
  MOBILE_ACTION_BAR_CSS_VAR,
  MOBILE_ACTION_BAR_MEDIA_QUERY,
  bindMobileActionBarOffset
} from "./InspectorActions";

const componentsDir = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(componentsDir, "..");
const styleCss = readFileSync(resolve(srcDir, "style.css"), "utf8");
const appTsx = readFileSync(resolve(srcDir, "App.tsx"), "utf8");
const batchTsx = readFileSync(resolve(componentsDir, "BatchWorkspace.tsx"), "utf8");
const generateTsx = readFileSync(resolve(componentsDir, "GenerateWorkspace.tsx"), "utf8");

describe("InspectorActions and mobile scroll-padding contract", () => {
  it("renders .insp-actions with optional extra className and children", () => {
    const html = renderToStaticMarkup(
      <InspectorActions className="batch-actions">
        <button type="button">Run selected</button>
      </InspectorActions>
    );

    expect(html).toContain('class="insp-actions batch-actions"');
    expect(html).toContain("Run selected");
  });

  it("uses shared InspectorActions across all seven workspace inspectors with no raw .insp-actions divs left", () => {
    const appMatches = appTsx.match(/<InspectorActions\b/g) ?? [];
    const batchMatches = batchTsx.match(/<InspectorActions\b/g) ?? [];
    const generateMatches = generateTsx.match(/<InspectorActions\b/g) ?? [];

    expect(appMatches).toHaveLength(5);
    expect(batchMatches).toHaveLength(1);
    expect(generateMatches).toHaveLength(1);

    for (const source of [appTsx, batchTsx, generateTsx]) {
      expect(source).not.toMatch(/<div\b[^>]*className="[^"]*\binsp-actions\b/);
    }
  });

  it("defines --mobile-action-bar-height defaults, mobile scroll-padding-bottom, and shared .app-shell bottom padding in style.css", () => {
    expect(styleCss).toMatch(/:root\s*\{[\s\S]*?--mobile-action-bar-height:\s*0px;/);
    expect(styleCss).toMatch(
      /@media\s*\(\s*max-width\s*:\s*760px\s*\)\s*\{[\s\S]*?:root\s*\{\s*--mobile-action-bar-height:\s*76px;\s*\}/
    );
    expect(styleCss).toMatch(
      /@media\s*\(\s*max-width\s*:\s*760px\s*\)\s*\{[\s\S]*?html\s*\{\s*scroll-padding-bottom:\s*calc\(var\(--mobile-action-bar-height,\s*76px\)\s*\+\s*16px\);\s*\}/
    );
    expect(styleCss).toMatch(
      /@media\s*\(\s*max-width\s*:\s*760px\s*\)\s*\{[\s\S]*?\.app-shell\s*\{\s*padding:\s*0\s+8px\s+calc\(var\(--mobile-action-bar-height,\s*76px\)\s*\+\s*24px\);\s*\}/
    );
  });

  it("measures height on mobile, tracks ResizeObserver updates, and resets to 0px above 760px and on unmount", () => {
    const vars = new Map<string, string>();
    const rootStyle = {
      setProperty: vi.fn((name: string, value: string) => {
        vars.set(name, value);
      })
    };

    let currentHeight = 58.6;
    const element = {
      getBoundingClientRect: () => ({ height: currentHeight }) as DOMRect
    } as unknown as HTMLElement;

    let mediaMatches = true;
    const mediaListeners = new Set<() => void>();
    const mql = {
      get matches() {
        return mediaMatches;
      },
      addEventListener: (_type: "change", listener: () => void) => {
        mediaListeners.add(listener);
      },
      removeEventListener: (_type: "change", listener: () => void) => {
        mediaListeners.delete(listener);
      }
    };

    const resizeCallbacks: Array<() => void> = [];
    const observe = vi.fn();
    const disconnect = vi.fn();
    const matchMedia = vi.fn((query: string) => {
      expect(query).toBe(MOBILE_ACTION_BAR_MEDIA_QUERY);
      return mql;
    });

    const cleanup = bindMobileActionBarOffset(element, {
      rootStyle,
      matchMedia,
      createResizeObserver: callback => {
        resizeCallbacks.push(callback);
        return { observe, disconnect };
      }
    });

    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("59px");
    expect(observe).toHaveBeenCalledWith(element);

    // Dynamic height change (e.g. .insp-rerun-hint or 2-button Batch bar)
    currentHeight = 107.2;
    expect(resizeCallbacks).toHaveLength(1);
    resizeCallbacks[0]();
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("107px");

    // Resizing above 760px resets CSS variable to 0px and disconnects observer
    mediaMatches = false;
    for (const listener of mediaListeners) listener();
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("0px");
    expect(disconnect).toHaveBeenCalledTimes(1);

    // Returning to <= 760px re-measures and re-observes
    currentHeight = 55.1;
    mediaMatches = true;
    for (const listener of mediaListeners) listener();
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("55px");
    expect(observe).toHaveBeenCalledTimes(2);

    // Unmounting (e.g. switching to Collage) resets to 0px and cleans up listeners
    cleanup();
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("0px");
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(mediaListeners.size).toBe(0);
  });

  it("does not clobber a newly mounted action bar if an older instance cleans up afterward", () => {
    const vars = new Map<string, string>();
    const rootStyle = {
      setProperty: (name: string, value: string) => {
        vars.set(name, value);
      }
    };
    const mql = {
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {}
    };

    const elA = { getBoundingClientRect: () => ({ height: 59 }) as DOMRect } as unknown as HTMLElement;
    const elB = { getBoundingClientRect: () => ({ height: 107 }) as DOMRect } as unknown as HTMLElement;

    const cleanupA = bindMobileActionBarOffset(elA, {
      rootStyle,
      matchMedia: () => mql,
      createResizeObserver: () => ({ observe: () => {}, disconnect: () => {} })
    });
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("59px");

    const cleanupB = bindMobileActionBarOffset(elB, {
      rootStyle,
      matchMedia: () => mql,
      createResizeObserver: () => ({ observe: () => {}, disconnect: () => {} })
    });
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("107px");

    // Stale cleanup of A should not overwrite B's active height
    cleanupA();
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("107px");

    // Cleanup of active B resets to 0px
    cleanupB();
    expect(vars.get(MOBILE_ACTION_BAR_CSS_VAR)).toBe("0px");
  });
});
