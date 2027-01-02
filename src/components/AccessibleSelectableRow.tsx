import type { DragEventHandler, ReactNode } from "react";

export interface AccessibleSelectableRowProps {
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
  actions?: ReactNode;
  selectLabel?: string;
  selectTitle?: string;
  className?: string;
  selectButtonClassName?: string;
  actionsClassName?: string;
  draggable?: boolean;
  onDragStart?: DragEventHandler<HTMLDivElement>;
  onDragOver?: DragEventHandler<HTMLDivElement>;
  onDrop?: DragEventHandler<HTMLDivElement>;
  onDragEnd?: DragEventHandler<HTMLDivElement>;
}

/**
 * Semantic list-item row with a dedicated native selection button carrying
 * `aria-pressed` and sibling action buttons to prevent nested interactive
 * controls (WCAG 2.2 SC 4.1.2, Technique G108).
 */
export function AccessibleSelectableRow({
  selected,
  onSelect,
  children,
  actions,
  selectLabel,
  selectTitle,
  className = "",
  selectButtonClassName = "",
  actionsClassName = "",
  draggable,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd
}: AccessibleSelectableRowProps) {
  const rowClass = ["accessible-row", selected ? "active" : "", className]
    .filter(Boolean)
    .join(" ");
  const selectClass = ["accessible-row-select", selectButtonClassName]
    .filter(Boolean)
    .join(" ");
  const actionsClass = ["accessible-row-actions", actionsClassName]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      role="listitem"
      className={rowClass}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <button
        type="button"
        className={selectClass}
        aria-pressed={selected}
        aria-label={selectLabel}
        title={selectTitle}
        onClick={onSelect}
      >
        {children}
      </button>
      {actions ? <div className={actionsClass}>{actions}</div> : null}
    </div>
  );
}
