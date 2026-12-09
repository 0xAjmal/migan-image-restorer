import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AnchorGrid } from "./AnchorGrid";
import { IconButton } from "./IconButton";
import { LabeledField } from "./LabeledField";

describe("LabeledField", () => {
  it("renders a visible native label associated with its control via htmlFor/id", () => {
    const html = renderToStaticMarkup(
      <LabeledField label="Enhancement Mode" className="insp-field" labelClassName="insp-title">
        {id => (
          <select id={id} defaultValue="sharpen">
            <option value="sharpen">Sharpen</option>
          </select>
        )}
      </LabeledField>
    );

    const forMatch = html.match(/<label for="([^"]+)" class="insp-title">Enhancement Mode<\/label>/);
    expect(forMatch).not.toBeNull();
    const fieldId = forMatch![1];
    expect(html).toContain(`<select id="${fieldId}">`);
    expect(html).toContain('class="field insp-field"');
  });

  it("renders a visually hidden .sr-only label when hideLabel is true without a wrapper div", () => {
    const html = renderToStaticMarkup(
      <LabeledField label="Resize width" hideLabel>
        {id => <input id={id} type="number" defaultValue={512} />}
      </LabeledField>
    );

    const forMatch = html.match(/<label for="([^"]+)" class="sr-only">Resize width<\/label>/);
    expect(forMatch).not.toBeNull();
    const fieldId = forMatch![1];
    expect(html).toContain(`<input id="${fieldId}" type="number" value="512"/>`);
    expect(html).not.toContain('class="field');
  });

  it("requires label prop at compile time", () => {
    const typeCheck = () => (
      // @ts-expect-error label is required on LabeledField
      <LabeledField>{id => <input id={id} />}</LabeledField>
    );
    expect(typeof typeCheck).toBe("function");
  });
});

describe("IconButton", () => {
  it("renders aria-label, hides decorative glyph, and forwards aria-expanded and aria-pressed", () => {
    const html = renderToStaticMarkup(
      <IconButton
        className="subtle small-btn"
        ariaLabel="Keyboard shortcuts"
        ariaExpanded={true}
        ariaPressed={false}
        icon="?"
      />
    );

    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Keyboard shortcuts"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('<span aria-hidden="true">?</span>');
  });

  it("requires ariaLabel prop at compile time", () => {
    const typeCheck = () => (
      // @ts-expect-error ariaLabel is required on IconButton
      <IconButton icon="+" />
    );
    expect(typeof typeCheck).toBe("function");
  });
});

describe("AnchorGrid", () => {
  it("renders fieldset with visually hidden legend and 9 directional buttons with aria-pressed", () => {
    const html = renderToStaticMarkup(
      <AnchorGrid label="Anchor position" anchorX={0} anchorY={0} onSelect={() => {}} />
    );

    expect(html).toContain('<fieldset class="anchor-fieldset">');
    expect(html).toContain('<legend class="sr-only">Anchor position</legend>');
    expect(html).toContain('aria-label="Anchor top left" aria-pressed="true"');
    expect(html).toContain('aria-label="Anchor top center" aria-pressed="false"');
    expect(html).toContain('aria-label="Anchor top right" aria-pressed="false"');
    expect(html).toContain('aria-label="Anchor middle left" aria-pressed="false"');
    expect(html).toContain('aria-label="Anchor center" aria-pressed="false"');
    expect(html).toContain('aria-label="Anchor middle right" aria-pressed="false"');
    expect(html).toContain('aria-label="Anchor bottom left" aria-pressed="false"');
    expect(html).toContain('aria-label="Anchor bottom center" aria-pressed="false"');
    expect(html).toContain('aria-label="Anchor bottom right" aria-pressed="false"');
    expect(html).not.toContain("Anchor (0,0)");
  });

  it("requires label prop at compile time", () => {
    const typeCheck = () => (
      // @ts-expect-error label is required on AnchorGrid
      <AnchorGrid anchorX={1} anchorY={1} onSelect={() => {}} />
    );
    expect(typeof typeCheck).toBe("function");
  });
});
