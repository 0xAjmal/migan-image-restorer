import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Children, isValidElement, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { EdgeFillMode } from "../utils/perspective";
import {
  EdgeFillControl,
  GeometryApplyButton,
  GeometryBeforeButton,
  GeometryErrorAlert
} from "./GeometryDraftControls";

const componentsDir = dirname(fileURLToPath(import.meta.url));
const appTsx = readFileSync(resolve(componentsDir, "..", "App.tsx"), "utf8");

interface ButtonElementProps {
  type?: string;
  className?: string;
  disabled?: boolean;
  "aria-pressed"?: boolean;
  children?: ReactNode;
  onClick?: () => void;
  onPointerDown?: () => void;
  onPointerUp?: () => void;
  onPointerLeave?: () => void;
  onPointerCancel?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onKeyUp?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onBlur?: () => void;
}

function collectButtons(node: ReactNode): ReactElement<ButtonElementProps>[] {
  const buttons: ReactElement<ButtonElementProps>[] = [];
  const visit = (current: ReactNode) => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    if (!isValidElement<{ children?: ReactNode }>(current)) return;
    if (current.type === "button") {
      buttons.push(current as ReactElement<ButtonElementProps>);
    }
    if (current.props.children !== undefined) {
      Children.forEach(current.props.children, child => visit(child));
    }
  };
  visit(node);
  return buttons;
}

function makeKeyEvent(key: string): {
  event: KeyboardEvent<HTMLButtonElement>;
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
} {
  const preventDefault = vi.fn<() => void>();
  const event = {
    key,
    preventDefault
  } as unknown as KeyboardEvent<HTMLButtonElement>;
  return { event, preventDefault };
}

describe("EdgeFillControl", () => {
  it("renders the three Edge Fill options, forwards aria-label, and marks the active selection", () => {
    const html = renderToStaticMarkup(
      <EdgeFillControl
        ariaLabel="Lens Edge Fill mode"
        value="transparent"
        disabled={false}
        showAiFillHint={false}
        onChange={() => {}}
      />
    );

    expect(html).toContain('<div class="slider-field"><span>Edge Fill</span>');
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Lens Edge Fill mode"');
    expect(html).toContain('class="seg-toggle seg-toggle-3"');
    expect(html).toContain('aria-pressed="false">Auto-crop</button>');
    expect(html).toContain('aria-pressed="false">AI Fill</button>');
    expect(html).toContain('class="active" aria-pressed="true">Transparent</button>');
    expect(html).not.toContain('role="status"');
  });

  it("shows the AI Fill status hint only when value is ai-fill and showAiFillHint is true", () => {
    const visibleHtml = renderToStaticMarkup(
      <EdgeFillControl
        ariaLabel="Edge Fill mode"
        value="ai-fill"
        disabled={false}
        showAiFillHint={true}
        onChange={() => {}}
      />
    );
    expect(visibleHtml).toContain('class="hint-text" role="status"');
    expect(visibleHtml).toContain(
      "AI Fill runs when you click Apply; direct Export leaves exposed corners transparent."
    );

    const hiddenNoDraftHtml = renderToStaticMarkup(
      <EdgeFillControl
        ariaLabel="Edge Fill mode"
        value="ai-fill"
        disabled={false}
        showAiFillHint={false}
        onChange={() => {}}
      />
    );
    expect(hiddenNoDraftHtml).not.toContain('role="status"');

    const hiddenOtherModeHtml = renderToStaticMarkup(
      <EdgeFillControl
        ariaLabel="Edge Fill mode"
        value="auto-crop"
        disabled={false}
        showAiFillHint={true}
        onChange={() => {}}
      />
    );
    expect(hiddenOtherModeHtml).not.toContain('role="status"');
  });

  it("disables all buttons when disabled is true and invokes onChange for each mode", () => {
    const onChange = vi.fn<(mode: EdgeFillMode) => void>();
    const tree = EdgeFillControl({
      ariaLabel: "Edge Fill mode",
      value: "auto-crop",
      disabled: true,
      showAiFillHint: false,
      onChange
    });

    const buttons = collectButtons(tree);
    expect(buttons).toHaveLength(3);
    expect(buttons.every(btn => btn.props.disabled === true)).toBe(true);

    buttons[0].props.onClick?.();
    buttons[1].props.onClick?.();
    buttons[2].props.onClick?.();

    expect(onChange.mock.calls).toEqual([["auto-crop"], ["ai-fill"], ["transparent"]]);
  });
});

describe("GeometryErrorAlert", () => {
  it("renders nothing when error is null, undefined, or empty", () => {
    expect(renderToStaticMarkup(<GeometryErrorAlert error={null} />)).toBe("");
    expect(renderToStaticMarkup(<GeometryErrorAlert error={undefined} />)).toBe("");
    expect(renderToStaticMarkup(<GeometryErrorAlert error="" />)).toBe("");
  });

  it("renders geo-error-note with role=alert when error is present", () => {
    const html = renderToStaticMarkup(
      <GeometryErrorAlert error="Quad corners must form a convex polygon." />
    );
    expect(html).toBe(
      '<div class="geo-error-note" role="alert">Quad corners must form a convex polygon.</div>'
    );
  });
});

describe("GeometryBeforeButton", () => {
  it("renders active class, aria-pressed, and disabled state", () => {
    const activeHtml = renderToStaticMarkup(
      <GeometryBeforeButton active={true} disabled={false} onShowBeforeChange={() => {}} />
    );
    expect(activeHtml).toContain('class="subtle small-btn geo-before-btn active"');
    expect(activeHtml).toContain('aria-pressed="true"');
    expect(activeHtml).toContain(">Before</button>");

    const inactiveDisabledHtml = renderToStaticMarkup(
      <GeometryBeforeButton active={false} disabled={true} onShowBeforeChange={() => {}} />
    );
    expect(inactiveDisabledHtml).toContain('class="subtle small-btn geo-before-btn "');
    expect(inactiveDisabledHtml).toContain('aria-pressed="false"');
    expect(inactiveDisabledHtml).toContain("disabled");
  });

  it("handles all seven pointer, keyboard, and blur transitions with preventDefault on Space and Enter", () => {
    const onShowBeforeChange = vi.fn<(showBefore: boolean) => void>();
    const button = GeometryBeforeButton({
      active: false,
      disabled: false,
      onShowBeforeChange
    }) as ReactElement<ButtonElementProps>;

    // Pointer transitions
    button.props.onPointerDown?.();
    button.props.onPointerUp?.();
    button.props.onPointerDown?.();
    button.props.onPointerLeave?.();
    button.props.onPointerDown?.();
    button.props.onPointerCancel?.();

    expect(onShowBeforeChange.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
      [true],
      [false]
    ]);
    onShowBeforeChange.mockClear();

    // Keyboard transitions: Space and Enter prevent default and toggle state
    const spaceDown = makeKeyEvent(" ");
    button.props.onKeyDown?.(spaceDown.event);
    expect(spaceDown.preventDefault).toHaveBeenCalledTimes(1);

    const spaceUp = makeKeyEvent(" ");
    button.props.onKeyUp?.(spaceUp.event);
    expect(spaceUp.preventDefault).toHaveBeenCalledTimes(1);

    const enterDown = makeKeyEvent("Enter");
    button.props.onKeyDown?.(enterDown.event);
    expect(enterDown.preventDefault).toHaveBeenCalledTimes(1);

    const enterUp = makeKeyEvent("Enter");
    button.props.onKeyUp?.(enterUp.event);
    expect(enterUp.preventDefault).toHaveBeenCalledTimes(1);

    // Non-activation keys do not prevent default or change state
    const tabDown = makeKeyEvent("Tab");
    button.props.onKeyDown?.(tabDown.event);
    expect(tabDown.preventDefault).not.toHaveBeenCalled();

    const tabUp = makeKeyEvent("Tab");
    button.props.onKeyUp?.(tabUp.event);
    expect(tabUp.preventDefault).not.toHaveBeenCalled();

    // Blur always resets showBefore to false
    button.props.onBlur?.();

    expect(onShowBeforeChange.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
      [false]
    ]);
  });
});

describe("GeometryApplyButton", () => {
  it("renders primary Apply button, forwards disabled, and calls onApply on click", () => {
    const html = renderToStaticMarkup(
      <GeometryApplyButton disabled={true} onApply={() => {}} />
    );
    expect(html).toContain('class="primary small-btn"');
    expect(html).toContain("disabled");
    expect(html).toContain(">Apply</button>");

    const onApply = vi.fn<() => void>();
    const button = GeometryApplyButton({
      disabled: false,
      onApply
    }) as ReactElement<ButtonElementProps>;
    button.props.onClick?.();
    expect(onApply).toHaveBeenCalledTimes(1);
  });
});

describe("App.tsx shared geometry draft controls contract", () => {
  it("renders shared geometry draft controls in both Geometry and Lens Correction panels with no duplicated raw markup", () => {
    expect(appTsx.match(/<EdgeFillControl\b/g) ?? []).toHaveLength(2);
    expect(appTsx).toContain('ariaLabel="Edge Fill mode"');
    expect(appTsx).toContain('ariaLabel="Lens Edge Fill mode"');
    expect(appTsx.match(/<GeometryErrorAlert\b/g) ?? []).toHaveLength(2);
    expect(appTsx.match(/<GeometryBeforeButton\b/g) ?? []).toHaveLength(2);
    expect(appTsx.match(/<GeometryApplyButton\b/g) ?? []).toHaveLength(2);

    expect(appTsx).not.toContain('className="geo-error-note"');
    expect(appTsx).not.toContain("geo-before-btn");
  });
});
