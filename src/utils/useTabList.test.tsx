import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  getTabId,
  getTabPanelId,
  handleTabListKeyDown,
  resolveNextTabIndex,
  useTabList,
  type TabItemDescriptor,
  type TabListKeyEventLike
} from "./useTabList";

function createKeyEvent(key: string): TabListKeyEventLike & {
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    key,
    preventDefault: vi.fn<() => void>()
  };
}

describe("useTabList helpers", () => {
  const tabs: TabItemDescriptor<"marketplace" | "social" | "standard" | "custom">[] = [
    { id: "marketplace" },
    { id: "social" },
    { id: "standard" },
    { id: "custom" }
  ];

  it("generates deterministic tab and tabpanel IDs", () => {
    expect(getTabId("cutout-canvas", "marketplace")).toBe("cutout-canvas-tab-marketplace");
    expect(getTabPanelId("cutout-canvas", "marketplace")).toBe("cutout-canvas-panel-marketplace");
  });

  it("resolves ArrowRight, ArrowLeft, Home, and End with wrap-around", () => {
    expect(resolveNextTabIndex({ tabs, currentIndex: 0, key: "ArrowRight" })).toBe(1);
    expect(resolveNextTabIndex({ tabs, currentIndex: 3, key: "ArrowRight" })).toBe(0);
    expect(resolveNextTabIndex({ tabs, currentIndex: 0, key: "ArrowLeft" })).toBe(3);
    expect(resolveNextTabIndex({ tabs, currentIndex: 2, key: "Home" })).toBe(0);
    expect(resolveNextTabIndex({ tabs, currentIndex: 1, key: "End" })).toBe(3);
    expect(resolveNextTabIndex({ tabs, currentIndex: 1, key: "Enter" })).toBeNull();
  });

  it("skips disabled tabs during keyboard navigation", () => {
    const withDisabled: TabItemDescriptor[] = [
      { id: "a" },
      { id: "b", disabled: true },
      { id: "c" },
      { id: "d", disabled: true }
    ];

    expect(resolveNextTabIndex({ tabs: withDisabled, currentIndex: 0, key: "ArrowRight" })).toBe(2);
    expect(resolveNextTabIndex({ tabs: withDisabled, currentIndex: 2, key: "ArrowRight" })).toBe(0);
    expect(resolveNextTabIndex({ tabs: withDisabled, currentIndex: 0, key: "ArrowLeft" })).toBe(2);
    expect(resolveNextTabIndex({ tabs: withDisabled, currentIndex: 0, key: "End" })).toBe(2);
    expect(resolveNextTabIndex({ tabs: withDisabled, currentIndex: 2, key: "Home" })).toBe(0);
  });

  it("handles keydown by calling preventDefault, onSelect, and focusTab", () => {
    const onSelect = vi.fn();
    const focusTab = vi.fn();
    const rightEvent = createKeyEvent("ArrowRight");

    expect(
      handleTabListKeyDown(rightEvent, {
        tabs,
        currentId: "custom",
        onSelect,
        focusTab
      })
    ).toBe("marketplace");
    expect(rightEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("marketplace");
    expect(focusTab).toHaveBeenCalledWith("marketplace");

    const tabEvent = createKeyEvent("Tab");
    expect(
      handleTabListKeyDown(tabEvent, {
        tabs,
        currentId: "marketplace",
        onSelect,
        focusTab
      })
    ).toBeNull();
    expect(tabEvent.preventDefault).not.toHaveBeenCalled();
  });

  it("renders roving tabIndex, aria-selected, aria-controls, and linked role=tabpanel", () => {
    function DemoTabs({ active }: { active: "transform" | "brush" }) {
      const tabList = useTabList({
        idPrefix: "cutout-mode",
        tabs: ["transform", "brush"] as const,
        activeId: active,
        onSelect: () => {}
      });
      return (
        <div>
          <div {...tabList.tabListProps} aria-label="Mode">
            <button type="button" {...tabList.getTabProps("transform")}>
              Transform
            </button>
            <button type="button" {...tabList.getTabProps("brush")}>
              Touch-up Brush
            </button>
          </div>
          <div {...tabList.getPanelProps(active)}>Panel content</div>
        </div>
      );
    }

    const html = renderToStaticMarkup(<DemoTabs active="brush" />);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('id="cutout-mode-tab-transform"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('aria-controls="cutout-mode-panel-transform"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('id="cutout-mode-tab-brush"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-controls="cutout-mode-panel-brush"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('id="cutout-mode-panel-brush"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('aria-labelledby="cutout-mode-tab-brush"');
  });
});
