export type AnchorCoord = 0 | 1 | 2;

export interface AnchorGridProps {
  label: string;
  anchorX: AnchorCoord;
  anchorY: AnchorCoord;
  onSelect: (ax: AnchorCoord, ay: AnchorCoord) => void;
  disabled?: boolean;
}

const ANCHOR_LABELS: readonly (readonly [string, string, string])[] = [
  ["Anchor top left", "Anchor top center", "Anchor top right"],
  ["Anchor middle left", "Anchor center", "Anchor middle right"],
  ["Anchor bottom left", "Anchor bottom center", "Anchor bottom right"]
];

const COORDS: readonly AnchorCoord[] = [0, 1, 2];

export function AnchorGrid({
  label,
  anchorX,
  anchorY,
  onSelect,
  disabled = false
}: AnchorGridProps) {
  return (
    <fieldset className="anchor-fieldset">
      <legend className="sr-only">{label}</legend>
      <div className="anchor-grid">
        {COORDS.map(ay =>
          COORDS.map(ax => {
            const isSelected = anchorX === ax && anchorY === ay;
            const cellLabel = ANCHOR_LABELS[ay][ax];
            return (
              <button
                key={`${ax}-${ay}`}
                type="button"
                className={`anchor-cell ${isSelected ? "active" : ""}`}
                aria-label={cellLabel}
                aria-pressed={isSelected}
                title={cellLabel}
                disabled={disabled}
                onClick={() => onSelect(ax, ay)}
              />
            );
          })
        )}
      </div>
    </fieldset>
  );
}
