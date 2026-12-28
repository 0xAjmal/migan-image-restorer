import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CommandPaletteItem } from "../utils/commandPalette";
import type { FocusContainerLike, FocusableElementLike } from "../utils/focusTrap";
import {
  CommandPaletteModal,
  handleCommandPaletteKeyDown,
  type CommandPaletteKeyEventLike
} from "./CommandPaletteModal";

function makeKeyEvent(
  key: string,
  shiftKey = false
): CommandPaletteKeyEventLike & {
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
  stopPropagation: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    key,
    shiftKey,
    preventDefault: vi.fn<() => void>(),
    stopPropagation: vi.fn<() => void>()
  };
}

const SAMPLE_ITEMS: CommandPaletteItem[] = [
  {
    id: "color:curves",
    title: "Curves",
    subtitle: "Edit › Color",
    category: "navigate",
    keywords: ["curves"],
    execute: () => {}
  },
  {
    id: "tool:dustScratch",
    title: "Dust & Scratches",
    subtitle: "Restore › Tool",
    category: "tools",
    keywords: ["dust", "scratches"],
    shortcut: "D",
    execute: () => {}
  },
  {
    id: "action:export",
    title: "Export Image",
    subtitle: "Action",
    category: "actions",
    keywords: ["export"],
    shortcut: "⌘S",
    disabled: true,
    disabledReason: "Requires open image",
    execute: () => {}
  }
];

describe("CommandPaletteModal", () => {
  it("renders nothing when closed", () => {
    const html = renderToStaticMarkup(
      <CommandPaletteModal
        open={false}
        items={SAMPLE_ITEMS}
        recentIds={[]}
        onClose={() => {}}
        onSelectCommand={() => {}}
      />
    );
    expect(html).toBe("");
  });

  it("renders dialog, combobox input, category filters, recent section, shortcut badges, and disabled reasons", () => {
    const html = renderToStaticMarkup(
      <CommandPaletteModal
        open={true}
        items={SAMPLE_ITEMS}
        recentIds={["color:curves"]}
        onClose={() => {}}
        onSelectCommand={() => {}}
      />
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain("Recent");
    expect(html).toContain("Curves");
    expect(html).toContain("Dust &amp; Scratches");
    expect(html).toContain("<kbd class=\"cmd-palette-kbd\">D</kbd>");
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain("Requires open image");
  });

  it("handles ArrowDown, ArrowUp, Home, End, Enter, Escape, and Tab focus trapping", () => {
    const onActiveIndexChange = vi.fn<(idx: number) => void>();
    const onExecuteActive = vi.fn<() => void>();
    const onClose = vi.fn<() => void>();

    const firstFocus = vi.fn<() => void>();
    const lastFocus = vi.fn<() => void>();
    const firstEl: FocusableElementLike = { focus: firstFocus, isConnected: true };
    const lastEl: FocusableElementLike = { focus: lastFocus, isConnected: true };
    const container: FocusContainerLike = {
      focus: vi.fn<() => void>(),
      querySelectorAll: () => [firstEl, lastEl],
      contains: () => false
    };

    const down = makeKeyEvent("ArrowDown");
    handleCommandPaletteKeyDown(down, {
      itemCount: 3,
      activeIndex: 0,
      onActiveIndexChange,
      onExecuteActive,
      onClose,
      container
    });
    expect(down.preventDefault).toHaveBeenCalledTimes(1);
    expect(onActiveIndexChange).toHaveBeenLastCalledWith(1);

    const upWrap = makeKeyEvent("ArrowUp");
    handleCommandPaletteKeyDown(upWrap, {
      itemCount: 3,
      activeIndex: 0,
      onActiveIndexChange,
      onExecuteActive,
      onClose,
      container
    });
    expect(upWrap.preventDefault).toHaveBeenCalledTimes(1);
    expect(onActiveIndexChange).toHaveBeenLastCalledWith(2);

    const end = makeKeyEvent("End");
    handleCommandPaletteKeyDown(end, {
      itemCount: 3,
      activeIndex: 0,
      onActiveIndexChange,
      onExecuteActive,
      onClose,
      container
    });
    expect(onActiveIndexChange).toHaveBeenLastCalledWith(2);

    const home = makeKeyEvent("Home");
    handleCommandPaletteKeyDown(home, {
      itemCount: 3,
      activeIndex: 2,
      onActiveIndexChange,
      onExecuteActive,
      onClose,
      container
    });
    expect(onActiveIndexChange).toHaveBeenLastCalledWith(0);

    const enter = makeKeyEvent("Enter");
    handleCommandPaletteKeyDown(enter, {
      itemCount: 3,
      activeIndex: 1,
      onActiveIndexChange,
      onExecuteActive,
      onClose,
      container
    });
    expect(enter.preventDefault).toHaveBeenCalledTimes(1);
    expect(onExecuteActive).toHaveBeenCalledTimes(1);

    const esc = makeKeyEvent("Escape");
    handleCommandPaletteKeyDown(esc, {
      itemCount: 3,
      activeIndex: 1,
      onActiveIndexChange,
      onExecuteActive,
      onClose,
      container
    });
    expect(esc.preventDefault).toHaveBeenCalledTimes(1);
    expect(esc.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    const tab = makeKeyEvent("Tab");
    handleCommandPaletteKeyDown(tab, {
      itemCount: 3,
      activeIndex: 0,
      onActiveIndexChange,
      onExecuteActive,
      onClose,
      container
    });
    expect(tab.preventDefault).toHaveBeenCalledTimes(1);
    expect(firstFocus).toHaveBeenCalledTimes(1);
  });
});
