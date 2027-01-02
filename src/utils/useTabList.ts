import { type KeyboardEvent, useCallback, useMemo, useRef } from "react";

export type TabListOrientation = "horizontal" | "vertical";

export interface TabItemDescriptor<T extends string = string> {
  id: T;
  disabled?: boolean;
}

export interface TabListKeyEventLike {
  key: string;
  preventDefault: () => void;
}

export interface ResolveNextTabIndexOptions<T extends string = string> {
  tabs: readonly TabItemDescriptor<T>[];
  currentIndex: number;
  key: string;
  orientation?: TabListOrientation;
}

export interface HandleTabListKeyDownOptions<T extends string = string> {
  tabs: readonly TabItemDescriptor<T>[];
  currentId: T;
  orientation?: TabListOrientation;
  onSelect: (id: T) => void;
  focusTab?: (id: T) => void;
}

export interface UseTabListOptions<T extends string = string> {
  idPrefix: string;
  tabs: readonly (T | TabItemDescriptor<T>)[];
  activeId: T;
  onSelect: (id: T) => void;
  orientation?: TabListOrientation;
  disabled?: boolean;
}

export function getTabId(idPrefix: string, tabId: string): string {
  return `${idPrefix}-tab-${tabId}`;
}

export function getTabPanelId(idPrefix: string, tabId: string): string {
  return `${idPrefix}-panel-${tabId}`;
}

export function resolveNextTabIndex<T extends string = string>({
  tabs,
  currentIndex,
  key,
  orientation = "horizontal"
}: ResolveNextTabIndexOptions<T>): number | null {
  const count = tabs.length;
  if (count === 0) return null;

  const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  const prevKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";

  if (key === "Home") {
    const firstEnabled = tabs.findIndex(tab => !tab.disabled);
    return firstEnabled === -1 ? null : firstEnabled;
  }

  if (key === "End") {
    for (let i = count - 1; i >= 0; i -= 1) {
      if (!tabs[i].disabled) return i;
    }
    return null;
  }

  const delta = key === nextKey ? 1 : key === prevKey ? -1 : 0;
  if (delta === 0) return null;

  const startIndex = currentIndex >= 0 && currentIndex < count ? currentIndex : 0;
  for (let step = 1; step <= count; step += 1) {
    const candidate = (startIndex + delta * step + count) % count;
    if (!tabs[candidate].disabled) {
      return candidate;
    }
  }

  return null;
}

export function handleTabListKeyDown<T extends string = string>(
  event: TabListKeyEventLike,
  {
    tabs,
    currentId,
    orientation = "horizontal",
    onSelect,
    focusTab
  }: HandleTabListKeyDownOptions<T>
): T | null {
  const currentIndex = tabs.findIndex(tab => tab.id === currentId);
  if (currentIndex === -1) return null;

  const nextIndex = resolveNextTabIndex({
    tabs,
    currentIndex,
    key: event.key,
    orientation
  });
  if (nextIndex === null) return null;

  event.preventDefault();
  const nextId = tabs[nextIndex].id;
  onSelect(nextId);
  focusTab?.(nextId);
  return nextId;
}

export function useTabList<T extends string = string>({
  idPrefix,
  tabs,
  activeId,
  onSelect,
  orientation = "horizontal",
  disabled = false
}: UseTabListOptions<T>) {
  const tabRefs = useRef<Map<T, HTMLButtonElement>>(new Map());

  const normalizedTabs = useMemo<TabItemDescriptor<T>[]>(
    () =>
      tabs.map(tab =>
        typeof tab === "string"
          ? { id: tab, disabled }
          : { id: tab.id, disabled: disabled || Boolean(tab.disabled) }
      ),
    [tabs, disabled]
  );

  const activeTabId = useMemo(() => {
    const hasActive = normalizedTabs.some(tab => tab.id === activeId);
    if (hasActive) return activeId;
    const firstEnabled = normalizedTabs.find(tab => !tab.disabled);
    return firstEnabled?.id ?? normalizedTabs[0]?.id ?? activeId;
  }, [normalizedTabs, activeId]);

  const tabListProps = useMemo(
    () => ({
      role: "tablist" as const,
      "aria-orientation": orientation
    }),
    [orientation]
  );

  const getTabProps = useCallback(
    (tabId: T) => {
      const descriptor = normalizedTabs.find(tab => tab.id === tabId);
      const isSelected = activeTabId === tabId;
      const isTabDisabled = Boolean(descriptor?.disabled);

      return {
        ref: (el: HTMLButtonElement | null) => {
          if (el) {
            tabRefs.current.set(tabId, el);
          } else {
            tabRefs.current.delete(tabId);
          }
        },
        id: getTabId(idPrefix, tabId),
        role: "tab" as const,
        "aria-selected": isSelected,
        "aria-controls": getTabPanelId(idPrefix, tabId),
        tabIndex: isSelected ? 0 : -1,
        disabled: isTabDisabled,
        onClick: () => {
          if (!isTabDisabled) {
            onSelect(tabId);
          }
        },
        onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
          if (isTabDisabled) return;
          handleTabListKeyDown(event, {
            tabs: normalizedTabs,
            currentId: tabId,
            orientation,
            onSelect,
            focusTab: nextId => {
              tabRefs.current.get(nextId)?.focus();
            }
          });
        }
      };
    },
    [idPrefix, normalizedTabs, activeTabId, orientation, onSelect]
  );

  const getPanelProps = useCallback(
    (tabId: T) => ({
      id: getTabPanelId(idPrefix, tabId),
      role: "tabpanel" as const,
      "aria-labelledby": getTabId(idPrefix, tabId)
    }),
    [idPrefix]
  );

  return {
    tabListProps,
    getTabProps,
    getPanelProps
  };
}
