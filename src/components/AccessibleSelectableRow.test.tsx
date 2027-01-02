import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccessibleSelectableRow } from "./AccessibleSelectableRow";

describe("AccessibleSelectableRow", () => {
  it("renders a listitem with a dedicated selection button carrying aria-pressed and sibling action buttons", () => {
    const html = renderToStaticMarkup(
      <div role="list">
        <AccessibleSelectableRow
          selected={true}
          onSelect={() => {}}
          selectLabel="Select overlay logo.png"
          className="overlay-layer-row"
          selectButtonClassName="overlay-layer-select"
          actionsClassName="overlay-layer-actions"
          actions={
            <>
              <button type="button" aria-label="Bring logo.png forward">↑</button>
              <button type="button" aria-label="Remove logo.png">×</button>
            </>
          }
        >
          <span>logo.png</span>
        </AccessibleSelectableRow>
      </div>
    );

    expect(html).toContain('role="listitem"');
    expect(html).toContain('class="accessible-row active overlay-layer-row"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-label="Select overlay logo.png"');

    // Selection button closes before the sibling actions container opens (no nested buttons)
    const selectCloseIdx = html.indexOf("</span></button>");
    const actionsOpenIdx = html.indexOf('<div class="accessible-row-actions overlay-layer-actions">');
    expect(selectCloseIdx).toBeGreaterThan(-1);
    expect(actionsOpenIdx).toBeGreaterThan(selectCloseIdx);
  });

  it("renders aria-pressed=false when unselected and preserves draggable attribute", () => {
    const html = renderToStaticMarkup(
      <AccessibleSelectableRow
        selected={false}
        onSelect={() => {}}
        draggable
      >
        <span>Photo 2</span>
      </AccessibleSelectableRow>
    );

    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('draggable="true"');
    expect(html).not.toContain("accessible-row-actions");
  });
});
