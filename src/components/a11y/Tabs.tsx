import type { KeyboardEvent, ReactNode } from "react";

export type TabOrientation = "horizontal" | "vertical";

export interface TabListProps {
  label: string;
  orientation?: TabOrientation;
  className?: string;
  children: ReactNode;
}

export interface TabProps {
  id: string;
  controls: string;
  selected: boolean;
  onSelect: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export interface TabPanelProps {
  id: string;
  labelledBy: string;
  active: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * Computes the next tab index for roving keyboard navigation.
 * Returns null when the key is not a tab navigation key or count <= 0.
 */
export function getNextTabIndex(
  key: string,
  currentIndex: number,
  count: number,
  orientation: TabOrientation = "horizontal"
): number | null {
  if (count <= 0 || currentIndex < 0 || currentIndex >= count) return null;

  const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  const prevKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";

  if (key === nextKey) return (currentIndex + 1) % count;
  if (key === prevKey) return (currentIndex - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;

  return null;
}

export function TabList({
  label,
  orientation = "horizontal",
  className,
  children
}: TabListProps) {
  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const tabs = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')
    );
    if (tabs.length === 0) return;

    const target = e.target as HTMLButtonElement | null;
    const currentIndex = target ? tabs.indexOf(target) : -1;
    const nextIndex = getNextTabIndex(e.key, currentIndex, tabs.length, orientation);
    if (nextIndex === null) return;

    e.preventDefault();
    const nextTab = tabs[nextIndex];
    nextTab.focus();
    nextTab.click();
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      aria-orientation={orientation}
      className={className}
      onKeyDown={handleKeyDown}
    >
      {children}
    </div>
  );
}

export function Tab({
  id,
  controls,
  selected,
  onSelect,
  disabled,
  className,
  children
}: TabProps) {
  return (
    <button
      type="button"
      role="tab"
      id={id}
      aria-selected={selected}
      aria-controls={controls}
      tabIndex={selected ? 0 : -1}
      disabled={disabled}
      className={className}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

export function TabPanel({
  id,
  labelledBy,
  active,
  className,
  children
}: TabPanelProps) {
  return (
    <div
      role="tabpanel"
      id={id}
      aria-labelledby={labelledBy}
      className={className}
      hidden={!active}
    >
      {active ? children : null}
    </div>
  );
}
