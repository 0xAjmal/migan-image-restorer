import { useState } from "react";
import { isAiCheckpointNode, type EditNode } from "../types/document";

export type EditToolSection = "resize" | "rotate" | "adjustments" | "text" | "frame";

interface EditStackPanelProps {
  nodes: EditNode[];
  selectedNodeId: string | null;
  staleNodeIds: string[];
  disabled?: boolean;
  onSelect: (nodeId: string | null) => void;
  onToggle: (nodeId: string) => void;
  onReorder: (nodeId: string, delta: -1 | 1) => void;
  onDelete: (nodeId: string) => void;
  onAddTool: (section: EditToolSection) => void;
  onKeepCachedAi: (nodeId: string) => void;
  onRerunAi: (nodeId: string) => void;
}

const ADD_MENU_ITEMS: { section: EditToolSection; label: string }[] = [
  { section: "resize", label: "Resize" },
  { section: "rotate", label: "Rotate & Flip" },
  { section: "adjustments", label: "Color & Tone" },
  { section: "text", label: "Text on Image" },
  { section: "frame", label: "Frame" }
];

export function EditStackPanel({
  nodes,
  selectedNodeId,
  staleNodeIds,
  disabled = false,
  onSelect,
  onToggle,
  onReorder,
  onDelete,
  onAddTool,
  onKeepCachedAi,
  onRerunAi
}: EditStackPanelProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  // Display newest/topmost step at the top, earliest/pinned base at the bottom
  const displayNodes = [...nodes].reverse();
  const staleSet = new Set(staleNodeIds);
  const firstStaleNode = nodes.find(n => staleSet.has(n.id));

  return (
    <div className="insp-section edit-stack-card" data-testid="edit-stack-card">
      <div className="edit-stack-head">
        <div className="edit-stack-title-wrap">
          <div className="insp-title">Edit Stack</div>
          <span className="stack-count-badge" data-testid="edit-stack-count">
            {nodes.length} {nodes.length === 1 ? "step" : "steps"}
          </span>
        </div>
        <div className="stack-add-wrap">
          <button
            type="button"
            className="stack-add-btn"
            disabled={disabled}
            onClick={() => setMenuOpen(o => !o)}
            aria-expanded={menuOpen}
          >
            <span>+</span>
            <span>Add</span>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M19 9l-7 7-7-7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {menuOpen && (
            <div className="stack-add-menu" role="menu">
              {ADD_MENU_ITEMS.map(item => (
                <button
                  key={item.section}
                  type="button"
                  role="menuitem"
                  className="stack-add-menu-item"
                  onClick={() => {
                    setMenuOpen(false);
                    onAddTool(item.section);
                  }}
                >
                  + {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {displayNodes.length === 0 ? (
        <div className="stack-empty">No committed edits yet. Apply a tool below to add a step.</div>
      ) : (
        <div className="stack-list" role="list" data-testid="edit-stack-list">
          {displayNodes.map((node, displayIdx) => {
            const execIdx = nodes.length - 1 - displayIdx;
            const isSelected = node.id === selectedNodeId;
            const isPinned = isAiCheckpointNode(node);
            const isStale = staleSet.has(node.id);
            const canMoveUp = execIdx < nodes.length - 1;
            const canMoveDown = execIdx > 0;

            return (
              <div
                key={node.id}
                role="listitem"
                data-testid={`stack-row-${node.kind}`}
                data-node-id={node.id}
                className={`stack-row ${isSelected ? "selected" : ""} ${!node.enabled ? "hidden-step" : ""} ${isStale ? "stale-step" : ""}`}
                onClick={() => {
                  if (disabled) return;
                  onSelect(isSelected ? null : node.id);
                }}
              >
                <span className="stack-row-label" title={node.label}>
                  {node.label}
                </span>

                <div className="stack-row-actions" onClick={e => e.stopPropagation()}>
                  {isPinned && (
                    <span className="stack-pin-icon" title="Pinned AI checkpoint">
                      <svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor">
                        <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l.7 2.15a1 1 0 00.95.69h2.262c.969 0 1.371 1.24.588 1.81l-1.83 1.33a1 1 0 00-.364 1.118l.7 2.15c.3.921-.755 1.688-1.54 1.118l-1.83-1.33a1 1 0 00-1.175 0l-1.83 1.33c-.784.57-1.838-.197-1.539-1.118l.7-2.15a1 1 0 00-.364-1.118L3.35 7.577c-.783-.57-.38-1.81.588-1.81h2.262a1 1 0 00.95-.69l.7-2.15z" />
                      </svg>
                    </span>
                  )}

                  <button
                    type="button"
                    className="stack-icon-btn"
                    title={node.enabled ? "Hide step" : "Show step"}
                    aria-label={node.enabled ? `Hide ${node.label}` : `Show ${node.label}`}
                    disabled={disabled}
                    onClick={() => onToggle(node.id)}
                  >
                    {node.enabled ? (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                        <path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" strokeLinecap="round" strokeLinejoin="round" />
                        <path d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    ) : (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                        <path d="M3 3l18 18M10.584 10.587a2 2 0 002.828 2.83M9.363 5.365A9.466 9.466 0 0112 5c4.478 0 8.268 2.943 9.543 7a9.97 9.97 0 01-1.563 3.029m-5.858.908a3 3 0 01-4.243-4.243M6.228 6.228A10.45 10.45 0 002.457 12c1.274 4.057 5.065 7 9.543 7 1.387 0 2.71-.28 3.913-.787" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </button>

                  {!isPinned && (
                    <>
                      <button
                        type="button"
                        className="stack-icon-btn"
                        title="Move up"
                        aria-label={`Move ${node.label} up`}
                        disabled={disabled || !canMoveUp}
                        onClick={() => onReorder(node.id, 1)}
                      >
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <path d="M5 15l7-7 7 7" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="stack-icon-btn"
                        title="Move down"
                        aria-label={`Move ${node.label} down`}
                        disabled={disabled || !canMoveDown}
                        onClick={() => onReorder(node.id, -1)}
                      >
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <path d="M19 9l-7 7-7-7" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    className="stack-icon-btn danger"
                    title="Delete step"
                    aria-label={`Delete ${node.label}`}
                    disabled={disabled}
                    onClick={() => onDelete(node.id)}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                      <path d="M6 18L18 6M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {firstStaleNode && (
        <div className="stack-stale-banner" role="alert">
          <div className="stack-stale-text">
            Upstream pixels changed before <strong>{firstStaleNode.label}</strong>. Keep the cached AI output or re-run it.
          </div>
          <div className="row-inputs">
            <button
              type="button"
              className="subtle small-btn"
              disabled={disabled}
              onClick={() => onKeepCachedAi(firstStaleNode.id)}
            >
              Keep cached
            </button>
            <button
              type="button"
              className="primary small-btn"
              disabled={disabled}
              onClick={() => onRerunAi(firstStaleNode.id)}
            >
              Re-run AI
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
