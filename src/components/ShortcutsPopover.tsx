import { useEffect, useRef } from "react";

export interface ShortcutsPopoverProps {
  onClose: () => void;
  anchorRef?: React.RefObject<HTMLElement | null>;
}

const SHORTCUT_GROUPS: ReadonlyArray<{
  column: 0 | 1;
  title: string;
  items: ReadonlyArray<{ label: string; keys: string }>;
}> = [
  {
    column: 0,
    title: "Selection",
    items: [
      { label: "Brush", keys: "B" },
      { label: "Eraser", keys: "E" },
      { label: "Box", keys: "R" },
      { label: "Lasso", keys: "L" },
      { label: "Brush size", keys: "[ ]" },
      { label: "Toggle mask", keys: "M" }
    ]
  },
  {
    column: 0,
    title: "Crop",
    items: [
      { label: "Crop tool", keys: "C" },
      { label: "Apply crop", keys: "Enter" },
      { label: "Cancel", keys: "Esc" }
    ]
  },
  {
    column: 1,
    title: "Navigation",
    items: [
      { label: "Pan canvas", keys: "Space+Drag" },
      { label: "Zoom", keys: "Scroll" },
      { label: "Shortcuts", keys: "?" }
    ]
  },
  {
    column: 1,
    title: "History",
    items: [
      { label: "Undo", keys: "Ctrl+Z" },
      { label: "Redo", keys: "Ctrl+Y" },
      { label: "Redo (alt)", keys: "Ctrl+Shift+Z" }
    ]
  },
  {
    column: 1,
    title: "Clipboard",
    items: [
      { label: "Copy image", keys: "Ctrl+C" },
      { label: "Paste image", keys: "Ctrl+V" }
    ]
  }
];

export function ShortcutsPopover({ onClose, anchorRef }: ShortcutsPopoverProps) {
  const popoverRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef?.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [onClose, anchorRef]);

  const leftGroups = SHORTCUT_GROUPS.filter(g => g.column === 0);
  const rightGroups = SHORTCUT_GROUPS.filter(g => g.column === 1);

  return (
    <section
      ref={popoverRef}
      aria-label="Keyboard Shortcuts"
      className="shortcuts-popover"
      role="dialog"
    >
      <div className="shortcuts-popover-head">
        <span className="shortcuts-popover-title">Keyboard Shortcuts</span>
        <span className="shortcuts-popover-sub">Quick Reference</span>
      </div>
      <div className="shortcuts-popover-grid">
        <div className="shortcuts-col">
          {leftGroups.map(group => (
            <div key={group.title} className="shortcuts-group">
              <h3>{group.title}</h3>
              <ul>
                {group.items.map(item => (
                  <li key={item.label}>
                    <span>{item.label}</span>
                    <kbd>{item.keys}</kbd>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="shortcuts-col">
          {rightGroups.map(group => (
            <div key={group.title} className="shortcuts-group">
              <h3>{group.title}</h3>
              <ul>
                {group.items.map(item => (
                  <li key={item.label}>
                    <span>{item.label}</span>
                    <kbd>{item.keys}</kbd>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
