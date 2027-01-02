import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DraftSwitchModal } from "./DraftSwitchModal";

describe("DraftSwitchModal", () => {
  it("renders dialog actions when draft can be applied and when it cannot", () => {
    const withApply = renderToStaticMarkup(
      <DraftSwitchModal
        draft={{
          kind: "crop",
          title: "Unapplied crop",
          description: "Apply or discard your crop before switching workspaces.",
          canApply: true
        }}
        currentTab="edit"
        targetTab="restore"
        onStay={() => {}}
        onDiscardAndSwitch={() => {}}
        onApplyAndSwitch={() => {}}
      />
    );

    expect(withApply).toContain('role="dialog"');
    expect(withApply).toContain('aria-modal="true"');
    expect(withApply).toContain("Unapplied crop");
    expect(withApply).toContain("Stay on Edit");
    expect(withApply).toContain("Discard &amp; switch");
    expect(withApply).toContain("Apply &amp; switch");

    const withoutApply = renderToStaticMarkup(
      <DraftSwitchModal
        draft={{
          kind: "comparison",
          title: "Active result preview",
          description: "Discard the preview before switching workspaces.",
          canApply: false
        }}
        currentTab="restore"
        targetTab="edit"
        onStay={() => {}}
        onDiscardAndSwitch={() => {}}
        onApplyAndSwitch={() => {}}
      />
    );

    expect(withoutApply).toContain("Stay on Restore");
    expect(withoutApply).toContain("Discard &amp; switch");
    expect(withoutApply).not.toContain("Apply &amp; switch");
  });

  it("reuses shared focusTrap helpers without a local FOCUSABLE_SELECTOR", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/DraftSwitchModal.tsx"),
      "utf8"
    );

    expect(source).not.toContain("FOCUSABLE_SELECTOR");
    expect(source).toContain('from "../utils/focusTrap"');
    expect(source).toContain("trapFocusOnTab");
    expect(source).toContain("resolveReturnFocusTarget");
  });
});
