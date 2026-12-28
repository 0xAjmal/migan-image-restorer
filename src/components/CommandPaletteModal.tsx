import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import {
  COMMAND_PALETTE_FILTERS,
  filterAndRankCommands,
  type CommandPaletteFilter,
  type CommandPaletteItem
} from "../utils/commandPalette";
import {
  resolveReturnFocusTarget,
  trapFocusOnTab,
  type FocusContainerLike,
  type TabKeyEventLike
} from "../utils/focusTrap";

export interface CommandPaletteKeyEventLike extends TabKeyEventLike {
  stopPropagation: () => void;
}

export interface CommandPaletteKeyHandlerOptions {
  itemCount: number;
  activeIndex: number;
  onActiveIndexChange: (nextIndex: number) => void;
  onExecuteActive: () => void;
  onClose: () => void;
  container: FocusContainerLike | null;
}

export function handleCommandPaletteKeyDown(
  e: CommandPaletteKeyEventLike,
  options: CommandPaletteKeyHandlerOptions
): void {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    options.onClose();
    return;
  }

  if (e.key === "Tab") {
    trapFocusOnTab(e, options.container);
    return;
  }

  if (options.itemCount > 0) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      options.onActiveIndexChange((options.activeIndex + 1) % options.itemCount);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      options.onActiveIndexChange(
        (options.activeIndex - 1 + options.itemCount) % options.itemCount
      );
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      options.onActiveIndexChange(0);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      options.onActiveIndexChange(options.itemCount - 1);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      options.onExecuteActive();
      return;
    }
  }
}

export interface CommandPaletteModalProps {
  open: boolean;
  items: readonly CommandPaletteItem[];
  recentIds: readonly string[];
  onClose: () => void;
  onSelectCommand: (item: CommandPaletteItem) => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function CommandPaletteModal({
  open,
  items,
  recentIds,
  onClose,
  onSelectCommand,
  returnFocusRef
}: CommandPaletteModalProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CommandPaletteFilter>("all");
  const [activeIndex, setActiveIndex] = useState(0);

  const titleId = useId();
  const listboxId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const { groups, flatItems } = useMemo(
    () => filterAndRankCommands(items, query, filter, recentIds),
    [items, query, filter, recentIds]
  );

  const clampedActiveIndex =
    flatItems.length === 0 ? -1 : Math.min(activeIndex, flatItems.length - 1);

  // Reset search state and manage focus on open/close
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      previouslyFocusedRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery("");
      setFilter("all");
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    } else if (!open && wasOpenRef.current) {
      const target = resolveReturnFocusTarget(
        previouslyFocusedRef.current,
        returnFocusRef?.current ?? null
      );
      previouslyFocusedRef.current = null;
      target?.focus();
    }
    wasOpenRef.current = open;
  }, [open, returnFocusRef]);

  // Reset active index when query or filter changes
  useEffect(() => {
    setActiveIndex(0);
  }, [query, filter]);

  // Keep active option visible when navigating via keyboard
  useEffect(() => {
    if (!open || clampedActiveIndex < 0) return;
    const activeEl = optionRefs.current[clampedActiveIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [open, clampedActiveIndex]);

  const executeItem = (item: CommandPaletteItem | undefined) => {
    if (!item || item.disabled) return;
    onSelectCommand(item);
  };

  if (!open) return null;

  const activeItem = clampedActiveIndex >= 0 ? flatItems[clampedActiveIndex] : undefined;
  const activeOptionId = activeItem ? `${listboxId}-opt-${clampedActiveIndex}` : undefined;

  let runningIndex = 0;

  return (
    <div
      className="modal-backdrop cmd-palette-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="cmd-palette-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={e => {
          if (
            e.key === "Enter" &&
            e.target instanceof HTMLButtonElement &&
            e.target.getAttribute("role") !== "option"
          ) {
            return;
          }
          handleCommandPaletteKeyDown(e, {
            itemCount: flatItems.length,
            activeIndex: clampedActiveIndex < 0 ? 0 : clampedActiveIndex,
            onActiveIndexChange: setActiveIndex,
            onExecuteActive: () => executeItem(flatItems[clampedActiveIndex]),
            onClose,
            container: dialogRef.current
          });
        }}
      >
        <h2 id={titleId} className="sr-only">
          Command Palette
        </h2>

        <div className="cmd-palette-search-row">
          <svg
            className="cmd-palette-search-icon"
            width="16"
            height="16"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="6" />
            <path d="M13.5 13.5L17.5 17.5" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            className="cmd-palette-input"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search workspaces, tools, presets, projects, or actions..."
            aria-label="Search commands"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            spellCheck={false}
            autoComplete="off"
          />
          {query && (
            <button
              type="button"
              className="cmd-palette-clear-btn"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
            >
              ✕
            </button>
          )}
          <kbd className="cmd-palette-kbd cmd-palette-esc-kbd" aria-hidden="true">
            Esc
          </kbd>
        </div>

        <div className="cmd-palette-filters" role="group" aria-label="Filter commands by category">
          {COMMAND_PALETTE_FILTERS.map(f => (
            <button
              key={f.id}
              type="button"
              className={`cmd-palette-filter-pill${filter === f.id ? " active" : ""}`}
              aria-pressed={filter === f.id}
              onClick={() => {
                setFilter(f.id);
                inputRef.current?.focus();
              }}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div
          id={listboxId}
          className="cmd-palette-results"
          role="listbox"
          aria-label="Matching commands"
        >
          {groups.length === 0 ? (
            <div className="cmd-palette-empty" role="status">
              No matching commands for &ldquo;{query.trim()}&rdquo;.
            </div>
          ) : (
            groups.map(group => (
              <div key={group.id} className="cmd-palette-group" role="group" aria-label={group.label}>
                <div className="cmd-palette-group-label" aria-hidden="true">
                  {group.label}
                </div>
                {group.items.map(item => {
                  const itemIndex = runningIndex++;
                  const isActive = itemIndex === clampedActiveIndex;
                  const optionId = `${listboxId}-opt-${itemIndex}`;
                  return (
                    <button
                      key={item.id}
                      id={optionId}
                      ref={el => {
                        optionRefs.current[itemIndex] = el;
                      }}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={isActive}
                      aria-disabled={item.disabled ? "true" : undefined}
                      className={`cmd-palette-row${isActive ? " active" : ""}${
                        item.disabled ? " disabled" : ""
                      }`}
                      onMouseEnter={() => setActiveIndex(itemIndex)}
                      onClick={() => executeItem(item)}
                    >
                      <span className="cmd-palette-row-main">
                        <span className="cmd-palette-row-title">{item.title}</span>
                        <span className="cmd-palette-row-subtitle">{item.subtitle}</span>
                      </span>
                      <span className="cmd-palette-row-meta">
                        {item.disabled && item.disabledReason ? (
                          <span className="cmd-palette-disabled-reason">
                            {item.disabledReason}
                          </span>
                        ) : item.shortcut ? (
                          <kbd className="cmd-palette-kbd">{item.shortcut}</kbd>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="cmd-palette-footer" aria-hidden="true">
          <span>
            <kbd className="cmd-palette-kbd">↑↓</kbd> Navigate
          </span>
          <span>
            <kbd className="cmd-palette-kbd">↵</kbd> Select
          </span>
          <span>
            <kbd className="cmd-palette-kbd">Esc</kbd> Close
          </span>
        </div>
      </div>
    </div>
  );
}
